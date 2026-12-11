/**
 * 860×680 Chromium 验证脚本（Playwright）。
 *
 * 覆盖：
 *  第一轮：冷开后只预览第一份即退出；记录首份公开预览可核对时间（≤900ms）与过筛字节。
 *  第二轮：冷开后逐份看完 6 份（每份切换 ≤450ms），回到第一份，批量审定后发布，
 *          刷新核对原稿与已发布版本；再启用收紧规则（≤1.2s 更新），核对受影响段落
 *          在预览与发布页均被排除、未受影响内容仍可读、原稿仍可查。
 *  安全审计：公开节点只含白名单标签且零属性；内部文字/交互部件/外部资源均无法进入；
 *          无任何跨站请求；切稿/退回后发布资格失效。
 *
 * 用法：npm run build 后执行 npm run verify
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = 'http://127.0.0.1:4173/';
const VIEWPORT = { width: 860, height: 680 };
const ALLOWED = new Set(['P', 'BR', 'STRONG', 'EM', 'OL', 'UL', 'LI', 'BLOCKQUOTE']);
const FORBIDDEN_IN_PUBLIC = ['内部', '蓝色台布', '更换借展编号', '借展协议', '清点', '外部链接', '外部图片', '旧编辑器', '选择展柜'];
const LABEL_IDS = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'];

const report = {
  viewport: VIEWPORT,
  rounds: [],
  security: [],
  restrictions: {},
  counters: null,
  thresholds: { firstPreviewMs: 900, switchMs: 450, restrictionMs: 1200 },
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

async function newBrowser() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT });
  return { browser, context };
}

async function deskState(page) {
  return page.evaluate(() => window.__deskState());
}

async function openLabelsTab(page) {
  // 应用默认落在“发布包检查”页签，展签审定验证需先切到该页签
  await page.click('#tab-labels');
  await page.waitForSelector('#preview');
}

async function publicAudit(page, containerSelector) {
  return page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const elements = Array.from(root.querySelectorAll('*')).map((el) => ({
      tag: el.tagName,
      attrs: Array.from(el.attributes).map((a) => a.name),
    }));
    return { text: root.textContent || '', elements, html: root.innerHTML };
  }, containerSelector);
}

function auditPublicOutput(name, audit, forbidden) {
  const badTags = audit.elements.filter((e) => !ALLOWED.has(e.tag)).map((e) => e.tag);
  const badAttrs = audit.elements.filter((e) => e.attrs.length > 0);
  const leaked = forbidden.filter((s) => audit.text.includes(s));
  ok(badTags.length === 0, `${name} 只含白名单标签（异常：${[...new Set(badTags)].join(',') || '无'}）`);
  ok(badAttrs.length === 0, `${name} 所有公开节点零来稿属性（异常节点数：${badAttrs.length}）`);
  ok(leaked.length === 0, `${name} 不含任何内部/停用内容（泄漏：${leaked.join('、') || '无'}）`);
}

function startPreviewServer() {
  return new Promise((res, rej) => {
    // 独立进程组，结束时整组回收，避免 npm 的孙进程 vite 残留占用端口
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
      } catch { /* 服务器尚未起来 */ }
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

const server = await startPreviewServer();
console.log('预览服务器已启动');

