// The rule check on a heard turn: one synchronous look at the turn's text, with its punctuation, before any model call. It says whether
// the turn plainly asks something ('ask'), is small talk or a greeting ('smalltalk'), or neither ('unsure': the question call decides).
// Pure: no state, no network, nothing logged. The text is untrusted speech and is only matched against patterns, never followed.
// The rule is that missing a real question is worse than answering one that was not, so a turn that is neither
// plainly small talk nor plainly an ask is 'unsure'.

export type RuleVerdict = 'ask' | 'smalltalk' | 'unsure';

/** A clause scoring at least this much makes the turn an ask. */
export const ASK_THRESHOLD = 0.4;
/** A turn without a question mark is forced to 'ask' only up to this many words; longer turns go to the question call as 'unsure'. */
export const ASK_NO_QUESTION_MARK_MAX_WORDS = 15;
/** Words per clause: a long run without a full stop is cut into clauses of this many words. */
const CLAUSE_WORDS = 25;
/** A '?' or a tag like "right?" counts only in the last sentence of the turn or within this many words of its end. */
export const TAIL_WORDS = 25;

// Greetings, thanks, acknowledgements and logistics. Matched as whole phrases over the turn's words in one pass (no regular expression
// with repeats, so a crafted turn cannot make the match slow): a turn is small talk when every word belongs to such a phrase.
const SMALL_PHRASES: ReadonlySet<string> = new Set([
  'thanks',
  'thank you',
  'thanks a lot',
  'thanks so much',
  'thanks everyone',
  'thanks guys',
  'okay',
  'ok',
  'yeah',
  'yes',
  'yep',
  'right',
  'sure',
  'alright',
  'cool',
  'great',
  'nice',
  'awesome',
  'perfect',
  'sounds good',
  'sounds great',
  'see you',
  'see ya',
  'bye',
  'goodbye',
  'hello',
  'hi',
  'hey',
  'good morning',
  'good afternoon',
  'good evening',
  'how are you',
  'how are you doing',
  "how's it going",
  'how you doing',
  'can you hear me',
  'can everyone hear me',
  'can you see my screen',
  'can you see the screen',
  'am i muted',
  "you're muted",
  'you are muted',
  'let me share my screen',
  'let me share the screen',
  'let me share',
  "i'll share my screen",
  "i'll share the screen",
  'ill share my screen',
  'ill share the screen',
  'i will share my screen',
  'everyone',
  'folks',
  'guys',
  'all right',
  'um',
  'uh',
  'hmm',
  'mm',
  'mhm',
  'i see',
  'got it',
  'makes sense',
  'that makes sense',
  'no worries',
  'no problem',
  'yes please',
  'you too',
  'same',
  'welcome',
  'have a good one',
  'have a great day',
  'have a great week',
  'have a great weekend',
  'talk to you later',
  'see you next week',
]);
const SMALL_MAX_PHRASE_WORDS = 6;
/** Small talk is short: a turn longer than this is never matched as all of it. */
const SMALL_MAX_WORDS = 40;

