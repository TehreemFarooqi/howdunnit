import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store, type FileIndexInput } from '../../../../../src/main/brain/index/store';
import type { MapDigest } from '../../../../../src/main/brain/understand/map-digest';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { settingsFilesOf, systemPictureOf } from '../../../../../src/main/brain/understand/map';
import type { Topic, TopicFile } from '../../../../../src/main/brain/model/topic';
import type { RunAgentOptions, RunAgentResult } from '../../../../../src/main/services/llm/ai-sdk';
import { estimateCost } from '../../../../../src/main/services/llm/prices';
import { createBuildContext } from '../../../../../src/main/services/notes/build/context';
import { planMap } from '../../../../../src/main/services/notes/build/stage-map';
import type { RunDeps } from '../../../../../src/main/services/notes/build/types';
import { SECRET_SHAPES } from '../../../../helpers/secret-shapes';
import { TOOL_STOPPED } from '../../../../../src/main/services/notes/build/messages';

const MODEL = 'claude-sonnet-5-5';
const FILES = [
  'src/app.ts',
  'src/queue.ts',
  'src/billing.ts',
  'src/deploy.ts',
  'src/extra.ts',
  'src/junk.ts',
  'src/late.ts',
  'tests/queue.test.ts',
];

let store: Store;
beforeEach(() => {
  store = new Store(':memory:');
  for (const rel of FILES) {
    const f: FileIndexInput = {
      path: `/p/${rel}`,
      rel,
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports: [],
    };
    store.fileTable.replaceFileIndex(f);
  }
});
afterEach(() => store.close());

type Call = [string, unknown];
interface Step {
  calls?: Call[];
  in?: number;
  out?: number;
}
const abortError = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });
const usageOf = (i: number, o: number) => ({
  inputTokens: i,
  outputTokens: o,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  estimatedCost: estimateCost(MODEL, i, o),
});

/** A stand-in for runAgent: plays the script with the real tools, reports each step, and rejects like the SDK when aborted. */
function scripted(
  steps: Step[],
  log: { opts: RunAgentOptions[]; outputs: unknown[]; executed: number } = { opts: [], outputs: [], executed: 0 },
): NonNullable<RunDeps['run']> {
  return async (opts) => {
    log.opts.push(opts);
    let n = 0;
    for (const s of steps) {
      if (opts.signal?.aborted) throw abortError();
      for (const [name, input] of s.calls ?? []) {
        const t = opts.tools[name];
        log.executed += 1;
        log.outputs.push(await t.execute(t.inputSchema.parse(input), { signal: opts.signal }));
      }
      opts.onStep?.({
        stepNumber: n++,
        text: '',
        toolCalls: (s.calls ?? []).map(([toolName, input]) => ({ toolName, input })),
        usage: usageOf(s.in ?? 1000, s.out ?? 500),
      });
      if (opts.signal?.aborted && n < steps.length) throw abortError();
    }
    return { text: 'done', toolCalls: [], usage: usageOf(0, 0), stoppedAtStepLimit: false } satisfies RunAgentResult;
  };
}

function context(run: NonNullable<RunDeps['run']>, over: Partial<RunDeps> = {}) {
  const llm = { provider: 'anthropic' as const, model: MODEL, apiKey: 'test-key-value', pricing: 'known' as const };
  const deps: RunDeps = {
    llm: () => llm,
    currentProvider: () => 'anthropic',
    consent: () => ({ on: true }),
    isIndexing: () => false,
    meetingActive: () => false,
    run,
    ...over,
  };
  return createBuildContext(deps, {
    store,
    tree: new NoteTree(store),
    projectName: 'example',
    start: { llm, provider: 'anthropic' },
  });
}

