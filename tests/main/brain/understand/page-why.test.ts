import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileTableRepo } from '../../../../src/main/brain/index/store/file-table';
import { Store } from '../../../../src/main/brain/index/store';
import {
  REASON_CHARS,
  STATEMENT_CHARS,
  TITLE_CHARS,
  type Decision,
} from '../../../../src/main/brain/understand/decisions';
import {
  MAX_WHY_RECORDS,
  WHY_LINE_MAX,
  WHY_SECTION_MAX,
  REPLACED_SENTENCE,
  WHY_HEADING,
} from '../../../../src/main/brain/understand/page-limits';
import { rebuildWhySections, whyOfTopic, withWhy } from '../../../../src/main/brain/understand/page-why';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { CODE_GONE_NOTE } from '../../../../src/main/brain/understand/decisions/render';
import { decisionRecord } from '../../../helpers/decision-mining';

const decision = (id: string, over: Partial<Decision> = {}): Decision =>
  decisionRecord({
    id,
    episode: `commit:${id}`,
    title: `Decision ${id}`,
    statement: `Statement of ${id}.`,
    reason: `Reason of ${id}`,
    alternatives: [],
    evidence: [],
    status: 'implemented',
    decidedAt: Date.UTC(2026, 9, 5),
    ...over,
  });

let store: Store;
beforeEach(() => {
  store = new Store(':memory:');
  store.topics.replaceMap(
    [
      {
        id: 'queue',
        kind: 'functionality',
        parent: null,
        title: 'Queue',
        summary: 's',
        importance: 3,
        aliases: [],
        depth: 1,
        status: 'written',
        updatedAt: 0,
      },
    ],
    [{ topicId: 'queue', rel: 'src/queue.ts', role: 'entry' }],
    [],
  );
});
afterEach(() => store.close());

const records = (ds: Decision[]): void => {
  store.decisions.putDecisions({ id: 'ep', hash: 'h' }, ds);
  store.topics.replaceDecisionTopics(ds.map((d) => ({ decisionId: d.id, topicId: 'queue' })));
};

