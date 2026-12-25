import { afterEach, describe, expect, it } from 'vitest';
import { prepareAsk, type PreparedAsk } from '../../../../src/main/brain/answer/pipeline';
import { REPO_SCHEMA, Store } from '../../../../src/main/brain/index/store';
import { recomputeStatuses, type Decision } from '../../../../src/main/brain/understand/decisions';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { Topic } from '../../../../src/main/brain/model/topic';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { sanitizeStoredSettings } from '../../../../src/shared/settings-schema';
import { decisionRecord } from '../../../helpers/decision-mining';

const T = Date.UTC(2026, 9, 1, 10);
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PROJECT = '/p';

const open: Store[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

const topic = (id: string): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title: `Topic ${id}`,
  summary: 's',
  importance: 3,
  aliases: [],
  depth: 1,
  status: 'written',
  updatedAt: 0,
});
const base = { links: [], related: [], status: 'ok', model: 'm' };

const decision = (over: Partial<Decision> = {}): Decision =>
  decisionRecord({
    title: 'Hold jobs in SQLite',
    statement: 'The queue holds pending jobs in SQLite with a visibility timeout.',
    decidedAt: T,
    ...over,
  });

const addFile = (store: Store, rel: string, body: string): void => {
  const path = `${PROJECT}/${rel}`;
  store.fileTable.replaceFileIndex({
    path,
    rel,
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
  });
  store.docs.replaceSource(path, [
    { kind: 'code', source: path, locator: 'L1-10', ts: T, text: `File: ${rel} (lines 1-10)\n${body}` },
  ]);
};

/** A project with small notes, code, a conversation, a commit and one decision linked to the queue topic. */
async function project(o: { withNotes?: boolean } = {}): Promise<Store> {
  const store = new Store(':memory:');
  open.push(store);
  store.meta.set('repo-schema', String(REPO_SCHEMA));
  addFile(store, 'src/queue.ts', 'the queue holds pending jobs in a table');
  addFile(store, 'src/worker.ts', 'the queue holds pending jobs until a worker claims them');
  addFile(store, 'src/retry.ts', 'the queue holds pending jobs for retry');
  store.docs.replaceSource('/c/s.jsonl', [
    {
      kind: 'message',
      source: '/c/s.jsonl',
      locator: 's#1',
      ts: T,
      text: 'we talked about why the queue holds pending jobs in sqlite',
    },
  ]);
  store.docs.replaceSource('git', [
    {
      kind: 'commit',
      source: 'git',
      locator: SHA,
      ts: T,
      text: `Commit ${SHA.slice(0, 7)} (2026-10-01): the queue holds pending jobs in sqlite`,
    },
  ]);
  if (o.withNotes !== false) {
    const tree = new NoteTree(store);
    tree.put({
      id: 'system',
      kind: 'system',
      parent: null,
      title: 'Overview',
      text: '## Purpose\nA job service.',
      ...base,
    });
    tree.put({
      id: 'queue',
      kind: 'feature',
      parent: 'system',
      title: 'The queue',
      text: '## Summary\nThe queue holds pending jobs in SQLite. Each worker claims a job and hides it for a visibility timeout.\n',
      ...base,
    });
    tree.put({
      id: 'billing',
      kind: 'feature',
      parent: 'system',
      title: 'Billing',
      text: '## Summary\nBilling makes invoices.',
      ...base,
    });
    store.topics.replaceMap([topic('queue'), topic('billing')], [], []);
    store.decisions.putDecisions({ id: d1.episode, hash: 'h', files: ['src/queue.ts'] }, [d1]);
    store.topics.replaceDecisionTopics([{ decisionId: 'd1', topicId: 'queue' }]);
    await recomputeStatuses(store, { prune: false });
  }
  return store;
}
const d1 = decision();

const COVERED = 'what do the pending jobs of the queue hold';
const COVERED_WHY = 'why does the queue hold pending jobs in SQLite';
const THIN = 'what does the queue hold for retry';
const NAMED = 'what do the pending jobs of the queue hold in src/worker.ts';

const ask = (store: Store, question: string): PreparedAsk =>
  prepareAsk(store, { projectDir: PROJECT, question, model: 'm', maxTokens: 700, nativeCitations: true, notes: {} });
const titles = (p: PreparedAsk): string[] => p.evidence.documents.map((d) => d.title);
const kinds = (p: PreparedAsk): string[] => p.evidence.documents.map((d) => d.kind);

describe('answers come from the notes alone', () => {
  it('sends no repository code of its own for any question: code comes only with what the caller looked up', async () => {
    const store = await project();
    for (const q of [COVERED, COVERED_WHY, THIN, NAMED]) {
      const got = ask(store, q);
      expect(kinds(got)).not.toContain('code');
      expect(titles(got).some((t) => t.startsWith('src/'))).toBe(false);
      expect(Object.values(got.evidence.references).some((r) => r.kind === 'code')).toBe(false);
    }
  });

  it('sends no repository code when there are no notes either', async () => {
    const store = await project({ withNotes: false });
    expect(kinds(ask(store, COVERED))).not.toContain('code');
    expect(
      kinds(
        prepareAsk(store, {
          projectDir: PROJECT,
          question: COVERED,
          model: 'm',
          maxTokens: 700,
          nativeCitations: true,
        }),
      ),
    ).not.toContain('code');
  });

  it('keeps the overview, the decision records and the history', async () => {
    const store = await project();
    const got = ask(store, COVERED_WHY);
    expect(kinds(got)).toContain('note');
    const past = got.evidence.documents.find((d) => d.title === "From the project's history")!;
    const said = past.blocks.map((b) => b.text.split('\n')[0]);
    expect(said).toContain('Decision record: Hold jobs in SQLite');
    expect(said.some((t) => t.startsWith('Claude Code session') || t.startsWith('Commit'))).toBe(true);
    expect(got.trace.historyHits).toBeGreaterThan(0);
    expect(got.trace.decisions).toBe(1);
  });

  it('still answers NOT_FOUND without a model call when there are no pages and no history hit', async () => {
    const store = await project({ withNotes: false });
    const none = prepareAsk(store, {
      projectDir: PROJECT,
      question: 'zebra xylophone quartz',
      model: 'm',
      maxTokens: 700,
      nativeCitations: true,
      notes: {},
    });
    expect(none.request).toBeNull();
    expect(none.trace.pages).toBe(0);
  });

  it('holds counts and fixed words only in the trace, with no mode and no code count', async () => {
    const store = await project();
    const t = ask(store, COVERED_WHY).trace;
    expect(Object.keys(t).sort()).toEqual(
      ['coverage', 'decisions', 'evidenceChars', 'historyHits', 'noteChars', 'pages', 'reasons'].sort(),
    );
    expect(t).toMatchObject({ coverage: 'covered', reasons: [], pages: 0, decisions: 1 });
    const json = JSON.stringify(t).toLowerCase();
    for (const w of ['queue', 'pending', 'sqlite', 'billing', 'invoices', 'overview']) expect(json).not.toContain(w);
    const thin = ask(store, THIN).trace;
    expect(thin.reasons).toEqual(['uncovered-term']);
  });

  it('has no answer setting, and a stored file that still holds one loads', () => {
    expect('answer' in DEFAULT_SETTINGS).toBe(false);
    expect(sanitizeStoredSettings({ answer: { evidence: 'conditional' }, meeting: { microphone: false } })).toEqual({
      meeting: { microphone: false },
    });
    expect(sanitizeStoredSettings({ answer: { evidence: 'hybrid' } })).toEqual({});
  });
});
