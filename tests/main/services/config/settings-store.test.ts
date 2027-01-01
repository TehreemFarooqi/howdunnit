import { tempDir } from '../../../helpers/temp';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { readFileSync as ReadFileSync, rmSync as RmSync } from 'fs';
import { keepProjectsForPlatform, openSettings } from '../../../../src/main/services/config/settings';

const h = vi.hoisted(() => ({ dir: '', rmFails: false, held: 0 }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }));
// A locked temp file (antivirus, an indexer) makes the cleanup itself throw.
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<{ readFileSync: typeof ReadFileSync; rmSync: typeof RmSync }>();
  return {
    ...real,
    // Another program holds settings.json for this many reads.
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => {
      if (h.held > 0 && String(args[0]).endsWith('settings.json')) {
        h.held--;
        throw Object.assign(new Error('EBUSY: the file is locked'), { code: 'EBUSY' });
      }
      return real.readFileSync(...args);
    },
    rmSync: (...args: Parameters<typeof real.rmSync>) => {
      if (h.rmFails) throw Object.assign(new Error('EBUSY: temp file is locked'), { code: 'EBUSY' });
      return real.rmSync(...args);
    },
  };
});

beforeEach(() => {
  h.dir = tempDir('howdunnit-settings-');
  h.rmFails = false;
  h.held = 0;
  vi.resetModules();
});

