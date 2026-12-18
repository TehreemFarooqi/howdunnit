import type { Store } from '../../../brain/index/store';
import type { Topic } from '../../../brain/model/topic';
import { FUNCTIONALITY_NOTE_KIND, systemPictureOf } from '../../../brain/understand/map';
import { functionalityEntry, summaryOf } from '../../../brain/understand/pages';
import {
  codeSignature,
  flowCode,
  handCode,
  handedChars,
  saveCodeSignature,
  type FlowCode,
} from '../../../brain/understand/flow-code';
import {
  groupBySize,
  MAX_NOTES,
  MAX_TRACE_RUNS,
  NoteBook,
  renderNotes,
  SPLIT_CODE_CHARS,
  type PageNote,
  type TraceGroup,
} from '../../../brain/understand/page-notes';
import { measureText } from '../../../brain/understand/page-measures';
import {
  PAGE_TARGET_CHARS,
  buildPage,
  pageInput,
  type PageInput,
  type RefIndex,
} from '../../../brain/understand/page-text';
import { dependencyTableOf } from '../../../brain/understand/dependencies';
import { decisionLinks, whyOfTopic, withWhy } from '../../../brain/understand/page-why';
import {
  pageInstructions,
  pageMessage,
  traceInstructions,
  writeInstructions,
  writeMessage,
} from '../../../brain/understand/prompts';
import { savePageRun } from '../../../brain/understand/page-run';
import {
  handedOf,
  savePageReads,
  unreadFiles,
  writtenFromOf,
  type PageRead,
} from '../../../brain/understand/page-reads';
import type { NoteTree } from '../../../brain/understand/tree';
import { classifyAgentError } from '../../llm/errors';
import { isTemporary } from '../../temporary';
import type { AgentTool, AgentTools } from '../../llm/ai-sdk';
import { fileIndexOf, liveMap } from './stored-notes';
import { PAGE_STEPS, TRACE_STEPS, WRITE_STEPS, endOfRun, failRun, runStage } from './context';
import { PAGE_ALREADY_STORED, STORE_STOPPED } from './messages';
import { hasLivePage } from './page-key';
import { noteTools, readTools } from './run-tools';
import type { BuildContext, PageOutcome, StopReason } from './types';

/** The topics a page names as related: its related edges (either way) and the topics it depends on. */
function relatedOf(store: Store, topicId: string): string[] {
  const out = new Set<string>();
  for (const e of store.topics.topicEdges(topicId)) {
    const other = e.src === topicId ? e.dst : e.kind === 'related' ? e.src : null;
    if (other !== null && other !== topicId && store.topics.get(other)?.status !== 'dropped' && store.topics.get(other))
      out.add(other);
  }
  return [...out].sort();
}

/**
 * Writes the page of one functionality: a tracing run (or one per group of a large functionality) that takes notes with the read-only
 * code tools, then a fresh run that writes the page from the notes and hands it in through submit_page. The writer is
 * given the map, its own entry and the code of its files in the order the functionality runs; no decision record, no commit message and
 * no history. It hands the page in once, as prose (page-text.ts); the app joins the text and stores it under the topic's id, and the
 * topic becomes `written` at depth 1 and takes the page's lead as its summary. The page's "Why it is this way" is built from the
 * topic's decision records, not written. A topic whose run ends with no page is `failed`; the caller goes on to the next topic. A stopped build stores
 * nothing and returns the stop reason.
 */
export async function writeTopicPage(ctx: BuildContext, topicId: string): Promise<'written' | 'failed' | StopReason> {
  const run = await writeTopicPageRun(ctx, topicId);
  if (run.result === 'error') {
    ctx.errorCategory = run.category;
    ctx.errorRetryAfterMs = run.retryAfterMs;
  }
  return run.result;
}

/** `writeTopicPage` for runs side by side: the failure category comes back with the run's own result. */
export async function writeTopicPageRun(ctx: BuildContext, topicId: string): Promise<PageOutcome> {
  let category: string | undefined;
  let after: number | undefined;
  const result = await writePage(ctx, topicId, (c, ms) => {
    category = c;
    after = ms;
  });
  return category === undefined
    ? { result }
    : { result, category, ...(after !== undefined ? { retryAfterMs: after } : {}) };
}

