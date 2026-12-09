import {
  parseScanned,
  type ParseScannedResult,
} from './payload.ts';

/**
 * Camera scan-back glue (spec D-4) — deliberately tiny: no UI, no
 * getUserMedia loop here. The caller owns the video element / ImageBitmap
 * source and passes it in. Detection uses the browser BarcodeDetector
 * API when present.
 *
 * HONEST LIMITS: BarcodeDetector requires a secure context (https or
 * localhost) and Chromium; elsewhere (Firefox/Safari/Node) it is
 * unavailable and callers must use the manual-entry fallback
 * (parseManualEntry). A detected code is only as trustworthy as its
 * keyless checksum — see payload.ts.
 */

export interface DetectedBarcode {
  rawValue?: unknown;
}

export interface BarcodeDetectorLike {
  detect(source: unknown): Promise<readonly DetectedBarcode[]>;
}

type BarcodeDetectorCtor = new (options?: {
  formats?: string[];
}) => BarcodeDetectorLike;

function globalBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  const ctor = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
  return typeof ctor === 'function' ? (ctor as BarcodeDetectorCtor) : null;
}

/** True when BarcodeDetector exists and the page is a secure context. */
export function isBarcodeDetectorAvailable(): boolean {
  if (!globalBarcodeDetectorCtor()) return false;
  const secure = (globalThis as { isSecureContext?: unknown }).isSecureContext;
  return secure === undefined || secure === true;
}

export function createBarcodeDetector(): BarcodeDetectorLike | null {
  if (!isBarcodeDetectorAvailable()) return null;
  const Ctor = globalBarcodeDetectorCtor();
  if (!Ctor) return null;
  try {
    return new Ctor({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

/**
 * Detect a QR code in `source` (ImageBitmap, HTMLVideoElement, canvas…)
 * and validate it via parseScanned. Never throws: missing detector,
 * no code in frame, and detector errors all return typed results.
 */
export async function detectQrCode(
  source: unknown,
  detector?: BarcodeDetectorLike,
): Promise<ParseScannedResult> {
  const active = detector ?? createBarcodeDetector();
  if (!active) {
    return {
      ok: false,
      error: {
        code: 'detector_unavailable',
        message:
          'BarcodeDetector unavailable (needs Chromium in a secure context: https or localhost); use manual entry',
      },
    };
  }
  let barcodes: readonly DetectedBarcode[];
  try {
    barcodes = await active.detect(source);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'detector_error',
        message: `BarcodeDetector failed: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
  const found = barcodes.find(
    (b) => typeof b?.rawValue === 'string' && b.rawValue.trim() !== '',
  );
  if (!found) {
    return {
      ok: false,
      error: { code: 'no_barcode_found', message: 'no QR/barcode found in source' },
    };
  }
  return parseScanned(found.rawValue as string);
}

/** Manual-entry fallback: typed/pasted payload text -> validated payload. */
export function parseManualEntry(text: unknown): Promise<ParseScannedResult> {
  const trimmed = typeof text === 'string' ? text.trim() : text;
  return parseScanned(trimmed);
}
