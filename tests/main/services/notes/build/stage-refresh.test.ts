import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildCachePrefixRequest } from '../../../../../src/main/brain/answer/pipeline';
import { Store } from '../../../../../src/main/brain/index/store';
import { FactRepo } from '../../../../../src/main/brain/index/store/facts';
import { staleParagraphs } from '../../../../../src/main/brain/understand/guide/notes';
import { MAX_TOPICS } from '../../../../../src/main/brain/understand/map';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { CatchUp, notesCatchUpDeps } from '../../../../../src/main/services/notes/catch-up';
import { NotesService, type NotesDeps } from '../../../../../src/main/services/notes/notes';
import { guideAgent, sameReply, type GuideCall, type GuideScript } from '../../../../helpers/guide-agent';
import { indexedProject } from '../../../../helpers/guide';

// "Catch up on changes" over a small project on disk, from the folder to the card: only the paragraphs that rest on changed
// files are sent and written; everything else stays word for word.

const MODEL = 'claude-sonnet-5-5';
const NAMES = ['queue', 'billing', 'shipping', 'report'] as const;
const PARTS = NAMES.map((n) => ({ title: n[0].toUpperCase() + n.slice(1), file: `src/${n}.py` }));
const code = (name: string, version = 1): string => `def run_${name}(item):\n    return item + ${version}\n`;

const OPENING = `# The whole system

Work is queued first (\`src/queue.py\`).

People run it every day.

# The parts

${PARTS.map((p) => `### ${p.title}\nPeople say: the ${p.title.toLowerCase()}\nIn the code: \`run_${p.title.toLowerCase()}\`\nFiles: ${p.file}\n`).join('\n')}`;
const part = (title: string): string => {
  const file = `src/${title.toLowerCase()}.py`;
  return `## ${title}\n\n${title} starts in \`${file}\`.\n\n${title} ends in \`${file}\`.`;
};
const CHAPTERS = `## What can be set

The bill can be set (\`src/billing.py\`).

## Easily mixed up

Two things ship (\`src/shipping.py\`).

## What it does not do

It sends no mail (\`src/report.py\`).

## Building, running and releasing

A report is built (\`src/report.py\`).`;

/** The numbered paragraphs a refresh asks about. */
const numbered = (call: GuideCall): Array<{ n: number; text: string }> =>
  [...call.message.matchAll(/^=== (\d+)\n(.+)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2] }));
/** Every paragraph written anew. */
const anew = (call: GuideCall): string =>
  [...numbered(call).map((p) => `=== ${p.n} new\nNow: ${p.text}`), '=== nothing to add'].join('\n');

async function prepared(
  script: GuideScript = {},
  extra: readonly string[] = [],
  more: Record<string, string> = {},
  redact: NonNullable<NotesDeps['redact']> = async (texts) => texts,
) {
  const parts = [...PARTS, ...extra.map((n) => ({ title: n[0].toUpperCase() + n.slice(1), file: `src/${n}.py` }))];
  const listed = extra
    .map(
      (n) =>
        `\n### ${n[0].toUpperCase() + n.slice(1)}\nPeople say: the ${n}\nIn the code: \`run_${n}\`\nFiles: src/${n}.py\n`,
    )
    .join('');
  const project = await indexedProject({
    ...Object.fromEntries([...NAMES, ...extra].map((n) => [`src/${n}.py`, code(n)])),
    ...more,
  });
  const current: { script: GuideScript } = { script };
  const calls: GuideCall[] = [];
  const open: Store[] = [];
  const state = { updating: [] as Array<{ done: number; total: number; files: string[] }> };
  const made: { svc?: NotesService } = {};
  const run: NonNullable<NotesDeps['run']> = async (opts) => {
    const agent = guideAgent({
      parts,
      ...current.script,
      reply: (c) => {
        const said = current.script.reply?.(c);
        if (said !== undefined) return said;
        if (c.kind === 'opening') return OPENING + listed;
        if (c.kind === 'parts') return c.titles.map(part).join('\n\n');
        if (c.kind === 'chapters') return CHAPTERS;
        if (c.kind === 'refresh') return anew(c);
        return undefined;
      },
      onCall: (c) => {
        calls.push(c);
        const updating = made.svc!.status('p1').updating;
        if (updating && c.kind === 'refresh') state.updating.push(updating);
        return current.script.onCall?.(c);
      },
    });
    return agent.run(opts);
  };
  const deps: NotesDeps = {
    project: (id) => (id === 'p1' ? { id: 'p1', name: 'example' } : undefined),
    openStore: (id) => {
      if (id !== 'p1') return null;
      const s = new Store(project.dbPath);
      open.push(s);
      return s;
    },
    provider: () => 'anthropic',
    llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'k-test', pricing: 'known' }),
    isIndexing: () => false,
    meetingActive: () => false,
    run,
    redact,
  };
  const svc = new NotesService(deps);
  made.svc = svc;
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 1_000 && svc.status('p1').running; i++) await new Promise((r) => setTimeout(r, 10));
  };
  const catching = new CatchUp({
    ...notesCatchUpDeps(svc),
    knows: (id) => id === 'p1',
    index: async () => {
      await project.sync();
    },
  });
  const read = <T>(look: (store: Store) => T): T => {
    const store = new Store(project.dbPath);
    try {
      return look(store);
    } finally {
      store.close();
    }
  };
  svc.grantConsent('p1');
  await svc.build('p1');
  await settled();
  calls.length = 0;
  return {
    svc,
    calls,
    updating: state.updating,
    write: project.write,
    remove: (rel: string) => rmSync(join(project.dbPath, '..', 'p', rel)),
    script: (next: GuideScript) => {
      current.script = next;
    },
    /** One press of "Catch up on changes", to its end; the calls it made. */
    press: async () => {
      calls.length = 0;
      const result = await catching.run('p1', () => {});
      await settled();
      return { ...result, calls: [...calls], guide: calls.filter((c) => c.kind !== 'files' && c.kind !== 'mining') };
    },
    /** The text of each note of the guide. */
    texts: () =>
      read((s) => Object.fromEntries(new NoteTree(s).catalogue().map((n) => [n.id, s.notes.get(n.id)!.text] as const))),
    stale: () =>
      read((s) =>
        new NoteTree(s)
          .catalogue()
          .filter((n) => n.status === 'stale')
          .map((n) => n.id)
          .sort(),
      ),
    read,
    close: () =>
      open.forEach((s) => {
        try {
          s.close();
        } catch {
          // The service closed it.
        }
      }),
  };
}

