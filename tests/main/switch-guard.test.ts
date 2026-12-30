import { describe, expect, it } from 'vitest';
import { enforceSwitches } from '../../src/main/switch-guard';

function run(over: { packaged?: boolean; testCopy?: boolean; present?: string[] } = {}) {
  const lines: string[] = [];
  const codes: number[] = [];
  const present = over.present ?? [];
  const refused = enforceSwitches({
    packaged: over.packaged ?? true,
    testCopy: over.testCopy ?? false,
    hasSwitch: (name) => present.includes(name),
    log: (line) => lines.push(line),
    exit: (code) => codes.push(code),
  });
  return { refused, lines, codes };
}

const REFUSED = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'gpu-launcher',
  'browser-subprocess-path',
  'zygote-cmd-prefix',
];

describe('enforceSwitches', () => {
  it.each(REFUSED)('a packaged app started with --%s says so in one line and exits 1', (name) => {
    const r = run({ present: [name] });
    expect(r.refused).toBe(true);
    expect(r.codes).toEqual([1]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toContain(`--${name}`);
    expect(r.lines[0]).not.toContain('\n');
  });

  it('exits once when several are present', () => {
    const r = run({ present: REFUSED });
    expect(r.codes).toEqual([1]);
    expect(r.lines).toHaveLength(1);
  });

  it('leaves ordinary switches alone', () => {
    const r = run({ present: ['user-data-dir', 'disable-gpu', 'ozone-platform', 'password-store', 'no-sandbox'] });
    expect(r).toEqual({ refused: false, lines: [], codes: [] });
  });

  it('does not refuse an unpackaged run, which the end-to-end tests drive', () => {
    expect(run({ packaged: false, present: REFUSED })).toEqual({ refused: false, lines: [], codes: [] });
  });

  it('does not refuse a test copy', () => {
    expect(run({ testCopy: true, present: REFUSED })).toEqual({ refused: false, lines: [], codes: [] });
  });
});
