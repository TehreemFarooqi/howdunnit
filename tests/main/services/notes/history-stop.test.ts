import type { NotesStatus } from '../../../../src/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { textHash } from '../../../../src/main/brain/index/store/hash';
import { guidePassageTexts } from '../../../../src/main/brain/lookup/load';
import { DECISION_RULES_VERSION } from '../../../../src/main/brain/understand/decisions';
import { episodePlan } from '../../../../src/main/brain/understand/episodes';
import type { RunAgentOptions } from '../../../../src/main/services/llm/ai-sdk';
import { historyStopFor } from '../../../../src/main/services/notes/build/messages';
import { ACCOUNT_SENTENCES } from '../../../../src/shared/account-reasons';
import { MINING_INSTRUCTIONS } from '../../../../src/main/services/notes/decision-mining';
import { writeStopRecord } from '../../../../src/main/services/notes/build-record';
import { CatchUp, notesCatchUpDeps } from '../../../../src/main/services/notes/catch-up';
import type { Embedder } from '../../../../src/main/brain/embed/embedder';
import { NotesService, type NotesDeps } from '../../../../src/main/services/notes/notes';
import { seedMany } from '../../../helpers/decision-mining';
import { fakeEmbedder } from '../../../helpers/fake-embedder';
import { rawSql } from '../../../helpers/raw-sql';
import {
  dbPath,
  fixtureRun,
  goodRun,
  markHistoryMined,
  setup,
  settled,
  storeRecord,
} from '../../../helpers/notes-service';

// A project that is ready stays ready whatever happens to the history read after that: the build says why it stopped, and
// a meeting only pauses it.

afterEach(() => vi.restoreAllMocks());

const status = (code: number): Error => Object.assign(new Error('provider words'), { statusCode: code });

/** How many pieces of history the index still has to read, from a store of its own, as after a restart. */
function unread(): number {
  const s = new Store(dbPath);
  try {
    return episodePlan(s).episodes.length;
  } finally {
    s.close();
  }
}

type Setup = ReturnType<typeof setup>;

/**
 * A project of 40 commits and a model whose history calls are answered only once the project is ready, each by what
 * `then` does at that moment (null answers it as usual).
 */
function ready(
  then: (s: Setup, call: number) => string | null | Promise<string | null>,
  over: Partial<NotesDeps> = {},
  model: NonNullable<NotesDeps['run']> = goodRun,
) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const store = new Store(dbPath);
  seedMany(store, 40);
  store.close();
  const mining: RunAgentOptions[] = [];
  let isReady = false;
  const s: Setup = setup({
    ...over,
    run: async (opts) => {
      if (opts.instructions !== MINING_INSTRUCTIONS) return model(opts);
      const n = mining.push(opts) - 1;
      // A loaded computer can take more than the second a wait has by default to get a project ready.
      await vi.waitFor(
        () => {
          isReady ||= s.svc.status('p1').progress?.ready === true;
          expect(isReady).toBe(true);
        },
        { timeout: 20_000 },
      );
      const said = await then(s, n);
      if (said === null) return goodRun(opts);
      return { ...(await goodRun(opts)), text: said };
    },
  });
  s.svc.grantConsent('p1');
  return { ...s, mining };
}

async function build(r: ReturnType<typeof ready>): Promise<void> {
  await r.svc.build('p1');
  await settled(r.svc);
}

