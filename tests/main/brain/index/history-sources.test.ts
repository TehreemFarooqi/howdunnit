import { tempDir } from '../../../helpers/temp';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HistorySource } from '../../../../src/main/brain/index/sources/types';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';

describe('history sources', () => {
  it('reads every source it is given and reports the first problem', async () => {
    const base = tempDir('hist-src-');
    const dir = join(base, 'proj');
    mkdirSync(dir, { recursive: true });
    const db = join(base, 'index.db');
    const fake: HistorySource = {
      id: 'fake',
      readProblem: async () => undefined,
      owns: (p) => p.startsWith('F:/'),
      discover: async () => ({
        files: [{ path: 'F:/s.jsonl', sessionId: 's', inProjectDir: true, size: 1, mtimeMs: 1 }],
        unreadable: [],
      }),
      parse: async () => ({
        sessionId: 's',
        docs: [{ kind: 'message', source: 'F:/s.jsonl', locator: 's#1', ts: 1, text: 'hello from fake' }],
        cwds: [dir],
        unknownTypes: {},
        malformedLines: 0,
        exchanges: [],
      }),
      memoryDirs: async () => [],
      restrictStored: (d) => d,
    };
    const broken: HistorySource = { ...fake, id: 'broken', readProblem: async () => 'unreadable', owns: () => false };
    const coverage = await syncProject({ git: fakeGit(), projectDir: dir, dbPath: db, sources: [fake, broken] });
    expect(coverage.historyProblem).toBe('unreadable');
    const store = new Store(db);
    try {
      expect(store.docs.docsOf('F:/s.jsonl')[0].text).toBe('hello from fake');
    } finally {
      store.close();
    }
  });

  it('adds up unknown record types named like properties every object has', async () => {
    const base = tempDir('hist-src-');
    const dir = join(base, 'proj');
    mkdirSync(dir, { recursive: true });
    const unknownTypes = JSON.parse('{"constructor": 2, "toString": 1, "__proto__": 3}') as Record<string, number>;
    const fake: HistorySource = {
      id: 'fake',
      readProblem: async () => undefined,
      owns: (p) => p.startsWith('F:/'),
      discover: async () => ({
        files: [{ path: 'F:/s.jsonl', sessionId: 's', inProjectDir: true, size: 1, mtimeMs: 1 }],
        unreadable: [],
      }),
      parse: async () => ({
        sessionId: 's',
        docs: [{ kind: 'message', source: 'F:/s.jsonl', locator: 's#1', ts: 1, text: 'hello' }],
        cwds: [dir],
        unknownTypes,
        malformedLines: 0,
        exchanges: [],
      }),
      memoryDirs: async () => [],
      restrictStored: (d) => d,
    };
    const coverage = await syncProject({
      git: fakeGit(),
      projectDir: dir,
      dbPath: join(base, 'index.db'),
      sources: [fake],
    });
    expect(Object.entries(coverage.unknownRecordTypes)).toEqual([
      ['constructor', 2],
      ['toString', 1],
      ['__proto__', 3],
    ]);
  });
});
