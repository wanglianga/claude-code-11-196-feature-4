/**
 * 值班员内部诊断交接。
 *
 * 内部材料位于 Web 根之外的 internal/releases/，构建期以 ?raw 静态打入
 * 发布台应用，运行时不再发起任何 internal/ 路径请求——正式访客侧无法经
 * HTTP 取得这些材料，公开包也不会包含它们。
 *
 * 短名相同（front.js / front.js.map）而版次不同的材料按版次独立索引，
 * R7 的异常继续定位到 R7 的来源模块，绝不沿用 R8 的诊断结论。
 */
import { INTERNAL_MATERIALS, type RevisionId } from './catalog';
import diagnosticsIndexRaw from '../../internal/releases/diagnostics.json?raw';
import r7SourceMapRaw from '../../internal/releases/R7/front.js.map?raw';
import r8SourceMapRaw from '../../internal/releases/R8/front.js.map?raw';
import r7SourceRaw from '../../internal/releases/R7/label-editor.ts?raw';
import r8SourceRaw from '../../internal/releases/R8/public-label.ts?raw';

interface DiagnosticIndexEntry {
  revision: RevisionId;
  entry: string;
  offset: [number, number];
  site: string;
}

const RAW_BY_REVISION: Record<RevisionId, { map: string; source: string }> = {
  R7: { map: r7SourceMapRaw, source: r7SourceRaw },
  R8: { map: r8SourceMapRaw, source: r8SourceRaw },
};

const diagnosticsIndex = JSON.parse(diagnosticsIndexRaw) as Record<RevisionId, DiagnosticIndexEntry>;

export interface InternalMaterialInfo {
  revision: RevisionId;
  kind: 'diagnostic' | 'sourcemap' | 'source';
  name: string;
  bytes: number;
}

export interface DiagnosticHandover {
  revision: RevisionId;
  errorCode: string;
  /** 异常所在的构建入口与偏移（行, 列） */
  buildEntry: string;
  offset: [number, number];
  /** 来源模块定位，如 R8/public-label.ts:9 */
  sourceSite: string;
  sourceMap: string;
  sourceModule: string;
  sourceExcerpt: string;
  sourceMapSources: string[];
  internalMaterials: InternalMaterialInfo[];
  /** 交接材料字节总量，便于核对这些材料未出现在公开交付中 */
  totalInternalBytes: number;
}

function byteSize(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 内部材料清册（仅值班交接侧，按版次独立） */
export function listInternalMaterials(revision?: RevisionId): InternalMaterialInfo[] {
  const raws = new Map<string, string>([
    ['R7/diagnostic.json', JSON.stringify(diagnosticsIndex.R7)],
    ['R7/front.js.map', r7SourceMapRaw],
    ['R7/label-editor.ts', r7SourceRaw],
    ['R8/diagnostic.json', JSON.stringify(diagnosticsIndex.R8)],
    ['R8/front.js.map', r8SourceMapRaw],
    ['R8/public-label.ts', r8SourceRaw],
  ]);
  return INTERNAL_MATERIALS.filter((m) => !revision || m.revision === revision).map((m) => ({
    revision: m.revision,
    kind: m.kind,
    name: m.name,
    bytes: byteSize(raws.get(m.name) ?? ''),
  }));
}

function sourceExcerpt(source: string, site: string): string {
  const lineNo = Number(site.split(':')[1]) || 1;
  const lines = source.split('\n');
  const from = Math.max(0, lineNo - 3);
  const to = Math.min(lines.length, lineNo + 1);
  return lines
    .slice(from, to)
    .map((line, i) => `${String(from + i + 1).padStart(3, ' ')} | ${line}`)
    .join('\n');
}

/** 取某版次的诊断交接；同名材料不跨版次共用结论 */
export function buildHandover(revision: RevisionId): DiagnosticHandover {
  const index = diagnosticsIndex[revision];
  if (!index) throw new Error(`缺少 ${revision} 的内部诊断索引`);
  const raws = RAW_BY_REVISION[revision];
  const map = JSON.parse(raws.map) as { version: number; sources: string[] };
  const materials = listInternalMaterials(revision);
  const match = index.site.match(/^(.+):(\d+)$/);
  const sourceModule = match ? match[1] : index.site;
  return {
    revision,
    errorCode: 'LIB001',
    buildEntry: index.entry,
    offset: index.offset,
    sourceSite: index.site,
    sourceMap: `${revision}/front.js.map`,
    sourceModule,
    sourceExcerpt: sourceExcerpt(raws.source, index.site),
    sourceMapSources: map.sources,
    internalMaterials: materials,
    totalInternalBytes: materials.reduce((sum, m) => sum + m.bytes, 0),
  };
}

/** 自检：构建期打入的内部材料不包含任何可被公开侧引用的 URL 路径 */
export function internalHasNoPublicUrls(): boolean {
  const all = [diagnosticsIndexRaw, r7SourceMapRaw, r8SourceMapRaw, r7SourceRaw, r8SourceRaw].join('\n');
  return !/https?:\/\//.test(all);
}
