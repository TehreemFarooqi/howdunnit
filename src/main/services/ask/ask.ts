import { startRun, type AccountRun, type RunOutcome } from '../account/run-log';
import { UserFacingError } from '../../ipc/user-facing-error';
import { existsSync } from 'node:fs';
import { hasHeardText } from '../../../shared/evidence';
import { HOSTED_ANSWER_MAX_TOKENS } from '../../../shared/constants';
import { isAccountProviderId } from '../../../shared/providers';
import type { AnswerDone, AnswerErrorReason, Reference, Settings } from '../../../shared/types';
import { finalizeAnswer, visibleText } from '../../brain/answer/contract';
import type { Found } from '../../brain/answer/given';
import { prepareAsk, type AnswerTrace } from '../../brain/answer/pipeline';
import { buildAnswerRequest } from '../../brain/answer/prompt';
import type { Coverage } from '../../brain/retrieve/select';
import { storedCoverageSummary } from '../../brain/index/coverage';
import { IndexSchemaError, Store } from '../../brain/index/store';
import { errorTag } from '../../brain/model/errors';
import { CorruptIndexError } from '../../brain/model/json';
import type { Embedder } from '../../brain/embed/embedder';
import { semanticSections } from '../../brain/retrieve/semantic';
import { sectionVectorsComplete } from '../../brain/understand/section-vectors';
import { isIndexing } from '../project/indexer';
import {
  cancelAnswer,
  forAccountRun,
  cancelledCount,
  defaultDeps,
  defaultMetricsSink,
  runAnswer,
  type AnswerSink,
  type Problem,
  type RequestFor,
} from './answer-runner';
import { getLlmProvider } from '../llm/registry';
import { modelNeededSentence, providerDisplayName } from '../config/llm-gap';
import { PREPARE_FIRST } from '../project/consent-text';
import { notesInUse } from '../notes/notes-usable';
import { getProject, indexPathFor } from '../project/projects';
import { MSG_NOTHING_HEARD } from '../meeting/meeting-types';
import { loadedEmbedder, warmSemantic } from '../notes/semantic';
import { lookups } from '../lookup/lookups';
import { settings } from '../config/settings';

/** Shown while the first index of a project is still running. Compare with the constant, never the sentence. */
export const MSG_STILL_INDEXING = 'This project is still being indexed. Ask again when it finishes.';
/** Shown when the project is not in the list of projects. */
export const MSG_UNKNOWN_PROJECT = 'Unknown project.';
/** Shown when the project has no index file yet. */
export const MSG_NOT_PREPARED = 'Prepare this project on Home first.';
/** Shown when the provider chosen in Settings is no longer a known provider. */
export const MSG_PROVIDER_UNAVAILABLE = 'The selected provider is not available.';
/** Shown when the index file could not be read. */
export const MSG_INDEX_UNREADABLE = 'Could not read the project index.';
/** Shown when the model finished with no text. */
export const MSG_NO_ANSWER = 'The model returned no answer.';
/** Shown when the index file exists but its read never finished. */
export const MSG_INDEX_UNFINISHED = 'Reading this project did not finish. Prepare it again on Home.';

/** A failure of the index file itself: SQLite could not read it, it is damaged, or another version of the app made it. Anything else is a bug. */
const isIndexReadError = (err: unknown): boolean =>
  err instanceof IndexSchemaError ||
  err instanceof CorruptIndexError ||
  (err as { code?: unknown } | null)?.code === 'ERR_SQLITE_ERROR';

export interface AskSink {
  delta(text: string): void;
  /**
   * A reference the model cited, resolved from a block the app supplied. Sent once per block, while the answer
   * streams. Provisional: `done.references` is the authority and replaces whatever was streamed (it is empty for
   * a NOT_FOUND answer, and drops citations the answering provider's mode does not count).
   */
  reference(ref: Reference): void;
  done(done: AnswerDone): void;
  error(message: string, reason?: AnswerErrorReason, problem?: Problem): void;
}

