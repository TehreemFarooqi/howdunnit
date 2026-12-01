// A counting limit on how many runs go at once. The build's page pool runs up to four pages side by side; a page traced by several
// runs shares this limit with every other page, so the build never has more of those runs going than the pool's size, whichever pages
// they belong to. The limit can be lowered while runs are waiting (a rate limit halves the pool).

export class Limiter {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private max: number) {}

  setMax(n: number): void {
    this.max = Math.max(1, Math.floor(n));
    this.wake();
  }

  /** Runs `fn` when a place is free and frees it afterwards, whatever `fn` does. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this.wake();
    }
  }

  private wake(): void {
    while (this.waiting.length > 0 && this.active < this.max) {
      this.active += 1;
      this.waiting.shift()!();
    }
  }
}
