import { accountAvailable } from '../shared/flavour';
import type { InvokeChannel } from '../shared/ipc-contract';
import { errorCode, errorTag, isBusy, isDamaged, isDiskFull } from './brain/model/errors';

const REPORT = accountAvailable() ? 'write to support@howdunnit.com' : 'report it on GitHub';

/**
 * What a person reads when something failed that no code expected: what did not happen, why when the error says so, and
 * what to do. Only the error's name and code are used, never its message, which can hold a path, a key or provider text.
 */
export function failureText(what: string, err: unknown, where: string): string {
  const code = errorCode(err);
  if (isDiskFull(err)) return `${what}, because the disk is full. Free some space, then try again.`;
  if (isDamaged(err))
    return `${what}, because the project's index is damaged. Remove the project, then connect its folder again.`;
  if (isBusy(err))
    return `${what}, because a file Howdunnit needs is in use. Close other programs that may be using it, then try again.`;
  if (code === 'EACCES' || code === 'EPERM')
    return `${what}, because Howdunnit was not allowed to use a file it needs (${code}). Check the file permissions, then try again.`;
  if (code === 'ENOENT') return `${what}, because a file Howdunnit needs is missing (${code}).`;
  return `${what}. Try again. If it happens again, ${REPORT} with this code: ${where} ${errorTag(err)}.`;
}

/** What did not happen when a call fails, for each call a window can make. The compiler refuses a channel without one. */
export const WHAT_FAILED: Record<InvokeChannel, string> = {
  'settings:get': 'Your settings could not be read',
  'settings:set': 'The settings file could not be written',
  'secrets:set': 'The key was not saved',
  'secrets:status': 'Your saved keys could not be checked',
  'providers:list': 'The list of AI providers could not be read',
  'models:list': 'The list of models could not be read',
  'provider:verify': 'The key could not be tested',
  'app:info': 'The version could not be read',
  'window:show-main': 'The main window could not be opened',
  'overlay:resize': 'The meeting bar could not be resized',
  'overlay:collapse': 'The meeting bar could not be collapsed or expanded',
  'project:pick': 'The project was not connected',
  'project:disclosure': 'This project could not be opened',
  'project:prepare': 'Preparing did not start',
  'project:list': 'Your projects could not be read',
  'project:catch-up': 'Catching up did not finish',
  'project:index-cancel': 'Reading could not be stopped',
  'project:set-active': 'The project was not selected',
  'project:remove': 'The project was not removed',
  'notes:build': 'Preparing did not start',
  'notes:status': 'The state of the project notes could not be read',
  'notes:stop': 'Preparing could not be stopped',
  'reference:reveal': 'The file could not be shown',
  'answer:copy': 'The clipboard did not take the text',
  'ask:start': 'The question was not answered',
  'ask:cancel': 'The answer could not be stopped',
  'meeting:start': 'Listening did not start',
  'meeting:stop': 'Listening could not be stopped',
  'meeting:status': 'The state of the meeting could not be read',
  'meeting:ask': 'The question was not answered',
  'overlay:ask-input': 'The question box could not be opened',
  'meeting:disclosure': 'The meeting screen could not be opened',
  'meeting:agree': 'The meeting did not start',
  'meeting:capture-failed': 'The sound problem could not be recorded',
  'meeting:set-source': 'The sound source could not be switched',
  'meeting:audio-test': 'The audio check did not start',
  'meeting:audio-test-report': 'The audio check could not report',
  'account:status': 'Your account could not be read',
  'account:sign-in': 'The sign-in page could not be opened',
  'account:paste-code': 'The sign-in code could not be used',
  'account:sign-out': 'Signing out did not finish',
  'account:open-web': 'The website could not be opened',
  'answer:feedback': 'Your rating was not sent',
  'update:status': 'The state of updates could not be read',
  'update:restart': 'Howdunnit could not restart to update',
};