/** The model of a page run, when the build sets one apart from its own. */
const pageModelOf = (ctx: BuildContext): { model?: string } =>
  ctx.pageModel !== undefined ? { model: ctx.pageModel } : {};

/** What one page's runs are given, read once after the stop check: the material is the same for every run of the page. */
interface PageMaterial {
  topic: Topic;
  node: ReturnType<NoteTree['node']>;
  given: FlowCode;
  base: {
    projectName: string;
    picture: string;
    dependencies: string;
    map: Array<{ id: string; title: string; summary: string }>;
    entry: string;
  };
  flow: { flow?: string };
  unreached: { unreached?: string };
  stale: { oldText?: string; changed?: string[] };
  fileLines: Map<string, number>;
  index: RefIndex;
}

function pageMaterial(ctx: BuildContext, topic: Topic, node: PageMaterial['node']): PageMaterial {
  const { store, tree } = ctx;
  const topicId = topic.id;
  // The code of the functionality's files goes in the starting material, in the order it runs.
  const given = flowCode(store, topicId);
  const base = {
    projectName: ctx.projectName,
    picture: systemPictureOf(store),
    dependencies: dependencyTableOf(store, topicId),
    map: liveMap(store),
    entry: functionalityEntry(store, topicId),
  };
  const flow = given.outline ? { flow: given.outline } : {};
  const unreached = given.unreached ? { unreached: given.unreached } : {};
  const stale: { oldText?: string; changed?: string[] } =
    node && topic.status === 'stale'
      ? {
          oldText: withWhy(node.text, []),
          changed: [
            ...new Set(
              tree
                .snapshot(topicId)
                .filter((f) => store.files.fileHash(f.rel) !== f.hash)
                .map((f) => f.rel),
            ),
          ],
        }
      : {};

  const { fileLines, index } = fileIndexOf(store);
  return { topic, node, given, base, flow, unreached, stale, fileLines, index };
}

/** What a page's runs leave with it: the reads, the counts of the hand-in, the trace, and the run record it saves (page-run.ts). */
class PageRecord {
  /** What the writer read for this page, kept with it when it is stored. */
  readonly reads: PageRead[] = [];
  stored = false;
  /** What the app counted in the hand-in without asking the writer again. */
  counts = { codeBlocks: 0, unresolvedSources: 0, measures: measureText('', { chars: 0 }) };
  readonly trace = { notes: 0, runs: 0, singleRun: false, failedRuns: 0, text: '' };
  private readonly startedAt = Date.now();
  /** The header every request of this page's write carries; undefined outside the account provider. */
  readonly headers: Record<string, string> | undefined;
  constructor(
    private readonly ctx: BuildContext,
    readonly topicId: string,
    hasStoredPage: boolean,
  ) {
    this.headers = ctx.pageKeys.headersFor(topicId, hasStoredPage);
  }

  /** A page has up to three kinds of run (tracing, writing, or the single run that tracing falls back to), all named after the page. */
  get stageName(): string {
    return `page:${this.topicId}`;
  }

  /** One record per stored page: seconds, steps and the counts above. Written when the page is stored and again when the run has ended, so the seconds and steps are the run's whole. */
  save(): void {
    const { ctx, stageName, trace } = this;
    const mine = ctx.stages.filter((st) => st.name === stageName || st.name.startsWith(`${stageName}:`));
    const traced = mine.filter((st) => st.name.startsWith(`${stageName}:trace`));
    savePageRun(ctx.store, this.topicId, {
      ms: Date.now() - this.startedAt,
      steps: mine.reduce((n, st) => n + st.steps, 0),
      ...this.counts,
      unreadFiles: unreadFiles(ctx.store, this.topicId, this.reads),
      trace: {
        notes: trace.notes,
        runs: trace.runs,
        steps: traced.reduce((n, st) => n + st.steps, 0),
        singleRun: trace.singleRun,
        failedRuns: trace.failedRuns,
        text: trace.text,
      },
    });
  }
}

