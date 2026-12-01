import { createHash } from 'node:crypto';
import { redactTexts } from '../../index/redact';
import { clipWords } from '../../index/sources/exchanges';
import { parseCodeRef } from '../code-comments';
import type { Episode } from '../../model/episode';
import {
  KINDS,
  TITLE_CHARS,
  STATEMENT_CHARS,
  REASON_CHARS,
  ALTERNATIVES_MAX,
  ALTERNATIVE_CHARS,
  ANCHORS_MAX,
  ANCHOR_CHARS,
  EVIDENCE_MAX,
  QUOTE_CHARS,
  QUOTE_MIN_CHARS,
  MAX_DECISIONS_PER_EPISODE,
  type DecisionKind,
  type Decision,
} from '../../model/decision';
import { normaliseQuote, cap, capSentences, type RawDecision } from './parse';
import { emptyDrops, emptyQuality, addQuality, type DropCounts, type QualityCounts } from './counts';
import { contentWords, mostlyIn, alternativeStated } from './words';
import { keepsNegation, findIn, sourceFor, type QuoteRule, type QuoteHit, type Source } from './quote-find';
import { contextOf, pieceOf, growPiece, growToNegation, gainOf, mergeGrown, type Piece } from './grow';

/** Wording that says one choice replaced another. */
const REPLACEMENT_CUE =
  /\b(?:replac\w*|instead|revert\w*|switch\w*|no longer|rather than|migrat\w*|drop\w*|supersed\w*|back to)\b/i;

