import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// The ban must still match its target: a file outside the account service that imports the token module is an error.
async function messagesFor(filePath: string): Promise<string[]> {
  const eslint = new ESLint({ cwd: process.cwd() });
  const [result] = await eslint.lintText(
    "import { readAccountToken } from '../account/account-token';\nvoid readAccountToken;\n",
    {
      filePath,
    },
  );
  return (result?.messages ?? []).map((m) => `${m.ruleId}:${m.message}`);
}

describe('account token import ban', () => {
  it('refuses an import from outside the account service and the provider context', async () => {
    const m = await messagesFor('src/main/services/ask/answer-runner.ts');
    expect(m.some((x) => x.startsWith('no-restricted-imports'))).toBe(true);
  });

  it('refuses an import from the renderer', async () => {
    const m = await messagesFor('src/renderer/app/App.tsx');
    expect(m.some((x) => x.startsWith('no-restricted-imports'))).toBe(true);
  });

  it.each(['src/main/services/account/account-service.ts', 'src/main/services/config/provider-context.ts'])(
    'allows %s',
    async (file) => {
      const m = await messagesFor(file);
      expect(m.filter((x) => x.startsWith('no-restricted-imports'))).toEqual([]);
    },
  );
});
