import { buildDefaultProvider } from '../../../src/shared/providers';
import type { RunAgentOptions, RunAgentResult } from '../../../src/main/services/llm/ai-sdk';
import type { NotesOverrides } from '../../../src/main/services/notes/notes-wiring';

// End-to-end tests stand in for the notes model (handed to the app by install.ts). No Electron imports and no network: the
// scripted run hands fixed text to the real submit tools of each stage, so the real validation and storage still run.

// The system page is handed in as prose under a lead and five headings, with the files and lines it rests on.
const FIXTURE_SYSTEM = {
  lead: 'A small billing service that runs jobs from a Postgres queue.',
  purpose: 'It exists so that billing jobs are queued and run by workers, one worker for each job.',
  flow: 'A job is queued, a worker claims it, the worker runs it and the job is marked done.',
  parts: 'The queue file holds the claiming of jobs, and the billing file adds up an invoice.',
  boundaries: 'The workers talk to the Postgres queue and to nothing else.',
  running: 'It runs as one process that starts its workers.',
  sources: [
    { file: 'src/queue.ts', start: 1, end: 13, part: 'lead' },
    { file: 'src/queue.ts', start: 1, end: 13, part: 'flow' },
  ],
};
// A page is handed in as prose under a lead and four headings, with the files and lines it rests on.
const FIXTURE_PAGE = {
  lead: 'Workers claim queued jobs so they never block each other.',
  does: 'A worker asks the queue for the next job and the queue gives each job to one worker only.',
  how: 'Workers claim queued jobs with SKIP LOCKED so they never block each other, then run the job and mark it done.',
  setsUp: 'It registers nothing at start; the workers are started by the process that owns them.',
  dependsOn: 'It depends on the Postgres database that holds the queue.',
  sources: [
    { file: 'src/queue.ts', start: 7, end: 13, part: 'lead' },
    { file: 'src/queue.ts', start: 7, end: 13, part: 'how' },
  ],
};
// The map of the synthetic fixture project: one topic per indexed source file.
const FIXTURE_MAP = {
  systemPicture: 'Jobs are queued, workers claim and run them, and billing adds up what was done.',
  topics: [
    {
      id: 'job-queue',
      title: 'Job queue',
      summary: 'Workers claim queued jobs.',
      importance: 5,
      files: [{ path: 'src/queue.ts', role: 'entry' }],
    },
    {
      id: 'billing',
      title: 'Billing',
      summary: 'Totals an invoice.',
      importance: 4,
      files: [{ path: 'src/billing.ts', role: 'entry' }],
    },
    {
      id: 'release-notes',
      title: 'Release notes',
      summary: 'The release marker.',
      importance: 2,
      files: [{ path: 'src/notes.ts', role: 'entry' }],
    },
  ],
};

type Tool = { execute: (i: unknown, c: { signal: AbortSignal | undefined }) => unknown };

/** The source files under `src/` as the stage's own list_tree tool shows them (the fixture project, or any other small project of the e2e tests). */
async function sourceFiles(
  tools: Record<string, Tool | undefined>,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const listed = String((await tools.list_tree?.execute({ dir: 'src' }, { signal })) ?? '');
  return [...new Set([...listed.matchAll(/([\w.-]+\.(?:ts|js|py))/g)].map((m) => `src/${m[1]}`))];
}

const genericTitle = (file: string): string => file.replace(/^src\//, '').replace(/\.\w+$/, '');
const genericPage = (file: string): unknown => ({
  lead: `The work of this part is in ${file}, and this page says so.`,
  does: `Whoever uses the project starts it, and the work is done by the code in ${file}.`,
  how: `It is written in ${file}, which is read from the top to the bottom when it runs.`,
  setsUp: `Nothing is set up beyond what ${file} does when it runs.`,
  dependsOn: 'Nothing else is depended on.',
  sources: [
    { file, start: 1, end: 1, part: 'lead' },
    { file, start: 1, end: 1, part: 'how' },
  ],
});
const genericSystem = (file: string): unknown => ({
  lead: `A small project whose code is in ${file}, and this page says so.`,
  purpose: `Whoever uses the project starts it, and the work is done by the code in ${file}.`,
  flow: `It is written in ${file}, which is read from the top to the bottom when it runs.`,
  parts: `The only part is ${file}.`,
  boundaries: 'It talks to nothing else.',
  running: 'It runs when it is started.',
  sources: [
    { file, start: 1, end: 1, part: 'lead' },
    { file, start: 1, end: 1, part: 'flow' },
  ],
});

const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('The agent run was aborted.', 'AbortError'));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => (clearTimeout(timer), reject(new DOMException('The agent run was aborted.', 'AbortError'))),
      { once: true },
    );
  });

