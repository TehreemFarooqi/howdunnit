import { row, type Row, type Source } from './source';
import { argsAt } from './values';

// Switches that turn a behaviour on or off (Go feature gates).

const REGISTER = /MustRegister\(\s*"([\w.-]+)",\s*(?:\w+\.)?Stage(\w+)/g;
const DESCRIPTION = /Description\(\s*"((?:[^"\\]|\\.)*)"/;

const STAGES: Record<string, string> = {
  Alpha: 'off unless someone turns it on',
  Beta: 'on unless someone turns it off',
  Stable: 'always on',
};

export function switches(files: readonly Source[]): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    if (file.suffix !== '.go') continue;
    for (const m of file.text.matchAll(REGISTER)) {
      const { end } = argsAt(file.text, file.text.indexOf('(', m.index));
      const said = DESCRIPTION.exec(file.text.slice(m.index, end))?.[1];
      const stage = m[2];
      rows.push(
        row({
          kind: 'switch',
          text: `Feature gate ${m[1]}: stage ${stage.toLowerCase()}, so it is ${STAGES[stage] ?? 'being removed'}${said === undefined ? '' : `. ${said}`}`,
          rel: file.rel,
          line: file.lineAt(m.index),
        }),
      );
    }
  }
  return rows;
}
