import type { LlmEvent, LlmRequest } from '../../../src/shared/types';
import {
  EVIDENCE_CLOSE,
  EVIDENCE_OPEN,
  NEW_TURN_CLOSE,
  NEW_TURN_OPEN,
  TRANSCRIPT_CLOSE,
  TRANSCRIPT_OPEN,
  WRITTEN_CLOSE,
  WRITTEN_OPEN,
} from '../../../src/shared/evidence';
import type { LlmProvider } from '../../../src/main/services/llm/provider';
import { messagesWithEvidence } from '../../../src/main/services/llm/provider';
import { received } from './received';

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
// A question that asks to be shown the code is answered from the code sent beside the explanations.
const CODE_QUESTION = /\bshow me the code\b/i;
const CODE = 'Code and settings';
// The two documents an answer is taken from. The overview, the code and what is counted about the question's words are
// sent beside them; the fake never answers from those, so a question that shares no word with the notes is not found.
const EXPLANATIONS = 'Explanations that fit the question';
const PROJECT_HISTORY = "From the project's history";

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

/** The lines between two fence marks, or null when the marks are not both there. */
function between(content: string, open: string, close: string): string[] | null {
  const from = content.indexOf(open);
  const to = content.indexOf(close);
  if (from < 0 || to < from) return null;
  return content.slice(from + open.length, to).split('\n');
}

/**
 * What the fake says to a question call. The turn to judge is taken for a question when it holds a question mark. A call about a new
 * turn (its fence) is answered with a leading word, NEW and the turn or NONE; the Answer key's (the transcript fence, its last line)
 * with the turn alone or SKIP. Deterministic, so the meeting specs keep meaning what they meant.
 */
function questionCallReply(content: string): string {
  const newTurn = between(content, NEW_TURN_OPEN, NEW_TURN_CLOSE);
  if (newTurn) {
    const turn = newTurn.join(' ').trim();
    return turn.includes('?') ? `NEW ${turn.slice(0, 300)}` : 'NONE';
  }
  const lines = between(content, TRANSCRIPT_OPEN, TRANSCRIPT_CLOSE)?.filter((l) => /^Heard \d+: /.test(l));
  const turn = (lines?.at(-1) ?? '').replace(/^Heard \d+: (?:You|Others): /, '').trim();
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
    received.push({
      by: 'answer',
      provider: this.id,
      text: [
        ...(req.documents ?? []).flatMap((d) => d.blocks.map((b) => b.text)),
        ...req.messages.map((m) => m.content),
      ].join('\n'),
    });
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
    // An answer comes from the notes and the history, never from code: a history question from the first thing in the
    // history, an overview question from the overview, and any other from the passage of the guide that shares the most
    // words with it. A question that shares none with any passage is not found.
    const history = HISTORY_QUESTION.test(question) && !NOTE_QUESTION.test(question);
    const documents = req.documents ?? [];
    const words = new Set((question.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !FILLER.has(w)));
    const overlap = (text: string): number =>
      new Set(
        text
          .toLowerCase()
          .match(/[a-z]{4,}/g)
          ?.filter((w) => words.has(w)),
      ).size;
    const headOf = (text: string): string => text.split('\n', 1)[0];
    let block: { id: string; text: string } | undefined;
    let from: string;
    // The overview stands for no one file, so what an answer from it can show is what was looked up beside it.
    let beside: string[] = [];
    if (history) {
      // The history that was looked up comes as one document with each title on its block's first line.
      const past = documents.filter((d) => d.kind === 'history');
      const looked = past.find((d) => d.title === PROJECT_HISTORY);
      const first = looked ?? past[0];
      block = first?.blocks[0];
      from = (looked && block ? headOf(block.text) : first?.title) ?? '';
    } else if (NOTE_QUESTION.test(question)) {
      const overview = documents.find((d) => d.kind === 'note');
      // A question that names one part is answered from that part of the overview alone.
      const part = overview?.blocks.find((b) => {
        const title = /^### (.+)/.exec(b.text)?.[1].trim();
        return title !== undefined && question.includes(title);
      });
      block = part ?? overview?.blocks[0];
      from = overview?.title ?? '';
      if (!part)
        beside = documents
          .filter((d) => d !== overview && d.kind !== 'history')
          .flatMap((d) => d.blocks.map((b) => b.id));
    } else if (CODE_QUESTION.test(question)) {
      const code = documents.find((d) => d.title === CODE);
      block = code?.blocks[0];
      from = code?.title ?? '';
    } else {
      let most = 0;
      for (const b of documents.find((d) => d.title === EXPLANATIONS)?.blocks ?? []) {
        if (overlap(b.text) <= most) continue;
        most = overlap(b.text);
        block = b;
      }
      from = block ? `Project note: ${headOf(block.text)}` : '';
    }
    if (!block) {
      yield { type: 'delta', text: `NOT_FOUND: ${question}` };
    } else {
      yield { type: 'delta', text: `Fake answer from ${from}.` };
      await answerGate.wait();
      yield { type: 'delta', text: ' That is where we handle it.' };
      yield { type: 'citation', blockIds: [block.id, ...beside] };
    }
    yield { type: 'usage', inputTokens: 0, outputTokens: 0 };
    yield { type: 'done', end: 'complete' };
  },
};

/** A second provider with the same behaviour, so a test can choose another one in Settings. */
export const secondFakeProvider: LlmProvider = {
  ...fakeProvider,
  id: 'fake-two',
  displayName: 'Fake two (end-to-end tests)',
};
