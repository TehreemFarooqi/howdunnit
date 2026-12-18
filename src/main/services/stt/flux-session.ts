import type { SttTurn } from '../../../shared/types';
import type { FluxTurnEvent } from './flux';
import { FluxClient, type FluxAuth, type WebSocketCtor } from './flux-client';
import type { SttHandlers, SttSession } from './provider';

// EagerEndOfTurn is the service's early sign that a turn is ending; the meeting service may start work on it and cancels it on TurnResumed.
const KIND: Partial<Record<FluxTurnEvent, SttTurn['kind']>> = {
  StartOfTurn: 'start',
  Update: 'update',
  EagerEndOfTurn: 'eager',
  TurnResumed: 'resumed',
  EndOfTurn: 'end',
};

export async function openFluxSession(
  auth: string | FluxAuth,
  handlers: SttHandlers,
  Socket?: WebSocketCtor,
  tag: string | null = null,
): Promise<SttSession> {
  const client = new FluxClient(
    auth,
    {
      onMessage: (m) => {
        if (m.kind !== 'turn') return;
        const kind = KIND[m.event];
        if (kind) handlers.onTurn({ kind, turnIndex: m.turnIndex, text: m.text });
      },
      onClose: (reason) => handlers.onClose(reason),
    },
    Socket,
    undefined,
    tag,
  );
  await client.open();
  return { sendAudio: (frame) => client.sendAudio(frame), close: () => client.close() };
}
