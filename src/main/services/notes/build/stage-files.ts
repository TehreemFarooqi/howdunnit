import { Slicer } from '../../../brain/lookup/slicer';
import type { Embedder } from '../../../brain/embed/embedder';
import { textHash } from '../../../brain/index/store';
import { errorTag } from '../../../brain/model/errors';
import { guidePassageTexts } from '../../../brain/lookup/load';
import type { Entry } from '../../../brain/model/entry';
import { pieceText } from '../../../brain/model/piece';
import type { Fact } from '../../../brain/model/fact';
import {
  BATCH_CHARS,
  batching,
  splitBatch,
  type Batch,
  type BatchFile,
} from '../../../brain/understand/sentences/batches';
import { SENTENCES_INSTRUCTIONS } from '../../../brain/understand/sentences/prompt';
import { isReadable, readReply, type Place } from '../../../brain/understand/sentences/read-reply';
import { extractModelFor } from '../../../../shared/models';
import { endOfRun, failRun, replyBegan, runStage } from './context';
import { runPool, type PoolJob } from './pool';
import { CallLimit } from '../../temporary';
import type { BuildContext, PageOutcome, StopReason } from './types';

// Going through every file: a small model writes, for each place that decides something, one sentence and the questions that
// end there. A batch that cannot be had is asked again file by file, and a file that fails alone is left out and put on
// record, unless the fault may not be the file's: it was refused with no reason and no reply of the run could be used, or so
// many files failed alone since the last usable reply that nothing new was started. A file is done when every part of it was
// read or left out; what is not done is asked again by the next preparation or catch-up, and only files whose content changed
// since they were done are sent at all.

const FACT_SLICE = 5_000;

/** Lets everything else that waits run: what is read of a large project is read bit by bit. */
export const breathe = (): Promise<void> => new Promise((done) => setImmediate(done));

/** The facts `keep` takes, read in slices: a large project has hundreds of thousands. */
export async function allFacts(ctx: BuildContext, keep: (fact: Fact) => boolean = () => true): Promise<Fact[]> {
  const out: Fact[] = [];
  for (let after = 0; ;) {
    const slice = ctx.store.facts.slice(after, FACT_SLICE);
    if (!slice.facts.length) return out;
    for (const fact of slice.facts) if (keep(fact)) out.push(fact);
    after = slice.last;
    await breathe();
  }
}

/** Batches read side by side. */
export const FILE_CALLS = 8;
/** What one batch may write; the longest reply measured had 35,300 tokens, and a denser project must not be cut. */
const OUTPUT_TOKENS = 48_000;
/** A reply that cannot be kept is asked for once more. */
const ASKS = 2;
/** The failures of a call that can be about what it held, not about the key, the model or the plan. */
const OF_THE_BATCH: ReadonlySet<string> = new Set(['declined', 'too large', 'request refused']);
/** The index keeps which model last gave a usable reply about the files of this project. */
const USABLE_KEY = 'files-model-usable';
/** The files of the runs that ended closed, each with the hash of its content then, until a run ends well. */
const FAILED_KEY = 'files-failed';
/**
 * Different files that failed alone, with no reply of the run that could be used: the fault is then taken to be in every
 * request or in the model. A file the provider declined is not counted: it said that this is about the content.
 */
const FAILED_FILES = 3;

interface FileJob extends PoolJob {
  batch: Batch;
  places: Place[];
  /** Why the batch could not be had. */
  fault?: string;
}

/** What the calls of one run have shown so far. */
interface Seen {
  /** Some reply was kept, so requests go through and the model's replies can be used. */
  usable: boolean;
  /** The model, as the index keeps it once it has given a usable reply. */
  model: string;
  /** It gave one in an earlier run or in this one. */
  proven: boolean;
  /** The files that failed alone for a fault that may not be theirs. */
  failed: Set<string>;
}

/** How many files are put together before others get their turn. */
const PASS_FILES = 200;

