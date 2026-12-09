'use client';

import { useEffect } from 'react';

/** Registers the offline service worker (production builds only). */
export function RegisterSW() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Offline shell is best-effort in this scaffold; the app itself
      // works without a service worker (see README).
    });
  }, []);
  return null;
}
