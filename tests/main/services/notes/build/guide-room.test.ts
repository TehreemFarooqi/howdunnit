import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { buildNotes, ERROR_TEXT } from '../../../../../src/main/services/notes/build/orchestrator';
import { codeStore, guideAgent, largeCodeStore, PARTS, type GuideCallKind } from '../../../../helpers/guide-agent';
import { buildDeps } from '../../../../helpers/staged-agent';

// When the room for the code is halved: the provider named size, or refused the very same request twice with no cause. It is
// remembered only once a request in the smaller room was answered, and forgotten with the notes.

let store: ReturnType<typeof codeStore>;
beforeEach(() => {
  store = largeCodeStore();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  store.close();
  vi.restoreAllMocks();
});

const reply = (status: number, message = 'refused') => Object.assign(new Error(message), { statusCode: status });
const UNEXPLAINED = () => reply(400);
const TOO_LONG = () => reply(400, 'prompt is too long: 250000 tokens > 200000 maximum');

/** A preparation in which the first `times` calls of `kind` are refused. */
async function prepare(kind: GuideCallKind, times: number, err: () => Error) {
  let refused = 0;
  const agent = guideAgent({
    onCall: (c) => {
      if (c.kind === kind && refused < times) {
        refused++;
        throw err();
      }
    },
  });
  const out = await buildNotes(buildDeps(store, { run: agent.run }));
  return { out, calls: agent.of(kind), room: store.meta.get('guide-room') };
}

describe('the room for the code of the guide', () => {
  it.each<GuideCallKind>(['opening', 'chapters'])(
    'asks a request refused with no cause once more as it is: %s',
    async (kind) => {
      const r = await prepare(kind, 1, UNEXPLAINED);
      expect(r.out.reason).toBe('finished');
      expect(r.calls).toHaveLength(2);
      expect(r.calls[1].opts.instructions).toBe(r.calls[0].opts.instructions);
      expect(r.calls[1].message).toBe(r.calls[0].message);
      expect(r.room).toBeUndefined();
    },
  );

  it.each<GuideCallKind>(['opening', 'chapters'])(
    'halves it when the very same request is refused twice, and remembers that once answered: %s',
    async (kind) => {
      const r = await prepare(kind, 2, UNEXPLAINED);
      expect(r.out.reason).toBe('finished');
      expect(r.calls).toHaveLength(3);
      expect(r.room).toBeDefined();
    },
  );

  it('halves it at once when the provider names the size', async () => {
    const r = await prepare('opening', 1, TOO_LONG);
    expect(r.out.reason).toBe('finished');
    expect(r.calls).toHaveLength(2);
    expect(r.room).toBeDefined();
  });

  it.each<[string, () => Error, number, string]>([
    ['refused with no cause', UNEXPLAINED, 6, ERROR_TEXT['request refused']],
    ['too large', TOO_LONG, 3, ERROR_TEXT['too large']],
  ])(
    'gives up at the smallest room, and remembers no room that was never answered: %s',
    async (_name, err, calls, says) => {
      const r = await prepare('opening', Infinity, err);
      expect(r.out.reason).toBe('error');
      expect(r.out.message).toContain(says.replace(/\.$/, ''));
      expect(r.calls).toHaveLength(calls);
      expect(r.room).toBeUndefined();
    },
  );

  it('asks each part call again for itself, and says the request was refused when that does not help', async () => {
    const r = await prepare('parts', Infinity, UNEXPLAINED);
    expect(r.out.reason).toBe('error');
    expect(r.out.message).toContain(ERROR_TEXT['request refused'].replace(/\.$/, ''));
    expect(r.room).toBeUndefined();
  });

  it('writes what the other calls give when one stays refused, and goes on with what is missing', async () => {
    // A project so small that no smaller room would send less: the request cannot be made another one.
    store.close();
    store = codeStore();
    const agent = guideAgent({
      onCall: (c) => {
        if (c.kind === 'parts' && c.titles.includes(PARTS[0].title)) throw UNEXPLAINED();
      },
    });
    const out = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(out.reason).toBe('error');
    expect(out.message).toContain(ERROR_TEXT['request refused'].replace(/\.$/, ''));
    const refused = agent.of('parts').filter((c) => c.titles.includes(PARTS[0].title));
    expect(refused).toHaveLength(2);
    expect(agent.of('parts')).toHaveLength(3);
    expect(agent.of('chapters')).toHaveLength(1);
    const written = agent.of('parts').find((c) => !c.titles.includes(PARTS[0].title))!.titles;
    const tree = new NoteTree(store);
    for (const t of written) expect(tree.node(t.toLowerCase())).toBeDefined();
    expect(tree.node('settings')).toBeDefined();

    const again = guideAgent();
    expect((await buildNotes(buildDeps(store, { run: again.run }))).reason).toBe('finished');
    expect(
      again
        .of('parts')
        .flatMap((c) => c.titles)
        .sort(),
    ).toEqual([...refused[0].titles].sort());
    expect(again.of('chapters')).toHaveLength(0);
  });

  it.each<[string, () => Error, number]>([
    ['refused with no cause', UNEXPLAINED, 2],
    ['too large', TOO_LONG, 1],
  ])(
    'sends a small project’s opening no more often than a smaller room can change it: %s',
    async (_name, err, calls) => {
      store.close();
      store = codeStore();
      const r = await prepare('opening', Infinity, err);
      expect(r.out.reason).toBe('error');
      expect(r.calls).toHaveLength(calls);
    },
  );

  it('forgets it when the notes are deleted', async () => {
    expect((await prepare('opening', 1, TOO_LONG)).room).toBeDefined();
    new NoteTree(store).clear();
    expect(store.meta.get('guide-room')).toBeUndefined();
  });
});