/** The product files whose content no sentence was written for, as the index stores them: redacted. */
async function unread(ctx: BuildContext): Promise<Array<BatchFile & { hash: string }>> {
  const { store } = ctx;
  const read = store.entries.fileHashes();
  const out: Array<BatchFile & { hash: string }> = [];
  for (const [i, { rel, hash }] of store.fileTable.contentHashes().entries()) {
    if (i % PASS_FILES === 0) await breathe();
    if (hash === read.get(rel)) continue;
    let kind: BatchFile['kind'] | undefined;
    const lines: string[] = [];
    for (const piece of store.pieces.ofFile(rel)) {
      if (piece.kind === 'test') continue;
      kind ??= piece.kind;
      piece.text.split('\n').forEach((line, at) => (lines[piece.l0 - 1 + at] = line));
    }
    if (kind) out.push({ rel, kind, text: Array.from(lines, (line) => line ?? '').join('\n'), hash });
  }
  return out;
}

/**
 * A file that is still indexed but gives no pieces now (it grew past the size read whole, or turned out to be a schema) is
 * never sent again: the sentences about what it said before go, and it counts as read at its present content.
 */
function dropSentencesWithoutText({ store }: BuildContext): void {
  const read = store.entries.fileHashes();
  const changed = store.fileTable
    .contentHashes()
    .filter((f) => read.has(f.rel) && read.get(f.rel) !== f.hash && store.pieces.ofFile(f.rel).length === 0);
  if (changed.length > 0) store.entries.put(changed, []);
}

/** The names nothing uses, which programs found (understand/facts), as entries with the question each would be asked for. */
async function programEntries(ctx: BuildContext): Promise<Entry[]> {
  const unused = await allFacts(ctx, (fact) => fact.kind === 'unused');
  return unused.flatMap((fact) => {
    if (fact.name === undefined) return [];
    const words = fact.name
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_.]+/g, ' ')
      .toLowerCase()
      .trim();
    const asks =
      fact.what === 'setting'
        ? `Does setting ${words} have any effect, or is that option never used?`
        : `Is ${words} used anywhere?`;
    return [{ rel: fact.rel, l0: fact.line, l1: fact.line, says: fact.text, asks: [asks], how: 'program' as const }];
  });
}

/** What the model wrote, with any secret it repeated or made up taken out. */
async function redacted(ctx: BuildContext, places: Place[]): Promise<Place[]> {
  const texts = await ctx.redact(places.flatMap((p) => [p.says, ...p.asks]));
  let at = 0;
  return places.map((p) => ({ ...p, says: texts[at++], asks: p.asks.map(() => texts[at++]) }));
}

/**
 * One batch: asked, and asked once more when the reply cannot be kept. Two whole replies with no place and no row say that
 * there is nothing to say, which is believed of a small batch only: the last of a run, or a catch-up's. 'failed' means this
 * batch could not be had; any other failure ends the stage.
 */
async function readBatch(ctx: BuildContext, model: string, job: FileJob, seen: Seen): Promise<PageOutcome> {
  try {
    let nothing = true;
    for (let ask = 0; ask < ASKS; ask++) {
      const run = await runStage(ctx, {
        name: 'files',
        instructions: SENTENCES_INSTRUCTIONS,
        message: job.batch.text,
        model,
        maxOutputTokens: OUTPUT_TOKENS,
        stream: true,
        cache: false, // every batch differs, so a cache write would never be read
      });
      // The stop rules are asked again for every reply before anything of it is kept: the agreement may be gone by now.
      const stopped = run.stop ?? ctx.checkStop();
      if (stopped) return { result: stopped };
      const text = run.text ?? '';
      const reply = readReply(text, job.batch);
      if (!run.cutShort && isReadable(reply)) {
        seen.usable = seen.proven = true;
        seen.failed.clear();
        ctx.store.meta.set(USABLE_KEY, seen.model);
        job.places = await redacted(ctx, reply.places);
        return { result: ctx.checkStop() ?? 'written' };
      }
      // A line with a bar is a row that could not be read; any other line is a remark.
      nothing &&= !run.cutShort && reply.places.length === 0 && !text.includes('|');
    }
    if (nothing && Buffer.byteLength(job.batch.text) < BATCH_CHARS / 2) return { result: 'written' };
    job.fault = 'unreadable';
    return { result: 'failed' };
  } catch (err) {
    const end = endOfRun(ctx, err);
    if (end) return { result: end };
    let failed = { category: '', retryAfterMs: undefined as number | undefined };
    failRun(ctx, err, '[notes] reading files', (category, retryAfterMs) => {
      failed = { category, retryAfterMs };
    });
    if (!OF_THE_BATCH.has(failed.category)) return { result: 'error', ...failed, replyBegan: replyBegan(err) };
    job.fault = failed.category;
    return { result: 'failed' };
  }
}