type Prepared = Awaited<ReturnType<typeof prepared>>;

/** The code a request holds. */
const sent = (call: GuideCall): string[] =>
  [...String(call.opts.instructions).matchAll(/^## (src\/\S+)$/gm)].map((m) => m[1]);

describe('catching up after the code changed', () => {
  it('sends and writes only the paragraphs that rest on the changed file', async () => {
    const p = await prepared();
    const before = p.texts();
    p.write('src/billing.py', code('billing', 2));
    const press = await p.press();
    expect(press.guide.map((c) => c.kind)).toEqual(['refresh']);
    const [call] = press.guide;
    expect(numbered(call).map((x) => x.text)).toEqual([
      'Billing starts in `src/billing.py`.',
      'Billing ends in `src/billing.py`.',
      'The bill can be set (`src/billing.py`).',
    ]);
    expect(sent(call)).toEqual(['src/billing.py']);
    expect(p.updating[0]).toEqual({ done: 0, total: 1, files: ['src/billing.py'] });
    const after = p.texts();
    expect(after.billing).toBe(
      '## Billing\n\nNow: Billing starts in `src/billing.py`.\n\nNow: Billing ends in `src/billing.py`.'.replace(
        '## Billing\n\n',
        '',
      ),
    );
    expect(after.settings).toBe(before.settings.replace('The bill can be set', 'Now: The bill can be set'));
    for (const id of ['system', 'queue', 'shipping', 'report']) expect(after[id]).toBe(before[id]);
    expect(p.stale()).toEqual([]);
    expect(p.svc.status('p1').last).toMatchObject({ written: 2 });
    const again = await p.press();
    expect(again).toMatchObject({ started: false, calls: [] });
    p.close();
  });

  it('keeps the text of a paragraph that still holds, and counts it current', async () => {
    const p = await prepared();
    const before = p.texts();
    p.script({ reply: (c) => (c.kind === 'refresh' ? sameReply(c.message) : undefined) });
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts()).toEqual(before);
    expect(p.stale()).toEqual([]);
    // What the card counts as rewritten holds no page without a changed word.
    expect(p.svc.status('p1').last).toMatchObject({ reason: 'finished', written: 0 });
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('takes the part whose file was deleted out of the guide and out of its opening', async () => {
    const p = await prepared();
    p.remove('src/shipping.py');
    const press = await p.press();
    expect(press.guide.map((c) => c.kind)).toEqual(['refresh']);
    expect(press.guide[0].message).toContain('These parts of the guide left the project with their files:\n- Shipping');
    expect(press.guide[0].message).toContain('These files are gone from the project:\n- src/shipping.py');
    const after = p.texts();
    expect(after.shipping).toBeUndefined();
    expect(after.system).not.toContain('### Shipping');
    expect(after.system).toContain('### Report');
    expect(p.read((s) => s.notes.get('system')!.related)).toEqual(['queue', 'billing', 'report', 'settings']);
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('takes a file that left out of the list of files of a part that keeps others', async () => {
    const listed = OPENING.replace('Files: src/shipping.py', 'Files: src/shipping.py (the vans), `src/labels.py`');
    const p = await prepared({ reply: (c) => (c.kind === 'opening' ? listed : undefined) }, [], {
      'src/labels.py': code('labels'),
    });
    expect(p.texts().system).toContain('`src/labels.py`');
    p.remove('src/labels.py');
    p.write('src/billing.py', code('billing', 2));
    const press = await p.press();
    // The one call is for the file that changed; the list of files costs none.
    expect(press.guide.map((c) => c.kind)).toEqual(['refresh']);
    expect(press.guide[0].message).not.toContain('left the project with their files');
    expect(p.texts().system).toContain('### Shipping');
    expect(p.texts().system).toContain('Files: src/shipping.py (the vans)\n');
    expect(p.texts().system).not.toContain('labels.py');
    p.close();
  });

  // No chapter and no other part names the file of this part: nothing but the overview's list speaks of it.
  it.each([
    ['deleted', (p: Prepared) => p.remove('src/alpha.py')],
    [
      'renamed',
      (p: Prepared) => {
        p.write('src/alpha_again.py', code('alpha'));
        p.remove('src/alpha.py');
      },
    ],
  ])('takes a part that only the overview lists out of it in one press when its file is %s', async (_, change) => {
    const p = await prepared({}, ['alpha']);
    expect(p.texts().system).toContain('### Alpha');
    change(p);
    expect((await p.press()).started).toBe(true);
    expect(p.texts().alpha).toBeUndefined();
    expect(p.texts().system).not.toContain('### Alpha');
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('marks the overview out of date in a request when a part left and there is no agreement, and asks nothing', async () => {
    const p = await prepared({}, ['alpha']);
    p.read((s) => s.meta.set('notes-consent', JSON.stringify({ on: false })));
    p.remove('src/alpha.py');
    expect(await p.press()).toMatchObject({ off: true, calls: [] });
    const request = p.read((s) =>
      buildCachePrefixRequest(s, { projectDir: '/p/example', model: MODEL, nativeCitations: true }),
    );
    expect(request?.documents?.[0].blocks[0].text).toContain('written before its code last changed');
    p.close();
  });

  it('adds a part for a new file, and names it in the opening', async () => {
    const p = await prepared();
    const before = p.texts();
    p.write('src/refunds.py', code('refunds'));
    p.script({
      reply: (c) =>
        c.kind === 'refresh'
          ? [
              ...numbered(c).map((x) => `=== ${x.n} same`),
              '=== new part: Refunds\nPeople say: money back\nIn the code: `run_refunds`\nFiles: src/refunds.py\n\nRefunds start in `src/refunds.py`.',
            ].join('\n')
          : undefined,
    });
    const press = await p.press();
    expect(press.guide.map((c) => c.kind)).toEqual(['refresh']);
    expect(press.guide[0].message).toContain('- src/refunds.py');
    expect(press.guide[0].message).toContain('=== new part:');
    expect(sent(press.guide[0])).toEqual(['src/refunds.py']);
    const after = p.texts();
    expect(after.refunds).toBe('Refunds start in `src/refunds.py`.');
    expect(after.system).toContain('### Refunds\nPeople say: money back');
    expect(after.system.startsWith(before.system.slice(0, before.system.indexOf('# The parts')))).toBe(true);
    for (const id of ['queue', 'billing', 'settings']) expect(after[id]).toBe(before[id]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('counts a new file as seen when the writer says there is nothing to add', async () => {
    const p = await prepared();
    p.write('src/refunds.py', code('refunds'));
    expect((await p.press()).guide.map((c) => c.kind)).toEqual(['refresh']);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('writes the guide anew when more than two paragraphs in five rest on changed files', async () => {
    const p = await prepared();
    for (const n of ['billing', 'shipping', 'report'] as const) p.write(`src/${n}.py`, code(n, 2));
    const press = await p.press();
    expect(press.guide.map((c) => c.kind).sort()).toEqual(['chapters', 'opening', 'parts', 'parts']);
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('makes no call when nothing changed', async () => {
    const p = await prepared();
    const press = await p.press();
    expect(press).toMatchObject({ started: false, calls: [] });
    p.close();
  });

  it.each([
    ['a reply that cannot be read', () => 'I could not do that.'],
    ['an empty reply', () => null],
  ])('keeps the old text and stays out of date after %s', async (_, said) => {
    const p = await prepared();
    const before = p.texts();
    p.script({ reply: (c) => (c.kind === 'refresh' ? said() : undefined) });
    p.write('src/billing.py', code('billing', 2));
    const press = await p.press();
    // Asked once more, and no more than that.
    expect(press.guide.map((c) => c.kind)).toEqual(['refresh', 'refresh']);
    expect(p.texts()).toEqual(before);
    expect(p.stale()).toEqual(['billing', 'settings']);
    p.script({});
    expect((await p.press()).guide.map((c) => c.kind)).toEqual(['refresh']);
    expect(p.stale()).toEqual([]);
    p.close();
  });

  it('asks only for what was not answered, and keeps the rest', async () => {
    const p = await prepared();
    let asks = 0;
    p.script({
      reply: (c) =>
        c.kind !== 'refresh'
          ? undefined
          : ++asks === 1
            ? `=== 1 new\nBilling now begins in \`src/billing.py\`.`
            : 'nothing',
    });
    p.write('src/billing.py', code('billing', 2));
    const press = await p.press();
    expect(numbered(press.guide[1]).map((x) => x.text)).toEqual([
      'Billing ends in `src/billing.py`.',
      'The bill can be set (`src/billing.py`).',
    ]);
    expect(p.texts().billing).toBe('Billing now begins in `src/billing.py`.\n\nBilling ends in `src/billing.py`.');
    expect(p.stale()).toEqual(['billing', 'settings']);
    p.close();
  });

  it.each([
    ['stopped by the user', (p: { svc: NotesService }) => p.svc.stop('p1')],
    [
      'refused by the provider',
      () => {
        throw Object.assign(new Error('refused'), { statusCode: 401 });
      },
    ],
  ])('keeps the old text when the call is %s, and writes it on the next press', async (_, fail) => {
    const p = await prepared();
    const before = p.texts();
    p.script({ onCall: (c) => (c.kind === 'refresh' ? fail(p) : undefined) });
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts()).toEqual(before);
    expect(p.stale()).toEqual(['billing', 'settings']);
    p.script({});
    const next = await p.press();
    expect(next.guide.map((c) => c.kind)).toEqual(['refresh']);
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('stores nothing of a reply once the agreement is taken back', async () => {
    const p = await prepared();
    const before = p.texts();
    p.script({
      onCall: (c) => {
        if (c.kind === 'refresh') p.read((s) => s.meta.set('notes-consent', JSON.stringify({ on: false })));
      },
    });
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts()).toEqual(before);
    p.close();
  });

  it('stores no more of a new paragraph than a paragraph holds', async () => {
    const p = await prepared();
    let asks = 0;
    p.script({
      reply: (c) =>
        c.kind === 'refresh' && ++asks === 1 ? `=== 1 new\n${'Billing goes on. '.repeat(5_000)}` : undefined,
    });
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts().billing.length).toBeLessThan(5_000);
    p.close();
  });

  it('shows the writer the new files forty at a time, until it was shown every one', async () => {
    const p = await prepared();
    for (let i = 0; i < 300; i++) p.write(`src/added${i}.py`, code(`added${i}`));
    const shown = async (): Promise<string[][]> =>
      (await p.press()).guide.map((c) => c.message.match(/^- src\/added\d+\.py$/gm) ?? []).filter((l) => l.length);
    const calls = await shown();
    for (const lines of calls) expect(lines.length).toBeLessThanOrEqual(40);
    expect(calls.length).toBeGreaterThan(1);
    const all = new Set(calls.flat());
    expect(all.size).toBeGreaterThan(40);
    // Nothing of them is left for another press.
    expect(await shown()).toEqual([]);
    p.close();
    // It writes and indexes 300 real files, which is slow while the other test files use the same disk.
  }, 60_000);

  it('tells the writer of no more than forty parts that left', async () => {
    const p = await prepared();
    p.read((s) => s.meta.set('guide-gone', JSON.stringify(Array.from({ length: 500 }, (_, i) => `Old ${i}`))));
    p.remove('src/shipping.py');
    const [call] = (await p.press()).guide;
    expect(call.message.match(/^- (Old \d+|Shipping)$/gm)).toHaveLength(40);
    expect(call.message).toContain('- Shipping');
    p.close();
  });

  it('asks in several calls when the paragraphs and their code do not fit one, those of a part together', async () => {
    const p = await prepared({}, ['alpha', 'beta', 'gamma', 'delta']);
    // As a refusal for size leaves it.
    p.read((s) => s.meta.set('guide-room', `anthropic ${MODEL}\n4000`));
    const big = (name: string): string => code(name, 2) + `${name}_table = [${'1234567, '.repeat(120)}]\n`;
    p.write('src/billing.py', big('billing'));
    p.write('src/shipping.py', big('shipping'));
    const { guide } = await p.press();
    expect(guide.length).toBeGreaterThan(1);
    for (const call of guide) expect(sent(call).length).toBeGreaterThan(0);
    for (const name of ['Billing', 'Shipping'])
      expect(guide.filter((c) => c.message.includes(`## ${name}\n\n=== `))).toHaveLength(1);
    expect(p.stale()).toEqual([]);
    p.close();
  });

  it('counts no paragraph against a file the writer of the guide was never given', async () => {
    const test = 'tests/test_billing.py';
    const p = await prepared(
      {
        reply: (c) =>
          c.kind === 'parts'
            ? c.titles
                .map((t) => (t === 'Billing' ? `## Billing\n\nBilling is checked in \`${test}\`.` : part(t)))
                .join('\n\n')
            : undefined,
      },
      [],
      { [test]: 'def test_bill():\n    assert True\n' },
    );
    const rests = () => p.read((s) => s.anchors.ofNote('billing').map((a) => a.rel));
    // What cites nothing the writer had rests on the part's own file.
    expect(rests()).toEqual(['src/billing.py']);
    p.write(test, 'def test_bill():\n    assert 1 == 1\n');
    expect((await p.press()).guide).toEqual([]);
    expect(p.stale()).toEqual([]);
    p.close();
  });

  /** A file long enough that a small room does not hold two of them. */
  const long = (name: string, version: number): string =>
    code(name, version) +
    Array.from({ length: 120 }, (_, i) => `${name}_${i} = compute_${name}(${i}, ${version})\n`).join('');
  const BOTH = 'Money and goods move together (`src/billing.py`, `src/shipping.py`).';
  /** A guide whose billing paragraph rests on two files, and a room that holds only one of them after the guide was written. */
  async function restingOnTwo(room: number, body: string = BOTH, extra: readonly string[] = []) {
    const p = await prepared(
      {
        reply: (c) =>
          c.kind === 'parts'
            ? c.titles.map((t) => (t === 'Billing' ? `## Billing\n\n${body}` : part(t))).join('\n\n')
            : undefined,
      },
      extra,
    );
    p.write('src/billing.py', long('billing', 1));
    p.write('src/shipping.py', long('shipping', 1));
    p.script({ reply: (c) => (c.kind === 'refresh' ? sameReply(c.message) : undefined) });
    await p.press();
    p.read((s) => s.meta.set('guide-room', `anthropic ${MODEL}\n${room}`));
    p.write('src/billing.py', long('billing', 2));
    p.write('src/shipping.py', long('shipping', 2));
    return p;
  }
  /** The calls that ask about the paragraph of two files. */
  const aboutBoth = (calls: GuideCall[]) => calls.filter((c) => c.message.includes(BOTH));

  it('sends every file a paragraph rests on, over several calls when one does not hold them', async () => {
    const p = await restingOnTwo(5_500);
    const asked = aboutBoth((await p.press()).guide);
    expect(asked.map(sent).sort()).toEqual([['src/billing.py'], ['src/shipping.py']]);
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('asks no more often about a paragraph whose changed files a call holds, though a fact of it changed too', async () => {
    const NAMED = 'Nothing calls _legacy_export, and money moves with goods (`src/billing.py`, `src/shipping.py`).';
    const p = await prepared(
      {
        reply: (c) =>
          c.kind === 'parts'
            ? c.titles.map((t) => (t === 'Billing' ? `## Billing\n\n${NAMED}` : part(t))).join('\n\n')
            : undefined,
      },
      ['alpha', 'beta'],
      { 'src/old.py': 'def _legacy_export(rows):\n    return rows\n' },
    );
    p.script({ reply: (c) => (c.kind === 'refresh' ? sameReply(c.message) : undefined) });
    p.write('src/billing.py', long('billing', 1));
    p.write('src/shipping.py', long('shipping', 1));
    await p.press();
    p.read((s) => s.meta.set('guide-room', `anthropic ${MODEL}\n5500`));
    p.write('src/billing.py', long('billing', 2));
    p.write('src/queue.py', `from old import _legacy_export\n\n${code('queue', 2)}    _legacy_export([item])\n`);
    // Everything is answered but the paragraph that names the two files and the fact.
    p.script({
      reply: (c) => {
        if (c.kind !== 'refresh') return undefined;
        const x = numbered(c).find((one) => one.text === NAMED);
        return x ? sameReply(c.message).replace(`=== ${x.n} same\n`, '') : sameReply(c.message);
      },
    });
    const about = (await p.press()).guide.filter((c) => c.message.includes(NAMED));
    expect(about.map(sent)).toEqual([['src/billing.py'], ['src/billing.py']]);
    p.close();
  });

  // Two calls that only went on with what did not fit come free; a third ask that does not is refused.
  it('goes on to every paragraph left out of a full call, though only a fact of it changed', async () => {
    const UNUSED = ['shipping', 'report'].map((n) => `Nothing calls _legacy_export, says the ${n} (\`src/${n}.py\`).`);
    const body = ['Money moves (`src/billing.py`).', ...UNUSED].join('\n\n');
    const p = await prepared(
      {
        reply: (c) =>
          c.kind === 'parts'
            ? c.titles.map((t) => (t === 'Billing' ? `## Billing\n\n${body}` : part(t))).join('\n\n')
            : undefined,
      },
      ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta'],
      { 'src/old.py': 'def _legacy_export(rows):\n    return rows\n' },
    );
    p.script({ reply: (c) => (c.kind === 'refresh' ? sameReply(c.message) : undefined) });
    for (const name of ['billing', 'shipping', 'report']) p.write(`src/${name}.py`, long(name, 1));
    await p.press();
    p.read((s) => s.meta.set('guide-room', `anthropic ${MODEL}\n5500`));
    p.write('src/billing.py', long('billing', 2));
    // The fact ends: the files that state the two paragraphs stay as they were.
    p.write('src/queue.py', `from old import _legacy_export\n\n${code('queue', 2)}    _legacy_export([item])\n`);
    const press = await p.press();
    for (const text of UNUSED) expect(press.guide.filter((c) => c.message.includes(text))).toHaveLength(1);
    expect(p.stale()).toEqual([]);
    p.close();
  });

  const THREE = ['alpha', 'beta', 'gamma'];
  const cites = (name: string): string => `\`src/${name}.py\``;

  // In both, only one paragraph or one part has more than a call holds, so nothing else brings the third call.
  it.each([
    ['one paragraph rests on all three', `Three things move together (${THREE.map(cites).join(', ')}).`],
    [
      'three paragraphs of a part rest on one each',
      THREE.map((n) => `The ${n} is counted (${cites(n)}).`).join('\n\n'),
    ],
  ])('goes on for a third call when three files each fill a call and %s', async (_, body) => {
    const p = await prepared(
      {
        reply: (c) =>
          c.kind === 'parts'
            ? c.titles.map((t) => (t === 'Billing' ? `## Billing\n\n${body}` : part(t))).join('\n\n')
            : undefined,
      },
      [...THREE, 'delta', 'epsilon', 'zeta', 'eta'],
    );
    p.script({ reply: (c) => (c.kind === 'refresh' ? sameReply(c.message) : undefined) });
    for (const name of THREE) p.write(`src/${name}.py`, long(name, 1));
    await p.press();
    // A room that holds one of the files.
    p.read((s) => s.meta.set('guide-room', `anthropic ${MODEL}\n5500`));
    for (const name of THREE) p.write(`src/${name}.py`, long(name, 2));
    const about = (await p.press()).guide.filter((c) => c.message.includes('## Billing\n\n=== '));
    expect(about.map(sent).sort()).toEqual(THREE.map((n) => [`src/${n}.py`]));
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('never counts a file as read that no answered call held', async () => {
    const p = await restingOnTwo(5_500);
    let asks = 0;
    // The first call about the paragraph is answered, every later one is not.
    p.script({
      reply: (c) =>
        c.kind !== 'refresh' ? undefined : c.message.includes(BOTH) && ++asks > 1 ? null : sameReply(c.message),
    });
    const first = aboutBoth((await p.press()).guide);
    expect(p.stale()).toContain('billing');
    p.script({ reply: (c) => (c.kind === 'refresh' ? sameReply(c.message) : undefined) });
    const next = aboutBoth((await p.press()).guide);
    // What the first call did not hold is what the next press sends.
    expect(next.map(sent)).toEqual([['src/billing.py', 'src/shipping.py'].filter((f) => !sent(first[0]).includes(f))]);
    expect(p.stale()).toEqual([]);
    p.close();
  });

  it('keeps the change of a file not yet sent against a paragraph written anew', async () => {
    const p = await restingOnTwo(5_500);
    let asks = 0;
    p.script({
      reply: (c) => {
        if (c.kind !== 'refresh') return undefined;
        // Written anew by the first call about it, and no later call about the new paragraph is answered.
        if (c.message.includes('Only the money moves now.')) return null;
        if (!c.message.includes(BOTH)) return sameReply(c.message);
        return ++asks > 1 ? null : `=== ${numbered(c).find((x) => x.text === BOTH)!.n} new\nOnly the money moves now.`;
      },
    });
    await p.press();
    expect(p.texts().billing).toBe('Only the money moves now.');
    expect(p.stale()).toContain('billing');
    p.close();
  });

  /** Beside the paragraph of two files one that stays, so that the part is never left empty. */
  const TWO = `${BOTH}\n\nBilling stays (\`src/billing.py\`).`;
  /** Answers the paragraph of two files with `of` the first, second, ... call about it, and every other with "same". */
  const toBoth = (...of: Array<string | null>) => {
    let asks = 0;
    return (c: GuideCall): string | null | undefined => {
      if (c.kind !== 'refresh') return undefined;
      const x = numbered(c).find((one) => one.text === BOTH || one.text === 'Only money moves alone now.');
      if (!x) return sameReply(c.message);
      const said = of[Math.min(asks++, of.length - 1)];
      const header = said === 'same' || said === 'drop' ? said : `new\n${said}`;
      return said === null ? null : sameReply(c.message).replace(`=== ${x.n} same`, `=== ${x.n} ${header}`);
    };
  };
  const billing = (p: Prepared) => p.texts().billing;
  // Enough parts that two changed files leave most of the guide as it was, so it is not written anew.
  const resting = () => restingOnTwo(5_500, TWO, ['alpha', 'beta']);

  it('drops a paragraph once every call that held one of its files said so', async () => {
    const p = await resting();
    p.script({ reply: toBoth('drop') });
    const about = aboutBoth((await p.press()).guide);
    expect(about.map(sent).sort()).toEqual([['src/billing.py'], ['src/shipping.py']]);
    expect(billing(p)).toBe('Billing stays (`src/billing.py`).');
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('keeps the text while the call that holds the rest has not answered, and drops it when that says so', async () => {
    const p = await resting();
    p.script({ reply: toBoth('drop', null) });
    const [first] = aboutBoth((await p.press()).guide);
    expect(billing(p)).toContain(BOTH);
    expect(p.stale()).toContain('billing');
    p.script({ reply: toBoth('drop') });
    // Only the file no answered call held is sent again.
    expect(aboutBoth((await p.press()).guide).map(sent)).toEqual([
      ['src/billing.py', 'src/shipping.py'].filter((f) => !sent(first).includes(f)),
    ]);
    expect(billing(p)).not.toContain(BOTH);
    expect(p.stale()).toEqual([]);
    p.close();
  });

  it.each([
    ['"drop" and then "same"', ['drop', 'same'], BOTH],
    ['"same" and then "drop"', ['same', 'drop'], BOTH],
    ['a new text and then "drop"', ['Only money moves alone now.', 'drop'], 'Only money moves alone now.'],
  ])('keeps the paragraph when the calls about its files said %s', async (_, said, kept) => {
    const p = await resting();
    p.script({ reply: toBoth(...said) });
    await p.press();
    expect(billing(p)).toContain(kept);
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it.each([
    ['changed again', (p: Prepared, file: string) => p.write(file, long(file.slice(4, -3), 3))],
    ['left the project', (p: Prepared, file: string) => p.remove(file)],
  ])('forgets what a call said of a paragraph once a file that call held has %s', async (what, change) => {
    const p = await resting();
    // The first call about the paragraph keeps it, the other is not answered.
    p.script({ reply: toBoth('same', null) });
    const [first] = aboutBoth((await p.press()).guide);
    change(p, sent(first)[0]);
    p.script({ reply: toBoth('drop') });
    const about = aboutBoth((await p.press()).guide);
    // Every file of the paragraph that is still there is read before it goes, and then it goes.
    expect(about.flatMap(sent).sort()).toEqual(
      ['src/billing.py', 'src/shipping.py'].filter((f) => f !== sent(first)[0] || what === 'changed again'),
    );
    expect(billing(p)).not.toContain(BOTH);
    p.close();
  });

  it('sends a file that did not change before it drops a paragraph that rests on it', async () => {
    const p = await resting();
    p.write('src/shipping.py', long('shipping', 1));
    p.script({ reply: toBoth('drop', 'same') });
    const about = aboutBoth((await p.press()).guide);
    expect(about.map(sent)).toEqual([['src/billing.py'], ['src/shipping.py']]);
    expect(billing(p)).toContain(BOTH);
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('cuts a file only when it is larger than the whole room, and sends it', async () => {
    const p = await prepared();
    p.read((s) => s.meta.set('guide-room', `anthropic ${MODEL}\n4000`));
    p.write('src/billing.py', long('billing', 2));
    const [call] = (await p.press()).guide;
    expect(sent(call)).toEqual(['src/billing.py']);
    expect(String(call.opts.instructions).length).toBeLessThanOrEqual(4_000);
    expect(p.stale()).toEqual([]);
    p.close();
  });

  /** Says every paragraph still holds, and then `rest`. */
  const sameAnd =
    (rest: string) =>
    (c: GuideCall): string | undefined =>
      c.kind === 'refresh' ? [...numbered(c).map((x) => `=== ${x.n} same`), rest].join('\n') : undefined;
  const newPart = (title: string, file: string): string =>
    `=== new part: ${title}\nPeople say: the ${title.toLowerCase()}\nIn the code: \`run\`\nFiles: ${file}\n\n${title} start in \`${file}\`.`;

  it('gives a part whose file moved its name again', async () => {
    const p = await prepared();
    p.remove('src/shipping.py');
    p.write('src/dispatch.py', code('dispatch'));
    p.script({ reply: sameAnd(newPart('Shipping', 'src/dispatch.py')) });
    await p.press();
    expect(p.texts().shipping).toBe('Shipping start in `src/dispatch.py`.');
    expect(p.texts().system).toContain('### Shipping');
    expect(p.read((s) => s.topics.get('shipping')?.status)).toBe('written');
    expect(p.stale()).toEqual([]);
    p.script({});
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('takes a file that left with its part and came back for a new one', async () => {
    const p = await prepared();
    p.remove('src/shipping.py');
    await p.press();
    p.write('src/shipping.py', code('shipping'));
    const press = await p.press();
    expect(press.guide[0]?.message).toContain('- src/shipping.py');
    p.close();
  });

  const UNPLACED = '=== add to: Refunds\nRefunds start in `src/refunds.py`.';

  it('asks twice about a new file the reply cannot place, and no press asks about it again', async () => {
    const p = await prepared();
    p.write('src/refunds.py', code('refunds'));
    p.script({ reply: sameAnd(UNPLACED) });
    const press = await p.press();
    expect(press.guide.map((c) => c.kind)).toEqual(['refresh', 'refresh']);
    expect(press.guide.map(sent)).toEqual([['src/refunds.py'], ['src/refunds.py']]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it.each([
    ['said nothing about it', () => ''],
    ['answered the first of the two asks only', (asks: number) => (asks === 1 ? UNPLACED : '')],
  ])('offers a new file again when the writer %s', async (_, said) => {
    const p = await prepared();
    p.write('src/refunds.py', code('refunds'));
    let asks = 0;
    p.script({ reply: (c) => (c.kind === 'refresh' ? said(++asks) : undefined) });
    await p.press();
    const again = await p.press();
    expect(again.guide[0]?.message).toContain('- src/refunds.py');
    p.close();
  });

  it.each([
    ['only a file is new', (p: Prepared) => p.write('src/refunds.py', code('refunds'))],
    ['only a part that the overview lists has left', (p: Prepared) => p.remove('src/alpha.py')],
  ])('shows the row of the pages at work while the call runs when %s', async (_, change) => {
    const p = await prepared({}, ['alpha']);
    const during: Array<Array<{ name: string; state: string }>> = [];
    change(p);
    p.script({
      onCall: (c) => {
        if (c.kind === 'refresh') during.push(p.svc.status('p1').progress?.rows ?? []);
      },
    });
    await p.press();
    expect(during[0].filter((r) => r.state === 'running').map((r) => r.name)).toContain('pages');
    p.close();
  });

  it('asks nothing about the opening for a new file, and a new part leaves the opening word for word', async () => {
    const p = await prepared();
    const before = p.texts();
    p.write('src/refunds.py', code('refunds'));
    p.script({ reply: sameAnd(newPart('Refunds', 'src/refunds.py')) });
    const [call] = (await p.press()).guide;
    expect(numbered(call)).toEqual([]);
    const { system } = p.texts();
    expect(system.startsWith(before.system.trimEnd())).toBe(true);
    expect(system).toContain('### Refunds');
    p.close();
  });

  it('stores the answers for the other chapters when one chapter is left empty', async () => {
    const p = await prepared();
    p.write('src/report.py', code('report', 2));
    p.script({
      reply: (c) =>
        c.kind === 'chapters'
          ? null
          : c.kind === 'refresh'
            ? numbered(c)
                .map((x) =>
                  x.text.startsWith('It sends no mail') ? `=== ${x.n} drop` : `=== ${x.n} new\nNow: ${x.text}`,
                )
                .join('\n')
            : undefined,
    });
    const { guide } = await p.press();
    // Answered once: what was said of the other chapter is not paid for again.
    expect(guide.filter((c) => c.kind === 'refresh' && c.message.includes('A report is built'))).toHaveLength(1);
    const { settings } = p.texts();
    expect(settings).toContain('Now: A report is built');
    // The emptied chapter keeps its old text, and stays out of date until it was written.
    expect(settings).toContain('It sends no mail');
    expect(p.stale()).toContain('settings');
    p.close();
  });

  it('takes headings out of a new paragraph, also one written after blanks', async () => {
    const p = await prepared();
    let asks = 0;
    p.script({
      reply: (c) =>
        c.kind === 'refresh' && ++asks === 1
          ? '=== 1 new\n## A title\n   ### Another one\nBilling begins in `src/billing.py`.'
          : undefined,
    });
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts().billing).not.toContain('#');
    expect(p.texts().billing).toContain('Another one');
    p.close();
  });

  it('redacts what it stores of a reply: new paragraphs, additions, and the title and entry of a new part', async () => {
    const p = await prepared({}, [], {}, async (texts) => texts.map((t) => t.replaceAll('hunter2', '[redacted]')));
    let asks = 0;
    p.script({
      reply: (c) =>
        c.kind === 'refresh' && ++asks === 1
          ? [
              ...numbered(c).map((x) => `=== ${x.n} new\nPass hunter2 for \`src/billing.py\`.`),
              '=== add to: Queue\nQueue says hunter2 (`src/refunds.py`).',
              '=== new part: Refunds hunter2\nPeople say: hunter2\nIn the code: hunter2\nFiles: src/refunds.py\n\nRefunds need hunter2.',
            ].join('\n')
          : undefined,
    });
    p.write('src/billing.py', code('billing', 2));
    p.write('src/refunds.py', code('refunds'));
    await p.press();
    expect(JSON.stringify(p.texts())).toContain('Queue says [redacted]');
    expect(JSON.stringify(p.texts())).toContain('Refunds need [redacted]');
    expect(JSON.stringify(p.texts())).not.toContain('hunter2');
    expect(JSON.stringify(p.read((s) => s.topics.all()))).not.toContain('hunter2');
    p.close();
  });

  it('reads no further into a reply than its limit', async () => {
    const p = await prepared();
    let asks = 0;
    p.script({
      reply: (c) =>
        c.kind === 'refresh' && ++asks === 1
          ? `=== 1 new\n${'on '.repeat(70_000)}\n=== 2 new\nWritten beyond the limit.`
          : null,
    });
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts().billing).not.toContain('Written beyond the limit.');
    p.close();
  });

  it('stores no more of a note than a note holds, however much is added to it', async () => {
    const p = await prepared();
    p.write('src/refunds.py', code('refunds'));
    const added = Array.from({ length: 10 }, () => `=== add to: Billing\n${'Refunds are billed. '.repeat(190)}`);
    p.script({ reply: sameAnd(added.join('\n')) });
    await p.press();
    expect(p.texts().billing.length).toBeGreaterThan(10_000);
    expect(p.texts().billing.length).toBeLessThanOrEqual(16_000);
    p.close();
  });

  it('adds to the part of that title instead of making a second one', async () => {
    const p = await prepared();
    p.write('src/refunds.py', code('refunds'));
    p.script({ reply: sameAnd(newPart('Billing', 'src/refunds.py')) });
    await p.press();
    expect(p.texts().billing).toContain('Billing start in `src/refunds.py`.');
    expect(p.read((s) => s.topics.all().map((t) => t.id))).toHaveLength(NAMES.length);
    expect(p.texts().system.match(/^### Billing$/gm)).toHaveLength(1);
    p.close();
  });

  it('adds no part beyond the most a guide may have, and does not offer one', async () => {
    const p = await prepared();
    p.read((s) => {
      const extra = Array.from({ length: MAX_TOPICS - NAMES.length }, (_, i) => ({
        id: `extra-${i}`,
        kind: 'functionality' as const,
        parent: null,
        title: `Extra ${i}`,
        summary: '',
        importance: 1,
        aliases: [],
        depth: 0,
        status: 'planned' as const,
        updatedAt: 0,
      }));
      s.topics.replaceMap(
        [...s.topics.all(), ...extra],
        s.topics.all().flatMap((t) => s.topics.topicFiles(t.id)),
        [],
      );
    });
    p.write('src/refunds.py', code('refunds'));
    p.script({ reply: sameAnd(newPart('Refunds', 'src/refunds.py')) });
    const refreshes = (await p.press()).guide.filter((c) => c.kind === 'refresh');
    expect(refreshes[0].message).toContain('=== add to:');
    expect(refreshes[0].message).not.toContain('=== new part:');
    expect(p.read((s) => s.topics.get('refunds'))).toBeUndefined();
    expect((await p.press()).guide.filter((c) => c.kind === 'refresh')).toEqual([]);
    p.close();
  });

  it('closes a code block a new paragraph left open', async () => {
    const p = await prepared();
    let asks = 0;
    p.script({
      reply: (c) =>
        c.kind === 'refresh' && ++asks === 1
          ? '=== 1 new\nThis is how billing begins:\n```\nrun_billing(item)'
          : undefined,
    });
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts().billing.match(/^```/gm)).toHaveLength(2);
    p.close();
  });

  it('forgets a part that left only when the opening was answered for all of its paragraphs', async () => {
    const p = await prepared();
    p.remove('src/shipping.py');
    p.script({ reply: (c) => (c.kind === 'refresh' ? '=== 1 same' : undefined) });
    await p.press();
    expect(p.stale()).toContain('system');
    p.script({});
    const [call] = (await p.press()).guide;
    expect(call.message).toContain('- Shipping');
    expect(p.stale()).toEqual([]);
    p.close();
  });
});

describe('a paragraph that rests on what a program read out of all the files', () => {
  const chapters = CHAPTERS.replace(
    'It sends no mail (`src/report.py`).',
    'It can export old rows (`_legacy_export`) and never does (checked across all files).',
  );
  const uses = `from old import _legacy_export\n\n${code('queue', 2)}    _legacy_export([item])\n`;
  const made = () =>
    prepared({ reply: (c) => (c.kind === 'chapters' ? chapters : undefined) }, [], {
      'src/old.py': 'def _legacy_export(rows):\n    return rows\n',
    });

  it('is asked about again when another file ends that fact', async () => {
    const p = await made();
    p.write('src/queue.py', uses);
    const press = await p.press();
    const calls = press.guide.filter((c) => c.kind === 'refresh');
    const about = calls.find((c) => c.message.includes('never does'));
    expect(about?.message).toContain("_legacy_export: no longer on the program's list");
    expect(sent(about!)).not.toContain('//fact/unused/_legacy_export');
    expect(p.stale()).toEqual([]);
    expect((await p.press()).calls).toEqual([]);
    p.close();
  });

  it('counts as not changed, and tells the writer nothing, when the facts could not be read', async () => {
    const p = await made();
    const replaceAll = FactRepo.prototype.replaceAll;
    const broken = vi.spyOn(FactRepo.prototype, 'replaceAll').mockImplementation(function (this: FactRepo, facts) {
      if (facts.length) throw new Error('refused');
      replaceAll.call(this, facts);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      p.write('src/billing.py', code('billing', 2));
      const press = await p.press();
      expect(press.guide.map((c) => c.kind)).toEqual(['refresh']);
      expect(numbered(press.guide[0]).map((x) => x.text)).not.toContainEqual(expect.stringContaining('never does'));
      expect(press.guide[0].message).not.toContain('_legacy_export');
      expect(p.stale()).toEqual([]);
      p.read((s) => expect(staleParagraphs(s, 'settings', s.notes.get('settings')!.text)).toEqual([]));
    } finally {
      broken.mockRestore();
      warn.mockRestore();
    }
    // Read again, the fact is what it was, and nothing is asked.
    expect((await p.press()).guide).toEqual([]);
    p.close();
  });

  it('stays on its fact when the writer says it still holds, and is asked about again when the fact ends', async () => {
    const p = await made();
    const key = '//fact/unused/_legacy_export';
    const rests = () => p.read((s) => s.anchors.ofNote('settings').filter((a) => a.rel === key).length);
    expect(rests()).toBe(1);
    p.script({ reply: (c) => (c.kind === 'refresh' ? sameReply(c.message) : undefined) });
    p.write('src/old.py', 'def _legacy_export(rows):\n    return list(rows)\n');
    expect((await p.press()).guide.some((c) => c.message.includes('never does'))).toBe(true);
    expect(rests()).toBe(1);
    p.write('src/queue.py', uses);
    expect((await p.press()).guide.some((c) => c.message.includes('never does'))).toBe(true);
    p.close();
  });

  it('keeps a part that lists no file and rests on facts alone', async () => {
    const opening = OPENING.replace('\nFiles: src/report.py', '');
    const p = await prepared(
      {
        reply: (c) => {
          if (c.kind === 'opening') return opening;
          if (c.kind !== 'parts') return undefined;
          return c.titles
            .map((t) => (t === 'Report' ? '## Report\n\nNothing is said of _legacy_export here.' : part(t)))
            .join('\n\n');
        },
      },
      [],
      { 'src/old.py': 'def _legacy_export(rows):\n    return rows\n' },
    );
    expect(p.read((s) => s.anchors.ofNote('report').map((a) => a.rel))).toEqual(['//fact/unused/_legacy_export']);
    p.write('src/billing.py', code('billing', 2));
    await p.press();
    expect(p.texts().report).toContain('_legacy_export');
    p.close();
  });

  it('keeps the key of a fact out of everything that names files', async () => {
    const p = await made();
    p.read((s) => {
      expect(s.anchors.ofNote('settings').some((a) => a.rel.startsWith('//'))).toBe(true);
      for (const { id } of new NoteTree(s).catalogue()) {
        expect(s.notes.snapshot(id).filter((f) => f.rel.startsWith('//'))).toEqual([]);
        expect(s.notes.get(id)!.links.filter((l) => l.path.startsWith('//'))).toEqual([]);
      }
    });
    p.close();
  });
});
