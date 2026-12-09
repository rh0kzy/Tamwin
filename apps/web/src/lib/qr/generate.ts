import QRCode from 'qrcode';
import {
  MAX_QR_PAYLOAD_LENGTH,
  QrPayloadError,
  encodePayload,
  type QrPayloadInput,
} from './payload.ts';

export interface GenerateQrOptions {
  width?: number;
  margin?: number;
  errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
}

/**
 * Render a QR code PNG data URL (`data:image/png;base64,...`) for a
 * payload object or an already-encoded payload string. Pure JS via
 * the `qrcode` package (browser + Node builds). Throws
 * QrPayloadError(too_large | generation_failed | invalid_field ...).
 */
export async function generateQrDataUrl(
  input: string | QrPayloadInput,
  options: GenerateQrOptions = {},
): Promise<string> {
  const text = typeof input === 'string' ? input : await encodePayload(input);
  if (new TextEncoder().encode(text).length > MAX_QR_PAYLOAD_LENGTH) {
    throw new QrPayloadError(
      'too_large',
      `QR payload exceeds ${MAX_QR_PAYLOAD_LENGTH} bytes`,
    );
  }
  try {
    return await QRCode.toDataURL(text, {
      width: options.width ?? 512,
      margin: options.margin ?? 2,
      errorCorrectionLevel: options.errorCorrectionLevel ?? 'M',
    });
  } catch (err) {
    throw new QrPayloadError(
      'generation_failed',
      `QR generation failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
