import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { Store } from '../../../../src/main/brain/index/store';

// Neutral canary values, not shaped like credentials.
const ENV_CANARY = 'canary-env-value-8841';
const JSON_CANARY = 'canary-json-value-7752';
const PY_CANARY = 'canary-py-value-6630';

let base = '';
let project = '';
let store: Store;

const put = (rel: string, text: string): void => {
  const p = join(project, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

const QUEUE = [
  '// Job queue.',
  'export function claimJobs(limit: number) {',
  '  return limit;',
  '}',
  '',
  'export function releaseJobs() {',
  '  return 0;',
  '}',
].join('\n');

beforeAll(async () => {
  base = tempDir('hd-skipped-');
  project = join(base, 'example');
  put('README.md', '# Example\n\nBilling service.\n');
  put('package.json', '{"name": "example"}\n');
  put('src/queue.ts', QUEUE);
  put('src/big.ts', Array.from({ length: 400 }, (_, i) => `export const value${i} = ${i};`).join('\n'));
  put('.env', `SERVICE_NAME=${ENV_CANARY}\n`);
  put('secrets.json', `{"name": "${JSON_CANARY}"}\n`);
  put('config/secrets.py', `NAME = "${PY_CANARY}"\n`);
  put('.ssh/id_demo', `${ENV_CANARY}\n`);
  const db = join(base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: project, dbPath: db, claudeDir: join(base, 'no-claude') });
  store = new Store(db);
});

afterAll(() => {
  store.close();
  rmSync(base, { recursive: true, force: true });
});

describe('files that hold secrets', () => {
  it('are not indexed, so nothing that reads the index can hand them on', () => {
    const rels = store.fileTable.fileIndexRows().map((r) => r.rel);
    expect(rels).toContain('src/queue.ts');
    for (const bad of ['.env', 'secrets.json', 'config/secrets.py', '.ssh/id_demo']) expect(rels).not.toContain(bad);
  });
});
