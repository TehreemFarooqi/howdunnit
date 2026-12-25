import { importantFiles } from '../../../brain/understand/important-files';
import { FUNCTIONALITY_NOTE_KIND, attachDecisions, coverage } from '../../../brain/understand/map';
import { decisionLinks, whyOfTopic, withWhy } from '../../../brain/understand/page-why';
import { clearStaleReasons } from '../../../brain/understand/refresh';
import {
  declinedIds,
  GUIDE_DECLINED_KEY,
  GUIDE_UNREWRITTEN_KEY,
  GUIDE_DUE_KEY,
  GUIDE_GONE_KEY,
  GUIDE_HELD_KEY,
  GUIDE_KEYS_KEY,
  keptKeys,
} from '../../../brain/understand/guide/kept';
import { heldPath, type ProjectIndex } from '../../../brain/understand/guide/citations';
import {
  CHAPTER_CHARS,
  CHAPTERS,
  checked,
  cut,
  OPENING_CHARS,
  PART_CHARS,
  linesOf,
  assemble,
  putNote,
  restingOf,
  restOf,
  sectionsIn,
  storedBody,
  summaryOfPart,
  type Rest,
} from '../../../brain/understand/guide/notes';
import { paragraphsOf, type Resting } from '../../../brain/understand/guide/anchors';
import { plainLine } from '../../../brain/understand/page-text';
import { renderFacts } from '../../../brain/understand/facts/render';
import { readOpening, titleKey, type Opening } from '../../../brain/understand/guide/opening';
import { packCode } from '../../../brain/understand/guide/pack';
import { OPENING_MESSAGE, chaptersMessage, guideSystem, partsMessage } from '../../../brain/understand/guide/prompts';
import { clipWords } from '../../../brain/index/sources/exchanges';
import type { Fact } from '../../../brain/model/fact';
import type { GuidePart } from '../../../brain/model/guide';
import type { Topic } from '../../../brain/model/topic';
import { accountReasonInChain, classifyAgentError } from '../../llm/errors';
import { endOfRun, failRun, replyBegan, retryTemporary, runStage, SYSTEM_FINAL_KEY } from './context';
import { PAGE_HEADER, hasLivePage } from './page-key';
import { runPool, type PoolJob } from './pool';
import { allFacts, breathe } from './stage-files';
import {
  afterRefusal,
  asksOfOpening,
  declinedOutOfDate,
  canShrink,
  halve,
  keepRoom,
  mostlyStale,
  noLongerDue,
  OUTPUT_TOKENS,
  REPLY_CHARS,
  roomOf,
  runRefresh,
  settle,
  staleParts,
  type Room,
} from './stage-refresh';
import { readMap } from './stored-notes';
import type { BuildContext, PageOutcome, StopReason } from './types';

// The guide that goes with the code, written in calls that all read the same code from the provider's cache: the opening,
// then the parts (in two calls) and the closing chapters side by side. It is stored in the form the notes have: the opening as
// the system page, each part as the page of its topic, the closing chapters as the settings page; so everything that reads
// notes reads it. The stage writes what is missing, so a build that stopped goes on where it was. A guide written anew takes
// the old one's place text by text: each old page stays until its new one is stored, and what is still due is on record.

export interface GuideOptions {
  /** Write everything anew, the opening too. */
  fresh?: boolean;
  /** The parts to write now, of those that are missing; the others stay planned. All, when absent. */
  parts?(
    missing: ReadonlyArray<{ id: string; title: string }>,
    /** True when the closing chapters are written too. */
    chapters: boolean,
    /** True when the opening is asked about, or new files are. */
    opening: boolean,
  ): ReadonlyArray<{ id: string }> | Promise<ReadonlyArray<{ id: string }>>;
  /** Called once the opening is there, before any part is asked for. */
  opened?(): void;
  /** Called after a part or the closing chapters are stored, with the note's id. */
  stored?(noteId: string): void;
  /** How many of the calls after the opening go at once; a rate limit halves it. Three, when absent. */
  concurrency?: { now: number };
}

/** What a guide does not hold yet; both lists are empty when it is whole. Parts by id, chapters by title. */
export interface GuideMissing {
  parts: string[];
  chapters: string[];
  /** How many pages stay out of date because the provider declined to write them again. */
  outdated?: number;
  /** A call stayed refused with no reason: what it asked for alone is missing or out of date, and everything else is in. */
  refused?: true;
}

