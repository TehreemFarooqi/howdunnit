import { describe, expect, it, vi } from 'vitest';
import { createAskField, submitAction } from '../../../src/renderer/overlay/ask-field';

/** An api whose open call settles when the test says so, and the page's view of the field. */
function setup(listening = true) {
  const calls: boolean[] = [];
  const pending: { resolve(): void; reject(e: unknown): void }[] = [];
  const api = {
    overlayAskInput: vi.fn((open: boolean) => {
      calls.push(open);
      if (!open) return Promise.resolve();
      return new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
    }),
  };
  const shown: boolean[] = [];
  const state = { listening };
  const field = createAskField(
    api,
    (open) => shown.push(open),
    () => state.listening,
  );
  const settle = async (): Promise<void> => {
    pending.shift()?.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { api, calls, shown, state, field, settle, pending };
}

describe('the typed field and the window focus', () => {
  it('opening while listening asks main for focus once and shows the field when main has answered', async () => {
    const t = setup();
    t.field.open();
    expect(t.calls).toEqual([true]);
    expect(t.shown).toEqual([]);
    await t.settle();
    expect(t.shown).toEqual([true]);
    expect(t.field.isOpen()).toBe(true);
    t.field.open(); // a second press while it is open asks for nothing more
    expect(t.calls).toEqual([true]);
  });

  it('nothing asks for focus while the meeting is connecting', () => {
    const t = setup(false);
    t.field.open();
    expect(t.calls).toEqual([]);
    expect(t.shown).toEqual([]);
  });

  it.each(['send', 'Escape', 'blur'])(
    '%s closes an open field and gives the focus back once, even if it fires twice',
    async () => {
      const t = setup();
      t.field.open();
      await t.settle();
      t.field.close();
      t.field.close();
      expect(t.calls).toEqual([true, false]);
      expect(t.shown).toEqual([true, false]);
      expect(t.field.isOpen()).toBe(false);
    },
  );

  it('closing a field that is not open gives nothing back', () => {
    const t = setup();
    t.field.close();
    expect(t.calls).toEqual([]);
  });

  it('a drop by the page while main is still answering the open gives the focus back once and never shows the field', async () => {
    const t = setup();
    t.field.open();
    t.field.close();
    expect(t.calls).toEqual([true, false]);
    await t.settle();
    expect(t.calls).toEqual([true, false]);
    expect(t.shown).toEqual([]);
    expect(t.field.isOpen()).toBe(false);
  });

  it('main answering after the meeting stopped listening drops the field and gives the focus back', async () => {
    const t = setup();
    t.field.open();
    t.state.listening = false;
    await t.settle();
    expect(t.calls).toEqual([true, false]);
    expect(t.shown).toEqual([]);
    expect(t.field.isOpen()).toBe(false);
  });

  it('a refused open leaves the field closed and asks for nothing more', async () => {
    const t = setup();
    t.field.open();
    t.pending.shift()!.reject(new Error('refused'));
    await Promise.resolve();
    await Promise.resolve();
    expect(t.calls).toEqual([true]);
    expect(t.field.isOpen()).toBe(false);
    t.field.open(); // and it can be tried again
    expect(t.calls).toEqual([true, true]);
  });
});

describe('Enter in the typed field', () => {
  it('sends a question that is typed, when no answer is being written', () => {
    expect(submitAction({ question: ' Who owns it? ', projectId: 'p1', answering: false })).toBe('send');
  });
  it('keeps the field open with its text while an answer is being written', () => {
    expect(submitAction({ question: 'Who owns it?', projectId: 'p1', answering: true })).toBe('keep');
  });
  it('keeps the text when there is no project to ask about', () => {
    expect(submitAction({ question: 'Who owns it?', projectId: null, answering: false })).toBe('keep');
  });
  it('closes an empty field', () => {
    expect(submitAction({ question: '   ', projectId: 'p1', answering: false })).toBe('close');
    expect(submitAction({ question: '', projectId: 'p1', answering: true })).toBe('close');
  });
});