describe('a build that was ready when the history stopped', () => {
  it.each<[string, string, (s: Setup) => string | null]>([
    ['replies that cannot be used', 'unreadable', () => 'not an object'],
    [
      'requests the provider refuses',
      'request refused',
      () => {
        throw status(400);
      },
    ],
    [
      'a fault of its own',
      'app error',
      () => {
        throw new TypeError('x is not a function');
      },
    ],
    [
      'a key that went',
      'key',
      (s) => {
        s.state.key = null;
        return null;
      },
    ],
    [
      'no credit left',
      'no credit',
      () => {
        throw status(402);
      },
    ],
    [
      'a meeting',
      'meeting',
      (s) => {
        s.state.meeting = true;
        return null;
      },
    ],
    [
      'Stop',
      'cancelled',
      (s) => {
        s.svc.stop('p1');
        return null;
      },
    ],
    [
      'a withdrawn agreement',
      'consent',
      () => {
        storeRecord({ on: false });
        return null;
      },
    ],
  ])('finishes, stays usable and says why: %s', async (_name, code, then) => {
    let done = false;
    const r = ready((s) => {
      // Once is enough for what changes the app; a provider's error meets every call.
      if (done && ['key', 'meeting', 'cancelled', 'consent'].includes(code)) return null;
      done = true;
      return then(s);
    });
    await build(r);
    const left = unread();
    expect(left).toBeGreaterThan(0);
    const after = r.svc.status('p1');
    expect(after.last).toMatchObject({ reason: 'finished', historyStop: { code, message: expect.any(String) } });
    expect(after.pendingHistory).toBe(left);
    expect(after.usable).toBe(code !== 'consent');
    // A restart shows the same. No meeting runs in an app that has just started.
    r.state.meeting = false;
    const restarted = new NotesService(r.deps).status('p1');
    // Only this run of the app goes on by itself after a meeting, so after a restart the meeting's sentence is another.
    if (code === 'meeting') {
      expect(restarted.last?.historyStop?.code).toBe(code);
      expect(restarted.last?.historyStop?.message).not.toBe(after.last?.historyStop?.message);
    } else expect(restarted.last?.historyStop).toEqual(after.last?.historyStop);
    expect(restarted.last?.reason).toBe('finished');
    expect(restarted.pendingHistory).toBe(left);
    expect(restarted.usable).toBe(after.usable);
  });

  it('says nothing of the history when all of it was read', async () => {
    const r = ready(() => null);
    await build(r);
    expect(r.svc.status('p1').last?.historyStop).toBeUndefined();
    expect(unread()).toBe(0);
  });
});

