import { app, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { resolve } from 'node:path';
import type { z } from 'zod';
import { CHANNEL_AUDIENCE, type Audience } from '../../shared/ipc-contract';
import { UserFacingError } from './user-facing-error';
import { devOriginOf, isTrustedFrame, type FrameLike, type SenderPolicy } from '../trusted-frame';

export { isTrustedFrame, type FrameLike, type SenderPolicy };

// The only file in the app that touches ipcMain (handle for invoke, on via
// handleSend for fire-and-forget). Every entry point goes through handle() or
// handleSend(): the sender must be the top-level frame of one of our own
// pages, and the arguments must parse against the channel's zod tuple.

export function defaultSenderPolicy(): SenderPolicy {
  return {
    devOrigin: app.isPackaged ? null : devOriginOf(process.env.ELECTRON_RENDERER_URL),
    // The main bundle is out/main/index.js; the pages are out/renderer/**.
    rendererDir: resolve(__dirname, '../renderer'),
  };
}

let policy: SenderPolicy | null = null;
const registry = new Map<string, z.ZodType>();
const sendRegistry = new Map<string, z.ZodType>();
const dropCounts = new Map<string, number>();
const dropLogged = new Set<string>();

export function registeredSendChannels(): string[] {
  return [...sendRegistry.keys()].sort();
}

export function registeredSendSchema(channel: string): z.ZodType | undefined {
  return sendRegistry.get(channel);
}

/** How many messages on a fire-and-forget channel were dropped. For tests and diagnostics; it holds no message content. */
export function droppedSendCount(channel: string): number {
  return dropCounts.get(channel) ?? 0;
}

/**
 * Counts a message a send handler decided not to act on (the wrapper's own drops use the same count). The first drop of
 * each reason per channel is logged by channel and reason only: fixed words, never the payload.
 */
export function noteSendDrop(channel: string, reason: string): void {
  dropCounts.set(channel, (dropCounts.get(channel) ?? 0) + 1);
  dropCounts.set(`${channel}:${reason}`, (dropCounts.get(`${channel}:${reason}`) ?? 0) + 1);
  const tag = `${channel}:${reason}`;
  if (dropLogged.has(tag)) return;
  dropLogged.add(tag);
  console.error(`[ipc] ${channel} dropped a message: ${reason}`);
}

/** How many messages on a channel were dropped for one reason (see noteSendDrop). */
export function droppedSendReasonCount(channel: string, reason: string): number {
  return dropCounts.get(`${channel}:${reason}`) ?? 0;
}

export function setSenderPolicy(p: SenderPolicy | null): void {
  policy = p;
}

/** What an invoke from a window that may not call the channel is refused with. One sentence, the same for every channel and every argument. */
export const NOT_FROM_THIS_WINDOW = 'Not available from this window.';

/** The `webContents` ids of the windows as they are now, or null for a window that does not exist. Read at every call, never kept. `test` is the audio test's hidden window, which exists only while a test runs. */
export interface WindowIds {
  main(): number | null;
  bar(): number | null;
  test?(): number | null;
}

// Until registerIpc gives the real windows there are none, so every channel is refused (fail closed).
let windowIds: WindowIds = { main: () => null, bar: () => null };

export function setWindowIds(ids: WindowIds): void {
  windowIds = ids;
}

const idNow = (read: () => number | null): number | null => {
  try {
    const id = read();
    return typeof id === 'number' ? id : null;
  } catch {
    return null; // a window being torn down is no window
  }
};

/** Which of our windows a sender is, by the ids as they are now. A missing window never matches, so no id (not even a missing one) equals "no window". */
export function senderWindow(event: { sender?: { id?: unknown } }): 'main' | 'bar' | 'test' | null {
  const senderId = event.sender?.id;
  if (typeof senderId !== 'number') return null;
  const main = idNow(windowIds.main);
  if (main !== null && senderId === main) return 'main';
  const bar = idNow(windowIds.bar);
  if (bar !== null && senderId === bar) return 'bar';
  const test = windowIds.test ? idNow(windowIds.test) : null;
  if (test !== null && senderId === test) return 'test';
  return null;
}

function audienceOf(channel: string): Audience {
  if (!Object.hasOwn(CHANNEL_AUDIENCE, channel))
    throw new Error(`IPC channel has no audience in CHANNEL_AUDIENCE: ${channel}`);
  return CHANNEL_AUDIENCE[channel as keyof typeof CHANNEL_AUDIENCE];
}

/** Whether the sender may call a channel. Any throw while deciding (a destroyed webContents) is a no, never a yes. */
const mayCall = (audience: Audience, event: { sender?: { id?: unknown } }): boolean => {
  try {
    const from = senderWindow(event);
    // 'either' is the main window and the bar; the audio test's window is never one of them.
    return audience === 'either' ? from === 'main' || from === 'bar' : from === audience;
  } catch {
    return false;
  }
};

export function registeredChannels(): string[] {
  return [...registry.keys()].sort();
}

export function registeredSchema(channel: string): z.ZodType | undefined {
  return registry.get(channel);
}

export const VALUE_REFUSED = 'That value was not accepted.';

export function handle<A extends z.ZodType<unknown[]>, R>(
  channel: string,
  argsSchema: A,
  fn: (event: IpcMainInvokeEvent, ...args: z.output<A>) => R | Promise<R>,
  /** For a channel whose refusal a person can see (a setting or a key being saved): the sentence in place of the channel's name. */
  refusal = `IPC ${channel}: invalid arguments`,
): void {
  if (registry.has(channel) || sendRegistry.has(channel)) throw new Error(`IPC channel registered twice: ${channel}`);
  const audience = audienceOf(channel);
  ipcMain.handle(channel, async (event, ...raw: unknown[]) => {
    if (!isTrustedFrame(event.senderFrame, policy ?? defaultSenderPolicy())) {
      throw new Error(`IPC ${channel}: sender not allowed`);
    }
    // Before the arguments are looked at, so a refusal says nothing about whether they were valid.
    if (!mayCall(audience, event)) throw new Error(NOT_FROM_THIS_WINDOW);
    const parsed = argsSchema.safeParse(raw);
    // Never put the rejected value in the message: it may be a key being typed.
    if (!parsed.success) throw new Error(refusal);
    try {
      return await (fn as (e: IpcMainInvokeEvent, ...a: unknown[]) => R | Promise<R>)(event, ...parsed.data);
    } catch (err) {
      // Only wording written for the user crosses; anything else (an errno with a path, provider text) is logged by name only.
      // eslint-disable-next-line preserve-caught-error -- the cause is dropped on purpose
      if (err instanceof UserFacingError) throw new Error(err.message); // no cause: Electron logs a rejection in full, so raw text must not ride along
      const code = (err as { code?: unknown } | null)?.code;
      const rawName = err instanceof Error ? err.name : 'non-Error';
      const name = /^[\w.]{1,60}$/.test(rawName) ? rawName : 'Error';
      console.error(
        `[ipc] ${channel} failed: ${name}${typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` ${code}` : ''}`,
      );
      // eslint-disable-next-line preserve-caught-error -- the cause is dropped on purpose (see above)
      throw new Error('Something went wrong. Try again.');
    }
  });
  registry.set(channel, argsSchema); // only after ipcMain.handle accepted the channel
}

/**
 * A fire-and-forget channel (ipcRenderer.send): no reply, so nothing can be thrown back. The same checks as handle():
 * the sender must be the top-level frame of one of our pages and the arguments must parse. Anything else, or a throwing
 * handler, drops the message. The first drop of each reason per channel is logged by channel and reason only.
 */
export function handleSend<A extends z.ZodType<unknown[]>>(
  channel: string,
  argsSchema: A,
  fn: (event: IpcMainEvent, ...args: z.output<A>) => void,
): void {
  if (registry.has(channel) || sendRegistry.has(channel)) throw new Error(`IPC channel registered twice: ${channel}`);
  const audience = audienceOf(channel);
  const drop = (reason: 'sender' | 'audience' | 'arguments' | 'handler'): void => noteSendDrop(channel, reason);
  ipcMain.on(channel, (event, ...raw: unknown[]) => {
    try {
      if (!isTrustedFrame(event.senderFrame, policy ?? defaultSenderPolicy())) return drop('sender');
      if (!mayCall(audience, event)) return drop('audience');
      const parsed = argsSchema.safeParse(raw);
      if (!parsed.success) return drop('arguments');
      const result: unknown = (fn as (e: IpcMainEvent, ...a: unknown[]) => unknown)(event, ...parsed.data);
      // An async handler type-checks against `=> void`; its rejection must not escape as an unhandled rejection with raw text.
      if (result !== null && typeof result === 'object' && typeof (result as { then?: unknown }).then === 'function') {
        (result as PromiseLike<unknown>).then(undefined, () => drop('handler'));
      }
    } catch {
      drop('handler');
    }
  });
  sendRegistry.set(channel, argsSchema);
}
