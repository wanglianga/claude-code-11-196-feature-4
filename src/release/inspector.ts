/**
 * 发布包检查引擎。
 *
 * 检查只相信“运行时实际读取到的构建内容”：
 *  1. 每个构建文件按 releases/ 下的真实路径 fetch，读取原始字节；
 *  2. 对实际字节计算 SHA-256，与 identities.json 中该身份键（版次/短名）
 *     的签认哈希逐一比对——短名相同但版次不同是不同身份键，互不共用结论；
 *  3. 入口依赖缺失（读不到文件）或身份校验不过（哈希不符）都判为不可发布；
 *  4. 连查同一版次两个入口时，按身份键缓存已核验结论，共用文件与主体脚本
 *     只实际读取一次；样本修订（撤回/替换/更正）只失效受影响身份键，
 *     其余结论保留，复查工作量据此据实计量。
 *
 * 内部诊断材料不经过本引擎的任何公开路径，诊断交接在 diagnostics.ts 单独处理。
 */
import {
  assetOf,
  entryAssets,
  type AssetFile,
  type AssetKind,
  type EntryId,
  type RevisionId,
} from './catalog';

export type FileStatus = 'verified' | 'identity-mismatch' | 'missing';
export type Verdict = 'releasable' | 'blocked';

export interface FileCheck {
  identityKey: string;
  revision: RevisionId;
  shortName: string;
  kind: AssetKind;
  shared: boolean;
  path: string;
  status: FileStatus;
  /** identities.json 中该身份的签认哈希；身份键缺失时为 null */
  expectedHash: string | null;
  /** 本次实际读到内容的哈希；缺失时为 null */
  actualHash: string | null;
  bytes: number;
  /** 连查/复查中复用了同一身份键的既有核验结论，未重复读取 */
  reused: boolean;
}

export interface EntryReport {
  revision: RevisionId;
  entry: EntryId;
  verdict: Verdict;
  files: FileCheck[];
  missing: string[];
  identityFailures: string[];
  /** 本次实际读取并核验的文件数（不含复用） */
  filesRead: number;
  /** 复用既有结论的文件数 */
  filesReused: number;
  sharedRead: number;
  exclusiveRead: number;
  frontRead: number;
  bytesRead: number;
  elapsedMs: number;
}

export interface RunRecord {
  seq: number;
  at: string;
  mode: 'single' | 'linked';
  revision: RevisionId;
  reports: EntryReport[];
  totalRead: number;
  totalReused: number;
  sharedRead: number;
  exclusiveRead: number;
  frontRead: number;
  bytesRead: number;
  elapsedMs: number;
  mutations: { revoked: string[]; tampered: string[] };
}

export class MissingFileError extends Error {
  constructor(public readonly path: string) {
    super(`构建文件缺失：${path}`);
    this.name = 'MissingFileError';
  }
}

/** 同名替换内容：文件名/路径不变，字节改变，哈希必然不再获签认 */
const TAMPERED_BYTES: Record<string, Uint8Array> = {
  'R8/common': new TextEncoder().encode('{"label":"公共书展（未签认的替换内容）","revision":"R8"}'),
};

