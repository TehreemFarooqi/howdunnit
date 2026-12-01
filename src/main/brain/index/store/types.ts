/** A span of the file, zero-based rows and columns (columns in UTF-16 units, as web-tree-sitter reports them); the end is exclusive. */
export interface CommentRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export type SymbolKind =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'struct'
  | 'trait'
  | 'module'
  | 'const'
  | 'macro'
  | 'property'
  | 'heading'
  | 'key';

/** Lines are 1-based and inclusive. */
export interface SymbolRow {
  name: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  depth: number;
}

export interface ImportRow {
  spec: string;
  kind: 'import' | 'config';
}

/** A name a file's import gives it. `member` is set for a name taken out of the module (`{ a as b }`, `from m import n`): `name` is what it is called there. */
export interface AliasRow {
  alias: string;
  spec: string;
  member: boolean;
  name: string;
}

/**
 * A name used inside one function or method, as read from the file: a call, a construction or a value use. The function is
 * named by its start line and name. `scan` is set when it came from the token scan of a file read with the regex fallback.
 */
export interface RawUse {
  callerName: string;
  callerLine: number;
  name: string;
  qualifier: string;
  kind: 'call' | 'value';
  line: number;
  scan: boolean;
  /** The declared type of the receiver when the code gives it (`target.Item`); empty when unknown or there is no receiver. */
  recvType?: string;
}

/** What a function belongs to: the type that owns it and the name it gives its own object. */
export interface FnInfoRow {
  startLine: number;
  name: string;
  owner: string;
  receiver: string;
}

/** A field a struct or class declares, with the type as the code writes it; a call through the field is resolved by that type. */
export interface FieldRow {
  owner: string;
  name: string;
  type: string;
}

export type CallTier = 'certain' | 'probable' | 'ambiguous';

export interface CallEdge {
  src: number;
  dst: number;
  kind: 'call' | 'value';
  tier: CallTier;
  line: number;
  scan: boolean;
  /** The receiver type the match was decided by (`target.Item`); empty when none was used. */
  via?: string;
}

/** A call edge with the two functions it joins. */
export interface CallEdgeRow extends CallEdge {
  srcName: string;
  srcRel: string;
  srcLine: number;
  dstName: string;
  dstRel: string;
  dstLine: number;
}

export interface FileIndexInput {
  path: string;
  rel: string;
  lang: string;
  role: 'code' | 'config' | 'other';
  method: string;
  lines: number;
  pathTokens: string;
  symbolTokens: string;
  symbols: SymbolRow[];
  imports: ImportRow[];
  /** The names the file's functions use, who owns each function and the names its imports give it; replaced with the file. */
  uses?: RawUse[];
  fnInfo?: FnInfoRow[];
  /** The fields the file's structs declare (Go, Rust); replaced with the file. */
  fields?: FieldRow[];
  aliases?: AliasRow[];
  /** The package the file declares (Go), when it is not the folder's name. */
  pkg?: string;
  /** Where the file's comments are, from its parse; replaces the stored ones. Absent or empty: none are kept. */
  comments?: CommentRange[];
}

export interface FileIndexRow {
  id: number;
  path: string;
  rel: string;
  stem: string;
  lang: string;
  role: string;
  method: string;
  lines: number;
  summary: string;
  rank: number;
}

export type FileKind = 'repo' | 'memory' | 'session';

export interface FileRow {
  path: string;
  kind: FileKind;
  size: number;
  mtimeMs: number;
  /** False once the file is gone from disk but its documents were kept. */
  present: boolean;
  /** JSON with per-kind details (e.g. a session's classification). */
  info: string;
}

export type FileChange = 'added' | 'changed' | 'deleted';

/** A symbol with its id, as the call resolver and the name lookups need it. */
export interface SymbolRef {
  id: number;
  fileId: number;
  name: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
}

/** A resolved link between two files. */
export interface ImportEdge {
  src: number;
  dst: number;
  kind: 'import' | 'config';
}
