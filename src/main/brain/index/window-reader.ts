import { open } from 'node:fs/promises';
import { MAX_FILE_LINES } from './file-policy';

/** Redacted lines of one stretch of a file, `firstLine` being the 1-based number of the first. */
export interface Window {
  lines: string[];
  firstLine: number;
}

export interface WindowOptions {
  /** Bytes read per step (default 256 KiB); the same buffer is reused for the whole file. */
  windowBytes?: number;
  /** Whole trailing lines, up to this many bytes, held back and redacted again with the next window (default 8 KiB). */
  overlapBytes?: number;
  maxLines?: number;
  /** Must keep the number of line breaks (`redactTexts` does). */
  redact: (text: string) => Promise<string>;
}

/** A file is not indexed in windows when it holds an unclosed private key or more lines than the limit. */
export class WindowStop extends Error {
  constructor(readonly reason: 'secret-unclosed' | 'too-many-lines') {
    super(reason);
    this.name = 'WindowStop';
  }
}

/** How far past a window a private key may run before its END line is given up on. */
const MAX_KEY_BYTES = 64 * 1024;

/** A line shaped like one line of a base64 key body (what redact.ts needs three of in a row). */
const BODY_LINE = /^[A-Za-z0-9+/]{40,100}={0,2}$/;

const BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
const END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

/** True when the text holds a BEGIN line of a private key with no END line after it. */
function hasUnclosedKey(text: string): boolean {
  if (!text.includes('PRIVATE KEY-----')) return false;
  let pos = 0;
  for (;;) {
    BEGIN.lastIndex = pos;
    const b = BEGIN.exec(text);
    if (!b) return false;
    END.lastIndex = b.index + b[0].length;
    const e = END.exec(text);
    if (!e) return true;
    pos = e.index + e[0].length;
  }
}

/**
 * Reads a file in newline-cut windows and yields each redacted. Memory stays at one window, the held-back lines and
 * (for a private key that runs past a window) up to 64 KiB more. Nothing is yielded until the lines after it have been
 * read and redacted with it: the last whole lines of a window are held back and go through redaction again, in front of
 * the next window, so a secret that straddles a boundary is seen whole. A private key's BEGIN line holds the window
 * until its END line arrives; with no END line within reach the file is given up on (`secret-unclosed`). A line longer
 * than a window is replaced by a marker (its line number still counts). Lines before a throw may already have been
 * yielded; the caller must discard them.
 */
export async function* readWindows(abs: string, o: WindowOptions): AsyncGenerator<Window> {
  const windowBytes = o.windowBytes ?? 256 * 1024;
  const overlapBytes = o.overlapBytes ?? 8 * 1024;
  const maxLines = o.maxLines ?? MAX_FILE_LINES;
  const fh = await open(abs, 'r');
  try {
    const buf = Buffer.allocUnsafe(windowBytes);
    let carry = 0; // bytes at the start of buf that do not yet end in a newline
    let skipping = false; // inside the rest of a line that was too long
    let first = true;
    let consumed = 0;

    /** The next whole lines of the file, or null at its end. */
    const next = async (): Promise<string[] | null> => {
      for (;;) {
        const { bytesRead } = await fh.read(buf, carry, windowBytes - carry, null);
        let total = carry + bytesRead;
        if (skipping) {
          const nl = buf.subarray(0, total).indexOf(10);
          if (nl < 0) {
            carry = 0;
            if (bytesRead === 0) return null;
            continue;
          }
          buf.copy(buf, 0, nl + 1, total);
          total -= nl + 1;
          carry = total;
          skipping = false;
          if (total === 0 && bytesRead === 0) return null;
        }
        if (bytesRead === 0) {
          if (carry === 0) return null;
          const last = buf.toString('utf8', 0, carry);
          carry = 0;
          const wasFirst = first;
          first = false;
          return [wasFirst ? last.replace(/^\uFEFF/, '') : last];
        }
        const nl = buf.subarray(0, total).lastIndexOf(10);
        if (nl < 0) {
          if (total < windowBytes) {
            carry = total;
            continue;
          }
          carry = 0;
          skipping = true;
          first = false;
          return [`[line over ${windowBytes} bytes, not indexed]`];
        }
        let text = buf.toString('utf8', 0, nl);
        buf.copy(buf, 0, nl + 1, total);
        carry = total - (nl + 1);
        if (first) {
          first = false;
          text = text.replace(/^\uFEFF/, '');
        }
        return text.split('\n');
      }
    };
    const count = (n: number): void => {
      consumed += n;
      if (consumed > maxLines) throw new WindowStop('too-many-lines');
    };

    let tail: string[] = []; // raw lines held back from the last window
    let tailRed: string[] = []; // the same lines as the last pass redacted them
    let yielded = 0;
    for (;;) {
      const chunk = await next();
      const eof = chunk === null;
      const seg = [...tail, ...(chunk ?? [])];
      if (chunk) count(chunk.length);
      if (seg.length === 0) return;
      let size = seg.reduce((n, l) => n + l.length + 1, 0);
      while (hasUnclosedKey(seg.join('\n'))) {
        const more = await next();
        if (!more || size > windowBytes + MAX_KEY_BYTES) throw new WindowStop('secret-unclosed');
        count(more.length);
        seg.push(...more);
        size += more.reduce((n, l) => n + l.length + 1, 0);
      }
      const pass = (await o.redact(seg.join('\n'))).split('\n');
      if (pass.length !== seg.length) throw new Error('redaction changed the number of lines');
      // The most redacted version of each line: a held-back line keeps what an earlier pass made of it when this pass,
      // seeing less around it, left it alone. A line any pass altered is never yielded raw.
      const merged = pass.map((l, i) => (l === seg[i] && i < tailRed.length ? tailRed[i] : l));
      const altered = merged.map((l, i) => l !== seg[i]);
      let cut = seg.length;
      if (!eof) {
        // Hold back the last whole lines up to overlapBytes (never the whole segment) ...
        let held = 0;
        while (cut > 1 && held + Buffer.byteLength(seg[cut - 1]) + 1 <= overlapBytes)
          held += Buffer.byteLength(seg[--cut]) + 1;
        // ... and never cut inside a redaction context: back to the start of the run of altered lines and of the run
        // of lines shaped like a key body that touch the cut, since the next lines may continue them.
        for (let moved = true; moved;) {
          moved = false;
          while (cut > 0 && altered[cut - 1]) {
            cut--;
            moved = true;
          }
          while (cut > 0 && BODY_LINE.test(seg[cut - 1].trimEnd())) {
            cut--;
            moved = true;
          }
        }
        if (
          cut < seg.length - 1 &&
          Buffer.byteLength(seg.slice(cut).join('\n')) > Math.max(overlapBytes, MAX_KEY_BYTES)
        )
          throw new WindowStop('secret-unclosed');
      }
      const lines = merged.slice(0, cut).map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
      if (lines.length > 0) {
        yield { lines, firstLine: yielded + 1 };
        yielded += lines.length;
      }
      tail = seg.slice(cut);
      tailRed = merged.slice(cut);
      if (eof) return;
    }
  } finally {
    await fh.close();
  }
}
