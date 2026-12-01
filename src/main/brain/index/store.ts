import { StoreCore } from './store/core';
import { MetaRepo } from './store/meta';
import { DocRepo } from './store/docs';
import { FileTableRepo } from './store/file-table';
import { SymbolRepo } from './store/symbols';
import { ImportRepo } from './store/imports';
import { CallRepo } from './store/calls';
import { FileRepo } from './store/files';
import { HistoryRepo } from './store/history';
import { DecisionRepo } from './store/decisions';
import { TopicRepo } from './store/topics';
import { SectionVectorRepo } from './store/section-vectors';
import { NoteRepo } from './store/notes';

export { IndexSchemaError, REPO_SCHEMA } from './store/schema';
export { docHash, redactedTextHash, lineHasher } from './store/hash';
export type {
  CommentRange,
  SymbolKind,
  SymbolRow,
  ImportRow,
  AliasRow,
  RawUse,
  FnInfoRow,
  FieldRow,
  CallTier,
  CallEdge,
  CallEdgeRow,
  FileIndexInput,
  FileIndexRow,
} from './store/types';

/**
 * One project's index: documents with full-text search, plus the file bookkeeping that makes re-syncs incremental. The
 * queries live in `store/`, one repository per concern. The core owns the database handle, the statement cache and the
 * transaction depth; each repository takes the core and the repositories it calls. This class holds the repositories and the
 * one unit of work; callers read and write through `store.<repository>`.
 */
export class Store {
  /** The repositories every read and write goes through. */
  readonly symbols: SymbolRepo;
  readonly imports: ImportRepo;
  readonly calls: CallRepo;
  readonly docs: DocRepo;
  readonly notes: NoteRepo;
  readonly vectors: SectionVectorRepo;
  private readonly core: StoreCore;
  readonly meta: MetaRepo;
  readonly fileTable: FileTableRepo;
  readonly files: FileRepo;
  readonly history: HistoryRepo;
  readonly decisions: DecisionRepo;
  readonly topics: TopicRepo;

  constructor(dbPath: string) {
    this.core = new StoreCore(dbPath);
    this.meta = new MetaRepo(this.core);
    this.docs = new DocRepo(this.core);
    this.symbols = new SymbolRepo(this.core);
    this.imports = new ImportRepo(this.core);
    this.calls = new CallRepo(this.core);
    this.fileTable = new FileTableRepo(this.core, this.docs, this.meta, this.symbols, this.imports, this.calls);
    this.files = new FileRepo(this.core, this.fileTable);
    this.history = new HistoryRepo(this.core, this.files);
    this.decisions = new DecisionRepo(this.core, this.fileTable);
    this.topics = new TopicRepo(this.core, this.decisions);
    this.vectors = new SectionVectorRepo(this.core);
    this.notes = new NoteRepo(this.core, this.files, this.meta, this.vectors);
  }

  // StoreCore
  /** Runs `fn` as one unit across repositories: all of its writes or none. The only way code outside the store groups writes; it takes no SQL. */
  atomically<T>(fn: () => T): T {
    return this.core.tx(fn);
  }

  close(): void {
    this.core.close();
  }
}
