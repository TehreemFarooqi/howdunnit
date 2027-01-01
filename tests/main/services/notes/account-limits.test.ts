import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { episodePlan } from '../../../../src/main/brain/understand/episodes';
import type { RunAgentOptions } from '../../../../src/main/services/llm/ai-sdk';
import { noteResetsAt } from '../../../../src/main/services/account/reset-day';
import { CatchUp, notesCatchUpDeps } from '../../../../src/main/services/notes/catch-up';
import { MINING_INSTRUCTIONS } from '../../../../src/main/services/notes/decision-mining';
import { NotesService, type NotesDeps } from '../../../../src/main/services/notes/notes';
import { ACCOUNT_SENTENCES, dayOf } from '../../../../src/shared/account-reasons';
import { writtenBefore } from '../../../helpers/changed';
import { QUOTE1, record, ref, reply, seed, SHA1 } from '../../../helpers/decision-mining';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { homeProject } from '../../../helpers/home-fixtures';
import { dbPath, FN, goodRun, setup, settled } from '../../../helpers/notes-service';
import { rawSql } from '../../../helpers/raw-sql';
import { cardView } from '../../../../src/renderer/app/home/project-card';

// What a preparation does when the account has a limit: what is stored stays, and the card says when it can go on.

vi.mock('../../../../src/shared/flavour', () => ({
  FLAVOUR: 'store',
  accountAvailable: () => true,
  BUILT_SERVER_ORIGIN: null,
}));

const DAY = 24 * 60 * 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  noteResetsAt(null);
});

const refusal = (type: string): Error =>
  Object.assign(new Error('m'), {
    statusCode: 402,
    responseBody: JSON.stringify({ type: 'error', error: { type, message: 'm' } }),
  });

const unread = (): number => {
  const s = new Store(dbPath);
  try {
    return episodePlan(s).episodes.length;
  } finally {
    s.close();
  }
};

/** A project on the account whose history calls are refused as `code` while `limited` is set. */
function limited(
  code: string,
  until: string | null,
  onCall: () => Promise<void> = async () => undefined,
  mined?: string,
) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const state = { limited: true };
  const history: RunAgentOptions[] = [];
  let all = 0;
  const resetsAt = vi.fn(async () => {
    noteResetsAt(until);
    return until;
  });
  const s = setup({
    resetsAt,
    hasKey: () => true,
    run: async (opts) => {
      all++;
      if (opts.instructions !== MINING_INSTRUCTIONS) await onCall();
      if (opts.instructions !== MINING_INSTRUCTIONS) return goodRun(opts);
      history.push(opts);
      if (state.limited) throw refusal(code);
      const done = await goodRun(opts);
      return mined ? { ...done, text: mined } : done;
    },
  } as Partial<NotesDeps>);
  s.state.provider = 'howdunnit';
  s.svc.grantConsent('p1');
  return { ...s, account: state, history, resetsAt, calls: () => all };
}

/** One file of the project is gone since the last read, as the indexer would leave it for Catch up on changes. */
function changeCode(): void {
  const s = new Store(dbPath);
  s.meta.delete('changes-baseline');
  rawSql(s, 'DELETE FROM file_changes').run();
  rawSql(s, 'INSERT OR REPLACE INTO file_changes (rel, change, at) VALUES (?, ?, 1)').run(FN, 'deleted');
  writtenBefore(s, FN);
  s.close();
}

async function build(s: { svc: NotesService }): Promise<void> {
  await s.svc.build('p1');
  await settled(s.svc);
}

const catchUp = (svc: NotesService): CatchUp =>
  new CatchUp({
    ...notesCatchUpDeps(svc),
    knows: () => true,
    index: async () => undefined,
  });

