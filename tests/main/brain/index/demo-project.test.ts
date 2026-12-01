import { tempDir } from '../../../helpers/temp';
import { describe, it, expect } from 'vitest';

import { join } from 'node:path';
import { FAKE, materializeDemo } from '../../../helpers/demo-project';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';

describe('demo project, end to end', () => {
  it('indexes the demo project without mixing projects or storing secrets', async () => {
    const d = materializeDemo(tempDir('demo-'));
    const db = join(d.base, 'index.db');
    const coverage = await syncProject({ git: fakeGit(), projectDir: d.project, dbPath: db, claudeDir: d.claude });

    expect(coverage.sessions).toMatchObject({ included: 2, subagentRuns: 1 });
    expect(coverage.excludedSessions.map((e) => e.sessionId).sort()).toEqual(['mixed', 'old']);
    expect(coverage.suggestedPreviousLocations).toEqual([d.oldLocation]);
    expect(coverage.unknownRecordTypes).toEqual({ 'future-record-kind': 1 });
    expect(coverage.malformedLines).toBe(1);
    expect(coverage.repo.skipped['secret-file']).toBe(1);

    const store = new Store(db);
    try {
      const all = [...store.docs.allTexts()].map((x) => x.text).join('\n');
      for (const marker of [
        'Flamingo',
        'MIXEDSESSION',
        'OLDLOCATION',
        'DUPLICATE REQUEST BLOB',
        FAKE.configKey,
        FAKE.envSecret,
      ]) {
        expect(all, marker).not.toContain(marker);
      }
    } finally {
      store.close();
    }
  });
});
