import { useEffect, useMemo, useRef, useState } from 'react';
import { ENTRIES, REVISIONS, type EntryId, type RevisionId } from './catalog';
import {
  ReleaseInspector,
  releaseBase,
  type EntryReport,
  type FileCheck,
  type RunRecord,
} from './inspector';
import { buildHandover, internalHasNoPublicUrls, type DiagnosticHandover } from './diagnostics';
import { buildPublicPackage, packageJsonBlob, type PublicPackage } from './package';

const VERDICT_LIMIT_MS = 650;

function shortHash(hash: string | null): string {
  return hash ? `${hash.slice(0, 12)}…` : '—';
}

function statusLabel(status: FileCheck['status']): string {
  if (status === 'verified') return '身份签认通过';
  if (status === 'identity-mismatch') return '身份校验不过';
  return '依赖缺失';
}

function FileTable({ report }: { report: EntryReport }) {
  return (
    <table className="rel-table">
      <thead>
        <tr>
          <th>身份键</th>
          <th>类别</th>
          <th>共用</th>
          <th>状态</th>
          <th>签认哈希</th>
          <th>实测哈希</th>
          <th>字节</th>
          <th>本次读取</th>
        </tr>
      </thead>
      <tbody>
        {report.files.map((f) => (
          <tr key={f.identityKey} data-status={f.status} data-identity={f.identityKey}>
            <td><code>{f.identityKey}</code></td>
            <td>{f.kind === 'front' ? '主体脚本' : f.kind === 'common' ? '共用资源' : f.kind === 'panel' ? '自助屏独用' : '二维码独用'}</td>
            <td>{f.shared ? '两入口共用' : '独用'}</td>
            <td className={`rel-status rel-${f.status}`}>{statusLabel(f.status)}</td>
            <td><code>{shortHash(f.expectedHash)}</code></td>
            <td><code>{shortHash(f.actualHash)}</code></td>
            <td>{f.bytes}</td>
            <td>{f.reused ? '复用结论' : '实际读取核验'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function ReleaseDesk() {
  const inspector = useMemo(() => new ReleaseInspector(), []);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revision, setRevision] = useState<RevisionId>('R8');
  const [run, setRun] = useState<RunRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('正在载入签认身份 identities.json …');
  const [handover, setHandover] = useState<DiagnosticHandover | null>(null);
  const [pkg, setPkg] = useState<PublicPackage | null>(null);
  const [, forceTick] = useState(0);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    inspector
      .loadIdentities()
      .then(() => {
        if (!alive) return;
        setReady(true);
        setStatusMsg('签认身份已载入，可开始发布检查（内部诊断材料仅在值班交接侧展开）。');
      })
      .catch((err: unknown) => {
        if (alive) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [inspector]);

  async function withBusy(action: () => Promise<RunRecord | void>) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await action();
      if (result) setRun(result);
      forceTick((t) => t + 1);
    } finally {
      setBusy(false);
    }
  }

  async function checkSingle(entry: EntryId) {
    await withBusy(async () => {
      const began = performance.now();
      const record = await inspector.checkEntry(revision, entry);
      setStatusMsg(`单入口检查 ${revision}/${entry} 完成，判定等待 ${(performance.now() - began).toFixed(2)} ms。`);
      setPkg(null);
      return record;
    });
  }

  async function checkLinked() {
    await withBusy(async () => {
      const began = performance.now();
      const record = await inspector.checkLinked(revision);
      setStatusMsg(`连查 ${revision} 两个入口完成，判定等待 ${(performance.now() - began).toFixed(2)} ms（共用文件只实际读取一次）。`);
      setPkg(null);
      return record;
    });
  }

  async function coldReset() {
    await withBusy(async () => {
      inspector.coldReset();
      setHandover(null);
      setPkg(null);
      setRun(null);
      setStatusMsg('已冷开重置：核验缓存与样本修订全部清空，恢复托管目录中的原始样本。');
    });
  }

  /** 发现清单修订：现行版二维码独用材料撤回，随后立即连查两个入口 */
  async function discoverRevision() {
    await withBusy(async () => {
      inspector.revokeMobile();
      setRevision('R8');
      const record = await inspector.checkLinked('R8');
      setStatusMsg('发现清单修订：R8/mobile 被撤回，已重新连查现行版两个入口。');
      setPkg(null);
      return record;
    });
  }

  /** 只更正二维码独用材料，连查复查；自助屏结论应保持可发布 */
  async function repairQrOnly() {
    await withBusy(async () => {
      inspector.repairMobile();
      setRevision('R8');
      const record = await inspector.checkLinked('R8');
      setStatusMsg('已仅更正二维码独用材料 R8/mobile，连查复查；自助屏不依赖该材料。');
      setPkg(null);
      return record;
    });
  }

  /** 当前版共享文件内容改变但文件名不变，连查两入口 */
  async function tamperShared() {
    await withBusy(async () => {
      inspector.tamperCommon();
      setRevision('R8');
      const record = await inspector.checkLinked('R8');
      setStatusMsg('演练：R8/common 内容被替换但文件名未改，签认哈希不再匹配，两个入口均不得通过。');
      setPkg(null);
      return record;
    });
  }

  async function restoreShared() {
    await withBusy(async () => {
      inspector.restoreCommon();
      setRevision('R8');
      const record = await inspector.checkLinked('R8');
      setStatusMsg('共享文件已恢复为签认内容，连查复查两个入口。');
      setPkg(null);
      return record;
    });
  }

  function showHandover(rev: RevisionId) {
    setHandover(buildHandover(rev));
    setStatusMsg(`已展开 ${rev} 值班诊断交接（内部材料，不进入公开包、不产生 internal/ 网络请求）。`);
  }

  const allReleasable = run !== null && run.reports.every((r) => r.verdict === 'releasable');
  const anyBlocked = run !== null && run.reports.some((r) => r.verdict !== 'releasable');

  function openExhibit() {
    if (!run || !allReleasable) return;
    const first = run.reports[0];
    const entryParam = first.entry === 'qr' ? 'qr' : 'panel';
    window.open(`${releaseBase()}exhibit.html?entry=${entryParam}&revision=${first.revision}`, '_blank');
  }

  function downloadPackage() {
    if (!run || !allReleasable) return;
    const next = buildPublicPackage(run.reports);
    setPkg(next);
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(packageJsonBlob(next));
    objectUrlRef.current = url;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `公开交付包-${next.revision}.json`;
    anchor.click();
    setStatusMsg(`公开包已生成：${next.integrity.distinctFileCount} 个不同构建文件，内部调试资料 ${next.internalMaterialCount} 项。`);
  }

  useEffect(() => {
    (window as unknown as { __releaseState: unknown }).__releaseState = () => ({
      ready,
      revision,
      mutations: inspector.mutationSnapshot,
      lastRun: run,
      allReleasable,
      anyBlocked,
      package: pkg
        ? {
            packageId: pkg.packageId,
            fileCount: pkg.integrity.fileCount,
            distinctFileCount: pkg.integrity.distinctFileCount,
            internalMaterialCount: pkg.internalMaterialCount,
            entries: pkg.entries.map((e) => ({ entry: e.entry, files: e.files.map((f) => f.identityKey) })),
          }
        : null,
      handover,
      internalNoPublicUrls: internalHasNoPublicUrls(),
      snapshot: inspector.snapshot(),
    });
  });

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, []);

  const entryLabel = (id: EntryId) => ENTRIES.find((e) => e.id === id)?.label ?? id;

  return (
    <section className="release-desk">
      <div className="toolbar rel-toolbar">
        <label>
          版次
          <select
            id="rel-revision"
            value={revision}
            disabled={!ready || busy}
            onChange={(e) => setRevision(e.target.value as RevisionId)}
          >
            {REVISIONS.map((r) => (
              <option key={r.id} value={r.id}>{r.label}</option>
            ))}
          </select>
        </label>
        <button id="rel-check-screen" type="button" disabled={!ready || busy} onClick={() => checkSingle('screen')}>
          冷查自助屏
        </button>
        <button id="rel-check-qr" type="button" disabled={!ready || busy} onClick={() => checkSingle('qr')}>
          冷查二维码
        </button>
        <button id="rel-check-linked" type="button" disabled={!ready || busy} onClick={checkLinked}>
          连查两个入口
        </button>
        <button id="rel-cold-reset" type="button" disabled={busy} onClick={coldReset}>
          冷开重置
        </button>
      </div>

      <div className="toolbar rel-toolbar">
        <button id="rel-revoke" type="button" className="warn" disabled={!ready || busy} onClick={discoverRevision}>
          发现清单修订（撤回 R8/mobile）
        </button>
        <button id="rel-repair" type="button" disabled={!ready || busy} onClick={repairQrOnly}>
          仅更正二维码独用材料
        </button>
        <button id="rel-tamper" type="button" className="warn" disabled={!ready || busy} onClick={tamperShared}>
          演练共享文件同名替换
        </button>
        <button id="rel-restore" type="button" disabled={!ready || busy} onClick={restoreShared}>
          恢复共享文件签认内容
        </button>
      </div>

      <div className="toolbar rel-toolbar">
        <button id="rel-open-entry" type="button" disabled={!allReleasable || busy} onClick={openExhibit}>
          打开可发布入口（exhibit.html）
        </button>
        <button id="rel-download-package" type="button" disabled={!allReleasable || busy} onClick={downloadPackage}>
          取得公开交付包
        </button>
        <button id="rel-diag-r7" type="button" className="internal" disabled={!ready || busy} onClick={() => showHandover('R7')}>
          内部诊断交接 · R7
        </button>
        <button id="rel-diag-r8" type="button" className="internal" disabled={!ready || busy} onClick={() => showHandover('R8')}>
          内部诊断交接 · R8
        </button>
      </div>

      <p id="rel-status" className="status-line" role="status">
        {loadError ? `载入失败：${loadError}` : statusMsg}
      </p>

      {run && (
        <article id="rel-result" className="panel" data-verdict={allReleasable ? 'releasable' : 'blocked'}>
          <h2>
            检查判定
            <span className={`verdict-badge ${allReleasable ? 'ok' : 'bad'}`}>
              {allReleasable ? '可发布' : '不可发布'}
            </span>
            <span className={`timing-badge ${run.elapsedMs <= VERDICT_LIMIT_MS ? 'ok' : 'bad'}`}>
              判定等待 {run.elapsedMs.toFixed(2)} ms（限 {VERDICT_LIMIT_MS} ms）
            </span>
            <span className="scope">{run.mode === 'linked' ? '同版连查' : '单入口检查'} · {run.revision}</span>
          </h2>
          {run.mutations.tampered.length > 0 && (
            <p className="mutation-note">同名替换演练中：{run.mutations.tampered.join('、')}（文件名未改，身份不再获签认）</p>
          )}
          {run.mutations.revoked.length > 0 && (
            <p className="mutation-note">清单修订撤回中：{run.mutations.revoked.join('、')}（依赖缺口）</p>
          )}
          {run.reports.map((report) => (
            <div key={`${report.revision}-${report.entry}`} className="rel-entry" data-entry={`${report.revision}/${report.entry}`} data-verdict={report.verdict}>
              <h3>
                {report.revision} · {entryLabel(report.entry)}
                <span className={`verdict-badge ${report.verdict === 'releasable' ? 'ok' : 'bad'}`}>
                  {report.verdict === 'releasable' ? '可发布' : `阻断：${[...report.missing.map((k) => `${k} 缺失`), ...report.identityFailures.map((k) => `${k} 身份不符`)].join('、')}`}
                </span>
              </h3>
              <FileTable report={report} />
            </div>
          ))}

          <div id="rel-metrics" className="rel-metrics">
            <h3>工作量计量（按实际读取并核验的构建内容）</h3>
            <ul>
              <li>实际读取构建文件：<b data-metric="total-read">{run.totalRead}</b> 个</li>
              <li>复用既有核验结论：<b data-metric="total-reused">{run.totalReused}</b> 个</li>
              <li>其中共用资源实际读取：<b data-metric="shared-read">{run.sharedRead}</b> 个</li>
              <li>独用资源实际读取：<b data-metric="exclusive-read">{run.exclusiveRead}</b> 个</li>
              <li>主体脚本实际读取：<b data-metric="front-read">{run.frontRead}</b> 个</li>
              <li>实际核验字节：<b data-metric="bytes-read">{run.bytesRead}</b></li>
              <li>复查/连查等待：<b data-metric="elapsed">{run.elapsedMs.toFixed(2)}</b> ms（限 {VERDICT_LIMIT_MS} ms）</li>
            </ul>
          </div>
        </article>
      )}

      {anyBlocked && (
        <p className="block-note">
          资料身份校验不过或依赖不足的入口不能标为可发布；“打开可发布入口”和“取得公开交付包”已停用。
        </p>
      )}

      {handover && (
        <article id="rel-handover" className="panel internal-panel" data-revision={handover.revision}>
          <h2>
            值班诊断交接（内部，不公开）
            <span className="scope">{handover.revision} · 异常 {handover.errorCode}</span>
          </h2>
          <ul className="handover-list">
            <li>构建入口：<code>{handover.revision}/{handover.buildEntry}</code>，偏移 [{handover.offset.join(', ')}]</li>
            <li>来源模块定位：<code data-site="source-site">{handover.sourceSite}</code></li>
            <li>来源映射：<code>{handover.sourceMap}</code>（sources: {handover.sourceMapSources.join(', ')}）</li>
          </ul>
          <pre className="handover-excerpt">{handover.sourceExcerpt}</pre>
          <h3>本版内部材料清册（{handover.internalMaterials.length} 项，共 {handover.totalInternalBytes} 字节）</h3>
          <ul className="handover-list">
            {handover.internalMaterials.map((m) => (
              <li key={m.name} data-material={m.name}>
                <code>{m.name}</code> · {m.kind} · {m.bytes} 字节
              </li>
            ))}
          </ul>
          <p className="status-line">诊断结论按版次独立：短名相同的 front.js / front.js.map 在 R7 与 R8 互不共用定位结果。</p>
        </article>
      )}
    </section>
  );
}
