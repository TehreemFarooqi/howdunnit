import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { encodeProjectPath } from '../../src/main/brain/index/paths';
import { ClaudeCodeSource } from '../../src/main/brain/index/sources/claude-code';
import { parseAhead, type ParseReply } from '../../src/main/brain/index/sources/parse-ahead';
import { builtFile } from '../helpers/built';
import { createFixtureProject } from '../helpers/fixture-project';
import { tempDir } from '../helpers/temp';

const built = builtFile('main/session-worker.js');

// The built parse thread, in plain Node.
describe('built parse thread', () => {
  it('starts and parses a session file as the source does', async () => {
    const fx = createFixtureProject(tempDir('session-worker-'));
    const dir = join(fx.claudeDir, 'projects', encodeProjectPath(fx.project));
    const name = readdirSync(dir).find((n) => n.endsWith('.jsonl'))!;
    const path = join(dir, name);
    const { size, mtimeMs } = statSync(path);
    const file = { path, sessionId: name.slice(0, -6), inProjectDir: true, size, mtimeMs };
    const worker = new Worker(built);
    try {
      const reply = await new Promise<ParseReply>((done, fail) => {
        worker.on('message', done);
        worker.on('error', fail);
        worker.on('exit', () => fail(new Error('the thread ended before it answered')));
        worker.postMessage({ file, roots: [fx.project], sharedNames: [] });
      });
      const parsed = await new ClaudeCodeSource(fx.claudeDir).parse(file, [fx.project], { sharedNames: [] });
      expect(parsed.exchanges.length).toBeGreaterThan(0);
      expect(reply).toEqual({ parsed });
    } finally {
      await worker.terminate();
    }
  }, 30_000);

  it('parses a session that is one message of 40 MB, on a thread started as the app starts one', async () => {
    const base = tempDir('session-worker-large-');
    // Not all in one byte a character, as real text is not: such a string takes two.
    const line = (uuid: string, type: string, content: unknown): string =>
      JSON.stringify({ type, cwd: base, timestamp: '2026-10-01T10:00:00Z', uuid, message: { content } });
    const large = join(base, 'large.jsonl');
    const text = 'the queue keeps jobs in Postgres because a lost job is worse \u0416 '.repeat(660_000);
    writeFileSync(
      large,
      [line('u1', 'user', text), line('a1', 'assistant', [{ type: 'text', text: 'It does.' }])].join('\n'),
    );
    const small = join(base, 'small.jsonl');
    writeFileSync(small, line('u2', 'user', 'Why Postgres?'));
    const jobs = [large, small].map((path) => ({
      file: { path, sessionId: path, inProjectDir: true, size: statSync(path).size, mtimeMs: 0 },
      roots: [base],
      sharedNames: [],
    }));
    const ahead = parseAhead(jobs, { workerFile: built, cores: 8, minBytes: 0, availableBytes: 64e9 });
    try {
      const parsed = await ahead!.take(large);
      expect(parsed?.exchanges).toHaveLength(1);
    } finally {
      await ahead!.close();
      rmSync(large);
    }
  }, 120_000);

  it('is the entry the built index worker starts', () => {
    expect(readFileSync(builtFile('main/brain-worker.js'), 'utf8')).toContain('"session-worker.js"');
  });
});