describe('a meeting that stops the history of a ready project', () => {
  /** A meeting starts at the first history call after ready. */
  function interrupted(over: Partial<NotesDeps> = {}) {
    let started = false;
    return ready((s) => {
      if (!started) s.state.meeting = true;
      started = true;
      return null;
    }, over);
  }

  it('is read on when the meeting ends, once', async () => {
    const r = interrupted();
    await build(r);
    const asked = r.mining.length;
    expect(unread()).toBeGreaterThan(0);
    r.state.meeting = false;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(r.mining.length).toBeGreaterThan(asked);
    expect(unread()).toBe(0);
    expect(r.svc.status('p1').last?.historyStop).toBeUndefined();
    const all = r.mining.length;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(r.mining).toHaveLength(all);
  });

  it('is read on when the meeting ended before the build had wound down', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const r = ready(async (s, n) => {
      // The first call starts the meeting and is answered, so the pass sees it; the others stay open.
      if (n === 0) s.state.meeting = true;
      // Every other call stays open, so that the pass cannot run out of pieces before it has seen the meeting.
      else await held;
      return null;
    });
    await r.svc.build('p1');
    await vi.waitFor(() => expect(r.mining.length).toBeGreaterThanOrEqual(4), { timeout: 20_000 });
    // The pass has seen the meeting once the calls still open are aborted.
    await vi.waitFor(() => expect(r.mining[1].signal?.aborted).toBe(true), { timeout: 20_000 });
    expect(r.svc.status('p1').running).toBe(true);
    r.state.meeting = false;
    r.svc.meetingEnded();
    release();
    await vi.waitFor(() => expect(unread()).toBe(0));
    await settled(r.svc);
  });

  /** Nothing more is asked after `meetingEnded`. */
  async function stays(r: ReturnType<typeof ready>, svc = r.svc): Promise<void> {
    const asked = r.mining.length;
    r.state.meeting = false;
    svc.meetingEnded();
    await settled(svc);
    expect(r.mining).toHaveLength(asked);
    expect(unread()).toBeGreaterThan(0);
  }

  it('is not read on after a restart of the app', async () => {
    const r = interrupted();
    await build(r);
    await stays(r, new NotesService(r.deps));
  });

  it('is not read on when the agreement went meanwhile', async () => {
    const r = interrupted();
    await build(r);
    storeRecord({ on: false });
    await stays(r);
  });

  it('is not read on when the person pressed Stop', async () => {
    const r = interrupted();
    await build(r);
    r.svc.stop('p1');
    await stays(r);
  });

  it('says why when it cannot be read on', async () => {
    const r = interrupted();
    await build(r);
    r.state.key = null;
    await stays(r);
    const last = r.svc.status('p1').last;
    expect(last).toMatchObject({ reason: 'finished', historyStop: { code: 'key' } });
    expect(new NotesService(r.deps).status('p1').last?.historyStop).toEqual(last?.historyStop);
  });

  it('keeps the project ready when the key is refused as the reading goes on', async () => {
    let refuse = false;
    let started = false;
    const r = ready((s) => {
      if (refuse) throw status(401);
      if (!started) s.state.meeting = true;
      started = true;
      return null;
    });
    await build(r);
    refuse = true;
    r.state.meeting = false;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(r.svc.status('p1').last).toMatchObject({ reason: 'finished', historyStop: { code: 'auth' } });
  });

  it('is not read on once the app is quitting, and keeps saying a meeting stopped it', async () => {
    const r = interrupted();
    await build(r);
    r.svc.quitting();
    await stays(r);
    const restarted = new NotesService(r.deps).status('p1');
    expect(restarted.last).toMatchObject({ reason: 'finished', historyStop: { code: 'meeting' } });
  });

  it('is not read on when the app quits while the build is still winding down', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const r = ready(async (s, n) => {
      if (n === 0) s.state.meeting = true;
      // Every other call stays open, so that the pass cannot run out of pieces before it has seen the meeting.
      else await held;
      return null;
    });
    await r.svc.build('p1');
    await vi.waitFor(() => expect(r.mining.length).toBeGreaterThanOrEqual(4), { timeout: 20_000 });
    await vi.waitFor(() => expect(r.mining[1].signal?.aborted).toBe(true), { timeout: 20_000 });
    r.svc.quitting();
    r.state.meeting = false;
    r.svc.meetingEnded();
    const asked = r.mining.length;
    release();
    await settled(r.svc);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(r.mining).toHaveLength(asked);
    expect(r.svc.status('p1').last?.historyStop?.code).toBe('meeting');
  });

  /** A project paused by a meeting, whose plan check on resume waits until it is let go. */
  async function resumingSlowly() {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let slow = false;
    const r = interrupted({
      plan: async () => {
        if (slow) await held;
        return { kind: 'none' as const };
      },
    });
    await build(r);
    slow = true;
    r.state.meeting = false;
    r.svc.meetingEnded();
    return { r, release };
  }

  it('says the person stopped it when Stop is pressed during the check before it goes on', async () => {
    const { r, release } = await resumingSlowly();
    const asked = r.mining.length;
    r.svc.stop('p1');
    release();
    await settled(r.svc);
    expect(r.mining).toHaveLength(asked);
    expect(r.svc.status('p1').last?.historyStop?.code).toBe('cancelled');
    expect(new NotesService(r.deps).status('p1').last?.historyStop?.code).toBe('cancelled');
  });

  it('starts nothing when the app quits during the check before it goes on', async () => {
    const { r, release } = await resumingSlowly();
    const asked = r.mining.length;
    r.svc.quitting();
    release();
    await settled(r.svc);
    expect(r.mining).toHaveLength(asked);
    expect(new NotesService(r.deps).status('p1').last?.historyStop?.code).toBe('meeting');
  });

  it('starts nothing while Windows asks whether the session may end, and goes on when it stays', async () => {
    const r = interrupted();
    await build(r);
    const asked = r.mining.length;
    r.svc.sessionEndAsked();
    r.state.meeting = false;
    r.svc.meetingEnded();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(r.mining).toHaveLength(asked);
    r.svc.sessionStays();
    await settled(r.svc);
    expect(r.mining.length).toBeGreaterThan(asked);
    expect(unread()).toBe(0);
  });

  it('holds a preparation whose check is open when Windows asks, and goes on when the session stays', async () => {
    const { r, release } = await resumingSlowly();
    const asked = r.mining.length;
    r.svc.sessionEndAsked();
    release();
    await settled(r.svc);
    expect(r.mining).toHaveLength(asked);
    r.svc.sessionStays();
    await settled(r.svc);
    expect(r.mining.length).toBeGreaterThan(asked);
    expect(unread()).toBe(0);
  });

  it('says the person stopped it when Stop is pressed while the check is open and Windows asks', async () => {
    const { r, release } = await resumingSlowly();
    const asked = r.mining.length;
    r.svc.sessionEndAsked();
    r.svc.stop('p1');
    release();
    await settled(r.svc);
    expect(new NotesService(r.deps).status('p1').last?.historyStop?.code).toBe('cancelled');
    r.svc.sessionStays();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(r.mining).toHaveLength(asked);
  });

  it('starts nothing when the session ends after it was asked', async () => {
    const r = interrupted();
    await build(r);
    const asked = r.mining.length;
    r.svc.sessionEndAsked();
    r.svc.quitting();
    r.state.meeting = false;
    r.svc.meetingEnded();
    r.svc.sessionStays();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(r.mining).toHaveLength(asked);
  });

  it('does not show that there is no plan once the account was read as having one', async () => {
    let refuse = false;
    let hasPlan = false;
    const r = interrupted({
      plan: async () => (refuse ? { kind: 'refused', reason: 'account_pending' } : { kind: 'none' }),
      hasPlan: () => hasPlan,
    });
    await build(r);
    refuse = true;
    r.state.meeting = false;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(r.svc.status('p1').last?.historyStop?.code).toBe('plan');
    expect(new NotesService(r.deps).status('p1').last?.historyStop?.code).toBe('plan');
    hasPlan = true;
    expect(r.svc.status('p1').last).toBeDefined();
    expect(r.svc.status('p1').last?.historyStop).toBeUndefined();
    expect(new NotesService(r.deps).status('p1').last?.historyStop).toBeUndefined();
  });

  it('says to sign in when the account is signed out as it would go on', async () => {
    const r = interrupted();
    await build(r);
    r.state.provider = 'howdunnit';
    r.state.key = null;
    const asked = r.mining.length;
    r.state.meeting = false;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(r.mining).toHaveLength(asked);
    const stop = r.svc.status('p1').last?.historyStop;
    expect(stop?.code).toBe('sign-in');
    expect(stop?.message).toContain('Sign in');
  });

  it('does not start a build again that it stopped before ready', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const calls: string[] = [];
    const s = setup({
      run: async (opts) => {
        calls.push(opts.instructions);
        s.state.meeting = true;
        return goodRun(opts);
      },
    });
    s.svc.grantConsent('p1');
    await s.svc.build('p1');
    await settled(s.svc);
    expect(s.svc.status('p1').last?.reason).toBe('meeting');
    const asked = calls.length;
    s.state.meeting = false;
    s.svc.meetingEnded();
    await settled(s.svc);
    expect(calls).toHaveLength(asked);
  });
});

