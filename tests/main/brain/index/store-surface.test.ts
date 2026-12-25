import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import type { NewNote } from '../../../../src/main/brain/model/note';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { rawDb } from '../../../helpers/raw-sql';

const note = (id: string, text = 'Body.'): NewNote => ({
  id,
  kind: 'feature',
  parent: null,
  title: id,
  text,
  links: [],
  related: [],
  status: 'ok',
  model: 'm',
});

describe('Store surface', () => {
  it('reaches the database for tests', () => {
    const s = new Store(':memory:');
    try {
      expect(rawDb(s)).toBeInstanceOf(DatabaseSync);
    } finally {
      s.close();
    }
  });

  it('writes through several repositories as one unit', () => {
    const s = new Store(':memory:');
    try {
      expect(() =>
        s.atomically(() => {
          s.meta.set('a', '1');
          new NoteTree(s).put(note('x'));
          throw new Error('stop');
        }),
      ).toThrow('stop');
      expect(s.meta.get('a')).toBeUndefined();
      expect(s.notes.count()).toBe(0);
      expect(s.atomically(() => 7)).toBe(7);
    } finally {
      s.close();
    }
  });

  it('reads the notes through its repositories', () => {
    const s = new Store(':memory:');
    try {
      new NoteTree(s).put(note('billing', 'Lead.\n\n## How it goes\nSteps.'));
      expect(s.notes.sectionRows().map((r) => r.section)).toEqual(['Summary', 'How it goes']);
      expect(s.vectors.noteIdsWith('m', 4)).toEqual([]);
    } finally {
      s.close();
    }
  });
});