/** Wording that presents a choice as a trial. */
const TRIAL = /\b(?:let's try|let us try|experiment\w*|for now|temporar\w*|trial)\b/i;

const countRule = (into: QualityCounts, rule: QuoteRule): void => {
  if (rule === 'formatting') into.quoteFormatting += 1;
  else if (rule === 'ellipsis') into.quoteEllipsis += 1;
  else if (rule === 'nearExact') into.quoteNearExact += 1;
  else if (rule === 'paraphrase') into.quoteParaphrase += 1;
};

/** The source's words at a hit, cut to the quote cap. */
const storedQuote = (src: Source, hit: QuoteHit): string => quoteSpan(src.text, hit).quote;

/** The stored quote for a hit and the span it really covers: the cut text is trimmed, so the span starts after any leading whitespace. */
export function quoteSpan(
  text: string,
  hit: { from: number; to: number },
): { quote: string; from: number; to: number } {
  const cut = text.slice(hit.from, hit.to);
  const lead = cut.length - cut.trimStart().length;
  const quote = clipWords(cut.trim(), QUOTE_CHARS);
  const from = hit.from + lead;
  return { quote, from, to: from + quote.length };
}

/**
 * Check one model record against the episode it came from. Every quote is looked up in its ref's source text by
 * `findQuote`, and what is stored is the source's own words, never the model's. Evidence whose ref is not in the
 * episode, whose quote is under 12 characters, or whose quote no rule finds is dropped; a record with no evidence left is
 * dropped. A `reason` stays only when its `reasonQuote` is found in one of the record's evidence refs and the reason's
 * words are in the sentences around it. The statement must be supported by the sentences around the quotes (at least
 * half of its content words), and the record needs a ground: a quoted reason, a rejected alternative named in the quotes,
 * or a quote from the developer's own words. Text is capped here and redacted beforehand by `validateDecisions`, which
 * callers must use. A dropped record is added once to `drops`, under the first rule that dropped it; the repairs of a
 * kept record are added to `quality`.
 */
export function validateDecision(
  raw: RawDecision,
  episode: Episode,
  model: string,
  drops: DropCounts = emptyDrops(),
  quality: QualityCounts = emptyQuality(),
): Decision | null {
  const title = cap(raw.title, TITLE_CHARS);
  const statement = capSentences(raw.statement, STATEMENT_CHARS);
  if (!title || !statement) {
    drops.notStated += 1;
    return null;
  }
  const found = emptyQuality();
  let evidence: Piece[] = [];
  let firstFailure: keyof DropCounts | null = null;
  for (const e of raw.evidence) {
    // The code under a comment is cited only through `codeQuote`; it is not a statement of intent.
    if (e.ref.startsWith('impl:') || !Object.hasOwn(episode.refs, e.ref)) {
      firstFailure ??= 'unknownRef';
      continue;
    }
    if (normaliseQuote(e.quote).length < QUOTE_MIN_CHARS) {
      firstFailure ??= 'quoteTooShort';
      continue;
    }
    const src = sourceFor(episode, e.ref);
    const hit = findIn(src, e.quote);
    if (!hit) {
      firstFailure ??= 'quoteNotFound';
      continue;
    }
    const span = quoteSpan(src.text, hit);
    const quote = span.quote;
    if (evidence.some((x) => x.ref === e.ref && x.quote === quote)) continue;
    countRule(found, hit.rule);
    evidence.push(pieceOf(e.ref, src, span));
    if (evidence.length === EVIDENCE_MAX) break;
  }
  if (evidence.length === 0) {
    // A record that cited nothing has no ground; one whose every citation failed is counted under its first failure.
    drops[raw.evidence.length === 0 ? 'noGround' : (firstFailure ?? 'quoteNotFound')] += 1;
    return null;
  }
  // The reason stays only with a quote that states it, found in a ref this record cites, and only when its stored quote
  // carries it: a quote that does not is widened to whole neighbouring sentences of its source (see `growPiece`).
  const reasonText = capSentences(raw.reason, REASON_CHARS);
  const reasonQuoteRaw = raw.reasonQuote ?? '';
  let reasonQuote = '';
  let reasonPiece: Piece | null = null;
  let reasonGrown = false;
  /** The reason's words are in its stored quote, but it holds a negation the quote lacks and no sentence within reach holds. */
  let reasonNegated = false;
  if (reasonText !== '' && normaliseQuote(reasonQuoteRaw).length >= QUOTE_MIN_CHARS) {
    const reasonWords = contentWords(reasonText);
    // Every cited ref is tried in turn: the first that holds the quote and whose quote carries the reason decides.
    for (const ref of new Set(evidence.map((x) => x.ref))) {
      const src = sourceFor(episode, ref);
      const hit = findIn(src, reasonQuoteRaw);
      if (!hit) continue;
      const rp = pieceOf(ref, src, quoteSpan(src.text, hit));
      const carries = (): boolean => mostlyIn(reasonWords, contentWords(rp.quote));
      if (
        !growPiece(
          rp,
          gainOf(reasonWords, () => contentWords(rp.quote)),
          carries,
        )
      )
        continue;
      if (!keepsNegation(reasonText, rp.quote) && !growToNegation(rp, () => keepsNegation(reasonText, rp.quote))) {
        reasonNegated = true;
        continue;
      }
      reasonQuote = rp.quote;
      reasonPiece = rp;
      reasonGrown = rp.grown;
      countRule(found, hit.rule);
      break;
    }
  }
  const reasonStated = reasonQuote !== '';
  // Whether a quote is the developer's own words is decided from the quote as it was found: growing it into the assistant's
  // reply takes nothing away, and growing a reply quote into the prompt gives nothing.
  const developer = evidence.some((x) => {
    const prompt = episode.parts?.[x.ref]?.prompt;
    return prompt !== undefined && normaliseQuote(prompt).includes(normaliseQuote(x.found));
  });
  // The statement must be carried by the stored quotes (and the stored reason quote), not by the sentences around them:
  // the quotes are widened, one item at a time, until they carry it, and then until they hold any negation it holds.
  const statementWords = contentWords(statement);
  const testedText = (): string => [...evidence.map((x) => x.quote), ...(reasonStated ? [reasonQuote] : [])].join('\n');
  const testedWords = (): Set<string> => contentWords(testedText());
  const carried = (): boolean => mostlyIn(statementWords, testedWords());
  const gainStatement = gainOf(statementWords, testedWords);
  for (const p of evidence) if (growPiece(p, gainStatement, carried)) break;
  if (!carried()) {
    drops.notStated += 1;
    return null;
  }
  const negationKept = (): boolean => keepsNegation(statement, testedText());
  for (const p of evidence) if (growToNegation(p, negationKept)) break;
  if (!negationKept()) {
    drops.negation += 1;
    return null;
  }
  const evidenceGrown = evidence.some((x) => x.grown);
  // A kept reason's quote is stored with the record, as one of its evidence items (merged into one it overlaps or touches).
  evidence = reasonPiece !== null ? mergeGrown([...evidence, reasonPiece], reasonPiece) : mergeGrown(evidence);
  // A rejected alternative must be named in the quotes themselves.
  const quotesText = [...evidence.map((x) => x.quote), ...(reasonStated ? [reasonQuote] : [])].join(' ');
  const quoted = contentWords(quotesText);
  const alternatives = raw.alternatives
    .map((a) => cap(a, ALTERNATIVE_CHARS))
    .filter(Boolean)
    .filter((a) => alternativeStated(a, quoted, quotesText))
    .slice(0, ALTERNATIVES_MAX);
  // A quote from a code comment is a ground: the developer wrote it down where the code is.
  const comment = evidence.some((x) => x.ref.startsWith('code:'));
  if (!reasonStated && alternatives.length === 0 && !developer && !comment) {
    drops[reasonNegated ? 'negation' : 'noGround'] += 1;
    return null;
  }
  const anchors = [...new Set(raw.anchors.map((a) => cap(a, ANCHOR_CHARS)).filter(Boolean))].slice(0, ANCHORS_MAX);
  const code = comment
    ? verifiedCodeQuote(
        raw.codeQuote ?? '',
        episode,
        evidence.map((x) => x.ref),
      )
    : null;
  // A replacement is mentioned by title; the words that say so are looked up like any quote, in the refs the record cites first.
  const replaces = raw.replaces ? cap(raw.replaces, TITLE_CHARS) : '';
  let replacement: { quote: string; ref: string } | null = null;
  const replacesQuoteRaw = raw.replacesQuote ?? '';
  if (replaces !== '' && normaliseQuote(replacesQuoteRaw).length >= QUOTE_MIN_CHARS) {
    // Only the refs the record cites are searched (never code text), and the sentence must name the older record or say it replaced it.
    const named = contentWords(replaces);
    for (const ref of new Set(evidence.map((x) => x.ref))) {
      const src = sourceFor(episode, ref);
      const hit = findIn(src, replacesQuoteRaw);
      if (!hit) continue;
      const context = contextOf(src, hit.from, hit.to);
      if (!REPLACEMENT_CUE.test(context)) {
        // Without a cue the sentence must name the older record: two of its content words (all of them when it has only one).
        const held = [...contentWords(context)].filter((w) => named.has(w)).length;
        if (held < Math.min(2, named.size) || held === 0) continue;
      }
      replacement = { quote: storedQuote(src, hit), ref };
      break;
    }
  }
  if (!reasonStated) found.reasonEmpty += 1;
  if (evidenceGrown) found.quotesGrown += 1;
  if (reasonGrown) found.reasonQuotesGrown += 1;
  addQuality(quality, found);
  return {
    id: createHash('sha256').update(`${episode.id}\n${title.toLowerCase()}`).digest('hex').slice(0, 12),
    episode: episode.id,
    title,
    statement,
    reason: reasonStated ? reasonText : '',
    alternatives,
    kind: (KINDS as readonly string[]).includes(raw.kind) ? (raw.kind as DecisionKind) : 'behaviour',
    anchors,
    evidence: evidence.map((x) => ({ ref: x.ref, quote: x.quote })),
    status: 'unknown',
    statusNote: null,
    decidedAt: citedTime(
      episode,
      evidence.map((x) => x.ref),
    ),
    supersededBy: null,
    replaces: replaces || null,
    replacesQuote: replacement?.quote ?? null,
    replacesRef: replacement?.ref ?? null,
    replacesAt: replacement ? (episode.refTimes?.[replacement.ref] ?? episode.ts) : null,
    tentative: raw.tentative === true || (replacement !== null && TRIAL.test(replacement.quote)),
    codeQuote: code?.quote ?? null,
    codeFile: code?.file ?? null,
    model,
  };
}

/**
 * When a record was decided: the earliest time of the refs it cites. A group of short commits is one episode stamped with its
 * last commit's time, so a record from an earlier commit of the group would otherwise carry a later commit's date. A ref with
 * no time of its own has the episode's.
 */
function citedTime(episode: Episode, refs: readonly string[]): number {
  const times = refs.map((r) => episode.refTimes?.[r] ?? episode.ts);
  return times.length > 0 ? Math.min(...times) : episode.ts;
}

/** `normaliseQuote` of a text, with the span each character of the result covers in the text, so a match can be cut from the text itself. */
function normalisedWithSpans(text: string): { s: string; start: number[]; end: number[] } {
  let s = '';
  const start: number[] = [];
  const end: number[] = [];
  let at = 0;
  for (const ch of text) {
    const from = at;
    at += ch.length;
    if (/\s/u.test(ch)) {
      if (s.length === 0) continue;
      if (s.endsWith(' ')) {
        end[end.length - 1] = at;
        continue;
      }
      s += ' ';
    } else {
      s += normaliseQuote(ch);
    }
    for (let i = start.length; i < s.length; i++) {
      start.push(from);
      end.push(at);
    }
  }
  while (s.endsWith(' ')) {
    s = s.slice(0, -1);
    start.pop();
    end.pop();
  }
  return { s, start, end };
}

/**
 * The code quote when it is in the code shown with a comment the record cites, word for word (whitespace folded); null
 * otherwise. What is stored is cut from the code text at the place the quote was matched, so it is the file's own
 * characters, like every other stored quotation, and not the normalised text the model sent.
 */
function verifiedCodeQuote(
  quote: string,
  episode: Episode,
  citedRefs: string[],
): { quote: string; file: string } | null {
  const want = normaliseQuote(quote);
  if (want.length < QUOTE_MIN_CHARS || want.length > QUOTE_CHARS) return null;
  const files = new Set(
    citedRefs
      .map((r) => parseCodeRef(r))
      .filter((r) => r?.kind === 'code')
      .map((r) => r?.rel),
  );
  for (const [ref, text] of Object.entries(episode.refs)) {
    const p = parseCodeRef(ref);
    if (p?.kind !== 'impl' || !files.has(p.rel)) continue;
    const n = normalisedWithSpans(text);
    const i = n.s.indexOf(want);
    if (i < 0) continue;
    return { quote: clipWords(text.slice(n.start[i], n.end[i + want.length - 1]).trim(), QUOTE_CHARS), file: p.rel };
  }
  return null;
}

/**
 * The way to turn a model's records into stored ones: every text field goes through the full redaction first (before
 * any clipping, so a secret cannot be cut at a cap and slip through in part), then each record is validated, and only
 * the first MAX_DECISIONS_PER_EPISODE valid ones are kept. Nothing that reaches `putDecisions` should come from
 * `validateDecision` called on unredacted text. Drop reasons are added to `drops`, repairs to `quality`.
 */
export async function validateDecisions(
  raws: RawDecision[],
  episode: Episode,
  model: string,
  redact: (texts: string[]) => Promise<string[]> = redactTexts,
  drops: DropCounts = emptyDrops(),
  quality: QualityCounts = emptyQuality(),
): Promise<Decision[]> {
  const texts: string[] = [];
  for (const r of raws) {
    texts.push(
      r.title,
      r.statement,
      r.reason,
      r.replaces ?? '',
      r.reasonQuote ?? '',
      r.replacesQuote ?? '',
      r.codeQuote ?? '',
      ...r.alternatives,
      ...r.anchors,
    );
    for (const e of r.evidence) texts.push(e.quote);
  }
  const refKeys = Object.keys(episode.refs);
  const partKeys = Object.keys(episode.parts ?? {});
  const all = await redact([
    ...texts,
    ...refKeys.map((k) => episode.refs[k]),
    ...partKeys.flatMap((k) => [episode.parts![k].prompt, episode.parts![k].reply]),
  ]);
  const clean = all.slice(0, texts.length);
  // A quote is matched against its source after both are redacted, so a secret in either cannot break or fake the match.
  const safeEpisode: Episode = {
    ...episode,
    refs: Object.fromEntries(refKeys.map((k, n) => [k, all[texts.length + n]])),
    parts: episode.parts
      ? Object.fromEntries(
          partKeys.map((k, n) => [
            k,
            {
              prompt: all[texts.length + refKeys.length + 2 * n],
              reply: all[texts.length + refKeys.length + 2 * n + 1],
            },
          ]),
        )
      : undefined,
  };
  let i = 0;
  const out: Decision[] = [];
  for (const r of raws) {
    const redacted: RawDecision = {
      ...r,
      title: clean[i++],
      statement: clean[i++],
      reason: clean[i++],
      replaces: r.replaces === null ? (i++, null) : clean[i++],
      reasonQuote: clean[i++],
      replacesQuote: clean[i++],
      codeQuote: clean[i++],
      alternatives: r.alternatives.map(() => clean[i++]),
      anchors: r.anchors.map(() => clean[i++]),
      evidence: r.evidence.map((e) => ({ ref: e.ref, quote: clean[i++] })),
    };
    const repairs = emptyQuality();
    const d = validateDecision(redacted, safeEpisode, model, drops, repairs);
    if (!d) continue;
    if (out.length === MAX_DECISIONS_PER_EPISODE) drops.overLimit += 1;
    else {
      out.push(d);
      addQuality(quality, repairs);
    }
  }
  return out;
}

/**
 * The earlier records of an episode that may stay when a new reply holds no valid record: those whose every quote is
 * still found, word for word (after normalising both and redacting the sources as `validateDecisions` does), in the
 * episode's current sources. A reply with at least one valid record replaces them instead.
 */
export async function keepWhileQuoted(
  earlier: Decision[],
  episode: Episode,
  redact: (texts: string[]) => Promise<string[]> = redactTexts,
): Promise<Decision[]> {
  if (earlier.length === 0) return [];
  const refKeys = Object.keys(episode.refs);
  const clean = await redact(refKeys.map((k) => episode.refs[k]));
  const sources = new Map(refKeys.map((k, n) => [k, normaliseQuote(clean[n])]));
  return earlier.filter(
    (d) =>
      d.evidence.length > 0 && d.evidence.every((e) => sources.get(e.ref)?.includes(normaliseQuote(e.quote)) === true),
  );
}
