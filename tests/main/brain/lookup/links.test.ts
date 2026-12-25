import { describe, expect, it } from 'vitest';
import { Links, type LinkInput } from '../../../../src/main/brain/lookup/links';
import type { Slicer } from '../../../../src/main/brain/lookup/slicer';

const counting = () => {
  const made = { pauses: 0, slicer: { pause: async () => void made.pauses++ } as unknown as Slicer };
  return made;
};

const project = (texts: string[], more: Partial<LinkInput> = {}): LinkInput => ({
  pieces: texts.map((text, i) => ({ rel: `f${i}.ts`, l0: 1, l1: 10, text })),
  filePieces: new Map(texts.map((_, i) => [`f${i}.ts`, [i, i + 1] as const])),
  symbols: [],
  methods: [],
  calls: [],
  commits: new Map(),
  wide: new Set(),
  routine: new Set(),
  lineCommits: new Map(),
  ...more,
});

/** One piece a file, and the symbols each file declares; what the implements link leads to from the first. */
async function implementing(
  files: Record<string, string>,
  symbols: Array<[string, string, 'class' | 'interface' | 'type', number?]>,
  methods: LinkInput['methods'] = [],
): Promise<string[]> {
  const rels = Object.keys(files);
  const links = await Links.build(
    {
      ...project([]),
      pieces: rels.map((rel) => ({ rel, l0: 1, l1: 10, text: files[rel] })),
      filePieces: new Map(rels.map((rel, i) => [rel, [i, i + 1] as const])),
      symbols: symbols.map(([rel, name, kind, endLine = 1], i) => ({
        id: i + 1,
        rel,
        name,
        kind,
        startLine: 1,
        endLine,
        depth: 0,
      })),
      methods,
    },
    counting().slicer,
  );
  return [...links.step('implements', [{ id: 0, score: 1 }], new Float32Array(rels.length)).keys()].map((i) => rels[i]);
}

describe('what implements what', () => {
  it('is read from the head of a class', async () => {
    const found = await implementing(
      { 'a.ts': 'abstract class Carrier {}', 'b.ts': 'class Drone extends Carrier {}' },
      [
        ['a.ts', 'Carrier', 'class'],
        ['b.ts', 'Drone', 'class'],
      ],
    );
    expect(found).toEqual(['b.ts']);
  });

  it('is read from a Swift extension', async () => {
    const found = await implementing({ 'a.swift': 'protocol Carrier {}', 'b.swift': 'extension Drone: Carrier {}' }, [
      ['a.swift', 'Carrier', 'interface'],
    ]);
    expect(found).toEqual(['b.swift']);
  });

  it('is found in Go by the methods an interface asks for', async () => {
    const found = await implementing(
      { 'a.go': 'type Carrier interface {\n  Lift()\n}', 'b.go': 'func (d *Drone) Lift() {}' },
      [
        ['a.go', 'Carrier', 'interface', 3],
        ['b.go', 'Drone', 'type'],
      ],
      [{ rel: 'b.go', line: 1, name: 'Lift', owner: '*Drone' }],
    );
    expect(found).toEqual(['b.go']);
  });
});

describe('building the links', () => {
  // Pieces of one file are found together anyway, so what leads from one to the next is asked of the links themselves.
  it('leads from a piece to the rest of the function it was cut out of', async () => {
    const symbol = { id: 1, rel: 'a.ts', name: 'go', kind: 'function' as const, startLine: 1, endLine: 20, depth: 0 };
    const links = await Links.build(
      {
        ...project([]),
        pieces: [
          { rel: 'a.ts', l0: 1, l1: 10, text: 'one' },
          { rel: 'a.ts', l0: 11, l1: 20, text: 'two' },
          { rel: 'a.ts', l0: 21, l1: 30, text: 'three' },
        ],
        filePieces: new Map([['a.ts', [0, 3] as const]]),
        symbols: [symbol],
      },
      counting().slicer,
    );
    expect([...links.step('rest', [{ id: 0, score: 1 }], [0, 0, 0]).keys()]).toEqual([1]);
  });

  // What leads to no link costs time as well: a pause stands before every step that skips.
  it('can give the loop back after every word, pair of files and commit that links nothing', async () => {
    const words = Array.from({ length: 2_000 }, (_, i) => `sharedName${i}`).join(' ');
    const inMany = counting();
    await Links.build(project(Array.from({ length: 12 }, () => words)), inMany.slicer);
    expect(inMany.pauses).toBeGreaterThan(2_000);

    const once = Array.from({ length: 2_000 }, (_, i) => `c${i}`);
    const lone = counting();
    await Links.build(
      project(['a', 'b'], {
        commits: new Map(once.map((sha) => [sha, ['f0.ts']])),
        lineCommits: new Map([['f0.ts', once.map((sha) => ({ l0: 1, l1: 1, sha }))]]),
      }),
      lone.slicer,
    );
    // Once a commit for the files changed together, once a run of lines, once a commit for its pieces.
    expect(lone.pauses).toBeGreaterThan(6_000);
  });
});
