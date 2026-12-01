import { describe, expect, it } from 'vitest';
import { INVOKE_ARGS, IPC } from '../../src/shared/ipc-contract';

// T4: every channel that takes a project id accepts only ids made of word characters and dashes.
const ID_FIRST: string[] = [IPC.projectCatchUp, IPC.projectIndexCancel, IPC.projectSetActive, IPC.projectRemove];
const HOSTILE = [
  '',
  '..',
  '../x',
  '..\\x',
  'a/b',
  'a\\b',
  'C:\\x',
  '\\\\server\\share',
  'a b',
  'a'.repeat(65),
  'x\0y',
  '%2e%2e',
  'a.b',
];

describe('project id arguments', () => {
  it.each(ID_FIRST)('%s accepts an id and rejects path-like or malformed ids', (channel) => {
    const schema = INVOKE_ARGS[channel as keyof typeof INVOKE_ARGS];
    expect(schema.safeParse(['0123456789abcdef']).success).toBe(true);
    for (const bad of HOSTILE) expect(schema.safeParse([bad]).success, JSON.stringify(bad)).toBe(false);
    expect(schema.safeParse([]).success).toBe(false);
    expect(schema.safeParse(['0123456789abcdef', 'extra']).success).toBe(false);
    expect(schema.safeParse([42]).success).toBe(false);
  });

  it('no project channel takes a folder path: pick and list take nothing', () => {
    expect(INVOKE_ARGS[IPC.projectPick].safeParse([]).success).toBe(true);
    expect(INVOKE_ARGS[IPC.projectPick].safeParse(['C:\\Windows']).success).toBe(false);
    expect(INVOKE_ARGS[IPC.projectList].safeParse(['C:\\Windows']).success).toBe(false);
  });
});

describe('reference:reveal', () => {
  const schema = INVOKE_ARGS[IPC.referenceReveal];
  it('takes a project id and a bounded relative path string, nothing else', () => {
    expect(schema.safeParse(['0123456789abcdef', 'src/queue.ts']).success).toBe(true);
    expect(schema.safeParse(['../x', 'src/queue.ts']).success).toBe(false);
    expect(schema.safeParse(['0123456789abcdef', '']).success).toBe(false);
    expect(schema.safeParse(['0123456789abcdef', 'a'.repeat(1025)]).success).toBe(false);
    expect(schema.safeParse(['0123456789abcdef', 42]).success).toBe(false);
    expect(schema.safeParse(['0123456789abcdef']).success).toBe(false);
  });
});

describe('answer:copy', () => {
  const schema = INVOKE_ARGS[IPC.answerCopy];
  it('takes one string up to 20000 characters, allowing newline and tab', () => {
    expect(schema.safeParse(['line1' + String.fromCharCode(10, 9) + 'line2']).success).toBe(true);
    expect(schema.safeParse(['a'.repeat(20000)]).success).toBe(true);
    expect(schema.safeParse(['a'.repeat(20001)]).success).toBe(false);
    expect(schema.safeParse([42]).success).toBe(false);
    expect(schema.safeParse([]).success).toBe(false);
    expect(schema.safeParse(['a', 'b']).success).toBe(false);
  });
  it('rejects other control characters and DEL', () => {
    for (const c of [0, 1, 8, 11, 12, 13, 27, 31, 127]) {
      expect(schema.safeParse(['a' + String.fromCharCode(c) + 'b']).success, String(c)).toBe(false);
    }
  });
});

describe('ask:start and ask:cancel', () => {
  const schema = INVOKE_ARGS[IPC.askStart];
  it('takes a project id, a trimmed bounded question and a request id', () => {
    expect(schema.safeParse(['0123456789abcdef', 'Where is the queue?', 1]).success).toBe(true);
    expect(schema.safeParse(['0123456789abcdef', 'Where is the queue?', 2147483647]).success).toBe(true);
    expect(schema.safeParse(['0123456789abcdef', '   ', 1]).success).toBe(false);
    expect(schema.safeParse(['0123456789abcdef', 'q'.repeat(2001), 1]).success).toBe(false);
    expect(schema.safeParse(['../x', 'Where?', 1]).success).toBe(false);
    expect(schema.safeParse(['0123456789abcdef', 'Where?']).success).toBe(false);
    for (const bad of [0, -1, 1.5, 2147483648, '1', null]) {
      expect(schema.safeParse(['0123456789abcdef', 'Where?', bad]).success, String(bad)).toBe(false);
    }
  });
  it('ask:cancel takes the same kind of request id', () => {
    const cancel = INVOKE_ARGS[IPC.askCancel];
    expect(cancel.safeParse([1]).success).toBe(true);
    for (const bad of [[], [0], [-1], [1.5], [2147483648], ['1']]) expect(cancel.safeParse(bad).success).toBe(false);
  });
});