const digest = (
  important: string[] = ['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts'],
): MapDigest => ({ text: 'DIGEST-BODY-MARKER', important, entryPoints: ['src/app.ts'], callStarts: [] });
const rawTopic = (id: string, path: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `Title ${id}`,
  summary: `About ${id}.`,
  importance: 3,
  files: [{ path, role: 'entry' }],
  ...over,
});
const PICTURE = 'The system takes orders, queues them for workers and bills what was done.';
const goodMap = () => ({
  systemPicture: PICTURE,
  topics: [
    rawTopic('queue', 'src/queue.ts'),
    rawTopic('billing', 'src/billing.ts'),
    rawTopic('deploy', 'src/deploy.ts'),
  ],
});
const submit = (m: unknown): Call => ['submit_map', m];
const log0 = () => ({ opts: [] as RunAgentOptions[], outputs: [] as unknown[], executed: 0 });

describe('planMap', () => {
  it('stores the map handed in once, with no tool to assign files afterwards', async () => {
    const log = log0();
    const r = await planMap(context(scripted([{ calls: [submit(goodMap())] }, {}], log)), digest());
    expect(r).toBe('stored');
    expect(log.outputs[0]).toMatchObject({ stored: true, functionalities: 3, dropped: [] });
    expect(
      store.topics
        .all()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['billing', 'deploy', 'queue']);
    expect(store.topics.get('queue')).toMatchObject({ kind: 'functionality' });
    expect(store.topics.topicFiles('queue')).toEqual([{ topicId: 'queue', rel: 'src/queue.ts', role: 'entry' }]);
    expect(log.opts[0].maxSteps).toBe(40);
    expect(Object.keys(log.opts[0].tools).sort()).toEqual([
      'callees',
      'callers',
      'find_symbol',
      'list_tree',
      'read_range',
      'search',
      'submit_map',
    ]);
    expect(log.opts[0].messages[0].content).toContain('DIGEST-BODY-MARKER');
  });

  it('stores the valid entries, drops the invalid ones with their reasons, and sends nothing back to the model', async () => {
    const log = log0();
    const m = goodMap();
    m.topics.push(
      rawTopic('queue', 'src/extra.ts'),
      rawTopic('no-start', 'src/extra.ts', { files: [{ path: 'src/extra.ts', role: 'core' }] }),
      rawTopic('lost', 'src/app.ts', { parent: 'nowhere' }),
    );
    const ctx = context(scripted([{ calls: [submit(m)] }, {}], log));
    expect(await planMap(ctx, digest())).toBe('stored');
    const dropped = [
      { id: 'queue', reason: 'duplicate-id' },
      { id: 'no-start', reason: 'no-entry' },
      { id: 'lost', reason: 'unknown-parent' },
    ];
    expect(log.outputs[0]).toMatchObject({ stored: true, functionalities: 3, dropped });
    expect(ctx.mapDropped).toEqual(dropped);
    expect(
      store.topics
        .all()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['billing', 'deploy', 'queue']);
    expect(log.opts).toHaveLength(1);
  });

  it('refuses a second hand-in and keeps the first', async () => {
    const log = log0();
    const second = { systemPicture: PICTURE, topics: [rawTopic('other', 'src/extra.ts')] };
    expect(await planMap(context(scripted([{ calls: [submit(goodMap()), submit(second)] }, {}], log)), digest())).toBe(
      'stored',
    );
    expect(log.outputs[0]).toMatchObject({ stored: true });
    expect(log.outputs[1]).toMatchObject({ stored: false });
    expect(store.topics.get('other')).toBeUndefined();
  });

  it('keeps one functionality: there is no minimum', async () => {
    expect(
      await planMap(
        context(
          scripted([{ calls: [submit({ systemPicture: PICTURE, topics: [rawTopic('queue', 'src/queue.ts')] })] }, {}]),
        ),
        digest(),
      ),
    ).toBe('stored');
    expect(store.topics.all().map((t) => t.id)).toEqual(['queue']);
  });

  it('ends with failed when nothing valid was handed in, stores nothing and does not take a second hand-in', async () => {
    const log = log0();
    const bad = {
      systemPicture: PICTURE,
      topics: [rawTopic('queue', 'src/queue.ts', { files: [{ path: 'src/queue.ts', role: 'core' }] })],
    };
    const ctx = context(scripted([{ calls: [submit(bad)] }, { calls: [submit(goodMap())] }], log));
    expect(await planMap(ctx, digest())).toBe('failed');
    expect(store.topics.all()).toEqual([]);
    expect(log.outputs[0]).toMatchObject({ stored: false, dropped: [{ id: 'queue', reason: 'no-entry' }] });
    expect(log.outputs[1]).toMatchObject({ stored: false });
    expect(ctx.mapDropped).toEqual([{ id: 'queue', reason: 'no-entry' }]);
  });

  it('ends with failed when the planner hands in nothing', async () => {
    expect(await planMap(context(scripted([{}])), digest())).toBe('failed');
  });

  it('keeps at most 50 dropped entries in the report', async () => {
    const m = {
      systemPicture: PICTURE,
      topics: [
        ...goodMap().topics,
        ...Array.from({ length: 70 }, (_, i) => rawTopic(`bad${i}`, 'src/extra.ts', { files: [] })),
      ],
    };
    const ctx = context(scripted([{ calls: [submit(m)] }, {}]));
    await planMap(ctx, digest());
    expect(ctx.mapDropped).toHaveLength(50);
  });

  it('stores the starting names of an entry file and the settings files', async () => {
    const m = {
      systemPicture: PICTURE,
      topics: [
        rawTopic('queue', 'src/queue.ts', { files: [{ path: 'src/queue.ts', role: 'entry', starts: ['claimJob'] }] }),
      ],
      settingsFiles: ['src/billing.ts', 'src/nowhere.ts'],
    };
    await planMap(context(scripted([{ calls: [submit(m)] }, {}])), digest());
    expect(store.topics.topicFiles('queue')).toEqual([
      { topicId: 'queue', rel: 'src/queue.ts', role: 'entry', starts: ['claimJob'] },
    ]);
    expect(settingsFilesOf(store)).toEqual(['src/billing.ts']);
  });

  it('stores the coverage of the important files', async () => {
    const important = ['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts', 'src/extra.ts', 'src/junk.ts'];
    await planMap(context(scripted([{ calls: [submit(goodMap())] }, {}])), digest(important));
    expect(JSON.parse(store.meta.get('map-coverage')!)).toEqual({
      claimed: 3,
      total: 6,
      unclaimed: ['src/app.ts', 'src/extra.ts', 'src/junk.ts'],
    });
  });

  it('stops a build that was stopped: tools execute nothing and nothing is stored', async () => {
    let indexing = false;
    const log = log0();
    const run = scripted(
      [{ calls: [submit({ systemPicture: PICTURE, topics: [] })] }, { calls: [submit(goodMap())] }, {}],
      log,
    );
    const wrapped: NonNullable<RunDeps['run']> = (o) =>
      run({
        ...o,
        onStep: (s) => {
          indexing = true;
          o.onStep?.(s);
        },
      });
    expect(await planMap(context(wrapped, { isIndexing: () => indexing }), digest())).toBe('indexing');
    expect(store.topics.all()).toEqual([]);
  });

  /** Wraps a run so that `flip` is called right after the n-th tool call of the run, whichever step it is in. */
  const flipAfter =
    (n: number, flip: () => void, run: NonNullable<RunDeps['run']>): NonNullable<RunDeps['run']> =>
    (opts) => {
      let k = 0;
      const tools = Object.fromEntries(
        Object.entries(opts.tools).map(([name, t]) => [
          name,
          {
            ...t,
            execute: async (i: unknown, c: { signal: AbortSignal | undefined }) => {
              const out = await t.execute(i, c);
              if (++k === n) flip();
              return out;
            },
          },
        ]),
      );
      return run({ ...opts, tools });
    };

  it('answers "stopped" to the next tool call of the same step when the stop flag flips inside the step, and stores nothing', async () => {
    let indexing = false;
    const log = log0();
    const run = flipAfter(
      1,
      () => (indexing = true),
      scripted([{ calls: [submit({ systemPicture: PICTURE, topics: [] }), submit(goodMap())] }, {}], log),
    );
    expect(await planMap(context(run, { isIndexing: () => indexing }), digest())).toBe('indexing');
    expect(log.outputs[0]).toMatchObject({ stored: false });
    expect(log.outputs[1]).toBe(TOOL_STOPPED); // the stage wrapper answers for every tool once the build is stopped
    expect(store.topics.all()).toEqual([]);
  });

  it('redacts titles, summaries and aliases before clipping and storing', async () => {
    const secret = SECRET_SHAPES.npmToken;
    const m = goodMap();
    m.topics[0] = rawTopic('queue', 'src/queue.ts', {
      title: `Queue ${secret}`,
      summary: `${'x'.repeat(285)} ${secret}`,
      aliases: [`pickup ${secret}`],
    }) as never;
    await planMap(context(scripted([{ calls: [submit(m)] }, {}])), digest());
    const q = store.topics.get('queue')!;
    for (const text of [q.title, q.summary, ...q.aliases]) expect(text).not.toContain('npm_');
    expect(q.summary.length).toBeLessThanOrEqual(300);
  });

  it('stores the picture of the whole system with the map, redacted and as one paragraph of at most 1,200 characters', async () => {
    const m = {
      ...goodMap(),
      systemPicture: `${'Orders come in and are queued. '.repeat(60)}\n\n${SECRET_SHAPES.npmToken}`,
    };
    await planMap(context(scripted([{ calls: [submit(m)] }, {}])), digest());
    const picture = systemPictureOf(store);
    expect(picture.length).toBeGreaterThan(0);
    expect(picture.length).toBeLessThanOrEqual(1_200);
    expect(picture).not.toContain('npm_');
    expect(picture).not.toContain('\n');
  });

  it('requires the picture in the hand-in', async () => {
    const log = log0();
    const { systemPicture: _drop, ...without } = goodMap();
    void _drop;
    await expect(planMap(context(scripted([{ calls: [submit(without)] }, {}], log)), digest())).resolves.toBe('error');
    expect(store.topics.all()).toHaveLength(0);
  });

  it('redacts the starting names before storing them', async () => {
    const secret = SECRET_SHAPES.npmToken;
    const m = {
      systemPicture: PICTURE,
      topics: [
        rawTopic('queue', 'src/queue.ts', {
          files: [{ path: 'src/queue.ts', role: 'entry', starts: [`claimJob ${secret}`, 'runNext'] }],
        }),
      ],
    };
    await planMap(context(scripted([{ calls: [submit(m)] }, {}])), digest());
    const starts = store.topics.topicFiles('queue')[0].starts ?? [];
    expect(starts).toHaveLength(2);
    expect(starts.join(' ')).not.toContain('npm_');
    expect(starts[1]).toBe('runNext');
  });

  describe('when a map already exists', () => {
    const topic = (id: string): Topic => ({
      id,
      kind: 'functionality',
      parent: null,
      title: `Title ${id}`,
      summary: `About ${id}.`,
      importance: 3,
      aliases: [],
      depth: 1,
      status: 'written',
      updatedAt: 7,
    });
    const seed = (): void => {
      const files: TopicFile[] = [
        { topicId: 'queue', rel: 'src/queue.ts', role: 'core', starts: ['claimJob'] },
        { topicId: 'billing', rel: 'src/billing.ts', role: 'core' },
        { topicId: 'deploy', rel: 'src/deploy.ts', role: 'core' },
      ];
      store.topics.replaceMap(['queue', 'billing', 'deploy'].map(topic), files, [
        { src: 'queue', dst: 'billing', kind: 'related' },
      ]);
      store.meta.set('map-seen', JSON.stringify(['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts']));
    };

    it('calls the planner only for the new important files, and keeps the existing ids, their files and their state', async () => {
      seed();
      const log = log0();
      const added = rawTopic('reports', 'src/extra.ts', { parent: 'queue', dependsOn: ['billing'] });
      const r = await planMap(
        context(scripted([{ calls: [submit({ systemPicture: PICTURE, topics: [added] })] }, {}], log)),
        digest(['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts', 'src/extra.ts', 'src/late.ts']),
      );
      expect(r).toBe('stored');
      const message = log.opts[0].messages[0].content;
      expect(message).toContain('src/extra.ts');
      expect(message).toContain('src/late.ts');
      expect(message).not.toContain('DIGEST-BODY-MARKER');
      expect(message).not.toContain('src/billing.ts');
      expect(Object.keys(log.opts[0].tools)).not.toContain('assign_files');
      expect(
        store.topics
          .all()
          .map((t) => t.id)
          .sort(),
      ).toEqual(['billing', 'deploy', 'queue', 'reports']);
      expect(store.topics.get('queue')).toMatchObject({ depth: 1, status: 'written', updatedAt: 7 });
      expect(store.topics.get('reports')).toMatchObject({ parent: 'queue', status: 'planned' });
      expect(store.topics.topicFiles('queue')).toEqual([
        { topicId: 'queue', rel: 'src/queue.ts', role: 'core', starts: ['claimJob'] },
      ]);
      expect(store.topics.topicEdges('queue')).toContainEqual({ src: 'queue', dst: 'billing', kind: 'related' });
      expect(store.topics.topicEdges('reports')).toContainEqual({ src: 'reports', dst: 'billing', kind: 'depends-on' });
      expect(JSON.parse(store.meta.get('map-seen')!)).toContain('src/extra.ts');
    });

    it('keeps the stored picture of the system when the update hands in none that says anything', async () => {
      seed();
      store.meta.set('map-system-picture', 'The old picture.');
      const important = ['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts', 'src/extra.ts'];
      const log = log0();
      await planMap(
        context(
          scripted(
            [{ calls: [submit({ systemPicture: '   ', topics: [rawTopic('reports', 'src/extra.ts')] })] }, {}],
            log,
          ),
        ),
        digest(important),
      );
      expect(systemPictureOf(store)).toBe('The old picture.');
      expect(String(log.opts[0].messages[0].content)).toContain('The old picture.');
      await planMap(
        context(
          scripted([
            {
              calls: [
                submit({
                  systemPicture: 'The new picture, with reports in it.',
                  topics: [rawTopic('more', 'src/late.ts')],
                }),
              ],
            },
            {},
          ]),
        ),
        digest([...important, 'src/late.ts']),
      );
      expect(systemPictureOf(store)).toBe('The new picture, with reports in it.');
    });

    it('never fails an update: a hand-in with nothing valid, or none at all, leaves the map alone', async () => {
      seed();
      const important = ['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts', 'src/extra.ts'];
      const clash = submit({ systemPicture: PICTURE, topics: [rawTopic('queue', 'src/extra.ts')] });
      const ctx = context(scripted([{ calls: [clash] }, {}]));
      expect(await planMap(ctx, digest(important))).toBe('stored');
      expect(ctx.mapDropped).toEqual([{ id: 'queue', reason: 'duplicate-id' }]);
      expect(await planMap(context(scripted([{}])), digest(important))).toBe('stored');
      expect(
        store.topics
          .all()
          .map((t) => t.id)
          .sort(),
      ).toEqual(['billing', 'deploy', 'queue']);
      expect(store.topics.get('queue')!.title).toBe('Title queue');
    });

    it('marks the offered files as seen when the planner run ends, with a hand-in or without', async () => {
      seed();
      const important = [
        'src/app.ts',
        'src/queue.ts',
        'src/billing.ts',
        'src/deploy.ts',
        'src/extra.ts',
        'src/late.ts',
      ];
      // No hand-in at all: the planner looked at the files and chose none, so they are not offered again.
      expect(await planMap(context(scripted([{}])), digest(important))).toBe('stored');
      expect(JSON.parse(store.meta.get('map-seen')!)).toEqual(expect.arrayContaining(['src/extra.ts', 'src/late.ts']));
      const noCall = log0();
      expect(await planMap(context(scripted([{}], noCall)), digest(important))).toBe('stored');
      expect(noCall.opts).toHaveLength(0);
    });

    it('does not mark the offered files as seen when the run is stopped or fails, so the next build offers them again', async () => {
      seed();
      const seen = store.meta.get('map-seen');
      const important = ['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts', 'src/extra.ts'];
      let indexing = false;
      const stopping: NonNullable<RunDeps['run']> = (o) => {
        indexing = true; // a change that stops the build arrives while the planner works
        return scripted([{ calls: [submit(goodMap())] }, {}])(o);
      };
      expect(await planMap(context(stopping, { isIndexing: () => indexing }), digest(important))).toBe('indexing');
      expect(store.meta.get('map-seen')).toBe(seen);
      const failing: NonNullable<RunDeps['run']> = async () => {
        throw new Error('provider down');
      };
      expect(await planMap(context(failing), digest(important))).not.toBe('stored');
      expect(store.meta.get('map-seen')).toBe(seen);
      const again = log0();
      expect(await planMap(context(scripted([{}], again)), digest(important))).toBe('stored');
      expect(again.opts).toHaveLength(1);
    });

    it('marks the offered files as seen after a hand-in with nothing valid', async () => {
      seed();
      const important = [
        'src/app.ts',
        'src/queue.ts',
        'src/billing.ts',
        'src/deploy.ts',
        'src/extra.ts',
        'src/late.ts',
      ];
      const clash = submit({ systemPicture: PICTURE, topics: [rawTopic('queue', 'src/extra.ts')] });
      expect(await planMap(context(scripted([{ calls: [clash] }, {}])), digest(important))).toBe('stored');
      const marked = JSON.parse(store.meta.get('map-seen')!) as string[];
      expect(marked).toEqual(expect.arrayContaining(['src/extra.ts', 'src/late.ts', 'src/queue.ts']));
      // The next build does not call the planner for them again.
      const log = log0();
      expect(await planMap(context(scripted([{}], log)), digest(important))).toBe('stored');
      expect(log.opts).toHaveLength(0);
    });

    it('does not call the planner when no important file is new', async () => {
      seed();
      const log = log0();
      expect(await planMap(context(scripted([{}], log)), digest())).toBe('stored');
      expect(log.opts).toHaveLength(0);
    });

    it('does not offer a file again once ownership placed it with a functionality', async () => {
      seed();
      store.topics.addTopicFiles([{ topicId: 'billing', rel: 'src/extra.ts', role: 'support' }]);
      const log = log0();
      expect(
        await planMap(
          context(scripted([{}], log)),
          digest(['src/app.ts', 'src/queue.ts', 'src/billing.ts', 'src/deploy.ts', 'src/extra.ts']),
        ),
      ).toBe('stored');
      expect(log.opts).toHaveLength(0);
    });

    it('sets a topic whose files are all gone to dropped', async () => {
      seed();
      store.fileTable.deleteFileIndex('/p/src/deploy.ts');
      await planMap(context(scripted([{}])), digest(['src/app.ts', 'src/queue.ts', 'src/billing.ts']));
      expect(store.topics.get('deploy')!.status).toBe('dropped');
      expect(store.topics.get('queue')!.status).toBe('written');
    });
  });
});
