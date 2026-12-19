import { describe, expect, it, vi } from 'vitest';
import { runX11Relaunch, x11RelaunchPlan } from '../../src/main/x11-relaunch';

const argv = ['/usr/bin/howdunnit', '--some-flag'];

describe('x11RelaunchPlan', () => {
  it('relaunches a direct Linux launch on Wayland onto X11, once', () => {
    const plan = x11RelaunchPlan({
      platform: 'linux',
      packaged: true,
      e2e: false,
      argv,
      env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      execPath: '/opt/Howdunnit/howdunnit',
    });
    expect(plan).toEqual({
      relaunch: true,
      mode: 'relaunch',
      args: ['--some-flag', '--ozone-platform=x11'],
    });
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: false,
        argv,
        env: { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' },
        execPath: '/opt/Howdunnit/howdunnit',
      }).relaunch,
    ).toBe(true);
  });

  it('does not relaunch when X11 is already requested, the session is not Wayland, or there is no display', () => {
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: false,
        argv: [...argv, '--ozone-platform=x11'],
        env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      }).relaunch,
    ).toBe(false);
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: false,
        argv: [...argv, '--ozone-platform', 'x11'],
        env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      }).relaunch,
    ).toBe(false);
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: false,
        argv,
        env: { DISPLAY: ':0' },
      }).relaunch,
    ).toBe(false);
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: false,
        argv,
        env: { WAYLAND_DISPLAY: 'wayland-0' },
      }).relaunch,
    ).toBe(false);
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: false,
        argv,
        env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', HOWDUNNIT_X11_RELAUNCHED: '1' },
      }).relaunch,
    ).toBe(false);
  });

  it('spawns the AppImage only when APPDIR is set and execPath is inside APPDIR', () => {
    const image = x11RelaunchPlan({
      platform: 'linux',
      packaged: true,
      e2e: false,
      argv,
      env: {
        WAYLAND_DISPLAY: 'wayland-0',
        DISPLAY: ':0',
        APPIMAGE: '/home/me/howdunnit.AppImage',
        APPDIR: '/tmp/.mount_howdun123',
      },
      execPath: '/tmp/.mount_howdun123/howdunnit',
    });
    expect(image).toEqual({
      relaunch: true,
      mode: 'spawn',
      execPath: '/home/me/howdunnit.AppImage',
      args: ['--some-flag', '--ozone-platform=x11'],
    });
    // execPath has its links resolved; APPDIR is the mount path as the runtime built it, which may run through a link
    // (TMPDIR behind a symlink). Both are compared as real paths.
    const links: Record<string, string> = { '/home/me/tmp/.mount_howdun123': '/var/scratch/.mount_howdun123' };
    const throughLink = x11RelaunchPlan({
      platform: 'linux',
      packaged: true,
      e2e: false,
      argv,
      env: {
        WAYLAND_DISPLAY: 'wayland-0',
        DISPLAY: ':0',
        APPIMAGE: '/home/me/howdunnit.AppImage',
        APPDIR: '/home/me/tmp/.mount_howdun123',
      },
      execPath: '/var/scratch/.mount_howdun123/howdunnit',
      realpath: (p) => links[p] ?? p,
    });
    expect(throughLink).toEqual({
      relaunch: true,
      mode: 'spawn',
      execPath: '/home/me/howdunnit.AppImage',
      args: ['--some-flag', '--ozone-platform=x11'],
    });
    // A path that cannot be resolved (gone, or unreadable) never counts as inside.
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: false,
        argv,
        env: {
          WAYLAND_DISPLAY: 'wayland-0',
          DISPLAY: ':0',
          APPIMAGE: '/home/me/howdunnit.AppImage',
          APPDIR: '/tmp/.mount_howdun123',
        },
        execPath: '/tmp/.mount_howdun123/howdunnit',
        realpath: () => {
          throw new Error('ENOENT');
        },
      }),
    ).toEqual({ relaunch: true, mode: 'relaunch', args: ['--some-flag', '--ozone-platform=x11'] });
    // A .deb started from a terminal inside an AppImage editor inherits APPIMAGE and APPDIR from the editor.
    const fromEditor = x11RelaunchPlan({
      platform: 'linux',
      packaged: true,
      e2e: false,
      argv,
      env: {
        WAYLAND_DISPLAY: 'wayland-0',
        DISPLAY: ':0',
        APPIMAGE: '/opt/cursor.AppImage',
        APPDIR: '/tmp/.mount_cursor123',
      },
      execPath: '/opt/Howdunnit/howdunnit',
    });
    expect(fromEditor).toEqual({
      relaunch: true,
      mode: 'relaunch',
      args: ['--some-flag', '--ozone-platform=x11'],
    });
    // Missing APPDIR or a sibling directory sharing a string prefix must not trigger AppImage spawn.
    for (const bad of [
      { env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', APPIMAGE: '/opt/a.AppImage' }, execPath: '/opt/a/bin' },
      {
        env: {
          WAYLAND_DISPLAY: 'wayland-0',
          DISPLAY: ':0',
          APPIMAGE: '/opt/a.AppImage',
          APPDIR: '/tmp/.mount_app',
        },
        execPath: '/tmp/.mount_app2/howdunnit',
      },
      {
        env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', APPIMAGE: '/opt/a.AppImage', APPDIR: '/' },
        execPath: '/opt/Howdunnit/howdunnit',
      },
    ]) {
      expect(x11RelaunchPlan({ platform: 'linux', packaged: true, e2e: false, argv, ...bad })).toEqual({
        relaunch: true,
        mode: 'relaunch',
        args: ['--some-flag', '--ozone-platform=x11'],
      });
    }
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: false,
        e2e: false,
        argv,
        env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      }).relaunch,
    ).toBe(false);
  });

  it('stays off for an end-to-end run and for every system but Linux', () => {
    expect(
      x11RelaunchPlan({
        platform: 'linux',
        packaged: true,
        e2e: true,
        argv,
        env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      }).relaunch,
    ).toBe(false);
    for (const platform of ['win32', 'darwin']) {
      expect(
        x11RelaunchPlan({
          platform,
          packaged: true,
          e2e: false,
          argv,
          env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
        }).relaunch,
      ).toBe(false);
    }
  });
});

