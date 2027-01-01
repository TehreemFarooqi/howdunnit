import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveTarget } from './cli-target';
import { runVectors } from './cli-vectors';
import { EMBED_MODEL_DIR, loadEmbedder } from './embed/embedder';
import { formatCoverage, formatExtraction, markCursorNoticeDelivered } from './index/coverage';
import { toFtsQuery } from './retrieve/query';
import { retrieve } from './retrieve/retrieve';
import { grammarLoadFailures } from './index/parse/runtime';
import { Store } from './index/store';
import { syncProject } from './sync-project';

const USAGE = `Usage:
  npm run brain -- index <projectDir> [--db <file>] [--claude-dir <dir>] [--previous <oldPath>]... [--exclude <glob>]... [--drop-deleted-history] [--threads <1-4>]
  npm run brain -- search <projectDir> "<question>" [--db <file>] [-k <n>]
  npm run brain -- vectors <projectDir> [--db <file>]

vectors embeds every section of the project notes that have no vector yet, with the model in
resources/models/${EMBED_MODEL_DIR} under the current directory; run it from the repository root.

index parses conversation files on up to four threads, as the app does; --threads 1 parses them one after another.

search returns history hits (conversations, commits, memory notes) only for why questions.`;

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      'claude-dir': { type: 'string' },
      previous: { type: 'string', multiple: true },
      exclude: { type: 'string', multiple: true },
      'drop-deleted-history': { type: 'boolean' },
      threads: { type: 'string' },
      k: { type: 'string', short: 'k' },
    },
  });
  const [cmd, given, ...rest] = positionals;
  if (!given || (cmd !== 'index' && cmd !== 'search' && cmd !== 'vectors')) {
    console.error(USAGE);
    return 2;
  }
  const { dir, dbPath } = resolveTarget(given, values.db);
  if (cmd === 'index') {
    const coverage = await syncProject({
      projectDir: dir,
      dbPath,
      claudeDir: values['claude-dir'],
      previousLocations: values.previous,
      excludeGlobs: values.exclude,
      keepDeletedHistory: !values['drop-deleted-history'],
      parser: {
        workerFile: join(__dirname, 'session-worker.ts'),
        ...(values.threads ? { threads: Number(values.threads) } : {}),
      },
    });
    console.log(formatCoverage(coverage));
    const st = new Store(dbPath);
    try {
      if (coverage.cursorNotice) markCursorNoticeDelivered(st);
      console.log(`  ${formatExtraction(st.fileTable.methodCounts(), grammarLoadFailures())}`);
    } finally {
      st.close();
    }
    return 0;
  }
  if (cmd === 'vectors') {
    const embedder = await loadEmbedder(join(process.cwd(), 'resources', 'models', EMBED_MODEL_DIR));
    const st = new Store(dbPath);
    try {
      return await runVectors(st, embedder, console.log, console.error);
    } finally {
      st.close();
      await embedder.close();
    }
  }
  const question = rest.join(' ');
  if (!toFtsQuery(question)) {
    console.log('Nothing searchable in that question.');
    return 0;
  }
  const store = new Store(dbPath);
  try {
    const started = performance.now();
    const hits = retrieve(store, question, Number(values.k ?? 10));
    const ms = performance.now() - started;
    for (const [i, h] of hits.entries()) {
      console.log(
        `[${i + 1}] ${h.kind} ${new Date(h.ts).toISOString().slice(0, 10)} ${h.source} ${h.locator}\n${h.text.slice(0, 400)}\n`,
      );
    }
    console.log(`${hits.length} results in ${ms.toFixed(1)} ms`);
    return 0;
  } finally {
    store.close();
  }
}

// exitCode rather than exit(): exit() can cut off output still being written to a pipe.
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  },
);
