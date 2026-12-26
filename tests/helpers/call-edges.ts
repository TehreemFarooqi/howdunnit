import type { Store } from '../../src/main/brain/index/store';
import type { CallEdge, CallTier } from '../../src/main/brain/index/store/types';
import { rawSql } from './raw-sql';

/** A call edge with the names and places of both ends. */
export interface CallEdgeRow extends CallEdge {
  srcName: string;
  srcRel: string;
  srcLine: number;
  dstName: string;
  dstRel: string;
  dstLine: number;
}

/** Every stored call edge, certain first, then by file and line. */
export function callEdges(store: Store): CallEdgeRow[] {
  const rows = rawSql(
    store,
    `SELECT e.src, e.dst, e.kind, e.tier, e.line, e.scan, e.via, a.name AS src_name, a.start_line AS src_line, fa.rel AS src_rel,
            b.name AS dst_name, b.start_line AS dst_line, fb.rel AS dst_rel
     FROM call_edges e JOIN symbols a ON a.id = e.src JOIN file_index fa ON fa.id = a.file_id
                       JOIN symbols b ON b.id = e.dst JOIN file_index fb ON fb.id = b.file_id
     ORDER BY CASE e.tier WHEN 'certain' THEN 0 WHEN 'probable' THEN 1 ELSE 2 END, fa.rel, e.line, fb.rel, b.start_line`,
  ).all() as Record<string, unknown>[];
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
