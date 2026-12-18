import { randomBytes } from 'node:crypto';

export const PAGE_HEADER = 'x-howdunnit-page';
export type PageBucket = 'new' | 'update';

/**
 * One random key per topic page per build, sent with every request of that page's write so the account server counts the page once.
 * The bucket is fixed when the key is made: an update when the page had a stored page then, a new page otherwise. A retry of the
 * same page asks again and gets the same value, so a retry is never a second page. Nothing derived from the topic goes in the key.
 */
export class PageKeys {
  private readonly made = new Map<string, string>();
  constructor(
    private readonly on: boolean,
    private readonly random: () => string = () => randomBytes(16).toString('hex'),
  ) {}

  headersFor(topicId: string, hasStoredPage: boolean): Record<string, string> | undefined {
    if (!this.on) return undefined;
    let value = this.made.get(topicId);
    if (value === undefined) {
      const bucket: PageBucket = hasStoredPage ? 'update' : 'new';
      value = `${bucket}:${this.random()}`;
      this.made.set(topicId, value);
    }
    return { [PAGE_HEADER]: value };
  }
}
