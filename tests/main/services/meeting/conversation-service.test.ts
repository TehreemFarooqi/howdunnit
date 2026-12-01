import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { topicSearchForProject } from '../../../../src/main/services/meeting/conversation-search';
import { createFixtureProject } from '../../../helpers/fixture-project';
import { tempDir } from '../../../helpers/temp';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

let dbPath: string;
beforeAll(async () => {
  const fx = createFixtureProject(tempDir('conv-'));
  dbPath = join(fx.base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath, claudeDir: fx.claudeDir });
  const s = new Store(dbPath);
  const tree = new NoteTree(s);
  const base = { links: [], related: [], model: 'm' };
  tree.put({
    id: 'system',
    kind: 'system',
    parent: null,
    title: 'Overview',
    text: '## What\nA job service for queue claiming and billing.',
    status: 'ok',
    ...base,
  });
  tree.attachChild('system', {
    id: 'claiming',
    kind: 'feature',
    title: 'Claiming jobs',
    text: '## What\nWorkers claim jobs from the queue.',
    status: 'ok',
    ...base,
  });
  tree.attachChild('system', {
    id: 'billing',
    kind: 'feature',
    title: 'Billing invoices',
    text: '## What\nBilling creates invoices monthly.',
    status: 'ok',
    ...base,
  });
  tree.attachChild('system', {
    id: 'broken',
    kind: 'feature',
    title: 'Queue broken',
    text: '## What\nqueue queue queue claim',
    status: 'failed',
    ...base,
  });
  s.close();
});
afterAll(() => undefined);

const deps = () => ({ indexPath: () => dbPath, exists: () => true, open: (p: string) => new Store(p) });

describe('topic search over the notes', () => {
  it('returns feature notes that match, never the overview or a failed note', () => {
    const hits = topicSearchForProject('p', 'how do workers claim jobs from the queue', deps());
    expect(hits.map((h) => h.id)).toEqual(['claiming']);
    expect(hits[0].title).toBe('Claiming jobs');
  });

  it('returns a feature page and ignores a stored row of an unknown kind', () => {
    const s = new Store(dbPath);
    const tree = new NoteTree(s);
    const base = { links: [], related: [], model: 'm', status: 'ok' };
    tree.attachChild('system', {
      id: 'checkout-flow',
      kind: 'feature',
      title: 'Checkout flow',
      text: '## What\nA customer completes the checkout and pays by card.',
      ...base,
    });
    tree.attachChild('system', {
      id: 'checkout-flow--detail',
      kind: 'deep' as never,
      title: 'Checkout flow: detail',
      text: '## What\nThe checkout retries card payments three times.',
      ...base,
    });
    s.close();
    try {
      const hits = topicSearchForProject('p', 'the customer completes the checkout and pays by card', deps());
      // Common words also match the queue page's sections, so only the lead and the absence of the detail page are asserted.
      expect(hits[0].id).toBe('checkout-flow');
      expect(hits.map((h) => h.id)).not.toContain('checkout-flow--detail');
      expect(hits[0].title).toBe('Checkout flow');
    } finally {
      const c = new Store(dbPath);
      new NoteTree(c).remove('checkout-flow');
      c.close();
    }
  });

  it('returns at most 2', () => {
    const hits = topicSearchForProject('p', 'billing invoices and claiming jobs from the queue', deps());
    expect(hits.length).toBeLessThanOrEqual(2);
    expect(hits.map((h) => h.id).sort()).toEqual(['billing', 'claiming']);
  });

  it('no index, no notes, or a failure gives nothing', () => {
    expect(topicSearchForProject('p', 'queue', { ...deps(), exists: () => false })).toEqual([]);
    expect(
      topicSearchForProject('p', 'queue', {
        ...deps(),
        open: () => {
          throw new Error('x');
        },
      }),
    ).toEqual([]);
    expect(topicSearchForProject('p', 'zzzz qqqq', deps())).toEqual([]);
  });
});
