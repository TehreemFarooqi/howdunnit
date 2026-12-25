import { one, type Row, type Source, row } from './source';

// Fields of the resources people write that carry a default marker (`+kubebuilder:default`).

const MARKER = /^\s*\/\/\s*\+kubebuilder:default:?=(.+)$/;
const FIELD = /^\s*(\w+)\s[^`]*`json:"(\w+)/;
/** How far under its marker a field may stand. */
const BELOW = 12;

export function fieldDefaults(files: readonly Source[]): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    if (file.suffix !== '.go') continue;
    file.lines.forEach((line, i) => {
      const marker = MARKER.exec(line);
      if (!marker) return;
      const below = file.lines.slice(i + 1, i + BELOW);
      const field = below.map((l) => FIELD.exec(l)).find(Boolean);
      if (!field) return;
      rows.push(
        row({
          kind: 'field',
          text: `Resource field ${field[2]} (${field[1]}): when nobody sets it, it is ${one(marker[1], 80)}`,
          rel: file.rel,
          line: i + 1,
        }),
      );
    });
  }
  return rows;
}
