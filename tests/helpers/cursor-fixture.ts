import { writeCursorHome, type CursorHome } from './cursor-db';

export interface CursorBubble {
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
}

export interface CursorChatInput {
  id: string;
  name?: string;
  /** Windows path of the folder the chat belongs to. */
  folder: string;
  bubbles: CursorBubble[];
}

/** `file:///c%3A/...` with a lower-case drive letter, which is the shape Cursor writes. */
export function cursorFolderUri(folder: string): string {
  const norm = folder.replace(/\//g, '\\');
  const m = /^([A-Za-z]):\\(.*)$/.exec(norm);
  if (!m) throw new Error('a Cursor folder needs a drive letter');
  return `file:///${m[1].toLowerCase()}%3A/${m[2]
    .split('\\')
    .map((part) => encodeURIComponent(part))
    .join('/')}`;
}

/** A synthetic Cursor user folder. Nothing here is a real transcript. */
export function createCursorFixture(userDir: string, chats: CursorChatInput[]): CursorHome {
  const headers = chats.map((chat, i) => ({
    composerId: chat.id,
    workspaceId: `w${i}`,
    lastUpdatedAt: Date.parse(chat.bubbles.at(-1)?.createdAt ?? '2026-01-01T00:00:00.000Z'),
  }));
  const data = chats.map((chat, i) => ({
    composerId: chat.id,
    raw: JSON.stringify({
      ...(chat.name ? { name: chat.name } : {}),
      createdAt: Date.parse(chat.bubbles[0]?.createdAt ?? '2026-01-01T00:00:00.000Z'),
      workspaceIdentifier: { id: `w${i}` },
      fullConversationHeadersOnly: chat.bubbles.map((bubble, n) => ({
        bubbleId: `b${n}`,
        type: bubble.role === 'user' ? 1 : 2,
      })),
    }),
  }));
  const extraKv = chats.flatMap((chat) =>
    chat.bubbles.map((bubble, n) => ({
      key: `bubbleId:${chat.id}:b${n}`,
      value: JSON.stringify({
        _v: 3,
        type: bubble.role === 'user' ? 1 : 2,
        text: bubble.text,
        createdAt: bubble.createdAt,
      }),
    })),
  );
  const workspaces = chats.map((chat, i) => ({ id: `w${i}`, json: { folder: cursorFolderUri(chat.folder) } }));
  return writeCursorHome(userDir, { headers, data, extraKv, workspaces });
}
