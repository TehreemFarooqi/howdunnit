import type { Store } from '../../../brain/index/store';
import {
  attachDecisions,
  splitChildrenOf,
  coverage,
  MAX_MAP_DROPPED,
  MAX_SETTINGS_FILES,
  settingsFilesOf,
  SETTINGS_FILES_KEY,
  SYSTEM_PICTURE_KEY,
  systemPictureOf,
  validateMap,
  mapInput,
  type RawMap,
} from '../../../brain/understand/map';
import type { MapDigest } from '../../../brain/understand/map-digest';
import { PLANNER_INSTRUCTIONS, plannerMessage } from '../../../brain/understand/prompts';
import { understandTools } from '../../../brain/understand/tools';
import { endOfRun, failRun, runStage, retryTemporary } from './context';
import { MAP_ALREADY_HANDED_IN, STORE_STOPPED } from './messages';
import { readMap } from './stored-notes';
import type { BuildRun } from './build-run';
import type { BuildContext, StopReason } from './types';

const PLANNER_STEPS = 40;

const readJsonList = (store: Store, key: string): string[] => {
  try {
    const v = JSON.parse(store.meta.get(key) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** The titles, summaries, aliases and starting names of a submitted map through the full redaction. Redaction comes first: clipping a secret in half would leave a part no pattern recognises. */
async function redactRaw(ctx: BuildContext, raw: RawMap): Promise<RawMap> {
  const texts: string[] = [raw.systemPicture];
  for (const t of raw.topics) {
    texts.push(t.title, t.summary, ...(t.aliases ?? []));
    for (const f of t.files) texts.push(...(f.starts ?? []));
  }
  const out = await ctx.redact(texts);
  if (out.length !== texts.length) throw new Error('redaction changed the number of texts');
  let at = 1;
  return {
    ...raw,
    systemPicture: out[0],
    topics: raw.topics.map((t) => {
      const title = out[at++];
      const summary = out[at++];
      const aliases = (t.aliases ?? []).map(() => out[at++]);
      const files = t.files.map((f) => (f.starts === undefined ? f : { ...f, starts: f.starts.map(() => out[at++]) }));
      return { ...t, title, summary, aliases, files };
    }),
  };
}

/**
 * What the stored map says about this build, without changing anything: the topics that stay, whether a map of functionalities already
 * exists (so only new important files are planned) and those new files.
 */
function mapState(
  store: Store,
  digest: MapDigest,
  present: Set<string>,
): { live: ReturnType<Store['topics']['all']>; update: boolean; newFiles: string[] } {
  const live = store.topics.all().filter((t) => {
    if (t.status === 'dropped') return false;
    const files = store.topics.topicFiles(t.id);
    return !(files.length > 0 && files.every((f) => !present.has(f.rel)));
  });
  const update = live.length > 0;
  let newFiles: string[] = [];
  if (update) {
    const seen = new Set(readJsonList(store, 'map-seen'));
    const claimed = new Set(live.flatMap((t) => store.topics.topicFiles(t.id).map((f) => f.rel)));
    newFiles = digest.important.filter((rel) => !seen.has(rel) && !claimed.has(rel));
  }
  return { live, update, newFiles };
}

/**
 * The important files the planner has not looked at yet: none while there is no map (the first build is the user's to start). A file
 * the planner was offered is in `map-seen` whether or not it was given a functionality, so it is not reported again. This is the build's
 * own rule for calling the planner, so a build started because of these files always ends the reason for it.
 */
export function newImportantFiles(store: Store, digest: MapDigest): string[] {
  return mapState(store, digest, new Set(store.fileTable.fileIndexRows().map((r) => r.rel))).newFiles;
}

/** True when the stored map already covers every important file, so the planner is not called and the build does not start over at the map. */
export function mapIsCurrent(store: Store, digest: MapDigest): boolean {
  const present = new Set(store.fileTable.fileIndexRows().map((r) => r.rel));
  const s = mapState(store, digest, present);
  return s.update && s.newFiles.length === 0;
}

/**
 * The planner: one agent run that reads the digest and the code and hands in the map through submit_map, once. Every valid entry
 * is stored and each invalid one is left out and counted with its reason (`ctx.mapDropped`); nothing is sent back to the model. A
 * first map with no valid functionality ends the run as `failed`. When a map already exists the planner is called only for the
 * important files that appeared since, its entries are added to the map, and existing functionalities are never removed; whatever
 * it leaves out is placed by file ownership, so an update never fails.
 */
export async function planMap(ctx: BuildContext, digest: MapDigest): Promise<'stored' | 'failed' | StopReason> {
  const { store } = ctx;
  const rows = store.fileTable.fileIndexRows();
  const present = new Set(rows.map((r) => r.rel));
  const lower = new Map(rows.map((r) => [r.rel.toLowerCase(), r.rel] as const));
  const lookup = (rel: string): string | undefined => {
    const p = rel
      .replaceAll('\\', '/')
      .replace(/^(\.\/)+/, '')
      .trim();
    return present.has(p) ? p : lower.get(p.toLowerCase());
  };

  // A topic whose files have all left the index is dropped; the rest of the map stays.
  for (const t of store.topics.all()) {
    if (t.status === 'dropped') continue;
    const files = store.topics.topicFiles(t.id);
    if (files.length > 0 && files.every((f) => !present.has(f.rel)))
      store.topics.setTopicState(t.id, { status: 'dropped' });
  }
  const { live, update, newFiles } = mapState(store, digest, present);
  if (update && newFiles.length === 0) return 'stored';

  let handedIn = false;
  let mapStored = false;
  const stoppedAnswer = { stored: false, problem: STORE_STOPPED };

  const markSeen = (): void =>
    store.meta.set('map-seen', JSON.stringify([...new Set([...readJsonList(store, 'map-seen'), ...newFiles])]));

  const submitMap = async (input: RawMap): Promise<unknown> => {
    if (ctx.checkStop()) return stoppedAnswer;
    if (handedIn) return { stored: false, problem: MAP_ALREADY_HANDED_IN };
    handedIn = true;

    const candidate = await redactRaw(ctx, input);
    const v = validateMap(
      candidate,
      { hasFile: (rel) => present.has(rel), realRel: lookup },
      { known: new Set(update ? live.map((t) => t.id) : []), derived: splitChildrenOf(store) },
    );
    ctx.mapDropped.push(...v.dropped.slice(0, MAX_MAP_DROPPED - ctx.mapDropped.length));
    // An update looked at the files it was offered, whatever came of the hand-in: they are not offered again on every build.
    if (update) markSeen();
    const reply = { functionalities: v.topics.length, dropped: v.dropped.slice(0, MAX_MAP_DROPPED), notes: v.notes };
    if (v.topics.length === 0) return { stored: false, ...reply };
    if (ctx.checkStop()) return stoppedAnswer;
    // The existing map, its dropped topics included, is kept as it is; replaceMap keeps the state of every id that survives.
    const current = update ? readMap(store) : { topics: [], files: [], edges: [] };
    store.topics.replaceMap(
      [...current.topics, ...v.topics],
      [...current.files, ...v.files],
      [...current.edges, ...v.edges],
    );
    mapStored = true;
    // The picture of the system is stored with the first map. An update keeps the stored one unless it hands in a new one that says something.
    if (v.systemPicture !== '') store.meta.set(SYSTEM_PICTURE_KEY, v.systemPicture);
    if (v.settingsFiles.length > 0) {
      const named = [...new Set([...settingsFilesOf(store), ...v.settingsFiles])].slice(0, MAX_SETTINGS_FILES);
      store.meta.set(SETTINGS_FILES_KEY, JSON.stringify(named));
    }
    store.meta.set('map-seen', JSON.stringify(digest.important));
    attachDecisions(store);
    store.meta.set('map-coverage', JSON.stringify(coverage(digest.important, readMap(store).files)));
    return { stored: true, ...reply };
  };

  const tools = {
    ...understandTools(store).tools,
    submit_map: {
      description:
        'Hand in the whole map, once: { systemPicture, topics: [{ id, title, summary, importance, files: [{ path, role, starts? }], parent?, aliases?, related?, dependsOn? }], settingsFiles?: [path] }. The systemPicture is one paragraph on what the whole system is for and how its functionalities fit together, in the order things happen. The reply says what was stored and what was left out, and why.',
      inputSchema: mapInput,
      execute: submitMap,
    },
  };

  const message = plannerMessage({
    projectName: ctx.projectName,
    digest: update ? '' : digest.text,
    ...(update
      ? {
          existing: live.map((t) => ({ id: t.id, title: t.title, summary: t.summary })),
          newFiles,
          systemPicture: systemPictureOf(store),
        }
      : {}),
  });
  try {
    const r = await runStage(ctx, {
      name: 'planner',
      instructions: PLANNER_INSTRUCTIONS,
      message,
      tools,
      maxSteps: PLANNER_STEPS,
    });
    if (r.stop) return r.stop;
    // An update that ran to its end looked at every file it was offered, with a hand-in or without one: a planner that chose
    // none of them must not be asked again on every catch-up. A stop or a failure returned above, so those files are offered again.
    if (update) markSeen();
    return mapStored || update ? 'stored' : 'failed';
  } catch (err) {
    return endOfRun(ctx, err) ?? failRun(ctx, err, '[map] planner');
  }
}

/** Stage 1 of a whole build: a map that is current is shown done at once with no call; otherwise the planner runs under the retry rules. */
export async function runMapStage(run: BuildRun, digest: MapDigest): Promise<'stored' | 'failed' | StopReason> {
  const ctx = run.ctx!;
  // A map that is already stored needs no call: its row is done at once, with no time, instead of running and looking like a start over.
  if (mapIsCurrent(ctx.store, digest)) {
    run.rows.skip('map');
    ctx.progress?.();
  } else run.enter('map');
  return retryTemporary(ctx, () => planMap(ctx, digest));
}
