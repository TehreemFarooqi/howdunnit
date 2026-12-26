import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runIndexJob, type IndexJobMessage } from '../../../src/main/brain/index-job';
import { syncProject } from '../../../src/main/brain/sync-project';
import { IndexSchemaError } from '../../../src/main/brain/index/store';
import { tempDir } from '../../helpers/temp';

vi.mock('../../../src/main/brain/sync-project', () => ({ syncProject: vi.fn() }));

async function failed(error: unknown) {
  vi.mocked(syncProject).mockRejectedValueOnce(error);
  const sent: IndexJobMessage[] = [];
  const dir = tempDir('job-problem-');
  await runIndexJob({ projectDir: dir, dbPath: join(dir, 'i.db') }, (m) => sent.push(m));
  return sent.at(-1) as Extract<IndexJobMessage, { type: 'error' }>;
}
const coded = (more: object) => Object.assign(new Error('C:\\secret'), more);

describe('a read that failed for a reason the person can act on', () => {
  it.each([
    ['the disk is full', coded({ code: 'ENOSPC' })],
    ['the database says the disk is full', coded({ code: 'ERR_SQLITE_ERROR', errcode: 13 })],
    ['the index is of another version', new IndexSchemaError('other-version')],
    ['SQLite says the index is damaged', coded({ code: 'ERR_SQLITE_ERROR', errcode: 11 })],
    ['SQLite says the index is no database', coded({ code: 'ERR_SQLITE_ERROR', errcode: 26 })],
  ])('says so when %s', async (_name, error) => {
    const m = await failed(error);
    expect(m.actionable).toBe(true);
    expect(m.message).not.toMatch(/secret|ENOSPC|SQLITE/);
  });

  it('gives a full disk and another version their own sentences', async () => {
    const full = await failed(coded({ code: 'ENOSPC' }));
    const other = await failed(new IndexSchemaError('other-version'));
    expect(full.message).not.toBe(other.message);
    expect(other.message).toContain('Remove project');
  });

  it('says of a damaged index what helps', async () => {
    expect((await failed(coded({ errcode: 267 }))).message).toMatch(/damaged.*Remove project/);
  });

  it('keeps the general message for any other failure', async () => {
    const m = await failed(coded({ code: 'EPERM' }));
    expect(m).toEqual({ type: 'error', message: 'Indexing failed (EPERM)' });
  });
});
