// check-i18n-jsx.mjs — fail when a .tsx file renders user-visible text
// that bypasses lib/messages.json (t('...')).
//
// Scans for:
//   1. JSX text children with letters (e.g. <p>Rechercher</p>)
//   2. Plain string-literal JSX expression children (e.g. {'Rechercher'})
//   3. String-literal values of aria-label / title / placeholder / alt
//      attributes (quoted or {'...'} form)
//
// Explicit allowlist (small, by design — everything else is flagged):
//   - literals with no letters at all (numbers, punctuation, glyphs: — · ×)
//   - self-names / language-switcher labels (FR, العربية, Tamwin)
//   - units (m, kg, m³, %, DA…)
//   - code-like tokens containing a digit (SKUs, refs: BON-900, CPJ-42,5)
//
// Implementation: a dependency-free heuristic JSX scanner (no parser
// dependency). It tracks code vs JSX-tag vs JSX-children modes and
// distinguishes JSX `<` from generics/comparisons by the previous
// significant token. Known limits: regex literals are not understood,
// and a `<` immediately after `=` is assumed to start JSX (generic
// arrow functions `<T,>(...) =>` bail out when the tag parse fails).
//
// Usage: node scripts/check-i18n-jsx.mjs [file-or-dir ...]  (default: src)
// Exit code 1 when findings exist, 0 otherwise. Findings are
// `file:line:col kind "text"`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const WATCHED_ATTRS = new Set(['aria-label', 'title', 'placeholder', 'alt']);

// Self-names + language-switcher labels: shown in their own language
// on purpose, never translated.
const ALLOWLIST_EXACT = new Set(['FR', 'العربية', 'Tamwin']);

// Bare units that may legitimately appear next to a number/label.
const ALLOWLIST_UNITS = new Set([
  'm', 'mm', 'cm', 'km', 'kg', 'g', 't', 'L', 'ml',
  'm2', 'm3', 'm²', 'm³', '×', '%', 'kWh', 'DA', 'دج',
]);

const LETTER_RE = /[A-Za-z؀-ۿ]/;
const CODE_RE = /^[A-Z0-9][A-Z0-9\-_./:+×,]*$/;

