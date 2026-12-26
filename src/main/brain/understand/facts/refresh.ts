import { createHash } from 'node:crypto';
import { roleOf } from '../../index/facts';
import { errorCode } from '../../model/errors';
import type { Store } from '../../index/store';
import { readFacts, type FileText } from '.';
import { FACTS_OF_KEY, INCOMPLETE_KEY } from './incomplete';

export { incompleteFacts } from './incomplete';

/** The stored, redacted text of every indexed file, put together from its chunks; lines no chunk holds are blank. */
function storedTexts(store: Store): FileText[] {
  return store.fileTable.fileIndexRows().map((row) => {
    const lines = new Array<string>(row.lines).fill('');
    for (const doc of store.docs.docsOf(row.path)) {
      const first = /^L(\d+)-/.exec(doc.locator)?.[1];
      if (first === undefined) continue;
      doc.text
        .slice(doc.text.indexOf('\n') + 1)
        .split('\n')
        .forEach((line, i) => (lines[Number(first) - 1 + i] = line));
    }
    return { rel: row.rel, text: lines.join('\n') };
  });
}

/**
 * The code files that were read from disk and not indexed: too large, generated, minified and the like. A file the listing
 * passes over (a secret, a dependency or excluded folder, more than the largest size read) leaves no row, and is not here.
 */
function leftOut(store: Store): string[] {
  const indexed = store.fileTable.fileIndexRows()[0];
  if (!indexed) return [];
  // What stands before a path inside the project, taken from a file that has both.
  const root = indexed.path.length - indexed.rel.length;
  return store.files
    .all('repo')
    .filter((f) => f.info.includes('"skipped"') && !/"(?:binary|blank)"/.test(f.info))
    .map((f) => f.path.slice(root).replaceAll('\\', '/'))
    .filter((rel) => roleOf(rel) === 'code')
    .sort();
}

/**
 * Reads the facts again when a file's content changed, was added or went, or other code files are left out. A failure never fails the sync: there are then
 * no facts, and the next sync tries again.
 */
export function refreshFacts(store: Store): void {
  try {
    const stamp = createHash('sha1');
    for (const { rel, hash } of store.fileTable.contentHashes()) stamp.update(`${rel}\0${hash}\0`);
    const without = leftOut(store);
    for (const rel of without) stamp.update(`${rel}\0\0`);
    const of = stamp.digest('hex');
    if (store.meta.get(FACTS_OF_KEY) === of) return;
    const { facts, incomplete } = readFacts(storedTexts(store), without);
    store.atomically(() => {
      store.facts.replaceAll(facts);
      store.meta.set(INCOMPLETE_KEY, JSON.stringify(incomplete));
      store.meta.set(FACTS_OF_KEY, of);
    });
  } catch (err) {
    console.warn(`facts could not be read out of the files (${errorCode(err) ?? 'unknown'})`);
    try {
      store.atomically(() => {
        store.facts.replaceAll([]);
        store.meta.delete(FACTS_OF_KEY);
      });
    } catch {
      // The database that refused the facts may refuse this too; the sync goes on either way.
    }
  }
}