describe('settings store', () => {
  it('drops a stored project this system cannot open, and a path that starts with two slashes', async () => {
    writeFileSync(
      join(h.dir, 'settings.json'),
      JSON.stringify({
        projects: [
          { id: 'drive1', name: 'A', path: 'C:\\work\\example' },
          { id: 'posix1', name: 'B', path: '/work/app' },
          { id: 'dev1', name: 'C', path: '//./PhysicalDrive0' },
        ],
        activeProjectId: process.platform === 'win32' ? 'posix1' : 'drive1',
      }),
    );
    const { settings } = await import('../../../../src/main/services/config/settings');
    const kept = process.platform === 'win32' ? 'C:\\work\\example' : '/work/app';
    expect(
      settings()
        .get()
        .projects.map((p) => p.path),
    ).toEqual([kept]);
    expect(settings().get().activeProjectId).toBeNull();
  });

  it('keeps a drive path under win32 rules and a slash path under posix rules', () => {
    const stored = {
      projects: [
        { id: 'drive1', name: 'A', path: 'C:\\work\\example' },
        { id: 'posix1', name: 'B', path: '/work/app' },
      ],
      activeProjectId: 'posix1',
    };
    const win = keepProjectsForPlatform(stored, 'win32');
    expect(win.projects?.map((p) => p?.path)).toEqual(['C:\\work\\example']);
    expect(win.activeProjectId).toBeNull();
    const posix = keepProjectsForPlatform(stored, 'posix');
    expect(posix.projects?.map((p) => p?.path)).toEqual(['/work/app']);
    expect(posix.activeProjectId).toBe('posix1');
  });

  it('keeps UNC, either case, a trailing slash, and refuses a device path, under win32 rules', () => {
    const stored = {
      projects: [
        { id: 'unc1', name: 'U', path: '\\\\srv\\share\\p' },
        { id: 'upper1', name: 'U', path: 'C:\\Work\\Example' },
        { id: 'lower1', name: 'L', path: 'c:\\WORK\\EXAMPLE\\' },
        { id: 'slash1', name: 'S', path: 'd:/work/x/' },
        { id: 'dev1', name: 'D', path: '\\\\?\\C:\\x' },
      ],
      activeProjectId: 'unc1',
    };
    const win = keepProjectsForPlatform(stored, 'win32');
    expect(win.projects?.map((p) => p?.id)).toEqual(['unc1', 'upper1', 'lower1', 'slash1']);
    expect(win.activeProjectId).toBe('unc1');
  });

  it('writes both systems back after an unrelated change, and warns once with a count and no path', () => {
    const projects = [
      { id: 'd1', name: 'A', path: 'C:\\work\\one' },
      { id: 'd2', name: 'B', path: 'D:\\work\\two' },
      { id: 'p1', name: 'C', path: '/home/someone/project-A' },
      { id: 'p2', name: 'D', path: '/home/someone/project-B' },
    ];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const rules of ['win32', 'posix'] as const) {
      warn.mockClear();
      writeFileSync(
        join(h.dir, 'settings.json'),
        JSON.stringify({ projects, activeProjectId: rules === 'win32' ? 'p1' : 'd1' }),
      );
      const store = openSettings(rules);
      expect(store.get().projects).toHaveLength(2);
      expect(store.get().activeProjectId).toBeNull();
      store.set({ setupDone: true });
      const onDisk = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')) as {
        projects: { id: string; path: string }[];
      };
      expect(onDisk.projects.map((p) => p.id).sort()).toEqual(['d1', 'd2', 'p1', 'p2']);
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0]?.[0]);
      expect(message).toContain('2');
      expect(message).not.toContain('C:\\');
      expect(message).not.toContain('/home/someone');
    }
    warn.mockRestore();
  });

  it('caps the file at 50 projects, keeping the ones this system can open first', () => {
    const drive = Array.from({ length: 40 }, (_, i) => ({ id: `u${i}`, name: 'U', path: `C:\\work\\u${i}` }));
    const posix = Array.from({ length: 10 }, (_, i) => ({
      id: `f${i}`,
      name: 'F',
      path: `/home/someone/extra-${i}`,
    }));
    const more = Array.from({ length: 45 }, (_, i) => ({ id: `n${i}`, name: 'N', path: `C:\\work\\n${i}` }));
    writeFileSync(join(h.dir, 'settings.json'), JSON.stringify({ projects: [...drive, ...posix] }));
    const store = openSettings('win32');
    expect(store.get().projects).toHaveLength(40);
    store.set({ projects: more });
    const onDisk = JSON.parse(readFileSync(join(h.dir, 'settings.json'), 'utf8')) as { projects: { id: string }[] };
    expect(onDisk.projects).toHaveLength(50);
    expect(onDisk.projects.map((p) => p.id)).toEqual([...more.map((p) => p.id), 'f0', 'f1', 'f2', 'f3', 'f4']);
    expect(store.get().projects).toHaveLength(45);
  });

  it('logs the kind of the error for a settings file it cannot read, never the file’s text', async () => {
    writeFileSync(join(h.dir, 'settings.json'), 'MY-PRIVATE-WORDS');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { settings } = await import('../../../../src/main/services/config/settings');
    settings().get();
    expect(log.mock.calls).toEqual([['[settings] settings.json could not be read, using defaults: SyntaxError']]);
    log.mockRestore();
  });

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

  it('keeps a damaged file beside the new one before anything is saved over it', async () => {
    writeFileSync(join(h.dir, 'settings.json'), '{"projects": [cut off');
    const { settings } = await import('../../../../src/main/services/config/settings');
    settings().set({ setupDone: true });
    settings().set({ setupDone: false });
    const kept = readdirSync(h.dir).filter((f) => f !== 'settings.json');
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(h.dir, kept[0]), 'utf8')).toBe('{"projects": [cut off');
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
    const path = process.platform === 'win32' ? 'C:\\work\\example' : '/work/app';
    const first = (await import('../../../../src/main/services/config/settings')).settings();
    first.set({
      projects: [{ id: 'abc123', name: 'example', path }],
      activeProjectId: 'abc123',
    });
    vi.resetModules();
    const again = (await import('../../../../src/main/services/config/settings')).settings().get();
    expect(again.projects).toEqual([{ id: 'abc123', name: 'example', path }]);
    expect(again.activeProjectId).toBe('abc123');
  });

  describe('a file another program holds at start', () => {
    const projects = [{ id: 'abc123', name: 'example', path: process.platform === 'win32' ? 'C:\\w' : '/w' }];
    const saved = JSON.stringify({ projects, setupDone: true });
    const onDisk = () => readFileSync(join(h.dir, 'settings.json'), 'utf8');
    const start = async (held: number) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      writeFileSync(join(h.dir, 'settings.json'), saved);
      h.held = held;
      const store = (await import('../../../../src/main/services/config/settings')).settings();
      return store;
    };

    it('is read when it is let go within a moment', async () => {
      expect((await start(3)).get().projects).toEqual(projects);
    });

    it('is read again before the first save, which goes on from what it holds', async () => {
      const store = await start(Infinity);
      h.held = 0;
      store.set({ overlay: { fontSize: 18 } });
      expect(JSON.parse(onDisk())).toMatchObject({ projects, setupDone: true, overlay: { fontSize: 18 } });
    });

    it('is not saved over while it is still held, and the person is told', async () => {
      const store = await start(Infinity);
      let thrown: unknown;
      try {
        store.set({ overlay: { fontSize: 18 } });
      } catch (err) {
        thrown = err;
      }
      h.held = 0;
      expect((thrown as Error).name).toBe('UserFacingError');
      expect(onDisk()).toBe(saved);
      expect(store.get().projects).toEqual(projects);
    });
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
