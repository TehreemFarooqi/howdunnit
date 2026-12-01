import { describe, expect, it, vi } from 'vitest';
import { installPermissionPolicy } from '../../../src/main/windows/permissions';

function fakeSession() {
  const s = {
    request: null as null | ((wc: unknown, permission: string, cb: (ok: boolean) => void, details?: unknown) => void),
    check: null as null | ((wc: unknown, permission: string, origin?: string, details?: unknown) => boolean),
    device: null as null | (() => boolean),
    setPermissionRequestHandler: vi.fn((fn) => {
      s.request = fn;
    }),
    setPermissionCheckHandler: vi.fn((fn) => {
      s.check = fn;
    }),
    setDevicePermissionHandler: vi.fn((fn) => {
      s.device = fn;
    }),
  };
  return s;
}

const PERMISSIONS = [
  'media',
  'microphone',
  'audioCapture',
  'camera',
  'videoCapture',
  'display-capture',
  'notifications',
  'geolocation',
  'clipboard-read',
  'openExternal',
  'midi',
  'hid',
  'serial',
  'usb',
];

describe('permission policy', () => {
  it('denies every permission request, including microphone, camera and display capture', () => {
    const ses = fakeSession();
    installPermissionPolicy(ses as never);
    for (const permission of PERMISSIONS) {
      const cb = vi.fn();
      ses.request!({}, permission, cb);
      expect(cb, permission).toHaveBeenCalledWith(false);
    }
  });

  it('answers every permission check and device request with false', () => {
    const ses = fakeSession();
    installPermissionPolicy(ses as never);
    for (const permission of PERMISSIONS) expect(ses.check!({}, permission), permission).toBe(false);
    expect(ses.device!()).toBe(false);
  });
});

describe('permission policy with the meeting capture gate', () => {
  const OVERLAY = 5;
  const gate = (open: { value: boolean }) => ({ allowed: (id: number | null) => open.value && id === OVERLAY });
  const policy = { devOrigin: null, rendererDir: String.raw`C:\app\out\renderer` };
  const PAGE = 'file:///C:/app/out/renderer/overlay/index.html';
  const top = { isMainFrame: true, requestingUrl: PAGE, securityOrigin: 'file:///' };

  it("grants display capture to the overlay's top frame while the gate is open, and to nothing else", () => {
    const open = { value: true };
    const ses = fakeSession();
    installPermissionPolicy(ses as never, gate(open), policy);
    const cb = vi.fn();
    ses.request!({ id: OVERLAY }, 'display-capture', cb, top as never);
    expect(cb).toHaveBeenCalledWith(true);
    expect(ses.check!({ id: OVERLAY }, 'display-capture', 'file:///', top as never)).toBe(true);

    for (const [wc, permission, details] of [
      [{ id: OVERLAY + 1 }, 'display-capture', top], // another window (the settings window)
      [{ id: OVERLAY }, 'display-capture', { isMainFrame: false }], // a subframe of the overlay
      [{ id: OVERLAY }, 'display-capture', undefined],
      [null, 'display-capture', top],
      [
        { id: OVERLAY },
        'display-capture',
        { ...top, requestingUrl: 'https://example.com/overlay/index.html', securityOrigin: 'https://example.com' },
      ],
      [{ id: OVERLAY }, 'display-capture', { ...top, requestingUrl: 'file:///C:/elsewhere/page.html' }],
      [{ id: OVERLAY }, 'display-capture', { ...top, requestingUrl: 'file:///C:/app/out/renderer-evil/index.html' }], // sibling folder with a matching prefix
      [{ id: OVERLAY }, 'display-capture', { ...top, securityOrigin: 'https://example.com' }],
      [{ id: OVERLAY }, 'display-capture', { isMainFrame: true }], // no URL at all
    ] as const) {
      const c = vi.fn();
      ses.request!(wc, permission, c, details as never);
      expect(c, JSON.stringify([wc, details])).toHaveBeenCalledWith(false);
      expect(ses.check!(wc, permission, 'file:///', details as never)).toBe(false);
    }
  });

  it('revokes the grant the moment the gate closes', () => {
    const open = { value: true };
    const ses = fakeSession();
    installPermissionPolicy(ses as never, gate(open), policy);
    open.value = false;
    const cb = vi.fn();
    ses.request!({ id: OVERLAY }, 'display-capture', cb, top as never);
    expect(cb).toHaveBeenCalledWith(false);
    expect(ses.check!({ id: OVERLAY }, 'display-capture', 'file:///', top as never)).toBe(false);
  });

  it('never grants the microphone, camera or anything else, even to the overlay with the gate open', () => {
    const ses = fakeSession();
    installPermissionPolicy(ses as never, gate({ value: true }), policy);
    for (const permission of PERMISSIONS.filter((p) => p !== 'display-capture')) {
      const cb = vi.fn();
      ses.request!({ id: OVERLAY }, permission, cb, top as never);
      expect(cb, permission).toHaveBeenCalledWith(false);
      expect(ses.check!({ id: OVERLAY }, permission, 'file:///', top as never), permission).toBe(false);
    }
    expect(ses.device!()).toBe(false);
  });
});

