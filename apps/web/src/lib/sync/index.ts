// Pure TS sync core: anti-entropy diff/merge, fork detection, resolution
// builders and store<->wire conversions. No UI, no network, no store I/O —
// wiring to the hub and to LedgerStore belongs to the integration slice.

export * from './types.ts';
export * from './sync.ts';
export * from './resolution.ts';
export * from './wire.ts';
