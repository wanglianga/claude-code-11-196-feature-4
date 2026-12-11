/**
 * 发布包检查与内部诊断交接的 860×680 Chromium 验证（Playwright）。
 *
 * 覆盖任务要求的全部场景：
 *  1. 冷开自助屏 / 冷开二维码单入口检查（各实际读取 3 个构建文件，判定 ≤650ms）；
 *  2. 同一发行版连查两个入口（共用 common 与主体脚本 front 只读取一次：4 读 / 2 复用）；
 *  3. 发现清单修订（撤回 R8/mobile）后连查：二维码阻断、自助屏仍可发布，打包停用；
 *  4. 仅更正二维码独用材料后连查：两入口恢复，自助屏结论全程未受影响；
 *  5. 当前版共享文件同名替换（R8/common 内容变、文件名不变）：两入口身份校验不过；
 *     此时历史版 R7 连查仍按 R7 自有签认独立通过——旧版异常按旧版定位；
 *  6. R7/R8 内部诊断交接分别定位到各自来源模块，材料按版次独立；
 *  7. 公开交付包只含公开构建文件，内部调试资料为 0，阻断态无法产出包；
 *  8. exhibit.html 四个真实入口（R7/R8 × 自助屏/二维码）实际渲染成功；
 *  9. 全程无 /internal/ 与跨站请求；internal 路径在预览服务器上取不到任何内部内容
 *     （生产 nginx 对 /internal/ 显式 404）。
 *
 * 用法：npm run build 后执行 npm run verify:release
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = 'http://127.0.0.1:4173/';
const RELEASE_URL = `${BASE_URL}releases/`;
const VIEWPORT = { width: 860, height: 680 };
const VERDICT_LIMIT_MS = 650;

const report = {
  viewport: VIEWPORT,
  verdictLimitMs: VERDICT_LIMIT_MS,
  runs: [],
  packages: [],
  handovers: [],
  exhibits: [],
  network: { internalRequests: [], crossOriginRequests: [] },
  diskIdentityCrossCheck: null,
  pass: true,
  failures: [],
};

function ok(condition, message) {
  if (!condition) {
    report.pass = false;
    report.failures.push(message);
    console.error(`  ✗ ${message}`);
  } else {
    console.log(`  ✓ ${message}`);
  }
}

async function releaseState(page) {
  return page.evaluate(() => window.__releaseState());
}

async function waitResult(page) {
  await page.waitForSelector('#rel-result', { timeout: 5000 });
  return releaseState(page);
}

async function clickAndTime(page, selector) {
  const before = await releaseState(page);
  const prevSeq = before.lastRun?.seq ?? 0;
  const t0 = Date.now();
  await page.click(selector);
  // 不能只等 #rel-result 存在——它会保留上一轮的 data-verdict；
  // 必须等本轮运行序号真正递增，判定才是按下之后的新结果
  await page.waitForFunction(
    (seq) => window.__releaseState().lastRun && window.__releaseState().lastRun.seq > seq,
    prevSeq,
    { timeout: 5000 },
  );
  const wallMs = Date.now() - t0;
  const state = await releaseState(page);
  return { wallMs, run: state.lastRun };
}

async function freshPage(browser) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.goto(BASE_URL);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.__releaseState()?.ready === true);
  return { context, page };
}

function startPreviewServer() {
  return new Promise((res, rej) => {
    const child = spawn('npm', ['run', 'preview'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let settled = false;
    const timer = setInterval(async () => {
      try {
        const r = await fetch(BASE_URL);
        if (r.ok && !settled) {
          settled = true;
          clearInterval(timer);
          res(child);
        }
      } catch { /* 尚未启动 */ }
    }, 200);
    child.on('exit', (code) => {
      if (!settled) rej(new Error(`preview server exited with ${code}`));
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        clearInterval(timer);
        rej(new Error('preview server start timeout'));
      }
    }, 20000);
  });
}

