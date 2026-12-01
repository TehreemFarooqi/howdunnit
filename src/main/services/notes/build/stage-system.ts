import type { Store } from '../../../brain/index/store';
import { summaryOf } from '../../../brain/understand/pages';
import { systemPictureOf } from '../../../brain/understand/map';
import { callEntryPoints, renderEntryPoints } from '../../../brain/understand/entry-points';
import { systemCode } from '../../../brain/understand/flow-code';
import { buildSystemPage, systemInput, targetSystemChars } from '../../../brain/understand/system-page';
import { systemInstructions, systemMessage } from '../../../brain/understand/prompts';
import { controlToSpace } from '../../../brain/model/text';
import { clearStaleReasons } from '../../../brain/understand/refresh';
import { live, readMap, systemPagePending } from './stored-notes';
import type { BuildRun } from './build-run';
import { SYSTEM_FINAL_KEY, retryTemporary } from './context';
import { writeTextPage } from './text-page';
import type { BuildContext, StopReason } from './types';

/** The links of the map between the given functionalities, as plain lines: each link once, from the functionality that declared it. */
function linksOf(store: Store, ids: string[]): string[] {
  const inMap = new Set(ids);
  const title = (id: string): string => controlToSpace(store.topics.get(id)?.title ?? '').trim() || id;
  const out: string[] = [];
  for (const e of readMap(store).edges) {
    if (!inMap.has(e.src) || !inMap.has(e.dst)) continue;
    out.push(`${title(e.src)} ${e.kind === 'depends-on' ? 'depends on' : 'is related to'} ${title(e.dst)}`);
  }
  return out.sort();
}

/**
 * Writes the system page (id `system`, the page every answer starts from) after the functionality pages and the settings page. The writer
 * is given the lead of every page, the map, and the code of the build, deployment and starting-point files; it reads more with the
 * tools. It hands the page in once as prose (system-page.ts). The old system page, when there is one, is given as the old text. `related` lists every functionality that has a page, and the settings page when there is one.
 */
export async function writeSystemPage(ctx: BuildContext): Promise<'written' | 'failed' | StopReason> {
  const { store, tree } = ctx;
  const topics = live(store);
  if (topics.length === 0) return 'failed';
  const settings = tree.node('settings');
  const old = tree.node('system');
  const written = topics.filter((t) => tree.node(t.id) !== undefined).map((t) => t.id);
  const ranked = [...topics].sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id));
  const starts = callEntryPoints(store);
  const code = systemCode(store);
  return writeTextPage(ctx, {
    id: 'system',
    handed: code.handed,
    stage: 'system:final',
    instructions: systemInstructions(),
    message: systemMessage({
      projectName: ctx.projectName,
      picture: systemPictureOf(store),
      links: linksOf(
        store,
        topics.map((t) => t.id),
      ),
      map: ranked.map((t) => ({
        id: t.id,
        title: t.title,
        summary: t.summary,
        importance: t.importance,
        parent: t.parent,
      })),
      ...(settings ? { settingsLead: summaryOf(settings.text) } : {}),
      code: code.text,
      ...(starts.length > 0 ? { starts: renderEntryPoints(starts) } : {}),
      oldText: old?.text ?? null,
    }),
    tool: 'submit_system',
    description:
      'Hand in the finished system page once: { lead, purpose, flow, parts, boundaries, running, sources }. Every section is required plain text, shown to readers exactly as written. The reply says that the page was stored.',
    schema: systemInput,
    build: buildSystemPage,
    targetChars: targetSystemChars(),
    title: ctx.projectName,
    parent: null,
    related: [...written, ...(settings ? ['settings'] : [])],
    count: (b) => {
      ctx.pageLosses.codeBlocks += b.codeBlocks;
      ctx.pageLosses.systemUnresolved += b.unresolvedSources;
    },
  });
}

/**
 * Stage 4: the system page, written once from what is already stored: the leads of the pages (the settings page's included) and the code
 * of the build, deployment and starting-point files. It is written when it is missing or a page was written since it was. A stop, or null. Sets `run.systemFailed`.
 */
export async function runSystemStage(run: BuildRun): Promise<StopReason | null> {
  const bc = run.ctx!;
  const { store } = run;
  if (systemPagePending(store)) {
    run.enter('system');
    const r = await retryTemporary(bc, () => writeSystemPage(bc));
    if (r === 'written') {
      run.markWritten('system');
      store.meta.set(SYSTEM_FINAL_KEY, '1');
      clearStaleReasons(store, 'system');
      run.markReady();
    } else if (r === 'failed') {
      run.systemFailed = true;
      // A failed system page gets no row: it is not shown as done.
      run.rows.remove('system');
    } else return r;
    run.progress();
  }
  return null;
}
