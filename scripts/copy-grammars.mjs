// Copies only the .wasm files the index needs into out/main/grammars: the grammars listed in src/main/brain/index/lang/grammars.json
// (the one list the index and this script both read) and the web-tree-sitter runtime.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const GRAMMAR_IDS = Object.keys(
  JSON.parse(readFileSync(join(root, 'src/main/brain/index/lang/grammars.json'), 'utf8')),
);
const req = createRequire(join(root, 'package.json'));

/** Replaces `dest` with the needed files and returns their sorted names. */
export function copyGrammars(dest = join(root, 'out', 'main', 'grammars')) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const id of GRAMMAR_IDS)
    copyFileSync(
      req.resolve(`@vscode/tree-sitter-wasm/wasm/tree-sitter-${id}.wasm`),
      join(dest, `tree-sitter-${id}.wasm`),
    );
  copyFileSync(
    join(dirname(req.resolve('web-tree-sitter')), 'web-tree-sitter.wasm'),
    join(dest, 'web-tree-sitter.wasm'),
  );
  return readdirSync(dest).sort();
}

/** A Vite plugin: copies after every bundle is written, because Vite empties out/main first (build, dev and each rebuild). */
export function copyGrammarsPlugin(dest) {
  return { name: 'copy-grammars', writeBundle: () => void copyGrammars(dest) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  console.log(`Copied ${copyGrammars().length} grammar files to out/main/grammars`);
