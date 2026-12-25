import type { DatabaseSync } from 'node:sqlite';

/** The layout version `PRAGMA user_version` holds once the tables below are in place. An index stamped with another version is not opened. */
export const SCHEMA_VERSION = 3;

/**
 * Per-connection settings, run at every open (journal_mode must run outside a transaction). The waiting time comes first:
 * the statement after it already needs the file, which a connection that is closing holds for a moment.
 */
export const CONNECTION = `PRAGMA busy_timeout = 2000;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;`;

/**
 * Version 3's tables. A change an index cannot work with (a changed column, a table the code now needs) raises SCHEMA_VERSION.
 * Nothing rebuilds an index of another version on its own, because its notes cost money to write: it is refused, and the
 * project has to be read again. A table the code no longer uses is dropped here without a raise: an index keeps it, unused.
 */
export const BASELINE = `
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  locator TEXT NOT NULL,
  ts INTEGER NOT NULL,
  text TEXT NOT NULL,
  hash TEXT NOT NULL,
  l0 INTEGER,
  l1 INTEGER
);
CREATE INDEX IF NOT EXISTS docs_source ON docs(source);
CREATE INDEX IF NOT EXISTS docs_lines ON docs(source, l0);
CREATE INDEX IF NOT EXISTS docs_locator ON docs(source, locator);
-- The documents of the history are listed by kind for every question, without reading the text of the others.
CREATE INDEX IF NOT EXISTS docs_kind ON docs(kind, source, locator);
CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  text, content='docs', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS docs_ai AFTER INSERT ON docs BEGIN
  INSERT INTO docs_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER IF NOT EXISTS docs_ad AFTER DELETE ON docs BEGIN
  INSERT INTO docs_fts(docs_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  present INTEGER NOT NULL DEFAULT 1,
  info TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS file_changes (
  rel TEXT PRIMARY KEY,
  change TEXT NOT NULL CHECK (change IN ('added','changed','deleted')),
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS file_index (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  rel TEXT NOT NULL,
  rel_lower TEXT NOT NULL,
  stem TEXT NOT NULL,
  lang TEXT NOT NULL,
  role TEXT NOT NULL,
  method TEXT NOT NULL,
  lines INTEGER NOT NULL,
  path_tokens TEXT NOT NULL,
  symbol_tokens TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  rank REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS file_index_stem ON file_index(stem);
CREATE INDEX IF NOT EXISTS file_index_rel ON file_index(rel);
CREATE VIRTUAL TABLE IF NOT EXISTS file_fts USING fts5(
  path_tokens, symbol_tokens, summary, content='file_index', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS file_index_ai AFTER INSERT ON file_index BEGIN
  INSERT INTO file_fts(rowid, path_tokens, symbol_tokens, summary) VALUES (new.id, new.path_tokens, new.symbol_tokens, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS file_index_ad AFTER DELETE ON file_index BEGIN
  INSERT INTO file_fts(file_fts, rowid, path_tokens, symbol_tokens, summary) VALUES ('delete', old.id, old.path_tokens, old.symbol_tokens, old.summary);
END;
CREATE TRIGGER IF NOT EXISTS file_index_au AFTER UPDATE OF path_tokens, symbol_tokens, summary ON file_index BEGIN
  INSERT INTO file_fts(file_fts, rowid, path_tokens, symbol_tokens, summary) VALUES ('delete', old.id, old.path_tokens, old.symbol_tokens, old.summary);
  INSERT INTO file_fts(rowid, path_tokens, symbol_tokens, summary) VALUES (new.id, new.path_tokens, new.symbol_tokens, new.summary);
END;
CREATE TABLE IF NOT EXISTS symbols (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  norm TEXT NOT NULL,
  kind TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  depth INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS symbols_norm ON symbols(norm);
CREATE INDEX IF NOT EXISTS symbols_name ON symbols(name);
CREATE INDEX IF NOT EXISTS symbols_file ON symbols(file_id);
CREATE TABLE IF NOT EXISTS comment_ranges (file_id INTEGER NOT NULL, start_row INTEGER NOT NULL, start_col INTEGER NOT NULL, end_row INTEGER NOT NULL, end_col INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS comment_ranges_file ON comment_ranges(file_id);
CREATE TABLE IF NOT EXISTS imports (file_id INTEGER NOT NULL, spec TEXT NOT NULL, kind TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS imports_file ON imports(file_id);
CREATE TABLE IF NOT EXISTS call_uses (
  file_id INTEGER NOT NULL, caller_name TEXT NOT NULL, caller_line INTEGER NOT NULL, name TEXT NOT NULL, qualifier TEXT NOT NULL,
  kind TEXT NOT NULL, line INTEGER NOT NULL, scan INTEGER NOT NULL, recv_type TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS call_uses_file ON call_uses(file_id);
CREATE TABLE IF NOT EXISTS fn_info (file_id INTEGER NOT NULL, start_line INTEGER NOT NULL, name TEXT NOT NULL, owner TEXT NOT NULL, receiver TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS fn_info_file ON fn_info(file_id);
CREATE TABLE IF NOT EXISTS field_types (file_id INTEGER NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS field_types_file ON field_types(file_id);
CREATE TABLE IF NOT EXISTS import_alias (file_id INTEGER NOT NULL, alias TEXT NOT NULL, spec TEXT NOT NULL, member INTEGER NOT NULL, name TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS import_alias_file ON import_alias(file_id);
CREATE TABLE IF NOT EXISTS file_package (file_id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS call_edges (
  src INTEGER NOT NULL, dst INTEGER NOT NULL, kind TEXT NOT NULL, tier TEXT NOT NULL, line INTEGER NOT NULL, scan INTEGER NOT NULL, via TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (src, dst, kind)
);
CREATE INDEX IF NOT EXISTS call_edges_dst ON call_edges(dst);
CREATE TABLE IF NOT EXISTS edges (src INTEGER NOT NULL, dst INTEGER NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (src, dst, kind));
CREATE INDEX IF NOT EXISTS edges_dst ON edges(dst);
CREATE TABLE IF NOT EXISTS commit_files (sha TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (sha, path));
CREATE INDEX IF NOT EXISTS commit_files_path ON commit_files(path);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  parent TEXT,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  links TEXT NOT NULL DEFAULT '[]',
  related TEXT NOT NULL DEFAULT '[]',
  history TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ok',
  model TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  stale_at INTEGER
);
CREATE INDEX IF NOT EXISTS notes_parent ON notes(parent);
CREATE TABLE IF NOT EXISTS note_files (note_id TEXT NOT NULL, rel TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (note_id, rel));
CREATE TABLE IF NOT EXISTS exchanges (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  session TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  user_locator TEXT NOT NULL,
  reply_locator TEXT NOT NULL,
  user_text TEXT NOT NULL,
  reply_text TEXT NOT NULL,
  progress_text TEXT NOT NULL,
  flags TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS exchanges_source ON exchanges(source);
CREATE INDEX IF NOT EXISTS exchanges_session ON exchanges(session, seq);
CREATE INDEX IF NOT EXISTS exchanges_user_locator ON exchanges(user_locator);
CREATE VIRTUAL TABLE IF NOT EXISTS exchanges_fts USING fts5(
  user_text, reply_text, content='exchanges', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS exchanges_ai AFTER INSERT ON exchanges BEGIN
  INSERT INTO exchanges_fts(rowid, user_text, reply_text) VALUES (new.id, new.user_text, new.reply_text);
END;
CREATE TRIGGER IF NOT EXISTS exchanges_ad AFTER DELETE ON exchanges BEGIN
  INSERT INTO exchanges_fts(exchanges_fts, rowid, user_text, reply_text) VALUES ('delete', old.id, old.user_text, old.reply_text);
END;
CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  episode TEXT NOT NULL,
  title TEXT NOT NULL,
  statement TEXT NOT NULL,
  reason TEXT NOT NULL,
  alternatives TEXT NOT NULL DEFAULT '[]',
  kind TEXT NOT NULL,
  anchors TEXT NOT NULL DEFAULT '[]',
  evidence TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'unknown',
  status_note TEXT,
  decided_at INTEGER NOT NULL,
  superseded_by TEXT,
  replaces TEXT,
  replaces_quote TEXT,
  replaces_ref TEXT,
  replaces_at INTEGER,
  tentative INTEGER,
  code_quote TEXT,
  code_file TEXT,
  model TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS decisions_episode ON decisions(episode);
CREATE TABLE IF NOT EXISTS decision_files (decision_id TEXT NOT NULL, rel TEXT NOT NULL, PRIMARY KEY (decision_id, rel));
CREATE INDEX IF NOT EXISTS decision_files_rel ON decision_files(rel);
CREATE TABLE IF NOT EXISTS decision_merges (decision_id TEXT NOT NULL, from_episode TEXT NOT NULL, added TEXT NOT NULL, PRIMARY KEY (decision_id, from_episode));
CREATE INDEX IF NOT EXISTS decision_merges_from ON decision_merges(from_episode);
CREATE TABLE IF NOT EXISTS decision_episodes (episode_id TEXT PRIMARY KEY, hash TEXT NOT NULL, mined_at INTEGER NOT NULL, rules INTEGER NOT NULL DEFAULT 0, failed TEXT);
CREATE TABLE IF NOT EXISTS topics (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  parent TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  importance INTEGER NOT NULL DEFAULT 3,
  aliases TEXT NOT NULL DEFAULT '[]',
  depth INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'planned',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS topic_files (topic_id TEXT NOT NULL, rel TEXT NOT NULL, role TEXT NOT NULL, starts TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (topic_id, rel));
CREATE INDEX IF NOT EXISTS topic_files_rel ON topic_files(rel);
CREATE TABLE IF NOT EXISTS topic_edges (src TEXT NOT NULL, dst TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (src, dst, kind));
CREATE TABLE IF NOT EXISTS decision_topics (decision_id TEXT NOT NULL, topic_id TEXT NOT NULL, PRIMARY KEY (decision_id, topic_id));
CREATE INDEX IF NOT EXISTS decision_topics_topic ON decision_topics(topic_id);
CREATE VIRTUAL TABLE IF NOT EXISTS note_sections_fts USING fts5(
  note_id UNINDEXED, section UNINDEXED, title, aliases, body, tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS note_section_vectors (
  note_id TEXT NOT NULL, section TEXT NOT NULL, model TEXT NOT NULL, vec BLOB NOT NULL,
  PRIMARY KEY (note_id, section)
);
CREATE TABLE IF NOT EXISTS pieces (
  id INTEGER PRIMARY KEY, file_id INTEGER NOT NULL, ord INTEGER NOT NULL, l0 INTEGER NOT NULL, l1 INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('code','config','test')), names TEXT NOT NULL, scope TEXT NOT NULL, text TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pieces_file ON pieces(file_id, ord);
CREATE INDEX IF NOT EXISTS pieces_hash ON pieces(hash);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY, rel TEXT NOT NULL, l0 INTEGER NOT NULL, l1 INTEGER NOT NULL, says TEXT NOT NULL,
  asks TEXT NOT NULL DEFAULT '[]', how TEXT NOT NULL CHECK (how IN ('model','program'))
);
CREATE INDEX IF NOT EXISTS entries_rel ON entries(rel);
CREATE TABLE IF NOT EXISTS entry_files (rel TEXT PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS entry_left_out (rel TEXT PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS text_vectors (hash TEXT NOT NULL, model TEXT NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (hash, model));
CREATE TABLE IF NOT EXISTS facts (id INTEGER PRIMARY KEY, ord INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, rel TEXT NOT NULL, line INTEGER NOT NULL, what TEXT, name TEXT);
CREATE TABLE IF NOT EXISTS guide_anchors (note_id TEXT NOT NULL, para INTEGER NOT NULL, rel TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (note_id, para, rel));
CREATE TABLE IF NOT EXISTS line_commits (rel TEXT NOT NULL, hash TEXT NOT NULL, l0 INTEGER NOT NULL, l1 INTEGER NOT NULL, sha TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS line_commits_rel ON line_commits(rel);
`;

