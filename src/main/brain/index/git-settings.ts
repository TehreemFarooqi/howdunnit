// What every git call on a project is made with.

// The project is untrusted input, and its own git config can name commands git runs
// (core.fsmonitor on ls-files; gpg.program for signed commits when log.showSignature is on) and files anywhere on this
// computer that git reads (mailmap.file, diff.orderFile). An empty order file is a name git cannot open.
export const SAFE_GIT = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'mailmap.file=',
  '-c',
  'diff.orderFile=/dev/null',
];

/**
 * Git reads only what is on the disk, in every call: nothing a repository lacks is fetched. No lazy fetch, and no protocol
 * allowed for a git too old to know that.
 */
export const LOCAL_ONLY = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