/** 'failed': no opening could be made of the reply. */
export type GuideResult = GuideMissing | 'failed' | StopReason;

export { CHAPTERS };

const SETTINGS_TITLE = 'Settings and shared ways of working';
const TITLE_CHARS = 120;
/** How often what is missing is asked for again in one run. */
const REPEATS = 3;
/** The most of a topic's summary taken from the names its part goes by in the code. */
const TOPIC_SUMMARY_CHARS = 300;
/** How often the opening is asked for when the provider declines it. */
const OPENING_ASKS = 2;

// What stands where the provider declined to write. It is shown to readers and given to answers.
const declinedPart = (part: GuidePart): string => {
  const files = part.files.map((f) => `\`${f}\``).join(', ');
  const where = files ? ` Its code is in ${files}.` : '';
  return `## ${part.title}\n\nThe AI provider declined to write this part under its safety rules.${where}`;
};
const declinedChapters = (titles: readonly string[]): string =>
  titles.map((t) => `## ${t}\n\nThe AI provider declined to write this section under its safety rules.`).join('\n\n');

/** Puts these on record as holding the text of a declined one; called in the transaction that stores that text. */
const recordDeclined = (ctx: BuildContext, ids: readonly string[]): void =>
  ctx.store.meta.set(GUIDE_DECLINED_KEY, JSON.stringify([...new Set([...declinedIds(ctx.store), ...ids])]));

/** The index's own spelling of a path, asked in any case. */
function heldIn(ctx: BuildContext): (path: string) => string | undefined {
  return heldPath(ctx.store.fileTable.contentHashes().map((f) => f.rel));
}

/** The system text of a call and the files whose code it holds. */
interface Read {
  system: string;
  given: ReadonlySet<string>;
}

/** What every call of a run goes with. */
interface Guide extends Read {
  ctx: BuildContext;
  /** Called when the reply of one of them begins: from then on the provider has the code in its cache. */
  replied?(): void;
  stored?(noteId: string): void;
}

async function systemWithin(ctx: BuildContext, room: number, all: readonly Fact[]): Promise<Read> {
  const facts = renderFacts(all).text;
  const frame = Buffer.byteLength(guideSystem('', facts));
  const given = new Set<string>();
  return { system: guideSystem(await packCode(ctx.store, Math.max(0, room - frame), given), facts), given };
}

const call = (g: Pick<Guide, 'ctx' | 'system' | 'replied'>, message: string, name = 'guide', page?: PageCall) =>
  runStage(g.ctx, {
    name,
    ...(page?.headers ? { headers: page.headers } : {}),
    onReply: () => {
      if (page?.headers) page.replied();
      g.replied?.();
    },
    instructions: g.system,
    message,
    maxOutputTokens: OUTPUT_TOKENS,
    stream: true,
    cache: true,
  });

const writeDue = (ctx: BuildContext, due: GuideMissing): void => ctx.store.meta.set(GUIDE_DUE_KEY, JSON.stringify(due));

function readDue(ctx: BuildContext): GuideMissing {
  const due = JSON.parse(ctx.store.meta.get(GUIDE_DUE_KEY) ?? '{}') as Partial<GuideMissing>;
  return { parts: due.parts ?? [], chapters: due.chapters ?? [] };
}

/** A text that waits, with what it rests on. */
interface Waiting {
  text: string;
  rest: Rest;
}

interface Held {
  opening: Waiting;
  chapters?: Waiting;
}

function readHeld(ctx: BuildContext): Held | undefined {
  const held = ctx.store.meta.get(GUIDE_HELD_KEY);
  return held ? (JSON.parse(held) as Held) : undefined;
}

const writeHeld = (ctx: BuildContext, held: Held): void => ctx.store.meta.set(GUIDE_HELD_KEY, JSON.stringify(held));

/** The header of a call that writes these parts, with the keys on record, and the new ones put on record. */
function pageHeaders(ctx: BuildContext, group: readonly GuidePart[]): Record<string, string> | undefined {
  const keys = keptKeys(ctx.store);
  const pages = group.map((p) => ({ id: p.id, stored: hasLivePage(ctx.tree, p.id) }));
  for (const p of pages) if (keys[p.id]) ctx.pageKeys.keep(p.id, keys[p.id].key);
  const headers = ctx.pageKeys.headersForAll(pages);
  if (!headers) return undefined;
  for (const p of pages) keys[p.id] = { ...keys[p.id], key: ctx.pageKeys.headersFor(p.id, p.stored)![PAGE_HEADER] };
  ctx.store.meta.set(GUIDE_KEYS_KEY, JSON.stringify(keys));
  return headers;
}

