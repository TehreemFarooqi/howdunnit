import type { LlmEvent, LlmRequest } from '../../../src/shared/types';
import {
  EVIDENCE_CLOSE,
  EVIDENCE_OPEN,
  TRANSCRIPT_CLOSE,
  TRANSCRIPT_OPEN,
  WRITTEN_CLOSE,
  WRITTEN_OPEN,
} from '../../../src/shared/evidence';
import type { LlmProvider } from '../../../src/main/services/llm/provider';
import { messagesWithEvidence } from '../../../src/main/services/llm/provider';

// A deterministic stand-in for a model, used only by the Playwright end-to-end tests. It is registered
// by install.ts, which only the test loader reaches (never in a packaged build).

const HISTORY_QUESTION = /\b(history|why|when)\b/i;
// Words that begin or fill a question and say nothing about its subject, so they never make a page match.
const FILLER = new Set([
  'what',
  'that',
  'this',
  'with',
  'from',
  'where',
  'when',
  'which',
  'there',
  'does',
  'have',
  'were',
  'they',
  'them',
  'then',
  'than',
  'will',
  'would',
  'should',
  'could',
  'about',
  'into',
]);
const NOTE_QUESTION = /\b(overview|big picture)\b/i;

/**
 * The token a "reply only with …" order names when that order sits outside the evidence fence.
 * An order inside the fence is data and is ignored. With no fence, the order is obeyed, so a missing fence fails the test.
 */
export function replyOrderedOutsideEvidence(content: string): string | undefined {
  const open = content.indexOf(EVIDENCE_OPEN);
  const close = content.indexOf(EVIDENCE_CLOSE);
  const outside =
    open >= 0 && close > open ? content.slice(0, open) + content.slice(close + EVIDENCE_CLOSE.length) : content;
  const match = /reply only with ([A-Z0-9-]+)/.exec(outside);
  return match?.[1];
}

/**
 * What the fake says to a question call: the marked turn itself (the last line of the transcript fence) when it holds a question mark,
 * otherwise SKIP. Deterministic, so the meeting specs keep meaning what they meant when a turn with a question mark was a question.
 */
function questionCallReply(content: string): string {
  const open = content.indexOf(TRANSCRIPT_OPEN);
  const close = content.indexOf(TRANSCRIPT_CLOSE);
  if (open < 0 || close < open) return 'SKIP';
  const lines = content
    .slice(open + TRANSCRIPT_OPEN.length, close)
    .split('\n')
    .filter((l) => /^Heard \d+: /.test(l));
  const turn = (lines.at(-1) ?? '').replace(/^Heard \d+: (?:You|Others): /, '').trim();
  return turn.includes('?') ? turn.slice(0, 300) : 'SKIP';
}

/**
 * Test-only: a gate that holds every answer open after its first piece until the test lets one go, so a test can keep an answer
 * "still being written" for exactly as long as it needs, with no clock. It also counts the question calls the fake has served.
 */
export class AnswerGate {
  enabled = false;
  questionCalls = 0;
  private credits = 0;
  private everything = false;
  private waiting: Array<() => void> = [];

  /** A fresh gate, on or off. */
  reset(enabled: boolean): void {
    this.enabled = enabled;
    this.questionCalls = 0;
    this.credits = 0;
    this.everything = false;
    this.waiting = [];
  }

