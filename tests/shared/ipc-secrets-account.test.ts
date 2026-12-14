import { describe, expect, it } from 'vitest';
import { INVOKE_ARGS, IPC } from '../../src/shared/ipc-contract';

describe('secrets:set', () => {
  it('refuses the account token id', () => {
    expect(INVOKE_ARGS[IPC.secretsSet].safeParse(['howdunnit', 'x'.repeat(40)]).success).toBe(false);
  });

  it('still accepts a provider key', () => {
    expect(INVOKE_ARGS[IPC.secretsSet].safeParse(['openai', 'x'.repeat(40)]).success).toBe(true);
  });
});
