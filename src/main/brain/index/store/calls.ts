import type { StoreCore } from './core';
import type { AliasRow, CallEdge, CallEdgeRow, CallTier, FieldRow, FileIndexInput, FnInfoRow, RawUse } from './types';

function toRawUse(r: Record<string, unknown>): RawUse {
  return {
    callerName: String(r.caller_name),
    callerLine: Number(r.caller_line),
    name: String(r.name),
    qualifier: String(r.qualifier),
    kind: r.kind as RawUse['kind'],
    line: Number(r.line),
    scan: Number(r.scan) === 1,
    recvType: String(r.recv_type ?? ''),
  };
}

/** The call data of every file: raw uses, function info, field types, import aliases and packages, and the call edges resolved from them. */
export class CallRepo {
  constructor(private readonly core: StoreCore) {}

  /**
   * A file's raw uses, function info and import names, and every call edge that starts or ends at one of its symbols. Run before its
   * symbols are replaced or deleted. The edges are gone from that moment, so the resolve is owed in the same transaction: a pass that
   * stops before it resolves leaves the marker missing and the next sync resolves.
   */
  clearCallRows(fileId: number): void {
    this.core.st('DELETE FROM meta WHERE key = ?').run('call-edges');
    this.core.st('DELETE FROM file_package WHERE file_id = ?').run(fileId);
    this.core
      .st(
        'DELETE FROM call_edges WHERE src IN (SELECT id FROM symbols WHERE file_id = ?) OR dst IN (SELECT id FROM symbols WHERE file_id = ?)',
      )
      .run(fileId, fileId);
    this.core.st('DELETE FROM call_uses WHERE file_id = ?').run(fileId);
    this.core.st('DELETE FROM fn_info WHERE file_id = ?').run(fileId);
    this.core.st('DELETE FROM field_types WHERE file_id = ?').run(fileId);
    this.core.st('DELETE FROM import_alias WHERE file_id = ?').run(fileId);
  }

