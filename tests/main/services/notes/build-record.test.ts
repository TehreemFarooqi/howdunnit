import { tempDir } from '../../../helpers/temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { BUILD_RUN_KEY, readBuildRecord, recordBuild } from '../../../../src/main/services/notes/build-record';

let dir = '';
let store: Store;
beforeEach(() => {
  dir = tempDir('hd-build-record-');
  store = new Store(join(dir, 'index.db'));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const result = { msUntilReady: 700_000, msTotal: 750_000, spentUsd: 4.87, pages: { written: 13, planned: 12 } };

describe('the record of a finished build', () => {
  it('is stored under one key with times, estimated cost, pages and code files, and nothing else', () => {
    store.meta.set('coverage', JSON.stringify({ repo: { files: 62 } }));
    recordBuild(store, result, { priced: true, now: 1_700_000_000_000 });
    expect(JSON.parse(store.meta.get(BUILD_RUN_KEY)!)).toEqual({
      endedAt: 1_700_000_000_000,
      msUntilReady: 700_000,
      msTotal: 750_000,
      estimatedUsd: 4.87,
      pages: 13,
      codeFiles: 62,
    });
    expect(readBuildRecord(store)).toEqual({
      endedAt: 1_700_000_000_000,
      msUntilReady: 700_000,
      msTotal: 750_000,
      estimatedUsd: 4.87,
      pages: 13,
      codeFiles: 62,
    });
  });

  it('has no cost when the provider is unpriced, and no file count when the index has no coverage', () => {
    recordBuild(store, result, { priced: false, now: 5 });
    expect(readBuildRecord(store)).toEqual({
      endedAt: 5,
      msUntilReady: 700_000,
      msTotal: 750_000,
      estimatedUsd: null,
      pages: 13,
      codeFiles: null,
    });
  });

  it('a later build replaces the record', () => {
    recordBuild(store, result, { priced: true, now: 1 });
    recordBuild(store, { ...result, msTotal: 9 }, { priced: true, now: 2 });
    expect(readBuildRecord(store)).toMatchObject({ endedAt: 2, msTotal: 9 });
  });

  it('a missing, damaged or wrongly shaped record reads as none', () => {
    expect(readBuildRecord(store)).toBeNull();
    store.meta.set(BUILD_RUN_KEY, '{not json');
    expect(readBuildRecord(store)).toBeNull();
    store.meta.set(BUILD_RUN_KEY, JSON.stringify({ endedAt: 'x' }));
    expect(readBuildRecord(store)).toBeNull();
  });
});

describe('the stop record and the stored spend', () => {
  it('round-trips a stop record, and reads a damaged or incomplete one as none', async () => {
    const { Store } = await import('../../../../src/main/brain/index/store');
    const { writeStopRecord, readStopRecord, saveSpent, readSpent, clearBuildState } =
      await import('../../../../src/main/services/notes/build-record');
    const store = new Store(':memory:');
    expect(readStopRecord(store)).toBeNull();
    writeStopRecord(store, {
      reason: 'error',
      message: 'Stopped.',
      spentUsd: 0.24,
      written: 3,
      pages: { written: 3, planned: 5 },
      historyRemaining: 7,
    });
    expect(readStopRecord(store)).toEqual({
      reason: 'error',
      message: 'Stopped.',
      spentUsd: 0.24,
      written: 3,
      pages: { written: 3, planned: 5 },
      historyRemaining: 7,
    });
    store.meta.set('build-last', '{"reason":1}');
    expect(readStopRecord(store)).toBeNull();
    store.meta.set('build-last', 'not json');
    expect(readStopRecord(store)).toBeNull();
    expect(readSpent(store)).toBe(0);
    saveSpent(store, 0.5);
    expect(readSpent(store)).toBe(0.5);
    saveSpent(store, Number.POSITIVE_INFINITY);
    expect(readSpent(store)).toBe(0.5);
    clearBuildState(store);
    expect(readSpent(store)).toBe(0);
    store.close();
  });
});
