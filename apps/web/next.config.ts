import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Fixture JSON lives at the repo root (fixtures/) and is imported by
  // src/lib/fixtures.ts, so the workspace root is the repo root, not apps/web.
  turbopack: {
    root: path.join(__dirname, '..', '..'),
  },
};

export default nextConfig;
