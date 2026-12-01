import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ClaudeCodeSource } from '../../../../../src/main/brain/index/sources/claude-code';
import { encodeProjectPath } from '../../../../../src/main/brain/index/paths';
import { failingFs as failing } from '../../../../helpers/failing-fs';
import { tempDir } from '../../../../helpers/temp';

function setup() {
  const base = tempDir('discover-');
  const project = join(base, 'proj');
  mkdirSync(project);
  const claude = join(base, 'claude');
  const dir = join(claude, 'projects', encodeProjectPath(project));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 's1.jsonl'), '{}');
  return { project, claude, dir };
}

describe('ClaudeCodeSource.discover', () => {
  it('lists a project folder it cannot read as unreadable, and none of its files', async () => {
    const t = setup();
    const src = new ClaudeCodeSource(t.claude, failing({ [t.dir]: 'EACCES' }));
    const found = await src.discover([t.project]);
    expect(found.files).toEqual([]);
    expect(found.unreadable).toEqual([t.dir]);
  });

  it('treats a project folder that is gone (ENOENT, ENOTDIR) as neither listed nor unreadable', async () => {
    const t = setup();
    for (const code of ['ENOENT', 'ENOTDIR']) {
      const found = await new ClaudeCodeSource(t.claude, failing({ [t.dir]: code })).discover([t.project]);
      expect(found).toEqual({ files: [], unreadable: [] });
    }
  });

  it('finds nothing and no problem when the config folder does not exist', async () => {
    const t = setup();
    const found = await new ClaudeCodeSource(join(t.claude, 'nope')).discover([t.project]);
    expect(found).toEqual({ files: [], unreadable: [] });
  });

  it('throws when the projects folder cannot be read, so nothing is judged deleted', async () => {
    const t = setup();
    const src = new ClaudeCodeSource(t.claude, failing({ [join(t.claude, 'projects')]: 'EACCES' }));
    await expect(src.discover([t.project])).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('lists a subagents folder it cannot read as unreadable, and skips a missing one', async () => {
    const t = setup();
    mkdirSync(join(t.dir, 'a1', 'subagents'), { recursive: true });
    mkdirSync(join(t.dir, 'a2'));
    const found = await new ClaudeCodeSource(t.claude, failing({ [join(t.dir, 'a1', 'subagents')]: 'EPERM' })).discover(
      [t.project],
    );
    expect(found.files.map((f) => f.sessionId)).toEqual(['s1']);
    expect(found.unreadable).toEqual([join(t.dir, 'a1', 'subagents')]);
  });

  it('skips a file removed after listing, and marks a file it cannot stat as unreadable', async () => {
    const t = setup();
    writeFileSync(join(t.dir, 's2.jsonl'), '{}');
    writeFileSync(join(t.dir, 's3.jsonl'), '{}');
    const fs = failing({ [join(t.dir, 's2.jsonl')]: 'ENOENT', [join(t.dir, 's3.jsonl')]: 'EBUSY' });
    const found = await new ClaudeCodeSource(t.claude, fs).discover([t.project]);
    expect(found.files.map((f) => f.sessionId)).toEqual(['s1']);
    expect(found.unreadable).toEqual([t.dir]);
  });
});
