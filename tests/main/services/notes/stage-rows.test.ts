import { describe, expect, it } from 'vitest';
import { createStageRows } from '../../../../src/main/services/notes/stage-rows';

const clock = (t0 = 1_000): { now: () => number; advance: (ms: number) => void } => {
  let t = t0;
  return { now: () => t, advance: (ms) => void (t += ms) };
};

describe('stage rows', () => {
  it('lists expected stages as waiting, in stage order', () => {
    const r = createStageRows(['system', 'map', 'pages', 'decisions']);
    expect(r.rows()).toEqual([
      { name: 'map', state: 'waiting' },
      { name: 'decisions', state: 'waiting' },
      { name: 'pages', state: 'waiting' },
      { name: 'system', state: 'waiting' },
    ]);
  });

  it('start gives a running row with startedAt from the clock', () => {
    const c = clock(5_000);
    const r = createStageRows(['map', 'pages'], c.now);
    r.start('map');
    expect(r.rows()[0]).toEqual({ name: 'map', state: 'running', startedAt: 5_000 });
    expect(r.rows()[1]).toEqual({ name: 'pages', state: 'waiting' });
  });

  it('a second start ends the first with the time it took', () => {
    const c = clock();
    const r = createStageRows(['map', 'pages'], c.now);
    r.start('map');
    c.advance(1_500);
    r.start('pages');
    expect(r.rows()).toEqual([
      { name: 'map', state: 'done', ms: 1_500 },
      { name: 'pages', state: 'running', startedAt: 2_500 },
    ]);
  });

  it('count keeps done and total after the stage ends', () => {
    const c = clock();
    const r = createStageRows(['pages'], c.now);
    r.start('pages', 20);
    r.count('pages', 7);
    c.advance(10);
    r.end();
    expect(r.rows()).toEqual([{ name: 'pages', state: 'done', ms: 10, done: 7, total: 20 }]);
    r.count('pages', 8, 21);
    expect(r.rows()[0]).toMatchObject({ done: 8, total: 21 });
  });

  it('a stage that starts with a total begins at 0 done', () => {
    const r = createStageRows([], clock().now);
    r.start('history', 4);
    expect(r.rows()).toEqual([{ name: 'history', state: 'running', startedAt: 1_000, done: 0, total: 4 }]);
  });

  it('topics(0) leaves the map row without topics, topics(31) sets it once the map is done', () => {
    const r = createStageRows(['map', 'pages'], clock().now);
    r.start('map');
    r.topics(0);
    r.start('pages');
    expect(r.rows()[0]).not.toHaveProperty('topics');
    r.topics(31);
    expect(r.rows()[0]).toMatchObject({ name: 'map', topics: 31 });
    expect(r.rows()[1]).not.toHaveProperty('topics');
  });

  it('with no expected stages rows() is empty until a stage starts', () => {
    const r = createStageRows([], clock().now);
    expect(r.rows()).toEqual([]);
    r.start('map');
    expect(r.rows()).toHaveLength(1);
  });

  it('end leaves no running row', () => {
    const r = createStageRows(['map'], clock().now);
    r.start('map');
    r.end();
    expect(r.rows().some((x) => x.state === 'running')).toBe(false);
    r.end();
    expect(r.rows()).toHaveLength(1);
  });

  it('dropWaiting removes the rows that never started and keeps the rest', () => {
    const c = clock();
    const r = createStageRows(['map', 'pages', 'system'], c.now);
    r.start('map');
    c.advance(10);
    r.start('pages');
    r.dropWaiting();
    expect(r.rows()).toEqual([
      { name: 'map', state: 'done', ms: 10 },
      { name: 'pages', state: 'running', startedAt: 1_010 },
    ]);
  });

  it('remove takes one row out, even a running one, and a later start lists it again', () => {
    const c = clock();
    const r = createStageRows(['map', 'system'], c.now);
    r.start('system');
    r.remove('system');
    expect(r.rows()).toEqual([{ name: 'map', state: 'waiting' }]);
    r.end();
    expect(r.rows()).toEqual([{ name: 'map', state: 'waiting' }]);
    r.start('system');
    expect(r.rows()).toHaveLength(2);
  });

  it('a stage started twice is listed once', () => {
    const c = clock();
    const r = createStageRows(['map'], c.now);
    r.start('map');
    c.advance(5);
    r.start('map');
    expect(r.rows()).toEqual([{ name: 'map', state: 'running', startedAt: 1_005 }]);
  });

  it('skip shows a stage whose result is already stored as done at once, with no time and no running state', () => {
    const c = clock();
    const r = createStageRows(['map', 'pages'], c.now);
    r.start('map');
    c.advance(40);
    r.skip('map');
    expect(r.rows()[0]).toEqual({ name: 'map', state: 'done' });
    r.start('pages');
    c.advance(100);
    r.skip('pages');
    expect(r.rows()).toEqual([
      { name: 'map', state: 'done' },
      { name: 'pages', state: 'done' },
    ]);
  });

  it('skip of a stage that was not expected adds it as done, and skip does not end another running stage', () => {
    const c = clock();
    const r = createStageRows([], c.now);
    r.start('map');
    r.skip('decisions');
    expect(r.rows()).toEqual([
      { name: 'map', state: 'running', startedAt: 1_000 },
      { name: 'decisions', state: 'done' },
    ]);
  });
});
