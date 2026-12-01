import { describe, expect, it } from 'vitest';
import { requestGate } from '../../../src/renderer/common/request-gate';

describe('requestGate', () => {
  it('applies a reply when nothing changed since it was asked', () => {
    const gate = requestGate();
    const seen: string[] = [];
    const apply = gate.guard((v: string) => seen.push(v));
    apply('a');
    expect(seen).toEqual(['a']);
  });
  it('drops a reply asked before a change', () => {
    const gate = requestGate();
    const seen: string[] = [];
    const late = gate.guard((v: string) => seen.push(v));
    gate.invalidate();
    late('old');
    gate.guard((v: string) => seen.push(v))('new');
    expect(seen).toEqual(['new']);
  });
  it('drops a reply asked before an A-B-A switch', () => {
    const gate = requestGate();
    const seen: string[] = [];
    const first = gate.guard((v: string) => seen.push(v)); // asked while A was selected
    gate.invalidate(); // B
    gate.invalidate(); // A again
    first('from the first A request');
    expect(seen).toEqual([]);
  });
});
