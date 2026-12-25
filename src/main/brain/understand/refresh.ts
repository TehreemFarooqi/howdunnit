import type { Store } from '../index/store';
import { SESSION_KINDS, type DocKind } from '../types';
import { NoteTree } from './tree';
import type { NoteNode } from '../model/note';
import { dirOf } from '../model/paths';
import { isTopicPage } from './map';
import { isSeedClass } from './seed-files';
import { factHash, isFactKey } from './guide/fact-anchors';

// The staleness pass after a sync. It reads the change log the sync left, each note's
// snapshot of the hashes of the files it links to, and the history it cites. It never calls a model, logs nothing and
// reports only relative paths, never note text.

export interface StaleReport {
  stale: Array<{ id: string; because: string[] }>;
  /** Notes whose linked files are all gone; they get the status 'dropped' and are left out of answers. */
  dropped: string[];
  /** Changed files that no note links to or sits beside. */
  uncovered: string[];
}

/** Marks affected notes 'stale', consumes the change log, never calls a model. */
export function markStaleNotes(store: Store, now: number = Date.now()): StaleReport {
  let report: StaleReport = { stale: [], dropped: [], uncovered: [] };
  // One transaction: a failure midway leaves every status and the change log as they were.
  store.atomically(() => {
    report = markInTransaction(store, now);
  });
  return report;
}

function markInTransaction(store: Store, now: number): StaleReport {
  const report: StaleReport = { stale: [], dropped: [], uncovered: [] };
  const pending = store.files.pendingChanges();

  // The batch of a project's very first sync is its whole file list, not a change: nothing is stale because of it.
  if (store.meta.get('changes-baseline') === 'initial') {
    store.files.clearChanges(pending.map((c) => c.rel));
    store.meta.delete('changes-baseline');
    pending.length = 0;
  }

  const tree = new NoteTree(store);
  const byRel = new Map(pending.map((c) => [c.rel, c.change] as const));
  const all = tree
    .catalogue()
    .map((c) => tree.node(c.id))
    .filter((n): n is NoteNode => n !== undefined);
  const notes = all
    .filter((n) => n.status === 'ok' || n.status === 'stale')
    .sort((a, b) => Number(b.kind === 'system') - Number(a.kind === 'system') || a.id.localeCompare(b.id));

  const added = pending.filter((c) => c.change === 'added').map((c) => c.rel);
  const addedSet = new Set(added);
  const knownTop = new Set(
    store.fileTable
      .fileIndexRows()
      .map((r) => r.rel)
      .filter((rel) => !addedSet.has(rel) && rel.includes('/'))
      .map((rel) => rel.slice(0, rel.indexOf('/'))),
  );
  const newTop = [...new Set(added.filter((rel) => rel.includes('/')).map((rel) => rel.slice(0, rel.indexOf('/'))))]
    .filter((d) => !knownTop.has(d))
    .sort();
  const newSeed = added.filter(isSeedClass).sort();

  const coveredRels = new Set<string>();
  const coveredDirs = new Set<string>();
  for (const n of all) {
    for (const l of n.links) {
      coveredRels.add(l.path);
      const d = dirOf(l.path);
      if (d) coveredDirs.add(d);
    }
    for (const s of tree.snapshot(n.id)) coveredRels.add(s.rel);
  }

  // A link can only be called gone when that kind of history is indexed at all; it may simply be unavailable.
  const hasDocs = new Map<string, boolean>();
  const indexed = (kinds: readonly DocKind[]): boolean => {
    const key = kinds.join(',');
    if (!hasDocs.has(key)) {
      hasDocs.set(key, store.docs.hasDocsOfKind(kinds));
    }
    return hasDocs.get(key)!;
  };
  const historyGone = (n: NoteNode): string[] => {
    const out: string[] = [];
    for (const h of n.history) {
      if (h.type === 'commit') {
        if (indexed(['commit']) && store.docs.docsByLocator('git', h.sha).length === 0)
          out.push(`commit ${h.sha.slice(0, 7)} is no longer in the history`);
      } else if (h.type === 'decision') {
        if (indexed(['decision']) && store.decisions.get(h.id) === undefined)
          out.push(`decision ${h.id} is no longer recorded`);
      } else {
        const kinds = h.type === 'memory' ? (['memory'] as const) : SESSION_KINDS;
        if (indexed(kinds) && store.docs.sourceOfLocator(h.locator, [...kinds]) === undefined)
          out.push(`${h.type} ${h.locator} is no longer in the history`);
      }
    }
    return out;
  };

  for (const n of notes) {
    const rels = [...new Set(n.links.map((l) => l.path))];
    const snap = new Map(tree.snapshot(n.id).map((s) => [s.rel, s.hash] as const));
    // A page is current while the files it was written from are unchanged: its links, the files it was handed and the files it read. The snapshot holds all of them.
    const from = [...new Set([...rels, ...snap.keys()])];
    const because: string[] = [];
    const deleted: string[] = [];
    for (const rel of from) {
      const current = store.files.fileHash(rel);
      const log = byRel.get(rel);
      const snapped = snap.get(rel);
      if (log === 'deleted' || (snapped !== undefined && current === null)) deleted.push(rel);
      else if (log === 'changed' || (snapped !== undefined && current !== null && current !== snapped))
        because.push(`${rel} changed`);
    }
    // A page is dropped only when every file it cites is gone; losing a file it merely read makes it stale.
    if (rels.length > 0 && rels.every((rel) => deleted.includes(rel))) {
      if (n.status !== 'dropped') tree.setStatus(n.id, 'dropped', now);
      report.dropped.push(n.id);
      continue;
    }
    because.unshift(...deleted.map((rel) => `${rel} deleted`));

    const dirs = new Set(rels.map(dirOf).filter((d) => d !== ''));
    for (const c of pending) {
      if ((c.change === 'added' || c.change === 'changed') && dirs.has(dirOf(c.rel)) && !rels.includes(c.rel))
        because.push(`${c.rel} ${c.change} in ${dirOf(c.rel)}`);
    }
    if (n.kind === 'system') {
      because.push(...newTop.map((d) => `new top-level directory ${d}`), ...newSeed.map((rel) => `new ${rel}`));
    }
    because.push(...historyGone(n));
    if (store.anchors.ofNote(n.id).some((a) => isFactKey(a.rel) && a.hash !== (factHash(store, a.rel) ?? a.hash)))
      because.push('a fact it rests on changed');

    if (because.length === 0) continue;
    if (n.status !== 'stale') tree.setStatus(n.id, 'stale', now);
    report.stale.push({ id: n.id, because });
  }

  // The overview lists its parts, so with one of them gone it is out of date, whatever its own files say.
  const system = notes.find((n) => n.kind === 'system');
  const left = notes.filter((n) => isTopicPage(n.kind) && n.id !== 'settings' && report.dropped.includes(n.id));
  if (system && left.length > 0) {
    if (system.status !== 'stale') tree.setStatus(system.id, 'stale', now);
    let entry = report.stale.find((s) => s.id === system.id);
    if (!entry) report.stale.push((entry = { id: system.id, because: [] }));
    entry.because.push(...left.map((n) => `part ${n.title} left`));
  }

  report.uncovered = pending
    .filter((c) => !coveredRels.has(c.rel) && !coveredDirs.has(dirOf(c.rel)))
    .map((c) => c.rel)
    .sort();
  store.files.clearChanges(pending.map((c) => c.rel));
  return report;
}

