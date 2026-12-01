import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Store } from '../../../../../src/main/brain/index/store';
import type { RunAgentOptions, RunAgentResult } from '../../../../../src/main/services/llm/ai-sdk';
import { scriptedNotesRun } from '../../../../e2e/app/notes-scripted';
import {
  buildNotes,
  rebuildPage,
  rebuildSettingsPage,
  MAX_STEP_OUTPUT_TOKENS,
  type BuildResult,
  type NotesBuildDeps,
} from '../../../../../src/main/services/notes/build/orchestrator';
import { TOOL_STOPPED, STORE_STOPPED } from '../../../../../src/main/services/notes/build/messages';
import { buildDeps, giveText, newStore, stagedAgent } from '../../../../helpers/staged-agent';
import { kindOf, onNotes, onSeeded, onStore } from '../../../../helpers/build-scenarios';

// What a build asks a model to do. The ceilings are what threat-model row T15 relies on to bound a build; the tools and their
// input schemas are the contract between the build and the model. Prompt wording is not tested here.

const READ_TOOLS = ['list_tree', 'read_range', 'search', 'find_symbol', 'callers', 'callees'];
type Seen = {
  maxSteps: number;
  maxOutputTokens: number;
  tools: Record<string, { properties: string[]; required: string[] }>;
};

function recorder(inner: (o: RunAgentOptions) => Promise<RunAgentResult>) {
  const seen: Record<string, Seen> = {};
  const run = async (o: RunAgentOptions): Promise<RunAgentResult> => {
    const kind = kindOf(o);
    seen[kind] ??= {
      maxSteps: o.maxSteps,
      maxOutputTokens: o.maxOutputTokens as number,
      tools: Object.fromEntries(
        Object.entries(o.tools).map(([name, t]) => {
          const j = z.toJSONSchema(t.inputSchema) as { properties?: Record<string, unknown>; required?: string[] };
          return [
            name,
            { properties: Object.keys(j.properties ?? {}).sort(), required: [...(j.required ?? [])].sort() },
          ];
        }),
      ),
    };
    return inner(o);
  };
  return { run, seen };
}

describe('what each stage of a build may ask for', () => {
  async function runAll(): Promise<Record<string, Seen>> {
    const first = recorder(scriptedNotesRun(0));
    const store = newStore();
    giveText(store);
    await onStore(store, (s) => buildNotes(buildDeps(s, { run: first.run })));
    const later = recorder(stagedAgent().run);
    await onNotes((s) => rebuildSettingsPage(buildDeps(s, { run: later.run })));
    await onNotes((s) => rebuildPage(buildDeps(s, { run: later.run }), 'billing'));
    return { ...later.seen, ...first.seen };
  }

  it('every run has the step ceiling the threat model quotes and an output ceiling of 8,000 tokens a step', async () => {
    const seen = await runAll();
    const steps = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.maxSteps]));
    expect(steps).toEqual({
      planner: 40,
      trace: 60,
      'page-write': 8,
      'page-single': 30,
      'settings-trace': 60,
      'settings-write': 8,
      system: 30,
    });
    for (const v of Object.values(seen)) expect(v.maxOutputTokens).toBe(MAX_STEP_OUTPUT_TOKENS);
  });

  it('each stage is given exactly the tools it needs: the reading tools while it looks, one hand-in tool to finish', async () => {
    const seen = await runAll();
    const names = (k: string): string[] => Object.keys(seen[k].tools);
    expect(names('planner')).toEqual([...READ_TOOLS, 'submit_map']);
    expect(names('trace')).toEqual([...READ_TOOLS, 'note', 'done_tracing']);
    expect(names('settings-trace')).toEqual([...READ_TOOLS, 'note', 'done_tracing']);
    expect(names('page-single')).toEqual([...READ_TOOLS, 'submit_page']);
    expect(names('system')).toEqual([...READ_TOOLS, 'submit_system']);
    // The writing runs read a range to check a quote and hand in; they cannot search the project again.
    expect(names('page-write')).toEqual(['read_range', 'submit_page']);
    expect(names('settings-write')).toEqual(['read_range', 'submit_settings']);
  });

  it('the input of each tool has the fields the build reads', async () => {
    const seen = await runAll();
    const t = (k: string, n: string) => seen[k].tools[n];
    expect(t('trace', 'read_range')).toEqual({
      properties: ['end', 'path', 'start'],
      required: ['end', 'path', 'start'],
    });
    expect(t('trace', 'search')).toEqual({ properties: ['limit', 'query'], required: ['query'] });
    expect(t('trace', 'note')).toEqual({
      properties: ['end', 'file', 'note', 'start', 'step'],
      required: ['end', 'file', 'note', 'start', 'step'],
    });
    expect(t('trace', 'done_tracing').properties).toEqual([]);
    expect(t('planner', 'submit_map')).toEqual({
      properties: ['settingsFiles', 'systemPicture', 'topics'],
      required: ['systemPicture', 'topics'],
    });
    const page = ['does', 'dependsOn', 'how', 'lead', 'setsUp', 'sources'].sort();
    expect(t('page-write', 'submit_page')).toEqual({ properties: page, required: page });
    expect(t('page-single', 'submit_page')).toEqual({ properties: page, required: page });
    const system = ['boundaries', 'flow', 'lead', 'parts', 'purpose', 'running', 'sources'].sort();
    expect(t('system', 'submit_system')).toEqual({ properties: system, required: system });
    const settings = ['conventions', 'invariants', 'lead', 'settings', 'sources'].sort();
    expect(t('settings-write', 'submit_settings')).toEqual({ properties: settings, required: settings });
  });
});

