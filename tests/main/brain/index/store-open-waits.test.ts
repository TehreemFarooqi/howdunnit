import { once } from 'node:events';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { tempDir } from '../../../helpers/temp';

// A connection that closes holds the file alone for a moment while it writes its log back.
const HOLD = `
const { DatabaseSync } = require('node:sqlite');
const { parentPort, workerData } = require('node:worker_threads');
const db = new DatabaseSync(workerData);
db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT');
parentPort.postMessage('held');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
db.close();
`;

describe('opening an index another connection holds alone for a moment', () => {
  it('waits for it', async () => {
    const path = join(tempDir('store-waits-'), 'x.db');
    new Store(path).close();
    const worker = new Worker(HOLD, { eval: true, workerData: path });
    const ended = once(worker, 'exit');
    await once(worker, 'message');
    new Store(path).close();
    await ended;
  });
});
