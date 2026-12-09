import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedLiteral, scanSource } from './check-i18n-jsx.mjs';

// Fixture tests for scripts/check-i18n-jsx.mjs (T3). Run:
//   node --test scripts/check-i18n-jsx.test.mjs

const texts = (src) => scanSource(src, 'fixture.tsx').map((f) => `${f.kind}:${f.text}`);

test('flags hardcoded JSX text', () => {
  assert.deepEqual(texts('export const A = () => <p>Rechercher un bon</p>;'), [
    'jsx-text:Rechercher un bon',
  ]);
  assert.deepEqual(texts('export const A = () => <p>البحث عن إذن</p>;'), [
    'jsx-text:البحث عن إذن',
  ]);
});

test('t() expressions, variables and numbers are clean', () => {
  assert.deepEqual(texts("export const A = () => <p>{t('led.search')}</p>;"), []);
  assert.deepEqual(texts('export const A = ({ label }) => <p>{label}</p>;'), []);
  assert.deepEqual(texts('export const A = () => <p>{42}</p>;'), []);
});

test('plain string expression children are flagged', () => {
  assert.deepEqual(texts("export const A = () => <p>{'Texte en dur'}</p>;"), [
    'jsx-string:Texte en dur',
  ]);
});

test('watched attributes: literals flagged, t() clean', () => {
  assert.deepEqual(
    texts('export const A = () => <input placeholder="Rechercher..." />;'),
    ['attr:Rechercher...'],
  );
  assert.deepEqual(
    texts("export const A = () => <input aria-label={'Fermer'} />;"),
    ['attr:Fermer'],
  );
  assert.deepEqual(
    texts("export const A = () => <input aria-label={t('led.search')} placeholder={t('led.search')} />;"),
    [],
  );
  // Unwatched attributes are not UI text.
  assert.deepEqual(texts('export const A = () => <div className="section" id="x" />;'), []);
});

test('allowlist: codes, units, self-names, glyphs', () => {
  for (const ok of ['BON-900', 'CIM-425', 'CPJ-42,5', 'm', 'kg', 'm³', '%', 'FR', 'العربية', 'Tamwin', '—', '·', '42']) {
    assert.equal(isAllowedLiteral(ok), true, ok);
    assert.deepEqual(texts(`export const A = () => <span>${ok}</span>;`), [], ok);
  }
  // Uppercase words without a digit are phrases, not codes.
  assert.equal(isAllowedLiteral('OK'), false);
  assert.equal(isAllowedLiteral('BON'), false);
});

test('TS generics and comparisons are not mistaken for JSX', () => {
  const src = [
    "const [x, setX] = useState<string | null>(null);",
    'const y = a < b ? 1 : 2;',
    'function f<T>(v: T): T { return v; }',
    "export const A = () => <p>{t('led.title')}</p>;",
  ].join('\n');
  assert.deepEqual(texts(src), []);
});

test('nested elements and fragments are scanned', () => {
  const src = [
    'export const A = () => (',
    '  <>',
    "    <p>{t('a.b')}</p>",
    '    <span>Texte dur</span>',
    '  </>',
    ');',
  ].join('\n');
  assert.deepEqual(texts(src), ['jsx-text:Texte dur']);
});

test('comments and code strings are ignored', () => {
  const src = [
    "// <p>commentaire</p>",
    "const s = '<p>pas du JSX</p>';",
    "export const A = () => <p>{t('led.title')}{/* note */}</p>;",
  ].join('\n');
  assert.deepEqual(texts(src), []);
});