/** The header of one call, and what its reply or its failure says about the keys on record. */
export interface PageCall {
  headers?: Record<string, string>;
  replied(): void;
  failed(err: unknown): void;
}

/**
 * A call the account refused counted none of its pages: the keys made for it come off the record. A refusal for the
 * page limit shows that the record was wrong about a key of this call, so all of them come off.
 */
function pageCall(ctx: BuildContext, group: readonly GuidePart[]): PageCall {
  const before = keptKeys(ctx.store);
  const replied = (): void => {
    const keys = keptKeys(ctx.store);
    for (const p of group) if (keys[p.id]) keys[p.id].counted = true;
    ctx.store.meta.set(GUIDE_KEYS_KEY, JSON.stringify(keys));
  };
  return {
    headers: pageHeaders(ctx, group),
    replied,
    failed(err) {
      const reason = accountReasonInChain(err, ctx.llm.provider);
      if (!reason) {
        // An error with a status is the account's answer; without one the call may never have reached it.
        if (classifyAgentError(err, ctx.llm.provider).status !== undefined) replied();
        return;
      }
      const all = reason === 'new_pages_used' || reason === 'page_updates_used';
      const keys = keptKeys(ctx.store);
      for (const p of group) if (all || !before[p.id]) delete keys[p.id];
      ctx.store.meta.set(GUIDE_KEYS_KEY, JSON.stringify(keys));
    },
  };
}

/**
 * The opening as the system page. Anchors and links are those of its first chapter: the list of parts names nearly every main
 * file and would leave the opening out of date after every change.
 */
function putSystem(ctx: BuildContext, text: string, opening: Opening, title: string, rest: Rest): void {
  const related = [...opening.parts.map((p) => p.id), 'settings'];
  // The project's name, already redacted: cut only now, so a secret straddling the cut leaves no part.
  const shown = plainLine(title).slice(0, TITLE_CHARS);
  putNote(
    ctx.tree,
    ctx.store,
    ctx.llm.model,
    { id: 'system', kind: 'system', parent: null, title: shown, text, related },
    rest,
  );
}

/** The closing chapters as the settings page. */
function putSettings(ctx: BuildContext, text: string, rest: Rest): void {
  putNote(
    ctx.tree,
    ctx.store,
    ctx.llm.model,
    { id: 'settings', kind: 'feature', parent: 'system', title: SETTINGS_TITLE, text, history: [], related: [] },
    rest,
  );
  clearStaleReasons(ctx.store, 'settings');
}

/**
 * Stores the opening: the topics of its parts, the records the map stage leaves and, where there is a system page to take the
 * place of, the new one. A part that had a page keeps it, marked out of date, until its new one is stored; the settings page
 * stays as it is until then too. Says whether the system page was written.
 */