describe('a preparation that a meeting paused', () => {
  /**
   * A first preparation a meeting stops after ready, and then a part of the guide that is due again. `onResume` sees what
   * is sent from then on.
   */
  async function pausedWithPageDue(over: Partial<NotesDeps> = {}, model?: NonNullable<NotesDeps['run']>) {
    let started = false;
    const r = ready(
      (s) => {
        if (!started) s.state.meeting = true;
        started = true;
        return null;
      },
      over,
      model,
    );
    const sent: string[] = [];
    /** What the card is told while each of those calls runs. */
    const shown: NotesStatus['progress'][] = [];
    const run = r.deps.run!;
    let watching = false;
    r.deps.run = (opts) => {
      if (watching) {
        sent.push(opts.instructions);
        shown.push(r.svc.status('p1').progress);
      }
      return run(opts);
    };
    await build(r);
    const store = new Store(dbPath);
    store.topics.setTopicState(store.topics.all()[0].id, { status: 'planned' });
    store.close();
    watching = true;
    r.state.meeting = false;
    return { r, sent, shown };
  }

  it('goes on with the history only, whatever the account counts of projects', async () => {
    let full = false;
    const { r, sent, shown } = await pausedWithPageDue({
      plan: async () => (full ? { kind: 'plan', projects: { limit: 1, used: 1 } } : { kind: 'none' }),
    });
    full = true;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(sent.length).toBeGreaterThan(0);
    expect(new Set(sent)).toEqual(new Set([MINING_INSTRUCTIONS]));
    // Ready from the first call on, with the history as the row that is running.
    expect(shown[0]).toMatchObject({
      ready: true,
      rows: [expect.objectContaining({ name: 'history', state: 'running' })],
    });
    expect(unread()).toBe(0);
    expect(r.svc.status('p1').last?.historyStop).toBeUndefined();
  });

  it('leaves what the earlier preparation said of its pages', async () => {
    // The closing chapters never come, so the first preparation is finished but not whole.
    const { r } = await pausedWithPageDue(
      {},
      fixtureRun([], { reply: (c) => (c.kind === 'chapters' ? 'nothing' : undefined) }),
    );
    const before = r.svc.status('p1').last!;
    expect(before).toMatchObject({ incomplete: true, historyStop: { code: 'meeting' } });
    r.svc.meetingEnded();
    await settled(r.svc);
    const after = { reason: before.reason, message: before.message, incomplete: true, written: before.written };
    expect(r.svc.status('p1').last).toMatchObject(after);
    expect(r.svc.status('p1').last?.historyStop).toBeUndefined();
    expect(new NotesService(r.deps).status('p1').last).toMatchObject(after);
  });

  it('says how much is left when it cannot go on', async () => {
    const { r } = await pausedWithPageDue();
    r.state.indexing = true;
    const store = new Store(dbPath);
    seedMany(store, 45);
    store.close();
    r.svc.meetingEnded();
    await settled(r.svc);
    const left = unread();
    expect(r.svc.status('p1').last).toMatchObject({ historyRemaining: left, historyStop: { code: 'indexing' } });
    expect(new NotesService(r.deps).status('p1').last?.historyRemaining).toBe(left);
  });

  it('records no second try for a passing fault when it goes on by itself', async () => {
    let bad: string | undefined;
    let fails = 0;
    let met = false;
    const r = ready((s, call) => {
      const message = String(r.mining[call].messages[0].content);
      bad ??= message;
      if (message === bad) {
        fails += 1;
        throw status(520);
      }
      if (fails > 0 && !met) {
        met = true;
        s.state.meeting = true;
      }
      return null;
    });
    await build(r);
    expect(fails).toBe(1);
    expect(unread()).toBeGreaterThan(1);
    r.state.meeting = false;
    r.svc.meetingEnded();
    await settled(r.svc);
    expect(fails).toBe(2);
    // The one piece is still to be read by the next press, not left out.
    expect(unread()).toBe(1);
    expect(r.svc.status('p1').historyLeftOut).toBeFalsy();
  });

  it('pauses a usable project with no page due also when the meeting comes before it is ready', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new Store(dbPath);
    seedMany(store, 40);
    store.close();
    let second = false;
    let busy = true;
    let meet!: () => void;
    const met = new Promise<void>((resolve) => (meet = resolve));
    const s = setup({
      run: async (opts) => {
        if (opts.instructions !== MINING_INSTRUCTIONS) return goodRun(opts);
        // The history is held until the meeting is there.
        if (second) await met;
        if (busy) throw Object.assign(new Error('x'), { statusCode: 402 });
        return goodRun(opts);
      },
      // The files ask for the model before the build is ready.
      embedder: async () => {
        if (second) {
          s.state.meeting = true;
          meet();
        }
        return fakeEmbedder();
      },
    });
    s.svc.grantConsent('p1');
    await s.svc.build('p1');
    await settled(s.svc);
    // The first preparation becomes ready and leaves the history.
    expect(s.svc.status('p1').usable).toBe(true);
    busy = false;
    second = true;
    await s.svc.build('p1');
    await settled(s.svc);
    expect(s.svc.status('p1').last).toMatchObject({ reason: 'finished', historyStop: { code: 'meeting' } });
    second = false;
    s.state.meeting = false;
    s.svc.meetingEnded();
    await settled(s.svc);
    expect(unread()).toBe(0);
  });
});

