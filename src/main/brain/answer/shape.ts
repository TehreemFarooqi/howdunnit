import { isWhyQuestion } from '../retrieve/why';

/** Said once, in the request of a heard question (a typed question is answered as before): what a spoken answer looks like. */
export const SPOKEN_TARGET =
  'Meeting answer: the answer in one short sentence first, so it can be said aloud at once, then only the bullet points this question needs.';

export type AnswerShape = 'brief' | 'steps' | 'why';

/**
 * Steps only when the asker explicitly asks for steps. "How does X work" or "what happens when" is a request to
 * understand, answered as spoken sentences. This is not the retrieval pattern (`retrieve/steps.ts`), which is broad on purpose.
 */
const ASKS_FOR_STEPS =
  /\bwalk (?:me |us |them )?through\b|\bstep[- ]by[- ]step\b|\bwhat are the (?:\w+ )?steps\b|\bthe steps (?:to|for|of)\b|\blist (?:the|all the|these|those)(?: \w+)? steps\b|\bin what order\b|\bgo through the steps\b|\bstep (?:me|us) through\b|\bwhat(?:['’]s| is) the order\b/i;

/** How much room an answer needs. Decided by words alone, so it costs nothing and a model can't be talked into it. */
export function answerShape(question: string): AnswerShape {
  if (isWhyQuestion(question)) return 'why';
  return ASKS_FOR_STEPS.test(question) ? 'steps' : 'brief';
}
