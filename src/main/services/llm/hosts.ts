// The fixed hosts of the hosted providers, read from their specs. Every client is given its host explicitly, so an
// environment variable such as ANTHROPIC_BASE_URL can never redirect a key. The native clients and the AI SDK read it from here.
import { CLOUD_PROVIDER_IDS, hostedSpec, type CloudProviderId } from '../../../shared/providers';

const table = (pick: (host: string, apiPath: string) => string): Readonly<Record<CloudProviderId, string>> =>
  Object.fromEntries(CLOUD_PROVIDER_IDS.map((id) => [id, pick(hostedSpec(id).host, hostedSpec(id).apiPath)])) as Record<
    CloudProviderId,
    string
  >;

/** The host of each hosted provider, with no path. */
export const HOSTS: Readonly<Record<CloudProviderId, string>> = table((host) => host);

/** The base URL the AI SDK (and the OpenAI client) is given for each hosted provider: the host plus the API path. */
export const PROVIDER_HOSTS: Readonly<Record<CloudProviderId, string>> = table((host, apiPath) => host + apiPath);

/** A URL under a provider's API path, for the calls made with plain fetch (model lists, key checks). */
export const apiUrl = (id: CloudProviderId, path: string): string => `${PROVIDER_HOSTS[id]}${path}`;
