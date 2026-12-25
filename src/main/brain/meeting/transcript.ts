import type { HeardTurn, Speaker, SttTurn } from '../../../shared/types';

// What was heard in the meeting, in memory only. Nothing in this file touches the disk, and the owner of the object
// (the meeting service) drops it at Stop. Speech is untrusted: every turn is reduced to one line of bounded length
// here, and the prompt fences it again (shared/evidence.ts).

export const MAX_TURNS = 50;
export const MAX_TURN_CHARS = 2_000;
export const MAX_QUERY_CHARS = 600;
const SHORT_TURN_CHARS = 25;

/** One line, bounded (a long turn keeps its end, where the question stands), and well-formed UTF-16 (a cut through a surrogate pair becomes U+FFFD, never a lone surrogate). */
function clean(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(-MAX_TURN_CHARS).toWellFormed();
}

function lastIndexOf<T>(items: readonly T[], match: (x: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) if (match(items[i])) return i;
  return -1;
}

const LABEL: Record<Speaker, string> = { you: 'You: ', others: 'Others: ' };

/** A heard entry from `forAsk` without the speaker label put in front of it. */
export function withoutSpeakerLabel(entry: string): string {
  for (const label of Object.values(LABEL)) if (entry.startsWith(label)) return entry.slice(label.length);
  return entry;
}

interface Entry {
  turn: HeardTurn;
  /** When the turn first appeared, counted across both speakers: the order turns are shown in. */
  seq: number;
}

export class TranscriptTail {
  /** Keyed by speaker and the speech service's turn number: each session counts its own turns from 0. */
  private readonly entries = new Map<string, Entry>();
  private seq = 0;

  apply(t: SttTurn, speaker: Speaker, now: number = Date.now()): void {
    const key = `${speaker}:${t.turnIndex}`;
    const prev = this.entries.get(key);
    if (prev?.turn.final && t.kind !== 'resumed') return; // a late update or a repeated end of a turn that already ended
    const text = clean(t.text);
    const final = t.kind === 'end';
    if (text === '') {
      // An empty end closes the turn and keeps the words already shown; nothing else to keep.
      if (final && prev) this.entries.set(key, { ...prev, turn: { ...prev.turn, final: true, endedAt: now } });
      return;
    }
    if (!prev && this.entries.size >= MAX_TURNS && this.isStale(speaker, t.turnIndex)) return; // a late straggler is not worth evicting a newer turn for
    const turn: HeardTurn = { index: t.turnIndex, speaker, text, final, endedAt: final ? now : null };
    this.entries.set(key, { turn, seq: prev?.seq ?? this.seq++ });
    if (this.entries.size > MAX_TURNS) {
      const oldest = [...this.entries.entries()]
        .sort((a, b) => a[1].seq - b[1].seq)
        .slice(0, this.entries.size - MAX_TURNS);
      for (const [k] of oldest) this.entries.delete(k);
    }
  }

  /** Ends every turn of this speaker that is still open, keeping the words shown so far. */
  finishOpen(speaker: Speaker, now: number = Date.now()): void {
    for (const [key, e] of this.entries) {
      if (e.turn.speaker === speaker && !e.turn.final)
        this.entries.set(key, { ...e, turn: { ...e.turn, final: true, endedAt: now } });
    }
  }

  /** Forget one turn (an echo of the speakers picked up by the microphone). */
  remove(speaker: Speaker, turnIndex: number): void {
    this.entries.delete(`${speaker}:${turnIndex}`);
  }

  /** True when the speaker's every kept turn is newer (higher numbered) than this one. */
  private isStale(speaker: Speaker, turnIndex: number): boolean {
    const mine = [...this.entries.values()].filter((e) => e.turn.speaker === speaker);
    return mine.length > 0 && mine.every((e) => e.turn.index > turnIndex);
  }

  /** Oldest first, by when each turn started, across both speakers. */
  turns(): HeardTurn[] {
    return [...this.entries.values()].sort((a, b) => a.seq - b.seq).map((x) => ({ ...x.turn }));
  }

  /**
   * What an Ask answers. `query` is run through the lookup (no model); `heard` is what the model is shown, oldest
   * first, as fenced untrusted speech. Null when nothing has been heard. A non-finite or negative budget keeps no
   * heard turns (the query is still returned). With `upTo`, the tail ends at that turn: nothing said after it is in `heard`
   * (null when that turn is no longer kept).
   */
  forAsk(maxChars: number, upTo?: { speaker: Speaker; index: number }): { query: string; heard: string[] } | null {
    const cap = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0;
    let all = this.turns();
    if (upTo) {
      const at = all.findIndex((x) => x.speaker === upTo.speaker && x.index === upTo.index);
      if (at < 0) return null;
      all = all.slice(0, at + 1);
    }
    // The question comes from the other side's latest turn; with nobody else heard, from the latest turn of anyone.
    const lastOthers = lastIndexOf(all, (x) => x.speaker === 'others');
    const latestIdx = lastOthers >= 0 ? lastOthers : all.length - 1;
    const latest = all[latestIdx];
    if (!latest) return null;
    const heard: string[] = [];
    let used = 0;
    for (let i = all.length - 1; i >= 0 && cap > 0; i--) {
      const text = all[i].text;
      const label = LABEL[all[i].speaker];
      if (heard.length > 0 && used + text.length > cap) break;
      const kept = (heard.length === 0 ? text.slice(Math.max(0, text.length - cap)) : text).toWellFormed();
      heard.unshift(label + kept);
      used += kept.length;
    }
    const beforeIdx = lastIndexOf(all.slice(0, latestIdx), (x) => x.speaker === latest.speaker);
    const before = beforeIdx >= 0 ? all[beforeIdx] : undefined;
    const joined = latest.text.length < SHORT_TURN_CHARS && before ? `${before.text} ${latest.text}` : latest.text;
    return { query: joined.slice(-MAX_QUERY_CHARS).toWellFormed(), heard };
  }

  clear(): void {
    this.entries.clear();
  }
}
