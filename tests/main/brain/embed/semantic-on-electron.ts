import { readFileSync } from 'node:fs';
import { app } from 'electron';
import { loadEmbedder } from '../../../../src/main/brain/embed/embedder';
import { embedderWhenLoaded, type SemanticDeps } from '../../../../src/main/services/notes/semantic';

// Electron main process: semantic search is on only when the model actually loads.
const modelDir = process.env.HOWDUNNIT_MODEL_DIR;
if (!modelDir) {
  console.error('semantic-search:off');
  app.exit(1);
}

app.disableHardwareAcceleration();
app
  .whenReady()
  .then(async () => {
    const deps = {
      modelDir: () => modelDir,
      load: loadEmbedder,
      indexPath: () => '',
      exists: () => false,
      open: () => {
        throw new Error('unused');
      },
      notesInUse: () => false,
      sync: async () => ({ embedded: 0, left: 0, stopped: false }),
      now: () => 0,
    } as SemanticDeps;
    const embedder = await embedderWhenLoaded(deps);
    if (!embedder) {
      console.log('semantic-search:off');
      app.exit(1);
      return;
    }
    const text = `${'the scheduler hands work to a pool of workers. '.repeat(40)}closing remark about invoices`;
    const first = await embedder.embed(text, 'passage');
    let identical = first.length === 384;
    for (let i = 0; i < 19; i++) {
      const next = await embedder.embed(text, 'passage');
      if (next.length !== first.length || next.some((value, index) => value !== first[index])) identical = false;
    }
    // Linux only: whether a seccomp filter is active in the process.
    const seccomp =
      process.platform === 'linux'
        ? (readFileSync('/proc/self/status', 'utf8')
            .split('\n')
            .find((line) => line.startsWith('Seccomp:')) ?? 'Seccomp: 0')
        : 'Seccomp: n/a';
    console.log(first.length === 384 ? 'semantic-search:on' : 'semantic-search:off');
    console.log(seccomp);
    console.log(identical ? 'repeats-identical:yes' : 'repeats-identical:no');
    await embedder.close();
    app.exit(first.length === 384 ? 0 : 1);
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    console.log('semantic-search:off');
    app.exit(1);
  });
