import { ESLint } from 'eslint';

const linters = new Map<string, ESLint>();

/**
 * Lints `code` as if it lived at `filePath`, with the repository's real config but only `ruleId` on, and returns that
 * rule's messages. A ban test needs neither types nor the other rules, so typed parsing is off: with it on, each run
 * builds a TypeScript program for the whole project. One linter per rule is shared by every case.
 */
export async function banMessages(ruleId: string, filePath: string, code: string): Promise<string[]> {
  let eslint = linters.get(ruleId);
  if (!eslint) {
    eslint = new ESLint({
      cwd: process.cwd(),
      ruleFilter: (rule) => rule.ruleId === ruleId,
      overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
    });
    linters.set(ruleId, eslint);
  }
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).filter((m) => m.ruleId === ruleId).map((m) => m.message);
}
