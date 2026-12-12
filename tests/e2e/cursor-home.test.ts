import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@playwright/test', () => ({
  _electron: {
    launch: vi.fn(async (opts: { env: Record<string, string> }) => opts),
  },
  expect: {},
}));

import { launchApp } from './helpers';

describe('launchApp Cursor folder', () => {
  const created: string[] = [];

  afterEach(() => {
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('gives each launch a Cursor folder under that launch user-data directory', async () => {
    const userData = join(tmpdir(), 'e2e-user-someone');
    const started = (await launchApp(userData, {})) as unknown as { env: Record<string, string> };
    const dir = started.env.HOWDUNNIT_E2E_CURSOR_DIR;
    created.push(dir);
    expect(dir.startsWith(userData)).toBe(true);
    expect(dir).not.toContain('hdn-e2e-cursor');
  });
});