/** How the texts of the files, and of the guide, are turned into vectors on the laptop's own model. */
export interface FileVectors {
  /**
   * The model, or null when it cannot be loaded. No vector is made then, nor after one could not be made, and a file is done
   * with its sentences.
   */
  embedder(): Promise<Embedder | null>;
  /** Settles when no note is written any more: the vectors of the guide's passages are made then. */
  guide: Promise<unknown>;
}

/** How many vectors are stored at once; the stop rules are asked before each such group. */
const VECTOR_GROUP = 16;

interface Text {
  hash: string;
  text: string;
}

/** What of one file is looked up by meaning: its pieces outside tests, and the sentences and questions about them. */
function textsOf({ store }: BuildContext, rel: string): Text[] {
  const pieces = store.pieces
    .ofFile(rel)
    .flatMap((p) => (p.kind === 'test' ? [] : [{ hash: p.hash, text: pieceText(rel, p) }]));
  const said = store.entries.ofFile(rel).flatMap((e) => [e.says, ...e.asks].filter((t) => t !== ''));
  return [...pieces, ...said.map((text) => ({ hash: textHash(text), text }))];
}

/**
 * Makes the vectors these texts do not have yet. 'stopped' when the build stopped before the last of them, 'no-model' when
 * the model failed to make one: it is then as if it could not be loaded.
 */
async function embed(
  ctx: BuildContext,
  embedder: Embedder,
  texts: readonly Text[],
): Promise<'made' | 'stopped' | 'no-model'> {
  const { textVectors } = ctx.store;
  const missing = new Set(
    textVectors.missing(
      embedder.model,
      texts.map((t) => t.hash),
    ),
  );
  const todo = new Map(texts.filter((t) => missing.has(t.hash)).map((t) => [t.hash, t.text] as const));
  const rows: Array<{ hash: string; vec: Float32Array }> = [];
  for (const [hash, text] of todo) {
    if (rows.length === 0 && ctx.checkStop()) return 'stopped';
    let vec: Float32Array;
    try {
      vec = await embedder.embed(text, 'passage');
    } catch (err) {
      console.error(`[notes] making vectors failed: ${errorTag(err)}`);
      textVectors.put(embedder.model, rows);
      return 'no-model';
    }
    rows.push({ hash, vec });
    if (rows.length === VECTOR_GROUP) textVectors.put(embedder.model, rows.splice(0));
  }
  textVectors.put(embedder.model, rows);
  return 'made';
}

/** The files with a text that has no vector yet. */
async function withoutVectors(ctx: BuildContext, model: string): Promise<string[]> {
  const out: string[] = [];
  const slicer = new Slicer();
  for (const { rel } of ctx.store.fileTable.contentHashes()) {
    await slicer.pause();
    const hashes = textsOf(ctx, rel).map((t) => t.hash);
    if (ctx.store.textVectors.missing(model, hashes).length > 0) out.push(rel);
  }
  return out;
}

/** Whether a piece, a sentence or one of the guide's passages has no vector yet. */
async function vectorMissing(ctx: BuildContext, model: string): Promise<boolean> {
  const passages = guidePassageTexts(ctx.store).map(textHash);
  if (ctx.store.textVectors.missing(model, passages).length > 0) return true;
  return (await withoutVectors(ctx, model)).length > 0;
}

/**
 * Writes the sentences of every file that has none for its present content, on the model that reads the history (the notes
 * model where a provider has no small one), and beside that makes the vectors: first of the files whose sentences are in,
 * then of the other pieces, then of the guide's passages. `onProgress` counts the files that had something to do; one is done
 * when its sentences and its vectors are in. `unread` is how many are still without sentences, and `vectorsStopped` says
 * that the build stopped with a vector still to make, of the guide's passages too; without a model that is never so.
 */