function submitPageTool(ctx: BuildContext, m: PageMaterial, rec: PageRecord): AgentTool<PageInput> {
  const { store, tree } = ctx;
  const { topic, given, index } = m;
  const topicId = rec.topicId;
  const stoppedAnswer = { stored: false, problem: STORE_STOPPED };
  const submitPage = async (input: PageInput): Promise<unknown> => {
    if (ctx.checkStop()) return stoppedAnswer;
    if (rec.stored) return { stored: false, problem: PAGE_ALREADY_STORED };
    // The app builds the "Why it is this way" section from the topic's decision records: no model call, and the writer never sees them.
    const why = whyOfTopic(store, topicId);
    // Everything that trims or joins runs first: the page's assembly and the why section's paragraphs.
    // The redactor then runs on each final text exactly as it will be stored, so nothing can make a secret whole after it has looked.
    const built = buildPage(input, index);
    const assembled = withWhy(built.text, why.lines);
    const [text, title] = await ctx.redact([assembled, topic.title]);
    // The summary is cut from the stored text (it is clipped), so it is a text of its own: redacted as it is stored.
    const summaryText = summaryOf(text);
    const [summary] = summaryText ? await ctx.redact([summaryText]) : [''];
    if (ctx.checkStop()) return stoppedAnswer;
    rec.counts = {
      codeBlocks: built.codeBlocks,
      unresolvedSources: built.unresolvedSources,
      measures: measureText(built.text, { chars: PAGE_TARGET_CHARS }),
    };
    // Everything one page writes goes in one transaction with no await in it: a failure leaves no half-written page, and another
    // run's tools see the notes as they were before this page or as they are after it, never between its statements.
    store.atomically(() => {
      tree.put(
        {
          id: topicId,
          kind: FUNCTIONALITY_NOTE_KIND,
          parent: topic.parent ?? 'system',
          title,
          text,
          links: built.links,
          history: decisionLinks(why.ids),
          related: relatedOf(store, topicId),
          status: 'ok',
          model: ctx.pageModel ?? ctx.llm.model,
        },
        Date.now(),
        { writtenFrom: writtenFromOf(rec.reads) },
      );
      store.topics.setTopicState(topicId, { status: 'written', depth: 1, ...(summary ? { summary } : {}) });
      // What the page was written from, so that it is written again only when that changes.
      saveCodeSignature(store, topicId, codeSignature(store, given));
      savePageReads(store, topicId, rec.reads);
      rec.save();
    });
    ctx.pageLosses.codeBlocks += built.codeBlocks;
    ctx.pageLosses.unresolvedSources += built.unresolvedSources;
    rec.stored = true;
    ctx.progress?.();
    return { stored: true, codeBlocks: built.codeBlocks, unresolvedSources: built.unresolvedSources };
  };

  return {
    description:
      'Hand in the finished page for this functionality once: { lead, does, how, setsUp, dependsOn, sources }. Every section is required plain text, shown to readers exactly as written. The reply says that the page was stored.',
    inputSchema: pageInput,
    strict: true,
    execute: submitPage,
  };
}

