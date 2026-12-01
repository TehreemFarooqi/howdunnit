import type { z } from 'zod';
import { FUNCTIONALITY_NOTE_KIND } from '../../../brain/understand/map';
import type { FlowCode } from '../../../brain/understand/flow-code';
import { measureText, type PageMeasures } from '../../../brain/understand/page-measures';
import { plainLine, type BuiltPage, type RefIndex } from '../../../brain/understand/page-text';
import { savePageRun, type TraceRecord } from '../../../brain/understand/page-run';
import { handedOf, writtenFromOf, type PageRead } from '../../../brain/understand/page-reads';
import type { AgentTools } from '../../llm/ai-sdk';
import { fileIndexOf } from './stored-notes';
import { TEXT_PAGE_STEPS, WRITE_STEPS, endOfRun, failRun, runStage } from './context';
import { PAGE_ALREADY_STORED, STORE_STOPPED } from './messages';
import { readTools, recordingTools } from './run-tools';
import type { BuildContext, StopReason } from './types';

/** What one of the two text pages (settings, system) needs that the other does not. */
export interface TextPage<I> {
  /** The page's id in the notes. */
  id: 'settings' | 'system';
  /** The name of the run, as the stage records have it. */
  stage: string;
  instructions: string;
  /** The message of the run that hands the page in. Unused when `before` gives it. */
  message: string;
  /** The read tools the run that hands the page in keeps; all of them when absent. */
  readTools?: string[];
  /** The ranges of code in the starting material: with the files the writer read, what the page is written from (page-reads.ts). */
  handed: FlowCode['handed'];
  /** A run before the one that hands the page in (the settings page's trace). It gives that run's message and what it did, or a stop, or null when it found nothing to write the page from: the page is then not written. */
  before?: (
    record: (tools: AgentTools) => void,
  ) => Promise<{ stop: StopReason } | { message: string; trace: TraceRecord } | null>;
  tool: string;
  description: string;
  schema: z.ZodType<I>;
  build(input: I, index: RefIndex): BuiltPage;
  title: string;
  /** The note it is stored as: the kind and parent, and the ids of the pages it points to. */
  parent: string | null;
  related: string[];
  /** The length the page is aimed at, in characters: the lead and every section at its target. */
  targetChars: number;
  /** Counted in the build's report after the page is stored. */
  count(built: BuiltPage): void;
  /** Where a provider failure of the run is reported when the page is written beside others; absent, it goes to the build's shared error field. */
  onError?: (category: string, retryAfter?: number) => void;
}

/**
 * One agent run that hands in a text page through its tool, once: the app builds the text from the hand-in (page-text.ts), the redactor
 * then runs on the text exactly as it is stored, and the page goes into the notes. Nothing is sent back and nothing is cut. A source that
 * names no indexed file is counted and a fenced code block stays in the text. A stopped build stores nothing and returns the stop reason.
 */
export async function writeTextPage<I>(
  ctx: BuildContext,
  spec: TextPage<I>,
): Promise<'written' | 'failed' | StopReason> {
  const { store, tree } = ctx;
  const early = ctx.checkStop();
  if (early) return early;
  const { index } = fileIndexOf(store);
  let stored = false;
  const stoppedAnswer = { stored: false, problem: STORE_STOPPED };
  const startedAt = Date.now();
  // What the writer was handed and read, kept as the files the page is written from.
  const reads: PageRead[] = spec.handed.map(handedOf);
  let counts: { codeBlocks: number; unresolvedSources: number; measures: PageMeasures } | undefined;
  /** What the run before the hand-in did, when there was one. */
  let trace: TraceRecord | undefined;
  // The page's record (page-run.ts), written when the page is stored and again when the run has ended, so the seconds and steps are the run's whole.
  const recordRun = (final: boolean): void => {
    if (!counts) return;
    if (trace) {
      // A page with a trace run: the page's steps are those of both its runs, its seconds those from the start of the first.
      const mine = ctx.stages.filter((st) => st.name.startsWith(`${spec.id}:`));
      const traced = mine.filter((st) => st.name === `${spec.id}:trace`);
      savePageRun(store, spec.id, {
        ms: Date.now() - startedAt,
        steps: mine.reduce((n, st) => n + st.steps, 0),
        ...counts,
        trace: { ...trace, steps: traced.reduce((n, st) => n + st.steps, 0) },
      });
      return;
    }
    const ran = final ? [...ctx.stages].reverse().find((st) => st.name === spec.stage) : undefined;
    savePageRun(store, spec.id, { ms: ran?.ms ?? Date.now() - startedAt, steps: ran?.steps ?? 0, ...counts });
  };

  const submit = async (input: I): Promise<unknown> => {
    if (ctx.checkStop()) return stoppedAnswer;
    if (stored) return { stored: false, problem: PAGE_ALREADY_STORED };
    const built = spec.build(input, index);
    const [text, title] = await ctx.redact([built.text, spec.title]);
    if (ctx.checkStop()) return stoppedAnswer;
    tree.put(
      {
        id: spec.id,
        kind: spec.id === 'system' ? 'system' : FUNCTIONALITY_NOTE_KIND,
        parent: spec.parent,
        title: plainLine(title).slice(0, 120) || spec.title,
        text,
        links: built.links,
        history: [],
        related: spec.related,
        status: 'ok',
        model: ctx.llm.model,
      },
      Date.now(),
      { writtenFrom: writtenFromOf(reads) },
    );
    stored = true;
    counts = {
      codeBlocks: built.codeBlocks,
      unresolvedSources: built.unresolvedSources,
      measures: measureText(built.text, { chars: spec.targetChars }),
    };
    recordRun(false);
    spec.count(built);
    ctx.progress?.();
    return { stored: true, codeBlocks: built.codeBlocks, unresolvedSources: built.unresolvedSources };
  };

  const tools: AgentTools = readTools(store, reads, spec.readTools);
  tools[spec.tool] = {
    description: spec.description,
    inputSchema: spec.schema,
    strict: true,
    execute: submit as (i: unknown) => Promise<unknown>,
  };

  try {
    let message = spec.message;
    if (spec.before) {
      const first = await spec.before((t) => recordingTools(t, reads));
      if (first === null) return 'failed';
      if ('stop' in first) return first.stop;
      message = first.message;
      trace = first.trace;
    }
    const r = await ctx.pageRuns.run(() =>
      runStage(ctx, {
        name: spec.stage,
        instructions: spec.instructions,
        message,
        tools,
        maxSteps: spec.before ? WRITE_STEPS : TEXT_PAGE_STEPS,
      }),
    );
    if (r.stop) return r.stop;
    if (stored) recordRun(true);
    return stored ? 'written' : 'failed';
  } catch (err) {
    const end = endOfRun(ctx, err);
    if (end) return end;
    // A page that was stored stays; a failure after it (the closing sentence) does not undo it.
    if (stored) {
      recordRun(true);
      return 'written';
    }
    return failRun(ctx, err, `[notes] ${spec.id} page writer`, spec.onError);
  }
}
