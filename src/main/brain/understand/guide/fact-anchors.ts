import { textHash, type Store } from '../../index/store';
import type { FactKind } from '../../model/fact';
import { FACTS_OF_KEY } from '../facts/incomplete';

// A paragraph of the guide may rest on a fact that no one file holds: that a name stands nowhere else, which files read a
// setting. A change to any file can end such a fact, so a paragraph that names its subject rests on the fact too: an anchor
// whose key stands for the fact and whose hash is that of the fact's text now, '' when the fact is gone.

/** What starts the key of a fact. No path inside a project starts with a slash. */
const FACT_KEY = '//fact/';

export const isFactKey = (rel: string): boolean => rel.startsWith(FACT_KEY);

/** The kinds whose truth depends on files besides the one they stand in; `name` is their subject. */
const ACROSS_FILES: readonly FactKind[] = ['unused', 'environment', 'flag', 'offered', 'no-effect'];

/** The most facts one paragraph rests on. */
const MAX_FACTS_PER_PARAGRAPH = 30;

interface Facts {
  /** The keys of the facts about each subject. */
  keys: Map<string, string[]>;
  /** Each key with the texts of its facts, and the hash of those. */
  texts: Map<string, { texts: string[]; hash: string }>;
}

/** What was read for the facts as they are in each open index. */
const read = new WeakMap<Store, { of: string; facts: Facts }>();

function factsOf(store: Store): Facts {
  const of = store.meta.get(FACTS_OF_KEY);
  const kept = read.get(store);
  if (of !== undefined && kept?.of === of) return kept.facts;
  const keys = new Map<string, string[]>();
  const found = new Map<string, string[]>();
  for (const f of store.facts.ofKinds(ACROSS_FILES)) {
    if (f.name === undefined) continue;
    const key = `${FACT_KEY}${f.kind}/${f.name}`;
    const texts = found.get(key);
    if (texts) texts.push(f.text);
    else {
      found.set(key, [f.text]);
      const about = keys.get(f.name);
      if (about) about.push(key);
      else keys.set(f.name, [key]);
    }
  }
  const texts = new Map(
    [...found].map(([key, list]) => [key, { texts: list, hash: textHash([...list].sort().join('\n')) }] as const),
  );
  const facts = { keys, texts };
  if (of !== undefined) read.set(store, { of, facts });
  return facts;
}

/** The hash of what the facts of a key say now, '' when they are gone; undefined when the facts are not known. */
export const factHash = (store: Store, key: string): string | undefined =>
  store.meta.get(FACTS_OF_KEY) === undefined ? undefined : (factsOf(store).texts.get(key)?.hash ?? '');

/** What the facts of a key say now; none when they are gone. */
export const factTexts = (store: Store, key: string): readonly string[] => factsOf(store).texts.get(key)?.texts ?? [];

/** The subject a key is about. */
export const factSubject = (key: string): string => key.slice(key.indexOf('/', FACT_KEY.length) + 1);

/** The keys of the facts whose subject a paragraph names, as a word, a flag or a path. */
export function factsNamed(store: Store, paragraph: string): string[] {
  const { keys } = factsOf(store);
  const out = new Set<string>();
  if (!keys.size) return [];
  // Each pattern goes through the paragraph once; what it finds is looked up, not searched for.
  for (const pattern of [/[A-Za-z_]\w*/g, /[\w./-]+/g])
    for (const [word] of paragraph.matchAll(pattern)) {
      let end = word.length;
      while (word[end - 1] === '.') end--;
      for (const key of keys.get(word.slice(0, end)) ?? []) {
        out.add(key);
        if (out.size === MAX_FACTS_PER_PARAGRAPH) return [...out];
      }
    }
  return [...out];
}
