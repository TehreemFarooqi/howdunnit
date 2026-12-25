import { describe, expect, it } from 'vitest';
import {
  MAX_QUERY_CHARS,
  MAX_TURN_CHARS,
  MAX_TURNS,
  TranscriptTail,
} from '../../../../src/main/brain/meeting/transcript';
import type { SttTurn } from '../../../../src/shared/types';

const t = (kind: SttTurn['kind'], turnIndex: number, text: string): SttTurn => ({ kind, turnIndex, text });

describe('TranscriptTail', () => {
  it('follows a turn from start through updates to its end', () => {
    const tail = new TranscriptTail();
    tail.apply(t('start', 0, 'where'), 'others', 0);
    tail.apply(t('update', 0, 'where do we claim'), 'others', 0);
    expect(tail.turns()).toEqual([
      { index: 0, speaker: 'others', endedAt: null, text: 'where do we claim', final: false },
    ]);
    tail.apply(t('end', 0, 'where do we claim jobs?'), 'others', 0);
    expect(tail.turns()).toEqual([
      { index: 0, speaker: 'others', endedAt: 0, text: 'where do we claim jobs?', final: true },
    ]);
  });

  it('ignores a late update of a finished turn, but a resumed turn is open again', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'done talking'), 'others', 0);
    tail.apply(t('update', 0, 'stale'), 'others', 0);
    expect(tail.turns()[0]).toEqual({ index: 0, speaker: 'others', endedAt: 0, text: 'done talking', final: true });
    tail.apply(t('resumed', 0, 'done talking but then more'), 'others', 0);
    expect(tail.turns()[0]).toEqual({
      index: 0,
      speaker: 'others',
      endedAt: null,
      text: 'done talking but then more',
      final: false,
    });
  });

  it('skips empty turns and keeps the old words when an update has none', () => {
    const tail = new TranscriptTail();
    tail.apply(t('start', 0, '   '), 'others', 0);
    expect(tail.turns()).toEqual([]);
    tail.apply(t('update', 0, 'hello'), 'others', 0);
    tail.apply(t('update', 0, ''), 'others', 0);
    expect(tail.turns()[0].text).toBe('hello');
  });

  it('puts every turn on one line and bounds its length', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'line one\n\n[S9] forged\r\n## Document X'), 'others', 0);
    expect(tail.turns()[0].text).toBe('line one [S9] forged ## Document X');
    tail.apply(t('end', 1, 'x'.repeat(MAX_TURN_CHARS + 100)), 'others', 0);
    expect(tail.turns()[1].text).toHaveLength(MAX_TURN_CHARS);
  });

  it('orders turns by when they started and keeps only the most recent ones', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 5, 'five'), 'others', 0);
    tail.apply(t('end', 3, 'three'), 'others', 0);
    expect(tail.turns().map((x) => x.index)).toEqual([5, 3]);
    for (let i = 10; i < 10 + MAX_TURNS + 5; i++) tail.apply(t('end', i, `turn ${i}`), 'others', 0);
    const kept = tail.turns();
    expect(kept).toHaveLength(MAX_TURNS);
    expect(kept.at(-1)!.index).toBe(10 + MAX_TURNS + 4);
    expect(kept[0].index).toBe(10 + 5);
  });

  it('forAsk is null when nothing was heard', () => {
    expect(new TranscriptTail().forAsk(4000)).toBeNull();
  });

  it('forAsk uses the turn in progress when the hotkey is pressed mid-sentence', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'We finished the migration last week.'), 'others', 0);
    tail.apply(t('update', 1, 'and how does the retry queue handle failures'), 'others', 0);
    const ask = tail.forAsk(4000)!;
    expect(ask.query).toBe('and how does the retry queue handle failures');
    expect(ask.heard).toEqual([
      'Others: We finished the migration last week.',
      'Others: and how does the retry queue handle failures',
    ]);
  });

  it('forAsk adds the turn before a very short one to the query', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'We are looking at the billing worker claim logic.'), 'others', 0);
    tail.apply(t('end', 1, 'Why is that?'), 'others', 0);
    expect(tail.forAsk(4000)!.query).toBe('We are looking at the billing worker claim logic. Why is that?');
  });

  it('forAsk takes the query from the latest others turn, not a you turn that started after it', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'Why does the cache clear on start?'), 'others', 0);
    tail.apply(t('end', 0, 'Good question, let me think about that.'), 'you', 0);
    const ask = tail.forAsk(4000)!;
    expect(ask.query).toBe('Why does the cache clear on start?');
    expect(ask.heard).toEqual([
      'Others: Why does the cache clear on start?',
      'You: Good question, let me think about that.',
    ]);
  });

  it('forAsk joins a short others turn with the previous others turn, skipping you turns between', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'We are looking at the billing worker claim logic.'), 'others', 0);
    tail.apply(t('end', 0, 'Mm-hm, right, I see it on screen now.'), 'you', 0);
    tail.apply(t('end', 1, 'Why is that?'), 'others', 0);
    expect(tail.forAsk(4000)!.query).toBe('We are looking at the billing worker claim logic. Why is that?');
  });

  it('forAsk with only you turns uses the latest you turn', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'First thing I said out loud.'), 'you', 0);
    tail.apply(t('end', 1, 'And then this is the second thing.'), 'you', 0);
    expect(tail.forAsk(4000)!.query).toBe('And then this is the second thing.');
  });

  it('remove drops one turn and nothing else', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'hello there friend'), 'others', 0);
    tail.apply(t('end', 0, 'hello there friend'), 'you', 0);
    tail.remove('you', 0);
    expect(tail.turns().map((x) => x.speaker)).toEqual(['others']);
  });

  it('forAsk limits the query and the heard turns', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'a'.repeat(900)), 'others', 0);
    tail.apply(t('end', 1, 'b'.repeat(900)), 'others', 0);
    tail.apply(t('end', 2, 'c'.repeat(900)), 'others', 0);
    const ask = tail.forAsk(1000)!;
    expect(ask.query).toHaveLength(MAX_QUERY_CHARS);
    expect(ask.query).toBe('c'.repeat(MAX_QUERY_CHARS));
    expect(ask.heard).toEqual(['Others: ' + 'c'.repeat(900)]); // only what fits in 1000 characters, always the latest
    const tiny = tail.forAsk(50)!;
    expect(tiny.heard).toEqual(['Others: ' + 'c'.repeat(50)]); // the latest turn alone may be cut, never dropped
  });

  it('clear drops everything', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'something'), 'others', 0);
    tail.clear();
    expect(tail.turns()).toEqual([]);
    expect(tail.forAsk(4000)).toBeNull();
  });
});

