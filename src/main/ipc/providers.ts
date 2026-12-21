import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { availableProviderIds, isProviderId } from '../../shared/providers';
import { PAGE_SECRET_IDS, SECRET_IDS } from '../../shared/secret-ids';
import { getLlmProvider, listLlmProviders } from '../services/llm/registry';
import { providerContext } from '../services/config/provider-context';
import { redactStoredSecrets } from '../services/config/secrets';
import { settings } from '../services/config/settings';
import { getSttProvider, listSttProviders } from '../services/stt/registry';
import { handle } from './handle';
import { UserFacingError } from './user-facing-error';

/** What a call about a provider this build does not offer is refused with. */
export const PROVIDER_NOT_OFFERED = 'That provider is not offered in this version.';

/** An answers provider the build does not offer: the Store build offers the account alone, the GitHub build every provider but it. Test doubles registered by the end-to-end build are not built in, so they pass. */
function llmNotOffered(id: string): boolean {
  return isProviderId(id) && !(availableProviderIds() as readonly string[]).includes(id);
}

/** A speech provider that keeps a key, in a build that takes none (the Store build listens through the account). */
function sttNotOffered(id: string): boolean {
  return SECRET_IDS.includes(id) && !PAGE_SECRET_IDS.includes(id);
}

export function registerProviderIpc(): void {
  handle(IPC.providersList, INVOKE_ARGS[IPC.providersList], () => ({
    llm: listLlmProviders(),
    stt: listSttProviders(),
  }));

  handle(IPC.modelsList, INVOKE_ARGS[IPC.modelsList], (_e, providerId) => {
    if (llmNotOffered(providerId)) throw new UserFacingError(PROVIDER_NOT_OFFERED);
    return getLlmProvider(providerId).listModels(providerContext(providerId, settings().get()));
  });

  handle(IPC.providerVerify, INVOKE_ARGS[IPC.providerVerify], async (_e, kind, providerId) => {
    if (kind === 'stt' ? sttNotOffered(providerId) : llmNotOffered(providerId)) {
      throw new UserFacingError(PROVIDER_NOT_OFFERED);
    }
    const cfg = settings().get();
    const result =
      kind === 'stt'
        ? await getSttProvider(providerId).verify()
        : await getLlmProvider(providerId).verify(providerContext(providerId, cfg));
    return {
      ...result,
      message: result.message === undefined ? undefined : redactStoredSecrets(result.message),
    };
  });
}