/** True when a literal is covered by the explicit allowlist above. */
export function isAllowedLiteral(raw) {
  const text = raw
    .replace(/&[A-Za-z]+;/g, ' ') // HTML entities (&nbsp;…) are not words
    .replace(/&#\d+;/g, ' ')
    .trim();
  if (!text) return true;
  if (!LETTER_RE.test(text)) return true;
  if (ALLOWLIST_EXACT.has(text)) return true;
  if (ALLOWLIST_UNITS.has(text)) return true;
  if (CODE_RE.test(text) && /\d/.test(text)) return true;
  return false;
}

/**
 * Scan one .tsx source string. Returns findings:
 * [{ file, line, column, kind, text }] with kind one of
 * 'jsx-text' | 'jsx-string' | 'attr'.
 */
export function scanSource(source, file = '<input>') {
  const src = source;
  const len = src.length;
  const findings = [];

  const lineStarts = [0];
  for (let i = 0; i < len; i++) if (src[i] === '\n') lineStarts.push(i + 1);
  const locate = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: index - lineStarts[lo] + 1 };
  };

  const report = (index, kind, rawText) => {
    const text = rawText.trim();
    if (!text || isAllowedLiteral(text)) return;
    const { line, column } = locate(index);
    findings.push({
      file,
      line,
      column,
      kind,
      text: text.length > 80 ? `${text.slice(0, 77)}...` : text,
    });
  };

  const isIdentChar = (ch) => /[A-Za-z0-9_$]/.test(ch);

  function skipWsAndComments(i) {
    for (;;) {
      while (i < len && /\s/.test(src[i])) i++;
      if (src[i] === '/' && src[i + 1] === '/') {
        while (i < len && src[i] !== '\n') i++;
      } else if (src[i] === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
      } else {
        return i;
      }
    }
  }

  /** Skip a string/template starting at src[i]; returns end index. */
  function skipString(i) {
    const quote = src[i];
    i++;
    while (i < len) {
      const ch = src[i];
      if (ch === '\\') {
        i += 2;
      } else if (quote === '`' && ch === '$' && src[i + 1] === '{') {
        i = scanCode(i + 2, true);
        if (src[i] === '}') i++;
      } else if (ch === quote) {
        return i + 1;
      } else {
        i++;
      }
    }
    return i;
  }

  /** Content when `raw` is exactly one plain string literal, else null. */
  function plainLiteral(raw) {
    const trimmed = raw.trim();
    const q = trimmed[0];
    if (q !== "'" && q !== '"' && q !== '`') return null;
    let end = 1;
    while (end < trimmed.length) {
      if (trimmed[end] === '\\') end += 2;
      else if (q === '`' && trimmed[end] === '$' && trimmed[end + 1] === '{') return null;
      else if (trimmed[end] === q) break;
      else end++;
    }
    if (trimmed[end] !== q || trimmed.slice(end + 1).trim() !== '') return null;
    return trimmed.slice(1, end);
  }

  const JSX_PREV_WORDS = new Set([
    'return', 'typeof', 'case', 'in', 'of', 'else',
    'await', 'yield', 'new', 'void', 'delete', 'throw',
  ]);
  // Previous chars after which `<x` starts JSX (not a generic/compare).
  const JSX_PREV_CHARS = new Set('(,=:[!&|?;{}+-*/%~^>'.split(''));

  function jsxAllowed(prevChar, prevWord) {
    if (prevWord && JSX_PREV_WORDS.has(prevWord)) return true;
    if (!prevChar) return true;
    if (JSX_PREV_CHARS.has(prevChar)) return true;
    return false;
  }

  /**
   * Scan JS code starting at i. When stopBrace is true, stops at the
   * `}` closing the enclosing expression (index of `}` returned).
   */
  function scanCode(i, stopBrace) {
    let depth = 0;
    let prevChar = '';
    let prevWord = '';
    while (i < len) {
      const ch = src[i];
      if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
        i = skipWsAndComments(i);
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        i = skipString(i);
        prevChar = ch;
        prevWord = '';
        continue;
      }
      if (ch === '{') {
        depth++;
        prevChar = ch;
        prevWord = '';
        i++;
        continue;
      }
      if (ch === '}') {
        if (stopBrace && depth === 0) return i;
        if (depth > 0) depth--;
        prevChar = ch;
        prevWord = '';
        i++;
        continue;
      }
      if (ch === '<' && jsxAllowed(prevChar, prevWord)) {
        const end = parseJsx(i);
        if (end !== null) {
          i = end;
          prevChar = '>';
          prevWord = '';
          continue;
        }
        // Not JSX after all (generic etc.): fall through as a char.
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i;
        while (j < len && isIdentChar(src[j])) j++;
        prevWord = src.slice(i, j);
        prevChar = src[j - 1];
        i = j;
        continue;
      }
      if (!/\s/.test(ch)) {
        prevChar = ch;
        prevWord = '';
      }
      i++;
    }
    return i;
  }

  /** Scan a quoted attribute literal starting at src[i] (quote char). */
  function scanAttrLiteral(i) {
    const quote = src[i];
    let j = i + 1;
    while (j < len && src[j] !== quote) j++;
    return { value: src.slice(i + 1, j), end: Math.min(j + 1, len) };
  }

  /**
   * Parse one JSX element/fragment starting at src[i] === '<'.
   * Returns the index just past the element, or null when the text
   * at i is not a well-formed JSX tag (generic/comparison bail-out).
   */
  function parseJsx(i) {
    let p = i + 1;
    let fragment = false;
    if (src[p] === '>') {
      fragment = true;
      p++;
    } else {
      const name = /^[A-Za-z][A-Za-z0-9._-]*/.exec(src.slice(p));
      if (!name) return null;
      p += name[0].length;
    }
    if (!fragment) {
      for (;;) {
        p = skipWsAndComments(p);
        if (src[p] === '/' && src[p + 1] === '>') return p + 2;
        if (src[p] === '>') {
          p++;
          break;
        }
        if (src[p] === '{') {
          const end = scanCode(p + 1, true);
          if (src[end] !== '}') return null;
          p = end + 1;
          continue;
        }
        const attr = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(p));
        if (!attr) return null;
        const attrName = attr[0];
        p += attrName.length;
        p = skipWsAndComments(p);
        if (src[p] !== '=') continue; // boolean attribute
        p = skipWsAndComments(p + 1);
        if (src[p] === '"' || src[p] === "'") {
          const { value, end } = scanAttrLiteral(p);
          if (WATCHED_ATTRS.has(attrName)) report(p + 1, 'attr', value);
          p = end;
        } else if (src[p] === '{') {
          const exprEnd = scanCode(p + 1, true);
          if (src[exprEnd] !== '}') return null;
          if (WATCHED_ATTRS.has(attrName)) {
            const literal = plainLiteral(src.slice(p + 1, exprEnd));
            if (literal !== null) report(p + 1, 'attr', literal);
          }
          p = exprEnd + 1;
        } else {
          return null;
        }
      }
    }
    // Children until the matching closing tag (input is well-formed
    // .tsx, so the first `</` at this level closes this element —
    // nested elements are consumed by recursive parseJsx calls).
    for (;;) {
      const textStart = p;
      while (p < len && src[p] !== '<' && src[p] !== '{') p++;
      if (p > textStart) {
        const raw = src.slice(textStart, p);
        const first = raw.search(/\S/);
        if (first !== -1) report(textStart + first, 'jsx-text', raw);
      }
      if (p >= len) return p;
      if (src[p] === '{') {
        const exprEnd = scanCode(p + 1, true);
        const literal = plainLiteral(src.slice(p + 1, exprEnd));
        if (literal !== null) report(p + 1, 'jsx-string', literal);
        p = src[exprEnd] === '}' ? exprEnd + 1 : exprEnd;
        continue;
      }
      // src[p] === '<'
      if (src[p + 1] === '/') {
        const close = src.indexOf('>', p);
        return close === -1 ? len : close + 1;
      }
      const childEnd = parseJsx(p);
      if (childEnd === null) {
        p++; // stray '<' in text: skip one char and keep scanning
        continue;
      }
      p = childEnd;
    }
  }

  scanCode(0, false);
  return findings;
}

function collectFiles(paths) {
  const files = [];
  for (const path of paths) {
    const stat = statSync(path);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const full = join(path, entry.name);
        if (entry.isDirectory()) files.push(...collectFiles([full]));
        else if (entry.isFile() && entry.name.endsWith('.tsx')) files.push(full);
      }
    } else {
      files.push(path);
    }
  }
  return files.sort();
}

function main(argv) {
  const targets = argv.length > 0 ? argv : ['src'];
  const files = collectFiles(targets);
  const all = [];
  for (const file of files) {
    all.push(...scanSource(readFileSync(file, 'utf8'), file));
  }
  for (const f of all) {
    console.log(`${f.file}:${f.line}:${f.column} ${f.kind} ${JSON.stringify(f.text)}`);
  }
  if (all.length > 0) {
    console.error(
      `check-i18n-jsx: ${all.length} hardcoded UI literal(s) in ${files.length} .tsx file(s) — use t('...') from lib/messages.json`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`check-i18n-jsx: OK — no hardcoded UI literals in ${files.length} .tsx file(s)`);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main(process.argv.slice(2));
