import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocketCtor } from '../../../../src/main/services/stt/flux-client';
import { openFluxSession } from '../../../../src/main/services/stt/flux-session';
import { FakeWs } from '../../../helpers/fake-ws';

const Socket = FakeWs as unknown as WebSocketCtor;
const info = (event: string, text: string, turn = 0) => ({
  type: 'TurnInfo',
  event,
  turn_index: turn,
  transcript: text,
  end_of_turn_confidence: 0.2,
});

beforeEach(() => FakeWs.reset());

async function open() {
  const handlers = { onTurn: vi.fn(), onClose: vi.fn() };
  const opening = openFluxSession('k', handlers, Socket);
  FakeWs.instances[0].accept();
  const session = await opening;
  return { session, handlers, ws: FakeWs.instances[0] };
}

describe('openFluxSession', () => {
  it('maps every Flux turn event to its own kind, the early end of turn included', async () => {
    const { handlers, ws } = await open();
    ws.serverSays(info('StartOfTurn', 'where'));
    ws.serverSays(info('Update', 'where do we'));
    ws.serverSays(info('EagerEndOfTurn', 'where do we claim jobs'));
    ws.serverSays(info('TurnResumed', 'where do we claim jobs from'));
    ws.serverSays(info('EndOfTurn', 'where do we claim jobs from the queue', 0));
    expect(handlers.onTurn.mock.calls.map((c) => c[0])).toEqual([
      { kind: 'start', turnIndex: 0, text: 'where' },
      { kind: 'update', turnIndex: 0, text: 'where do we' },
      { kind: 'eager', turnIndex: 0, text: 'where do we claim jobs' },
      { kind: 'resumed', turnIndex: 0, text: 'where do we claim jobs from' },
      { kind: 'end', turnIndex: 0, text: 'where do we claim jobs from the queue' },
    ]);
  });

  it('forwards audio, reports a server close and closes cleanly on request', async () => {
    const { session, handlers, ws } = await open();
    const frame = new ArrayBuffer(2560);
    expect(session.sendAudio(frame)).toBe(true);
    expect(ws.sent).toEqual([frame]);
    ws.serverCloses();
    expect(handlers.onClose).toHaveBeenCalledExactlyOnceWith('closed');
  });

  it('close() does not report a close', async () => {
    const { session, handlers } = await open();
    session.close();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it('rejects when the socket never connects', async () => {
    const opening = openFluxSession('k', { onTurn: vi.fn(), onClose: vi.fn() }, Socket);
    FakeWs.instances[0].serverCloses();
    await expect(opening).rejects.toThrow('open-failed');
  });
});
