import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { buildEvidence } from '../../../../src/main/brain/retrieve/evidence';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import { CursorSyncSource, cursorProject, writeCursorHome } from '../../../helpers/cursor-db';
import { fakeGit } from '../../../helpers/fake-git';

const T1 = '2026-03-01T12:00:00.000Z';
const T2 = '2026-03-01T12:00:05.000Z';

describe('a stored Cursor chat on the answer path', () => {
  it('finds a stored Cursor chat for a why-question and cites its composer id, title and bubble date', async () => {
    const project = cursorProject('cursor-evidence-');
    const id = 'chat-1';
    writeCursorHome(project.userDir, {
      headers: [{ composerId: id, workspaceId: 'w', lastUpdatedAt: 100 }],
      data: [
        {
          composerId: id,
          raw: JSON.stringify({
            name: 'Queue design',
            createdAt: 50,
            workspaceIdentifier: { id: 'w' },
            fullConversationHeadersOnly: [
              { bubbleId: 'u1', type: 1 },
              { bubbleId: 'a1', type: 2 },
            ],
          }),
        },
      ],
      extraKv: [
        {
          key: `bubbleId:${id}:u1`,
          value: JSON.stringify({ _v: 3, type: 1, text: 'Why do we use SKIP LOCKED for the queue?', createdAt: T1 }),
        },
        {
          key: `bubbleId:${id}:a1`,
          value: JSON.stringify({ _v: 3, type: 2, text: 'Because workers share Postgres.', createdAt: T2 }),
        },
      ],
      workspaces: [{ id: 'w', json: { folder: project.folderUri } }],
    });
    await syncProject({
      git: fakeGit(),
      projectDir: project.project,
      dbPath: project.indexPath,
      sources: [new CursorSyncSource(project)],
    });
    const store = new Store(project.indexPath);
    try {
      const hits = retrieve(store, 'Why do we use SKIP LOCKED for the queue?', 8);
      const evidence = buildEvidence(hits, {
        projectDir: project.project,
        sessionTitle: (source) => store.docs.sessionTitle(source),
      });
      const cited = Object.values(evidence.references).find((ref) => ref.kind === 'history');
      expect(cited).toMatchObject({ sessionId: id, title: 'Queue design', date: '2026-03-01' });
    } finally {
      store.close();
    }
  });
});