export interface AskDeps {
  project(id: string): { path: string } | undefined;
  indexPath(id: string): string;
  settings(): { llm: Pick<Settings['llm'], 'provider' | 'model' | 'maxTokens'> };
  capabilities(providerId: string): { nativeCitations: boolean };
  /** Stops an answer in flight; called before anything else so its late events cannot reach this question's window. */
  cancel(): void;
  /**
   * Runs the answer; the request is built for each provider that is tried, from its own capabilities. `trace` is what the
   * evidence was made of (numbers and fixed words), written with the answer's metrics line.
   */
  run(
    sink: AnswerSink,
    requestFor: RequestFor,
    trace?: AnswerTrace,
    signal?: AbortSignal,
    inMeeting?: boolean,
    account?: AccountRun,
  ): Promise<void>;
  /** A typed question's own account run, or null in the GitHub build. */
  startRun?(kind: 'typed', projectId: string): AccountRun | null;
  /** True while an index job for this project runs. */
  isIndexing(id: string): boolean;
  /**
   * The sections of the notes for these texts by meaning (`sectionKey`s, best first), or null when that is not available. Called with the store
   * open, only when the notes are in use. Absent means no matching by meaning. It must never reject.
   */
  semantic?(store: Store, projectId: string, texts: string[]): Promise<string[] | null>;
  /**
   * What is looked up in the project for this question and what was heard before it, or null when nothing can be. Called with
   * the store open, only when the notes are in use. Absent means no lookup.
   */
  lookup?(
    dbPath: string,
    store: Store,
    q: { question: string; turns?: readonly string[] },
    signal: AbortSignal | undefined,
  ): Promise<Found | null>;
  /**
   * Waits until what `lookup` needs of this project is in memory, or until `signal` stops the question; returns what lets it
   * go again. Called before the store is opened. Absent means there is nothing to wait for.
   */
  ready?(dbPath: string, signal: AbortSignal | undefined): Promise<() => void>;
  /** How often `cancel` has run. The answer compares it before and after it waits, so an Ask that was cancelled or replaced meanwhile starts nothing. */
  cancelCount?(): number;
}

/** How long an Ask waits for matching by meaning before it goes on with keywords. */
export const SEMANTIC_ASK_MS = 150;

/**
 * The default `deps.semantic`: the embedder if it is loaded now (else null, and the load starts), capped at SEMANTIC_ASK_MS.
 * When the notes have no complete vectors yet it asks for them to be built. The texts stay in memory. Never rejects. After a
 * time-out the abandoned work may still touch the store, which the caller has closed by then: it only gets null.
 */
export async function semanticForAsk(
  store: Store,
  projectId: string,
  texts: string[],
  deps: { embedder(): Embedder | null; warm(projectId: string): void; ms?: number } = {
    embedder: () => loadedEmbedder(),
    warm: (id) => warmSemantic(id),
  },
): Promise<string[] | null> {
  try {
    const embedder = deps.embedder();
    if (!embedder) return null;
    return await new Promise<string[] | null>((resolve) => {
      let over = false;
      const timer = setTimeout(() => {
        over = true;
        resolve(null);
      }, deps.ms ?? SEMANTIC_ASK_MS);
      semanticSections(store, embedder, texts).then(
        (ids) => {
          clearTimeout(timer);
          if (over) return;
          try {
            if (
              ids === null &&
              store.notes.noteIdsWithSections().size > 0 &&
              !sectionVectorsComplete(store, embedder.model)
            )
              deps.warm(projectId);
          } catch {
            // keywords carry on
          }
          resolve(ids);
        },
        () => {
          clearTimeout(timer);
          resolve(null);
        },
      );
    });
  } catch {
    return null;
  }
}

/** The loaded model, which makes the vector of a text once: matching the notes and the lookup ask for the same question. */
function once(embedder: Embedder | null, made: Map<string, Promise<Float32Array>>): Embedder | null {
  return (
    embedder && {
      model: embedder.model,
      close: () => embedder.close(),
      embed: (text, kind) => {
        const key = `${kind}\n${text}`;
        let vector = made.get(key);
        if (!vector) made.set(key, (vector = embedder.embed(text, kind)));
        return vector;
      },
    }
  );
}

/** How often a question without a signal of its own looks whether it was cancelled, while it waits. */
const CANCEL_LOOK_MS = 25;

/**
 * A signal that ends this question's wait: its own where it has one, otherwise one that aborts with the next `cancel`,
 * which is only counted and tells nobody. `end` is called when the wait is over.
 */