/** Phase one: one tracing run, or one per group of a large functionality; the notes in group order, or a stop. Throws as the runs throw. */
async function tracePage(
  ctx: BuildContext,
  m: PageMaterial,
  rec: PageRecord,
): Promise<{ stop: StopReason } | { notes: PageNote[]; notTraced: string[] }> {
  const { store } = ctx;
  const { given, base, flow, unreached, stale, fileLines } = m;
  const { reads, stageName, trace } = rec;
  // One run, or one run per group of starting points when the code handed over is large; each takes notes.
  const rowsByRel = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r] as const));
  // A functionality with more code than one run traces well is split into runs that hold about the same amount of code: by starting
  // function, each with the files its walk reaches, or, with no outline (a language the index reads no calls in), by files in the order they are handed.
  let groups: TraceGroup[] = [];
  if (given.text.length > SPLIT_CODE_CHARS) {
    const parts = given.parts ?? [];
    const sizes = handedChars(
      store,
      [...new Set(parts.flatMap((p) => p.files))].flatMap((rel) => rowsByRel.get(rel) ?? []),
    );
    const handable = parts
      .map((p) => ({ head: p.head, files: p.files.filter((f) => (sizes.get(f) ?? 0) > 0) }))
      .filter((p) => p.head !== null || p.files.length > 0);
    groups = groupBySize(handable, (rel) => sizes.get(rel) ?? 0, MAX_TRACE_RUNS);
  }
  const changed = stale.changed ? { changed: stale.changed } : {};
  interface TraceRun {
    name: string;
    message: string;
    notebook: NoteBook;
    notesCap: number;
  }
  let notTraced: string[] = [];
  const perRunNotes = Math.max(1, Math.floor(MAX_NOTES / Math.max(1, groups.length)));
  let runs: TraceRun[];
  if (groups.length > 1) {
    runs = groups.map((g, i) => {
      const code = handCode(
        store,
        g.files.flatMap((rel) => rowsByRel.get(rel) ?? []),
        SPLIT_CODE_CHARS,
      );
      reads.push(...code.handed.map(handedOf));
      return {
        name: `${stageName}:trace:${i + 1}`,
        message: pageMessage({
          ...base,
          ...flow,
          code: code.text,
          ...(i === 0 ? unreached : {}),
          ...changed,
          phase: 'trace',
          ...(g.roots.length > 0 ? { focus: g.roots } : { focusFiles: g.files }),
        }),
        notebook: new NoteBook(perRunNotes, (rel) => fileLines.get(rel)),
        notesCap: perRunNotes,
      };
    });
  } else {
    reads.push(...given.handed.map(handedOf));
    runs = [
      {
        name: `${stageName}:trace`,
        message: pageMessage({ ...base, ...flow, code: given.text, ...unreached, ...changed, phase: 'trace' }),
        notebook: new NoteBook(MAX_NOTES, (rel) => fileLines.get(rel)),
        notesCap: MAX_NOTES,
      },
    ];
  }
  trace.runs = runs.length;

  const traceOne = (tr: TraceRun): Promise<{ stop: StopReason | null }> => {
    const tools: AgentTools = { ...readTools(store, reads), ...noteTools(tr.notebook, 'functionality') };
    return ctx.pageRuns.run(() =>
      runStage(ctx, {
        name: tr.name,
        instructions: traceInstructions({ steps: TRACE_STEPS, notes: tr.notesCap }),
        message: tr.message,
        tools,
        maxSteps: TRACE_STEPS,
        headers: rec.headers,
        ...pageModelOf(ctx),
      }),
    );
  };
  type Outcome = { stop: StopReason | null } | { error: unknown };
  const attempt = (tr: TraceRun): Promise<Outcome> => traceOne(tr).catch((error: unknown) => ({ error }));
  const stopOf = (outcomes: Outcome[]): StopReason | null =>
    outcomes.find((o): o is { stop: StopReason } => 'stop' in o && o.stop !== null)?.stop ?? ctx.checkStop();
  if (runs.length === 1) {
    const only = await traceOne(runs[0]);
    if (only.stop) return { stop: only.stop };
  } else {
    // Side by side, within the build's limit on page runs. A run that fails does not take the trace notes of the others with it: the runs that
    // finished keep theirs, and the failed ones are traced again once, each with a new notebook. Whatever fails twice is recorded, and the
    // page is written from the trace notes there are.
    const outcomes = await Promise.all(runs.map(attempt));
    let stopped = stopOf(outcomes);
    if (stopped) return { stop: stopped };
    const failedAt = outcomes.flatMap((o, i) => ('error' in o ? [i] : []));
    if (failedAt.length > 0) {
      for (const i of failedAt) runs[i].notebook = new NoteBook(runs[i].notesCap, (rel) => fileLines.get(rel));
      const again = await Promise.all(failedAt.map((i) => attempt(runs[i])));
      stopped = stopOf(again);
      if (stopped) return { stop: stopped };
      const errors = again.flatMap((o) => ('error' in o ? [o.error] : []));
      trace.failedRuns = errors.length;
      // The runs that failed twice, by what each was given to trace, so the writer says that this part is not covered.
      notTraced = failedAt
        .filter((_, k) => 'error' in again[k])
        .flatMap((i) => (groups[i].roots.length > 0 ? groups[i].roots : groups[i].files));
      const noteCount = runs.reduce((n, tr) => n + tr.notebook.notes.length, 0);
      // A rate limit, overload, dropped connection or timeout that comes twice goes up to the pool, which halves itself, waits and tries the page again; a page with no note at all fails as it did.
      const temporary = errors.find((e) => {
        const category = classifyAgentError(e, ctx.llm.provider).category;
        return isTemporary(category) || category === 'timeout';
      });
      if (errors.length > 0 && (noteCount === 0 || temporary !== undefined)) throw temporary ?? errors[0];
    }
  }

  const notes: PageNote[] = runs.flatMap((tr) => [...tr.notebook.notes]);
  trace.notes = notes.length;
  trace.text = renderNotes(notes);
  return { notes, notTraced };
}

