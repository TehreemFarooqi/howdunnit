import { describe, expect, it } from 'vitest';
import { modelsRequest, resetModels } from '../../../../src/renderer/app/fields/models-request';
import { requestGate } from '../../../../src/renderer/common/request-gate';

describe('modelsRequest', () => {
  it('shows the list when nothing changed since the request was made', async () => {
    const gate = requestGate();
    const shown: string[][] = [];
    await modelsRequest(
      gate,
      () => Promise.resolve(['a']),
      (m) => shown.push(m),
      () => {},
    )();
    expect(shown).toEqual([['a']]);
  });

  it('drops a list asked for after a change that came between making the request and running it', async () => {
    // The address commit makes the request at the event and runs it when the save resolves; a provider switch in between invalidates the gate.
    const gate = requestGate();
    const shown: string[][] = [];
    const run = modelsRequest(
      gate,
      () => Promise.resolve(['old-provider-model']),
      (m) => shown.push(m),
      () => {},
    );
    gate.invalidate();
    await run();
    expect(shown).toEqual([]);
  });

  it('drops a failure note the same way', async () => {
    const gate = requestGate();
    const notes: string[] = [];
    const run = modelsRequest(
      gate,
      () => Promise.reject(new Error('x')),
      () => {},
      () => notes.push('note'),
    );
    gate.invalidate();
    await run();
    expect(notes).toEqual([]);
  });

  it('shows the failure note when nothing changed', async () => {
    const gate = requestGate();
    const notes: string[] = [];
    await modelsRequest(
      gate,
      () => Promise.reject(new Error('x')),
      () => {},
      () => notes.push('note'),
    )();
    expect(notes).toEqual(['note']);
  });
});

describe('resetModels', () => {
  it('empties the list on screen and drops a reply to a request made before it', async () => {
    // An address change clears the old address's models at once; a reply still on its way for the old address must not bring them back.
    const gate = requestGate();
    const shown: string[][] = [];
    const run = modelsRequest(
      gate,
      () => Promise.resolve(['old-address-model']),
      (m) => shown.push(m),
      () => {},
    );
    resetModels<string>(gate, (m) => shown.push(m));
    await run();
    expect(shown).toEqual([[]]);
  });
});