describe('runX11Relaunch', () => {
  it('spawns the AppImage detached with stdio ignored, unrefs it, and exits without calling app.relaunch', () => {
    const env: NodeJS.ProcessEnv = { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' };
    const unref = vi.fn();
    const on = vi.fn();
    const spawn = vi.fn(() => ({ unref, on }));
    const relaunch = vi.fn();
    const exit = vi.fn();
    const ran = runX11Relaunch(
      { relaunch: true, mode: 'spawn', execPath: '/home/me/howdunnit.AppImage', args: ['--ozone-platform=x11'] },
      { env, spawn, relaunch, exit },
    );
    expect(ran).toBe(true);
    expect(spawn).toHaveBeenCalledWith('/home/me/howdunnit.AppImage', ['--ozone-platform=x11'], {
      detached: true,
      stdio: 'ignore',
      env: { ...env, HOWDUNNIT_X11_RELAUNCHED: '1' },
    });
    expect(on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(unref).toHaveBeenCalledOnce();
    expect(relaunch).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('uses app.relaunch for a non-AppImage install and exits', () => {
    const env: NodeJS.ProcessEnv = { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' };
    const spawn = vi.fn();
    const relaunch = vi.fn();
    const exit = vi.fn();
    const ran = runX11Relaunch(
      { relaunch: true, mode: 'relaunch', args: ['--flag', '--ozone-platform=x11'] },
      { env, spawn, relaunch, exit },
    );
    expect(ran).toBe(true);
    expect(env.HOWDUNNIT_X11_RELAUNCHED).toBe('1');
    expect(relaunch).toHaveBeenCalledExactlyOnceWith({ args: ['--flag', '--ozone-platform=x11'] });
    expect(spawn).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});
