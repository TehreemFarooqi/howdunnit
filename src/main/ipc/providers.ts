import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { getLlmProvider, listLlmProviders } from '../services/llm/registry';
import { providerContext } from '../services/config/provider-context';
import { redactStoredSecrets } from '../services/config/secrets';
import { settings } from '../services/config/settings';
import { getSttProvider, listSttProviders } from '../services/stt/registry';
import { handle } from './handle';

export function registerProviderIpc(): void {
  handle(IPC.providersList, INVOKE_ARGS[IPC.providersList], () => ({
    llm: listLlmProviders(),
    stt: listSttProviders(),
  }));

  handle(IPC.modelsList, INVOKE_ARGS[IPC.modelsList], (_e, providerId) =>
    getLlmProvider(providerId).listModels(providerContext(providerId, settings().get())),
  );

  handle(IPC.providerVerify, INVOKE_ARGS[IPC.providerVerify], async (_e, kind, providerId) => {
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
