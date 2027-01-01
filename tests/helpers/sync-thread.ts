import { workerData } from 'node:worker_threads';
import { syncIndex, type SyncOptions } from '../../src/main/brain/index/sync';
import { fakeGit } from './fake-git';

// A sync run as a thread of its own, as the app's index worker runs one, so that a test can terminate it.
void syncIndex({ ...(workerData as SyncOptions), git: fakeGit() });