/**
 * A stand-in for the agent loop that plays every stage of the staged build about the synthetic fixture project
 * (tests/helpers/fixture-project.ts): the planner hands in a map of three topics, the system writer a system page, the page
 * writer a page, and a history read finds no decisions. It looks at which submit tool the stage offers. `pauseMs` is waited before each submission so a test can
 * watch the progress move.
 */
export function scriptedNotesRun(pauseMs: number): (opts: RunAgentOptions) => Promise<RunAgentResult> {
  return async (opts) => {
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0 };
    const tools = opts.tools as Record<string, Tool | undefined>;
    // A history read is the one call with no tools: it hands back the decisions it found, here none, as a model would.
    if (Object.keys(tools).length === 0) {
      opts.onStep?.({ stepNumber: 1, text: '{"decisions": []}', toolCalls: [], usage });
      return { text: '{"decisions": []}', toolCalls: [], usage, stoppedAtStepLimit: false };
    }
    const submission: Array<[string, unknown]> = [];
    // The fixture project has its own scripted text; any other project gets one topic per source file, with text that cites its first file.
    const files = await sourceFiles(tools, opts.signal);
    const fixture = files.includes('src/queue.ts');
    if (tools.submit_map) {
      submission.push([
        'submit_map',
        fixture || files.length === 0
          ? FIXTURE_MAP
          : {
              systemPicture: `The code of the project is in ${files.length} files, and each is described on its own.`,
              topics: files.map((f, i) => ({
                id: genericTitle(f),
                title: genericTitle(f),
                summary: `The code in ${f}.`,
                importance: Math.max(1, 5 - i),
                files: [{ path: f, role: 'entry' }],
              })),
            },
      ]);
    } else if (tools.submit_system) {
      submission.push(['submit_system', fixture || files.length === 0 ? FIXTURE_SYSTEM : genericSystem(files[0])]);
    } else if (tools.done_tracing) {
      // A tracing run takes one note and says it is done; the writing run that follows is given the note.
      const file = fixture || files.length === 0 ? 'src/queue.ts' : files[0];
      submission.push([
        'note',
        {
          step: 'Where the work starts',
          note: `The work of this part is in ${file}, which runs from the top to the bottom when it starts.`,
          file,
          start: 1,
          end: 1,
        },
      ]);
      submission.push(['done_tracing', {}]);
    } else if (tools.submit_page) {
      submission.push(['submit_page', fixture || files.length === 0 ? FIXTURE_PAGE : genericPage(files[0])]);
    }
    let step = 0;
    for (const [name, input] of submission) {
      // The pause is there so a test can watch the progress move; the tracing run's notes need none.
      if (name.startsWith('submit_')) await sleep(pauseMs, opts.signal);
      await tools[name]?.execute(input, { signal: opts.signal });
      step += 1;
      opts.onStep?.({ stepNumber: step, text: '', toolCalls: [{ toolName: name, input }], usage });
    }
    opts.onStep?.({ stepNumber: step + 1, text: 'Done.', toolCalls: [], usage });
    return { text: 'Done.', toolCalls: [], usage, stoppedAtStepLimit: false };
  };
}

/** The notes job runs the scripted agent on the fake provider instead of calling a model. */
export function scriptedNotes(): NonNullable<NotesOverrides['notes']> {
  return {
    llm: (provider) =>
      provider === 'fake'
        ? { provider: buildDefaultProvider(), model: 'fake-model', apiKey: 'e2e-fake', pricing: 'free' }
        : null,
    run: scriptedNotesRun(1500),
  };
}