describe('history_waits', () => {
  const until = new Date(Date.now() + 10 * DAY).toISOString();

  it('stops only the history: the project is ready, not stopped or failed, and the card names the day', async () => {
    const s = limited('history_waits', until);
    await build(s);
    const status = s.svc.status('p1');
    expect(status.usable).toBe(true);
    expect(status.last).toMatchObject({ reason: 'finished', historyStop: { code: 'account:history_waits' } });
    expect(status.last?.historyStop?.message).toContain(dayOf(until));
    expect(status.pendingHistory).toBeGreaterThan(0);
  });

  it('does not show the history as read while it is left for later', async () => {
    const shown: string[] = [];
    let watch = async (): Promise<void> => undefined;
    const s = limited('history_waits', until, () => watch());
    watch = async () => {
      // A call of the guide that answers after the history pass has ended sees what the card shows then.
      await new Promise((done) => setTimeout(done, 100));
      for (const row of s.svc.status('p1').progress?.rows ?? []) if (row.name === 'decisions') shown.push(row.state);
    };
    await build(s);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).not.toContain('done');
  });

  it('is asked for the history again by each press of Catch up, also after a restart and before that day', async () => {
    const s = limited('history_waits', until);
    await build(s);
    const again = new NotesService(s.deps);
    for (const svc of [again, again]) {
      const asked = s.history.length;
      expect(await catchUp(svc).run('p1', () => undefined)).toMatchObject({ started: true });
      await settled(svc);
      expect(s.history.length).toBeGreaterThan(asked);
      expect(svc.status('p1')).toMatchObject({
        usable: true,
        running: false,
        last: { reason: 'finished', historyStop: { code: 'account:history_waits' } },
      });
    }
  });

  it('is read by the next press once the account takes it, whatever day it named', async () => {
    const s = limited('history_waits', until);
    await build(s);
    // A raised plan or another account: the day has not come.
    s.account.limited = false;
    await build(s);
    expect(unread()).toBe(0);
    expect(s.svc.status('p1').last?.historyStop).toBeUndefined();
  });

  it('puts what the history says on the pages once it is read', async () => {
    const why = (): number => {
      const s = new Store(dbPath);
      const n = new NoteTree(s)
        .catalogue()
        .filter((c) => new NoteTree(s).node(c.id)?.text.includes('## Why it is this way')).length;
      s.close();
      return n;
    };
    const store = new Store(dbPath);
    seed(store);
    store.close();
    const found = reply(record('Queue on SQLite', QUOTE1, ref(SHA1)));
    const s = limited('history_waits', until, async () => undefined, found);
    await build(s);
    expect(why()).toBe(0);
    s.account.limited = false;
    await build(s);
    expect(why()).toBeGreaterThan(0);
  });

  it('asks for nothing by itself after a refusal', async () => {
    const s = limited('history_waits', until);
    await build(s);
    const asked = s.calls();
    s.svc.onIndexed('p1');
    s.svc.meetingEnded();
    await settled(s.svc);
    expect(s.calls()).toBe(asked);
  });

  it('the card keeps Catch up on changes, which reads the changed code and asks for the history', async () => {
    const s = limited('history_waits', until);
    await build(s);
    const card = () => cardView(homeProject(), s.svc.status('p1'), null, false, Date.now(), null);
    expect(card().fix).toMatchObject({ kind: 'catch-up', disabled: false });
    expect(card().stoppedLine?.text).toContain(dayOf(until));

    changeCode();
    const asked = { history: s.history.length, all: s.calls() };
    expect(await catchUp(s.svc).run('p1', () => undefined)).toMatchObject({ started: true });
    await settled(s.svc);
    expect(s.history.length).toBeGreaterThan(asked.history);
    expect(s.calls() - asked.all).toBeGreaterThan(s.history.length - asked.history);
    expect(card().fix).toMatchObject({ kind: 'catch-up' });
    expect(card().stoppedLine?.text).toContain(dayOf(until));
  });

  // A plan that ends with this month: the account names no day to start again.
  it('names no day when the account names none, and still offers Catch up on changes', async () => {
    const s = limited('history_waits', null);
    await build(s);
    const message = s.svc.status('p1').last?.historyStop?.message;
    expect(message).toBe(ACCOUNT_SENTENCES.history_waits);
    const card = cardView(homeProject(), s.svc.status('p1'), null, false, Date.now(), null);
    expect(card.fix).toMatchObject({ kind: 'catch-up', disabled: false });
    expect(await catchUp(s.svc).run('p1', () => undefined)).toMatchObject({ started: true });
    await settled(s.svc);
  });
});
