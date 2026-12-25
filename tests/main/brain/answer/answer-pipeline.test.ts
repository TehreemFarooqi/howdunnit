import { tempDir } from '../../../helpers/temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { ANSWER_VOICE, RULES_LABELLED, RULES_NATIVE, LISTENERS } from '../../../../src/main/brain/answer/prompt';
import { Store } from '../../../../src/main/brain/index/store';
import { MAX_HITS } from '../../../../src/main/brain/retrieve/evidence';

let dir: string;
let projectDir: string;
let store: Store;
const OCT1 = Date.UTC(2026, 9, 1, 10);

beforeEach(() => {
  dir = tempDir('hd-pipeline-');
  projectDir = join(dir, 'proj');
  store = new Store(join(dir, 'index.db'));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const ask = (question: string, nativeCitations = true) =>
  prepareAsk(store, { projectDir, question, model: 'claude-sonnet-5-5', maxTokens: 700, nativeCitations });

// A conversation excerpt: the lookup finds history and decision records and never repository code (see tests/main/brain/understand/notes-only-answers.test.ts).
const addFile = (name: string, body: string) => {
  const source = `/sessions/${name.replace(/\W/g, '_')}.jsonl`;
  store.docs.replaceSource(source, [{ kind: 'message', source, locator: 'L1', ts: OCT1, text: body }]);
};

describe('prepareAsk', () => {
  it('returns no request when the lookup finds nothing, so no model is called', () => {
    addFile('queue', 'claimJobs uses SKIP LOCKED');
    const r = ask('zebra xylophone quartz');
    expect(r.request).toBeNull();
    expect(r.evidence.documents).toEqual([]);
  });

  it('returns no request for a question with nothing searchable', () => {
    expect(ask('?!').request).toBeNull();
  });

  it('builds documents and a request from the hits', () => {
    addFile('queue', 'claimJobs uses SKIP LOCKED');
    const r = ask('how does claimJobs work?');
    expect(r.request).not.toBeNull();
    expect(r.evidence.documents).toHaveLength(1);
    expect(r.evidence.documents[0].kind).toBe('history');
    expect(r.request!.documents).toEqual(r.evidence.documents);
    expect(r.request!.messages).toEqual([
      {
        role: 'user',
        content: `${ANSWER_VOICE}\nAnswer shape: brief\nQuestion: how does claimJobs work?\n${LISTENERS}`,
      },
    ]);
    expect(r.request!.model).toBe('claude-sonnet-5-5');
    expect(r.request!.maxTokens).toBe(700);
  });

  it('passes nativeCitations through to the rules block', () => {
    addFile('queue', 'claimJobs uses SKIP LOCKED');
    expect(ask('claimJobs', true).request!.system[0].text).toBe(RULES_NATIVE);
    expect(ask('claimJobs', false).request!.system[0].text).toBe(RULES_LABELLED);
  });

  it('never packs more blocks than MAX_HITS', () => {
    for (let i = 0; i < MAX_HITS + 10; i++) addFile(`f${i}`, `claimJobs variant number ${i} unique${i}`);
    const r = ask('why claimJobs');
    const blocks = r.evidence.documents.reduce((n, d) => n + d.blocks.length, 0);
    expect(blocks).toBeGreaterThan(0);
    expect(blocks).toBeLessThanOrEqual(MAX_HITS);
  });

  describe('commits and memory notes as evidence for why questions', () => {
    const sha = 'abcdef1234567890abcdef1234567890abcdef12';
    const addHistory = () => {
      addFile('queue', 'Workers claim jobs with SKIP LOCKED inside a transaction');
      store.docs.replaceSource('git', [
        {
          kind: 'commit',
          source: 'git',
          locator: sha,
          ts: OCT1,
          text: `Commit ${sha.slice(0, 7)} (2026-10-01): moved the queue to Postgres because polling lost jobs`,
        },
      ]);
      store.docs.replaceSource('/mem/queue-notes.md', [
        {
          kind: 'memory',
          source: '/mem/queue-notes.md',
          locator: 'queue-notes.md',
          ts: OCT1,
          text: 'Memory note queue-notes.md:\nwe chose Postgres for the queue because polling lost jobs',
        },
      ]);
    };
    const texts = (r: ReturnType<typeof ask>) =>
      r.evidence.documents.flatMap((d) => d.blocks.map((b) => b.text)).join('\n');

    it('puts a commit and a memory note into the evidence, labelled, with citable references', () => {
      addHistory();
      const r = ask('why did we move the queue to Postgres because polling lost jobs');
      const all = texts(r);
      expect(all).toContain('commit abcdef1');
      expect(all).toContain('memory queue-notes.md');
      const titles = r.evidence.documents.map((d) => d.title);
      expect(titles).toContain('Commit abcdef1');
      expect(titles).toContain('Memory note: queue-notes.md');
      const refs = Object.values(r.evidence.references).filter((x) => x.kind === 'history');
      expect(refs.length).toBeGreaterThanOrEqual(2);
      for (const doc of r.evidence.documents)
        for (const b of doc.blocks) expect(r.evidence.references[b.id]).toBeDefined();
    });

    it('shows them to a how question with the same words only as a supplement', () => {
      addHistory();
      const r = ask('how does the queue move to Postgres because polling lost jobs');
      expect(texts(r)).toMatch(/commit abcdef1|memory queue-notes/);
      const kinds = r.evidence.documents.map((d) => d.kind);
      expect(kinds.length).toBeGreaterThan(0);
      expect(kinds.every((k) => k === 'history')).toBe(true);
    });
  });
});

describe('prepareAsk: likely about', () => {
  const topic = (id: string, title: string) => ({
    id,
    kind: 'functionality' as const,
    parent: null,
    title,
    summary: 's',
    importance: 3,
    aliases: [],
    depth: 1,
    status: 'written' as const,
    updatedAt: 0,
  });
  it('resolves active topic titles in order, skipping unknown ids, and puts them in a meeting request', () => {
    addFile('queue', 'claimJobs uses SKIP LOCKED');
    store.topics.replaceMap([topic('a', 'Claiming jobs'), topic('b', 'Billing')], [], []);
    const r = prepareAsk(store, {
      projectDir,
      question: 'claimJobs',
      model: 'm',
      maxTokens: 10,
      nativeCitations: true,
      heard: ['where is claimJobs'],
      notes: { workingContext: ['a', 'zzz', 'b'] },
    });
    expect(r.likelyAbout).toEqual(['Claiming jobs', 'Billing']);
    expect(r.request!.messages[0].content).toContain(
      `Likely about: Claiming jobs; Billing\n${ANSWER_VOICE}\nAnswer shape:`,
    );
  });
  it('counts only titles that stay non-empty after cleaning toward the cap of three', () => {
    addFile('queue', 'claimJobs uses SKIP LOCKED');
    store.topics.replaceMap(
      [
        topic('a', ';;;'),
        topic('b', '[]'),
        topic('c', 'Billing'),
        topic('d', 'Claiming jobs'),
        topic('e', 'Retries'),
        topic('f', 'Extra'),
      ],
      [],
      [],
    );
    const r = prepareAsk(store, {
      projectDir,
      question: 'claimJobs',
      model: 'm',
      maxTokens: 10,
      nativeCitations: true,
      heard: ['where is claimJobs'],
      notes: { workingContext: ['a', 'b', 'c', 'd', 'e', 'f'] },
    });
    expect(r.likelyAbout).toEqual(['Billing', 'Claiming jobs', 'Retries']);
    expect(r.request!.messages[0].content).toContain(
      `Likely about: Billing; Claiming jobs; Retries\n${ANSWER_VOICE}\nAnswer shape:`,
    );
  });
  it('is empty with no active topic or no notes', () => {
    addFile('queue', 'claimJobs uses SKIP LOCKED');
    expect(ask('claimJobs').likelyAbout).toEqual([]);
  });
});