function storeOpening(
  ctx: BuildContext,
  text: string,
  opening: Opening,
  title: string,
  index: ProjectIndex,
  given: ReadonlySet<string>,
): boolean {
  const { store, tree } = ctx;
  const important = importantFiles(store);
  return store.atomically(() => {
    const now = Date.now();
    const before = store.topics.all();
    const byId = new Map(before.map((t) => [t.id, t] as const));
    const current = readMap(store);
    const ids = new Set(opening.parts.map((p) => p.id));
    const gone = before.filter((t) => !ids.has(t.id));
    for (const t of gone) {
      store.topics.setTopicState(t.id, { status: 'dropped' });
      if (tree.node(t.id)) tree.setStatus(t.id, 'dropped');
      store.anchors.deleteOfNote(t.id);
    }
    const keptName = (p: GuidePart): boolean => {
      const old = byId.get(p.id);
      return old !== undefined && old.status !== 'dropped' && titleKey(old.title) === titleKey(p.title);
    };
    // A page is not kept for another subject: one whose title changed, or that was dropped before, starts without it.
    for (const p of opening.parts) if (tree.node(p.id) && !keptName(p)) tree.remove(p.id);
    const topics: Topic[] = opening.parts.map((p) => ({
      id: p.id,
      kind: 'functionality',
      parent: null,
      title: p.title,
      summary: clipWords(p.inCode.join(', '), TOPIC_SUMMARY_CHARS),
      importance: 3,
      aliases: p.says,
      depth: 0,
      status: 'planned',
      updatedAt: now,
    }));
    store.topics.replaceMap(
      [...topics, ...store.topics.all().filter((t) => !ids.has(t.id))],
      [
        ...opening.parts.flatMap((p) =>
          p.files.map((rel, i) => ({ topicId: p.id, rel, role: i === 0 ? ('entry' as const) : ('core' as const) })),
        ),
        ...current.files.filter((f) => !ids.has(f.topicId)),
      ],
      [],
    );
    for (const t of topics) {
      const kept = tree.node(t.id);
      // The note says so too: the history pass, which runs beside this stage, adds to no page that is about to be replaced.
      if (kept) tree.setStatus(t.id, 'stale');
      store.topics.setTopicState(
        t.id,
        kept ? { status: 'stale' } : { status: 'planned', depth: 0, summary: t.summary },
      );
    }
    const written = tree.node('system') !== undefined && tree.node('system') !== null;
    const rest = restOf(store, opening.whole, index, [], given);
    if (written) {
      putSystem(ctx, text, opening, title, rest);
      store.meta.delete(GUIDE_HELD_KEY);
    } else writeHeld(ctx, { opening: { text, rest } });
    // A part that keeps its name keeps its key: the account may have counted the page under it.
    const keys = keptKeys(store);
    const keptKeyed = opening.parts.filter((p) => keys[p.id] && keptName(p));
    store.meta.set(GUIDE_KEYS_KEY, JSON.stringify(Object.fromEntries(keptKeyed.map((p) => [p.id, keys[p.id]]))));
    store.meta.delete(GUIDE_GONE_KEY);
    store.meta.delete(GUIDE_DECLINED_KEY);
    store.meta.delete(GUIDE_UNREWRITTEN_KEY);
    writeDue(ctx, { parts: [...ids], chapters: [...CHAPTERS] });
    store.meta.delete(SYSTEM_FINAL_KEY);
    store.meta.set('map-seen', JSON.stringify(important));
    attachDecisions(store);
    store.meta.set('map-coverage', JSON.stringify(coverage(important, readMap(store).files)));
    return written;
  });
}

async function storeParts(
  ctx: BuildContext,
  reply: string,
  cutShort: boolean,
  parts: readonly GuidePart[],
  facts: readonly Fact[],
  given: ReadonlySet<string>,
  stored?: (noteId: string) => void,
  /** The reply is not the provider's: it is the text that stands in for a declined one. */
  declined = false,
): Promise<StopReason | null> {
  const byTitle = new Map(parts.map((p) => [p.title, p] as const));
  const found: Array<{ part: GuidePart; body: string }> = [];
  for (const s of sectionsIn(reply, [...byTitle.keys()], cutShort)) {
    const part = byTitle.get(s.title);
    if (!part) continue;
    byTitle.delete(s.title);
    found.push({ part, body: storedBody(s.body, PART_CHARS) });
  }
  if (!found.length) return null;
  const { texts, index } = await checked(
    ctx.store,
    ctx.redact,
    found.map((f) => f.body),
    facts,
  );
  const read = found.map((f, i) => ({ part: f.part, body: texts[i] }));
  const { store } = ctx;
  const titles = await ctx.redact(read.map((r) => r.part.title));
  // Reading the history of a topic goes through the file table, so it is done before the transaction, one topic at a time,
  // and only for a topic that has a decision on record.
  const whys: Array<ReturnType<typeof whyOfTopic>> = [];
  for (const { part } of read) {
    await breathe();
    whys.push(store.topics.decisionsOfTopic(part.id).length ? whyOfTopic(store, part.id) : { lines: [], ids: [] });
  }
  const [name] = await ctx.redact([ctx.projectName]);
  const stopped = ctx.checkStop();
  if (stopped) return stopped;
  const first = readHeld(ctx);
  store.atomically(() => {
    if (first) {
      const { text, rest } = first.opening;
      putSystem(ctx, text, readOpening(text, heldIn(ctx)), name, rest);
      if (first.chapters) putSettings(ctx, first.chapters.text, first.chapters.rest);
      store.meta.delete(GUIDE_HELD_KEY);
    }
    for (const [i, { part, body }] of read.entries()) {
      const why = whys[i];
      putNote(
        ctx.tree,
        ctx.store,
        ctx.llm.model,
        {
          id: part.id,
          kind: FUNCTIONALITY_NOTE_KIND,
          parent: 'system',
          title: titles[i],
          text: withWhy(body, why.lines),
          history: decisionLinks(why.ids),
          related: [],
        },
        restOf(store, body, index, part.files, given),
      );
      store.topics.setTopicState(part.id, { status: 'written', depth: 1, summary: summaryOfPart(body) });
      clearStaleReasons(store, part.id);
    }
    noLongerDue(ctx, { parts: read.map((r) => r.part.id), chapters: [] });
    if (declined)
      recordDeclined(
        ctx,
        read.map((r) => r.part.id),
      );
    store.meta.set(SYSTEM_FINAL_KEY, '0');
  });
  if (first) stored?.('system');
  if (first?.chapters) stored?.('settings');
  for (const r of read) stored?.(r.part.id);
  return null;
}