export async function readFiles(
  ctx: BuildContext,
  onProgress?: (done: number, total: number) => void,
  vectors?: FileVectors,
  /** Told the number of files with something to do, once it is known and there are any. */
  started?: (total: number) => void,
): Promise<{ stop: StopReason | null; fatal?: unknown; unread: number; vectorsStopped: boolean }> {
  const { store, llm } = ctx;
  store.entries.replaceProgram(await programEntries(ctx));
  dropSentencesWithoutText(ctx);
  const files = await unread(ctx);
  const hashes = new Map(files.map((f) => [f.rel, f.hash]));
  const steps = batching(files);
  let step = steps.next();
  for (; !step.done; step = steps.next()) await breathe();
  const { batches, passed } = step.value;
  // Asked for also after a stop: only the model can say whether a vector is missing.
  const embedder = vectors ? await vectors.embedder().catch(() => null) : null;
  const unvectored = embedder ? await withoutVectors(ctx, embedder.model) : [];
  /** The files with something to do, and of those the ones whose sentences and whose vectors are still to come. */
  const counted = new Set([...files.map((f) => f.rel), ...unvectored]);
  const sentencesDue = new Set(files.map((f) => f.rel));
  const vectorsDue = new Set(embedder ? counted : []);
  const total = counted.size;
  if (total > 0) started?.(total);
  let done = 0;
  const report = (rels: readonly string[]): void => {
    const finished = rels.filter((rel) => !sentencesDue.has(rel) && !vectorsDue.has(rel) && counted.delete(rel));
    if (finished.length === 0) return;
    done += finished.length;
    onProgress?.(done, total);
  };
  /** Files whose sentences are in come before those whose pieces alone can be done. */
  const first = unvectored.filter((rel) => !sentencesDue.has(rel));
  const later = unvectored.filter((rel) => sentencesDue.has(rel));
  /** False once the model has failed: the files that waited for vectors are done with their sentences. */
  let modelWorks = true;
  const giveUp = (): void => {
    modelWorks = false;
    const held = [...vectorsDue];
    vectorsDue.clear();
    report(held);
  };
  let sentencesEnded = false;
  let wake = (): void => {};
  const makeVectors = async (): Promise<void> => {
    if (!embedder) return;
    for (;;) {
      if (ctx.checkStop()) return;
      const whole = first.shift();
      const rel = whole ?? later.shift();
      if (rel !== undefined) {
        const made = await embed(ctx, embedder, textsOf(ctx, rel));
        if (made === 'no-model') giveUp();
        if (made !== 'made') return;
        if (whole !== undefined) {
          vectorsDue.delete(whole);
          report([whole]);
        }
        await breathe();
      } else if (sentencesEnded) break;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
    if (ctx.checkStop()) return;
    await vectors!.guide.catch(() => {});
    if (ctx.checkStop()) return;
    const passages = guidePassageTexts(store).map((text) => ({ hash: textHash(text), text }));
    if ((await embed(ctx, embedder, passages)) === 'no-model') giveUp();
  };
  /** Each file's parts still to be read, the entries of the parts that were, and whether one was left out. */
  const parts = new Map<string, { left: number; entries: Entry[]; leftOut?: true }>();
  for (const batch of batches)
    for (const rel of new Set(batch.files)) {
      const part = parts.get(rel) ?? { left: 0, entries: [] };
      part.left++;
      parts.set(rel, part);
    }
  const keep = (rels: readonly string[]): void => {
    if (rels.length === 0) return;
    const stored = store.atomically(() => {
      // Writes nothing but the stamp: the transaction holds the write lock before it looks, so no sync comes in between.
      store.entries.put([], []);
      // A file that changed or went while its batch was out keeps no sentence: nothing would ever remove it. Asked of the
      // batch's own paths only: the whole table of a large project holds the main process.
      const still = rels.filter(
        (rel) => store.lookup.holds(rel) && (store.files.fileHash(rel) ?? '') === hashes.get(rel),
      );
      store.entries.put(
        still.map((rel) => ({ rel, hash: hashes.get(rel)! })),
        still.flatMap((rel) => parts.get(rel)?.entries ?? []),
      );
      store.entries.leaveOut(
        still.filter((rel) => parts.get(rel)?.leftOut).map((rel) => ({ rel, hash: hashes.get(rel)! })),
      );
      return still;
    });
    for (const rel of stored) sentencesDue.delete(rel);
    if (embedder && modelWorks) {
      for (const rel of stored) vectorsDue.add(rel);
      // One by one: more names than a call takes as arguments would end it with an error.
      for (const rel of stored) first.push(rel);
      wake();
    }
    report(stored);
  };
  /** A batch is done with: what was written about its files is kept, or they are left out. */
  const settle = (job: FileJob, leftOut: boolean): void => {
    const whole: string[] = [];
    for (const rel of new Set(job.batch.files)) {
      const part = parts.get(rel)!;
      if (leftOut) part.leftOut = true;
      part.entries.push(...job.places.filter((p) => p.rel === rel).map((p) => ({ ...p, how: 'model' as const })));
      if (--part.left === 0) whole.push(rel);
    }
    keep(whole);
  };
  // Files that only lack vectors are not asked about; an error of this side ends the build like one of the other.
  const made = makeVectors().then(
    () => undefined,
    (err: unknown) => {
      ctx.stopWith('error');
      return { err };
    },
  );
  // Whatever is thrown from here on, the side that makes vectors is told that no more sentences come, and waited for.
  let failed: Awaited<typeof made>;
  let pool: Awaited<ReturnType<typeof runPool>>;
  let stop: StopReason | null;
  try {
    // What is passed over has been gone through, with nothing to say about it.
    keep(passed);
    const model = extractModelFor(llm.provider, llm.model) ?? llm.model;
    const used = `${llm.provider} ${model}`;
    const seen: Seen = {
      usable: false,
      model: used,
      proven: store.meta.get(USABLE_KEY) === used,
      failed: new Set(),
    };
    const concurrency = new CallLimit(FILE_CALLS);
    /** The files of the batches that could not be had, one to a batch. */
    const alone: Batch[] = [];
    /** Batches of one file that failed: left out, or not, once the run shows how it ends. */
    const held: FileJob[] = [];
    // A model that has given a usable reply may fail a full set of calls in a row before it is taken for a bad hour.
    const closed = (): boolean => seen.failed.size >= (seen.proven ? FILE_CALLS : FAILED_FILES);
    const before = new Map<string, string>(JSON.parse(store.meta.get(FAILED_KEY) ?? '[]'));
    // A bad hour and a file that never works look alike in one run. A file that fails in a second run is taken at its word.
    const failedBefore = ({ batch, fault }: FileJob): boolean => {
      const rel = batch.files[0];
      return seen.proven && fault !== 'request refused' && before.has(rel) && before.get(rel) === hashes.get(rel);
    };
    const read = (list: readonly Batch[], name: string): ReturnType<typeof runPool> => {
      const jobs = list.map((batch, i): FileJob => {
        const job: FileJob = { id: `${name}:${i}`, batch, places: [], run: () => readBatch(ctx, model, job, seen) };
        return job;
      });
      return runPool(jobs, {
        ctx,
        concurrency,
        closed,
        ended: (job, result) => {
          if (result === 'written') settle(job, false);
          else if (job.batch.files.length > 1) alone.push(...splitBatch(job.batch));
          else if (job.fault === 'declined' || failedBefore(job)) settle(job, true);
          else {
            seen.failed.add(job.batch.files[0]);
            held.push(job);
          }
        },
      });
    };
    pool = await read(batches, 'files');
    if (!pool.stop && !pool.fatal && !closed() && alone.length > 0) pool = await read(alone, 'files:alone');
    stop = pool.stop ?? ctx.checkStop();
    if (!stop && held.length > 0) {
      // A run that ended closed leaves none of them out: they are asked again. So is a file refused with no reason when no
      // reply of the run was usable, which proves nothing about it.
      const kept = closed() ? held : seen.usable ? [] : held.filter((job) => job.fault === 'request refused');
      for (const job of held) if (!kept.includes(job)) settle(job, true);
      const ends = kept.at(-1);
      if (closed()) {
        for (const { batch } of held) before.set(batch.files[0], hashes.get(batch.files[0])!);
        store.meta.set(FAILED_KEY, JSON.stringify([...before]));
      }
      if (ends) {
        stop = 'error';
        ctx.errorCategory = ends.fault;
        ctx.stopWith(stop);
      }
    }
    if (!stop) store.meta.delete(FAILED_KEY);
  } catch (err) {
    ctx.stopWith('error');
    throw err;
  } finally {
    sentencesEnded = true;
    wake();
    failed = await made;
  }
  // The guide's passages are all there once it has settled, which the vector side may not have waited for after a stop. An error
  // of this stage is not kept back until then: files are left unread, so the build ends whatever the vectors are.
  let vectorsStopped = false;
  if (embedder && modelWorks && stop !== 'error' && stop !== 'no-tools' && ctx.checkStop() !== null) {
    await vectors!.guide.catch(() => {});
    vectorsStopped = await vectorMissing(ctx, embedder.model);
  }
  return { stop, fatal: pool.fatal ?? failed?.err, unread: sentencesDue.size, vectorsStopped };
}
