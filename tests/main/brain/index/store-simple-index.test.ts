import { describe, expect, it } from 'vitest';
import { Store, textHash } from '../../../../src/main/brain/index/store';
import type { Entry } from '../../../../src/main/brain/model/entry';
import { pieceText, type Piece } from '../../../../src/main/brain/model/piece';
import { NoteTree } from '../../../../src/main/brain/understand/tree';

const piece = (ord: number, text: string): Piece => ({
  ord,
  l0: ord * 10 + 1,
  l1: ord * 10 + 10,
  kind: 'code',
  names: ['send'],
  scope: 'class Mail',
  text,
});

const file = (rel: string, pieces: Piece[], path = `/p/${rel}`) => ({
  path,
  rel,
  lang: 'typescript',
  role: 'code' as const,
  method: 'tree-sitter' as const,
  lines: 20,
  pathTokens: rel,
  symbolTokens: '',
  symbols: [],
  imports: [],
  pieces,
});

const entry = (rel: string, says: string, how: Entry['how'] = 'model'): Entry => ({
  rel,
  l0: 1,
  l1: 3,
  says,
  asks: how === 'model' ? [`when ${says}?`] : [],
  how,
});

const vec = (n: number): Float32Array => Float32Array.from([n, -n, 0.5]);

const withStore = (fn: (s: Store) => void): void => {
  const s = new Store(':memory:');
  try {
    fn(s);
  } finally {
    s.close();
  }
};

describe('the pieces of a file', () => {
  it('are stored with the file row, keyed by the hash of what is embedded', () =>
    withStore((s) => {
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one'), piece(1, 'two')]));
      const stored = s.pieces.ofFile('a.ts');
      expect(stored.map((p) => p.text)).toEqual(['one', 'two']);
      expect(stored[0]).toMatchObject({ rel: 'a.ts', l0: 1, l1: 10, names: ['send'], scope: 'class Mail' });
      expect(stored[0].hash).toBe(textHash(pieceText('a.ts', piece(0, 'one'))));
      expect(s.pieces.all()).toEqual(stored);
    }));

  it('are replaced when the file is read again, and go when the file goes', () =>
    withStore((s) => {
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one'), piece(1, 'two')]));
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'three')]));
      expect(s.pieces.all().map((p) => p.text)).toEqual(['three']);
      s.fileTable.deleteFileIndex('/p/a.ts');
      expect(s.pieces.all()).toEqual([]);
    }));
});

describe('what is written about a file', () => {
  const written = (s: Store): void => {
    s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')]));
    s.entries.put([{ rel: 'a.ts', hash: 'h1' }], [entry('a.ts', 'mail is sent')]);
    s.lineCommits.replaceOfFile('a.ts', 'h1', [{ l0: 1, l1: 2, sha: 'abc' }]);
    s.anchors.replaceOfNote('n', [{ para: 0, rel: 'a.ts', hash: 'h1' }]);
  };

  it('stays when the file is only read again', () =>
    withStore((s) => {
      written(s);
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'changed')]));
      expect(s.entries.all()).toEqual([entry('a.ts', 'mail is sent')]);
      expect([...s.entries.fileHashes()]).toEqual([['a.ts', 'h1']]);
      expect(s.lineCommits.ofFile('a.ts')).toEqual([{ hash: 'h1', l0: 1, l1: 2, sha: 'abc' }]);
    }));

  it('goes with the file, except the anchor that shows the guide rests on it', () =>
    withStore((s) => {
      written(s);
      s.fileTable.deleteFileIndex('/p/a.ts');
      expect(s.entries.all()).toEqual([]);
      expect(s.entries.fileHashes().size).toBe(0);
      expect(s.lineCommits.ofFile('a.ts')).toEqual([]);
      expect(s.anchors.ofNote('n')).toEqual([{ noteId: 'n', para: 0, rel: 'a.ts', hash: 'h1' }]);
    }));

  it('stays when the same file is still indexed under another full path', () =>
    withStore((s) => {
      written(s);
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')], '/moved/a.ts'));
      s.fileTable.deleteFileIndex('/p/a.ts');
      expect(s.entries.all()).toHaveLength(1);
      expect(s.pieces.all()).toHaveLength(1);
    }));
});

