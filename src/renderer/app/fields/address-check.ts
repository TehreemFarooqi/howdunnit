import { settingsPatchSchema } from '../../../shared/settings-schema';

/** Why main would refuse this address, in words for the field, or null when it can be saved. The rule is main's own schema. */
export function addressProblem(settingsKey: string, value: string): string | null {
  const patch = { llm: { endpoints: { [settingsKey]: { baseURL: value } } } };
  if (settingsPatchSchema.safeParse(patch).success) return null;
  return 'Enter the full address, starting with http:// or https://, with no password, ? or # in it.';
}
