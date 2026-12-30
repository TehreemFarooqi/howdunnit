import { describe, expect, it } from 'vitest';
import { OpenPieces } from '../../../../src/main/services/meeting/open-piece';
import { OPEN_PIECE_MS } from '../../../../src/main/services/meeting/meeting-types';

/** A piece from turn 0, which ended at 1 000. */
function held(): OpenPieces {
  const pieces = new OpenPieces();
  pieces.seen(0, 0);
  pieces.hold(0, 'And what if', 1_000);
  return pieces;
}

describe('the held piece of an unfinished turn', () => {
  it('goes to the next turn when that is first seen within the limit, at every call of that turn', () => {
    const pieces = held();
    pieces.seen(1, 1_000 + OPEN_PIECE_MS);
    pieces.seen(1, 60_000); // only the first sight counts
    for (let call = 0; call < 3; call++)
      expect(pieces.before(1)).toMatchObject({ texts: ['And what if'], indexes: [0] });
    expect(pieces.before(0)).toBeNull(); // the piece's own turn does not take it
  });

  it('does not go to a next turn first seen after the limit, nor to one never seen', () => {
    const late = held();
    late.seen(1, 1_001 + OPEN_PIECE_MS);
    expect(late.before(1)).toBeNull();
    expect(held().before(1)).toBeNull();
  });

  it('does not go to the turn after the next one', () => {
    const pieces = held();
    pieces.seen(1, 2_000);
    pieces.seen(2, 3_000);
    expect(pieces.before(2)).toBeNull();
    // Also when many turns have passed since.
    for (let i = 3; i < 40; i++) {
      pieces.seen(i, 3_000);
      expect(pieces.before(i), `turn ${i}`).toBeNull();
    }
  });

  it('goes to the next turn when that was seen before the piece was held', () => {
    const pieces = new OpenPieces();
    pieces.seen(0, 0);
    pieces.seen(1, 1_200);
    pieces.hold(0, 'And what if', 1_000);
    expect(pieces.before(1)).toMatchObject({ texts: ['And what if'] });
  });

  it('grows while the joined turn breaks off again, with the new end time', () => {
    const pieces = held();
    pieces.seen(3, 5_000);
    pieces.hold(3, 'they', 6_000);
    pieces.seen(4, 6_000 + OPEN_PIECE_MS);
    expect(pieces.before(4)).toMatchObject({ texts: ['And what if', 'they'], indexes: [0, 3] });
  });

  it('is gone once dropped by the turn that took it, or cleared; no other turn drops it', () => {
    const pieces = held();
    pieces.drop(0);
    pieces.seen(1, 2_000);
    expect(pieces.before(1)).not.toBeNull();
    pieces.drop(1);
    expect(pieces.before(1)).toBeNull();
    const cleared = held();
    cleared.seen(1, 2_000);
    cleared.clear();
    expect(cleared.before(1)).toBeNull();
  });
});
