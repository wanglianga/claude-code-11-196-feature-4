/**
 * 公开交付包生成。
 *
 * 只允许把“身份校验通过、依赖齐全”的入口打成公开包：
 *  - 包内每个文件记录实际读取核验过的 SHA-256 与字节数；
 *  - 包内不含任何内部诊断材料（internalMaterials 恒为空并显式计数 0）；
 *  - 阻断态入口调用本模块会直接抛错，不会产出半成品包。
 */
import type { EntryReport, FileCheck } from './inspector';

export interface PublicPackageFile {
  path: string;
  identityKey: string;
  kind: FileCheck['kind'];
  shared: boolean;
  sha256: string;
  bytes: number;
}

export interface PublicPackage {
  packageId: string;
  createdAt: string;
  revision: EntryReport['revision'];
  entries: Array<{
    entry: EntryReport['entry'];
    verdict: EntryReport['verdict'];
    exhibitUrl: string;
    files: PublicPackageFile[];
  }>;
  integrity: {
    identitySource: string;
    allVerified: boolean;
    fileCount: number;
    distinctFileCount: number;
  };
  internalMaterials: [];
  internalMaterialCount: 0;
}

function toPackageFile(check: FileCheck): PublicPackageFile {
  if (check.status !== 'verified' || !check.actualHash) {
    throw new Error(`文件 ${check.identityKey} 未通过身份校验，不能进入公开包`);
  }
  return {
    path: `releases/${check.path}`,
    identityKey: check.identityKey,
    kind: check.kind,
    shared: check.shared,
    sha256: check.actualHash,
    bytes: check.bytes,
  };
}

export function buildPublicPackage(reports: EntryReport[]): PublicPackage {
  if (reports.length === 0) throw new Error('没有可打包的入口检查结果');
  const blocked = reports.filter((r) => r.verdict !== 'releasable');
  if (blocked.length > 0) {
    const names = blocked.map((r) => `${r.revision}/${r.entry}`).join('、');
    throw new Error(`以下入口不可发布，拒绝生成公开包：${names}`);
  }

  const seen = new Set<string>();
  const entries = reports.map((report) => ({
    entry: report.entry,
    verdict: report.verdict,
    exhibitUrl: `releases/exhibit.html?entry=${report.entry === 'qr' ? 'qr' : 'panel'}&revision=${report.revision}`,
    files: report.files.map(toPackageFile),
  }));
  for (const entry of entries) {
    for (const file of entry.files) seen.add(file.identityKey);
  }

  return {
    packageId: `pkg-${reports[0].revision}-${reports.map((r) => r.entry).join('-')}`,
    createdAt: new Date().toISOString(),
    revision: reports[0].revision,
    entries,
    integrity: {
      identitySource: 'releases/identities.json',
      allVerified: true,
      fileCount: entries.reduce((sum, e) => sum + e.files.length, 0),
      distinctFileCount: seen.size,
    },
    internalMaterials: [],
    internalMaterialCount: 0,
  };
}

export function packageJsonBlob(pkg: PublicPackage): Blob {
  return new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
}
