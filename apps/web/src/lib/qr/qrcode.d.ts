// Minimal typings for the `qrcode` package (it ships no types).
// Only the surface this lib uses is declared.
declare module 'qrcode' {
  export interface QRCodeOptions {
    margin?: number;
    width?: number;
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
    color?: { dark?: string; light?: string };
  }

  export interface QRCode {
    toDataURL(text: string, options?: QRCodeOptions): Promise<string>;
  }

  const QRCode: QRCode;
  export default QRCode;
}
