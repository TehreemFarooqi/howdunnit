/** The one kind of topic. */
export type TopicKind = 'functionality';
export type TopicStatus = 'planned' | 'written' | 'stale' | 'failed' | 'dropped';

export interface Topic {
  id: string;
  kind: TopicKind;
  parent: string | null;
  title: string;
  summary: string;
  /** 1 (minor) to 5 (central). */
  importance: number;
  /** Everyday phrases for the topic, at most 8. */
  aliases: string[];
  /** 0 planned, 1 page written. */
  depth: number;
  status: TopicStatus;
  updatedAt: number;
}

export interface TopicFile {
  topicId: string;
  rel: string;
  role: 'entry' | 'core' | 'support';
  /** The functions or handlers where the functionality begins in this file (an entry file only). Absent when none were given. */
  starts?: string[];
}

export interface TopicEdge {
  src: string;
  dst: string;
  kind: 'related' | 'depends-on';
}

/** The fields of a topic that change after it is stored; only those given change. */
export interface TopicState {
  status?: TopicStatus;
  depth?: number;
  summary?: string;
}
