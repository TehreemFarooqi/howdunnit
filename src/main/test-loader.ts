import { join } from 'node:path';
import type { LlmProvider } from './services/llm/provider';
import type { ServiceOverrides } from './services/registry';
import type { SttProvider } from './services/stt/provider';

/**
 * What the end-to-end test build (tests/e2e/app/install.ts, built to testing/install.js beside the main bundle and never packaged) is
 * given. A separate bundle holds its own copy of every module it imports, so the registries are passed in: a provider added to that copy
 * would never be seen by the app.
 */
export interface InstallDeps {
  env: NodeJS.ProcessEnv;
  registerLlmProvider(p: LlmProvider): void;
  registerSttProvider(p: SttProvider): void;
  appendSwitch(name: string): void;
}

/** The test build registers its providers and answers with what the services should use in place of the real thing. */
export interface TestBuild {
  install(deps: InstallDeps): ServiceOverrides;
}

export interface LoaderEnv extends InstallDeps {
  isPackaged: boolean;
  /** The folder of the main bundle; the test build sits in its `testing` folder. */
  dir: string;
  require: (path: string) => TestBuild;
  exists: (path: string) => boolean;
}

/**
 * The one place the end-to-end gate is checked: unpackaged and HOWDUNNIT_E2E=1. Returns the test build's overrides for
 * `configureServices` (services/registry.ts), or null when it was not loaded.
 */
export function loadTestBuild(o: LoaderEnv): ServiceOverrides | null {
  if (o.isPackaged || o.env.HOWDUNNIT_E2E !== '1') return null;
  const path = join(o.dir, 'testing', 'install.js');
  if (!o.exists(path)) throw new Error('Test build missing: run npm run build');
  const { env, registerLlmProvider, registerSttProvider, appendSwitch } = o;
  return o.require(path).install({ env, registerLlmProvider, registerSttProvider, appendSwitch });
}
