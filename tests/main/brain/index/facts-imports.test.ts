import { describe, expect, it } from 'vitest';
import { extractFacts } from '../../../../src/main/brain/index/facts';

const specs = async (file: string, src: string): Promise<string[]> =>
  (await extractFacts(file, src)).imports.map((i) => i.spec).sort();

describe('import specs the resolver depends on', () => {
  it('Rust: an alias is dropped, a group keeps its prefix', async () => {
    expect(await specs('a.rs', 'use crate::util::helper as h;\nuse a::b;\nuse a::{b, c as d};\n')).toEqual([
      'a::b',
      'a::{b,c}',
      'crate::util::helper',
    ]);
  });

  it('C#: alias and static usings give the target', async () => {
    expect(
      await specs('a.cs', 'using Alias = System.Text.StringBuilder;\nusing static System.Math;\nusing System;\n'),
    ).toEqual(['System', 'System.Math', 'System.Text.StringBuilder']);
  });

  it('PHP: a group use keeps the prefix', async () => {
    expect(await specs('a.php', '<?php\nuse Foo\\{A, B};\n')).toEqual(['Foo\\A', 'Foo\\B']);
  });

  it('PHP: concatenated and parenthesised includes', async () => {
    expect(await specs('a.php', '<?php\nrequire_once __DIR__ . \'/x.php\';\ninclude("z.php");\n')).toEqual([
      '/x.php',
      'z.php',
    ]);
  });
});