function enc(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function releaseBase(): string {
  return new URL('releases/', document.baseURI).href;
}

export class ReleaseInspector {
  private identities = new Map<string, string>();
  private cache = new Map<string, FileCheck>();
  /** 演练用样本修订：撤回（依赖缺口）与同名替换（身份失效） */
  private revoked = new Set<string>();
  private tampered = new Set<string>();
  private seq = 0;
  ledger: RunRecord[] = [];

  async loadIdentities(): Promise<void> {
    const res = await fetch(`${releaseBase()}identities.json`);
    if (!res.ok) throw new Error(`identities.json 读取失败：${res.status}`);
    const raw = (await res.json()) as Record<string, string>;
    this.identities = new Map(Object.entries(raw));
  }

  /** 新一轮冷查：清空核验缓存与样本修订，回到托管目录中的原始样本 */
  coldReset(): void {
    this.cache.clear();
    this.revoked.clear();
    this.tampered.clear();
  }

  get mutationSnapshot(): { revoked: string[]; tampered: string[] } {
    return { revoked: [...this.revoked].sort(), tampered: [...this.tampered].sort() };
  }

  /** 发现清单修订：现行版二维码独用材料被撤回（依赖缺口） */
  revokeMobile(): void {
    const key = 'R8/mobile';
    this.revoked.add(key);
    this.cache.delete(key);
  }

  /** 仅更正二维码独用材料：撤回解除，下一查重新读取恢复后的真实文件 */
  repairMobile(): void {
    const key = 'R8/mobile';
    this.revoked.delete(key);
    this.cache.delete(key);
  }

  /** 当前版共享文件内容改变但文件名不变：身份键保留、字节替换 */
  tamperCommon(): void {
    const key = 'R8/common';
    this.tampered.add(key);
    this.cache.delete(key);
  }

  /** 恢复共享文件的原始签认内容 */
  restoreCommon(): void {
    const key = 'R8/common';
    this.tampered.delete(key);
    this.cache.delete(key);
  }

  private async readActual(asset: AssetFile): Promise<Uint8Array> {
    const key = asset.identityKey;
    if (this.revoked.has(key)) throw new MissingFileError(asset.path);
    if (this.tampered.has(key)) {
      const bytes = TAMPERED_BYTES[key];
      if (bytes) return bytes;
    }
    const res = await fetch(`${releaseBase()}${asset.path}`);
    if (!res.ok) throw new MissingFileError(asset.path);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** 读取并核验一个构建文件；同身份键已有结论时直接复用，不重复读文件 */
  private async inspectFile(asset: AssetFile): Promise<FileCheck> {
    const cached = this.cache.get(asset.identityKey);
    if (cached) return { ...cached, reused: true };

    const expectedHash = this.identities.get(asset.identityKey) ?? null;
    let check: FileCheck;
    try {
      const bytes = await this.readActual(asset);
      const actualHash = await sha256Hex(bytes);
      check = {
        identityKey: asset.identityKey,
        revision: asset.path.split('/')[1] as RevisionId,
        shortName: asset.shortName,
        kind: asset.kind,
        shared: asset.shared,
        path: asset.path,
        status: expectedHash !== null && actualHash === expectedHash ? 'verified' : 'identity-mismatch',
        expectedHash,
        actualHash,
        bytes: bytes.byteLength,
        reused: false,
      };
    } catch (err) {
      if (!(err instanceof MissingFileError)) throw err;
      check = {
        identityKey: asset.identityKey,
        revision: asset.path.split('/')[1] as RevisionId,
        shortName: asset.shortName,
        kind: asset.kind,
        shared: asset.shared,
        path: asset.path,
        status: 'missing',
        expectedHash,
        actualHash: null,
        bytes: 0,
        reused: false,
      };
    }
    this.cache.set(asset.identityKey, check);
    return check;
  }

  private async runEntry(revision: RevisionId, entry: EntryId): Promise<EntryReport> {
    const began = performance.now();
    const assets = entryAssets(revision, entry);
    const files: FileCheck[] = [];
    for (const asset of assets) {
      // 依次 await：连查时同一身份键的缓存语义确定，工作量可复现
      files.push(await this.inspectFile(asset));
    }
    const missing = files.filter((f) => f.status === 'missing').map((f) => f.identityKey);
    const identityFailures = files.filter((f) => f.status === 'identity-mismatch').map((f) => f.identityKey);
    const fresh = files.filter((f) => !f.reused);
    return {
      revision,
      entry,
      verdict: missing.length === 0 && identityFailures.length === 0 ? 'releasable' : 'blocked',
      files,
      missing,
      identityFailures,
      filesRead: fresh.length,
      filesReused: files.length - fresh.length,
      sharedRead: fresh.filter((f) => f.kind === 'common').length,
      exclusiveRead: fresh.filter((f) => f.kind === 'panel' || f.kind === 'mobile').length,
      frontRead: fresh.filter((f) => f.kind === 'front').length,
      bytesRead: fresh.reduce((sum, f) => sum + f.bytes, 0),
      elapsedMs: performance.now() - began,
    };
  }

  private record(mode: RunRecord['mode'], revision: RevisionId, reports: EntryReport[], began: number): RunRecord {
    const record: RunRecord = {
      seq: ++this.seq,
      at: new Date().toISOString(),
      mode,
      revision,
      reports,
      totalRead: reports.reduce((s, r) => s + r.filesRead, 0),
      totalReused: reports.reduce((s, r) => s + r.filesReused, 0),
      sharedRead: reports.reduce((s, r) => s + r.sharedRead, 0),
      exclusiveRead: reports.reduce((s, r) => s + r.exclusiveRead, 0),
      frontRead: reports.reduce((s, r) => s + r.frontRead, 0),
      bytesRead: reports.reduce((s, r) => s + r.bytesRead, 0),
      elapsedMs: performance.now() - began,
      mutations: this.mutationSnapshot,
    };
    this.ledger.push(record);
    return record;
  }

  /** 单入口检查 */
  async checkEntry(revision: RevisionId, entry: EntryId): Promise<RunRecord> {
    const began = performance.now();
    const report = await this.runEntry(revision, entry);
    return this.record('single', revision, [report], began);
  }

  /** 连查同一版次的两个入口：共用文件/主体脚本的核验结论在两入口间复用 */
  async checkLinked(revision: RevisionId): Promise<RunRecord> {
    const began = performance.now();
    const screen = await this.runEntry(revision, 'screen');
    const qr = await this.runEntry(revision, 'qr');
    return this.record('linked', revision, [screen, qr], began);
  }

  /** 取某身份键的当前核验结论（诊断侧核对现行文件身份时使用） */
  currentCheck(identityKey: string): FileCheck | undefined {
    return this.cache.get(identityKey);
  }

  /** 供界面/自动化只读导出 */
  snapshot(): {
    seq: number;
    mutations: { revoked: string[]; tampered: string[] };
    cache: FileCheck[];
    ledger: RunRecord[];
  } {
    return {
      seq: this.seq,
      mutations: this.mutationSnapshot,
      cache: [...this.cache.values()],
      ledger: this.ledger,
    };
  }
}

export { assetOf, enc, sha256Hex, releaseBase };
