// ULID (Crockford base32): 48-bit timestamp + 80-bit randomness.
// Lexicographically sortable by creation time, which the ledger relies on
// for (occurred_at, id) ordering. Port of the spike's generator
// (spikes/week1-sync/run.py), made monotonic within a millisecond.
//
// Entropy (F16): the default randomness source is crypto-strong —
// `globalThis.crypto.getRandomValues` (Node >= 19 and browser secure
// contexts), drawn in 256-byte pools per generator. Callers may inject
// their own `rand` only for deterministic fixtures/tests (the seed
// injects an LCG so a fresh seed reproduces the same ids; that is a
// reproducibility choice for sample data, not security entropy).
// Fallback: if `crypto.getRandomValues` is unavailable (e.g. a
// non-secure browser context), generation throws an explicit error —
// it never silently falls back to Math.random.

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encodeTime(timeMs: number): string {
  let time = timeMs;
  const chars: string[] = new Array(10);
  for (let i = 9; i >= 0; i--) {
    chars[i] = ENCODING[time % 32];
    time = Math.floor(time / 32);
  }
  return chars.join('');
}

const randValue = (rand: () => number): number =>
  Math.min(31, Math.max(0, Math.floor(rand() * 32)));

function createCryptoRandom(): () => number {
  let pool = new Uint8Array(0);
  let offset = 0;
  return (): number => {
    if (offset >= pool.length) {
      const cryptoObj = globalThis.crypto;
      if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
        throw new Error(
          'crypto.getRandomValues is unavailable: ULID generation requires ' +
            'a secure context (Node >= 19 or a browser secure context); ' +
            'refusing to fall back to Math.random',
        );
      }
      pool = new Uint8Array(256);
      cryptoObj.getRandomValues(pool);
      offset = 0;
    }
    return pool[offset++]! / 256;
  };
}

export function ulid(nowMs: number, rand: () => number = createCryptoRandom()): string {
  let out = encodeTime(nowMs);
  for (let i = 0; i < 16; i++) out += ENCODING[randValue(rand)];
  return out;
}

export function createUlidGenerator(
  now: () => number,
  rand: () => number = createCryptoRandom(),
): () => string {
  let lastTime = -1;
  let lastRandom: number[] = [];

  return (): string => {
    let time = now();
    if (time > lastTime) {
      lastTime = time;
      lastRandom = Array.from({ length: 16 }, () => randValue(rand));
    } else {
      time = lastTime;
      // Increment the 80-bit random component (base32, rightmost first).
      let i = 15;
      while (i >= 0 && lastRandom[i] === 31) {
        lastRandom[i] = 0;
        i--;
      }
      if (i < 0) {
        // Random space exhausted for this millisecond: bump the clock.
        lastTime += 1;
        time = lastTime;
        lastRandom = Array.from({ length: 16 }, () => randValue(rand));
      } else {
        lastRandom[i] += 1;
      }
    }
    return encodeTime(time) + lastRandom.map((v) => ENCODING[v]).join('');
  };
}