describe('what the tools answer to a repeated or late hand-in', () => {
  type Tool = { execute: (i: unknown, c: { signal: AbortSignal | undefined }) => Promise<unknown> };
  type Reply = Record<string, unknown> | string;
  /** Runs the stage, then calls each submit tool again, as the model could in a later step, once with no stop and once with the build stopped. */
  function probing(
    inner: (o: RunAgentOptions) => Promise<RunAgentResult>,
    stop: { on: boolean },
    seen: Record<string, Reply>,
    only: string,
  ) {
    return async (o: RunAgentOptions): Promise<RunAgentResult> => {
      const r = await inner(o);
      const kind = kindOf(o);
      // A stop is final for a build, so each build is probed at one kind of run only.
      if (kind !== only) return r;
      for (const n of Object.keys(o.tools).filter((x) => x.startsWith('submit_')))
        seen[`${kind}/${n}/again`] = (await (o.tools[n] as Tool).execute({}, { signal: undefined })) as Reply;
      stop.on = true;
      for (const n of Object.keys(o.tools).filter((x) => x.startsWith('submit_') || x === 'list_tree'))
        seen[`${kind}/${n}/stopped`] = (await (o.tools[n] as Tool).execute({}, { signal: undefined })) as Reply;
      stop.on = false;
      return r;
    };
  }
  const probe =
    (
      stop: { on: boolean },
      seen: Record<string, Reply>,
      only: string,
      build: (d: NotesBuildDeps) => Promise<BuildResult> = buildNotes,
    ) =>
    (s: Store) => {
      stop.on = false;
      return build(buildDeps(s, { run: probing(stagedAgent().run, stop, seen, only), meetingActive: () => stop.on }));
    };

  it.each([
    ['planner', 'submit_map'],
    ['page-single', 'submit_page'],
    ['system', 'submit_system'],
  ])(
    'a second hand-in at the %s run is refused and the tools answer that the build is stopped after the stop',
    async (kind, tool) => {
      const stop = { on: false };
      const seen: Record<string, Reply> = {};
      if (kind === 'planner') await onStore(newStore(), probe(stop, seen, kind));
      else await onSeeded(probe(stop, seen, kind));
      expect(seen[`${kind}/${tool}/again`]).toMatchObject({ stored: false, problem: expect.any(String) });
      expect(seen[`${kind}/${tool}/stopped`]).toBe(TOOL_STOPPED);
      if (seen[`${kind}/list_tree/stopped`] !== undefined) expect(seen[`${kind}/list_tree/stopped`]).toBe(TOOL_STOPPED);
    },
  );

  it('the settings hand-in is refused the same way', async () => {
    const stop = { on: false };
    const seen: Record<string, Reply> = {};
    await onNotes(probe(stop, seen, 'settings-write', rebuildSettingsPage));
    expect(seen['settings-write/submit_settings/again']).toMatchObject({ stored: false, problem: expect.any(String) });
    expect(seen['settings-write/submit_settings/stopped']).toBe(TOOL_STOPPED);
  });

  it('a build stopped while a hand-in is being made stores nothing and says so to the model', async () => {
    const stop = { on: false };
    const flip = async (t: string[]): Promise<string[]> => {
      stop.on = true;
      return t;
    };
    const out: Record<string, unknown> = {};
    await onStore(newStore(), async (s) => {
      const a = stagedAgent();
      await buildNotes(buildDeps(s, { run: a.run, redact: flip, meetingActive: () => stop.on }));
      out.map = a.outputs[0];
      expect(s.topics.all()).toHaveLength(0);
    });
    stop.on = false;
    await onSeeded(async (s) => {
      const a = stagedAgent();
      await buildNotes(buildDeps(s, { run: a.run, redact: flip, meetingActive: () => stop.on }));
      out.page = a.outputs[0];
    });
    expect(out.map).toEqual({ stored: false, problem: STORE_STOPPED });
    expect(out.page).toEqual({ stored: false, problem: STORE_STOPPED });
  });

  it('a map that holds nothing usable is not stored and says which topic was dropped and why', async () => {
    const empty = stagedAgent({ map: { systemPicture: 'x', topics: [] } });
    await onStore(newStore(), (s) => buildNotes(buildDeps(s, { run: empty.run })));
    expect(empty.outputs[0]).toMatchObject({ stored: false, functionalities: 0, dropped: [] });

    const ghost = stagedAgent({
      map: {
        systemPicture: 'x',
        topics: [
          {
            id: 'ghost',
            title: 'Ghost',
            summary: 'Nothing real.',
            importance: 3,
            files: [{ path: 'src/missing.ts', role: 'entry' }],
          },
        ],
      },
    });
    await onStore(newStore(), (s) => buildNotes(buildDeps(s, { run: ghost.run })));
    expect(ghost.outputs[0]).toMatchObject({
      stored: false,
      functionalities: 0,
      dropped: [{ id: 'ghost', reason: 'unknown-files' }],
    });
  });
});
