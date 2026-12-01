import { describe, expect, it } from 'vitest';
import { sanitizeStoredSettings, settingsPatchSchema } from '../../src/shared/settings-schema';

const parse = (v: unknown) => settingsPatchSchema.safeParse(v);

describe('settings patch schema', () => {
  it('accepts partial, well-formed patches', () => {
    expect(parse({}).success).toBe(true);
    expect(parse({ setupDone: true }).success).toBe(true);
    expect(parse({ llm: { model: 'claude-sonnet-5-5' } }).success).toBe(true);
    expect(parse({ llm: { endpoints: { ollama: { baseURL: 'http://localhost:11434' } } } }).success).toBe(true);
    expect(
      parse({
        llm: { endpoints: { openaiCompatible: { baseURL: 'https://openrouter.ai/api/v1' } } },
      }).success,
    ).toBe(true);
    expect(parse({ llm: { endpoints: { openaiCompatible: { baseURL: '' } } } }).success).toBe(true);
    expect(parse({ overlay: { opacity: 0.8 } }).success).toBe(true);
    expect(parse({ hotkeys: { toggleVisibility: 'Control+Shift+B', askNow: 'Control+Space' } }).success).toBe(true);
  });

  it('keeps the opacity range: 0.2 to 1', () => {
    expect(parse({ overlay: { opacity: 0.2 } }).success).toBe(true);
    expect(parse({ overlay: { opacity: 1 } }).success).toBe(true);
    expect(parse({ overlay: { opacity: 0.19 } }).success).toBe(false);
    expect(parse({ overlay: { opacity: 1.01 } }).success).toBe(false);
  });

  it('rejects unknown keys at every level', () => {
    expect(parse({ dataDir: 'C:/x' }).success).toBe(false);
    expect(parse({ dictation: { enabled: true } }).success).toBe(false);
    expect(parse({ llm: { apiKey: 'sk-x' } }).success).toBe(false);
    expect(parse({ overlay: { evil: 1 } }).success).toBe(false);
    expect(parse({ hotkeys: { evil: 'x' } }).success).toBe(false);
    expect(parse({ transcript: { evil: 1 } }).success).toBe(false);
    expect(parse({ overlay: { alwaysOnTop: false } }).success).toBe(false); // the bar is always on top: no setting
    expect(parse(JSON.parse('{"__proto__": {"polluted": true}}')).success).toBe(false);
  });

  it('rejects a nested own __proto__, constructor or prototype key', () => {
    expect(parse(JSON.parse('{"llm": {"__proto__": {"polluted": true}}}')).success).toBe(false);
    expect(
      parse(JSON.parse('{"llm": {"endpoints": {"openaiCompatible": {"__proto__": {"polluted": true}}}}}')).success,
    ).toBe(false);
    expect(parse(JSON.parse('{"overlay": {"constructor": {"prototype": {"x": 1}}}}')).success).toBe(false);
    expect(parse(JSON.parse('{"stt": {"prototype": {}}}')).success).toBe(false);
  });

  it('has no way to set the host of a keyed cloud provider', () => {
    for (const host of ['anthropic', 'openai', 'gemini', 'deepgram']) {
      expect(parse({ llm: { endpoints: { [host]: 'https://evil.example' } } }).success, host).toBe(false);
    }
    expect(parse({ stt: { wsUrl: 'wss://evil.example' } }).success).toBe(false);
  });

  it('only allows http(s) endpoints', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url', 'ftp://x.example']) {
      expect(parse({ llm: { endpoints: { ollama: { baseURL: bad } } } }).success, bad).toBe(false);
      expect(parse({ llm: { endpoints: { openaiCompatible: { baseURL: bad } } } }).success, bad).toBe(false);
    }
  });

  it('enforces types, ranges and length caps', () => {
    expect(parse({ llm: { provider: '../x' } }).success).toBe(false);
    expect(parse({ llm: { provider: 'a'.repeat(65) } }).success).toBe(false);
    expect(parse({ llm: { maxTokens: 0 } }).success).toBe(false);
    expect(parse({ llm: { model: 'x'.repeat(200) } }).success).toBe(false);
    expect(parse({ overlay: { opacity: 5 } }).success).toBe(false);
    expect(parse({ setupDone: 'yes' }).success).toBe(false);
    expect(parse({ hotkeys: { askNow: 'x'.repeat(100) } }).success).toBe(false);
  });
});

