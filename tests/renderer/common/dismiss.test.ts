import { describe, expect, it, vi } from 'vitest';
import { listenForDismiss, type DismissTarget } from '../../../src/renderer/common/useDismiss';

function fakeDocument(): {
  target: DismissTarget;
  fire(type: 'mousedown' | 'keydown', e: object): void;
  listening(): number;
} {
  const on = new Map<string, Set<(e: Event) => void>>();
  const target: DismissTarget = {
    addEventListener: (type, fn) => void (on.get(type) ?? on.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type, fn) => void on.get(type)?.delete(fn),
  };
  return {
    target,
    fire: (type, e) => on.get(type)?.forEach((fn) => fn(e as Event)),
    listening: () => [...on.values()].reduce((n, s) => n + s.size, 0),
  };
}
const node = (): Node => ({}) as Node;
const holding = (...nodes: Node[]): { contains(n: Node): boolean } => ({ contains: (n) => nodes.includes(n) });

describe('listenForDismiss', () => {
  it('a press inside the panel or on the button that opened it keeps it; a press anywhere else dismisses', () => {
    const doc = fakeDocument();
    const onDismiss = vi.fn();
    const inPanel = node();
    const onButton = node();
    listenForDismiss(doc.target, { inside: () => [holding(inPanel), holding(onButton)], escape: true, onDismiss });
    doc.fire('mousedown', { target: inPanel });
    doc.fire('mousedown', { target: onButton });
    expect(onDismiss).not.toHaveBeenCalled();
    doc.fire('mousedown', { target: node() });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
  it('an element not mounted counts as not holding the press', () => {
    const doc = fakeDocument();
    const onDismiss = vi.fn();
    listenForDismiss(doc.target, { inside: () => [null, undefined], escape: false, onDismiss });
    doc.fire('mousedown', { target: node() });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
  it('reads what is inside at the moment of the press', () => {
    const doc = fakeDocument();
    const onDismiss = vi.fn();
    const pressed = node();
    let inside = holding();
    listenForDismiss(doc.target, { inside: () => [inside], escape: false, onDismiss });
    inside = holding(pressed);
    doc.fire('mousedown', { target: pressed });
    expect(onDismiss).not.toHaveBeenCalled();
  });
  it('Escape dismisses only when asked, and another key never does', () => {
    const withEscape = fakeDocument();
    const a = vi.fn();
    listenForDismiss(withEscape.target, { inside: () => [], escape: true, onDismiss: a });
    withEscape.fire('keydown', { key: 'Enter' });
    expect(a).not.toHaveBeenCalled();
    withEscape.fire('keydown', { key: 'Escape' });
    expect(a).toHaveBeenCalledTimes(1);
    const without = fakeDocument();
    listenForDismiss(without.target, { inside: () => [], escape: false, onDismiss: vi.fn() });
    expect(without.listening()).toBe(1);
  });
  it('stops listening when the returned function is called', () => {
    const doc = fakeDocument();
    const stop = listenForDismiss(doc.target, { inside: () => [], escape: true, onDismiss: vi.fn() });
    expect(doc.listening()).toBe(2);
    stop();
    expect(doc.listening()).toBe(0);
  });
});
