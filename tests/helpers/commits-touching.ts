import type { Store } from '../../src/main/brain/index/store';
import { rawSql } from './raw-sql';

/** The commits that changed a file, newest first; the subject is the first line of the commit's stored `git` document. */
export function commitsTouching(
  store: Store,
  rel: string,
  limit: number,
): Array<{ sha: string; ts: number; subject: string }> {
  const rows = rawSql(
    store,
    `SELECT cf.sha AS sha, d.ts AS ts, d.text AS text FROM commit_files cf
       JOIN docs d ON d.source = 'git' AND d.locator = cf.sha
       WHERE cf.path = ? AND d.id = (SELECT MIN(id) FROM docs WHERE source = 'git' AND locator = cf.sha)
       ORDER BY d.ts DESC, d.id ASC LIMIT ?`,
  ).all(rel.replaceAll('\\', '/'), limit) as Array<{ sha: string; ts: number; text: string }>;
  return rows.map((r) => ({
    sha: r.sha,
    ts: Number(r.ts),
    subject: /^Commit \w+ \([^)]*\): (.*)/.exec(r.text.split('\n')[0])?.[1] ?? '',
  }));
}
