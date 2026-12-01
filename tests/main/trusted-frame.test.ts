import { describe, expect, it } from 'vitest';
import { devOriginOf, isTrustedPage, type SenderPolicy } from '../../src/main/trusted-frame';

const dev: SenderPolicy = { devOrigin: 'http://localhost:5173', rendererDir: 'C:\\app\\out\\renderer' };
const file: SenderPolicy = { devOrigin: null, rendererDir: 'C:\\app\\out\\renderer' };
const filePage = 'file:///C:/app/out/renderer/overlay/index.html';

describe('isTrustedPage', () => {
  it('trusts the dev server page only with the dev origin', () => {
    const url = 'http://localhost:5173/overlay/index.html';
    expect(isTrustedPage(url, 'http://localhost:5173', dev)).toBe(true);
    expect(isTrustedPage(url, 'http://localhost:9999', dev)).toBe(false);
  });
  it('trusts a built file page with an opaque or file origin, not a web origin or garbage', () => {
    expect(isTrustedPage(filePage, 'null', file)).toBe(true);
    expect(isTrustedPage(filePage, 'file:///', file)).toBe(true);
    expect(isTrustedPage(filePage, 'https://evil.example', file)).toBe(false);
    expect(isTrustedPage(filePage, 'not a url', file)).toBe(false);
  });
  it('treats a missing origin as acceptable but a missing url or policy as untrusted', () => {
    expect(isTrustedPage(filePage, undefined, file)).toBe(true);
    expect(isTrustedPage(filePage, 'null', undefined)).toBe(false);
    expect(isTrustedPage(undefined, 'null', file)).toBe(false);
  });
  it('trusts a page URL that carries a query string or a hash', () => {
    expect(isTrustedPage(filePage + '?theme=light', 'file:///', file)).toBe(true);
    const devUrl = 'http://localhost:5173/app/index.html?theme=dark#x';
    expect(isTrustedPage(devUrl, 'http://localhost:5173', dev)).toBe(true);
  });
  it('does not trust a file page outside the renderer folder, query or not', () => {
    expect(isTrustedPage('file:///C:/elsewhere/overlay/index.html?theme=dark', 'file:///', file)).toBe(false);
  });
  it('does not trust an http page when there is no dev origin', () => {
    expect(isTrustedPage('http://localhost:5173/overlay/index.html', 'http://localhost:5173', file)).toBe(false);
  });
});

describe('devOriginOf', () => {
  it('gives the origin of an http URL and null for file:, data: and garbage', () => {
    expect(devOriginOf('http://localhost:5173/x')).toBe('http://localhost:5173');
    expect(devOriginOf('file:///C:/a.html')).toBeNull();
    expect(devOriginOf('data:text/html,hi')).toBeNull();
    expect(devOriginOf('garbage')).toBeNull();
    expect(devOriginOf(undefined)).toBeNull();
  });
});
