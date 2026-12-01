import { describe, expect, it, vi } from 'vitest';
import type { MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import type { SttProvider, SttSession } from '../../../../src/main/services/stt/provider';
import { OVERLAY, setup } from '../../../helpers/meeting-service';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function build(over: Partial<MeetingDeps> = {}) {
  const h = setup({ now: () => 0, ...over });
  const say = (i: number, text: string) => h.handlers().onTurn({ kind: 'end', turnIndex: i, text });
  return { svc: h.svc, say, emitted: h.transcripts, deps: h.deps };
}

describe('the meeting service and matching by meaning', () => {
  it('warms the topic search once when listening starts, after the speech sessions open and not before', async () => {
    let finish!: (s: SttSession) => void;
    const warmTopics = vi.fn();
    const slow = { sendAudio: vi.fn(() => true), close: vi.fn() } satisfies SttSession;
    const provider = {
      id: 'p',
      displayName: 'p',
      needsApiKey: true,
      verify: vi.fn(),
      open: vi.fn(() => new Promise<SttSession>((r) => (finish = r))),
    } as unknown as SttProvider;
    const s = build({ warmTopics, sttProvider: () => provider });
    const started = s.svc.start(OVERLAY);
    await flush();
    expect(warmTopics).not.toHaveBeenCalled();
    finish(slow);
    await started;
    expect(warmTopics).toHaveBeenCalledTimes(1);
  });

  it('does not warm with no agreement note, and a failing warm does not break the start', async () => {
    const warmTopics = vi.fn();
    const no = build({ warmTopics, takeAgreement: () => null });
    await no.svc.start(OVERLAY);
    expect(warmTopics).not.toHaveBeenCalled();
    const bad = build({
      warmTopics: () => {
        throw new Error('x');
      },
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await bad.svc.start(OVERLAY)).ok).toBe(true);
  });

  it('emits the transcript again when a late topic update changes the titles', async () => {
    let resolve!: (h: Array<{ id: string; title: string }>) => void;
    const s = build({ topicSearch: () => new Promise((r) => (resolve = r)) });
    await s.svc.start(OVERLAY);
    s.say(0, 'tell me about invoices');
    const before = s.emitted.length;
    expect(s.emitted.at(-1)?.topic).toEqual([]);
    resolve([{ id: 'a', title: 'Invoices' }]);
    await flush();
    expect(s.emitted.length).toBe(before + 1);
    expect(s.emitted.at(-1)?.topic).toEqual(['Invoices']);
    expect(s.emitted.at(-1)?.turns.map((t) => t.text)).toEqual(['tell me about invoices']);
  });

  it('does not emit again when the late update changes no title', async () => {
    let resolve!: (h: Array<{ id: string; title: string }>) => void;
    const s = build({ topicSearch: () => new Promise((r) => (resolve = r)) });
    await s.svc.start(OVERLAY);
    s.say(0, 'nothing relevant');
    const before = s.emitted.length;
    resolve([]);
    await flush();
    expect(s.emitted.length).toBe(before);
  });

  it('does not emit, or change anything, after Stop', async () => {
    let resolve!: (h: Array<{ id: string; title: string }>) => void;
    const s = build({ topicSearch: () => new Promise((r) => (resolve = r)) });
    await s.svc.start(OVERLAY);
    s.say(0, 'tell me about invoices');
    s.svc.stop();
    const after = s.emitted.length;
    resolve([{ id: 'a', title: 'Invoices' }]);
    await flush();
    expect(s.emitted.length).toBe(after);
    expect(s.svc.activeTopic().titles).toEqual([]);
  });

  it('exposes topicSettled, which resolves when the waiting update has been applied', async () => {
    let resolve!: (h: Array<{ id: string; title: string }>) => void;
    const s = build({ topicSearch: () => new Promise((r) => (resolve = r)) });
    await s.svc.start(OVERLAY);
    await s.svc.topicSettled(); // idle: at once
    s.say(0, 'tell me about invoices');
    let done = false;
    void s.svc.topicSettled().then(() => (done = true));
    await flush();
    expect(done).toBe(false);
    resolve([{ id: 'a', title: 'Invoices' }]);
    await flush();
    expect(done).toBe(true);
    expect(s.svc.activeTopic().ids).toEqual(['a']);
  });
});
