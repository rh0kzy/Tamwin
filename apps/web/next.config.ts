import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Fixture JSON lives at the repo root (fixtures/) and is imported by
  // src/lib/fixtures.ts, so the workspace root is the repo root, not apps/web.
  turbopack: {
    root: path.join(__dirname, '..', '..'),
  },
  // Baseline security headers (repo-hardening audit F15). No CSP/HSTS here:
  // CSP allowances for sql.js WASM + Next inline scripts need testing, and
  // HSTS belongs at the TLS terminator when serving over HTTPS.
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(), geolocation=()',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
