import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { runIndexJob, type IndexJobInput } from './index-job';

// Entry of the index worker thread: runs one sync off the main thread. Started by services/project/indexer.ts.
void runIndexJob(
  // The entry of the parse threads is built next to this one.
  { ...(workerData as IndexJobInput), parser: { workerFile: join(__dirname, 'session-worker.js') } },
  (m) => parentPort?.postMessage(m),
);
