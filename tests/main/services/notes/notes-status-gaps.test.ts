import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { hashNow } from '../../../../src/main/brain/understand/guide/notes';
import { GUIDE_DECLINED_KEY, GUIDE_UNREWRITTEN_KEY } from '../../../../src/main/brain/understand/guide/kept';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { dbPath, FQ, setup, storeRecord } from '../../../helpers/notes-service';

const write = (fn: (s: Store) => void): void => {
  const s = new Store(dbPath);
  try {
    fn(s);
  } finally {
    s.close();
  }
};

/** A stale page on record as declined, resting on FQ as it is now. */
const declinedStale = (s: Store): void => {
  new NoteTree(s).put(
    {
      id: 'a',
      kind: 'feature',
      parent: null,
      title: 'A',
      text: 'text',
      links: [],
      related: [],
      model: 'm',
      status: 'stale',
    },
    1,
  );
  s.meta.set(GUIDE_UNREWRITTEN_KEY, JSON.stringify({ a: [[FQ, hashNow(s)(FQ, '')]] }));
};

describe('what the notes are known to lack', () => {
  it('is not in the status when nothing is', () => {
    expect(setup().svc.status('p1').leftOut).toBeUndefined();
  });

  it('is counted: files left out, parts declined, pages declined while out of date', () => {
    storeRecord({ on: true, history: true });
    write((s) => {
      const { rel, hash } = s.fileTable.contentHashes().find((f) => f.rel === FQ)!;
      s.entries.put([{ rel, hash }], []);
      s.entries.leaveOut([{ rel, hash }]);
      s.meta.set(GUIDE_DECLINED_KEY, JSON.stringify(['billing', 'Settings']));
      declinedStale(s);
    });
    const status = setup().svc.status('p1');
    expect(status.leftOut).toEqual({ files: 1, parts: 2, outdated: 1 });
    // Catching up cannot finish these pages, so nothing says it will.
    expect(status.staleNote).toBeNull();
  });
});
