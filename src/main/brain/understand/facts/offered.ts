import { row, type Row, type Source } from './source';

// The versions a Kubernetes resource definition offers, against the versions the code declares types for.

const VERSION_FOLDER = /\/(v\d+(?:(?:alpha|beta)\d*)?)\/[^/]+$/;
const DEFINITION = /^kind: CustomResourceDefinition/m;

/** The offered versions in the order they are listed, with whether each is served and whether it is the one stored. */
function listed(lines: readonly string[]): Array<{ version: string; served: string; stored: string }> {
  const out: Array<{ version: string; served: string; stored: string }> = [];
  let version: string | undefined;
  lines.forEach((line, i) => {
    if (version === undefined) version = /^ {4}name: (v\d\w*)/.exec(line)?.[1];
    else {
      const served = /^ {4}served: (\w+)$/.exec(line)?.[1];
      const stored = served && /^ {4}storage: (\w+)/.exec(lines[i + 1] ?? '')?.[1];
      if (served && stored) {
        out.push({ version, served, stored });
        version = undefined;
      }
    }
  });
  return out;
}

export function offered(files: readonly Source[]): Row[] {
  const types = new Map<string, Map<string, string>>();
  for (const file of files) {
    if (file.suffix !== '.go' || file.base.includes('_test')) continue;
    const version = VERSION_FOLDER.exec(`/${file.rel}`)?.[1];
    if (!version) continue;
    for (const line of file.lines) {
      const name = /^type (\w+) struct/.exec(line)?.[1];
      if (name) (types.get(name) ?? types.set(name, new Map()).get(name)!).set(version, file.rel);
    }
  }
  const rows = new Map<string, Row>();
  for (const file of files) {
    if (file.suffix !== '.yaml' && file.suffix !== '.yml') continue;
    if (!file.rel.includes('bases') || !DEFINITION.test(file.text)) continue;
    const at = file.lines.findIndex((l) => /^ {4}kind: \w+/.test(l));
    const versions = listed(file.lines);
    if (at < 0 || !versions.length) continue;
    const kind = /^ {4}kind: (\w+)/.exec(file.lines[at])![1];
    const on = versions.filter((v) => v.served === 'true').map((v) => v.version);
    const kept = versions.filter((v) => v.stored === 'true').map((v) => v.version);
    const declared = types.get(kind);
    const more = [...(declared?.keys() ?? [])].filter((v) => !on.includes(v));
    const text =
      `${kind}: the resource definition that gets installed (${file.rel}) offers version ${on.join(' and ')}, and ${kept.join(' and ')} is the one it is stored as` +
      (more.length
        ? `; the code also declares ${kind} for ${more.join(' and ')} (${more.map((v) => declared!.get(v)).join(', ')}), which nobody can use yet because the definition does not offer it`
        : '');
    const fact = row({ kind: 'offered', name: kind, text, rel: file.rel, line: at + 1 });
    rows.set(fact.text, fact);
  }
  return [...rows.keys()].sort().map((k) => rows.get(k)!);
}