/** Written to meta `repo-schema` once a full repo pass has filled the file table; an index whose stamp is not this number is read again in full. */
export const REPO_SCHEMA = 3;

/** Why an index was not opened. Every caller that opens an index treats a throw as an unreadable index, and the file stays as it was. */
export class IndexSchemaError extends Error {
  constructor(readonly reason: 'other-version' | 'unstamped') {
    super(
      reason === 'other-version'
        ? 'The index was made by another version of the app.'
        : 'The file holds tables but no layout version, so it is not an index this app made.',
    );
    this.name = 'IndexSchemaError';
  }
}

/**
 * Opens an index. Version 0 with no tables is a new file and gets BASELINE. Every index this app makes is stamped in the step that makes
 * its tables, so version 0 with tables is not one of its indexes, and a stamp other than SCHEMA_VERSION is another layout: both are
 * refused and left as they were, so no query ever runs against tables of an unknown layout. The step takes the write lock first
 * (BEGIN IMMEDIATE) and reads the version again, so two connections opening one new file at once make its tables once.
 */
export function openSchema(db: DatabaseSync): void {
  db.exec(CONNECTION);
  const version = (): number =>
    Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  if (version() !== 0) {
    if (version() !== SCHEMA_VERSION) throw new IndexSchemaError('other-version');
    return;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    // Another connection may have made the tables between the read above and the lock.
    if (version() !== 0 && version() !== SCHEMA_VERSION) throw new IndexSchemaError('other-version');
    if (version() === 0) {
      const hadTables =
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get() !==
        undefined;
      if (hadTables) throw new IndexSchemaError('unstamped');
      db.exec(BASELINE);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // SQLite rolls back on its own after some failures; the error that ended the step is the one to report.
    }
    throw err;
  }
}