/** The chapters that are stored, on the settings page or held for it, by title. */
function storedChapters(ctx: BuildContext): Map<string, string> {
  const text = readHeld(ctx)?.chapters?.text ?? ctx.tree.node('settings')?.text ?? '';
  return new Map(sectionsIn(text, CHAPTERS, false).map((s) => [s.title, s.body] as const));
}

/** What the paragraphs of each stored chapter rest on. */
function chapterRests(ctx: BuildContext): Map<string, Resting[][]> {
  const held = readHeld(ctx)?.chapters;
  let paragraphs: Resting[][] = held?.rest.paragraphs ?? [];
  if (!held) {
    paragraphs = [];
    for (const a of ctx.store.anchors.ofNote('settings'))
      (paragraphs[a.para] ??= []).push({ rel: a.rel, hash: a.hash });
  }
  let at = 0;
  return new Map(
    [...storedChapters(ctx)].map(([title, body]) => {
      const count = paragraphsOf(body).length;
      const rests = Array.from({ length: count }, (_, i) => paragraphs[at + i] ?? []);
      at += count;
      return [title, rests] as const;
    }),
  );
}

async function storeChapters(
  ctx: BuildContext,
  reply: string,
  cutShort: boolean,
  facts: readonly Fact[],
  asked: readonly string[],
  given: ReadonlySet<string>,
  stored?: (noteId: string) => void,
  declined = false,
): Promise<StopReason | null> {
  // Only what was missing is taken: a chapter that is there stays word for word.
  const read = sectionsIn(reply, CHAPTERS, cutShort).filter((r) => asked.includes(r.title));
  if (!read.length) return null;
  const { texts, index } = await checked(
    ctx.store,
    ctx.redact,
    read.map((r) => storedBody(r.body, CHAPTER_CHARS)),
    facts,
  );
  const stopped = ctx.checkStop();
  if (stopped) return stopped;
  const held = ctx.store.atomically(() => {
    const waiting = readHeld(ctx);
    // A chapter that was there before keeps what it rested on; a new one rests on the files as they are now.
    const chapters = new Map(storedChapters(ctx).entries());
    const rests = chapterRests(ctx);
    for (const [i, r] of read.entries()) {
      chapters.set(r.title, texts[i]);
      rests.set(r.title, restingOf(ctx.store, paragraphsOf(texts[i]), index, [], given));
    }
    const lines = CHAPTERS.filter((c) => chapters.has(c)).flatMap((c, i) => [
      ...(i > 0 ? [{ text: '' }] : []),
      { text: `## ${c}` },
      { text: '' },
      ...linesOf(chapters.get(c)!, rests.get(c) ?? []),
    ]);
    const { text, ...rest } = assemble(ctx.store, lines, index);
    if (waiting) writeHeld(ctx, { ...waiting, chapters: { text, rest } });
    else putSettings(ctx, text, rest);
    noLongerDue(ctx, { parts: [], chapters: read.map((r) => r.title) });
    if (declined)
      recordDeclined(
        ctx,
        read.map((r) => r.title),
      );
    return waiting !== undefined;
  });
  if (!held) stored?.('settings');
  return null;
}

