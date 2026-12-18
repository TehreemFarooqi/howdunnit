import { randomUUID } from 'node:crypto';

/** How many finished answers of this app run can still be rated. */
export const ANSWER_LOG_SIZE = 50;

export interface LoggedAnswer {
  id: string;
  question: string;
  answer: string;
  notFound: boolean;
  model: string;
  /** Epoch milliseconds the answer ended. */
  answeredAt: number;
}

export interface AnswerLog {
  /** Keeps one finished answer and returns its id. The oldest answer beyond the last 50 is forgotten. */
  record(entry: Omit<LoggedAnswer, 'id'>): string;
  get(id: string): LoggedAnswer | undefined;
  size(): number;
  /** Forgets every answer: after the account signs out or changes, nothing kept can be rated. */
  clear(): void;
}

/**
 * The last finished answers of this run, in memory only: nothing here is written to disk, and a restart empties it. The window can
 * rate an answer only by the id main gave it, so what is sent to the server is always text main produced itself.
 */
export function createAnswerLog(limit: number = ANSWER_LOG_SIZE): AnswerLog {
  const entries = new Map<string, LoggedAnswer>();
  return {
    record(entry) {
      const id = randomUUID();
      entries.set(id, { id, ...entry });
      while (entries.size > limit) entries.delete(entries.keys().next().value as string);
      return id;
    },
    get: (id) => entries.get(id),
    size: () => entries.size,
    clear: () => entries.clear(),
  };
}

/** The log of this run. */
export const answerLog: AnswerLog = createAnswerLog();
