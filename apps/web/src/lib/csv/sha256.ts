const HEX = '0123456789abcdef';

/**
 * Lower-case hex SHA-256 of a UTF-8 string, via the platform
 * `crypto.subtle` (available in browsers and Node >= 20). Used for
 * backup integrity and QR payload checksums — integrity against
 * accidents/tampering of a copy, never as a signature (see qr lib).
 */
export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('crypto.subtle unavailable: SHA-256 needs a secure context (https or localhost)');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  let out = '';
  for (const byte of new Uint8Array(digest)) {
    out += HEX[byte >> 4] + HEX[byte & 0x0f];
  }
  return out;
}
