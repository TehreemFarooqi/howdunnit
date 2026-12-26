import { createHash } from 'node:crypto';

/** Duplicate detection ignores whitespace and case. */
export function docHash(text: string): string {
  return createHash('sha1').update(text.replace(/\s+/g, ' ').trim().toLowerCase()).digest('hex');
}

/** sha1 over a file's redacted text as stored: its lines joined with \n, without the empty piece after a final newline. */
export function redactedTextHash(clean: string): string {
  const lines = clean.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const h = lineHasher();
  h.add(lines);
  return h.digest();
}

/** The same hash built window by window: feed it each window's redacted lines in order. */
export function lineHasher(): { add: (lines: string[]) => void; digest: () => string } {
  const h = createHash('sha1');
  let first = true;
  return {
    add(lines) {
      if (lines.length === 0) return;
      h.update((first ? '' : '\n') + lines.join('\n'));
      first = false;
    },
    digest: () => h.digest('hex'),
  };
}

/** The key of a text's vector: sha1 of the text exactly as it is embedded. */
export function textHash(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}
