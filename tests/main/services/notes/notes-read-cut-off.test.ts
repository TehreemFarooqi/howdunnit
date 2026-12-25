import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { NotesService } from '../../../../src/main/services/notes/notes';
import { guideAgent } from '../../../helpers/guide-agent';
import { tempDir } from '../../../helpers/temp';

const PARTS = ['sorter', 'shipper', 'billing', 'packer'].map((n) => ({ title: n, file: `src/${n}.py` }));

describe('a full re-read of a prepared project that did not end', () => {
  it('leaves the notes, and preparing again goes on from them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const base = tempDir('cut-off-');
    const folder = join(base, 'p');
    mkdirSync(join(folder, 'src'), { recursive: true });
    for (const p of PARTS) writeFileSync(join(folder, p.file), 'def work(x):\n    return x + 1\n');
    const dbPath = join(base, 'i.db');
    const sync = (progress?: Parameters<typeof syncProject>[0]['progress']) =>
      syncProject({ projectDir: folder, dbPath, claudeDir: join(base, 'c'), cursorDir: join(base, 'u'), progress });
    const agent = guideAgent({ parts: PARTS });
    const svc = new NotesService({
      project: () => ({ id: 'p1', name: 'p' }),
      openStore: () => new Store(dbPath),
      provider: () => 'anthropic',
      llm: () => ({ provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k', pricing: 'known' }),
      isIndexing: () => false,
      meetingActive: () => false,
      run: agent.run,
    });
    const prepare = async () => {
      svc.grantConsent('p1');
      await svc.build('p1');
      await vi.waitFor(() => expect(svc.status('p1').running).toBe(false), { timeout: 10_000 });
      return svc.status('p1');
    };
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