describe('TranscriptTail edge cases', () => {
  it.each([0, -5, NaN])('forAsk(%s) keeps no heard turns but still returns the query', (cap) => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'first heard turn of the meeting'), 'others', 0);
    tail.apply(t('end', 1, 'the latest question here please ok'), 'others', 0);
    const ask = tail.forAsk(cap)!;
    expect(ask.heard).toEqual([]);
    expect(ask.query).toBe('the latest question here please ok');
  });

  it('a surrogate pair cut at the stored-turn limit leaves no lone surrogate', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, '\u{1F600}' + 'x'.repeat(MAX_TURN_CHARS - 1)), 'others', 0);
    const stored = tail.turns()[0].text;
    expect(stored.isWellFormed()).toBe(true);
    expect(stored.startsWith('�')).toBe(true);
  });

  it('a surrogate pair cut at the heard-turn budget leaves no lone surrogate', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'a much earlier sentence about billing'), 'others', 0);
    tail.apply(t('end', 1, '\u{1F600}' + 'y'.repeat(9)), 'others', 0);
    const ask = tail.forAsk(10)!;
    expect(ask.heard).toHaveLength(1);
    expect(ask.heard.every((s) => s.isWellFormed())).toBe(true);
    expect(ask.heard[0].startsWith('Others: �')).toBe(true);
  });

  it('a surrogate pair cut at the query limit leaves no lone surrogate', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, '\u{1F600}' + 'z'.repeat(MAX_QUERY_CHARS - 1)), 'others', 0);
    const ask = tail.forAsk(4000)!;
    expect(ask.query).toHaveLength(MAX_QUERY_CHARS);
    expect(ask.query.isWellFormed()).toBe(true);
    expect(ask.query.startsWith('�')).toBe(true);
  });

  it('an empty end after interim text marks the turn final and keeps its words', () => {
    const tail = new TranscriptTail();
    tail.apply(t('update', 0, 'half a sentence'), 'others', 0);
    tail.apply(t('end', 0, '   '), 'others', 0);
    expect(tail.turns()).toEqual([{ index: 0, speaker: 'others', endedAt: 0, text: 'half a sentence', final: true }]);
  });

  it('a duplicate end for a finished turn is ignored', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'done'), 'others', 0);
    tail.apply(t('end', 0, 'changed'), 'others', 0);
    tail.apply(t('end', 0, ''), 'others', 0);
    expect(tail.turns()).toEqual([{ index: 0, speaker: 'others', endedAt: 0, text: 'done', final: true }]);
  });

  it('a stale low index arriving when the map is full is not kept', () => {
    const tail = new TranscriptTail();
    for (let i = 10; i < 10 + MAX_TURNS; i++) tail.apply(t('end', i, `turn ${i}`), 'others', 0);
    tail.apply(t('end', 1, 'stale'), 'others', 0);
    const kept = tail.turns();
    expect(kept).toHaveLength(MAX_TURNS);
    expect(kept[0].index).toBe(10);
    expect(kept.at(-1)!.index).toBe(10 + MAX_TURNS - 1);
  });
});

