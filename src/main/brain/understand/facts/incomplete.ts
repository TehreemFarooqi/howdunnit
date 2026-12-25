import type { FactKind } from '../../model/fact';
import type { Store } from '../../index/store';
import { FACT_KINDS } from './render';

// Apart from the reading of the facts, which loads the parser: the parser finds its grammars next to the file it is built
// into, so only the index worker may import it.

/** The meta key holding which file contents the stored facts were read from. */
export const FACTS_OF_KEY = 'facts-of';
/** The meta key holding the kinds whose lists are not complete. */
export const INCOMPLETE_KEY = 'facts-incomplete';

/** The kinds whose lists are not complete, so that nothing missing from them may be called absent. All, when none were read. */
export function incompleteFacts(store: Store): FactKind[] {
  const kinds = store.meta.get(FACTS_OF_KEY) === undefined ? undefined : store.meta.get(INCOMPLETE_KEY);
  return kinds === undefined ? [...FACT_KINDS] : (JSON.parse(kinds) as FactKind[]);
}
