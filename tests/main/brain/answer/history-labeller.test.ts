import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { historyLabeller } from '../../../../src/main/brain/answer/pipeline';
import { Store } from '../../../../src/main/brain/index/store';

describe('historyLabeller', () => {
  it('names a commit, a session and a memory note from the index, and returns null for unknown ones', () => {
    const s = new Store(':memory:');
    const sha = 'abcdef1234567890abcdef1234567890abcdef12';
    s.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: sha,
        ts: Date.UTC(2026, 9, 1),
        text: 'Commit abcdef1 (2026-10-01): move jobs to Postgres\nbody',
      },
    ]);
    s.docs.replaceSource('/c/s.jsonl', [
      {
        kind: 'title',
        source: '/c/s.jsonl',
        locator: 's#title',
        ts: Date.UTC(2026, 9, 2),
        text: 'Session: Queue rewrite',
      },
      { kind: 'message', source: '/c/s.jsonl', locator: 's#3', ts: Date.UTC(2026, 9, 2), text: 'we chose skip locked' },
    ]);
    s.docs.replaceSource('/m/m.md', [
      { kind: 'memory', source: '/m/m.md', locator: 'm.md', ts: Date.UTC(2026, 9, 3), text: 'Memory note m.md:\nx' },
    ]);
    const label = historyLabeller(s);
    expect(label({ type: 'commit', sha })).toEqual({ label: 'abcdef1 move jobs to Postgres', date: '2026-10-01' });
    expect(label({ type: 'session', locator: 's#3' })).toEqual({ label: 'Queue rewrite', date: '2026-10-02' });
    expect(label({ type: 'memory', locator: 'm.md' })).toEqual({ label: 'Memory note m.md', date: '2026-10-03' });
    expect(label({ type: 'commit', sha: 'f'.repeat(40) })).toBeNull();
    expect(label({ type: 'session', locator: 'nope#1' })).toBeNull();
    s.close();
  });

  it('names an untitled Cursor chat Cursor session, not Claude Code session', () => {
    const s = new Store(':memory:');
    const source = join('C:\\Users\\someone\\AppData\\Roaming\\Cursor\\User\\globalStorage', 'state.vscdb', 'chat-1');
    s.docs.replaceSource(source, [
      { kind: 'message', source, locator: 'chat-1#u1', ts: Date.UTC(2026, 8, 15), text: 'User: why five retries?' },
    ]);
    const label = historyLabeller(s);
    expect(label({ type: 'session', locator: 'chat-1#u1' })).toEqual({ label: 'Cursor session', date: '2026-09-15' });
    expect(label({ type: 'session', locator: 'chat-1#u1' })?.label).not.toContain('Claude Code');
    s.close();
  });
});
