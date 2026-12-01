import { endpointOf, type EndpointAddresses } from '../../../shared/provider-endpoints';

interface DestinationSettings {
  provider: string;
  model: string;
  endpoints: EndpointAddresses;
}

/**
 * Where an answer would go: the answers provider's id, its base URL for a provider with a configurable endpoint, and the model.
 * Auto-answer consent is pinned to this, not to the provider id alone, so a change of address or model after agreeing also ends it.
 */
export function answerDestination(llm: DestinationSettings): string {
  return JSON.stringify([llm.provider, endpointOf({ llm }, llm.provider) ?? '', llm.model]);
}
