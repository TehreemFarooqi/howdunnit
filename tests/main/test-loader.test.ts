import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { loadTestBuild } from '../../src/main/test-loader';

const base = {
  dir: 'D:/app/out/main',
  exists: () => true,
  registerLlmProvider: vi.fn(),
  registerSttProvider: vi.fn(),
  appendSwitch: vi.fn(),
};

describe('loadTestBuild', () => {
  it('never loads the test build in a packaged app', () => {
    const require = vi.fn();
    expect(loadTestBuild({ ...base, env: { HOWDUNNIT_E2E: '1' }, isPackaged: true, require })).toBeNull();
    expect(require).not.toHaveBeenCalled();
  });
  it('never loads it without HOWDUNNIT_E2E=1', () => {
    const require = vi.fn();
    expect(loadTestBuild({ ...base, env: {}, isPackaged: false, require })).toBeNull();
    expect(loadTestBuild({ ...base, env: { HOWDUNNIT_E2E: 'true' }, isPackaged: false, require })).toBeNull();
    expect(require).not.toHaveBeenCalled();
  });
  it('loads testing/install.js beside the main bundle, installs it once and returns its overrides', () => {
    const overrides = { sttProviderId: 'fake-stt' };
    const install = vi.fn(() => overrides);
    const require = vi.fn(() => ({ install }));
    expect(loadTestBuild({ ...base, env: { HOWDUNNIT_E2E: '1' }, isPackaged: false, require })).toBe(overrides);
    expect(require).toHaveBeenCalledWith(join('D:/app/out/main', 'testing', 'install.js'));
    expect(install).toHaveBeenCalledTimes(1);
  });
  it("hands the test build the app's own registries and switch, not copies of them", () => {
    const install = vi.fn(() => ({}));
    loadTestBuild({ ...base, env: { HOWDUNNIT_E2E: '1' }, isPackaged: false, require: () => ({ install }) });
    expect(install).toHaveBeenCalledWith(
      expect.objectContaining({
        registerLlmProvider: base.registerLlmProvider,
        registerSttProvider: base.registerSttProvider,
        appendSwitch: base.appendSwitch,
      }),
    );
  });
  it('fails loudly when the gate holds but the test build is missing', () => {
    expect(() =>
      loadTestBuild({ ...base, exists: () => false, env: { HOWDUNNIT_E2E: '1' }, isPackaged: false, require: vi.fn() }),
    ).toThrow('Test build missing: run npm run build');
  });
});
