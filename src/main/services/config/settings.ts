import { app } from 'electron';
import { join, dirname } from 'path';
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, rmSync } from 'fs';
import type { DeepPartial, Settings } from '../../../shared/types';
import { DEFAULT_SETTINGS } from '../../../shared/constants';
import { deepMerge } from '../../../shared/merge';
import { storedModel } from '../../../shared/models';
import { accountAvailable } from '../../../shared/flavour';
import { DEFAULT_PROVIDER, isAccountProviderId } from '../../../shared/providers';
import { sanitizeStoredSettings } from '../../../shared/settings-schema';

/** An empty model becomes the provider's default answer model when it has one; only a provider with none keeps it empty. */
function withStoredModel(s: Settings): Settings {
  const model = storedModel(s.llm.provider, s.llm.model);
  return model === s.llm.model ? s : { ...s, llm: { ...s.llm, model } };
}

/** Settings saved by a Store build may name the account provider; a build without one starts on the default provider and its model. */
function withoutUnavailableProvider(s: Settings): Settings {
  if (!isAccountProviderId(s.llm.provider) || accountAvailable()) return s;
  return { ...s, llm: { ...s.llm, provider: DEFAULT_PROVIDER, model: DEFAULT_SETTINGS.llm.model } };
}

class SettingsStore {
  private path = join(app.getPath('userData'), 'settings.json');
  private cache: Settings;
  private listeners: ((s: Settings) => void)[] = [];

  constructor() {
    let stored: DeepPartial<Settings> = {};
    try {
      if (existsSync(this.path)) {
        stored = sanitizeStoredSettings(JSON.parse(readFileSync(this.path, 'utf8')));
      }
    } catch (err) {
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

  set(patch: DeepPartial<Settings>): Settings {
    const next = withStoredModel(deepMerge(this.cache, patch));
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = this.path + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify(next, null, 2));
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
