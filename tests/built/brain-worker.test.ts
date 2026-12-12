import { tempDir } from '../helpers/temp';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import type { IndexJobMessage } from '../../src/main/brain/index-job';
import { Store } from '../../src/main/brain/index/store';
import { createFixtureProject } from '../helpers/fixture-project';
import { createCursorFixture } from '../helpers/cursor-fixture';
import { builtFile } from '../helpers/built';

const built = builtFile('main/brain-worker.js');

// Runs the built worker entry in plain Node.
describe('built index worker', () => {
  it('indexes a fixture project and posts progress, then done with a path-free summary', async () => {
    const fx = createFixtureProject(tempDir('worker-'));
    const messages: IndexJobMessage[] = [];
    const worker = new Worker(built, {
      workerData: { projectDir: fx.project, dbPath: join(fx.base, 'i.db'), claudeDir: fx.claudeDir },
    });
    await new Promise<void>((done, fail) => {
      worker.on('message', (m: IndexJobMessage) => {
        messages.push(m);
        if (m.type !== 'progress') done();
      });
      worker.on('error', fail);
      worker.on('exit', () => fail(new Error('worker exited before posting done or error')));
    });
    await worker.terminate();
    expect(messages.some((m) => m.type === 'progress')).toBe(true);
    const last = messages.at(-1);
    expect(last).toMatchObject({ type: 'done', summary: { codeFiles: fx.codeFiles, sessions: fx.sessions } });
    expect(JSON.stringify(last)).not.toContain(fx.base);
    // The same index file, read back: the bundled worker parsed with tree-sitter, from the grammar files next to it.
    const s = new Store(join(fx.base, 'i.db'));
    try {
      const queue = s.fileTable.fileIndexRows().find((r) => r.rel === 'src/queue.ts')!;
      expect(queue.method).toBe('tree-sitter');
      expect(s.symbols.symbolsOfFile(queue.id).map((x) => x.name)).toContain('claimJobs');
      expect(s.fileTable.hasCurrentFileIndex()).toBe(true);
    } finally {
      s.close();
    }
  }, 30_000);

  it.skipIf(process.platform !== 'win32')(
    'indexes a Cursor chat inside the built worker',
    async () => {
      const fx = createFixtureProject(tempDir('worker-cursor-'));
      const cursor = join(fx.base, 'cursor');
      const claude = join(fx.base, 'claude-empty');
      mkdirSync(claude, { recursive: true });
      createCursorFixture(cursor, [
        {
          id: 'chat-1',
          name: 'Ledger',
          folder: fx.project,
          bubbles: [
            { role: 'user', text: 'Why does the ledger stay local?', createdAt: '2026-09-15T10:00:00.000Z' },
            {
              role: 'assistant',
              text: 'So the audit never leaves the machine.',
              createdAt: '2026-09-15T10:00:05.000Z',
            },
          ],
        },
      ]);
      const dbPath = join(fx.base, 'i.db');
      const messages: IndexJobMessage[] = [];
      const worker = new Worker(built, {
        workerData: { projectDir: fx.project, dbPath, claudeDir: claude, cursorDir: cursor },
      });
      await new Promise<void>((done, fail) => {
        worker.on('message', (m: IndexJobMessage) => {
          messages.push(m);
          if (m.type !== 'progress') done();
        });
        worker.on('error', fail);
        worker.on('exit', () => fail(new Error('worker exited before posting done or error')));
      });
      await worker.terminate();
      expect(messages.at(-1)).toMatchObject({ type: 'done', summary: { sessions: 1 } });
      const s = new Store(dbPath);
      try {
        const texts = s.files.all('session').flatMap((row) => s.docs.docsOf(row.path).map((d) => d.text));
        expect(texts.join('\n')).toContain('ledger stay local');
      } finally {
        s.close();
      }
    },
    30_000,
  );

  it('keeps the tree-sitter runtime inside the worker entry, next to out/main/grammars (a shared chunk would change __dirname)', () => {
    const entry = readFileSync(built, 'utf8');
    expect(entry).toContain('"grammars"');
    expect(entry).toMatch(/require\("web-tree-sitter"\)/); // external, not an inlined copy
    for (const chunk of entry.match(/require\("\.\/chunks\/[^"]+"\)/g) ?? []) {
      const file = resolve(dirname(built), chunk.slice('require("'.length, -2));
      expect(readFileSync(file, 'utf8'), chunk).not.toContain('__dirname');
    }
    expect(readdirSync(join(dirname(built), 'grammars'))).toHaveLength(12);
  });
});
