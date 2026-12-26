import type { Fact, FactKind } from '../../model/fact';
import { LINE_ENDS } from '../sentences/batches';

// The facts as the writer of the project guide is given them: one a line, with its place, under a heading for its kind.

const HEADINGS: Record<FactKind, string> = {
  unused: 'Names declared and not found again in the files read',
  offered: 'Versions a resource is offered in',
  'no-effect': 'Commands that change nothing',
  flag: 'Command-line flags',
  environment: 'Environment settings',
  switch: 'Feature switches',
  field: 'Defaults of fields in the resources people write',
  setting: 'Other settings with their defaults',
  schedule: 'What runs on a timer',
  job: 'Automated jobs: what starts each one and what it runs',
  command: 'Commands people run by hand',
  image: 'Container images',
  version: 'Versions of languages and tools',
};

/** The order the kinds are listed in: what a reader of single files gets wrong comes first. */
export const FACT_KINDS = Object.keys(HEADINGS) as FactKind[];

/** The list takes at most this much of the writer's prompt; the largest project measured needed 55,000 characters. */
export const FACTS_CHARS = 150_000;

/** `facts` in the order they are stored. A line that would pass the limit ends the list, and `incomplete` names the kinds left out. */
export function renderFacts(facts: readonly Fact[], limit = FACTS_CHARS): { text: string; incomplete: FactKind[] } {
  let out = '';
  let kind: FactKind | undefined;
  let used = 0;
  for (const [i, f] of facts.entries()) {
    const place = f.text.includes(f.rel) && f.kind !== 'unused' ? '' : ` (${f.rel}, line ${f.line})`;
    const head = f.kind === kind ? '\n' : `${out ? '\n\n' : ''}### ${HEADINGS[f.kind]}\n`;
    // One line each: a path or a name with a line end in it would otherwise write a heading of its own.
    const line = `${head}- ${`${f.text}${place}`.replace(LINE_ENDS, ' ')}`;
    used += Buffer.byteLength(line);
    if (used > limit) return { text: out, incomplete: [...new Set(facts.slice(i).map((left) => left.kind))] };
    out += line;
    kind = f.kind;
  }
  return { text: out, incomplete: [] };
}
