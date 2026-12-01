import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import type { NotesService } from '../services/notes/notes';
import { getNotes } from '../services/registry';
import { handle } from './handle';

/**
 * Build, stop and status come from the main window only (the table in the contract; handle() refuses the bar and any other page
 * before these run), and the arguments are validated by the contract schema in handle(). Consent is not part of the settings patch.
 * The project notes are turned on in one place, the prepare sheet's `project:prepare`, and no channel turns them off.
 */
export function registerNotesIpc(service: NotesService = getNotes()): void {
  handle(IPC.notesBuild, INVOKE_ARGS[IPC.notesBuild], async (_event, id) => {
    await service.build(id);
  });
  handle(IPC.notesStatus, INVOKE_ARGS[IPC.notesStatus], (_event, id) => service.status(id));
  handle(IPC.notesStop, INVOKE_ARGS[IPC.notesStop], (_event, id) => service.stop(id));
}
