/**
 * The time a test that starts real git is given. A git step is a process, and building a repository, syncing it and reading it
 * back is a dozen of them: two to four seconds alone, more than the default five under the whole suite. Tests that are not about
 * git take a runner that starts none (fake-git.ts) and keep the default.
 */
export const REAL_GIT_LIMIT = 60_000;
