import { describe, expect, it } from 'vitest';
import { IMPORT_RESOLUTION_LANGS, pathIndex, resolveImport } from '../../../../src/main/brain/index/graph';
import { GRAMMAR_IDS } from '../../../../scripts/copy-grammars.mjs';
import { GRAMMAR_EXTENSIONS, LANGUAGES } from '../../../../src/main/brain/index/lang/registry';
import { grammarFor, GRAMMARS } from '../../../../src/main/brain/index/parse/runtime';

const EXTENSIONS: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  cs: 'c-sharp',
  c: 'cpp',
  h: 'cpp',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  rb: 'ruby',
  php: 'php',
};

describe('the language tables', () => {
  it('maps every extension to its grammar, in either case, and no other', () => {
    expect(Object.keys(EXTENSIONS)).toHaveLength(22);
    for (const [ext, id] of Object.entries(EXTENSIONS)) {
      expect(grammarFor(`a.${ext}`)).toBe(id);
      expect(grammarFor(`a.${ext.toUpperCase()}`)).toBe(id);
    }
    expect(grammarFor('a.txt')).toBeUndefined();
  });

  it('knows the eleven grammars', () => {
    expect([...GRAMMARS].sort()).toEqual([
      'c-sharp',
      'cpp',
      'go',
      'java',
      'javascript',
      'php',
      'python',
      'ruby',
      'rust',
      'tsx',
      'typescript',
    ]);
  });

  it('resolves imports for ten of them, and C# names no file', () => {
    expect([...IMPORT_RESOLUTION_LANGS].sort()).toEqual([
      'cpp',
      'go',
      'java',
      'javascript',
      'php',
      'python',
      'ruby',
      'rust',
      'tsx',
      'typescript',
    ]);
    expect(resolveImport('c-sharp', 'a.cs', 'X.Y', pathIndex(['a.cs']))).toEqual([]);
  });
});

describe('the language registry', () => {
  it('has one definition for every grammar and one grammar for every extension', () => {
    expect(Object.keys(LANGUAGES).sort()).toEqual(Object.keys(GRAMMAR_EXTENSIONS).sort());
    const all = Object.values(GRAMMAR_EXTENSIONS).flat();
    expect(new Set(all).size).toBe(all.length);
  });

  it('is the list the build copies', () => {
    expect([...GRAMMAR_IDS].sort()).toEqual(Object.keys(LANGUAGES).sort());
  });
});

describe('names that are also properties of every object', () => {
  it('are not extensions of any grammar', () => {
    for (const name of ['x.constructor', 'a.hasownproperty', 'a.valueof', 'a.tostring', 'a.__proto__'])
      expect(grammarFor(name)).toBeUndefined();
  });
});
