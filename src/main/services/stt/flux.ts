import { z } from 'zod';

// Deepgram Flux (wss://api.deepgram.com/v2/listen) server messages, reduced to what the app uses. Everything the
// service sends is untrusted data: a message is parsed against a schema and anything else is ignored. The free-text
// `description` of warnings and errors is never kept (it could carry anything and is never needed).

export const MAX_FLUX_MESSAGE_CHARS = 65_536;
export const MAX_TURN_CHARS = 4_000;

export type FluxTurnEvent = 'StartOfTurn' | 'Update' | 'EagerEndOfTurn' | 'TurnResumed' | 'EndOfTurn';

export type FluxMessage =
  | { kind: 'connected' }
  | { kind: 'turn'; event: FluxTurnEvent; turnIndex: number; text: string }
  | { kind: 'warning'; code: string }
  | { kind: 'error'; code: string }
  | { kind: 'ignored' };

const IGNORED: FluxMessage = Object.freeze({ kind: 'ignored' }) as FluxMessage;

const turnInfo = z.object({
  type: z.literal('TurnInfo'),
  event: z.enum(['StartOfTurn', 'Update', 'EagerEndOfTurn', 'TurnResumed', 'EndOfTurn']),
  turn_index: z.number().int().min(0).max(1_000_000),
  transcript: z.string().transform((s) => s.slice(0, MAX_TURN_CHARS)),
});

const code = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

export function parseFluxMessage(data: unknown): FluxMessage {
  if (typeof data !== 'string' || data.length > MAX_FLUX_MESSAGE_CHARS) return IGNORED;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return IGNORED;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return IGNORED;
  const type = (raw as { type?: unknown }).type;
  if (type === 'Connected') return { kind: 'connected' };
  if (type === 'TurnInfo') {
    const p = turnInfo.safeParse(raw);
    if (!p.success) return IGNORED;
    return {
      kind: 'turn',
      event: p.data.event,
      turnIndex: p.data.turn_index,
      text: p.data.transcript,
    };
  }
  if (type === 'Warning' || type === 'Error') {
    const c = code.safeParse((raw as { code?: unknown }).code);
    return { kind: type === 'Error' ? 'error' : 'warning', code: c.success ? c.data : 'UNKNOWN' };
  }
  return IGNORED;
}