/** Phase two: a fresh run given the notes and not the code, with read_range and submit_page. */
async function writeFromNotes(
  ctx: BuildContext,
  m: PageMaterial,
  rec: PageRecord,
  notes: PageNote[],
  notTraced: string[],
  submit: AgentTool<PageInput>,
): Promise<{ stop: StopReason | null }> {
  const { base, flow, unreached, stale } = m;
  const message = writeMessage({ ...base, ...flow, ...unreached, ...stale, notes: renderNotes(notes), notTraced });
  const tools: AgentTools = { ...readTools(ctx.store, rec.reads, ['read_range']), submit_page: submit };
  return ctx.pageRuns.run(() =>
    runStage(ctx, {
      name: `${rec.stageName}:write`,
      instructions: writeInstructions(),
      message,
      tools,
      maxSteps: WRITE_STEPS,
      headers: rec.headers,
      ...pageModelOf(ctx),
    }),
  );
}

/** When tracing took no note: the single run that reads the material and hands the page in. */
async function writeSingleRun(
  ctx: BuildContext,
  m: PageMaterial,
  rec: PageRecord,
  submit: AgentTool<PageInput>,
): Promise<{ stop: StopReason | null }> {
  const { base, flow, unreached, stale, given } = m;
  rec.trace.singleRun = true;
  const message = pageMessage({ ...base, ...flow, code: given.text, ...unreached, ...stale });
  const tools: AgentTools = { ...readTools(ctx.store, rec.reads), submit_page: submit };
  return ctx.pageRuns.run(() =>
    runStage(ctx, {
      name: rec.stageName,
      instructions: pageInstructions(),
      message,
      tools,
      maxSteps: PAGE_STEPS,
      headers: rec.headers,
      ...pageModelOf(ctx),
    }),
  );
}

async function writePage(
  ctx: BuildContext,
  topicId: string,
  onError: (category: string, retryAfter?: number) => void,
): Promise<'written' | 'failed' | StopReason> {
  const topic = ctx.store.topics.get(topicId);
  if (!topic || topic.status === 'dropped') return 'failed';
  const node = ctx.tree.node(topicId);
  const early = ctx.checkStop();
  if (early) return early;
  const m = pageMaterial(ctx, topic, node);
  const rec = new PageRecord(ctx, topicId, hasLivePage(ctx.tree, topicId));
  const submit = submitPageTool(ctx, m, rec);
  try {
    const traced = await tracePage(ctx, m, rec);
    if ('stop' in traced) return traced.stop;
    const r =
      traced.notes.length > 0
        ? await writeFromNotes(ctx, m, rec, traced.notes, traced.notTraced, submit)
        : await writeSingleRun(ctx, m, rec, submit);
    if (r.stop) {
      // The page was stored while this run was still going, so its steps were not yet in the stage records when it was recorded.
      if (rec.stored) rec.save();
      return r.stop;
    }
    if (rec.stored) {
      rec.save();
      return 'written';
    }
    // A topic whose old page is still stored stays stale; `failed` is for a topic with no page.
    ctx.store.topics.setTopicState(topicId, { status: node && node.status !== 'dropped' ? 'stale' : 'failed' });
    return 'failed';
  } catch (err) {
    const end = endOfRun(ctx, err);
    if (end) return end;
    // A page that was stored stays; a failure after it (the closing sentence) does not undo it.
    if (rec.stored) {
      rec.save();
      return 'written';
    }
    return failRun(ctx, err, '[notes] page writer', onError);
  }
}