function waitSignal(own: AbortSignal | undefined, deps: AskDeps): { signal?: AbortSignal; end(): void } {
  const count = deps.cancelCount;
  if (own || !count) return { signal: own, end: () => {} };
  const start = count();
  const controller = new AbortController();
  const timer = setInterval(() => {
    if (count() !== start) controller.abort();
  }, CANCEL_LOOK_MS);
  return { signal: controller.signal, end: () => clearInterval(timer) };
}

export function defaultAskDeps(): AskDeps {
  // The vectors made for this Ask; they go with it.
  const made = new Map<string, Promise<Float32Array>>();
  return {
    project: getProject,
    indexPath: indexPathFor,
    settings: () => settings().get(),
    capabilities: (id) => getLlmProvider(id).capabilities,
    cancel: cancelAnswer,
    isIndexing,
    semantic: (store, projectId, texts) =>
      semanticForAsk(store, projectId, texts, { embedder: () => once(loadedEmbedder(), made), warm: warmSemantic }),
    ready: (dbPath, signal) => lookups.ready(dbPath, signal),
    lookup: (dbPath, store, q, signal) =>
      lookups.find(dbPath, store, q, { embedder: once(loadedEmbedder(), made), ms: SEMANTIC_ASK_MS, signal }),
    cancelCount: cancelledCount,
    run: (sink, requestFor, trace, signal, inMeeting, account) => {
      const base = defaultDeps();
      return runAnswer(
        sink,
        requestFor,
        {
          ...base,
          ...(account ? forAccountRun(base.contextFor, account) : {}),
          inMeeting,
          onMetrics: (m) => defaultMetricsSink({ ...m, trace }),
        },
        signal,
      );
    },
    startRun,
  };
}

/** The answer length limit: the account's plan sets it for the Howdunnit account; the setting does for every other provider. */
function answerMaxTokens(llm: { provider: string; maxTokens: number }): number {
  return isAccountProviderId(llm.provider) ? HOSTED_ANSWER_MAX_TOKENS : llm.maxTokens;
}

/**
 * One typed question: lookup over the project's index (no model), then one streamed answer. A question the
 * lookup finds nothing for is answered NOT_FOUND here, without a model call. Every reference is taken from the
 * blocks supplied for this question.
 */
export interface AskPrepared {
  /** The coverage verdict the lookup of the notes gave for this question; `no-notes` when the notes were not used. */
  coverage: Coverage | 'no-notes';
  /** The topics the lookup chose, best first. */
  topicIds: string[];
}

/** The provider and model chosen now, and how it cites; or the sentence that says why none can be asked. */
function chosenModel(
  deps: AskDeps,
): { llm: ReturnType<AskDeps['settings']>['llm']; nativeCitations: boolean } | { error: string } {
  const { llm } = deps.settings();
  // The one place both a typed and a meeting answer pass before a model call: with no model chosen, nothing is sent.
  if (llm.model.trim() === '') return { error: modelNeededSentence(providerDisplayName(llm.provider)) };
  try {
    return { llm, nativeCitations: deps.capabilities(llm.provider).nativeCitations };
  } catch {
    return { error: MSG_PROVIDER_UNAVAILABLE };
  }
}

