/** What a screen says when a failure has no words of its own. */
export const FALLBACK_ERROR = 'Something went wrong.';

/**
 * The one way a caught value becomes the sentence a screen shows. Electron wraps a rejected invoke as
 * "Error invoking remote method 'x': Error: message"; the wrapper and any leading "Error: " (repeated when nested) are removed.
 * A value with no message, or nothing left after cleaning, gives `FALLBACK_ERROR`, never an empty line or "[object Object]".
 */
export function cleanIpcError(err: unknown): string {
  let message = '';
  if (typeof err === 'string') message = err;
  else if (typeof err === 'object' && err !== null && typeof (err as { message?: unknown }).message === 'string')
    message = (err as { message: string }).message;
  let text = message.trim().replace(/^Error invoking remote method '[^']*':\s*/, '');
  for (let next = text.replace(/^Error:\s*/, ''); next !== text; next = text.replace(/^Error:\s*/, '')) text = next;
  text = text.trim();
  return text === '' ? FALLBACK_ERROR : text;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * An answer as the copy channel accepts it: CRLF and lone CR become LF, and every other control character (and DEL)
 * is dropped, tab and newline kept. The channel's schema stays strict; this makes model output fit it.
 * `cutNotice` is the notice of an answer that was cut short: it goes after the text, so a copied answer never reads as whole.
 */
export function answerCopyText(text: string, cutNotice?: string): string {
  let out = '';
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    const code = ch.charCodeAt(0);
    if (code === 9 || code === 10 || (code >= 32 && code !== 127)) out += ch;
  }
  return cutNotice ? `${out}\n\n${cutNotice}` : out;
}

/** A time as the rows show it: `36 s`, `1 min 10 s`; under a second is `under 1 s`. */
export function durationText(ms: number): string {
  if (ms < 1000) return 'under 1 s';
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}