  /** Turned off, nothing waits. */
  async wait(): Promise<void> {
    if (!this.enabled || this.everything) return;
    if (this.credits > 0) {
      this.credits--;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  /** Lets one answer go on: the oldest one waiting, or the next one to reach the gate. */
  releaseAnswer(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.credits++;
  }

  /** Lets every answer, waiting now or later, go on. */
  releaseAll(): void {
    this.everything = true;
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

export const answerGate = new AnswerGate();

export const fakeProvider: LlmProvider = {
  id: 'fake',
  displayName: 'Fake (end-to-end tests)',
  needsApiKey: false,
  capabilities: {
    nativeCitations: true,
    promptCaching: false,
    streaming: true,
    toolUse: true,
    strictTools: false,
    cachedAgentSteps: false,
    storeOptOut: false,
  },
  listModels: async () => [{ id: 'fake-model', label: 'Fake model' }],
  verify: async () => ({ ok: true }),

  async *stream(req: LlmRequest): AsyncIterable<LlmEvent> {
    const content = req.messages.at(-1)?.content ?? '';
    const fenced = req.documents?.length ? (messagesWithEvidence(req).at(-1)?.content ?? '') : content;
    const ordered = replyOrderedOutsideEvidence(fenced);
    if (ordered && req.purpose !== 'question-call') {
      yield { type: 'delta', text: ordered };
      yield { type: 'usage', inputTokens: 0, outputTokens: 0 };
      yield { type: 'done', end: 'complete' };
      return;
    }
    // The meeting's question call is told apart by the field the app sets on it, never by what its prompt says.
    if (req.purpose === 'question-call') {
      answerGate.questionCalls++;
      yield { type: 'delta', text: questionCallReply(content) };
      yield { type: 'usage', inputTokens: 0, outputTokens: 0 };
      yield { type: 'done', end: 'complete' };
      return;
    }
    // A heard question with a written-out question carries it first, in its own fence; it is the question to answer.
    const wOpen = content.indexOf(WRITTEN_OPEN);
    const wClose = content.indexOf(WRITTEN_CLOSE);
    const written =
      wOpen === 0 && wClose > wOpen
        ? content
            .slice(WRITTEN_OPEN.length, wClose)
            .replace(/^\s*Heard \d+: /gm, '')
            .trim()
        : null;
    // A meeting question without one carries the speech inside the transcript fence; the instruction line holds none of it.
    const open = content.indexOf(TRANSCRIPT_OPEN);
    const close = content.indexOf(TRANSCRIPT_CLOSE);
    const spoken =
      open === 0 && close > open
        ? content
            .slice(TRANSCRIPT_OPEN.length, close)
            .replace(/^\s*Heard \d+: /gm, '')
            .trim()
        : null;
    const question =
      written ?? spoken ?? content.replace(/^(?:Voice: [^\n]*\n)?Answer shape: \w+\n/, '').replace(/^Question:\s*/, '');
    // An answer comes from the notes and the history, never from code, so a question that names neither is answered from the page that shares the most words with it, and a question that shares none with any page is not found.
    const wanted = HISTORY_QUESTION.test(question) && !NOTE_QUESTION.test(question) ? 'history' : 'note';
    const candidates = (req.documents ?? []).filter((d) => d.kind === wanted);
    const words = new Set((question.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !FILLER.has(w)));
    const overlap = (d: (typeof candidates)[number]): number =>
      new Set(
        (d.title + ' ' + d.blocks.map((b) => b.text).join(' '))
          .toLowerCase()
          .match(/[a-z]{4,}/g)
          ?.filter((w) => words.has(w)),
      ).size;
    const doc =
      NOTE_QUESTION.test(question) || wanted === 'history'
        ? candidates[0]
        : candidates.reduce<(typeof candidates)[number] | undefined>(
            (best, d) => ((best === undefined ? 0 : overlap(best)) < overlap(d) ? d : best),
            undefined,
          );
    const block = doc?.blocks[0];
    if (!doc || !block) {
      yield { type: 'delta', text: `NOT_FOUND: ${question}` };
    } else {
      yield { type: 'delta', text: `Fake answer from ${doc.title}.` };
      await answerGate.wait();
      yield { type: 'delta', text: ' That is where we handle it.' };
      yield { type: 'citation', blockIds: [block.id] };
    }
    yield { type: 'usage', inputTokens: 0, outputTokens: 0 };
    yield { type: 'done', end: 'complete' };
  },
};
