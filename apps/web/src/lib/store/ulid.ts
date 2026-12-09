// ULID (Crockford base32): 48-bit timestamp + 80-bit randomness.
// Lexicographically sortable by creation time, which the ledger relies on
// for (occurred_at, id) ordering. Port of the spike's generator
// (spikes/week1-sync/run.py), made monotonic within a millisecond.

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

export function ulid(nowMs: number, rand: () => number): string {
  let out = encodeTime(nowMs);
  for (let i = 0; i < 16; i++) out += ENCODING[randValue(rand)];
  return out;
}

export function createUlidGenerator(
  now: () => number,
  rand: () => number,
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