const REASONS_KEY = 'notes-stale-because';
const MAX_SAVED_REASONS = 20;

const relPath = (p: string): boolean =>
  p.length > 0 &&
  p.length <= 300 &&
  !/^[\\/]/.test(p) &&
  !/^[a-z]:/i.test(p) &&
  !p.includes('..') &&
  !/\p{Cc}/u.test(p);

/**
 * What may leave this machine or be stored about why a note is stale: a relative file path with a fixed verb, or a
 * fixed phrase. Never a session locator, a commit hash or an absolute path.
 */
export function safeReasons(because: string[]): string[] {
  const out = new Set<string>();
  for (const b of because) {
    let m: RegExpExecArray | null;
    if ((m = /^(\S+) (changed|deleted|added)(?: in \S+)?$/.exec(b))) {
      if (relPath(m[1])) out.add(`${m[1]} ${m[2]}`);
    } else if (/^new top-level directory /.test(b)) out.add('new top-level folder');
    else if ((m = /^new (\S+)$/.exec(b))) {
      if (relPath(m[1])) out.add(`new ${m[1]}`);
    } else if (/^commit \S+ is no longer in the history$/.test(b))
      out.add('a linked commit is no longer in the history');
    else if (/^(session|conversation) .* is no longer in the history$/.test(b))
      out.add('a linked conversation is no longer in the history');
    else if (/^memory .* is no longer in the history$/.test(b))
      out.add('a linked memory note is no longer in the history');
  }
  return [...out];
}

/** Keeps the reasons a note is stale (safe phrases only) until the note is rewritten. Entries of notes that are gone or dropped are removed. */
export function saveStaleReasons(store: Store, report: StaleReport): void {
  const all = loadStaleReasons(store);
  // New reasons join the saved ones (a stopped run may leave a note stale across several re-indexes); duplicates go, the list is capped.
  for (const s of report.stale)
    all[s.id] = [...new Set([...(all[s.id] ?? []), ...safeReasons(s.because)])].slice(0, MAX_SAVED_REASONS);
  const tree = new NoteTree(store);
  for (const id of Object.keys(all))
    if (report.dropped.includes(id) || !tree.node(id) || tree.node(id)?.status === 'dropped') delete all[id];
  store.meta.set(REASONS_KEY, JSON.stringify(all));
}

export function loadStaleReasons(store: Store): Record<string, string[]> {
  try {
    const v = JSON.parse(store.meta.get(REASONS_KEY) ?? '{}') as Record<string, unknown>;
    const out: Record<string, string[]> = {};
    for (const [id, list] of Object.entries(v))
      if (Array.isArray(list)) out[id] = safeReasons(list.filter((x): x is string => typeof x === 'string'));
    return out;
  } catch {
    return {};
  }
}

export function clearStaleReasons(store: Store, id: string): void {
  const all = loadStaleReasons(store);
  if (!(id in all)) return;
  delete all[id];
  store.meta.set(REASONS_KEY, JSON.stringify(all));
}

/** The relative file paths named in reasons such as "src/a.ts changed" or "new Dockerfile". Other reasons name no file. */
export function changedPaths(because: string[]): string[] {
  const out: string[] = [];
  for (const b of because) {
    const m = /^(\S+) (?:changed|deleted|added)\b/.exec(b) ?? /^new (\S+)$/.exec(b);
    if (m && !/^(commit|conversation|session|memory)$/.test(m[1])) out.push(m[1]);
  }
  return [...new Set(out)];
}
