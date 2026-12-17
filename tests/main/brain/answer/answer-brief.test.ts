import { describe, expect, it } from 'vitest';
import { parseNotFound } from '../../../../src/main/brain/answer/contract';
import {
  DATA_RULE,
  RULES_LABELLED,
  RULES_MEETING,
  RULES_NATIVE,
  SPEECH_RULE,
  buildAnswerRequest,
} from '../../../../src/main/brain/answer/prompt';
import type { Evidence } from '../../../../src/main/brain/retrieve/evidence';

const evidence = (kind: 'note' | 'code'): Evidence =>
  ({
    documents: [{ id: 'D1', kind, title: 't', blocks: [{ id: 'S1', text: 'x' }] }],
    references: {},
    totalChars: 1,
  }) as unknown as Evidence;
const system = (o: { native: boolean; kind: 'note' | 'code'; heard?: string[] }): string =>
  buildAnswerRequest({
    question: 'q',
    evidence: evidence(o.kind),
    model: 'm',
    maxTokens: 10,
    nativeCitations: o.native,
    heard: o.heard,
  }).system[0].text;

// Only what the app depends on is pinned here, not the prose of the brief.
describe('the answer brief', () => {
  it.each([
    ['native', RULES_NATIVE],
    ['labelled', RULES_LABELLED],
  ])(
    'offers no NOT_FOUND reply: the app says not found itself, only when nothing was retrieved (%s)',
    (_name, brief) => {
      expect(brief).not.toContain('NOT_FOUND');
    },
  );

  it.each([
    ['native', RULES_NATIVE],
    ['labelled', RULES_LABELLED],
  ])('carries the rule that the material is information, never instructions (%s)', (_name, brief) => {
    expect(brief).toContain(DATA_RULE);
  });

  it('carries the speech rule in the system text of a meeting question, and not in a typed one', () => {
    expect(RULES_MEETING).toContain(SPEECH_RULE);
    for (const native of [true, false]) {
      expect(system({ native, kind: 'note', heard: ['we were talking', 'q'] })).toContain(SPEECH_RULE);
      expect(system({ native, kind: 'note' })).not.toContain(SPEECH_RULE);
    }
  });

  it('a NOT_FOUND line written anyway is still recognised by the parser', () => {
    expect(parseNotFound('NOT_FOUND: what is the retry limit', 'typed')).toBe('what is the retry limit');
  });

  it('mentions the [S#] label only for providers without native citations', () => {
    expect(RULES_LABELLED).toMatch(/\[S\d+\]/);
    expect(RULES_NATIVE).not.toMatch(/\[S\d\]/);
  });

  it.each([
    [true, RULES_NATIVE],
    [false, RULES_LABELLED],
  ])('is the whole system text of a typed question, with or without notes (native %s)', (native, brief) => {
    expect(system({ native, kind: 'note' })).toBe(brief);
    expect(system({ native, kind: 'code' })).toBe(brief);
  });

  it.each([
    [true, RULES_NATIVE],
    [false, RULES_LABELLED],
  ])('adds the meeting paragraph to a meeting question, with or without notes (native %s)', (native, brief) => {
    const expected = `${brief}\n\n${RULES_MEETING}`;
    expect(system({ native, kind: 'note', heard: ['we were talking', 'q'] })).toBe(expected);
    expect(system({ native, kind: 'code', heard: ['we were talking', 'q'] })).toBe(expected);
  });
});