describe('permission policy: microphone', () => {
  const OVERLAY = 5;
  const policy = { devOrigin: null, rendererDir: String.raw`C:\app\out\renderer` };
  const PAGE = 'file:///C:/app/out/renderer/overlay/index.html';
  const top = { isMainFrame: true, requestingUrl: PAGE, securityOrigin: 'file:///' };
  const make = (open: { value: boolean }) => {
    const ses = fakeSession();
    installPermissionPolicy(ses as never, { allowed: (id) => open.value && id === OVERLAY }, policy);
    return ses;
  };
  const asked = (ses: ReturnType<typeof fakeSession>, wc: unknown, details: unknown) => {
    const cb = vi.fn();
    ses.request!(wc, 'media', cb, details as never);
    return cb.mock.calls[0]![0] as boolean;
  };

  it('grants audio-only media to the overlay top frame while the gate is open, in the request and the check', () => {
    const ses = make({ value: true });
    expect(asked(ses, { id: OVERLAY }, { ...top, mediaTypes: ['audio'] })).toBe(true);
    expect(ses.check!({ id: OVERLAY }, 'media', 'file:///', { ...top, mediaType: 'audio' } as never)).toBe(true);
  });

  it('denies camera, audio plus video, unknown and missing or empty media types', () => {
    const ses = make({ value: true });
    for (const mediaTypes of [['video'], ['audio', 'video'], [], undefined, ['audio', 'unknown']]) {
      expect(asked(ses, { id: OVERLAY }, { ...top, mediaTypes }), JSON.stringify(mediaTypes)).toBe(false);
    }
    for (const mediaType of ['video', 'unknown', undefined]) {
      expect(ses.check!({ id: OVERLAY }, 'media', 'file:///', { ...top, mediaType } as never), String(mediaType)).toBe(
        false,
      );
    }
  });

  it('denies a subframe, another window, an untrusted page and a closed gate', () => {
    const audio = { mediaTypes: ['audio'], mediaType: 'audio' };
    const ses = make({ value: true });
    for (const [wc, details] of [
      [{ id: OVERLAY }, { ...top, ...audio, isMainFrame: false }],
      [{ id: OVERLAY + 1 }, { ...top, ...audio }],
      [null, { ...top, ...audio }],
      [
        { id: OVERLAY },
        {
          ...top,
          ...audio,
          requestingUrl: 'https://example.com/overlay/index.html',
          securityOrigin: 'https://example.com',
        },
      ],
      [{ id: OVERLAY }, { ...top, ...audio, requestingUrl: 'file:///C:/elsewhere/page.html' }],
      [{ id: OVERLAY }, { ...audio, isMainFrame: true }],
    ] as const) {
      expect(asked(ses, wc, details), JSON.stringify([wc, details])).toBe(false);
      expect(ses.check!(wc, 'media', 'file:///', details as never), JSON.stringify([wc, details])).toBe(false);
    }
    const closed = make({ value: false });
    expect(asked(closed, { id: OVERLAY }, { ...top, ...audio })).toBe(false);
    expect(closed.check!({ id: OVERLAY }, 'media', 'file:///', { ...top, ...audio } as never)).toBe(false);
  });

  it('revokes the microphone when the gate closes and leaves the device handler denying', () => {
    const open = { value: true };
    const ses = make(open);
    expect(asked(ses, { id: OVERLAY }, { ...top, mediaTypes: ['audio'] })).toBe(true);
    open.value = false;
    expect(asked(ses, { id: OVERLAY }, { ...top, mediaTypes: ['audio'] })).toBe(false);
    expect(ses.device!()).toBe(false);
  });
});