/** Node 侧独立交叉核验：dist 中实际文件的 SHA-256 必须与 identities.json 完全一致 */
async function crossCheckDiskIdentities() {
  const identities = JSON.parse(await readFile(resolve(ROOT, 'dist/releases/identities.json'), 'utf8'));
  const results = [];
  for (const [key, expected] of Object.entries(identities)) {
    const [rev, name] = key.split('/');
    const target = name === 'front'
      ? resolve(ROOT, `dist/releases/published/${rev}/front.js`)
      : resolve(ROOT, `dist/releases/published/${rev}/${name}.json`);
    const actual = createHash('sha256').update(await readFile(target)).digest('hex');
    results.push({ key, match: actual === expected });
  }
  report.diskIdentityCrossCheck = results;
  ok(results.every((r) => r.match), `磁盘上 ${results.length} 个交付文件哈希与 identities.json 全部一致`);
}

const server = await startPreviewServer();
console.log('预览服务器已启动');

try {
  const browser = await chromium.launch({ headless: true });

  // 全程网络审计：不允许 /internal/ 请求与跨站请求
  const internalRequests = [];
  const crossOriginRequests = [];

  // ---------- 1. 冷开自助屏（单入口） ----------
  console.log('\n== 1. 冷开自助屏单入口检查 ==');
  {
    const { context, page } = await freshPage(browser);
    page.on('request', (req) => {
      const u = req.url();
      if (u.includes('/internal/')) internalRequests.push(u);
      const host = new URL(u).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost') crossOriginRequests.push(u);
    });
    const { wallMs, run } = await clickAndTime(page, '#rel-check-screen');
    ok(run.mode === 'single' && run.revision === 'R8', '冷查模式为 single/R8');
    ok(run.reports.length === 1 && run.reports[0].entry === 'screen', '仅自助屏一个入口出判定');
    ok(run.reports[0].verdict === 'releasable', '冷开自助屏判定可发布');
    ok(run.totalRead === 3, `冷查自助屏实际读取 3 个构建文件（实测 ${run.totalRead}）`);
    ok(run.totalReused === 0, `冷查无复用结论（实测复用 ${run.totalReused}）`);
    ok(run.sharedRead === 1 && run.exclusiveRead === 1 && run.frontRead === 1, '工作量拆分：共用 1 / 独用 1 / 主体脚本 1');
    ok(run.reports[0].files.every((f) => f.status === 'verified'), '三个文件身份签认全部通过');
    ok(run.elapsedMs <= VERDICT_LIMIT_MS && wallMs <= VERDICT_LIMIT_MS, `判定在 650ms 内完整可见（埋点 ${run.elapsedMs.toFixed(2)}ms / 挂钟 ${wallMs}ms）`);
    report.runs.push({ scenario: 'cold-screen', wallMs, ...summarize(run) });
    await context.close();
  }

  // ---------- 2. 冷开二维码（单入口，新会话） ----------
  console.log('\n== 2. 冷开二维码单入口检查 ==');
  {
    const { context, page } = await freshPage(browser);
    page.on('request', (req) => {
      const u = req.url();
      if (u.includes('/internal/')) internalRequests.push(u);
      const host = new URL(u).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost') crossOriginRequests.push(u);
    });
    const { wallMs, run } = await clickAndTime(page, '#rel-check-qr');
    ok(run.reports[0].verdict === 'releasable', '冷开二维码判定可发布');
    ok(run.totalRead === 3 && run.totalReused === 0, `冷查二维码实际读取 3 个文件（实测 ${run.totalRead}）`);
    ok(run.sharedRead === 1 && run.exclusiveRead === 1 && run.frontRead === 1, '工作量拆分：共用 1 / 独用(mobile) 1 / 主体脚本 1');
    const keys = run.reports[0].files.map((f) => f.identityKey).sort();
    ok(keys.join(',') === 'R8/common,R8/front,R8/mobile', `二维码入口资源保全：${keys.join('、')}`);
    ok(run.elapsedMs <= VERDICT_LIMIT_MS && wallMs <= VERDICT_LIMIT_MS, `判定在 650ms 内完整可见（埋点 ${run.elapsedMs.toFixed(2)}ms / 挂钟 ${wallMs}ms）`);
    report.runs.push({ scenario: 'cold-qr', wallMs, ...summarize(run) });
    await context.close();
  }

  // ---------- 3~6. 同一会话：连查 → 清单修订 → 更正 → 同名替换 → 旧版独立 ----------
  console.log('\n== 3. 同一发行版连查两个入口 ==');
  const { context, page } = await freshPage(browser);
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/internal/')) internalRequests.push(u);
    const host = new URL(u).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') crossOriginRequests.push(u);
  });

  {
    const { wallMs, run } = await clickAndTime(page, '#rel-check-linked');
    ok(run.reports.every((r) => r.verdict === 'releasable'), '连查两入口均判定可发布');
    ok(run.totalRead === 4, `连查实际读取 4 个不同构建文件（common/front 各读一次，实测 ${run.totalRead}）`);
    ok(run.totalReused === 2, `连查复用 2 个既有结论（第二入口的 common/front，实测 ${run.totalReused}）`);
    ok(run.sharedRead === 1 && run.exclusiveRead === 2 && run.frontRead === 1, '连查工作量：共用 1 / 独用 2 / 主体脚本 1');
    const [screen, qr] = run.reports;
    ok(screen.filesRead === 3 && screen.filesReused === 0, '自助屏：3 个全部实际读取');
    ok(qr.filesRead === 1 && qr.filesReused === 2, '二维码：仅 mobile 实读，common/front 复用自助屏结论');
    ok(run.elapsedMs <= VERDICT_LIMIT_MS && wallMs <= VERDICT_LIMIT_MS, `连查判定在 650ms 内可见（埋点 ${run.elapsedMs.toFixed(2)}ms / 挂钟 ${wallMs}ms）`);
    report.runs.push({ scenario: 'linked-r8', wallMs, ...summarize(run) });
  }

  console.log('\n== 4. 发现清单修订（撤回 R8/mobile）后重新连查 ==');
  {
    const { wallMs, run } = await clickAndTime(page, '#rel-revoke');
    const [screen, qr] = run.reports;
    ok(screen.verdict === 'releasable', '清单修订后自助屏不依赖 mobile，仍可发布');
    ok(qr.verdict === 'blocked' && qr.missing.includes('R8/mobile'), '二维码因 R8/mobile 依赖缺口被阻断');
    const state = await releaseState(page);
    ok(state.anyBlocked === true, '界面呈现阻断态');
    ok(await page.isDisabled('#rel-download-package'), '阻断态下公开包按钮停用');
    ok(await page.isDisabled('#rel-open-entry'), '阻断态下打开入口按钮停用');
    ok(run.totalRead === 1 && run.totalReused === 5, `复查仅实读被撤回的 1 个文件，其余 5 项复用（实测 ${run.totalRead}/${run.totalReused}）`);
    ok(run.elapsedMs <= VERDICT_LIMIT_MS && wallMs <= VERDICT_LIMIT_MS, `修订后复查判定在 650ms 内可见（埋点 ${run.elapsedMs.toFixed(2)}ms / 挂钟 ${wallMs}ms）`);
    report.runs.push({ scenario: 'revoked-linked', wallMs, ...summarize(run) });
  }

  console.log('\n== 5. 仅更正二维码独用材料后连查 ==');
  {
    const { wallMs, run } = await clickAndTime(page, '#rel-repair');
    const [screen, qr] = run.reports;
    ok(screen.verdict === 'releasable' && qr.verdict === 'releasable', '更正后两个入口均恢复可发布');
    ok(screen.files.every((f) => f.reused), '自助屏三个文件全部复用既有结论，未被重复读取');
    const mobile = qr.files.find((f) => f.identityKey === 'R8/mobile');
    ok(mobile && !mobile.reused && mobile.status === 'verified', 'R8/mobile 重新实际读取并通过签认');
    ok(run.totalRead === 1 && run.totalReused === 5, `更正复查实读 1 / 复用 5（实测 ${run.totalRead}/${run.totalReused}）`);
    ok(run.elapsedMs <= VERDICT_LIMIT_MS && wallMs <= VERDICT_LIMIT_MS, `更正复查判定在 650ms 内可见（埋点 ${run.elapsedMs.toFixed(2)}ms / 挂钟 ${wallMs}ms）`);
    report.runs.push({ scenario: 'repaired-linked', wallMs, ...summarize(run) });
  }

  console.log('\n== 6. 共享文件同名替换（内容变、文件名不变）==');
  {
    const { wallMs, run } = await clickAndTime(page, '#rel-tamper');
    ok(run.reports.every((r) => r.verdict === 'blocked'), '同名未签认替换使两个入口都不得通过');
    for (const r of run.reports) {
      const common = r.files.find((f) => f.identityKey === 'R8/common');
      ok(common.status === 'identity-mismatch', `${r.entry} 的 R8/common 身份校验不过`);
      ok(common.actualHash !== common.expectedHash, '实测哈希与签认哈希不同（文件名未改）');
    }
    ok(run.totalRead === 1 && run.totalReused === 5, `替换复查仅实读 common 1 个文件（实测 ${run.totalRead}/${run.totalReused}）`);
    ok(await page.isDisabled('#rel-download-package'), '身份不过时公开包按钮停用');
    report.runs.push({ scenario: 'tampered-linked', wallMs, ...summarize(run) });

    // 旧版 R7 独立：R8 共享文件仍处于替换态，R7 按自己的签认继续通过
    await page.selectOption('#rel-revision', 'R7');
    const r7 = await clickAndTime(page, '#rel-check-linked');
    ok(r7.run.reports.every((x) => x.verdict === 'releasable'), 'R8 替换不影响 R7：历史版 R7 连查仍可发布');
    ok(r7.run.totalRead === 4 && r7.run.totalReused === 2, `R7 自有身份键全部重新实读（实测 ${r7.run.totalRead}/${r7.run.totalReused}），不共用 R8 结论`);
    const state = await releaseState(page);
    const r7Common = state.snapshot.cache.find((f) => f.identityKey === 'R7/common');
    const r8Common = state.snapshot.cache.find((f) => f.identityKey === 'R8/common');
    ok(r7Common && r8Common && r7Common.actualHash !== r8Common.actualHash, '短名相同版次不同：R7/common 与 R8/common 各自独立核验、哈希不同');
    ok(r8Common.status === 'identity-mismatch', '现行 R8 仍保持身份不过的阻断结论');
    const r7Front = state.snapshot.cache.find((f) => f.identityKey === 'R7/front');
    const r8Front = state.snapshot.cache.find((f) => f.identityKey === 'R8/front');
    ok(r7Front.actualHash !== r8Front.actualHash, '两版主体脚本 front.js 同名但身份独立');
    report.runs.push({ scenario: 'linked-r7-while-r8-tampered', wallMs: r7.wallMs, ...summarize(r7.run) });

    await page.selectOption('#rel-revision', 'R8');
    const restored = await clickAndTime(page, '#rel-restore');
    ok(restored.run.reports.every((x) => x.verdict === 'releasable'), '恢复签认内容后 R8 两入口重新可发布');
    ok(restored.run.totalRead === 1, `恢复复查仅实读 common（实测 ${restored.run.totalRead}）`);
    report.runs.push({ scenario: 'restored-linked', wallMs: restored.wallMs, ...summarize(restored.run) });
  }

  // ---------- 7. 内部诊断交接：两版独立定位 ----------
  console.log('\n== 7. 内部诊断交接（R7 / R8 各自定位）==');
  {
    await page.click('#rel-diag-r7');
    await page.waitForSelector('#rel-handover[data-revision="R7"]');
    let state = await releaseState(page);
    ok(state.handover.sourceSite === 'R7/label-editor.ts:9', 'R7 异常定位到 R7/label-editor.ts:9');
    ok(state.handover.sourceMapSources.join(',') === 'label-editor.ts', 'R7 sourcemap 来源模块为 label-editor.ts');
    ok(state.handover.internalMaterials.length === 3, 'R7 交接侧列出 3 项内部材料');
    ok(state.handover.internalMaterials.every((m) => m.name.startsWith('R7/')), 'R7 材料清册只含 R7 版次');
    ok(state.internalNoPublicUrls === true, '内部材料中不存在任何可公开访问的 URL');
    report.handovers.push({ revision: 'R7', ...pickHandover(state.handover) });

    await page.click('#rel-diag-r8');
    await page.waitForSelector('#rel-handover[data-revision="R8"]');
    state = await releaseState(page);
    ok(state.handover.sourceSite === 'R8/public-label.ts:9', 'R8 异常定位到 R8/public-label.ts:9');
    ok(state.handover.sourceMapSources.join(',') === 'public-label.ts', 'R8 sourcemap 来源模块为 public-label.ts');
    ok(state.handover.internalMaterials.length === 3, 'R8 交接侧列出 3 项内部材料');
    ok(state.handover.internalMaterials.every((m) => m.name.startsWith('R8/')), 'R8 材料清册只含 R8 版次');
    ok(report.handovers[0].sourceSite !== state.handover.sourceSite, '两版诊断定位互不相同、不共用结论');
    report.handovers.push({ revision: 'R8', ...pickHandover(state.handover) });
  }

  // ---------- 8. 公开交付包：零内部资料 ----------
  console.log('\n== 8. 公开交付包生成与内容核对 ==');
  {
    // 当前已是恢复后的 R8 连查可发布态
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#rel-download-package'),
    ]);
    const outPath = resolve(ROOT, 'test-results/public-package-R8.json');
    await mkdir(resolve(ROOT, 'test-results'), { recursive: true });
    await download.saveAs(outPath);
    const pkg = JSON.parse(await readFile(outPath, 'utf8'));
    const allFiles = pkg.entries.flatMap((e) => e.files);
    ok(pkg.internalMaterialCount === 0 && pkg.internalMaterials.length === 0, '公开包内部调试资料为 0');
    // 剔除“内部材料计数”这两个簿记字段名本身后，包内任何位置都不得出现内部材料痕迹
    const { internalMaterials: _om1, internalMaterialCount: _om2, ...pkgPayload } = pkg;
    void _om1; void _om2;
    const serialized = JSON.stringify(pkgPayload);
    ok(!/internal|\.map|label-editor\.ts|public-label\.ts|diagnostic/.test(serialized), '公开包字节中不含任何内部材料痕迹');
    ok(new Set(allFiles.map((f) => f.identityKey)).size === 4, '公开包覆盖 4 个不同签认文件（common/panel/mobile/front）');
    ok(allFiles.every((f) => /^releases\/published\/R8\//.test(f.path)), '所有文件路径都在公开托管目录内');
    ok(pkg.entries.length === 2, '公开包同时保全自助屏与二维码两个合规入口');
    const state = await releaseState(page);
    ok(state.package.internalMaterialCount === 0, '界面只读出口同样报告内部材料 0 项');
    report.packages.push({
      packageId: pkg.packageId,
      entries: pkg.entries.length,
      distinctFiles: pkg.integrity.distinctFileCount,
      internalMaterialCount: pkg.internalMaterialCount,
      files: allFiles.map((f) => f.identityKey),
    });
  }

  await context.close();

  // ---------- 9. exhibit.html 四个真实入口实际渲染 ----------
  console.log('\n== 9. 正式访客页 exhibit.html 实渲染（两版 × 两入口）==');
  {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    const pg = await ctx.newPage();
    const variants = [
      { rev: 'R8', entry: 'panel', expect: ['R8 · 自助屏', '馆内展览屏', '图书馆特展'] },
      { rev: 'R8', entry: 'qr', expect: ['R8 · 活动二维码', '扫描展签一览', '公共书展'] },
      { rev: 'R7', entry: 'panel', expect: ['R7 · 自助屏', '馆内展览屏'] },
      { rev: 'R7', entry: 'qr', expect: ['R7 · 活动二维码', '扫描展签一览'] },
    ];
    for (const v of variants) {
      await pg.goto(`${RELEASE_URL}exhibit.html?entry=${v.entry}&revision=${v.rev}`);
      // #display 自带占位文案，必须等到 public-view.js 实际 fetch/import 完成后的拼接内容
      await pg.waitForFunction(() => (document.querySelector('#display')?.textContent || '').includes(' · '));
      const text = await pg.textContent('body');
      const missing = v.expect.filter((s) => !text.includes(s));
      ok(missing.length === 0, `${v.rev}/${v.entry} 访客页渲染含「${v.expect.join('、')}」（缺失：${missing.join('、') || '无'}）`);
      report.exhibits.push({ revision: v.rev, entry: v.entry, text: text.replace(/\s+/g, ' ').trim() });
    }
    await ctx.close();
  }

  // ---------- 10. 网络与托管边界 ----------
  console.log('\n== 10. 网络审计与 internal 托管边界 ==');
  {
    // vite preview 对未知路径回退 index.html（200），因此以“响应体不含内部材料内容”为准；
    // 生产 nginx 另显式拒绝 /internal/（见 nginx.conf），容器侧返回 404
    const probe = await fetch(`${BASE_URL}internal/releases/diagnostics.json`);
    const probeBody = await probe.text();
    ok(!probeBody.includes('label-editor.ts') && !probeBody.includes('public-label.ts'), 'internal 诊断索引无法经 Web 取得（响应体无内部内容）');
    const probeMap = await fetch(`${BASE_URL}internal/releases/R8/front.js.map`);
    const mapBody = await probeMap.text();
    ok(!mapBody.includes('sourcesContent'), 'sourcemap 不经 Web 提供（响应体无映射内容）');
    report.network.internalRequests = internalRequests;
    report.network.crossOriginRequests = crossOriginRequests;
    ok(internalRequests.length === 0, `全程无 /internal/ 网络请求（异常：${internalRequests.join(',') || '无'}）`);
    ok(crossOriginRequests.length === 0, `全程无跨站请求（异常：${crossOriginRequests.join(',') || '无'}）`);
  }

  await browser.close();

  // ---------- 11. 磁盘交付文件与签认哈希交叉核验 ----------
  console.log('\n== 11. 磁盘交付文件身份交叉核验 ==');
  await crossCheckDiskIdentities();
} finally {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch { /* 进程组已退出 */ }
}

