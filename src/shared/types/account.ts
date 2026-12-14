// What the account service tells the main window. Types only: no token, code or server text is part of any of them.

export type AccountStatus =
  | { signedIn: false }
  | {
      signedIn: true;
      email: string;
      status: 'pending' | 'active' | 'stopped';
      allowanceUsedMicros: number;
      allowanceMicros: number;
    };

export type AccountResult =
  | { ok: true }
  | { ok: false; reason: 'bad-code' | 'no-sign-in' | 'expired' | 'server' | 'meeting-running' | 'superseded' };

export type AccountUseResult = { ok: true } | { ok: false; reason: 'not-signed-in' | 'projects-changed' };