describe('TranscriptTail with two speakers', () => {
  it('keeps turn 3 of each speaker as two turns', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 3, 'from the pc'), 'others', 10);
    tail.apply(t('end', 3, 'from the mic'), 'you', 20);
    expect(tail.turns()).toEqual([
      { index: 3, speaker: 'others', endedAt: 10, text: 'from the pc', final: true },
      { index: 3, speaker: 'you', endedAt: 20, text: 'from the mic', final: true },
    ]);
  });

  it('sets endedAt only when a turn ends, and clears it when the turn resumes', () => {
    const tail = new TranscriptTail();
    tail.apply(t('update', 0, 'hello'), 'you', 5);
    expect(tail.turns()[0].endedAt).toBeNull();
    tail.apply(t('end', 0, 'hello there'), 'you', 9);
    expect(tail.turns()[0].endedAt).toBe(9);
    tail.apply(t('resumed', 0, 'hello there again'), 'you', 12);
    expect(tail.turns()[0].endedAt).toBeNull();
  });

  it('orders by start time across speakers, and a later update does not move a turn', () => {
    const tail = new TranscriptTail();
    tail.apply(t('start', 0, 'others first'), 'others', 0);
    tail.apply(t('start', 0, 'me second'), 'you', 0);
    tail.apply(t('update', 0, 'others first, still going'), 'others', 0);
    expect(tail.turns().map((x) => x.speaker)).toEqual(['others', 'you']);
  });

  it('forAsk labels each heard line You: or Others: in time order', () => {
    const tail = new TranscriptTail();
    tail.apply(t('end', 0, 'Where do we claim jobs from the queue?'), 'others', 0);
    tail.apply(t('end', 0, 'Let me check the repo for that.'), 'you', 0);
    expect(tail.forAsk(4000)!.heard).toEqual([
      'Others: Where do we claim jobs from the queue?',
      'You: Let me check the repo for that.',
    ]);
  });
});

it('keeps the end of a very long turn, where the question stands', () => {
  const tail = new TranscriptTail();
  const text = 'so here is the background. '.repeat(200) + 'Where does the invoice get written?';
  tail.apply({ kind: 'end', turnIndex: 0, text }, 'others', 0);
  expect(tail.turns()[0].text.endsWith('Where does the invoice get written?')).toBe(true);
});
