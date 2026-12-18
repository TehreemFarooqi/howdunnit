import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverOriginFor } from '../../src/shared/server-origin';

describe('the account server address a build bakes in', () => {
  it('is the production address for the Store build when none is named', () => {
    expect(serverOriginFor('store', undefined)).toBe('https://api.howdunnit.com');
    expect(serverOriginFor('store', '')).toBe('https://api.howdunnit.com');
  });

  it('is the one named at build time for the Store build, as a normalised origin', () => {
    expect(serverOriginFor('store', 'https://howdunnit-server-staging.howdunnit.workers.dev')).toBe(
      'https://howdunnit-server-staging.howdunnit.workers.dev',
    );
    expect(serverOriginFor('store', 'HTTPS://Staging.Example.TEST:443/')).toBe('https://staging.example.test');
    expect(serverOriginFor('store', 'http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
  });

  it('stops the build on a value that is not a bare http(s) origin, rather than falling back to production', () => {
    for (const bad of ['not a url', 'file:///x', 'https://a.test/path', 'https://a.test/?q=1', 'https://u:p@a.test'])
      expect(() => serverOriginFor('store', bad), bad).toThrow(/HOWDUNNIT_SERVER_URL/);
  });

  it('accepts http only for a loopback host, so a token is never sent in clear to another machine', () => {
    for (const ok of ['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787'])
      expect(serverOriginFor('store', ok), ok).toBe(new URL(ok).origin);
    for (const bad of ['http://staging.example.test', 'http://10.0.0.5:8787', 'http://api.howdunnit.com'])
      expect(() => serverOriginFor('store', bad), bad).toThrow(/HOWDUNNIT_SERVER_URL/);
  });

  it('is none for the GitHub build, whatever is named', () => {
    expect(serverOriginFor('github', undefined)).toBeNull();
    expect(serverOriginFor('github', 'https://api.howdunnit.com')).toBeNull();
    expect(serverOriginFor('github', 'not a url')).toBeNull();
  });
});

const g = globalThis as Record<string, unknown>;
const saved = { flavour: g.__HOWDUNNIT_FLAVOUR__, origin: g.__HOWDUNNIT_SERVER_ORIGIN__ };

afterEach(() => {
  g.__HOWDUNNIT_FLAVOUR__ = saved.flavour;
  g.__HOWDUNNIT_SERVER_ORIGIN__ = saved.origin;
  vi.resetModules();
});

// The build puts these two constants in; a run without them (the headless brain CLI, a test) is the GitHub build with no server.
describe('the address a built app reads', () => {
  const load = async (flavour: string | undefined, origin: string | undefined): Promise<string | null> => {
    if (flavour === undefined) delete g.__HOWDUNNIT_FLAVOUR__;
    else g.__HOWDUNNIT_FLAVOUR__ = flavour;
    if (origin === undefined) delete g.__HOWDUNNIT_SERVER_ORIGIN__;
    else g.__HOWDUNNIT_SERVER_ORIGIN__ = origin;
    vi.resetModules();
    return (await import('../../src/shared/flavour')).BUILT_SERVER_ORIGIN;
  };
  it('is the baked address in the Store build', async () => {
    expect(await load('store', 'https://staging.example.test')).toBe('https://staging.example.test');
  });
  it('is none in the GitHub build, even if an address were present', async () => {
    expect(await load('github', 'https://staging.example.test')).toBeNull();
    expect(await load('github', '')).toBeNull();
  });
  it('is none when the build defined nothing', async () => {
    expect(await load(undefined, undefined)).toBeNull();
    expect(await load('store', undefined)).toBeNull();
  });
});