/** An opening holds with both its headings and at least one part. */
function holds(text: string, opening: Opening): boolean {
  const lines = text.split('\n').map((l) => l.trim());
  return lines.includes('# The whole system') && lines.includes('# The parts') && opening.parts.length > 0;
}

/**
 * The opening, under the room rules: a request refused as too large, twice with no cause, or twice for its rate, is asked
 * again with half the room. A reply that was cut short or declined is asked for once more.
 */
async function writeOpening(
  ctx: BuildContext,
  room: Room,
  facts: readonly Fact[],
  stored?: (noteId: string) => void,
): Promise<Read | 'failed' | StopReason> {
  const { llm } = ctx;
  let read = await systemWithin(ctx, room.chars, facts);
  let refusals = 0;
  let cuts = 0;
  let again = false;
  let declines = 0;
  const out = await retryTemporary(ctx, async (): Promise<'written' | 'failed' | StopReason> => {
    for (;;) {
      let r: Awaited<ReturnType<typeof runStage>>;
      try {
        r = await call({ ctx, system: read.system }, OPENING_MESSAGE, 'opening');
      } catch (err) {
        const end = endOfRun(ctx, err);
        if (end) return end;
        const sent = Buffer.byteLength(read.system);
        const next = afterRefusal(ctx, err, room, again, sent);
        if (next === 'again') {
          again = true;
          continue;
        }
        const rated = classifyAgentError(err, llm.provider).category === 'rate limit' && ++refusals >= 2;
        if (next === 'less' || (rated && canShrink(room, sent))) {
          halve(room, next === 'less', sent);
          read = await systemWithin(ctx, room.chars, facts);
          refusals = 0;
          again = false;
          continue;
        }
        if (classifyAgentError(err, llm.provider).category === 'declined' && ++declines < OPENING_ASKS) continue;
        return failRun(ctx, err, '[guide] opening');
      }
      if (r.stop) return r.stop;
      if (r.cutShort) {
        if (++cuts > 1) return 'failed';
        continue;
      }
      const {
        texts: [text],
        index,
      } = await checked(ctx.store, ctx.redact, [(r.text ?? '').slice(0, REPLY_CHARS).trim()], facts);
      const [title] = await ctx.redact([ctx.projectName]);
      // Storing what follows is long by itself, so nothing else runs in the same turn.
      await breathe();
      const stopped = ctx.checkStop();
      if (stopped) return stopped;
      const whole = cut(text, OPENING_CHARS);
      const opening = readOpening(whole, heldIn(ctx));
      if (!holds(whole, opening)) return 'failed';
      if (storeOpening(ctx, whole, opening, title, index, read.given)) stored?.('system');
      await breathe();
      keepRoom(ctx, room);
      return 'written';
    }
  });
  return out === 'written' ? read : out;
}

/**
 * One call of the parts or of the closing chapters, as a job of the pool. A call refused as too large while the room can
 * still be halved ends with nothing and says so, for the next round to ask with less. A declined call is no failure of
 * the stage: `declined` deals with what it asked for. Neither is a call refused twice with no cause and nothing less to
 * ask with: `refused` deals with what it asked for, and the calls beside it go on.
 */
function job(
  g: Guide,
  id: string,
  message: string,
  store: (reply: string, cutShort: boolean) => Promise<StopReason | null>,
  room: Room,
  tooLarge: () => void,
  declined: () => Promise<StopReason | null>,
  refused: () => void,
  paged?: () => PageCall,
): PoolJob {
  const { ctx } = g;
  // Kept over a wait for the provider, so that the refused request goes out twice and no more.
  let again = false;
  return {
    id,
    async run(): Promise<PageOutcome> {
      let r: Awaited<ReturnType<typeof runStage>>;
      const page = paged?.();
      for (; ; again = true) {
        try {
          r = await call(g, message, 'guide', page);
          break;
        } catch (err) {
          page?.failed(err);
          const end = endOfRun(ctx, err);
          if (end) return { result: end };
          if (classifyAgentError(err, ctx.llm.provider).category === 'declined')
            return { result: (await declined()) ?? 'failed' };
          const next = afterRefusal(ctx, err, room, again, Buffer.byteLength(g.system));
          if (next === 'again') continue;
          if (next === 'less') {
            tooLarge();
            return { result: 'failed' };
          }
          let category: string | undefined;
          let retryAfter: number | undefined;
          failRun(ctx, err, '[guide] call', (c, after) => ([category, retryAfter] = [c, after]));
          if (category === 'request refused') {
            refused();
            return { result: 'failed' };
          }
          return { result: 'error', category, retryAfterMs: retryAfter, replyBegan: replyBegan(err) };
        }
      }
      if (r.stop) return { result: r.stop };
      g.replied?.();
      keepRoom(ctx, room);
      const stopped = await store((r.text ?? '').slice(0, REPLY_CHARS), r.cutShort === true);
      return { result: stopped ?? 'written' };
    },
  };
}

