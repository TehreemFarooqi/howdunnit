import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../../src/main/brain/index/store';
import { syncProject } from '../../../../../src/main/brain/sync-project';
import { getLlmProvider } from '../../../../../src/main/services/llm/registry';
import { cardView } from '../../../../../src/renderer/app/home/project-card';
import { createFixtureProject, type Fixture } from '../../../../helpers/fixture-project';
import { fakeGit } from '../../../../helpers/fake-git';
import { guideAgent, type GuideScript } from '../../../../helpers/guide-agent';
import { coverageSummary, homeProject } from '../../../../helpers/home-fixtures';
import { setup, settled } from '../../../../helpers/notes-service';
import { tempDir } from '../../../../helpers/temp';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: class {},
}));

import { askQuestion, defaultAskDeps } from '../../../../../src/main/services/ask/ask';
import { lookups } from '../../../../../src/main/services/lookup/lookups';

// One small project, prepared and then asked through the Ask with its default lookup, with each way a preparation can be cut
// short in the middle of it. The model is scripted; reading, storing, the card and the request are the app's own.

let fx: Fixture;
let synced: string;
beforeAll(async () => {
  fx = createFixtureProject(tempDir('whole-flow-'));
  synced = join(fx.base, 'synced.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: synced, claudeDir: fx.claudeDir });
});

const PARTS = [
  { title: 'Queue', file: 'src/queue.ts' },
  { title: 'Billing', file: 'src/billing.ts' },
  { title: 'Releases', file: 'src/notes.ts' },
];
const agent = (script: GuideScript = {}) => guideAgent({ parts: PARTS, ...script });

type App = ReturnType<typeof setup>;

/** The app over a fresh copy of the index, with `run` as the model. */
/** The app's lookups hold an index that was asked about, and load it again when a build ends. */
const used: string[] = [];
afterEach(() => {
  for (const db of used.splice(0)) lookups.drop(db);
});

function app(name: string, run: ReturnType<typeof agent>['run']): App & { db: string } {
  const db = join(fx.base, `${name}.db`);
  used.push(db);
  copyFileSync(synced, db);
  const made = setup({ run, openStore: (id) => (id === 'p1' ? new Store(db) : null) });
  return { ...made, db };
}

async function prepare(a: App): Promise<void> {
  a.svc.grantConsent('p1');
  await a.svc.build('p1');
  await settled(a.svc);
}

/** What the project's card shows: its status, the button that goes on, and the message of the last preparation. */
function card(a: App): { status: string; fix: string | null; reason: string | null; message: string | null } {
  const status = a.svc.status('p1');
  const view = cardView(homeProject({ summary: coverageSummary(3) }), status, null);
  return {
    status: view.statusText,
    fix: view.fix?.label ?? null,
    reason: status.last?.reason ?? null,
    message: status.last?.message ?? null,
  };
}

/** The request the Ask makes for a question, as one string; `error` when it makes none. */
async function ask(a: { db: string }, question = 'Where are jobs claimed from the queue?'): Promise<string> {
  let request = '';
  await askQuestion(
    {
      projectId: 'p1',
      question,
      sink: { delta: () => {}, reference: () => {}, done: () => {}, error: (m) => (request = `error: ${m}`) },
    },
    {
      ...defaultAskDeps(),
      project: () => ({ path: fx.project }),
      indexPath: () => a.db,
      settings: () => ({ llm: { provider: 'anthropic', model: 'tiny', maxTokens: 1000 } }),
      capabilities: () => ({ nativeCitations: false }),
      run: async (_sink, requestFor) =>
        void (request = JSON.stringify(requestFor(getLlmProvider('anthropic').capabilities))),
    },
  );
  return request;
}

const stored = (db: string): { notes: string[]; unread: boolean } => {
  const s = new Store(db);
  try {
    return {
      notes: ['system', 'queue', 'billing', 'releases', 'settings'].filter((id) => s.notes.get(id)),
      unread: s.entries.someUnread(),
    };
  } finally {
    s.close();
  }
};
const ALL = ['system', 'queue', 'billing', 'releases', 'settings'];
const refusal = (): never => {
  throw Object.assign(new Error('provider words'), { statusCode: 401 });
};

describe('a small project, prepared and asked', () => {
  it('holds the overview, the explanations, the code and the history in the request', async () => {
    const model = agent();
    const a = app('whole', model.run);
    await prepare(a);
    expect(card(a)).toMatchObject({ status: 'Ready', fix: 'Catch up on changes', reason: 'finished' });
    const request = await ask(a);
    expect(request).toContain('Work comes in, is queued and billed.');
    expect(request).toContain('Work on the queue is done in');
    expect(request).toContain('SKIP LOCKED');
    expect(request).toContain('Choose the job queue design');
  });

  it('stopped and continued: not finished, then ready, asking only for what is missing', async () => {
    const running = {} as { a: ReturnType<typeof app> };
    let stopped = false;
    const model = agent({
      onCall: async (c) => {
        if (stopped || c.kind !== 'chapters') return;
        await vi.waitFor(() => expect(stored(running.a.db).notes).toContain('billing'));
        stopped = true;
        running.a.svc.stop('p1');
      },
    });
    const a = (running.a = app('stopped', model.run));
    await prepare(a);
    expect(card(a)).toMatchObject({ fix: 'Continue preparing', reason: 'cancelled' });
    const before = model.calls.length;
    await a.svc.build('p1');
    await settled(a.svc);
    expect(card(a)).toMatchObject({ status: 'Ready', reason: 'finished' });
    expect(model.calls.slice(before).map((c) => c.kind)).not.toContain('opening');
    expect(stored(a.db)).toEqual({ notes: ALL, unread: false });
  });

  it('a meeting that starts: nothing is asked for after it, and the card offers to continue', async () => {
    const running = {} as { a: ReturnType<typeof app> };
    const model = agent({
      onCall: (c) => {
        if (c.kind === 'parts') running.a.state.meeting = true;
      },
    });
    const a = (running.a = app('meeting', model.run));
    await prepare(a);
    const calls = model.calls.length;
    a.state.meeting = false;
    expect(card(a)).toMatchObject({ fix: 'Continue preparing', reason: 'meeting' });
    await new Promise((r) => setTimeout(r, 50));
    expect(model.calls.length).toBe(calls);
  });

  it('the agreement taken back: the preparation ends, and the Ask sends nothing', async () => {
    const running = {} as { a: ReturnType<typeof app> };
    const model = agent({
      onCall: (c) => {
        if (c.kind !== 'parts') return;
        const s = new Store(running.a.db);
        s.meta.set('notes-consent', JSON.stringify({ on: false, history: true }));
        s.close();
      },
    });
    const a = (running.a = app('agreement', model.run));
    await prepare(a);
    expect(card(a)).toMatchObject({ reason: 'consent' });
    expect(await ask(a)).toMatch(/^error: /);
  });

  it('a provider that refuses every sentence batch: the guide is stored, the card says not finished', async () => {
    const model = agent({ reply: (c) => (c.kind === 'files' ? refusal() : undefined) });
    const a = app('no-sentences', model.run);
    await prepare(a);
    expect(stored(a.db)).toEqual({ notes: ALL, unread: true });
    // As a preparation that ends with a provider's error does: stopped, with its message.
    expect(card(a)).toMatchObject({ status: 'Stopped', fix: 'Continue preparing', reason: 'error' });
  });

  it('a provider that refuses the guide: the files are gone through, and there is no project to ask about', async () => {
    const model = agent({ reply: (c) => (c.kind === 'opening' ? refusal() : undefined) });
    const a = app('no-guide', model.run);
    await prepare(a);
    expect(stored(a.db)).toEqual({ notes: [], unread: false });
    expect(card(a)).toMatchObject({ fix: expect.any(String), reason: 'error' });
    expect(await ask(a)).toMatch(/^error: /);
    const before = model.calls.length;
    const again = agent();
    a.deps.run = again.run;
    await a.svc.build('p1');
    await settled(a.svc);
    expect(before).toBeGreaterThan(1);
    expect(again.calls.map((c) => c.kind)).not.toContain('files');
    expect(card(a)).toMatchObject({ status: 'Ready', reason: 'finished' });
  });
});