describe('the why section built from decision records', () => {
  it('shows confirmed records, replaced ones as history, and leaves unconfirmed and proposed ones out', () => {
    records([
      decision('old', { status: 'superseded', decidedAt: Date.UTC(2026, 1, 2), supersededBy: 'new' }),
      decision('maybe', { status: 'unknown', statusNote: 'code-gone', decidedAt: Date.UTC(2026, 3, 4) }),
      decision('plan', { status: 'proposed', decidedAt: Date.UTC(2026, 4, 5) }),
      decision('done', { decidedAt: Date.UTC(2026, 5, 6) }),
      decision('later', { decidedAt: Date.UTC(2026, 6, 7) }),
    ]);
    const { lines, ids } = whyOfTopic(store, 'queue');
    expect(ids).toEqual(['later', 'done', 'old']);
    expect(lines[1]).toBe('**Decision done** (decided 6 June 2026). Statement of done. Reason of done.');
    expect(lines[2]).toBe(
      `**Decision old** (decided 2 February 2026). Statement of old. Reason of old. ${REPLACED_SENTENCE}`,
    );
  });

  it('does not read the whole file table for a topic', () => {
    records([decision('done', { decidedAt: 1 })]);
    const whole = vi.spyOn(FileTableRepo.prototype, 'fileIndexRows');
    whyOfTopic(store, 'queue');
    expect(whole).not.toHaveBeenCalled();
    whole.mockRestore();
  });

  it('shows only records that carry a reason: one with no reason, or only blanks, stays in the index', () => {
    records([
      decision('reasoned', { decidedAt: 3 }),
      decision('empty', { reason: '', decidedAt: 2 }),
      decision('blank', { reason: '   ', decidedAt: 1 }),
    ]);
    expect(whyOfTopic(store, 'queue').ids).toEqual(['reasoned']);
    expect(
      store.topics
        .decisionsOfTopic('queue')
        .map((d) => d.id)
        .sort(),
    ).toEqual(['blank', 'empty', 'reasoned']);
  });

  it("shows only records anchored in the page's files, by path, defined symbol or code quote's file", () => {
    store.fileTable.replaceFileIndex({
      path: '/p/src/queue.ts',
      rel: 'src/queue.ts',
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: 'src queue',
      symbolTokens: '',
      symbols: [{ name: 'claim_next', kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
      imports: [],
    });
    store.fileTable.replaceFileIndex({
      path: '/p/src/other.ts',
      rel: 'src/other.ts',
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: 'src other',
      symbolTokens: '',
      symbols: [{ name: 'sendMail', kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
      imports: [],
    });
    records([
      decision('by-path', { anchors: ['./src/queue.ts'], decidedAt: 7 }),
      decision('by-symbol', { anchors: ['claimNext'], decidedAt: 6 }),
      decision('by-code', { anchors: [], codeFile: 'src/queue.ts', decidedAt: 5 }),
      decision('elsewhere', { anchors: ['src/other.ts', 'sendMail'], decidedAt: 4 }),
      decision('nowhere', { anchors: [], decidedAt: 3 }),
    ]);
    expect(whyOfTopic(store, 'queue').ids).toEqual(['by-path', 'by-symbol', 'by-code']);
  });

  it('matches a qualified name only when every part is defined in the page files: the last part alone is not enough', () => {
    const sym = (name: string) => ({ name, kind: 'function' as const, startLine: 1, endLine: 5, depth: 0 });
    store.fileTable.replaceFileIndex({
      path: '/p/src/queue.ts',
      rel: 'src/queue.ts',
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: 'src queue',
      symbolTokens: '',
      symbols: [sym('Queue'), sym('claimNext')],
      imports: [],
    });
    store.fileTable.replaceFileIndex({
      path: '/p/src/other.ts',
      rel: 'src/other.ts',
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: 'src other',
      symbolTokens: '',
      symbols: [sym('Mailer'), sym('send'), sym('retry')],
      imports: [],
    });
    records([
      decision('whole', { anchors: ['Queue.claimNext'], decidedAt: 6 }),
      decision('foreign-qualifier', { anchors: ['Mailer.claimNext'], decidedAt: 5 }),
      decision('foreign-last-part', { anchors: ['Scheduler.send'], decidedAt: 4 }),
      decision('foreign-file', { anchors: ['src/other.ts:send'], decidedAt: 3 }),
      decision('own-file', { anchors: ['src/queue.ts'], decidedAt: 2 }),
    ]);
    expect(whyOfTopic(store, 'queue').ids).toEqual(['whole', 'own-file']);
  });

  it('does not show a reason that repeats the statement in the same content words, and shows one that adds something', () => {
    records([
      decision('same', {
        statement: 'Jobs are claimed one at a time by each worker.',
        reason: 'Each worker claims jobs one at a time.',
        decidedAt: Date.UTC(2026, 9, 5) + 1,
      }),
      decision('adds', {
        statement: 'Jobs are claimed one at a time by each worker.',
        reason: 'Two workers taking the same job made invoices go out twice.',
        decidedAt: 8,
      }),
    ]);
    const { lines } = whyOfTopic(store, 'queue');
    expect(lines[0]).toBe('**Decision same** (decided 5 October 2026). Jobs are claimed one at a time by each worker.');
    expect(lines[1]).toContain('Two workers taking the same job made invoices go out twice.');
  });

  it('strips a trailing full stop from the title before it is bold, and starts a record with no title with its date', () => {
    records([
      decision('dot', { title: 'Jobs run once a day.', decidedAt: Date.UTC(2026, 5, 6) }),
      decision('bare', { title: '  ', decidedAt: Date.UTC(2026, 4, 5) }),
    ]);
    const lines = whyOfTopic(store, 'queue').lines;
    expect(lines[0]).toBe('**Jobs run once a day** (decided 6 June 2026). Statement of dot. Reason of dot.');
    expect(lines[1]).toBe('Decided 5 May 2026. Statement of bare. Reason of bare.');
  });

  it('shows a record whole, never split, cut or ended with an ellipsis, however long an older build stored it', () => {
    const second = 'Second reason sentence that goes on and on with many words so the line is long.';
    const long = `First reason sentence. ${Array.from({ length: 12 }, () => second).join(' ')}`;
    const noEnd = `${'word '.repeat(150)}end`;
    records([
      decision('long', {
        statement: 'A statement that is one sentence.',
        reason: long,
        status: 'superseded',
        statusNote: 'code-gone',
      }),
      decision('open', { statement: noEnd, reason: 'Nothing else was open to them.', decidedAt: Date.UTC(2026, 0, 1) }),
    ]);
    const { lines } = whyOfTopic(store, 'queue');
    expect(lines[1]).toBe(
      `**Decision long** (decided 5 October 2026). A statement that is one sentence. ${long} ${REPLACED_SENTENCE} ${CODE_GONE_NOTE}`,
    );
    expect(lines[0]).toBe(`**Decision open** (decided 1 January 2026). ${noEnd}. Nothing else was open to them.`);
    for (const l of lines) expect(l).not.toContain('…');
  });

  it('leaves a record out only when it states nothing', () => {
    records([decision('empty', { statement: '   ', reason: 'Reason.' }), decision('fine', { decidedAt: 1 })]);
    expect(whyOfTopic(store, 'queue').ids).toEqual(['fine']);
  });

  it('shows no date for a record that has none, and no empty brackets', () => {
    records([decision('undated', { decidedAt: 0 }), decision('bare', { title: ' ', decidedAt: 0 })]);
    const { lines } = whyOfTopic(store, 'queue');
    expect(lines).toContain('**Decision undated**. Statement of undated. Reason of undated.');
    expect(lines).toContain('Statement of bare. Reason of bare.');
    for (const l of lines) expect(l).not.toMatch(/decided|1970/i);
  });

  it('shows at most five records, so history is what drops off, and none when the topic has none', () => {
    records([
      ...Array.from({ length: 5 }, (_, i) => decision(`ok${i}`, { decidedAt: Date.UTC(2026, 0, i + 1) })),
      decision('old', { status: 'superseded' }),
    ]);
    const { ids } = whyOfTopic(store, 'queue');
    expect(ids).toHaveLength(MAX_WHY_RECORDS);
    expect(ids).not.toContain('old');
    expect(ids[0]).toBe('ok4');
    expect(whyOfTopic(store, 'nowhere')).toEqual({ lines: [], ids: [] });
  });

  it('is never longer than the limits the page limit is computed from', () => {
    records(
      Array.from({ length: 8 }, (_, i) =>
        decision(`r${i}`, {
          title: 'T'.repeat(TITLE_CHARS),
          statement: 'S'.repeat(STATEMENT_CHARS),
          reason: 'R'.repeat(REASON_CHARS),
          status: 'superseded',
          statusNote: 'code-gone',
          decidedAt: Date.UTC(2026, 8, 28) + i,
        }),
      ),
    );
    const { lines } = whyOfTopic(store, 'queue');
    expect(lines).toHaveLength(MAX_WHY_RECORDS);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(WHY_LINE_MAX);
    expect(withWhy('Lead.', lines).length).toBeLessThanOrEqual('Lead.'.length + WHY_SECTION_MAX);
  });

  it('puts the section last on a page of the current shape, each record its own paragraph, and replaces an earlier one', () => {
    const page = 'Lead.\n\n## How it goes\nIt goes.\n\n## What it does not do\nIt does not.';
    const a = withWhy(page, ['**One** (decided 1 January 2026). First.', '**Two** (decided 2 January 2026). Second.']);
    expect(a).toBe(
      `${page}\n\n## ${WHY_HEADING}\n**One** (decided 1 January 2026). First.\n\n**Two** (decided 2 January 2026). Second.`,
    );
    expect(withWhy(a, ['**Three** (decided 3 January 2026). Third.'])).toBe(
      `${page}\n\n## ${WHY_HEADING}\n**Three** (decided 3 January 2026). Third.`,
    );
    expect(withWhy(a, [])).toBe(page);
  });

  it('puts the section before Gaps or Said in meetings on a page that has them, and leaves every other line alone', () => {
    const page =
      '## Summary\nS.\n\n## Errors and limits\n- E.\n\n## Gaps\nNot covered here: x\n\n## Said in meetings\nw';
    const a = withWhy(page, ['One.']);
    expect(a).toBe(
      `## Summary\nS.\n\n## Errors and limits\n- E.\n\n## ${WHY_HEADING}\nOne.\n\n## Gaps\nNot covered here: x\n\n## Said in meetings\nw`,
    );
    expect(withWhy(a, [])).toBe(page);
  });
});

describe('the why section follows the decision records', () => {
  const put = (text: string): NoteTree => {
    const tree = new NoteTree(store);
    tree.put(
      {
        id: 'queue',
        kind: 'feature',
        parent: null,
        title: 'Queue',
        text,
        links: [{ path: 'src/q.ts', start: 1, end: 3, section: '' }],
        related: [],
        status: 'ok',
        model: 'm',
        history: [],
      },
      1_000,
    );
    return tree;
  };
  const redact = async (t: string[]): Promise<string[]> => t;

  it("is built again when a record is added later, with the page's links, written date and the rest of its text unchanged", async () => {
    const tree = put('Lead.\n\n## How it goes\nIt goes.');
    expect(await rebuildWhySections(store, tree, { topicIds: ['queue'], redact })).toBe(0);
    records([decision('late')]);
    expect(await rebuildWhySections(store, tree, { topicIds: ['queue'], redact })).toBe(1);
    const node = tree.node('queue')!;
    expect(node.text).toBe(
      `Lead.\n\n## How it goes\nIt goes.\n\n## ${WHY_HEADING}\n**Decision late** (decided 5 October 2026). Statement of late. Reason of late.`,
    );
    expect(node.history).toEqual([{ type: 'decision', id: 'late' }]);
    expect(node.links).toEqual([{ path: 'src/q.ts', start: 1, end: 3, section: '' }]);
    expect(node.updatedAt).toBe(1_000);
    // Nothing changed since: nothing is stored again.
    expect(await rebuildWhySections(store, tree, { topicIds: ['queue'], redact })).toBe(0);
    // The record changes: the section changes with it, and a record that goes takes the section away.
    records([decision('late', { statement: 'Another statement.' })]);
    expect(await rebuildWhySections(store, tree, { topicIds: ['queue'], redact })).toBe(1);
    expect(tree.node('queue')!.text).toContain('Another statement.');
    store.topics.replaceDecisionTopics([]);
    await rebuildWhySections(store, tree, { topicIds: ['queue'], redact });
    expect(tree.node('queue')!.text).toBe('Lead.\n\n## How it goes\nIt goes.');
    expect(tree.node('queue')!.history).toEqual([]);
  });

  it('passes the section through the redaction', async () => {
    const tree = put('Lead.');
    records([decision('late')]);
    await rebuildWhySections(store, tree, {
      topicIds: ['queue'],
      redact: async (t) => t.map((x) => x.replace('Statement', 'REDACTED')),
    });
    expect(tree.node('queue')!.text).toContain('REDACTED of late.');
  });

  it('leaves a stale page as it is', async () => {
    records([decision('late')]);
    const tree = put('Lead.');
    tree.setStatus('queue', 'stale');
    expect(await rebuildWhySections(store, tree, { topicIds: ['queue'], redact })).toBe(0);
    expect(tree.node('queue')!.text).toBe('Lead.');
  });
});
