import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as RedactModule from '../../../../src/main/brain/index/redact';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { understandTools, type AgentTool } from '../../../../src/main/brain/understand/tools';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';

// The writers of the notes are shown the stored lines with the comments blanked by positions that were found on the text as it was parsed. The
// text is redacted before it is parsed (index/repo-index.ts), so those positions belong to the redacted text; the stored lines must be that
// same text. The second pass over a chunk is therefore made on the parts the first pass did not see (the chunk's heading, the symbol names and
// the module names) and never on the lines. The mock below stands for any change a second pass could make to a line: it alters a chunk text
// that begins with a heading, and the first pass (the whole file) is left as it is.
vi.mock('../../../../src/main/brain/index/redact', async (importOriginal) => {
  const real = await importOriginal<typeof RedactModule>();
  return {
    ...real,
    redactTexts: async (texts: string[]): Promise<string[]> =>
      (await real.redactTexts(texts)).map((t) => (t.startsWith('File: ') ? t.replace('ZZSECONDPASS', '[R]') : t)),
  };
});

describe('comment positions and redaction', () => {
  let base = '';
  let project = '';
  let db = '';
  let store: Store;
  const put = (rel: string, text: string): void => {
    const p = join(project, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  };
  const shown = async (rel: string, end: number): Promise<string[]> => {
    const t = understandTools(store, { maxCalls: 100 });
    const tool = t.tools.read_range as AgentTool<unknown>;
    return String(await tool.execute(tool.inputSchema.parse({ path: rel, start: 1, end }), { signal: undefined }))
      .split('\n')
      .slice(1);
  };

  beforeAll(async () => {
    base = tempDir('hd-colredact-');
    project = join(base, 'example');
    db = join(base, 'index.db');
    put(
      'src/a.ts',
      [
        `const token = "${SECRET_SHAPES.npmToken}"; const after = 1; // zzcommentone`,
        'const left = "ZZSECONDPASS"; const right = 2; // zzcommenttwo',
        '',
      ].join('\n'),
    );
    await syncProject({ git: fakeGit(), projectDir: project, dbPath: db, claudeDir: join(base, 'no-claude') });
    store = new Store(db);
  });
  afterAll(() => {
    store.close();
    rmSync(base, { recursive: true, force: true });
  });

  it('blanks the comment on a line whose secret was replaced by a marker, keeping the code and redaction', async () => {
    const out = await shown('src/a.ts', 2);
    expect(out[0]).toBe(
      `1: const token = "[REDACTED:npm-token]"; const after = 1; ${' '.repeat('// zzcommentone'.length)}`,
    );
    expect(out.join('\n')).not.toContain(SECRET_SHAPES.npmToken);
  });

  it('stores the lines as they were parsed, so a change a second pass could make to a line cannot move the comment columns', async () => {
    const out = await shown('src/a.ts', 2);
    expect(out[1]).toBe(`2: const left = "ZZSECONDPASS"; const right = 2; ${' '.repeat('// zzcommenttwo'.length)}`);
  });
});
