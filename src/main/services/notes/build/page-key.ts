import { randomBytes } from 'node:crypto';
import type { NoteTree } from '../../../brain/understand/tree';

export const PAGE_HEADER = 'x-howdunnit-page';
/** A topic page counts as an update exactly when a live (not dropped) page is stored for it, whatever the topic's own status says. The one rule the page header and the plan fit share. */
export const hasLivePage = (tree: NoteTree, topicId: string): boolean => {
  const node = tree.node(topicId);
  return node !== null && node !== undefined && node.status !== 'dropped';
};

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

  /** The key an earlier build made for a page that was not stored. */
  keep(topicId: string, value: string): void {
    if (!this.made.has(topicId)) this.made.set(topicId, value);
  }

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

  /** The header of one request that writes several pages: the key of each, separated by commas. */
  headersForAll(pages: ReadonlyArray<{ id: string; stored: boolean }>): Record<string, string> | undefined {
    const keys = pages.flatMap((p) => this.headersFor(p.id, p.stored)?.[PAGE_HEADER] ?? []);
    return keys.length > 0 ? { [PAGE_HEADER]: keys.join(',') } : undefined;
  }
}
