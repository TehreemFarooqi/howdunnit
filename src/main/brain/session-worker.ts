import { parentPort } from 'node:worker_threads';
import { ClaudeCodeSource } from './index/sources/claude-code';
import type { ParseJob, ParseReply } from './index/sources/parse-ahead';

// Entry of a parse thread: it parses the Claude Code session files the index worker names, one at a time, and posts what it
// read. It opens nothing but what parsing a session opens. Started by index/sources/parse-ahead.ts.
const source = new ClaudeCodeSource();
const post = (reply: ParseReply): void => parentPort?.postMessage(reply);

parentPort?.on('message', (job: ParseJob) => {
  source.parse(job.file, job.roots, { sharedNames: job.sharedNames }).then(
    (parsed) => post({ parsed }),
    // The index worker parses it again itself, and says what is wrong with it.
    () => post({ failed: true }),
  );
});
