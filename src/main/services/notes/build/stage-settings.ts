import { systemPictureOf } from '../../../brain/understand/map';
import { MAX_NOTES, NoteBook, renderNotes } from '../../../brain/understand/page-notes';
import { buildSettingsPage, settingsInput, targetSettingsChars } from '../../../brain/understand/settings-page';
import { settingsCode } from '../../../brain/understand/flow-code';
import { settingsDependencyTable } from '../../../brain/understand/dependencies';
import {
  settingsMessage,
  settingsTraceInstructions,
  settingsWriteInstructions,
} from '../../../brain/understand/prompts';
import { understandTools } from '../../../brain/understand/tools';
import type { AgentTools } from '../../llm/ai-sdk';
import { fileIndexOf, liveMap } from './stored-notes';
import { TRACE_STEPS, runStage } from './context';
import { noteTools } from './run-tools';
import { writeTextPage } from './text-page';
import type { BuildContext, PageOutcome, StopReason } from './types';

/** The title of the settings page. */
const SETTINGS_TITLE = 'Settings and shared ways of working';

/**
 * Writes the settings page (id `settings`, a page of the notes like a functionality page, under the system page) in two runs, as a
 * functionality page is. The tracing run is given the picture, the map, the dependency table and the files the map named as defining
 * settings, in full up to CODE_CHARS; it finds with the tools where the code reads each setting and takes trace notes. A fresh run is given the
 * same material and the trace notes in full and hands the page in, with read_range for a detail a trace note leaves open. The page is written from
 * the code and never from an earlier page. It has no "Why it is this way" section. Returns `failed` without a run when the map named no
 * settings file the index holds. A trace that took no trace note is followed by the writing run all the same, which is told so. A
 * tracing run that fails ends the page as an error, as a functionality page's does.
 */
export async function writeSettingsPage(ctx: BuildContext): Promise<'written' | 'failed' | StopReason> {
  const run = await writeSettingsPageRun(ctx);
  if (run.result === 'error') {
    ctx.errorCategory = run.category;
    ctx.errorRetryAfterMs = run.retryAfterMs;
  }
  return run.result;
}

/** `writeSettingsPage` for a run beside topic pages: the failure category comes back with the run's own result, not through the build's shared field. */
export async function writeSettingsPageRun(ctx: BuildContext): Promise<PageOutcome> {
  let category: string | undefined;
  let after: number | undefined;
  const result = await writeSettings(ctx, (c, ms) => {
    category = c;
    after = ms;
  });
  return category === undefined
    ? { result }
    : { result, category, ...(after !== undefined ? { retryAfterMs: after } : {}) };
}

async function writeSettings(
  ctx: BuildContext,
  onError: (category: string, retryAfter?: number) => void,
): Promise<'written' | 'failed' | StopReason> {
  const { store } = ctx;
  const given = settingsCode(store);
  if (given.handed.length === 0) return 'failed';
  const material = {
    projectName: ctx.projectName,
    picture: systemPictureOf(store),
    dependencies: settingsDependencyTable(store),
    map: liveMap(store),
    code: given.text,
  };
  const { fileLines } = fileIndexOf(store);
  return writeTextPage(ctx, {
    id: 'settings',
    stage: 'settings:write',
    instructions: settingsWriteInstructions(),
    message: '',
    readTools: ['read_range'],
    handed: given.handed,
    before: async (record) => {
      const notebook = new NoteBook(MAX_NOTES, (rel) => fileLines.get(rel));
      const tools: AgentTools = { ...understandTools(store).tools, ...noteTools(notebook, 'settings') };
      record(tools);
      const r = await ctx.pageRuns.run(() =>
        runStage(ctx, {
          name: 'settings:trace',
          instructions: settingsTraceInstructions({ steps: TRACE_STEPS, notes: MAX_NOTES }),
          message: settingsMessage({ ...material, phase: 'trace' }),
          tools,
          maxSteps: TRACE_STEPS,
        }),
      );
      if (r.stop) return { stop: r.stop };
      // A trace that took no note is still followed by the writing run, which is told so and works from the starting material.
      const text = renderNotes(notebook.notes);
      return {
        message: settingsMessage({ ...material, notes: text }),
        trace: { notes: notebook.notes.length, runs: 1, steps: 0, singleRun: false, text },
      };
    },
    tool: 'submit_settings',
    description:
      'Hand in the finished settings page once: { lead, settings, invariants, conventions, sources }. The lead, invariants and conventions are required plain text and settings is a list with one entry per setting ({ name, text, sources }), each shown to readers exactly as written. The reply says that the page was stored.',
    schema: settingsInput,
    build: buildSettingsPage,
    onError,
    targetChars: targetSettingsChars(),
    title: SETTINGS_TITLE,
    parent: 'system',
    related: [],
    count: (b) => {
      ctx.pageLosses.codeBlocks += b.codeBlocks;
      ctx.pageLosses.unresolvedSources += b.unresolvedSources;
    },
  });
}