  /** The inserts that end replacing a file, in order: uses, function info, fields, aliases, then the package. The caller supplies the transaction. */
  insertCallData(fileId: number, f: FileIndexInput): void {
    const use = this.core.st(
      'INSERT INTO call_uses (file_id, caller_name, caller_line, name, qualifier, kind, line, scan, recv_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const u of f.uses ?? [])
      use.run(
        fileId,
        u.callerName,
        u.callerLine,
        u.name,
        u.qualifier,
        u.kind,
        u.line,
        u.scan ? 1 : 0,
        u.recvType ?? '',
      );
    const fn = this.core.st('INSERT INTO fn_info (file_id, start_line, name, owner, receiver) VALUES (?, ?, ?, ?, ?)');
    for (const i of f.fnInfo ?? []) fn.run(fileId, i.startLine, i.name, i.owner, i.receiver);
    const ft = this.core.st('INSERT INTO field_types (file_id, owner, name, type) VALUES (?, ?, ?, ?)');
    for (const x of f.fields ?? []) ft.run(fileId, x.owner, x.name, x.type);
    const al = this.core.st('INSERT INTO import_alias (file_id, alias, spec, member, name) VALUES (?, ?, ?, ?, ?)');
    for (const a of f.aliases ?? []) al.run(fileId, a.alias, a.spec, a.member ? 1 : 0, a.name);
    if (f.pkg) this.core.st('INSERT INTO file_package (file_id, name) VALUES (?, ?)').run(fileId, f.pkg);
  }

  /** The package name each file declares, where it has one. */
  allPackages(): Map<number, string> {
    return new Map(
      (this.core.st('SELECT file_id, name FROM file_package').all() as Record<string, unknown>[]).map((r) => [
        Number(r.file_id),
        String(r.name),
      ]),
    );
  }

  allFnInfo(): (FnInfoRow & { fileId: number })[] {
    return (
      this.core.st('SELECT file_id, start_line, name, owner, receiver FROM fn_info').all() as Record<string, unknown>[]
    ).map((r) => ({
      fileId: Number(r.file_id),
      startLine: Number(r.start_line),
      name: String(r.name),
      owner: String(r.owner),
      receiver: String(r.receiver),
    }));
  }

  allFields(): (FieldRow & { fileId: number })[] {
    return (this.core.st('SELECT file_id, owner, name, type FROM field_types').all() as Record<string, unknown>[]).map(
      (r) => ({ fileId: Number(r.file_id), owner: String(r.owner), name: String(r.name), type: String(r.type) }),
    );
  }

  allAliases(): (AliasRow & { fileId: number })[] {
    return (
      this.core.st('SELECT file_id, alias, spec, member, name FROM import_alias').all() as Record<string, unknown>[]
    ).map((r) => ({
      fileId: Number(r.file_id),
      alias: String(r.alias),
      spec: String(r.spec),
      member: Number(r.member) === 1,
      name: String(r.name),
    }));
  }

  /** The raw uses of one file. */
  usesOfFile(fileId: number): RawUse[] {
    return (
      this.core
        .st(
          'SELECT caller_name, caller_line, name, qualifier, kind, line, scan, recv_type FROM call_uses WHERE file_id = ? ORDER BY rowid',
        )
        .all(fileId) as Record<string, unknown>[]
    ).map(toRawUse);
  }

  /** Every raw use, file by file. */
  *allUses(): Generator<{ fileId: number; use: RawUse }> {
    for (const r of this.core
      .st(
        'SELECT file_id, caller_name, caller_line, name, qualifier, kind, line, scan, recv_type FROM call_uses ORDER BY file_id, rowid',
      )
      .iterate() as Iterable<Record<string, unknown>>) {
      yield { fileId: Number(r.file_id), use: toRawUse(r) };
    }
  }

  /** Replace the whole call-edge set. */
  replaceCallEdges(edges: CallEdge[]): void {
    this.core.tx(() => {
      this.core.st('DELETE FROM call_edges').run();
      const ins = this.core.st(
        'INSERT OR IGNORE INTO call_edges (src, dst, kind, tier, line, scan, via) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      for (const e of edges) ins.run(e.src, e.dst, e.kind, e.tier, e.line, e.scan ? 1 : 0, e.via ?? '');
    });
  }

  /** The call edges that are certain or probable. */
  confidentEdges(): Array<{ src: number; dst: number; kind: string }> {
    return this.core.st("SELECT src, dst, kind FROM call_edges WHERE tier IN ('certain', 'probable')").all() as Array<{
      src: number;
      dst: number;
      kind: string;
    }>;
  }

  callEdgeCount(): number {
    return Number((this.core.st('SELECT COUNT(*) AS n FROM call_edges').get() as { n: number }).n);
  }

  /** What the function calls or passes as a value, certain first, then by line. */
  callsFrom(symbolId: number): CallEdgeRow[] {
    return this.callEdgeRows('WHERE e.src = ?', symbolId);
  }

  /** Who calls the function or passes it as a value, certain first, then by file and line. */
  callsTo(symbolId: number): CallEdgeRow[] {
    return this.callEdgeRows('WHERE e.dst = ?', symbolId);
  }

  private callEdgeRows(where: string, id: number): CallEdgeRow[] {
    const rows = this.core
      .st(
        `SELECT e.src, e.dst, e.kind, e.tier, e.line, e.scan, e.via, a.name AS src_name, a.start_line AS src_line, fa.rel AS src_rel,
              b.name AS dst_name, b.start_line AS dst_line, fb.rel AS dst_rel
       FROM call_edges e JOIN symbols a ON a.id = e.src JOIN file_index fa ON fa.id = a.file_id
                         JOIN symbols b ON b.id = e.dst JOIN file_index fb ON fb.id = b.file_id
       ${where}
       ORDER BY CASE e.tier WHEN 'certain' THEN 0 WHEN 'probable' THEN 1 ELSE 2 END, fa.rel, e.line, fb.rel, b.start_line`,
      )
      .all(id) as Record<string, unknown>[];
    return rows.map((r) => ({
      src: Number(r.src),
      dst: Number(r.dst),
      kind: r.kind as CallEdge['kind'],
      tier: r.tier as CallTier,
      line: Number(r.line),
      scan: Number(r.scan) === 1,
      via: String(r.via ?? ''),
      srcName: String(r.src_name),
      srcRel: String(r.src_rel),
      srcLine: Number(r.src_line),
      dstName: String(r.dst_name),
      dstRel: String(r.dst_rel),
      dstLine: Number(r.dst_line),
    }));
  }

  /** How many call edges there are per kind, tier and source. */
  callEdgeCounts(): { kind: string; tier: string; scan: boolean; n: number }[] {
    return (
      this.core
        .st(
          'SELECT kind, tier, scan, COUNT(*) AS n FROM call_edges GROUP BY kind, tier, scan ORDER BY kind, tier, scan',
        )
        .all() as Record<string, unknown>[]
    ).map((r) => ({
      kind: String(r.kind),
      tier: String(r.tier),
      scan: Number(r.scan) === 1,
      n: Number(r.n),
    }));
  }

  /** Function info, field types, import aliases and raw uses as text, in that order, for the leak audit. */
  *callTexts(): Generator<{ path: string; text: string }> {
    for (const r of this.core
      .st(
        "SELECT f.path AS path, i.owner || ' ' || i.receiver || ' ' || i.name AS text FROM fn_info i JOIN file_index f ON f.id = i.file_id",
      )
      .iterate() as Iterable<Record<string, unknown>>) {
      yield { path: String(r.path), text: String(r.text) };
    }
    for (const r of this.core
      .st(
        "SELECT f.path AS path, x.owner || ' ' || x.name || ' ' || x.type AS text FROM field_types x JOIN file_index f ON f.id = x.file_id",
      )
      .iterate() as Iterable<Record<string, unknown>>) {
      yield { path: String(r.path), text: String(r.text) };
    }
    for (const r of this.core
      .st(
        "SELECT f.path AS path, a.alias || ' ' || a.spec || ' ' || a.name AS text FROM import_alias a JOIN file_index f ON f.id = a.file_id",
      )
      .iterate() as Iterable<Record<string, unknown>>) {
      yield { path: String(r.path), text: String(r.text) };
    }
    for (const r of this.core
      .st(
        "SELECT f.path AS path, u.name || ' ' || u.qualifier || ' ' || u.caller_name || ' ' || u.recv_type AS text FROM call_uses u JOIN file_index f ON f.id = u.file_id",
      )
      .iterate() as Iterable<Record<string, unknown>>) {
      yield { path: String(r.path), text: String(r.text) };
    }
  }
}
