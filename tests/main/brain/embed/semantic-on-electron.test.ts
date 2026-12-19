import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, fromRoot } from '../../../helpers/paths';

const electronPath = createRequire(import.meta.url)('electron') as string;
const script = fromRoot('tests', 'main', 'brain', 'embed', 'semantic-on-electron.cjs');

function electronOutput(cwd: string): string {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.HOWDUNNIT_MODEL_DIR = join(ROOT, 'resources', 'models', 'snowflake-arctic-embed-s');
  // Linux CI has no display and runs as a user without the sandbox helper; Windows and macOS need neither.
  const linux = process.platform === 'linux';
  const args = linux ? ['-a', electronPath, '--no-sandbox', '--disable-gpu', script] : [script];
  const result = spawnSync(linux ? 'xvfb-run' : electronPath, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function expectEmbedderLoaded(output: string): void {
  expect(output).toContain('semantic-search:on');
  expect(output).not.toContain('semantic-search:off');
  expect(output).toContain('repeats-identical:yes');
}

describe('semantic search under Electron', () => {
  it('loads the embedder so semantic search is on', () => {
    expectEmbedderLoaded(electronOutput(ROOT));
  }, 90_000);

  it('loads when the working directory is outside the repo', () => {
    expectEmbedderLoaded(electronOutput(tmpdir()));
  }, 90_000);
});
