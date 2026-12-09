import type { EventType } from '../types.ts';
import { isIsoDateOrDateTime } from '../csv/parser.ts';
import { sha256Hex } from '../csv/sha256.ts';

/**
 * QR voucher payload format v1 (spec D-4, the paper bridge).
 *
 * The encoded text is JSON:
 *   {v:1, event_id, ref_doc, sku, qty, type, issued_at, device_id, checksum}
 * `qty` mirrors the ledger's signed quantity (qty_signed convention:
 * receipt positive, issue negative). `checksum` is the first 16 hex
 * chars of SHA-256 over the canonical payload JSON (fixed key order,
 * without the checksum field).
 *
 * HONEST LIMIT: the checksum is keyless. It catches typos, truncated
 * scans and casual tampering of a printed copy — anyone can recompute
 * it, so it is NOT a signature and proves nothing about who issued
 * the payload. Authenticity would need a key/signature, out of scope.
 */

export const QR_PAYLOAD_VERSION = 1 as const;
/** Encoded payloads longer than this (UTF-8 bytes) are rejected. */
export const MAX_QR_PAYLOAD_LENGTH = 1024;

export type QrErrorCode =
  | 'too_large'
  | 'malformed_json'
  | 'invalid_shape'
  | 'unsupported_version'
  | 'missing_field'
  | 'unknown_field'
  | 'invalid_field'
  | 'checksum_mismatch'
  | 'detector_unavailable'
  | 'no_barcode_found'
  | 'detector_error'
  | 'generation_failed';

export class QrPayloadError extends Error {
  readonly code: QrErrorCode;
  readonly field?: string;

  constructor(code: QrErrorCode, message: string, field?: string) {
    super(message);
    this.name = 'QrPayloadError';
    this.code = code;
    this.field = field;
  }
}

export interface QrPayloadV1 {
  v: 1;
  event_id: string;
  ref_doc: string;
  sku: string;
  qty: number;
  type: EventType;
  issued_at: string;
  device_id: string;
}

export type QrPayloadInput = Omit<QrPayloadV1, 'v'> & { v?: 1 };

export type ParseScannedResult =
  | { ok: true; payload: QrPayloadV1 }
  | { ok: false; error: { code: QrErrorCode; message: string; field?: string } };

const FIELD_ORDER = [
  'v',
  'event_id',
  'ref_doc',
  'sku',
  'qty',
  'type',
  'issued_at',
  'device_id',
] as const;

const EVENT_TYPES: readonly string[] = ['receipt', 'issue', 'transfer', 'adjust', 'expire'];
const STRING_FIELDS = ['event_id', 'ref_doc', 'sku', 'device_id'] as const;
const MAX_STRING_FIELD_LENGTH = 128;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function canonicalCoreJson(core: QrPayloadV1): string {
  return JSON.stringify({
    v: core.v,
    event_id: core.event_id,
    ref_doc: core.ref_doc,
    sku: core.sku,
    qty: core.qty,
    type: core.type,
    issued_at: core.issued_at,
    device_id: core.device_id,
  });
}

