import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { MEETING_RUNNING } from '../services/project/consent-text';
import { secretsStatus, setSecret } from '../services/config/secrets';
import { handle, VALUE_REFUSED } from './handle';
import { UserFacingError } from './user-facing-error';

/** `meetingActive`: a meeting is starting or listening, or a bar exists. A key is not changed then: it would change the account the running meeting uses (T26). */
export function registerSecretsIpc(meetingActive: () => boolean): void {
  handle(
    IPC.secretsSet,
    INVOKE_ARGS[IPC.secretsSet],
    async (_e, id, value) => {
      if (meetingActive()) throw new UserFacingError(MEETING_RUNNING);
      await setSecret(id, value);
      return secretsStatus();
    },
    VALUE_REFUSED,
  );
  handle(IPC.secretsStatus, INVOKE_ARGS[IPC.secretsStatus], () => secretsStatus());
}