describe('permission policy without a page policy', () => {
  it('grants nothing even when the gate is open', () => {
    const ses = fakeSession();
    installPermissionPolicy(ses as never, { allowed: () => true });
    const cb = vi.fn();
    ses.request!({ id: 5 }, 'display-capture', cb, {
      isMainFrame: true,
      requestingUrl: 'file:///C:/app/out/renderer/overlay/index.html',
    } as never);
    expect(cb).toHaveBeenCalledWith(false);
  });
});

describe('permission policy: device names for the main window', () => {
  const MAIN = 7;
  const policy = { devOrigin: null, rendererDir: String.raw`C:\app\out\renderer` };
  const PAGE = 'file:///C:/app/out/renderer/app/index.html';
  const top = { isMainFrame: true, requestingUrl: PAGE, securityOrigin: 'file:///' };
  const make = (mainId: number | null = MAIN) => {
    const ses = fakeSession();
    installPermissionPolicy(ses as never, { allowed: () => false }, policy, {
      allowed: (id) => id !== null && id === mainId,
    });
    return ses;
  };
  const asked = (ses: ReturnType<typeof fakeSession>, wc: unknown, permission: string, details: unknown) => {
    const cb = vi.fn();
    ses.request!(wc, permission, cb, details as never);
    return cb.mock.calls[0]![0] as boolean;
  };

  it('answers the check for audio media with yes for the main window top frame, so the microphone list has names', () => {
    const ses = make();
    expect(ses.check!({ id: MAIN }, 'media', 'file:///', { ...top, mediaType: 'audio' } as never)).toBe(true);
  });

  it('never grants a request: the main window cannot open the microphone, the camera or the screen', () => {
    const ses = make();
    for (const permission of PERMISSIONS) {
      expect(
        asked(ses, { id: MAIN }, permission, { ...top, mediaTypes: ['audio'], mediaType: 'audio' }),
        permission,
      ).toBe(false);
    }
    expect(ses.device!()).toBe(false);
  });

  it('answers the check yes for nothing but audio media, and not for another window, a subframe or a foreign page', () => {
    const ses = make();
    for (const permission of PERMISSIONS.filter((p) => p !== 'media')) {
      expect(
        ses.check!({ id: MAIN }, permission, 'file:///', { ...top, mediaType: 'audio' } as never),
        permission,
      ).toBe(false);
    }
    for (const [wc, details] of [
      [{ id: MAIN }, { ...top, mediaType: 'video' }],
      [{ id: MAIN }, { ...top, mediaType: undefined }],
      [{ id: MAIN }, { ...top, mediaType: 'audio', isMainFrame: false }],
      [{ id: MAIN + 1 }, { ...top, mediaType: 'audio' }],
      [null, { ...top, mediaType: 'audio' }],
      [
        { id: MAIN },
        { ...top, mediaType: 'audio', requestingUrl: 'https://example.com/', securityOrigin: 'https://example.com' },
      ],
    ] as const) {
      expect(ses.check!(wc, 'media', 'file:///', details as never), JSON.stringify([wc, details])).toBe(false);
    }
  });

  it('is off when the main window does not exist', () => {
    const ses = make(null);
    expect(ses.check!({ id: MAIN }, 'media', 'file:///', { ...top, mediaType: 'audio' } as never)).toBe(false);
  });
});