export async function askQuestion(
  o: {
    projectId: string;
    question: string;
    heard?: string[];
    /** The question was written out in full from the meeting by the question call (heard questions only). */
    written?: boolean;
    workingContext?: string[];
    /** A typed question asked while a meeting runs. A heard question belongs to one without this. */
    inMeeting?: boolean;
    /** Told once, after the lookup and before any model call. Numbers and ids only. */
    onPrepared?: (p: AskPrepared) => void;
    /**
     * Ends this question and nothing else when it aborts. An early answer (started before its turn is known to be over) passes one, so
     * that cancelling it can never stop a typed answer or another answer: it neither cancels the answer in flight when it starts nor
     * when it is cancelled. A question without one replaces the answer in flight, as every new question does.
     */
    signal?: AbortSignal;
    sink: AskSink;
    /** The meeting's account run, for a heard question. A typed question starts its own. */
    account?: AccountRun | null;
  },
  deps: AskDeps = defaultAskDeps(),
): Promise<void> {
  const { sink, question } = o;
  if (!o.signal) deps.cancel();
  if (o.signal?.aborted) return;
  const cancelsAtStart = deps.cancelCount?.();
  // A meeting question with nothing heard must never fall through to the typed-question prompt.
  if (o.heard !== undefined && !hasHeardText(o.heard)) return sink.error(MSG_NOTHING_HEARD, 'nothing-heard');
  const project = deps.project(o.projectId);
  if (!project) return sink.error(MSG_UNKNOWN_PROJECT);
  const dbPath = deps.indexPath(o.projectId);
  const hasFile = existsSync(dbPath);
  // The coverage summary is written when an index finishes; without it the file is a cancelled or failed index
  // (or a first index that is still running).
  if (!hasFile || storedCoverageSummary(dbPath) === null) {
    if (deps.isIndexing(o.projectId)) return sink.error(MSG_STILL_INDEXING);
    return sink.error(hasFile ? MSG_INDEX_UNFINISHED : MSG_NOT_PREPARED);
  }

  let chosen = chosenModel(deps);
  if ('error' in chosen) return sink.error(chosen.error);

  // One request, to the one answers provider: with the project's notes when the folder has notes and consent is on.
  let prepared: ReturnType<typeof prepareAsk>;
  const waited = deps.semantic !== undefined || deps.lookup !== undefined;
  /** Set once the lookup this question waited for is held for it; called when the request has been put together. */
  let release: (() => void) | undefined;
  try {
    if (deps.ready) {
      const wait = waitSignal(o.signal, deps);
      try {
        release = await deps.ready(dbPath, wait.signal);
      } finally {
        wait.end();
      }
      if (o.signal?.aborted || (deps.cancelCount && deps.cancelCount() !== cancelsAtStart)) return;
      // The project or its index may have been removed meanwhile; opening a path with no file would make one.
      if (!deps.project(o.projectId)) return sink.error(MSG_UNKNOWN_PROJECT);
      if (!existsSync(dbPath)) return sink.error(MSG_NOT_PREPARED);
      // Another provider or model may have been chosen meanwhile: the request is built for the one that will be asked.
      chosen = chosenModel(deps);
      if ('error' in chosen) return sink.error(chosen.error);
    }
    const store = new Store(dbPath);
    try {
      // A question is answered only from a prepared project: the agreement is on and a page is written. History alone is not offered.
      if (!notesInUse(store)) return sink.error(PREPARE_FIRST);
      const { llm, nativeCitations } = chosen;
      const args = {
        projectDir: project.path,
        question,
        model: llm.model,
        maxTokens: answerMaxTokens(llm),
        nativeCitations,
        heard: o.heard,
        written: o.written,
      };
      // The question is matched as it is: a heard question has already been written out in full, so matching the notes by meaning
      // needs nothing from the talk before it. The lookup of the code takes that talk too. Neither failing stops the answer.
      const [semantic, found] = await Promise.all([
        (async () => deps.semantic?.(store, o.projectId, [question]))().catch(() => null),
        (async () => deps.lookup?.(dbPath, store, { question, turns: o.heard }, o.signal))().catch(() => null),
      ]);
      if (waited) {
        if (o.signal?.aborted || (deps.cancelCount && deps.cancelCount() !== cancelsAtStart)) return;
        // While this waited, the project or its index may have been removed: then nothing of it is sent.
        if (!deps.project(o.projectId)) return sink.error(MSG_UNKNOWN_PROJECT);
        if (!existsSync(dbPath)) return sink.error(MSG_NOT_PREPARED);
        if (!notesInUse(store)) return sink.error(PREPARE_FIRST);
      }
      const meaning = semantic && semantic.length > 0 ? { semanticSections: semantic } : {};
      prepared = prepareAsk(store, { ...args, found, notes: { workingContext: o.workingContext, ...meaning } });
    } finally {
      store.close();
    }
  } catch (err) {
    // The index could not be read (locked, corrupt, a layout this version does not know): the user is told so. Anything else is a bug and
    // goes on to the caller, which ends the Ask with its generic failure; the log names the error, never its message.
    if (isIndexReadError(err)) {
      console.warn(`[ask] the project index could not be read: ${errorTag(err)}`);
      return sink.error(MSG_INDEX_UNREADABLE);
    }
    console.error(`[ask] preparing the answer failed: ${errorTag(err)}`);
    throw err;
  } finally {
    release?.();
  }
  const { llm, nativeCitations } = chosen;
  // While matching by meaning ran, this Ask may have been cancelled, replaced or its window closed (each runs `cancel`):
  // then it ends here, quietly, without a model call and without telling any window. The count is global: any cancel between
  // the two reads makes this Ask end without `done` or `error`. That is safe because `streamAsk` turns such an end into
  // `superseded` or a generic error, so the window never waits for an answer that will not come.
  if (waited && deps.cancelCount && deps.cancelCount() !== cancelsAtStart) return;
  if (o.signal?.aborted) return;
  if (o.onPrepared) {
    try {
      o.onPrepared({ coverage: prepared.trace.coverage, topicIds: [...prepared.topicIds] });
    } catch {
      // a report that fails never stops the answer
    }
  }
  if (!prepared.request)
    return sink.done({ usage: null, text: '', notFound: question, references: [], cutShort: false });
  const { evidence } = prepared;

  // Which citation mode counts is the one the request is built for: the runner reads the provider again when it calls it.
  let answeringNative = nativeCitations;
  let raw = '';
  let shown = ''; // the part of `raw` already sent to the page, without labels
  let warned = false; // the mismatch below is logged once per answer
  const cited: string[] = [];
  // A citation that arrives before the first text is held back until text starts flowing, so an answer that fails before
  // any text shows no reference.
  let held: string[] = [];
  let streaming = false;
  const sent = new Set<string>();
  const emit = (id: string): void => {
    const ref = Object.hasOwn(evidence.references, id) ? evidence.references[id] : undefined;
    if (ref && !sent.has(id)) {
      sent.add(id);
      sink.reference(ref);
    }
  };
  // The account run of this answer: a heard question's is its meeting's, and a typed one has its own.
  let typed: AccountRun | null = null;
  try {
    if (o.heard === undefined) typed = deps.startRun?.('typed', o.projectId) ?? null;
  } catch (err) {
    if (err instanceof UserFacingError) return sink.error(err.message);
    throw err;
  }
  const account = o.account ?? typed;
  let outcome: RunOutcome = 'stopped';
  const failed = (...failure: Parameters<AskSink['error']>): void => {
    outcome = 'failed';
    sink.error(...failure);
  };
  const answering = deps.run(
    {
      delta: (text) => {
        if (!streaming) {
          streaming = true;
          for (const id of held) emit(id);
          held = [];
        }
        raw += text;
        // The page never receives a label: a possible one still being written is held back until the next delta settles it.
        const visible = visibleText(raw);
        if (visible.startsWith(shown)) {
          if (visible.length > shown.length) {
            sink.delta(visible.slice(shown.length));
            shown = visible;
          }
        } else if (!warned) {
          // Never expected: what was sent is meant to be a prefix of every later result. Lengths only, never the text.
          warned = true;
          console.warn(
            `ask: streamed text no longer starts with what was sent (sent ${shown.length} characters, now ${visible.length}, raw ${raw.length})`,
          );
        }
      },
      citation: (blockIds) => {
        for (const id of blockIds) {
          cited.push(id);
          if (streaming && answeringNative) emit(id);
          else held.push(id);
        }
      },
      done: (usage, end) => {
        if (raw.trim() === '') return failed(MSG_NO_ANSWER);
        const final = finalizeAnswer({ raw, question, citedIds: cited, evidence, nativeCitations: answeringNative });
        for (const ref of final.references) emit(ref.blockId);
        // A cut-short answer that turned out to be NOT_FOUND says nothing that was cut, so the flag only marks real text.
        outcome = 'done';
        sink.done({ usage, ...final, cutShort: end === 'length' && final.notFound === null });
      },
      error: failed,
    },
    (capabilities) => {
      answeringNative = capabilities.nativeCitations;
      return buildAnswerRequest({
        question,
        evidence,
        model: llm.model,
        maxTokens: answerMaxTokens(llm),
        nativeCitations: capabilities.nativeCitations,
        heard: o.heard,
        written: o.written,
        likelyAbout: prepared.likelyAbout,
      });
    },
    prepared.trace,
    o.signal,
    o.inMeeting === true || o.heard !== undefined,
    ...(account ? [account] : []),
  );
  try {
    await answering;
  } catch (err) {
    outcome = 'failed';
    throw err;
  } finally {
    typed?.end({ outcome });
  }
}
