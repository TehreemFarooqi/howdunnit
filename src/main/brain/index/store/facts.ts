import type { Fact, FactKind } from '../../model/fact';
import type { StoreCore } from './core';
import { touchLookup } from './stamp';

const COLS = 'kind, text, rel, line, what, name';

const toFact = (r: Record<string, unknown>): Fact => ({
  kind: r.kind as FactKind,
  text: String(r.text),
  rel: String(r.rel),
  line: Number(r.line),
  ...(r.what === null ? {} : { what: r.what as Fact['what'] }),
  ...(r.name === null ? {} : { name: String(r.name) }),
});

/** What programs read out of all the files. The whole list is worked out again each time, so it is replaced whole. */
export class FactRepo {
  constructor(private readonly core: StoreCore) {}

  replaceAll(facts: readonly Fact[]): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM facts').run();
      const ins = this.core.st(
        'INSERT INTO facts (ord, kind, text, rel, line, what, name) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      facts.forEach((f, ord) => ins.run(ord, f.kind, f.text, f.rel, f.line, f.what ?? null, f.name ?? null));
      touchLookup(this.core);
    });
  }

  all(): Fact[] {
    const rows = this.core.st(`SELECT ${COLS} FROM facts ORDER BY ord`).all() as Record<string, unknown>[];
    return rows.map(toFact);
  }

  ofKinds(kinds: readonly FactKind[]): Fact[] {
    const marks = kinds.map(() => '?').join(', ');
    const rows = this.core.st(`SELECT ${COLS} FROM facts WHERE kind IN (${marks}) ORDER BY ord`).all(...kinds);
    return (rows as Record<string, unknown>[]).map(toFact);
  }

  /**
   * The next `limit` facts in their order, from the start when `after` is 0; `last` is where the following slice starts.
   * For a reader that must not hold the process while a large project's list is read.
   */
  slice(after: number, limit: number): { facts: Fact[]; last: number } {
    const rows = this.core.st(`SELECT id, ${COLS} FROM facts WHERE id > ? ORDER BY id LIMIT ?`).all(after, limit);
    const last = (rows[rows.length - 1] as { id: number } | undefined)?.id;
    return { facts: (rows as Record<string, unknown>[]).map(toFact), last: last === undefined ? after : Number(last) };
  }
}
