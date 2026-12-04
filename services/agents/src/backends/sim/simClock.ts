export class SimClock {
  #now: number;

  constructor(start = 0) {
    if (!Number.isSafeInteger(start) || start < 0) throw new RangeError('Invalid start time');
    this.#now = start;
  }

  now() { return this.#now; }

  advance(seconds = 1) {
    if (!Number.isSafeInteger(seconds) || seconds < 0 || !Number.isSafeInteger(this.#now + seconds)) {
      throw new RangeError('Invalid simulated time increment');
    }
    this.#now += seconds;
    return this.#now;
  }
}

export function seededRandom(seed: number) {
  if (!Number.isSafeInteger(seed)) throw new RangeError('Invalid seed');
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let word = Math.imul(state ^ (state >>> 15), state | 1);
    word ^= word + Math.imul(word ^ (word >>> 7), word | 61);
    return ((word ^ (word >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}
