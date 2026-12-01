import { app } from 'electron';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { handle } from './handle';

export function registerAppIpc(): void {
  handle(IPC.appInfo, INVOKE_ARGS[IPC.appInfo], () => ({
    version: app.getVersion(),
    platform: process.platform,
  }));
}
