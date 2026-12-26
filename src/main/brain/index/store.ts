import { StoreCore, type StoreOptions } from './store/core';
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
import { PieceRepo } from './store/pieces';
import { EntryRepo } from './store/entries';
import { TextVectorRepo } from './store/text-vectors';
import { FactRepo } from './store/facts';
import { AnchorRepo } from './store/anchors';
import { LineCommitRepo } from './store/line-commits';
import { LookupRepo } from './store/lookup-rows';

export { IndexSchemaError, REPO_SCHEMA } from './store/schema';
export { docHash, redactedTextHash, lineHasher, textHash } from './store/hash';
export type { Anchor } from './store/anchors';
export type { LineCommit } from './store/line-commits';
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
  readonly pieces: PieceRepo;
  readonly entries: EntryRepo;
  readonly textVectors: TextVectorRepo;
  readonly facts: FactRepo;
  readonly anchors: AnchorRepo;
  readonly lineCommits: LineCommitRepo;
  readonly lookup: LookupRepo;
  /** The index file this was opened on. */
  readonly path: string;

  constructor(dbPath: string, opts?: StoreOptions) {
    this.path = dbPath;
    this.core = new StoreCore(dbPath, opts);
    this.meta = new MetaRepo(this.core);
    this.docs = new DocRepo(this.core);
    this.symbols = new SymbolRepo(this.core);
    this.imports = new ImportRepo(this.core);
    this.calls = new CallRepo(this.core);
    this.pieces = new PieceRepo(this.core);
    this.entries = new EntryRepo(this.core);
    this.textVectors = new TextVectorRepo(this.core);
    this.facts = new FactRepo(this.core);
    this.anchors = new AnchorRepo(this.core);
    this.lineCommits = new LineCommitRepo(this.core);
    this.lookup = new LookupRepo(this.core);
    this.fileTable = new FileTableRepo(
      this.core,
      this.docs,
      this.meta,
      this.symbols,
      this.imports,
      this.calls,
      this.pieces,
      this.entries,
      this.lineCommits,
    );
    this.files = new FileRepo(this.core, this.fileTable);
    this.history = new HistoryRepo(this.core, this.files);
    this.decisions = new DecisionRepo(this.core, this.fileTable);
    this.topics = new TopicRepo(this.core, this.decisions);
    this.vectors = new SectionVectorRepo(this.core);
    this.notes = new NoteRepo(this.core, this.files, this.meta, this.vectors, this.anchors);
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