/** Truncated SHA-256 checksum (16 hex chars) over the canonical payload. */
export async function computePayloadChecksum(core: QrPayloadV1): Promise<string> {
  return (await sha256Hex(canonicalCoreJson(core))).slice(0, 16);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate a decoded/encode-input object into a canonical core payload.
 * `withChecksum` additionally requires and format-checks `checksum`
 * (returned separately so decodePayload can compare it).
 */
function validateCore(
  input: unknown,
  withChecksum: boolean,
): { core: QrPayloadV1; checksum?: string } {
  if (!isPlainObject(input)) {
    throw new QrPayloadError('invalid_shape', 'payload must be a JSON object');
  }
  if ('v' in input && input.v !== QR_PAYLOAD_VERSION) {
    throw new QrPayloadError(
      'unsupported_version',
      `unsupported payload version ${JSON.stringify(input.v)} (expected 1)`,
      'v',
    );
  }
  const allowed = new Set<string>([
    ...FIELD_ORDER,
    ...(withChecksum ? ['checksum'] : []),
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw new QrPayloadError('unknown_field', `unknown payload field "${key}"`, key);
    }
  }
  const required: string[] = withChecksum
    ? [...FIELD_ORDER, 'checksum']
    : [...FIELD_ORDER.filter((f) => f !== 'v')];
  for (const field of required) {
    if (!(field in input)) {
      throw new QrPayloadError('missing_field', `missing payload field "${field}"`, field);
    }
  }

  for (const field of STRING_FIELDS) {
    const value = input[field];
    if (
      typeof value !== 'string' ||
      value.trim() === '' ||
      value.length > MAX_STRING_FIELD_LENGTH ||
      CONTROL_CHARS_RE.test(value)
    ) {
      throw new QrPayloadError(
        'invalid_field',
        `"${field}" must be a non-empty string of at most ${MAX_STRING_FIELD_LENGTH} chars without control characters`,
        field,
      );
    }
  }

  const qty = input.qty;
  if (typeof qty !== 'number' || !Number.isSafeInteger(qty) || qty === 0) {
    throw new QrPayloadError(
      'invalid_field',
      '"qty" must be a non-zero safe integer (signed, ledger convention)',
      'qty',
    );
  }

  const type = input.type;
  if (typeof type !== 'string' || !EVENT_TYPES.includes(type)) {
    throw new QrPayloadError(
      'invalid_field',
      `"type" must be one of ${EVENT_TYPES.join(', ')}`,
      'type',
    );
  }

  const issuedAt = input.issued_at;
  if (typeof issuedAt !== 'string' || !isIsoDateOrDateTime(issuedAt)) {
    throw new QrPayloadError(
      'invalid_field',
      '"issued_at" must be an ISO 8601 date-time',
      'issued_at',
    );
  }

  let checksum: string | undefined;
  if (withChecksum) {
    checksum = input.checksum as string;
    if (typeof checksum !== 'string' || !/^[0-9a-f]{16}$/.test(checksum)) {
      throw new QrPayloadError(
        'invalid_field',
        '"checksum" must be 16 lower-case hex characters',
        'checksum',
      );
    }
  }

  const core: QrPayloadV1 = {
    v: 1,
    event_id: input.event_id as string,
    ref_doc: input.ref_doc as string,
    sku: input.sku as string,
    qty,
    type: type as EventType,
    issued_at: issuedAt,
    device_id: input.device_id as string,
  };
  return { core, checksum };
}

/** Validate a payload and encode it as canonical JSON text for a QR code. */
export async function encodePayload(input: QrPayloadInput): Promise<string> {
  const { core } = validateCore(input, false);
  const checksum = await computePayloadChecksum(core);
  return JSON.stringify({ ...core, checksum });
}

/**
 * Decode and fully validate scanned text. Throws QrPayloadError with a
 * stable `code` (too_large / malformed_json / unsupported_version /
 * unknown_field / missing_field / invalid_field / checksum_mismatch).
 */
export async function decodePayload(text: string): Promise<QrPayloadV1> {
  if (typeof text !== 'string') {
    throw new QrPayloadError('invalid_shape', 'payload text must be a string');
  }
  if (new TextEncoder().encode(text).length > MAX_QR_PAYLOAD_LENGTH) {
    throw new QrPayloadError(
      'too_large',
      `payload exceeds ${MAX_QR_PAYLOAD_LENGTH} bytes`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new QrPayloadError('malformed_json', 'payload is not valid JSON');
  }
  const { core, checksum } = validateCore(parsed, true);
  const expected = await computePayloadChecksum(core);
  if (checksum !== expected) {
    throw new QrPayloadError(
      'checksum_mismatch',
      'checksum mismatch: payload was altered or corrupted',
      'checksum',
    );
  }
  return core;
}

/** Non-throwing decode for scanner/manual-entry flows. */
export async function parseScanned(text: unknown): Promise<ParseScannedResult> {
  try {
    const payload = await decodePayload(text as string);
    return { ok: true, payload };
  } catch (err) {
    if (err instanceof QrPayloadError) {
      return {
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.field ? { field: err.field } : {}),
        },
      };
    }
    return {
      ok: false,
      error: {
        code: 'invalid_shape',
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}
