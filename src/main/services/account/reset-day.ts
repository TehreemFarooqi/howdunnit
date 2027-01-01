// When the account's limits start again, as the last read of the account said: a refusal carries no date, and the sentence for it names the day.

let last: string | null = null;

export function noteResetsAt(resetsAt: string | null): void {
  last = resetsAt;
}

/** Null when it is not known, or has passed and the account has not been read since. */
export function knownResetsAt(now: number = Date.now()): string | null {
  return last !== null && Date.parse(last) > now ? last : null;
}
