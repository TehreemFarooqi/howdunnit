import { describe, expect, it } from 'vitest';
import { PAGE_HEADER, PageKeys } from '../../../../../src/main/services/notes/build/page-key';

describe('PageKeys', () => {
  it('gives a page a bucket from its stored page and 32 lowercase hex characters of key', () => {
    const k = new PageKeys(true);
    expect(k.headersFor('a', true)![PAGE_HEADER]).toMatch(/^update:[0-9a-f]{32}$/);
    expect(k.headersFor('b', false)![PAGE_HEADER]).toMatch(/^new:[0-9a-f]{32}$/);
  });

  it('gives a page the same key every time it is asked, and a different page a different key', () => {
    const k = new PageKeys(true);
    const first = k.headersFor('a', false)![PAGE_HEADER];
    expect(k.headersFor('a', false)![PAGE_HEADER]).toBe(first);
    expect(k.headersFor('b', false)![PAGE_HEADER]).not.toBe(first);
  });

  it('keeps the bucket chosen the first time, even if the page was stored since', () => {
    const k = new PageKeys(true);
    const first = k.headersFor('a', false)![PAGE_HEADER];
    expect(k.headersFor('a', true)![PAGE_HEADER]).toBe(first);
  });

  it('sends nothing when it is off', () => {
    expect(new PageKeys(false).headersFor('a', true)).toBeUndefined();
  });

  it('a new build starts with new keys', () => {
    expect(new PageKeys(true).headersFor('a', false)).not.toEqual(new PageKeys(true).headersFor('a', false));
  });
});
