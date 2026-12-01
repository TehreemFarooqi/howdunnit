import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import { OVERLAY, setup as buildService } from '../../../helpers/meeting-service';

const hits = { current: [] as { id: string; title: string }[] };

async function setup(over: Partial<MeetingDeps> = {}) {
  hits.current = [];
  const h = buildService({ now: () => 0, topicSearch: vi.fn((_text: string) => hits.current), ...over });
  await h.svc.start(OVERLAY);
  const say = (i: number, text: string, kind: 'start' | 'update' | 'end' = 'end') =>
    h.handlers().onTurn({ kind, turnIndex: i, text });
  return { svc: h.svc, say, emitted: h.transcripts, deps: h.deps };
}
afterEach(() => vi.restoreAllMocks());

describe('the conversation topic in a meeting', () => {
  it('is picked after a final turn and sent with the transcript as titles only', async () => {
    const s = await setup();
    hits.current = [{ id: 'claiming', title: 'Claiming jobs' }];
    s.say(0, 'we should look at how workers claim jobs');
    expect(s.svc.activeTopic()).toEqual({ ids: ['claiming'], titles: ['Claiming jobs'] });
    expect(s.emitted.at(-1)?.topic).toEqual(['Claiming jobs']);
  });

  it('searches the final turns joined, not an interim turn', async () => {
    const s = await setup();
    s.say(0, 'first final turn');
    s.say(1, 'second turn still being spoken', 'update');
    s.say(2, 'third final turn');
    const search = s.deps.topicSearch as ReturnType<typeof vi.fn>;
    expect(search).toHaveBeenLastCalledWith('first final turn third final turn', 'p1');
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('does not search for the same final turn twice', async () => {
    const s = await setup();
    s.say(0, 'hello there');
    s.say(0, 'hello there');
    expect(s.deps.topicSearch).toHaveBeenCalledTimes(1);
  });

  it('is cleared when the meeting stops, and the overlay is told', async () => {
    const s = await setup();
    hits.current = [{ id: 'claiming', title: 'Claiming jobs' }];
    s.say(0, 'claim jobs');
    s.svc.stop();
    expect(s.svc.activeTopic()).toEqual({ ids: [], titles: [] });
    expect(s.emitted.at(-1)).toEqual({ turns: [], topic: [] });
  });

  it('a search that throws never breaks the meeting', async () => {
    const s = await setup({
      topicSearch: () => {
        throw new Error('index gone');
      },
    });
    expect(() => s.say(0, 'anything at all')).not.toThrow();
    expect(s.svc.status().state).toBe('listening');
    expect(s.svc.activeTopic().ids).toEqual([]);
  });

  it('without a topic search there is no topic', async () => {
    const s = await setup({ topicSearch: undefined });
    s.say(0, 'anything at all');
    expect(s.svc.activeTopic().ids).toEqual([]);
    expect(s.emitted.at(-1)?.topic).toEqual([]);
  });

  it('writes nothing to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation(() => undefined),
    );
    const s = await setup();
    hits.current = [{ id: 'claiming', title: 'Claiming jobs' }];
    s.say(0, 'secret words about claiming jobs');
    s.svc.stop();
    for (const sp of spies) expect(JSON.stringify(sp.mock.calls)).not.toContain('secret words');
  });
});