describe('sanitizeStoredSettings (a settings.json that may be damaged or hand-edited)', () => {
  it('keeps valid fields and drops unknown keys', () => {
    const stored = {
      llm: {
        provider: 'openai',
        model: 'gpt-6-luna',
        temperature: null,
        endpoints: { ollama: { baseURL: 'http://localhost:11434' } },
      },
      stt: { provider: 'deepgram', micDeviceId: 'abc' },
      overlay: { opacity: 0.9, fontSize: 15 },
      hotkeys: { askNow: 'Control+Space', unknownKey: 'x', otherKey: 'y', thirdKey: 'z' },
      unknownSection: { enabled: true },
      anotherSection: { sources: [] },
      thirdSection: { autoSave: true },
      unknownName: 'qa-overlay',
      unknownPath: 'C:/Users/x/iCloud',
      setupDone: true,
    };
    expect(sanitizeStoredSettings(stored)).toEqual({
      llm: {
        provider: 'openai',
        model: 'gpt-6-luna',
        endpoints: { ollama: { baseURL: 'http://localhost:11434' } },
      },
      stt: { provider: 'deepgram' },
      overlay: { opacity: 0.9, fontSize: 15 },
      hotkeys: { askNow: 'Control+Space' },
      setupDone: true,
    });
  });

  it('drops an invalid field but keeps its valid neighbours', () => {
    const out = sanitizeStoredSettings({
      overlay: { opacity: 0.1, fontSize: 14 },
      llm: { maxTokens: 'lots', model: 'm' },
    });
    expect(out).toEqual({ overlay: { fontSize: 14 }, llm: { model: 'm' } });
  });

  it('survives garbage', () => {
    for (const junk of [null, 5, 'text', [], { llm: 'x' }, { llm: { endpoints: 7 } }]) {
      expect(() => sanitizeStoredSettings(junk)).not.toThrow();
    }
    expect(sanitizeStoredSettings(null)).toEqual({});
  });

  it('never carries a host for a keyed provider from disk', () => {
    const out = sanitizeStoredSettings({
      llm: { endpoints: { anthropic: 'https://evil.example', ollama: { baseURL: 'http://localhost:11434' } } },
    });
    expect(out).toEqual({ llm: { endpoints: { ollama: { baseURL: 'http://localhost:11434' } } } });
  });

  it('drops a nested __proto__ from disk without polluting anything', () => {
    const raw = JSON.parse('{"llm": {"model": "m", "__proto__": {"polluted": true}}, "__proto__": {"polluted": true}}');
    const out = sanitizeStoredSettings(raw);
    expect(out).toEqual({ llm: { model: 'm' } });
    expect(Object.hasOwn(out.llm as object, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('projects in settings', () => {
  it('a renderer patch cannot set the project list or the active project', () => {
    expect(parse({ projects: [{ id: 'abc123', name: 'x', path: 'C:\\Windows' }] }).success).toBe(false);
    expect(parse({ projects: [] }).success).toBe(false);
    expect(parse({ activeProjectId: 'abc123' }).success).toBe(false);
  });

  it('stored settings keep well-formed projects', () => {
    const out = sanitizeStoredSettings({
      projects: [{ id: 'abc123', name: 'example', path: 'C:\\work\\example' }],
      activeProjectId: 'abc123',
    });
    expect(out.projects).toEqual([{ id: 'abc123', name: 'example', path: 'C:\\work\\example' }]);
    expect(out.activeProjectId).toBe('abc123');
  });

  it('stored settings drop a malformed project list instead of failing', () => {
    expect(sanitizeStoredSettings({ projects: [{ id: '../x', name: 'a', path: 'C:\\a' }] }).projects).toBeUndefined();
    expect(
      sanitizeStoredSettings({ projects: [{ id: 'ok', name: 'a', path: 'C:\\a', extra: 1 }] }).projects,
    ).toBeUndefined();
    expect(sanitizeStoredSettings({ projects: 'nope', activeProjectId: '../x' })).toEqual({});
  });
});

describe('endpoint URLs', () => {
  it('reject credentials, query strings and fragments', () => {
    const urls = [
      'http://user:pw@localhost:11434',
      'http://user@localhost:11434',
      'https://host.example/v1?api_key=abc',
      'https://host.example/v1#frag',
    ];
    for (const url of urls) {
      expect(parse({ llm: { endpoints: { ollama: { baseURL: url } } } }).success, url).toBe(false);
      expect(parse({ llm: { endpoints: { openaiCompatible: { baseURL: url } } } }).success, url).toBe(false);
    }
  });
  it('an empty address is refused for Ollama but accepted for the compatible endpoint, which alone has a label', () => {
    expect(parse({ llm: { endpoints: { ollama: { baseURL: '' } } } }).success).toBe(false);
    expect(parse({ llm: { endpoints: { openaiCompatible: { baseURL: '' } } } }).success).toBe(true);
    expect(parse({ llm: { endpoints: { ollama: { label: 'x' } } } }).success).toBe(false);
    expect(parse({ llm: { endpoints: { openaiCompatible: { label: 'x'.repeat(64) } } } }).success).toBe(true);
    expect(parse({ llm: { endpoints: { openaiCompatible: { label: 'x'.repeat(65) } } } }).success).toBe(false);
    expect(parse({ llm: { endpoints: { lanServer: { baseURL: 'http://lan:1' } } } }).success).toBe(false);
  });
  it('still accept plain http(s) endpoints, with a path or a port', () => {
    expect(parse({ llm: { endpoints: { ollama: { baseURL: 'http://127.0.0.1:11434' } } } }).success).toBe(true);
    expect(
      parse({
        llm: { endpoints: { openaiCompatible: { baseURL: 'https://openrouter.ai/api/v1' } } },
      }).success,
    ).toBe(true);
  });
  it('a settings file with a credential URL falls back to the default', () => {
    expect(
      sanitizeStoredSettings({ llm: { endpoints: { ollama: { baseURL: 'http://u:p@h:1' } } } }).llm?.endpoints?.ollama
        ?.baseURL,
    ).toBeUndefined();
  });
});

describe('project paths and stored project lists', () => {
  const B = String.fromCharCode(92);
  const entry = (path: string, id = 'abc123') => ({ id, name: 'p', path });
  const kept = (path: string) => sanitizeStoredSettings({ projects: [entry(path)] }).projects;

  it('accepts drive-absolute and UNC paths', () => {
    for (const p of ['C:' + B + 'work' + B + 'example', 'D:/x', B + B + 'server' + B + 'share' + B + 'repo']) {
      expect(kept(p), p).toEqual([entry(p)]);
    }
  });

  it('rejects relative, rooted-only, drive-relative and device paths', () => {
    const bad = [
      '..' + B + 'x',
      'rel/dir',
      B + B + '?' + B + 'C:' + B + 'x',
      B + B + '.' + B + 'pipe' + B + 'x',
      'C:relative',
      '/unix/abs',
      '',
    ];
    for (const p of bad) expect(kept(p), JSON.stringify(p)).toBeUndefined();
  });

  it('filters bad entries one by one, keeps the first of a duplicate id', () => {
    const good = entry('C:/a', 'one');
    const out = sanitizeStoredSettings({
      projects: [entry('rel', 'bad1'), good, entry('D:/dup', 'one'), entry('E:/b', 'two'), 42],
    });
    expect(out.projects).toEqual([good, entry('E:/b', 'two')]);
  });

  it('nulls an active project id that is not in the list', () => {
    const projects = [entry('C:/a', 'one')];
    expect(sanitizeStoredSettings({ projects, activeProjectId: 'one' }).activeProjectId).toBe('one');
    expect(sanitizeStoredSettings({ projects, activeProjectId: 'gone' }).activeProjectId).toBeNull();
    expect(sanitizeStoredSettings({ activeProjectId: 'one' }).activeProjectId).toBeNull();
    expect(
      sanitizeStoredSettings({ projects: [entry('rel', 'one')], activeProjectId: 'one' }).activeProjectId,
    ).toBeNull();
  });
});

describe('auto-answer setting', () => {
  it('is a boolean in the meeting section, off by default: answering on its own is an explicit choice', async () => {
    const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');
    expect(DEFAULT_SETTINGS.meeting.autoAnswer).toBe(false);
    expect(parse({ meeting: { autoAnswer: false } }).success).toBe(true);
    expect(parse({ meeting: { autoAnswer: 'no' } }).success).toBe(false);
    expect(parse({ meeting: { other: true } }).success).toBe(false);
  });
});

describe('microphone setting', () => {
  it('is a boolean in the meeting section, off by default, and patchable', async () => {
    const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');
    expect(DEFAULT_SETTINGS.meeting.microphone).toBe(false);
    expect(parse({ meeting: { microphone: false } }).success).toBe(true);
    expect(parse({ meeting: { microphone: 'off' } }).success).toBe(false);
    expect(sanitizeStoredSettings({ meeting: { microphone: false, autoAnswer: true } })).toEqual({
      meeting: { microphone: false, autoAnswer: true },
    });
    expect(sanitizeStoredSettings({ meeting: { microphone: 'x' } })).toEqual({ meeting: {} });
  });
});

describe('screen-share setting', () => {
  it('is a boolean in the meeting section, off by default, patchable from the main window, read back from disk', async () => {
    const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');
    expect(DEFAULT_SETTINGS.meeting.hideFromScreenShare).toBe(false);
    expect(parse({ meeting: { hideFromScreenShare: true } }).success).toBe(true);
    expect(parse({ meeting: { hideFromScreenShare: 'yes' } }).success).toBe(false);
    expect(sanitizeStoredSettings({ meeting: { hideFromScreenShare: true } })).toEqual({
      meeting: { hideFromScreenShare: true },
    });
    expect(sanitizeStoredSettings({ meeting: { hideFromScreenShare: 1 } })).toEqual({ meeting: {} });
  });
  it('is not among what the bar may write (T12)', async () => {
    const { barSettingsPatchSchema } = await import('../../src/shared/settings-schema');
    expect(barSettingsPatchSchema.safeParse({ meeting: { hideFromScreenShare: true } }).success).toBe(false);
    expect(barSettingsPatchSchema.safeParse({ meeting: { hideFromScreenShare: false } }).success).toBe(false);
  });
});

describe('saved microphone setting', () => {
  it('is null by default, or an id and a name of bounded length, and patchable by the full schema', async () => {
    const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');
    expect(DEFAULT_SETTINGS.meeting.micDevice).toBeNull();
    expect(parse({ meeting: { micDevice: { id: 'abc', label: 'Desk mic' } } }).success).toBe(true);
    expect(parse({ meeting: { micDevice: null } }).success).toBe(true);
    expect(parse({ meeting: { micDevice: { id: 'abc' } } }).success).toBe(false);
    expect(parse({ meeting: { micDevice: { id: 'abc', label: 'x', extra: 1 } } }).success).toBe(false);
    expect(parse({ meeting: { micDevice: { id: 'a'.repeat(257), label: 'x' } } }).success).toBe(false);
    expect(parse({ meeting: { micDevice: { id: 'a', label: 'x'.repeat(257) } } }).success).toBe(false);
    expect(parse({ meeting: { micDevice: 'Desk mic' } }).success).toBe(false);
  });
  it('is read back from the stored file when valid, and dropped when not', () => {
    expect(sanitizeStoredSettings({ meeting: { micDevice: { id: 'abc', label: 'Desk mic' } } })).toEqual({
      meeting: { micDevice: { id: 'abc', label: 'Desk mic' } },
    });
    expect(sanitizeStoredSettings({ meeting: { micDevice: { id: 5, label: 'x' } } })).toEqual({ meeting: {} });
    expect(sanitizeStoredSettings({ meeting: { micDevice: null } })).toEqual({ meeting: { micDevice: null } });
  });
  it('is not among what the bar may write', async () => {
    const { barSettingsPatchSchema } = await import('../../src/shared/settings-schema');
    expect(barSettingsPatchSchema.safeParse({ meeting: { micDevice: { id: 'a', label: 'b' } } }).success).toBe(false);
    expect(barSettingsPatchSchema.safeParse({ meeting: { autoAnswer: false } }).success).toBe(true);
  });
});

describe('appearance setting', () => {
  it('accepts the three values in a patch and rejects anything else', () => {
    for (const theme of ['dark', 'light', 'system']) expect(parse({ appearance: { theme } }).success).toBe(true);
    expect(parse({ appearance: { theme: 'sepia' } }).success).toBe(false);
    expect(parse({ appearance: { accent: 'red' } }).success).toBe(false);
  });
  it('a settings file written before it existed loads with the dark default', async () => {
    const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');
    const { deepMerge } = await import('../../src/shared/merge');
    const merged = deepMerge(DEFAULT_SETTINGS, sanitizeStoredSettings({ setupDone: true, overlay: { fontSize: 14 } }));
    expect(merged.appearance).toEqual({ theme: 'dark' });
  });
  it('a stored file keeps a valid theme and drops an invalid one', () => {
    expect(sanitizeStoredSettings({ appearance: { theme: 'light' } })).toEqual({ appearance: { theme: 'light' } });
    expect(sanitizeStoredSettings({ appearance: { theme: 'sepia' } })).toEqual({ appearance: {} });
  });
});
