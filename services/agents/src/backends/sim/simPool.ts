import type { Token } from '../types.js';

export class SimRevert extends Error {
  constructor(errorName: string) {
    super(errorName);
    this.name = errorName;
  }
}

export class SimPool {
  #lcol: bigint;
  #lusd: bigint;

  constructor(lcol = 2000n * 100_000_000n, lusd = 1700n * 1_000_000n) {
    if (lcol <= 0n || lusd <= 0n) throw new SimRevert('InvalidAmount');
    this.#lcol = lcol;
    this.#lusd = lusd;
  }

  reserves(): [bigint, bigint] { return [this.#lcol, this.#lusd]; }
  spot() { return this.#lusd * 100_000_000n / this.#lcol; }

  quote(tokenIn: Token, amount: bigint) {
    if (amount < 0n) throw new SimRevert('InvalidAmount');
    const [reserveIn, reserveOut] = tokenIn === 'LCOL' ? [this.#lcol, this.#lusd] : [this.#lusd, this.#lcol];
    const adjusted = amount * 997n;
    return adjusted * reserveOut / (reserveIn * 1000n + adjusted);
  }

  swap(tokenIn: Token, amount: bigint, minOut: bigint) {
    if (amount <= 0n) throw new SimRevert('InvalidAmount');
    const out = this.quote(tokenIn, amount);
    if (out === 0n || out < minOut) throw new SimRevert('SlippageTooHigh');
    if (tokenIn === 'LCOL') {
      this.#lcol += amount;
      this.#lusd -= out;
    } else {
      this.#lusd += amount;
      this.#lcol -= out;
    }
    return out;
  }
}