describe('files left out', () => {
  const content = (s: Store, path: string, hash: string): void =>
    s.files.putRepoFile({ path, kind: 'repo', size: 1, mtimeMs: 1, present: true, info: '{}' }, 'a.ts', hash);
  const leftOut = (s: Store): void => {
    s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')]));
    content(s, '/p/a.ts', 'h1');
    s.entries.put([{ rel: 'a.ts', hash: 'h1' }], []);
    s.entries.leaveOut([{ rel: 'a.ts', hash: 'h1' }]);
  };

  it('are counted while their content is as it was, and count as gone through', () =>
    withStore((s) => {
      leftOut(s);
      expect(s.entries.leftOutCount()).toBe(1);
      expect(s.entries.someUnread()).toBe(false);
      content(s, '/p/a.ts', 'h2');
      expect(s.entries.leftOutCount()).toBe(0);
      expect(s.entries.unreadCount()).toBe(1);
    }));

  it('are off the record once read', () =>
    withStore((s) => {
      leftOut(s);
      s.entries.put([{ rel: 'a.ts', hash: 'h1' }], []);
      expect(s.entries.leftOutCount()).toBe(0);
    }));

  it('are off the record with the file', () =>
    withStore((s) => {
      leftOut(s);
      s.fileTable.deleteFileIndex('/p/a.ts');
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')]));
      expect(s.entries.leftOutCount()).toBe(0);
    }));
});

describe('sentences', () => {
  it('of a file are replaced together, and what a program found is kept apart', () =>
    withStore((s) => {
      s.entries.replaceProgram([entry('a.ts', 'unused name', 'program')]);
      s.entries.put(
        [
          { rel: 'a.ts', hash: '1' },
          { rel: 'b.ts', hash: '1' },
        ],
        [entry('a.ts', 'first'), entry('b.ts', 'other')],
      );
      s.entries.put([{ rel: 'a.ts', hash: '2' }], [entry('a.ts', 'second')]);
      expect(s.entries.all().map((e) => e.says)).toEqual(['unused name', 'other', 'second']);
      expect(s.entries.ofFile('a.ts').map((e) => e.says)).toEqual(['unused name', 'second']);
      expect(s.entries.fileHashes().get('a.ts')).toBe('2');
      s.entries.replaceProgram([]);
      expect(s.entries.all().map((e) => e.says)).toEqual(['other', 'second']);
    }));
});

describe('vectors', () => {
  it('are asked for by hash and survive a file being read again', () =>
    withStore((s) => {
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')]));
      const [{ hash }] = s.pieces.all();
      expect(s.textVectors.missing('m', [hash, 'x', 'x'])).toEqual([hash, 'x']);
      s.textVectors.put('m', [{ hash, vec: vec(1) }]);
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')]));
      expect(s.textVectors.missing('m', [s.pieces.all()[0].hash])).toEqual([]);
      expect(s.textVectors.missing('other-model', [hash])).toEqual([hash]);
      expect(s.textVectors.load('m', [hash, 'x'])).toEqual(new Map([[hash, vec(1)]]));
    }));

  it('are swept when no piece, sentence, question or passage refers to their text any more', () =>
    withStore((s) => {
      s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')]));
      s.entries.put([{ rel: 'a.ts', hash: 'h' }], [entry('a.ts', 'mail is sent')]);
      const kept = [s.pieces.all()[0].hash, textHash('mail is sent'), textHash('when mail is sent?'), textHash('part')];
      s.textVectors.put(
        'm',
        [...kept, 'gone'].map((hash) => ({ hash, vec: vec(2) })),
      );
      expect(s.textVectors.sweep([textHash('part')])).toBe(1);
      expect(s.textVectors.missing('m', [...kept, 'gone'])).toEqual(['gone']);
    }));
});

