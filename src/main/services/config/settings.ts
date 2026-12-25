import { app } from 'electron';
import { join, dirname } from 'path';
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'fs';
import type { DeepPartial, ProjectEntry, Settings } from '../../../shared/types';
import { DEFAULT_SETTINGS } from '../../../shared/constants';
import { deepMerge } from '../../../shared/merge';
import { storedModel } from '../../../shared/models';
import { isAbsoluteProjectPath, type PathRuleName } from '../../../shared/path-rules';
import { availableProviderIds, buildDefaultProvider, isProviderId } from '../../../shared/providers';
import { sanitizeStoredSettings } from '../../../shared/settings-schema';
import { rulesFor } from '../../brain/index/path-rules';

/** The schema allows at most this many stored projects. Usable entries are kept ahead of the other system's. */
const MAX_STORED_PROJECTS = 50;

/** Entries the given rules refuse. They stay in the file and out of the list this system shows. */
function projectsFromAnotherSystem(projects: DeepPartial<Settings>['projects'], rules: PathRuleName): ProjectEntry[] {
  if (!projects) return [];
  const foreign: ProjectEntry[] = [];
  for (const project of projects) {
    if (!project?.id || !project.name || !project.path) continue;
    if (!isAbsoluteProjectPath(project.path, rules)) {
      foreign.push({ id: project.id, name: project.name, path: project.path });
    }
  }
  return foreign;
}

/**
 * The projects this system shows. The shared schema accepts either absolute shape, so a file can also hold
 * the other system's paths. Those stay out of this result. An active id that pointed at one of them becomes null.
 */
export function keepProjectsForPlatform(stored: DeepPartial<Settings>, rules: PathRuleName): DeepPartial<Settings> {
  if (!stored.projects) return stored;
  const projects = stored.projects.filter(
    (p): p is NonNullable<typeof p> & { path: string } => p?.path !== undefined && isAbsoluteProjectPath(p.path, rules),
  );
  const active = stored.activeProjectId;
  const activeProjectId = typeof active === 'string' && !projects.some((p) => p.id === active) ? null : active;
  return { ...stored, projects, activeProjectId };
}

/** An empty model becomes the provider's default answer model when it has one; only a provider with none keeps it empty. */
function withStoredModel(s: Settings): Settings {
  const model = storedModel(s.llm.provider, s.llm.model);
  return model === s.llm.model ? s : { ...s, llm: { ...s.llm, model } };
}

/**
 * A provider this build does not offer (the account in the GitHub build, an own-key provider in the Store build) becomes the build's
 * default provider with its answer model. It covers a saved file and every update, so a page cannot switch the Store build to own keys.
 */
function withoutUnavailableProvider(s: Settings): Settings {
  // A provider that is not built in (the end-to-end build registers a fake one) is left alone: no shipped build has one.
  if (!isProviderId(s.llm.provider) || (availableProviderIds() as readonly string[]).includes(s.llm.provider)) return s;
  return { ...s, llm: { ...s.llm, provider: buildDefaultProvider(), model: DEFAULT_SETTINGS.llm.model } };
}

class SettingsStore {
  private path = join(app.getPath('userData'), 'settings.json');
  private cache: Settings;
  private listeners: ((s: Settings) => void)[] = [];
  /** Project entries this system does not show. They are written back so a save does not delete them. */
  private foreign: ProjectEntry[] = [];
  /** The file is damaged: what it holds is kept under another name before the first save writes over it. */
  private damaged = false;

  constructor(rules: PathRuleName = rulesFor(process.platform).name) {
    let stored: DeepPartial<Settings> = {};
    try {
      if (existsSync(this.path)) {
        const sanitized = sanitizeStoredSettings(JSON.parse(readFileSync(this.path, 'utf8')));
        this.foreign = projectsFromAnotherSystem(sanitized.projects, rules);
        stored = keepProjectsForPlatform(sanitized, rules);
        if (this.foreign.length > 0) {
          console.warn(
            `[settings] kept ${this.foreign.length} projects from another system in settings.json, not shown here`,
          );
        }
      }
    } catch (err) {
      // Only what was read and is no settings file: a file that could not be opened has nothing to copy.
      this.damaged = err instanceof SyntaxError;
      console.error('[settings] corrupt settings.json, using defaults:', err);
    }
    // Merging the sanitized file over the defaults fills the keys the file lacks;
    // unknown or invalid keys were dropped by the sanitizer.
    this.cache = withStoredModel(withoutUnavailableProvider(deepMerge(DEFAULT_SETTINGS, stored)));
  }

  subscribe(fn: (s: Settings) => void): void {
    this.listeners.push(fn);
  }

  get(): Settings {
    return this.cache;
  }

  /** Stored projects this system does not show. They count toward the 50 the file can hold. */
  foreignCount(): number {
    return this.foreign.length;
  }

  set(patch: DeepPartial<Settings>): Settings {
    const next = withStoredModel(withoutUnavailableProvider(deepMerge(this.cache, patch)));
    const room = Math.max(0, MAX_STORED_PROJECTS - next.projects.length);
    const saved = { ...next, projects: [...next.projects, ...this.foreign.slice(0, room)] };
    mkdirSync(dirname(this.path), { recursive: true });
    // Before the save, so that a file that cannot be kept is not written over either.
    if (this.damaged && existsSync(this.path)) {
      copyFileSync(this.path, join(dirname(this.path), `settings.damaged-${Date.now()}.json`));
      this.damaged = false;
    }
    const tmp = this.path + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify(saved, null, 2));
      renameSync(tmp, this.path);
    } catch (err) {
      // Nothing changes when the file is not saved: the running app, the listeners and the next save all keep the last saved settings.
      try {
        rmSync(tmp, { force: true });
      } catch {
        // A locked temp file must not hide why the save failed; the error below is the one to report.
      }
      throw err;
    }
    this.cache = next;
    for (const fn of this.listeners) {
      try {
        fn(this.cache);
      } catch (err) {
        // The patch is already saved; one bad listener must not fail it or skip the rest.
        console.error('[settings] a change listener failed:', err instanceof Error ? err.name : 'error');
      }
    }
    return this.cache;
  }
}

let store: SettingsStore | null = null;

export function settings(): SettingsStore {
  if (!store) store = new SettingsStore();
  return store;
}

/** A store that uses `rules` instead of this process. Tests use it; the app uses `settings()`. */
export function openSettings(rules: PathRuleName): SettingsStore {
  return new SettingsStore(rules);
}
