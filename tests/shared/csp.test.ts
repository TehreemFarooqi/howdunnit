import { describe, expect, it } from 'vitest';
import { PROD_CSP, devCsp } from '../../src/shared/csp';

const directive = (csp: string, name: string): string | undefined =>
  csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(name + ' ') || d === name);

describe('content security policy', () => {
  it('the strict policy allows only own scripts, no network, no plugins, no inline script', () => {
    expect(directive(PROD_CSP, 'default-src')).toBe("default-src 'none'");
    expect(directive(PROD_CSP, 'script-src')).toBe("script-src 'self'");
    expect(directive(PROD_CSP, 'connect-src')).toBe("connect-src 'none'");
    expect(directive(PROD_CSP, 'object-src')).toBe("object-src 'none'");
    expect(directive(PROD_CSP, 'base-uri')).toBe("base-uri 'none'");
    expect(directive(PROD_CSP, 'form-action')).toBe("form-action 'none'");
    expect(PROD_CSP).not.toMatch(/unsafe-|https?:|\*/);
  });

  it('the dev policy loosens only script, style and connect, for the local dev server', () => {
    const dev = devCsp();
    expect(directive(dev, 'script-src')).toBe("script-src 'self' 'unsafe-inline'");
    expect(directive(dev, 'style-src')).toBe("style-src 'self' 'unsafe-inline'");
    expect(directive(dev, 'connect-src')).toBe("connect-src 'self' ws://localhost:* http://localhost:*");
    expect(directive(dev, 'object-src')).toBe("object-src 'none'");
    expect(directive(dev, 'default-src')).toBe("default-src 'none'");
    expect(dev).not.toContain('unsafe-eval');
  });
});