describe('facts, anchors and line commits', () => {
  it('are kept as given, in their order', () =>
    withStore((s) => {
      const facts = [
        { kind: 'flag' as const, text: 'b', rel: 'z.ts', line: 2 },
        { kind: 'job' as const, text: 'a', rel: 'a.ts', line: 1 },
      ];
      s.facts.replaceAll([{ kind: 'image', text: 'old', rel: 'o', line: 1 }]);
      s.facts.replaceAll(facts);
      expect(s.facts.all()).toEqual(facts);
      s.lineCommits.replaceOfFile('a.ts', 'h1', [{ l0: 1, l1: 1, sha: 'a' }]);
      s.lineCommits.replaceOfFile('a.ts', 'h2', [{ l0: 2, l1: 3, sha: 'b' }]);
      expect(s.lineCommits.ofFile('a.ts')).toEqual([{ hash: 'h2', l0: 2, l1: 3, sha: 'b' }]);
      expect([...s.lineCommits.hashes()]).toEqual([['a.ts', 'h2']]);
    }));

  it('drops a note`s anchors with the note', () =>
    withStore((s) => {
      const tree = new NoteTree(s);
      for (const id of ['one', 'two']) {
        tree.put({
          id,
          kind: 'feature',
          parent: null,
          title: id,
          text: 't',
          links: [],
          related: [],
          status: 'ok',
          model: 'm',
        });
        s.anchors.replaceOfNote(id, [{ para: 1, rel: 'a.ts', hash: 'h' }]);
      }
      s.notes.removeOne('one');
      expect(s.anchors.all().map((a) => a.noteId)).toEqual(['two']);
      s.notes.clearAll([]);
      expect(s.anchors.all()).toEqual([]);
    }));
});

describe('the lookup stamp', () => {
  it('changes with every write a lookup is loaded from, and only then', () =>
    withStore((s) => {
      const stamp = (): string | undefined => s.meta.get('lookup-stamp');
      const writes: Array<[string, () => void]> = [
        ['pieces', () => s.fileTable.replaceFileIndex(file('a.ts', [piece(0, 'one')]))],
        ['model sentences', () => s.entries.put([{ rel: 'a.ts', hash: 'h' }], [entry('a.ts', 'x')])],
        ['program sentences', () => s.entries.replaceProgram([])],
        ['vectors', () => s.textVectors.put('m', [{ hash: 'q', vec: vec(1) }])],
        ['swept vectors', () => void s.textVectors.sweep([])],
        ['facts', () => s.facts.replaceAll([])],
        [
          'notes',
          () =>
            new NoteTree(s).put({
              id: 'n',
              kind: 'feature',
              parent: null,
              title: 'n',
              text: 't',
              links: [],
              related: [],
              status: 'ok',
              model: 'm',
            }),
        ],
        ['note status', () => s.notes.setStatus('n', 'stale', 1)],
        ['anchors', () => s.anchors.replaceOfNote('n', [])],
        ['line commits', () => s.lineCommits.replaceOfFile('a.ts', 'h', [{ l0: 1, l1: 2, sha: 'abc' }])],
        ['removed file', () => s.fileTable.deleteFileIndex('/p/a.ts')],
      ];
      for (const [name, write] of writes) {
        const before = stamp();
        write();
        expect(stamp(), name).not.toBe(before);
      }
      // A file that gives nothing to look up is still one the lookup may name.
      s.fileTable.replaceFileIndex({
        path: '/p/empty.ts',
        rel: 'empty.ts',
        lang: 'typescript',
        role: 'code',
        method: 'tree-sitter',
        lines: 0,
        pathTokens: 'empty.ts',
        symbolTokens: '',
        symbols: [],
        imports: [],
      });
      const held = stamp();
      s.fileTable.deleteFileIndex('/p/empty.ts');
      expect(stamp()).not.toBe(held);
      const after = stamp();
      s.pieces.all();
      s.entries.all();
      s.textVectors.sweep([]);
      expect(stamp()).toBe(after);
    }));
});
