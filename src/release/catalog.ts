/**
 * 发布样本目录（自有合成构建，两版次 R7/R8）。
 *
 * 目录只描述“入口实际依赖哪些构建文件、文件属于哪一类”，
 * 不携带任何身份结论——身份以运行时实际读取的文件内容 SHA-256
 * 与 releases/identities.json 中的签认哈希比对为准。
 *
 * 文件分四类：
 *  - front   主体脚本（两入口各自依赖、按版次不同）
 *  - common  普通资源中的共用文件（自助屏与二维码共用，按版次隔离）
 *  - panel   自助屏独用普通资源
 *  - mobile  活动二维码独用普通资源
 * 内部诊断材料（diagnostic/sourcemap/TS 源）不在此目录中，
 * 它们只属于值班交接侧，永不进入公开包。
 */

export type RevisionId = 'R7' | 'R8';
export type EntryId = 'screen' | 'qr';
export type AssetKind = 'front' | 'common' | 'panel' | 'mobile';

export interface AssetFile {
  /** 版次内短名，如 common / panel / mobile / front */
  shortName: string;
  kind: AssetKind;
  /** 该版构建内的实际路径（相对 releases/） */
  path: string;
  /** identities.json 中的签认键，如 R8/common */
  identityKey: string;
  /** 是否被自助屏与二维码两个入口共用 */
  shared: boolean;
}

export interface EntryDef {
  id: EntryId;
  label: string;
  /** 入口实际加载的构建文件短名（与 public-view.js 的 fetch/import 保持一致） */
  needs: AssetKind[];
}

export interface RevisionDef {
  id: RevisionId;
  label: string;
  current: boolean;
  assets: AssetFile[];
}

export const REVISIONS: RevisionDef[] = [
  {
    id: 'R8',
    label: '当前版 R8',
    current: true,
    assets: [
      { shortName: 'front', kind: 'front', path: 'published/R8/front.js', identityKey: 'R8/front', shared: false },
      { shortName: 'common', kind: 'common', path: 'published/R8/common.json', identityKey: 'R8/common', shared: true },
      { shortName: 'panel', kind: 'panel', path: 'published/R8/panel.json', identityKey: 'R8/panel', shared: false },
      { shortName: 'mobile', kind: 'mobile', path: 'published/R8/mobile.json', identityKey: 'R8/mobile', shared: false },
    ],
  },
  {
    id: 'R7',
    label: '历史版 R7',
    current: false,
    assets: [
      { shortName: 'front', kind: 'front', path: 'published/R7/front.js', identityKey: 'R7/front', shared: false },
      { shortName: 'common', kind: 'common', path: 'published/R7/common.json', identityKey: 'R7/common', shared: true },
      { shortName: 'panel', kind: 'panel', path: 'published/R7/panel.json', identityKey: 'R7/panel', shared: false },
      { shortName: 'mobile', kind: 'mobile', path: 'published/R7/mobile.json', identityKey: 'R7/mobile', shared: false },
    ],
  },
];

export const ENTRIES: EntryDef[] = [
  { id: 'screen', label: '自助屏（馆内展览屏）', needs: ['common', 'panel', 'front'] },
  { id: 'qr', label: '活动二维码（扫描展签一览）', needs: ['common', 'mobile', 'front'] },
];

/** 内部诊断材料清册：仅值班交接侧可见，按版次独立，不参与公开交付 */
export interface InternalMaterial {
  revision: RevisionId;
  kind: 'diagnostic' | 'sourcemap' | 'source';
  name: string;
}

export const INTERNAL_MATERIALS: InternalMaterial[] = [
  { revision: 'R7', kind: 'diagnostic', name: 'R7/diagnostic.json' },
  { revision: 'R7', kind: 'sourcemap', name: 'R7/front.js.map' },
  { revision: 'R7', kind: 'source', name: 'R7/label-editor.ts' },
  { revision: 'R8', kind: 'diagnostic', name: 'R8/diagnostic.json' },
  { revision: 'R8', kind: 'sourcemap', name: 'R8/front.js.map' },
  { revision: 'R8', kind: 'source', name: 'R8/public-label.ts' },
];

export function getRevision(id: RevisionId): RevisionDef {
  const rev = REVISIONS.find((r) => r.id === id);
  if (!rev) throw new Error(`未知版次 ${id}`);
  return rev;
}

export function getEntry(id: EntryId): EntryDef {
  const entry = ENTRIES.find((e) => e.id === id);
  if (!entry) throw new Error(`未知入口 ${id}`);
  return entry;
}

/** 取某入口在某版次下实际用到的构建文件（保全入口全部公开资源） */
export function entryAssets(revision: RevisionId, entry: EntryId): AssetFile[] {
  const rev = getRevision(revision);
  const needs = new Set(getEntry(entry).needs);
  return rev.assets.filter((a) => needs.has(a.kind));
}

export function assetOf(revision: RevisionId, kind: AssetKind): AssetFile {
  const asset = getRevision(revision).assets.find((a) => a.kind === kind);
  if (!asset) throw new Error(`版次 ${revision} 缺少 ${kind} 文件`);
  return asset;
}
