// On Windows a program named without a folder is looked for in the current folder before the PATH, and that folder may be
// a project's. This turns that off for this process, its worker threads and what it starts. Imported first by the main
// process, before anything starts a program.
process.env.NoDefaultCurrentDirectoryInExePath = '1';
export {};
