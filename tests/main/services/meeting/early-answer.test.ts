import { describe, expect, it, vi } from 'vitest';
import { startEarlyAnswer } from '../../../../src/main/services/meeting/early-answer';
import type { AskSink } from '../../../../src/main/services/ask/ask';

type Args = { onPrepared?: (p: { coverage: 'full'; topicIds: string[] }) => void; sink: AskSink; signal: AbortSignal };

function sinkLog() {
  const log: string[] = [];
  const sink: AskSink = {
    delta: (t) => log.push(`delta:${t}`),
    reference: () => log.push('reference'),
    done: () => log.push('done'),
    error: (m) => log.push(`error:${m}`),
  };
  return { log, sink };
}

describe('startEarlyAnswer', () => {
  it('holds everything the answer says until it is attached, then replays it in order and goes on live', async () => {
    let args!: Args;
    let finish!: () => void;
    const run = vi.fn((a: Args) => {
      args = a;
      return new Promise<void>((resolve) => (finish = resolve));
    });
    const early = startEarlyAnswer({ run: run as never });
    args.onPrepared?.({ coverage: 'full', topicIds: ['t1'] });
    args.sink.delta('Hello');
    const { log, sink } = sinkLog();
    const prepared = vi.fn();
    const attached = early.attach({ onPrepared: prepared, sink });
    expect(log).toEqual(['delta:Hello']);
    expect(prepared).toHaveBeenCalledWith({ coverage: 'full', topicIds: ['t1'] });
    args.sink.delta(' there');
    args.sink.done({} as never);
    finish();
    expect(await attached).toBe(true);
    expect(log).toEqual(['delta:Hello', 'delta: there', 'done']);
  });

  it('sends nothing before it is attached', () => {
    let args!: Args;
    startEarlyAnswer({ run: ((a: Args) => ((args = a), new Promise<void>(() => undefined))) as never });
    expect(() => args.sink.delta('x')).not.toThrow();
  });

  it('cancel aborts the answer own signal while it is running, drops what was held and tells nobody', async () => {
    let args!: Args;
    const early = startEarlyAnswer({ run: ((a: Args) => ((args = a), new Promise<void>(() => undefined))) as never });
    args.sink.delta('held');
    expect(args.signal.aborted).toBe(false);
    early.cancel();
    expect(args.signal.aborted).toBe(true);
    const { log, sink } = sinkLog();
    args.sink.delta('late');
    expect(await early.attach({ sink })).toBe(false);
    expect(log).toEqual([]);
  });

  it('cancel after the run has ended aborts nothing, and the signal is never shared with another answer', async () => {
    let args!: Args;
    const early = startEarlyAnswer({ run: (async (a: Args) => ((args = a), a.sink.done({} as never))) as never });
    await new Promise((r) => setTimeout(r, 0));
    early.cancel();
    expect(args.signal.aborted).toBe(false);
    let other!: Args;
    startEarlyAnswer({ run: ((a: Args) => ((other = a), new Promise<void>(() => undefined))) as never });
    expect(other.signal).not.toBe(args.signal);
  });

  it('a run that ends with nothing said (another answer replaced it) reports false so the caller can ask afresh', async () => {
    const early = startEarlyAnswer({ run: (async () => undefined) as never });
    const { sink } = sinkLog();
    expect(await early.attach({ sink })).toBe(false);
  });

  it('a run that throws is an answer that said nothing', async () => {
    const early = startEarlyAnswer({ run: (() => Promise.reject(new Error('boom'))) as never });
    const { sink } = sinkLog();
    expect(await early.attach({ sink })).toBe(false);
  });
});

describe('a held answer whose run ended without a result', () => {
  it('replays nothing and reports false, so the question is asked afresh', async () => {
    const early = startEarlyAnswer({
      run: (async (a: Args) => {
        a.onPrepared?.({ coverage: 'full', topicIds: [] });
        a.sink.delta('half an answer');
      }) as never,
    });
    await new Promise((r) => setTimeout(r, 0));
    const { log, sink } = sinkLog();
    const prepared = vi.fn();
    expect(await early.attach({ onPrepared: prepared, sink })).toBe(false);
    expect(log).toEqual([]);
    expect(prepared).not.toHaveBeenCalled();
  });

  it('a finished one is still replayed, ending in an error or not', async () => {
    const early = startEarlyAnswer({
      run: (async (a: Args) => {
        a.sink.delta('part');
        a.sink.error('no');
      }) as never,
    });
    await new Promise((r) => setTimeout(r, 0));
    const { log, sink } = sinkLog();
    expect(await early.attach({ sink })).toBe(true);
    expect(log).toEqual(['delta:part', 'error:no']);
  });
});
