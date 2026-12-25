import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../../src/main/brain/index/store';
import { declinedIds } from '../../../../../src/main/brain/understand/guide/kept';
import { markStaleNotes } from '../../../../../src/main/brain/understand/refresh';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { AnswerRefusedError } from '../../../../../src/main/services/llm/provider';
import { buildNotes, ERROR_TEXT } from '../../../../../src/main/services/notes/build/orchestrator';
import { CHAPTERS } from '../../../../../src/main/services/notes/build/stage-guide';
import { indexedProject } from '../../../../helpers/guide';
import { guideAgent, type GuideCall } from '../../../../helpers/guide-agent';
import { buildDeps } from '../../../../helpers/staged-agent';

// What a preparation does with what the provider's safety rules will not let it write.

const PARTS = [
  { title: 'Sorting', file: 'src/sorter.py' },
  { title: 'Shipping', file: 'src/shipper.py' },
  { title: 'Billing', file: 'src/billing.py' },
];
const code = (version = 1) => `def work(x):\n    return x + ${version}\n`;

let project: Awaited<ReturnType<typeof indexedProject>>;
beforeEach(async () => {
  project = await indexedProject(Object.fromEntries(PARTS.map((p) => [p.file, code()])));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** A preparation in which the calls `declines` names are declined, and what is stored after it. */
async function prepare<T = undefined>(declines: (c: GuideCall) => boolean = () => false, look?: (store: Store) => T) {
  const agent = guideAgent({
    parts: PARTS,
    onCall: (c) => {
      if (declines(c)) throw new AnswerRefusedError('declined');
    },
  });
  const store = new Store(project.dbPath);
  try {
    const out = await buildNotes(buildDeps(store, { run: agent.run }));
    return { out, agent, seen: look?.(store) as T };
  } finally {
    store.close();
  }
}

function read<T>(fn: (store: Store) => T): T {
  const store = new Store(project.dbPath);
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

const billing = (c: GuideCall): boolean => c.kind === 'parts' && c.titles.includes('Billing');
const state = (store: Store) => ({
  declined: declinedIds(store),
  billing: store.notes.get('billing'),
  topics: Object.fromEntries(store.topics.all().map((t) => [t.id, t.status])),
  rests: store.anchors.ofNote('billing').map((a) => a.rel),
});

describe('an opening that is declined', () => {
  it('is asked for once more', async () => {
    let n = 0;
    const r = await prepare((c) => c.kind === 'opening' && ++n === 1);
    expect(r.out.reason).toBe('finished');
    expect(r.agent.of('opening')).toHaveLength(2);
  });

  it('declined twice ends the preparation and says so', async () => {
    const r = await prepare((c) => c.kind === 'opening');
    expect(r.out.reason).toBe('error');
    expect(r.out.message).toContain(ERROR_TEXT.declined.replace(/\.$/, ''));
    expect(r.agent.of('opening')).toHaveLength(2);
  });
});

describe('a part that is declined', () => {
  it('is asked for alone when it was one of several, and only it gets a text that says so, naming its files', async () => {
    const r = await prepare(billing, state);
    expect(r.out.reason).toBe('finished');
    const asked = r.agent.of('parts').map((c) => c.titles);
    // Two calls; the one with Billing is declined, and its parts are then asked one by one.
    const group = asked.slice(0, 2).find((t) => t.includes('Billing'))!;
    expect(asked.slice(2)).toEqual(group.length > 1 ? group.map((t) => [t]) : []);
    expect(r.seen.billing!.text).toMatch(/declined/);
    expect(r.seen.billing!.text).toContain('`src/billing.py`');
    expect(r.seen.topics).toEqual({ sorting: 'written', shipping: 'written', billing: 'written' });
    expect(r.seen.declined).toEqual(['billing']);
    expect(r.seen.rests).toEqual(['src/billing.py']);
    expect(read((s) => s.notes.get('shipping')!.text)).not.toMatch(/declined/);
  });

  it('is not asked for again while its files are as they were', async () => {
    await prepare(billing);
    const next = await prepare(billing);
    expect(next.agent.of('parts')).toEqual([]);
    expect(next.agent.of('refresh')).toEqual([]);
  });

  it('is written again, whole, once a file of it changes, and leaves the record then', async () => {
    await prepare(billing);
    project.write('src/billing.py', code(2));
    await project.sync();
    expect(read((s) => markStaleNotes(s).stale.map((x) => x.id))).toContain('billing');

    const next = await prepare(undefined, state);
    expect(next.agent.of('parts').map((c) => c.titles)).toEqual([['Billing']]);
    expect(next.seen.billing!.text).not.toMatch(/declined/);
    expect(next.seen.billing!.status).toBe('ok');
    expect(next.seen.declined).toEqual([]);
  });

  it('stays on record when it is declined again after a change', async () => {
    await prepare(billing);
    project.write('src/billing.py', code(2));
    await project.sync();
    read((s) => markStaleNotes(s));
    const next = await prepare(billing, state);
    expect(next.out.reason).toBe('finished');
    expect(next.seen.declined).toEqual(['billing']);
    expect(next.seen.billing!.status).toBe('ok');
  });

  it('is off the record with deleted notes', async () => {
    await prepare(billing);
    read((s) => new NoteTree(s).clear());
    expect(read(declinedIds)).toEqual([]);
  });

  it('is there with every other, and with the system page, when all of them are declined', async () => {
    const r = await prepare(
      (c) => c.kind === 'parts',
      (s) => ({ system: s.notes.get('system'), declined: declinedIds(s) }),
    );
    expect(r.out.reason).toBe('finished');
    expect(r.seen.system).toBeDefined();
    expect([...r.seen.declined].sort()).toEqual(['billing', 'shipping', 'sorting']);
  });
});

describe('closing chapters that are declined', () => {
  it('each get a text that says so, and are not asked for again', async () => {
    const chapters = (c: GuideCall) => c.kind === 'chapters';
    const r = await prepare(chapters, (s) => ({ text: s.notes.get('settings')!.text, declined: declinedIds(s) }));
    expect(r.out.reason).toBe('finished');
    expect(r.agent.of('chapters')).toHaveLength(1);
    for (const c of CHAPTERS) expect(r.seen.text).toContain(`## ${c}\n\n`);
    expect(r.seen.text.match(/declined/g)).toHaveLength(CHAPTERS.length);
    expect(r.seen.declined).toEqual([...CHAPTERS]);
    expect((await prepare(chapters)).agent.of('chapters')).toEqual([]);
  });
});

describe('changed paragraphs that are declined', () => {
  async function changed(rel = 'src/billing.py') {
    await prepare();
    project.write(rel, code(2));
    await project.sync();
    read((s) => markStaleNotes(s));
  }
  const refresh = (c: GuideCall) => c.kind === 'refresh';

  it('keep their old text and stay out of date, and the preparation ends by saying so once the rest is done', async () => {
    await changed();
    const before = read((s) => s.notes.get('billing')!.text);
    const r = await prepare(refresh, (s) => ({
      note: s.notes.get('billing')!,
      unread: s.entries.unreadCount(),
    }));
    expect(r.out.reason).toBe('error');
    expect(r.out.message).toContain(ERROR_TEXT.declined.replace(/\.$/, ''));
    expect(r.seen.note.text).toBe(before);
    expect(r.seen.note.status).toBe('stale');
    // The files, which are gone through beside it, were all read.
    expect(r.agent.of('files').length).toBeGreaterThan(0);
    expect(r.seen.unread).toBe(0);
    // A run asks for what was declined once.
    expect(r.agent.of('refresh')).toHaveLength(1);
  });

  it('stop nothing else: a part that is missing is still written', async () => {
    await changed();
    read((s) => {
      new NoteTree(s).remove('sorting');
      s.topics.setTopicState('sorting', { status: 'planned' });
    });
    const r = await prepare(refresh, (s) => s.notes.get('sorting'));
    expect(r.out.reason).toBe('error');
    expect(r.seen).toBeDefined();
  });
});
