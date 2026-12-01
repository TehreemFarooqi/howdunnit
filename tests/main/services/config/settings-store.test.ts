import { tempDir } from '../../../helpers/temp';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { rmSync as RmSync } from 'fs';

const h = vi.hoisted(() => ({ dir: '', rmFails: false }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }));
// A locked temp file (antivirus, an indexer) makes the cleanup itself throw.
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<{ rmSync: typeof RmSync }>();
  return {
    ...real,
    rmSync: (...args: Parameters<typeof real.rmSync>) => {
      if (h.rmFails) throw Object.assign(new Error('EBUSY: temp file is locked'), { code: 'EBUSY' });
      return real.rmSync(...args);
    },
  };
});

beforeEach(() => {
  h.dir = tempDir('howdunnit-settings-');
  h.rmFails = false;
  vi.resetModules();
});

describe('settings store', () => {
  it('keeps a model id its provider has since shut down, and loads without error', async () => {
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ llm: { provider: 'openai', model: 'gpt-5' } }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(log).not.toHaveBeenCalled();
    expect(settings().get().llm.model).toBe('gpt-5');
  });

  it('loads a settings.json with unknown keys: keeps valid values, drops removed keys, fills defaults', async () => {
    writeFileSync(
      join(h.dir, 'settings.json'),
      JSON.stringify({
        llm: { model: 'gpt-6.1-sol', provider: 'openai' },
        dictation: { enabled: true },
        activeProfile: 'sales-assistant',
        dataDir: 'C:/somewhere',
        stt: { micDeviceId: 'x', language: 'de', diarize: true, endpointingMs: 300 },
        transcript: { windowChars: 3000, retentionMin: 3 },
        overlay: { fontSize: 15 },
        setupDone: true,
      }),
    );
    const { settings } = await import('../../../../src/main/services/config/settings');
    const s = settings().get() as unknown as Record<string, unknown> & {
      llm: { model: string; provider: string; maxTokens: number };
      overlay: { fontSize: number };
      stt: Record<string, unknown>;
      transcript: Record<string, unknown>;
    };
    expect(s.llm.model).toBe('gpt-6.1-sol');
    expect(s.llm.provider).toBe('openai');
    expect(s.llm.maxTokens).toBe(2000); // default filled in
    expect(s.overlay.fontSize).toBe(15);
    expect(s.transcript.windowChars).toBe(3000);
    expect(Object.keys(s.stt)).toEqual(['provider']);
    expect(Object.keys(s.transcript)).toEqual(['windowChars']);
    expect(s.setupDone).toBe(true);
    for (const gone of ['dictation', 'activeProfile', 'dataDir', 'memory', 'sessions']) {
      expect(s, gone).not.toHaveProperty(gone);
    }
    expect(s.stt).not.toHaveProperty('micDeviceId');
    // Saving does not write the dropped keys back.
    settings().set({ overlay: { fontSize: 16 } });
    const onDisk = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')) as Record<string, unknown> & {
      stt: Record<string, unknown>;
      transcript: Record<string, unknown>;
    };
    for (const gone of ['dictation', 'activeProfile', 'dataDir']) expect(onDisk, gone).not.toHaveProperty(gone);
    expect(Object.keys(onDisk.stt)).toEqual(['provider']);
    expect(Object.keys(onDisk.transcript)).toEqual(['windowChars']);
  });

  it('starts from defaults on a corrupt file and writes only known keys on save', async () => {
    writeFileSync(join(h.dir, 'settings.json'), '{not json');
    const { settings } = await import('../../../../src/main/services/config/settings');
    settings().set({ setupDone: true });
    const onDisk = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8'));
    expect(onDisk.setupDone).toBe(true);
    expect(Object.keys(onDisk).sort()).toEqual([
      'activeProjectId',
      'appearance',
      'hotkeys',
      'llm',
      'meeting',
      'overlay',
      'projects',
      'setupDone',
      'stt',
      'transcript',
    ]);
  });

  it('notifies subscribers instead of touching webContents', async () => {
    const { settings } = await import('../../../../src/main/services/config/settings');
    const seen: boolean[] = [];
    settings().subscribe((s) => seen.push(s.setupDone));
    settings().set({ setupDone: true });
    expect(seen).toEqual([true]);
  });

  it('ignores a stored settings.json with a nested __proto__ and does not pollute Object.prototype', async () => {
    writeFileSync(
      join(h.dir, 'settings.json'),
      '{"llm": {"model": "m", "__proto__": {"polluted": true}}, "overlay": {"__proto__": {"polluted": true}}}',
    );
    const { settings } = await import('../../../../src/main/services/config/settings');
    const s = settings().get();
    expect(s.llm.model).toBe('m');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(s.llm, '__proto__')).toBe(false);
    expect(Object.hasOwn(s.overlay, '__proto__')).toBe(false);
  });

  it('a throwing listener does not fail the save or skip later listeners', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { settings } = await import('../../../../src/main/services/config/settings');
    const later = vi.fn();
    settings().subscribe(() => {
      throw new Error('window gone');
    });
    settings().subscribe(later);
    expect(() => settings().set({ setupDone: true })).not.toThrow();
    expect(later).toHaveBeenCalledTimes(1);
    expect(settings().get().setupDone).toBe(true);
  });
  it('an empty model in a stored file becomes the default of a provider that has one', async () => {
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ llm: { provider: 'anthropic', model: '' } }));
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(settings().get().llm.model).toBe('claude-sonnet-5-5');
  });

  it('an empty model in a stored file stays empty for a provider with no default', async () => {
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ llm: { provider: 'ollama', model: '' } }));
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(settings().get().llm.model).toBe('');
  });

  it('a patch that empties the model stores the provider default, or stays empty when there is none', async () => {
    const { settings } = await import('../../../../src/main/services/config/settings');
    settings().set({ llm: { provider: 'openai', model: '' } });
    expect(settings().get().llm.model).toBe('gpt-6.1-terra');
    settings().set({ llm: { provider: 'ollama', model: '' } });
    expect(settings().get().llm.model).toBe('');
    expect(JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')).llm.model).toBe('');
  });

  it('keeps the project list across a restart', async () => {
    const first = (await import('../../../../src/main/services/config/settings')).settings();
    first.set({
      projects: [{ id: 'abc123', name: 'example', path: 'C:\\work\\example' }],
      activeProjectId: 'abc123',
    });
    vi.resetModules();
    const again = (await import('../../../../src/main/services/config/settings')).settings().get();
    expect(again.projects).toEqual([{ id: 'abc123', name: 'example', path: 'C:\\work\\example' }]);
    expect(again.activeProjectId).toBe('abc123');
  });

  it('starts with no projects', async () => {
    const s = (await import('../../../../src/main/services/config/settings')).settings().get();
    expect(s.projects).toEqual([]);
    expect(s.activeProjectId).toBeNull();
  });

  it('a failed save keeps the running settings, tells no listener and leaves no temp file', async () => {
    const { settings } = await import('../../../../src/main/services/config/settings');
    settings().set({ overlay: { opacity: 0.5 } });
    rmSync(join(h.dir, 'settings.json'));
    mkdirSync(join(h.dir, 'settings.json')); // the rename onto a folder fails
    const heard: unknown[] = [];
    settings().subscribe((s) => heard.push(s));
    expect(() => settings().set({ overlay: { opacity: 0.9 } })).toThrow();
    expect(settings().get().overlay.opacity).toBe(0.5);
    expect(heard).toEqual([]);
    expect(existsSync(join(h.dir, 'settings.json.tmp'))).toBe(false);
  });

  it('a failed cleanup of the temp file does not replace the error that says why nothing was saved', async () => {
    const { settings } = await import('../../../../src/main/services/config/settings');
    const before = structuredClone(settings().get());
    mkdirSync(join(h.dir, 'settings.json')); // the rename onto a folder fails
    h.rmFails = true;
    let thrown: unknown;
    try {
      settings().set({ overlay: { opacity: 0.9 } });
    } catch (err) {
      thrown = err;
    }
    h.rmFails = false;
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toMatch(/EBUSY/);
    expect(settings().get()).toEqual(before);
  });

  it('a later save does not write a value an earlier failed save was refused', async () => {
    const { settings } = await import('../../../../src/main/services/config/settings');
    mkdirSync(join(h.dir, 'settings.json'));
    expect(() => settings().set({ overlay: { opacity: 0.9 } })).toThrow();
    rmSync(join(h.dir, 'settings.json'), { recursive: true });
    settings().set({ overlay: { fontSize: 18 } });
    const saved = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8'));
    expect(saved.overlay.opacity).not.toBe(0.9);
    expect(saved.overlay.fontSize).toBe(18);
  });

  it('a failed first save keeps the defaults', async () => {
    mkdirSync(join(h.dir, 'settings.json'));
    const { settings } = await import('../../../../src/main/services/config/settings');
    const before = structuredClone(settings().get());
    expect(() => settings().set({ overlay: { opacity: 0.9 } })).toThrow();
    expect(settings().get()).toEqual(before);
  });
});
