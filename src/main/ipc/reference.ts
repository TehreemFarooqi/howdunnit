import { clipboard } from 'electron';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { revealReference } from '../services/ask/reference';
import { handle } from './handle';

export function registerReferenceIpc(): void {
  handle(IPC.referenceReveal, INVOKE_ARGS[IPC.referenceReveal], (_e, projectId, path) =>
    revealReference(projectId, path),
  );
  // Runs in main: the renderer's deny-all permission policy blocks navigator.clipboard.
  handle(IPC.answerCopy, INVOKE_ARGS[IPC.answerCopy], async (_e, text) => {
    await clipboard.writeText(text);
  });
}
