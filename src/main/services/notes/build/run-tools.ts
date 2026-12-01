import type { Store } from '../../../brain/index/store';
import { MAX_PAGE_READS, readOf, type PageRead } from '../../../brain/understand/page-reads';
import { doneTracingInput, noteInput, type NoteBook, type NoteInput } from '../../../brain/understand/page-notes';
import { understandTools } from '../../../brain/understand/tools';
import type { AgentTools } from '../../llm/ai-sdk';

/**
 * Wraps each tool so that every call is added to `reads` (up to MAX_PAGE_READS). The tools answer exactly as before; a call that
 * throws is not recorded. The page tools answer with a string at once, which is what the record measures.
 */
export function recordingTools(tools: AgentTools, reads: PageRead[]): void {
  for (const [name, t] of Object.entries(tools)) {
    const execute = t.execute;
    tools[name] = {
      ...t,
      execute: (input, ctx) => {
        const result = execute(input, ctx);
        if (reads.length < MAX_PAGE_READS) reads.push(readOf(name, input, result));
        return result;
      },
    };
  }
}

/** A new set of the read tools (its own call budget), every call recorded in `reads` (see page-reads.ts); `only` keeps some of them. */
export function readTools(store: Store, reads: PageRead[], only?: readonly string[]): AgentTools {
  const all: AgentTools = { ...understandTools(store).tools };
  const kept: AgentTools = only ? Object.fromEntries(Object.entries(all).filter(([n]) => only.includes(n))) : all;
  recordingTools(kept, reads);
  return kept;
}

/** The two tools of a tracing run, over the notebook of that run: `note` takes a note, `done_tracing` ends the trace. Shared by the functionality pages and the settings page. */
export function noteTools(notebook: NoteBook, what: 'functionality' | 'settings'): AgentTools {
  const unit = what === 'settings' ? 'setting' : 'step';
  return {
    note: {
      description: `Record one note about a ${unit} you have read: { step, note, file, start, end }. The note is kept as written and goes to the person who writes the page. The reply says whether it was taken.`,
      inputSchema: noteInput,
      strict: true,
      execute: (input: NoteInput) => notebook.add(input),
    },
    done_tracing: {
      description:
        what === 'settings'
          ? 'Say that you have traced the settings as far as they go. Call it once, when every setting that matters has a note.'
          : 'Say that you have followed the functionality as far as it goes. Call it once, when every step has a note.',
      inputSchema: doneTracingInput,
      execute: () => notebook.done(),
    },
  };
}
