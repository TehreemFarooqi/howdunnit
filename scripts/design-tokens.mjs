// Turns design-system/tokens.json and design-system/components/bundle.css into the two
// committed stylesheets under src/renderer/common/design/. Importing this file has no side
// effects; files are written only when it is run as the main script.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FAMILIES = ['spacing', 'radius', 'shadow', 'stroke', 'rotation'];

function checkName(name) {
  if (typeof name !== 'string' || !NAME.test(name))
    throw new Error(`tokens.json: invalid token name ${JSON.stringify(name)}`);
  return name;
}

export function tokensCss(tokens) {
  const themes = tokens.color.themes.map((t) => t.id);
  const first = themes[0];
  const light = themes[1];
  /** @type {{name: string, values: Record<string,string>}[]} */
  const entries = [];
  const known = new Set();

  const add = (name, value) => {
    checkName(name);
    known.add(name);
    const values = {};
    if (typeof value === 'string') {
      for (const id of themes) values[id] = value;
    } else {
      if (value[first] === undefined) throw new Error(`tokens.json: ${name} has no value for ${first}`);
      for (const id of themes) values[id] = value[id] ?? value[first];
    }
    entries.push({ name, values });
  };

  for (const t of tokens.color.tokens) add(t.name, t.value);
  for (const fam of FAMILIES) for (const t of tokens[fam]?.tokens ?? []) add(t.name, t.value);

  const render = (name, value) => {
    const alias = /^\{(.+)\}$/.exec(value);
    if (!alias) return value;
    if (!known.has(alias[1])) throw new Error(`tokens.json: ${name} is an alias of ${alias[1]}, which does not exist`);
    return `var(--${alias[1]})`;
  };

  const darkLines = [];
  const lightLines = [];
  for (const e of entries) {
    const dv = render(e.name, e.values[first]);
    darkLines.push(`  --${e.name}: ${dv};`);
    if (light !== undefined) {
      const lv = render(e.name, e.values[light]);
      if (lv !== dv) lightLines.push(`  --${e.name}: ${lv};`);
    }
  }
  for (const [key, stack] of Object.entries(tokens.type.families)) {
    checkName(key);
    darkLines.push(`  --font-${key}: ${stack};`);
  }

  const out = [
    '/* Howdunnit: generated from design-system/tokens.json by scripts/design-tokens.mjs. Do not edit. */',
    ':root {',
    `  color-scheme: ${first};`,
    ...darkLines,
    '}',
  ];
  if (light !== undefined) out.push(`:root[data-theme="${light}"] {`, `  color-scheme: ${light};`, ...lightLines, '}');
  for (const group of tokens.type.groups) {
    for (const s of group.styles) {
      checkName(s.name);
      const props = [
        `font-family: var(--font-${s.family ?? group.family})`,
        `font-size: ${s.fontSize}`,
        `line-height: ${s.lineHeight}`,
        `font-weight: ${s.fontWeight}`,
      ];
      if (s.letterSpacing !== undefined) props.push(`letter-spacing: ${s.letterSpacing}`);
      out.push(`.${s.name} { ${props.join('; ')}; }`);
    }
  }
  return out.join('\n') + '\n';
}

export function componentsCss(bundleCss) {
  const body = bundleCss
    .replace(/\r\n/g, '\n')
    .replace(/^[ \t]*@import\s+url\((["'])[^\n]*?\1\)[^;\n]*;[ \t]*\n?/gm, '');
  if (body.includes('@import')) throw new Error('bundle.css: an @import statement could not be removed');
  const css = `/* Howdunnit: generated from design-system/components/bundle.css by scripts/design-tokens.mjs. Do not edit. */\n${body.replace(/^\n+/, '').replace(/\n*$/, '\n')}`;
  if (/https?:/.test(css)) throw new Error('components.css still contains an http: or https: URL');
  return css;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = join(root, 'src', 'renderer', 'common', 'design');
  const tokens = JSON.parse(readFileSync(join(root, 'design-system', 'tokens.json'), 'utf8'));
  const bundle = readFileSync(join(root, 'design-system', 'components', 'bundle.css'), 'utf8');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'tokens.css'), tokensCss(tokens));
  writeFileSync(join(outDir, 'components.css'), componentsCss(bundle));
  console.log(`Wrote ${join(outDir, 'tokens.css')} and ${join(outDir, 'components.css')}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
