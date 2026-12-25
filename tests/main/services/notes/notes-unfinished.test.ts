import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { UserFacingError } from '../../../../src/main/ipc/user-facing-error';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { NotesService } from '../../../../src/main/services/notes/notes';
import { guideAgent, type GuideScript } from '../../../helpers/guide-agent';
import { tempDir } from '../../../helpers/temp';

const PARTS = ['sorter', 'shipper', 'billing', 'packer'].map((n) => ({ title: n, file: `src/${n}.py` }));

async function world(script: GuideScript = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const base = tempDir('cut-off-');
  const folder = join(base, 'p');
  mkdirSync(join(folder, 'src'), { recursive: true });
  for (const p of PARTS) writeFileSync(join(folder, p.file), 'def work(x):\n    return x + 1\n');
  const dbPath = join(base, 'i.db');
  const sync = (progress?: Parameters<typeof syncProject>[0]['progress']) =>
    syncProject({ projectDir: folder, dbPath, claudeDir: join(base, 'c'), cursorDir: join(base, 'u'), progress });
  const agent = guideAgent({ parts: PARTS, ...script });
  const service = () =>
    new NotesService({
      project: () => ({ id: 'p1', name: 'p' }),
      openStore: () => new Store(dbPath),
      provider: () => 'anthropic',
      llm: () => ({ provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k', pricing: 'known' }),
      isIndexing: () => false,
      meetingActive: () => false,
      run: agent.run,
    });
  const svc = service();
  const prepare = async () => {
    svc.grantConsent('p1');
    await svc.build('p1');
    await vi.waitFor(() => expect(svc.status('p1').running).toBe(false), { timeout: 10_000 });
    return svc.status('p1');
  };
  return { folder, dbPath, sync, svc, service, agent, prepare };
}

describe('a full re-read of a prepared project that did not end', () => {
  it('leaves the notes, and preparing again goes on from them', async () => {
    const { dbPath, sync, svc, agent, prepare } = await world();
    await sync();
    const first = await prepare();
    const calls = agent.calls.length;

    // A changed parser version has every file read again; this one ends half way.
    const stored = new Store(dbPath);
    stored.meta.set('index-version', '0');
    stored.close();
    await expect(
      sync((p) => {
        if (p.phase === 'code') throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    expect(svc.status('p1').notes).toEqual(first.notes);

    await sync();
    const again = await prepare();
    expect(agent.calls).toHaveLength(calls);
    expect(again.notes).toEqual(first.notes);
    expect(again.last?.reason).toBe('nothing-to-do');
  });
});

describe('a finished preparation with a part that never came', () => {
  it('keeps what it could name, also after a restart', async () => {
    const { sync, service, prepare } = await world({
      reply: (c) =>
        c.kind === 'parts'
          ? c.titles
              .filter((t) => t !== 'billing')
              .map((t) => `## ${t}\n\nThe work is in \`src/${t}.py\`.`)
              .join('\n\n') || 'nothing'
          : undefined,
    });
    await sync();
    const last = (await prepare()).last!;
    expect(last).toMatchObject({ reason: 'finished', incomplete: true });
    expect(service().status('p1').last).toMatchObject({ reason: 'finished', incomplete: true, message: last.message });
  });
});

describe('a project whose folder holds nothing to read now', () => {
  it('is not prepared again, and nothing is sent', async () => {
    const { folder, sync, svc, agent, prepare } = await world();
    await sync();
    await prepare();
    const calls = agent.calls.length;
    rmSync(join(folder, 'src'), { recursive: true });
    await sync();
    await expect(svc.build('p1')).rejects.toBeInstanceOf(UserFacingError);
    expect(agent.calls).toHaveLength(calls);
  });
});

describe('a disk that fills up while the notes are written', () => {
  it.each<[string, object]>([
    ['as the system says it', { code: 'ENOSPC' }],
    ['as SQLite says it', { errcode: 13 }],
  ])('says so: %s', async (_name, full) => {
    const { sync, prepare } = await world({
      onCall: (c) => {
        if (c.kind === 'opening')
          vi.spyOn(NoteTree.prototype, 'put').mockImplementation(() => {
            throw Object.assign(new Error('full'), full);
          });
      },
    });
    await sync();
    const last = (await prepare()).last!;
    expect(last.reason).toBe('error');
    expect(last.message).toMatch(/disk is full.*Continue preparing/);
    vi.restoreAllMocks();
  });
});