/** The opening on record, held or as the system page, or null: none that names a part. */
function storedOpening(ctx: BuildContext): { text: string; parts: GuidePart[] } | null {
  const text = readHeld(ctx)?.opening.text ?? ctx.tree.node('system')?.text;
  if (text === undefined) return null;
  const { parts } = readOpening(text, heldIn(ctx));
  return parts.length > 0 ? { text, parts } : null;
}

/** True when an opening that names its parts is stored: a build then does not ask for one. */
export const hasOpening = (ctx: BuildContext): boolean => storedOpening(ctx) !== null;

/** True when the next run writes the opening: there is none, or too much of the guide is out of date to mend. */
export const writesOpening = (ctx: BuildContext): boolean => !hasOpening(ctx) || mostlyStale(ctx);

/** Writes what the guide is missing, and says what is still missing after it. */
export async function runGuideStage(ctx: BuildContext, options: GuideOptions = {}): Promise<GuideResult> {
  const stopped = ctx.checkStop();
  if (stopped) return stopped;
  let read: Read | undefined;
  const facts = await allFacts(ctx);
  const room: Room = roomOf(ctx);
  if (options.fresh || writesOpening(ctx)) {
    const written = await writeOpening(ctx, room, facts, options.stored);
    if (typeof written === 'string') return written;
    read = written;
  }
  const { text: opening, parts } = storedOpening(ctx)!;
  options.opened?.();
  // What costs no call first: parts whose files are gone leave, and pages nothing changed under are current again.
  await settle(ctx);
  const before = ctx.checkStop();
  if (before) return before;
  const missing = (): GuidePart[] => {
    const states = new Map(ctx.store.topics.all().map((t) => [t.id, t.status] as const));
    const recorded = new Set(readDue(ctx).parts);
    return parts.filter((p) => {
      const state = states.get(p.id);
      return (
        recorded.has(p.id) ||
        state === 'planned' ||
        state === 'failed' ||
        (state === 'written' && !ctx.tree.node(p.id)) ||
        // Every file of it had left the project, and some are back.
        (ctx.tree.node(p.id)?.status === 'dropped' && p.files.length > 0)
      );
    });
  };
  const chaptersMissing = (): string[] => {
    const stored = storedChapters(ctx);
    const recorded = new Set(readDue(ctx).chapters);
    return CHAPTERS.filter((c) => recorded.has(c) || !stored.has(c));
  };
  // Parts with paragraphs that rest on changed files are written again in those paragraphs only; the plan's room counts
  // them like the parts that are missing.
  // A guide this run began holds nothing that changed under it.
  const stale = read === undefined ? staleParts(ctx) : { parts: [], chapters: false, newFiles: [] };
  const chosen = [...stale.parts, ...missing().filter((p) => !stale.parts.some((x) => x.id === p.id))];
  const chapterWork = chaptersMissing().length > 0 || stale.chapters;
  const openingWork = read === undefined && asksOfOpening(ctx, stale.newFiles);
  const wanted = new Set(
    (options.parts ? await options.parts(chosen, chapterWork, openingWork) : chosen).map((p) => p.id),
  );
  const due = (): GuidePart[] => missing().filter((p) => wanted.has(p.id));

  const concurrency = options.concurrency ?? { now: 3 };
  /** The parts, by id, and the chapters, by title, of a call that was declined or refused: asked for one by one from then on. */
  const alone = new Set<string>();
  /** The parts and chapters, and the pages to be written again, refused when asked for alone: not sent again in this run. */
  const stuck = new Set<string>();
  const refreshed = await runRefresh(ctx, {
    wanted,
    newFiles: stale.newFiles,
    facts,
    room,
    concurrency,
    refused: stuck,
    paged: (group) => pageCall(ctx, group),
    stored: (id) => {
      options.stored?.(id);
    },
  });
  if (refreshed) return refreshed;
  // The code is in the provider's cache when the opening was just written with it; loaded anew, one call writes it first.
  let warm = read !== undefined;
  for (let round = 0; round <= REPEATS; round++) {
    const list = due().filter((p) => !stuck.has(p.id));
    const chapters = chaptersMissing().some((c) => !stuck.has(c));
    if (!list.length && !chapters) break;
    read ??= await systemWithin(ctx, room.chars, facts);
    let replied!: () => void;
    const begun = new Promise<void>((resolve) => {
      replied = () => {
        warm = true;
        resolve();
      };
    });
    const g: Guide = { ctx, ...read, stored: options.stored, replied };
    const keyed = (group: readonly GuidePart[]) => () => pageCall(ctx, group);
    let refused = false;
    const tooLarge = (): void => {
      refused = true;
    };
    let split = false;
    const oneByOne = (keys: readonly string[]): void => {
      for (const key of keys) alone.add(key);
      split = true;
    };
    /** A part that was declined when asked for by itself gets the text that says so. */
    const declinedGroup = (group: readonly GuidePart[]) => async (): Promise<StopReason | null> => {
      if (group.length === 1) {
        const given = new Set(group[0].files);
        return storeParts(ctx, declinedPart(group[0]), false, group, facts, given, g.stored, true);
      }
      oneByOne(group.map((p) => p.id));
      return null;
    };
    const together = list.filter((p) => !alone.has(p.id));
    const firstHalf = Math.ceil(together.length / 2);
    const single = list.filter((p) => alone.has(p.id)).map((p) => [p]);
    const jobs = [together.slice(0, firstHalf), together.slice(firstHalf), ...single]
      .filter((group) => group.length)
      .map((group, i) =>
        job(
          g,
          `parts-${i}`,
          partsMessage(
            opening,
            group.map((p) => p.title),
          ),
          (reply, cutShort) => storeParts(ctx, reply, cutShort, group, facts, g.given, g.stored),
          room,
          tooLarge,
          declinedGroup(group),
          () => (group.length === 1 ? stuck.add(group[0].id) : oneByOne(group.map((p) => p.id))),
          keyed(group),
        ),
      );
    const missingChapters = chaptersMissing().filter((c) => !stuck.has(c));
    // One call writes them all; where only some are missing, each is asked for by itself.
    if (missingChapters.length === CHAPTERS.length && missingChapters.some((c) => !alone.has(c)))
      jobs.push(
        job(
          g,
          'chapters',
          chaptersMessage(opening),
          (reply, cutShort) => storeChapters(ctx, reply, cutShort, facts, chaptersMissing(), g.given, g.stored),
          room,
          tooLarge,
          async () => {
            oneByOne(chaptersMissing());
            return null;
          },
          () => oneByOne(chaptersMissing()),
        ),
      );
    else
      for (const [i, c] of missingChapters.entries())
        jobs.push(
          job(
            g,
            `chapters-${i}`,
            chaptersMessage(opening, c),
            (reply, cutShort) => storeChapters(ctx, reply, cutShort, facts, [c], g.given, g.stored),
            room,
            tooLarge,
            () => storeChapters(ctx, declinedChapters([c]), false, facts, [c], new Set(), g.stored, true),
            () => stuck.add(c),
          ),
        );
    const pool = await runPool(jobs, {
      ctx,
      concurrency,
      ...(warm ? {} : { lead: begun }),
      ended: () => ctx.progress?.(),
    });
    if (pool.fatal !== undefined) throw pool.fatal;
    if (pool.stop) return pool.stop;
    if (refused) {
      // Asked again with less. At most HALVINGS times.
      halve(room, true, Buffer.byteLength(g.system));
      read = undefined;
      warm = false;
    }
    // Neither a round refused for size nor one that was split is a repeat.
    if (refused || split) round--;
  }
  // A part whose old page is still stored stays out of date; `failed` is for one with no page.
  for (const p of due()) ctx.store.topics.setTopicState(p.id, { status: ctx.tree.node(p.id) ? 'stale' : 'failed' });
  const outdated = declinedOutOfDate(ctx);
  return {
    parts: missing().map((p) => p.id),
    chapters: chaptersMissing(),
    ...(outdated ? { outdated } : {}),
    ...(stuck.size > 0 ? { refused: true as const } : {}),
  };
}