describe('the reason of a history stop', () => {
  it('speaks of the account, not of answers, when accounts are paused', () => {
    const paused = historyStopFor('account:hosted_paused', 'howdunnit', 'm');
    expect(paused.message).not.toBe(ACCOUNT_SENTENCES.hosted_paused);
    expect(paused.message).toContain('Read the rest');
  });
});

describe('a stored reason that is no longer true', () => {
  /** A project whose stored preparation says history is left for `code`. */
  function stored(code: string) {
    const s = setup();
    const store = new Store(dbPath);
    writeStopRecord(store, {
      reason: 'finished',
      message: '',
      spentUsd: 0,
      written: 0,
      historyStop: { code, message: 'WHAT TO DO' },
    });
    store.close();
    return s;
  }

  it.each(['sign-in', 'account:not_signed_in', 'key', 'no-model'])(
    'is not shown when nothing is missing any more: %s',
    (code) => {
      const s = stored(code);
      const last = s.svc.status('p1').last;
      expect(last).toMatchObject({ reason: 'finished' });
      expect(last?.historyStop).toBeUndefined();
      // Still shown while something is missing.
      s.state.key = null;
      expect(s.svc.status('p1').last?.historyStop?.code).toBe(code);
    },
  );

  it('keeps one that does not rest on a missing key, sign-in or model', () => {
    expect(stored('no credit').svc.status('p1').last?.historyStop?.code).toBe('no credit');
  });

  it('leaves it to the reason the button is greyed for while a meeting runs that stopped nothing', () => {
    const s = stored('meeting');
    s.state.meeting = true;
    expect(s.svc.status('p1').last?.historyStop).toBeUndefined();
  });
});

