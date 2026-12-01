import { parentPort, workerData } from 'node:worker_threads';
import { parseTree, type GrammarId } from '../../src/main/brain/index/parse/runtime';

void (async () => {
  const t = await parseTree((workerData as { grammar: GrammarId }).grammar, (workerData as { text: string }).text);
  parentPort?.postMessage(t ? { type: t.root.type, hasError: t.root.hasError } : null);
  t?.dispose();
})();
