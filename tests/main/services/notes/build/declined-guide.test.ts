import { errorText } from '../../../../../src/main/services/notes/build/messages';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../../src/main/brain/index/store';
import { declinedIds } from '../../../../../src/main/brain/understand/guide/kept';
import { guidePassageTexts } from '../../../../../src/main/brain/lookup/load';
import { markStaleNotes } from '../../../../../src/main/brain/understand/refresh';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { AnswerRefusedError } from '../../../../../src/main/services/llm/provider';
import { buildNotes, ERROR_TEXT } from '../../../../../src/main/services/notes/build/orchestrator';
import { CHAPTERS } from '../../../../../src/main/services/notes/build/stage-guide';
import { indexedProject } from '../../../../helpers/guide';
import { chaptersText, guideAgent, openingText, type GuideCall } from '../../../../helpers/guide-agent';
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
async function prepare<T = undefined>(
  declines: (c: GuideCall) => boolean = () => false,
  look?: (store: Store) => T,
  refusal: () => Error = () => new AnswerRefusedError('declined'),
) {
  const agent = guideAgent({
    parts: PARTS,
    onCall: (c) => {
      if (declines(c)) throw refusal();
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

describe('what a declined overview is called', () => {
  it('names the overview, and another model only where one can be chosen', () => {
    for (const provider of ['anthropic', 'howdunnit']) expect(errorText('declined', provider, 'm')).toMatch(/overview/);
    expect(errorText('declined', 'anthropic', 'm')).toMatch(/model in Settings/);
    expect(errorText('declined', 'howdunnit', 'm')).not.toMatch(/model/);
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
  const chapters = (c: GuideCall) => c.kind === 'chapters';
  const settings = (s: Store) => ({ text: s.notes.get('settings')!.text, declined: declinedIds(s) });

  it('are asked for one by one, and each gets a text that says so and is not asked for again', async () => {
    const r = await prepare(chapters, settings);
    expect(r.out.reason).toBe('finished');
    expect(r.agent.of('chapters').map((c) => c.titles)).toEqual([[], ...CHAPTERS.map((c) => [c])]);
    for (const c of CHAPTERS) expect(r.seen.text).toContain(`## ${c}\n\n`);
    expect(r.seen.text.match(/declined/g)).toHaveLength(CHAPTERS.length);
    expect([...r.seen.declined].sort()).toEqual([...CHAPTERS].sort());
    expect((await prepare(chapters)).agent.of('chapters')).toEqual([]);
  });

  it('are written when only the call for all of them was declined', async () => {
    const r = await prepare((c) => chapters(c) && c.titles.length === 0, settings);
    expect(r.seen.text).not.toMatch(/declined/);
    expect(r.seen.declined).toEqual([]);
  });

  it('get that text only where declined alone, and it is not given to answers', async () => {
    const [refused] = CHAPTERS;
    const r = await prepare(
      (c) => chapters(c) && (c.titles.length === 0 || c.titles[0] === refused),
      (s) => ({ ...settings(s), passages: guidePassageTexts(s) }),
    );
    expect(r.seen.declined).toEqual([refused]);
    expect(r.seen.text.match(/declined/g)).toHaveLength(1);
    expect(r.seen.passages.filter((p) => /declined/.test(p))).toEqual([]);
    expect(r.seen.passages.some((p) => p.startsWith(CHAPTERS[1]))).toBe(true);
  });

  it('is asked for by itself when it was the one chapter still missing', async () => {
    let n = 0;
    const agent = guideAgent({
      parts: PARTS,
      reply: (c) => (c.kind === 'chapters' && ++n === 1 ? chaptersText(CHAPTERS.slice(0, -1)) : undefined),
      onCall: (c) => {
        if (c.kind === 'chapters' && n === 1 && c.titles.length === 0) throw new AnswerRefusedError('declined');
      },
    });
    const store = new Store(project.dbPath);
    try {
      await buildNotes(buildDeps(store, { run: agent.run }));
      expect(declinedIds(store)).toEqual([]);
      expect(store.notes.get('settings')!.text).not.toMatch(/declined/);
    } finally {
      store.close();
    }
    expect(agent.of('chapters').at(-1)!.titles).toEqual([CHAPTERS.at(-1)]);
  });
});

describe('a declined part that new files add to', () => {
  it('is still on record as declined', async () => {
    await prepare(billing);
    project.write(
      'src/newthing.py',
      Array.from({ length: 80 }, (_, i) => `def work${i}(x):\n    return x\n`).join('\n'),
    );
    await project.sync();
    read((s) => markStaleNotes(s));
    const agent = guideAgent({
      parts: PARTS,
      reply: (c) => (c.kind === 'refresh' ? '=== add to: Billing\nNew things are in `src/newthing.py`.' : undefined),
    });
    const store = new Store(project.dbPath);
    try {
      await buildNotes(buildDeps(store, { run: agent.run }));
      expect(store.notes.get('billing')!.text).toContain('New things');
      expect(declinedIds(store)).toEqual(['billing']);
    } finally {
      store.close();
    }
  });
});

describe('changed paragraphs that are declined', () => {
  async function changed(...rels: string[]) {
    await prepare();
    for (const rel of rels) project.write(rel, code(2));
    await project.sync();
    read((s) => markStaleNotes(s));
  }
  const refresh = (c: GuideCall) => c.kind === 'refresh';
  const billingRefresh = (c: GuideCall) => refresh(c) && c.titles.includes('Billing');
  const status = (s: Store) => ({ billing: s.notes.get('billing')!.status, shipping: s.notes.get('shipping')!.status });

  it('keep their old text and stay out of date, and the preparation finishes and says so', async () => {
    await changed('src/billing.py');
    const before = read((s) => s.notes.get('billing')!.text);
    const r = await prepare(refresh, (s) => s.notes.get('billing')!);
    expect(r.out.reason).toBe('finished');
    expect(r.out.message).not.toMatch(/declined/); // the card says it, on its own line
    expect(r.seen.text).toBe(before);
    expect(r.seen.status).toBe('stale');
    expect(r.agent.of('refresh')).toHaveLength(1);
  });

  it('are asked about page by page when a call held several, so the others are written', async () => {
    await changed('src/billing.py', 'src/shipper.py');
    const r = await prepare(billingRefresh, status);
    const asked = r.agent.of('refresh').map((c) => [...c.titles].sort().join());
    expect(asked[0]).toBe('Billing,Shipping');
    expect(asked.slice(1).sort()).toEqual(['Billing', 'Shipping']);
    expect(r.seen).toEqual({ billing: 'stale', shipping: 'ok' });
    expect(r.out.message).not.toMatch(/declined/); // the card says it, on its own line
  });

  it('are asked page by page when the call is refused with no reason, and the run says so', async () => {
    await changed('src/billing.py', 'src/shipper.py');
    const refusal = () => Object.assign(new Error('refused'), { statusCode: 400 });
    const r = await prepare(billingRefresh, status, refusal);
    const asked = r.agent.of('refresh').map((c) => [...c.titles].sort().join());
    expect(asked.sort()).toEqual(['Billing', 'Billing', 'Billing,Shipping', 'Billing,Shipping', 'Shipping']);
    expect(r.seen).toEqual({ billing: 'stale', shipping: 'ok' });
    expect(r.out.reason).toBe('error');
    expect(r.out.message).toContain(ERROR_TEXT['request refused'].replace(/\.$/, ''));
    // It is not on record as declined, so the next run asks again.
    const next = await prepare(undefined, status);
    expect(next.agent.of('refresh').map((c) => c.titles)).toEqual([['Billing']]);
    expect(next.seen.billing).toBe('ok');
  });

  it('are not asked about again until one of their files changes', async () => {
    await changed('src/billing.py');
    await prepare(refresh);
    const next = await prepare(refresh);
    expect(next.agent.calls).toEqual([]);
    expect(next.out.reason).toBe('finished');
    expect(next.out.message).not.toMatch(/declined/); // the card says it, on its own line

    project.write('src/billing.py', code(3));
    await project.sync();
    read((s) => markStaleNotes(s));
    const after = await prepare(undefined, status);
    expect(after.agent.of('refresh').map((c) => c.titles)).toEqual([['Billing']]);
    expect(after.seen.billing).toBe('ok');
    expect(after.out.message).not.toMatch(/declined/);
  });

  it('let a change elsewhere come in', async () => {
    await changed('src/billing.py');
    await prepare(refresh);
    project.write('src/shipper.py', code(2));
    await project.sync();
    read((s) => markStaleNotes(s));
    const next = await prepare(billingRefresh, status);
    expect(next.agent.of('refresh').map((c) => c.titles)).toEqual([['Shipping']]);
    expect(next.seen).toEqual({ billing: 'stale', shipping: 'ok' });
  });

  it('are no longer called declined once a file of theirs changes, though not written yet', async () => {
    await changed('src/billing.py');
    await prepare(refresh);
    project.write('src/billing.py', code(3));
    await project.sync();
    read((s) => markStaleNotes(s));
    const store = new Store(project.dbPath);
    try {
      // The reply answers nothing, so the page stays out of date for that reason.
      const agent = guideAgent({ parts: PARTS, reply: (c) => (c.kind === 'refresh' ? null : undefined) });
      const out = await buildNotes(buildDeps(store, { run: agent.run }));
      expect(store.notes.get('billing')!.status).toBe('stale');
      expect(out.message).not.toMatch(/declined/);
    } finally {
      store.close();
    }
  });

  it('the opening is asked about again once a part has left the project', async () => {
    const WHOLE = '## The whole system';
    const opening = (c: GuideCall) => c.kind === 'refresh' && c.message.includes(WHOLE);
    const agent = guideAgent({
      parts: PARTS,
      reply: (c) =>
        c.kind === 'opening'
          ? openingText(PARTS).replace('queued and billed.', 'queued in `src/shipper.py`.')
          : undefined,
    });
    const store = new Store(project.dbPath);
    await buildNotes(buildDeps(store, { run: agent.run }));
    store.close();
    project.write('src/shipper.py', code(2));
    await project.sync();
    read((s) => markStaleNotes(s));
    expect((await prepare(opening)).agent.calls.some(opening)).toBe(true);
    expect((await prepare(opening)).agent.calls.some(opening)).toBe(false);

    project.remove('src/billing.py');
    await project.sync();
    read((s) => markStaleNotes(s));
    expect((await prepare()).agent.calls.some(opening)).toBe(true);
  });

  it('are off the record with deleted notes', async () => {
    await changed('src/billing.py');
    await prepare(refresh);
    read((s) => new NoteTree(s).clear());
    expect(read((s) => s.meta.get('guide-unrewritten'))).toBeFalsy();
  });

  it('count new files as looked at when the call for them alone was declined', async () => {
    await prepare();
    project.write(
      'src/newthing.py',
      Array.from({ length: 80 }, (_, i) => `def work${i}(x):\n    return x\n`).join('\n'),
    );
    await project.sync();
    read((s) => markStaleNotes(s));
    const first = await prepare(refresh);
    expect(first.agent.of('refresh')).toHaveLength(1);
    expect((await prepare(refresh)).agent.of('refresh')).toEqual([]);
  });

  it('stop nothing else: a part that is missing is still written', async () => {
    await changed('src/billing.py');
    read((s) => {
      new NoteTree(s).remove('sorting');
      s.topics.setTopicState('sorting', { status: 'planned' });
    });
    const r = await prepare(refresh, (s) => s.notes.get('sorting'));
    expect(r.out.reason).toBe('finished');
    expect(r.seen).toBeDefined();
  });
});