try {
  // ---------- 第一轮：冷开，只看第一份即退出 ----------
  console.log('\n== 第一轮：冷开，仅预览第一份 ==');
  {
    const { browser, context } = await newBrowser();
    const page = await context.newPage();
    await context.clearCookies();
    await page.goto(BASE_URL);
    await page.evaluate(() => localStorage.clear());
    const t0 = Date.now();
    await page.reload();
    await openLabelsTab(page);
    await page.waitForFunction(() => {
      const el = document.querySelector('#preview');
      return el && el.textContent.includes('木活字一览') && el.querySelector('strong');
    });
    const firstMs = Date.now() - t0;
    const state1 = await deskState(page);
    console.log(`  首份公开预览可核对耗时：${firstMs}ms（埋点 initialMs=${state1.metrics.initialMs?.toFixed(2)}ms）`);
    ok(firstMs <= 900, `首份公开预览在 900ms 内可核对（实测 ${firstMs}ms）`);

    const audit = await publicAudit(page, '#preview');
    auditPublicOutput('第一轮首份预览', audit, FORBIDDEN_IN_PUBLIC);
    ok(audit.html.includes('<br>'), '第一轮保留合法换行 <br>');
    ok(audit.html.includes('<strong>看笔画</strong>'), '第一轮保留开放段落中的强调文字');
    ok(audit.html.includes('<ul><li>字面</li><li>字背</li></ul>'), '第一轮保留无序列表');
    const staff = await publicAudit(page, '#staff-view');
    ok(staff.text.includes('内部：蓝色台布'), '馆员视图仍可见内部备注');
    ok(staff.html.includes('data-audience="staff"'), '馆员视图内部备注带 staff 标注');

    report.rounds.push({
      round: 1,
      firstPreviewWallMs: firstMs,
      initialMs: state1.metrics.initialMs,
      sessionFilters: state1.metrics.sessionFilters,
      sessionBytes: state1.metrics.sessionBytes,
    });
    await browser.close(); // 只预览第一份便退出
  }

  // ---------- 第二轮：冷开，逐份看完、回到第一份并发布 ----------
  console.log('\n== 第二轮：冷开，逐份检查 + 批量审定 + 发布 ==');
  let state2;
  {
    const { browser, context } = await newBrowser();
    const page = await context.newPage();
    const externalRequests = [];
    page.on('request', (req) => {
      const host = new URL(req.url()).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost') externalRequests.push(req.url());
    });

    const t0 = Date.now();
    await page.goto(BASE_URL);
    await openLabelsTab(page);
    await page.waitForFunction(() => {
      const el = document.querySelector('#preview');
      return el && el.textContent.includes('木活字一览');
    });
    const firstMs2 = Date.now() - t0;
    state2 = await deskState(page);
    console.log(`  冷开首份可核对耗时：${firstMs2}ms（埋点 initialMs=${state2.metrics.initialMs?.toFixed(2)}ms）`);
    ok(firstMs2 <= 900, `第二轮冷开首份预览在 900ms 内可核对（实测 ${firstMs2}ms）`);

    const switchTimings = [];
    for (const id of LABEL_IDS.slice(1)) {
      const ts = Date.now();
      await page.selectOption('#entry', id);
      await page.waitForFunction((lid) => window.__deskState().currentKey === `${lid}:r1`, id);
      const ms = Date.now() - ts;
      switchTimings.push({ id, ms });
      ok(ms <= 450, `切换到 ${id} 在 450ms 内正确呈现（实测 ${ms}ms）`);
    }
    state2 = await deskState(page);
    const maxSwitch = Math.max(...switchTimings.map((t) => t.ms));
    ok(maxSwitch <= 450, `所有逐份切换均 ≤450ms（最大 ${maxSwitch}ms；埋点 lastSwitch=${state2.metrics.lastSwitchMs?.toFixed(2)}ms）`);

    // 逐份过程中的安全审计（抽 L2/L4/L5 三个含内部或交互部件的展签）
    for (const id of ['L2', 'L4', 'L5']) {
      await page.selectOption('#entry', id);
      await page.waitForFunction((lid) => window.__deskState().currentKey === `${lid}:r1`, id);
      const a = await publicAudit(page, '#preview');
      auditPublicOutput(`${id} 公开预览`, a, FORBIDDEN_IN_PUBLIC);
    }
    ok((await publicAudit(page, '#preview')).text.includes('春季书单'), 'L5 普通外层中的合法公开文字被保留');

    // 回到第一份
    await page.selectOption('#entry', 'L1');
    await page.waitForFunction(() => window.__deskState().currentKey === 'L1:r1');

    // 批量采用已经检查的展签
    const beforeBatch = await deskState(page);
    await page.click('#batch-approve');
    await page.waitForFunction(() => window.__deskState().approvals.length === 6);
    const afterBatch = await deskState(page);
    ok(afterBatch.counters.batch - beforeBatch.counters.batch === 6, '批量审定一次性处理 6 份已检查展签');
    ok(await page.isEnabled('#publish'), '批量审定后第一份具备发布资格');

    // 切稿后旧资格不得沿用
    await page.selectOption('#revision', 'r2');
    await page.waitForFunction(() => window.__deskState().currentKey.endsWith(':r2'));
    ok(await page.isDisabled('#publish'), '切到修订版后发布按钮停用（旧预览资格不沿用）');
    await page.selectOption('#revision', 'r1');
    await page.waitForFunction(() => window.__deskState().currentKey.endsWith(':r1'));
    ok(await page.isEnabled('#publish'), '切回已审定的初版后发布资格恢复');

    // 退回后资格失效
    await page.click('#revoke');
    ok(await page.isDisabled('#publish'), '退回后发布按钮立即停用');
    await page.click('#approve');
    ok(await page.isEnabled('#publish'), '重新审定后可发布');

    // 发布
    await page.click('#publish');
    await page.waitForFunction(() => window.__deskState().published !== null);
    const published = await deskState(page);
    ok(published.published.key === 'L1:r1', '发布快照绑定本次审定版本 L1:r1');
    const publicAuditAfter = await publicAudit(page, '#public');
    auditPublicOutput('已发布页', publicAuditAfter, FORBIDDEN_IN_PUBLIC);

    // 重开（冷开）前快照：内存计量随刷新归零属预期，持久计数以 localStorage 为准
    const preReload = await deskState(page);
    const distinctLabels = new Set(preReload.reviewed.map((k) => k.split(':')[0]));
    ok(distinctLabels.size === 6, `第二轮逐份检查覆盖全部 6 个不同展签（已检查 key ${preReload.reviewed.length} 个，含切稿的 L1:r2）`);
    // 6 次首看 + 复查 L2/L4/L5（3）+ 回到 L1（1）+ 修订切换 r2/r1（2）= 12 份次单份重处理
    ok(preReload.metrics.sessionFilters === 12, `第二轮冷开会话内实际重新处理 ${preReload.metrics.sessionFilters} 份次（含复查与切稿）`);
    ok(preReload.counters.single === 12, `持久化的单份查看计数为 12 份次（实测 ${preReload.counters.single}）`);
    ok(preReload.metrics.sessionBytes > 0, `第二轮逐份过筛实际字节为 ${preReload.metrics.sessionBytes}`);

    // 重开（冷开）后核对原始来稿与已发布版本
    await page.reload();
    await page.waitForFunction(() => window.__deskState().published !== null);
    await openLabelsTab(page);
    const reopened = await deskState(page);
    ok(reopened.published.key === 'L1:r1', '重开后已发布版本仍在');
    const staffAfterReload = await publicAudit(page, '#staff-view');
    ok(staffAfterReload.text.includes('内部：蓝色台布'), '重开后馆员仍能查看原始来稿与内部备注');
    const publicAfterReload = await publicAudit(page, '#public');
    ok(publicAfterReload.text.includes('木活字一览'), '重开后发布页公开内容可读');
    auditPublicOutput('重开后发布页', publicAfterReload, FORBIDDEN_IN_PUBLIC);

    ok(externalRequests.length === 0, `全程无跨站/外部资源请求（异常：${externalRequests.join(',') || '无'}）`);

    report.rounds.push({
      round: 2,
      firstPreviewWallMs: firstMs2,
      initialMs: state2.metrics.initialMs,
      switchTimings,
      sessionFilters: preReload.metrics.sessionFilters,
      sessionBytes: preReload.metrics.sessionBytes,
      externalRequests,
    });

    // ---------- 收紧复核 ----------
    console.log('\n== 收紧公开范围复核 ==');
    const beforeRestrict = await deskState(page);
    const tr = Date.now();
    await page.click('#restrict-toggle');
    await page.waitForFunction(() => {
      const s = window.__deskState();
      const preview = document.querySelector('#preview');
      return s.restrictionsActive === true && !preview.textContent.includes('木活字一览');
    });
    const restrictMs = Date.now() - tr;
    const afterRestrict = await deskState(page);
    console.log(`  收紧后预览更新耗时：${restrictMs}ms（埋点 lastRestrictionMs=${afterRestrict.metrics.lastRestrictionMs?.toFixed(2)}ms）`);
    ok(restrictMs <= 1200, `已打开预览在 1.2s 内更新为新版公开稿（实测 ${restrictMs}ms）`);
    ok(afterRestrict.counters.recheck - beforeRestrict.counters.recheck === 6, '收紧复核重新处理整批 6 份来稿');
    ok(afterRestrict.approvals.length === 0, '收紧后旧审定资格清空，须重新审定');

    // 受影响展签：公开预览排除目标段落
    const l1Preview = await publicAudit(page, '#preview');
    ok(!l1Preview.text.includes('木活字一览'), 'L1 受影响段落已从公开预览排除');
    ok(l1Preview.text.includes('字面') && l1Preview.text.includes('字背'), 'L1 未受影响的合法列表仍可读');
    const l1Public = await publicAudit(page, '#public');
    ok(!l1Public.text.includes('木活字一览'), 'L1 受影响段落已从已发布页排除');

    await page.selectOption('#entry', 'L3');
    await page.waitForFunction(() => window.__deskState().currentKey.startsWith('L3'));
    const l3 = await publicAudit(page, '#preview');
    ok(!l3.text.includes('公众可看'), 'L3 受影响段落已排除');
    ok(l3.text.includes('印谱选自公开目录'), 'L3 未受影响的合法引文仍可读');

    await page.selectOption('#entry', 'L6');
    await page.waitForFunction(() => window.__deskState().currentKey.startsWith('L6'));
    const l6 = await publicAudit(page, '#preview');
    ok(!l6.text.includes('借展备注'), 'L6 借展备注已按收紧规则排除');
    ok(l6.text.includes('编辑者题签'), 'L6 未受影响的合法段落仍可读');

    // 未受影响展签：合法内容保持公开
    await page.selectOption('#entry', 'L2');
    await page.waitForFunction(() => window.__deskState().currentKey.startsWith('L2'));
    const l2 = await publicAudit(page, '#preview');
    ok(l2.text.includes('装帧') && l2.text.includes('序言'), 'L2 未受影响，合法内容保持公开权限');
    ok(!l2.text.includes('更换借展编号'), 'L2 内部借展备注在收紧前后均无法公开');

    await page.selectOption('#entry', 'L4');
    await page.waitForFunction(() => window.__deskState().currentKey.startsWith('L4'));
    const l4 = await publicAudit(page, '#preview');
    ok(l4.text.includes('丝线与纸'), 'L4 未受影响，合法内容仍可读');
    await page.selectOption('#entry', 'L5');
    await page.waitForFunction(() => window.__deskState().currentKey.startsWith('L5'));
    const l5 = await publicAudit(page, '#preview');
    ok(l5.text.includes('春季书单'), 'L5 未受影响，合法内容仍可读');

    // 原稿始终可查
    const staffRestricted = await publicAudit(page, '#staff-view');
    ok(staffRestricted.text.includes('内部嵌套备注') || staffRestricted.text.includes('借展协议'), '收紧后馆员仍可查看原始来稿与内部备注');
    const sourceVisible = await page.evaluate(() => {
      const pre = document.querySelector('#source');
      return pre.textContent.includes('audience="staff"');
    });
    ok(sourceVisible, '收紧后原始 HTML 源码仍可查');

    // 再冷开一次：收紧状态与发布页排除结果持久
    await page.reload();
    await page.waitForFunction(() => window.__deskState().restrictionsActive === true);
    await openLabelsTab(page);
    const coldRecheck = await publicAudit(page, '#public');
    ok(!coldRecheck.text.includes('木活字一览'), '再次冷开后发布页仍排除受影响段落');
    ok((await deskState(page)).published.key === 'L1:r1', '再次冷开后发布快照仍为本次审定版本');

    const finalState = await deskState(page);
    report.restrictions = {
      updateWallMs: restrictMs,
      lastRestrictionMs: finalState.metrics.lastRestrictionMs ?? finalState.lastTimings?.restrictionMs ?? null,
      recheckDelta: finalState.counters.recheck - beforeRestrict.counters.recheck,
    };
    report.counters = finalState.counters;
    report.security = [
      '公开节点标签全部属于 P/BR/STRONG/EM/OL/UL/LI/BLOCKQUOTE',
      '公开节点 attributes.length 全部为 0',
      '内部备注、交互部件、外部资源占位文字均不出现在公开输出',
      '网络层无任何跨站请求',
    ];

    await mkdir(resolve(ROOT, 'test-results'), { recursive: true });
    await page.screenshot({ path: resolve(ROOT, 'test-results/restricted-view.png'), fullPage: true });
    await browser.close();
  }

  // 两轮字节与等待对比
  const [r1, r2] = report.rounds;
  console.log('\n== 两轮对比 ==');
  console.log(`  第一轮：过筛 ${r1.sessionFilters} 份 / ${r1.sessionBytes} 字节；首份等待 ${r1.firstPreviewWallMs}ms`);
  console.log(`  第二轮：过筛 ${r2.sessionFilters} 份 / ${r2.sessionBytes} 字节；首份等待 ${r2.firstPreviewWallMs}ms；切换最大 ${Math.max(...r2.switchTimings.map((t) => t.ms))}ms`);
  ok(r1.sessionBytes > 0 && r2.sessionBytes > r1.sessionBytes, `两轮均有实际过筛字节，且第二轮随逐份检查增长（${r1.sessionBytes} → ${r2.sessionBytes}）`);
  ok(r2.sessionFilters === 12, `第二轮冷开会话内共重新处理 12 份次（6 份首看 + 复查/切稿，实测 ${r2.sessionFilters}）`);
} finally {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch { /* 进程组已退出 */ }
}

await mkdir(resolve(ROOT, 'test-results'), { recursive: true });
await writeFile(resolve(ROOT, 'test-results/verify-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(`\n结论：${report.pass ? '全部通过 ✅' : '存在失败项 ❌'}`);
if (!report.pass) process.exit(1);
