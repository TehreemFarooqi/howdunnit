import { buildDefaultProvider } from '../../../src/shared/providers';
import type { RunAgentOptions, RunAgentResult } from '../../../src/main/services/llm/ai-sdk';
import type { NotesOverrides } from '../../../src/main/services/notes/notes-wiring';
import { received } from './received';

// End-to-end tests stand in for the notes model (handed to the app by install.ts). No Electron imports and no network: the
// scripted run replies to each call of a preparation in the form that call asks for, so the real readers, checks and
// storage still run.

/** The synthetic fixture project (tests/helpers/fixture-project.ts): one part per source file. */
const FIXTURE_PARTS = [
  { title: 'Job queue', file: 'src/queue.ts', says: 'Workers claim queued jobs with SKIP LOCKED.' },
  { title: 'Billing', file: 'src/billing.ts', says: 'An invoice is totalled.' },
  { title: 'Release notes', file: 'src/notes.ts', says: 'The release marker is kept.' },
];
type Part = (typeof FIXTURE_PARTS)[number];

/** The parts of any project: the fixture's own where its files are shown, else one per file under `src/`. */
function partsOf(instructions: string): Part[] {
  const files = [...instructions.matchAll(/^## (src\/\S+\.(?:ts|js|py))$/gm)].map((m) => m[1]);
  if (files.length === 0 || files.includes('src/queue.ts')) return FIXTURE_PARTS;
  return files.map((file) => ({
    title: file.replace(/^src\//, '').replace(/\.\w+$/, ''),
    file,
    says: `The work of this part is in ${file}.`,
  }));
}

const opening = (parts: Part[]): string =>
  `# The whole system\n\nA small project: jobs are taken in and done.\n\n# The parts\n\n${parts
    .map((p) => `### ${p.title}\nPeople say: ${p.title.toLowerCase()}\nIn the code:\nFiles: ${p.file}\n`)
    .join('\n')}`;

/** A sentence and a question about the first line of each file a batch holds. */
const sentences = (message: string): string =>
  [...message.matchAll(/^=== file \d+: (.+)\n(\d+) /gm)]
    .map((m, i) => `${i + 1} ${m[2]}-${m[2]} | ${m[1]} is part of the project | what is in ${m[1]}`)
    .join('\n');

/**
 * What a changed or new file asks the stand-in to write: a comment `e2e: now <words>` adds the words to every paragraph
 * asked about, and `e2e: part <name>` adds a part for a new file.
 */
function paragraphs(message: string, instructions: string): string {
  const all = `${instructions}\n${message}`;
  const now = [...all.matchAll(/e2e: now ([^\n]+)/g)].map((m) => m[1].trim());
  const answers = [...message.matchAll(/^=== (\d+)\n(.+)$/gm)].map(([, n, first]) => {
    const added = [...new Set(now)].filter((words) => !first.includes(words));
    return added.length ? `=== ${n} new\n${first} ${added.join(' ')}` : `=== ${n} same`;
  });
  const part = /e2e: part (\w+) in (\S+)/.exec(all);
  const added =
    part && message.includes('These files are new')
      ? `=== new part: ${part[1]}\nPeople say: ${part[1].toLowerCase()}\nIn the code:\nFiles: ${part[2]}\n\n${part[1]} are counted in \`${part[2]}\` before anything is paid back.`
      : '=== nothing to add';
  return [...answers, added].join('\n');
}

function reply(message: string, instructions: string): string {
  if (message.startsWith('=== file ')) return sentences(message);
  if (message.includes('<<<RECORD')) return '{"decisions": []}';
  // Paragraphs asked about after a change of the code: each still holds and a new file adds nothing, unless a file says so.
  if (message.startsWith('The code of some files of this project changed.')) return paragraphs(message, instructions);
  const parts = partsOf(instructions);
  if (message.startsWith('Write the opening')) return opening(parts);
  const asked = /Now write these parts of the guide: (.+)\. The other parts/.exec(message)?.[1];
  if (asked)
    return parts
      .filter((p) => asked.includes(`"${p.title}"`))
      .map((p) => `## ${p.title}\n\n${p.says} It is written in \`${p.file}\`.`)
      .join('\n\n');
  // The closing chapters, under the headings the call names.
  return [...message.matchAll(/"## ([^"]+)"/g)]
    .map(([, c]) => `## ${c}\n\nAbout ${c.toLowerCase()} (\`${parts[0].file}\`).`)
    .join('\n\n');
}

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
 * A stand-in for the agent loop that answers every call of a preparation: the sentences of the files, the guide's opening,
 * parts and closing chapters, and a history read, which finds no decisions. `pauseMs` is waited before each reply so a
 * test can watch the progress move.
 */
export function scriptedNotesRun(pauseMs: number): (opts: RunAgentOptions) => Promise<RunAgentResult> {
  return async (opts) => {
    received.push({
      by: 'writer',
      provider: 'fake',
      text: `${String(opts.instructions)}\n${String(opts.messages[0].content)}`,
    });
    await sleep(pauseMs, opts.signal);
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0 };
    const text = reply(String(opts.messages[0].content), String(opts.instructions));
    opts.onStep?.({ stepNumber: 1, text, toolCalls: [], usage });
    return { text, toolCalls: [], usage, stoppedAtStepLimit: false };
  };
}

/** The notes job runs the scripted agent on the fake provider instead of calling a model. */
export function scriptedNotes(): NonNullable<NotesOverrides['notes']> {
  return {
    llm: (provider) =>
      provider === 'fake' || provider === 'fake-two'
        ? { provider: buildDefaultProvider(), model: 'fake-model', apiKey: 'e2e-fake', pricing: 'free' }
        : null,
    run: scriptedNotesRun(1500),
  };
}
