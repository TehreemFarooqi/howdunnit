import { existsSync } from 'node:fs';
import type { Embedder } from '../../brain/embed/embedder';
import { Store } from '../../brain/index/store';
import { semanticTopics } from '../../brain/retrieve/semantic';
import { sectionVectorsComplete } from '../../brain/understand/section-vectors';
import { fusedTopicHits, topicHits } from '../../brain/understand/topic-search';
import type { TopicHit } from '../../brain/meeting/context';
import { getProject, indexPathFor } from '../project/projects';
import { loadedEmbedder, warmSemantic } from '../notes/semantic';

// The topic search runs in main against the project's local notes. The text stays in memory: it is not stored, logged
// or sent anywhere, and no model is called.

export interface TopicSearchDeps {
  indexPath(projectId: string): string;
  exists(path: string): boolean;
  open(path: string): Store;
  /** The embedder if it is loaded now (never waits). Absent or null: keywords only. */
  embedder?(): Embedder | null;
  /** Ask for the project's section vectors to be built. */
  warm?(projectId: string): void;
  /** How long matching by meaning may take before the keyword hits are used instead. Default 500 ms. */
  meaningMs?: number;
}

const defaults: TopicSearchDeps = {
  indexPath: indexPathFor,
  exists: existsSync,
  open: (p) => new Store(p),
  embedder: () => loadedEmbedder(),
  warm: (id) => warmSemantic(id),
};

/** How long the tracker waits for matching by meaning before it uses the keyword hits. */
export const MEANING_MS = 500;

/**
 * The best 2 feature notes for a text (same query building as an answer's lookup). Empty on any failure or without notes.
 * With the local model loaded the answer comes later (keywords fused with matching by meaning); otherwise it is the
 * keyword result at once. The promise never rejects and never takes longer than MEANING_MS.
 */
export function topicSearchForProject(
  projectId: string,
  text: string,
  deps: Pick<TopicSearchDeps, 'indexPath' | 'exists' | 'open'>,
): TopicHit[];
export function topicSearchForProject(
  projectId: string,
  text: string,
  deps?: TopicSearchDeps,
): TopicHit[] | Promise<TopicHit[]>;
export function topicSearchForProject(
  projectId: string,
  text: string,
  deps: TopicSearchDeps = defaults,
): TopicHit[] | Promise<TopicHit[]> {
  let embedder: Embedder | null;
  try {
    embedder = deps.embedder?.() ?? null;
  } catch {
    embedder = null;
  }
  return embedder ? withMeaning(projectId, text, deps, embedder) : keywordHits(projectId, text, deps);
}

function withMeaning(projectId: string, text: string, deps: TopicSearchDeps, embedder: Embedder): Promise<TopicHit[]> {
  return new Promise((resolve) => {
    let done = false;
    let store: Store | null = null;
    let closed = false;
    const closeStore = (): void => {
      if (store && !closed) {
        closed = true;
        try {
          store.close();
        } catch {
          // already gone
        }
      }
    };
    const finish = (hits: TopicHit[]): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      closeStore();
      resolve(hits);
    };
    // A stuck embedding must not hold up the tracker: on time-out the store is closed here and the late work finds it closed.
    const timer = setTimeout(() => finish(keywordHits(projectId, text, deps)), deps.meaningMs ?? MEANING_MS);
    void (async () => {
      const path = deps.indexPath(projectId);
      if (!deps.exists(path)) return [];
      store = deps.open(path);
      const semantic = await semanticTopics(store, embedder, [text]);
      if (closed) return [];
      // Vectors are asked for only when there are sections to embed: an index with no notes has nothing to build.
      if (
        semantic === null &&
        store.notes.noteIdsWithSections().size > 0 &&
        !sectionVectorsComplete(store, embedder.model)
      )
        deps.warm?.(projectId);
      return fusedTopicHits(store, text, semantic);
    })().then(finish, () => finish([]));
  });
}

function keywordHits(projectId: string, text: string, deps: TopicSearchDeps): TopicHit[] {
  try {
    const path = deps.indexPath(projectId);
    if (!deps.exists(path)) return [];
    const store = deps.open(path);
    try {
      return topicHits(store, text);
    } finally {
      store.close();
    }
  } catch {
    return [];
  }
}

/** What the question call is told about the project besides the speech: its name. */
export interface CallContextDeps {
  projectName(projectId: string): string | null;
}

const callContextDefaults: CallContextDeps = { projectName: (id) => getProject(id)?.name ?? null };

/** The name for the question call. Whatever cannot be read is left empty. Never throws. */
export function callContextForProject(
  projectId: string,
  deps: CallContextDeps = callContextDefaults,
): { projectName: string } {
  let projectName = '';
  try {
    projectName = deps.projectName(projectId) ?? '';
  } catch {
    // the call goes on without a name
  }
  return { projectName };
}
