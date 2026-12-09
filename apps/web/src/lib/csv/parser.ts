/**
 * Tolerant RFC-4180-style CSV parser/serializer: quoted fields (commas,
 * quotes as "" and embedded newlines inside quotes), CRLF or LF line
 * endings, and a leading UTF-8 BOM (common in Excel exports).
 *
 * Row numbers used by the stock-level validation are *logical* record
 * numbers: the header is row 1, the first data record is row 2, even
 * when a quoted field spans physical lines.
 */
/** Hardening caps (repo-hardening audit F12): refuse oversized imports
 * instead of holding an unbounded file in memory. */
export const MAX_CSV_CHARS = 5_000_000;
export const MAX_CSV_ROWS = 10_000;

export function parseCsv(text: string): string[][] {
  const input = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (input.length > MAX_CSV_CHARS) {
    throw new Error(
      `CSV input too large: ${input.length} characters exceeds the ${MAX_CSV_CHARS} character limit`,
    );
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;

  const endField = () => {
    row.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
    if (rows.length > MAX_CSV_ROWS) {
      throw new Error(
        `CSV input too large: exceeds the ${MAX_CSV_ROWS} row limit`,
      );
    }
  };

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && !fieldStarted && field === '') {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      endRow();
    } else if (ch === '\n') {
      endRow();
    } else {
      field += ch;
      fieldStarted = true;
    }
  }
  if (inQuotes) {
    throw new Error(`unterminated quoted field in CSV record ${rows.length + 1}`);
  }
  // Flush the last record only when the input does not end on a line
  // break (a trailing newline must not invent an empty row).
  if (fieldStarted || field !== '' || row.length > 0) {
    endRow();
  }
  return rows;
}

function escapeField(field: string): string {
  // CSV formula injection (audit F12): a cell starting with =, +, - or @
  // (optionally after leading blanks/tabs) can execute as a formula when
  // the export is opened in a spreadsheet. Prefix it with a quote so it
  // stays text. Plain signed numbers (e.g. qty -45/+120 in exports) are
  // left alone so export -> import round-trips keep working.
  const trimmedStart = field.replace(/^[ \t]+/, '');
  const isPlainNumber = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmedStart);
  const startsWithFormulaChar =
    /^[=+\-@]/.test(trimmedStart) || field.startsWith('\t') || field.startsWith('\r');
  const safe =
    startsWithFormulaChar && !isPlainNumber ? `'${field}` : field;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

/** Serialize rows with CRLF endings (Excel-friendly) and RFC quoting. */
export function serializeCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(escapeField).join(',')).join('\r\n') + '\r\n';
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * Strict ISO-8601 date or date-time check. `Date.parse` alone accepts
 * sloppy strings ("Dec 9 2026") and the regex alone would accept
 * 2026-13-40, so both gates apply.
 */
export function isIsoDateOrDateTime(value: string): boolean {
  const date = ISO_DATE_RE.exec(value);
  const dateTime = ISO_DATETIME_RE.exec(value);
  if (!date && !dateTime) return false;
  return !Number.isNaN(Date.parse(value));
}

/** Normalize a valid ISO date/date-time to canonical UTC ISO, else null. */
export function normalizeIsoDateTime(value: string): string | null {
  if (!isIsoDateOrDateTime(value)) return null;
  return new Date(value).toISOString();
}