describe('pieces left out of the history', () => {
  it('are counted in the status, also after a restart', () => {
    const s = setup();
    expect(s.svc.status('p1').historyLeftOut).toBeUndefined();
    const store = new Store(dbPath);
    const [piece] = episodePlan(store).episodes;
    store.decisions.recordEpisodeFailure(piece.id, piece.hash, DECISION_RULES_VERSION);
    store.decisions.recordEpisodeFailure(piece.id, piece.hash, DECISION_RULES_VERSION);
    store.close();
    expect(new NotesService(s.deps).status('p1').historyLeftOut).toBe(1);
  });
});

describe('a usable project whose preparation is stopped while vectors are made', () => {
  it('ends finished through a meeting when every vector is made already', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new Store(dbPath);
    seedMany(store, 40);
    store.close();
    let second = false;
    const r = setup({
      embedder: async () => {
        if (second) r.state.meeting = true;
        return fakeEmbedder();
      },
    });
    r.svc.grantConsent('p1');
    await r.svc.build('p1');
    await settled(r.svc);
    second = true;
    await r.svc.build('p1');
    await settled(r.svc);
    expect(['finished', 'nothing-to-do']).toContain(r.svc.status('p1').last?.reason);
  });

  const vectors = (): number => {
    const s = new Store(dbPath);
    try {
      return (rawSql(s, 'SELECT count(*) AS n FROM text_vectors').get() as { n: number }).n;
    } finally {
      s.close();
    }
  };

  it.each<[string, 'finished' | 'meeting' | 'cancelled', 'catch up' | 'build']>([
    ['Stop', 'cancelled', 'build'],
    ['Stop', 'cancelled', 'catch up'],
    ['a meeting', 'meeting', 'build'],
    ['a meeting', 'meeting', 'catch up'],
  ])('says so after %s (%s), not finished, and the next %s makes them', async (what, reason, next) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let embedder: Embedder | null = null;
    const r = setup({ embedder: async () => embedder });
    r.svc.grantConsent('p1');
    // Without a model the project is prepared, and every vector is still to be made.
    await r.svc.build('p1');
    await settled(r.svc);
    markHistoryMined();
    expect(vectors()).toBe(0);
    const real = fakeEmbedder();
    let asked = 0;
    embedder = {
      ...real,
      embed: (text, kind) => {
        if (++asked === 2) {
          if (what === 'Stop') r.svc.stop('p1');
          else r.state.meeting = true;
        }
        return real.embed(text, kind);
      },
    };
    await r.svc.build('p1');
    await settled(r.svc);
    expect(r.svc.status('p1').last?.reason).toBe(reason);
    const part = vectors();
    r.state.meeting = false;
    embedder = real;
    if (next === 'build') await r.svc.build('p1');
    else
      await new CatchUp({ knows: () => true, index: async () => undefined, ...notesCatchUpDeps(r.svc) }).run(
        'p1',
        () => undefined,
      );
    await settled(r.svc);
    expect(r.svc.status('p1').last?.reason).toBe('finished');
    expect(vectors()).toBeGreaterThan(part);
    expect(r.svc.status('p1').usable).toBe(true);
    // Nothing is left to make.
    const passages = vi.fn(real.embed.bind(real));
    embedder = { ...real, embed: passages };
    await r.svc.build('p1');
    await settled(r.svc);
    expect(passages).not.toHaveBeenCalled();
  });

  it('lets Catch up make the vectors of the guide when only those are missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let stops = false;
    const r = setup({
      embedder: async () => {
        if (stops) r.svc.stop('p1');
        return fakeEmbedder();
      },
    });
    r.svc.grantConsent('p1');
    await r.svc.build('p1');
    await settled(r.svc);
    markHistoryMined();
    await r.svc.build('p1');
    await settled(r.svc);
    const all = vectors();
    const s = new Store(dbPath);
    for (const text of guidePassageTexts(s)) rawSql(s, 'DELETE FROM text_vectors WHERE hash = ?').run(textHash(text));
    s.close();
    expect(vectors()).toBeLessThan(all);
    stops = true;
    await r.svc.build('p1');
    await settled(r.svc);
    expect(r.svc.status('p1').last?.reason).toBe('cancelled');
    stops = false;
    await new CatchUp({ knows: () => true, index: async () => undefined, ...notesCatchUpDeps(r.svc) }).run(
      'p1',
      () => undefined,
    );
    await settled(r.svc);
    expect(vectors()).toBe(all);
  });
});
