import { afterEach, describe, expect, it } from 'vitest';
import { foundBy } from '../../../../src/main/brain/answer/given';
import { buildCachePrefixRequest, prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { DATA_RULE, LISTENERS, RULES_MEETING, SPEECH_RULE } from '../../../../src/main/brain/answer/prompt';
import type { Store } from '../../../../src/main/brain/index/store';
import { Lookup } from '../../../../src/main/brain/lookup/lookup';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { project } from '../lookup/project';

const open: Store[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

const base = { links: [], related: [], status: 'ok', model: 'm' };

function made(o: { notes?: boolean; history?: boolean; pages?: boolean } = {}): Store {
  const s = project({ 'src/post.ts': ['send by zeppelin\nand wait'] });
  open.push(s);
  if (o.notes !== false) {
    const tree = new NoteTree(s);
    tree.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: 'A postal service.', ...base }, 1);
    if (o.pages !== false)
      tree.attachChild(
        'system',
        {
          id: 'post',
          kind: 'feature',
          title: 'Posting',
          text: '## How it goes\n\nA zeppelin carries the post.',
          ...base,
        },
        2,
      );
  }
  if (o.history)
    s.docs.replaceSource('/mem/a.md', [
      { kind: 'memory', source: '/mem/a.md', locator: 'a.md', ts: 3, text: 'Memory note a.md:\nzeppelins are slow' },
    ]);
  return s;
}

const prepare = async (s: Store, question: string, o: { looked?: boolean; heard?: string[] } = {}) => {
  const found = o.looked === false ? null : await foundBy(await Lookup.load(s), s, { question, vector: null });
  return prepareAsk(s, {
    projectDir: '/p/harbour',
    question,
    model: 'm',
    maxTokens: 700,
    nativeCitations: true,
    heard: o.heard,
    notes: {},
    found,
  });
};

const titles = (r: Awaited<ReturnType<typeof prepare>>) => (r.request?.documents ?? []).map((d) => d.title);

describe('a question of a prepared project', () => {
  it('is given the overview, what was looked up and the history, and no page of the notes whole', async () => {
    const s = made({ history: true });
    const r = await prepare(s, 'why does the zeppelin carry the post?');
    expect(titles(r)).toEqual([
      'Overview of harbour',
      'Explanations that fit the question',
      'Code and settings',
      expect.stringContaining('words occur'),
      "From the project's history",
    ]);
    const sent = r.request!.documents!.flatMap((d) => d.blocks.map((b) => b.text)).join('\n');
    expect(sent).toContain('send by zeppelin');
    expect(sent).toContain('zeppelins are slow');
    expect(sent).not.toContain('## How it goes');
    expect(r.evidence.documents).toEqual(r.request!.documents);
    const all = r.evidence.documents.flatMap((d) => d.blocks).reduce((n, b) => n + b.text.length, 0);
    expect(r.trace.noteChars + r.trace.evidenceChars).toBe(all);
    expect(r.trace.pages).toBe(1);
  });

  it('asks the model when only the lookup found something, and not when nothing found anything', async () => {
    const s = made({ pages: false });
    const r = await prepare(s, 'wait');
    expect(r.request).not.toBeNull();
    expect((await prepare(s, 'xylophone quartz')).request).toBeNull();
  });

  it('is answered from the overview and the history when nothing could be looked up', async () => {
    const s = made({ history: true });
    const r = await prepare(s, 'are zeppelins slow', { looked: false });
    expect(titles(r)).toEqual(['Overview of harbour', "From the project's history"]);
    // The overview comes with every question and is no page that was found for this one.
    expect(r.trace.pages).toBe(0);
    expect(r.trace.noteChars).toBeGreaterThan(0);
  });

  it('keeps the rules on data and speech in every request, and ends on who listens', async () => {
    const s = made();
    for (const heard of [undefined, ['Others: what carries the post?']]) {
      const r = await prepare(s, 'what carries the post by zeppelin?', { heard });
      expect(r.request!.system[0].text).toContain(DATA_RULE);
      if (heard) {
        expect(r.request!.system[0].text).toContain(RULES_MEETING);
        expect(r.request!.system[0].text).toContain(SPEECH_RULE);
      }
      expect(r.request!.messages[0].content.endsWith(`\n${LISTENERS}`)).toBe(true);
    }
  });

  it('loads the cache with the bytes an answer has up to the mark', async () => {
    const s = made({ history: true });
    const r = await prepare(s, 'what carries the post by zeppelin?', { heard: ['Others: x'] });
    const warm = buildCachePrefixRequest(s, { projectDir: '/p/harbour', model: 'm', nativeCitations: true })!;
    expect(warm.system).toEqual(r.request!.system);
    expect(warm.documents).toEqual([r.request!.documents![0]]);
    expect(warm.documents![0].cacheable).toBe(true);
  });

  it('loads nothing into the cache when the project has no overview', () => {
    expect(
      buildCachePrefixRequest(made({ notes: false }), { projectDir: 'x', model: 'm', nativeCitations: true }),
    ).toBeNull();
  });
});