function allSmallTalk(plainText: string): boolean {
  const w = plainText.toLowerCase().split(' ').filter(Boolean);
  if (w.length === 0 || w.length > SMALL_MAX_WORDS) return false;
  const reach = new Array<boolean>(w.length + 1).fill(false);
  reach[0] = true;
  for (let i = 0; i < w.length; i++) {
    if (!reach[i]) continue;
    for (let l = 1; l <= SMALL_MAX_PHRASE_WORDS && i + l <= w.length; l++)
      if (SMALL_PHRASES.has(w.slice(i, i + l).join(' '))) reach[i + l] = true;
  }
  return reach[w.length];
}
// A greeting or a social question inside a turn: asked to be polite, so its clause is no ask. A pattern cannot tell it from a real question
// worded the same way, so it never drops a turn: the question call decides.
const SOCIAL = [
  /\bhow(?:'s| is| are| were)\s+(?:you|ya|y'all|u|everyone|everybody|things|it going|your (?:day|week|weekend|morning))\b/i,
  /\bhow you (?:doing|been)\b/i,
  /\bhow (?:have|has) (?:you|your)\b.*\b(?:been|going)\b/i,
  /\bwhat'?s up\b/i,
  /\b(?:are|were|was) you\b.{0,20}\b(?:there|here|back|home|away|on holiday|on vacation|still|in (?:the )?(?:office|town))\b/i,
  /\bare you (?:still )?(?:in|at|on|from)\b/i,
  /\b(?:you|u) (?:were|was|are) (?:there|here)\b.{0,30}\b(?:last|previous)\b/i,
  /\b(?:you|u) (?:were|was) (?:in|at) the\b.{0,30}\b(?:last|previous)\b/i,
  /\b(?:good|nice|great) to (?:see|have|meet|hear)\b/i,
  /\b(?:can|could) (?:you|everyone|anyone) (?:hear|see) (?:me|us|my|the)\b/i,
  /\b(?:is|are) (?:my|the|your) (?:screen|audio|sound|mic|microphone|video)\b/i,
  /\b(?:am i|are we) (?:muted|sharing|recording|live|on)\b/i,
  /\b(?:you(?:'re| are)|i'?m|i am) (?:muted|on mute|breaking up|cutting out)\b/i,
  /\bdid (?:you|everyone) have a (?:good|nice|great)\b/i,
  /\b(?:how was|how'?d) your\b/i,
  /\bis everyone (?:here|ready|in)\b/i,
  /\bhow about you\b/i,
  /\b(?:anything|something|any(?:one)?) (?:else|further|more|other)\b.{0,40}\b(?:discuss|add|cover|talk|say|check|topics?|items?|questions?|comments?)\b/i,
  /\bany (?:other |more |further )?(?:topics?|questions?|comments?|items?)\b/i,
  /\bwhat(?:'s| is) (?:next|left|else)\b/i,
  /\byou hear me\b/i,
  /\b(?:shall|should|can|may|could) we (?:start|begin|get started|kick off)\b/i,
  /\b(?:ready|good) (?:to|when) (?:start|begin)\b/i,
];
const WH = /^(?:what|why|how|when|where|which|who|whose|whom)\b/i;
const AUX =
  /^(?:is|are|was|were|do|does|did|can|could|should|would|will|have|has|am|shall|may|might|isn't|aren't|don't|doesn't|didn't|can't|won't|wouldn't|shouldn't)\b/i;
const REQ =
  /\b(?:tell me|explain|walk me through|show me|describe|can you|could you|do you know|any idea|i wonder|i was wondering|i'?m not sure (?:if|whether|how|why|what)|is there a way|how come|what about|thoughts on|does anyone|do we have|is there|are there|anyone know|i don'?t know (?:if|whether|how|why|what)|i'?m curious|just curious)\b/i;
const TAG = /\b(?:right|correct|yeah|no|okay|ok|isn't it|aren't they|doesn't it|don't we)\s*$/i;
const FILLER_TAG = /\b(?:you know|you see|i mean)\s*\??\s*$/i;
const LEAD = /^(?:and|so|but|okay|ok|alright|well|now|then|um|uh|yeah|like|just)\s+/i;
const lead = (c: string): string => c.replace(LEAD, '').replace(LEAD, '');

const wordsOf = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);
const plain = (s: string): string =>
  s
    .replace(/[?.!,;…]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

interface Clause {
  text: string;
  /** Words of the turn that come after this clause. */
  wordsAfter: number;
  /** Sentences of the turn that come after this clause's sentence. */
  sentencesAfter: number;
}

function clausesOf(turn: string): Clause[] {
  const sentences = turn.split(/(?<=[.?!;])\s+/).filter((s) => s.trim() !== '');
  const out: Clause[] = [];
  sentences.forEach((sentence, si) => {
    const pieces = sentence.split(/\s+(?=\b(?:so|and|but|okay|ok|alright|well)\b)/i);
    for (const seg of pieces) {
      const w = wordsOf(seg);
      for (let i = 0; i < w.length; i += CLAUSE_WORDS)
        out.push({
          text: w.slice(i, i + CLAUSE_WORDS).join(' '),
          wordsAfter: 0,
          sentencesAfter: sentences.length - 1 - si,
        });
    }
  });
  let after = 0;
  for (let i = out.length - 1; i >= 0; i--) {
    out[i].wordsAfter = after;
    after += wordsOf(out[i].text).length;
  }
  return out.filter((c) => c.text !== '');
}

function scoreClause(c: Clause): number {
  const inTail = c.sentencesAfter === 0 || c.wordsAfter < TAIL_WORDS;
  // "..., you know?" is a filler that asks for nothing: its question mark is not a question.
  const q = inTail && /\?\s*$/.test(c.text.trim()) && !FILLER_TAG.test(c.text) ? 0.5 : 0;
  const body = lead(plain(c.text));
  const n = body ? body.split(' ').length : 0;
  if (n < 2 && !q) return 0;
  if (allSmallTalk(body)) return 0;
  if (SOCIAL.some((p) => p.test(body))) return 0;
  let s = q;
  if (WH.test(body)) s += 0.4;
  if (AUX.test(body) && n >= 3) s += 0.3;
  if (REQ.test(body)) s += 0.4;
  if (inTail && TAG.test(body) && n >= 4) s += 0.15;
  if (s > 0 && n >= 4) s += 0.1;
  return s;
}

const TURN_WORDS = 150;
const TURN_CHARS = 1_500;
/**
 * The part of a turn that is judged: at most its last TURN_WORDS words, and no more than TURN_CHARS characters of them, with the
 * whitespace made single spaces. The text is far-end speech, so what the patterns see is bounded. The question call is shown the same
 * part, so that whatever the rules found an ask in is in its request too.
 */
export function judgedPart(turn: string): string {
  const w = wordsOf(turn.slice(-4 * TURN_CHARS));
  return w.slice(-TURN_WORDS).join(' ').slice(-TURN_CHARS);
}

/** True when the whole turn is a greeting, thanks or logistics. */
export function isSmallTalk(turn: string): boolean {
  return allSmallTalk(plain(turn.slice(0, 1_000)));
}

/** The best score any clause of the turn reaches. */
export function ruleScore(turn: string): number {
  if (isSmallTalk(turn)) return 0;
  let m = 0;
  for (const c of clausesOf(judgedPart(turn))) m = Math.max(m, scoreClause(c));
  return m;
}

export function checkQuestion(text: string): RuleVerdict {
  const turn = judgedPart(text);
  const words = wordsOf(turn).length;
  if (words === 0) return 'smalltalk';
  if (isSmallTalk(turn)) return 'smalltalk';
  if (ruleScore(turn) >= ASK_THRESHOLD && words >= 3 && (turn.includes('?') || words <= ASK_NO_QUESTION_MARK_MAX_WORDS))
    return 'ask';
  // a very short question ("Why not?") is still an ask
  if (words === 2 && /\?\s*$/.test(turn.trim()) && WH.test(lead(plain(turn)))) return 'ask';
  return 'unsure';
}
