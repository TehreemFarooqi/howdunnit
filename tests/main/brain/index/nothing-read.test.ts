import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { storedCoverageSummary } from '../../../../src/main/brain/index/coverage';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { tempDir } from '../../../helpers/temp';

async function read(files: Record<string, string>) {
  const root = tempDir('nothing-read-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  const dbPath = join(tempDir('nothing-read-db-'), 'index.db');
  await syncProject({ projectDir: root, dbPath, claudeDir: root + '-c', cursorDir: root + '-u' });
  return storedCoverageSummary(dbPath)!;
}

describe('a folder with nothing the guide can be written from', () => {
  it.each<[string, Record<string, string>]>([
    ['nothing at all', {}],
    ['only pictures', { 'logo.png': '\u0089PNG\r\n\u001a\n\u0000\u0000' }],
    ['only what is never read', { 'node_modules/x/index.js': 'module.exports = 1;\n' }],
    ['only documents, which the guide is not given', { 'README.md': '# A project\n\nIt does things.\n' }],
  ])('is said to hold nothing to read: %s', async (_name, files) => {
    expect(await read(files)).toMatchObject({ codeProblem: expect.any(String), nothingRead: true });
  });

  // The sentence is shown for a folder of documents too, so it cannot say the folder holds nothing readable.
  it('names documents as not enough', async () => {
    const said = (await read({ 'README.md': '# A project\n' })).codeProblem;
    expect(said).toMatch(/code or settings/i);
    expect(said).toMatch(/documents alone are not enough/i);
  });

  it.each<[string, Record<string, string>]>([
    ['code', { 'a.ts': 'export const a = 1;\n' }],
    ['settings', { 'package.json': '{ "name": "a", "version": "1.0.0" }\n' }],
  ])('is not said of a folder with %s', async (_name, files) => {
    expect((await read(files)).codeProblem).toBeUndefined();
  });
});