function summarize(run) {
  return {
    mode: run.mode,
    revision: run.revision,
    verdicts: run.reports.map((r) => `${r.entry}=${r.verdict}`),
    totalRead: run.totalRead,
    totalReused: run.totalReused,
    sharedRead: run.sharedRead,
    exclusiveRead: run.exclusiveRead,
    frontRead: run.frontRead,
    bytesRead: run.bytesRead,
    elapsedMs: Number(run.elapsedMs.toFixed(2)),
  };
}

function pickHandover(h) {
  return {
    sourceSite: h.sourceSite,
    errorCode: h.errorCode,
    sourceMap: h.sourceMap,
    sourceMapSources: h.sourceMapSources,
    materials: h.internalMaterials.map((m) => m.name),
    totalInternalBytes: h.totalInternalBytes,
  };
}

await mkdir(resolve(ROOT, 'test-results'), { recursive: true });
await writeFile(
  resolve(ROOT, 'test-results/verify-release-report.json'),
  JSON.stringify(report, null, 2),
  'utf8',
);
console.log('\n== 工作量与等待汇总 ==');
for (const r of report.runs) {
  console.log(
    `  ${r.scenario}: 实读 ${r.totalRead} / 复用 ${r.totalReused}（共用 ${r.sharedRead} · 独用 ${r.exclusiveRead} · 主体 ${r.frontRead}）/ ${r.bytesRead} 字节 / 等待 ${r.elapsedMs}ms`,
  );
}
console.log(`\n结论：${report.pass ? '全部通过 ✅' : '存在失败项 ❌'}`);
if (!report.pass) process.exit(1);
