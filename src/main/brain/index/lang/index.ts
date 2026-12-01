import type { GrammarId } from '../parse/runtime';
import { LANGUAGES } from './registry';
import type { LangSpec } from './types';

/** Without a prototype, so a language named `constructor` (a file extension) finds nothing. Every grammar has a spec; a file in a language without a grammar is read by the regex extractor instead. */
export const SPECS: Readonly<Record<GrammarId, LangSpec>> = Object.assign(
  Object.create(null),
  ...Object.entries(LANGUAGES).map(([g, def]) => ({ [g]: def.spec })),
);
