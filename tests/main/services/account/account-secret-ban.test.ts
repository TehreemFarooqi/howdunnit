import { describe, expect, it } from 'vitest';
import { banMessages } from '../../../helpers/eslint-ban';

// The ban must still match its target: the account's secret id is touched through account-token.ts alone.
const syntaxMessages = (filePath: string, code: string): Promise<string[]> =>
  banMessages('no-restricted-syntax', filePath, code);

const CALLS = [
  "import { getSecret } from '../config/secrets';\nvoid getSecret('howdunnit');\n",
  "import { setSecret } from '../config/secrets';\nvoid setSecret('howdunnit', 'x');\n",
  "import { clearSecret } from '../config/secrets';\nvoid clearSecret('howdunnit');\n",
  "import { getSecret } from '../config/secrets';\nconst ACCOUNT_SECRET_ID = 'x';\nvoid getSecret(ACCOUNT_SECRET_ID);\n",
];

describe('account secret id ban', () => {
  it.each(CALLS)('refuses direct secret-store access outside account-token.ts: %s', async (code) => {
    expect((await syntaxMessages('src/main/services/ask/answer-runner.ts', code)).length).toBeGreaterThan(0);
  });

  it('allows the same calls inside account-token.ts', async () => {
    for (const code of CALLS)
      expect(await syntaxMessages('src/main/services/account/account-token.ts', code)).toEqual([]);
  });

  it('allows reading a secret by another id', async () => {
    const code = "import { getSecret } from '../config/secrets';\nvoid getSecret('anthropic');\n";
    expect(await syntaxMessages('src/main/services/ask/answer-runner.ts', code)).toEqual([]);
  });
});
