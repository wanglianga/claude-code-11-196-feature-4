import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AFFECTED_LABELS,
  LABELS,
  RESTRICTION_RULES,
  type BlockRule,
  type LabelDraft,
  type Revision,
} from './data/labels';
import { byteLength, filterMarkup } from './core/sanitizer';
import { renderStaffView } from './core/staffView';
import {
  clearState,
  loadState,
  saveState,
  type Counters,
  type DeskState,
  type PublishedRecord,
} from './core/storage';
import ReleaseDesk from './release/ReleaseDesk';

type Phase = keyof Counters;
type WorkbenchTab = 'labels' | 'release';

interface SessionMetrics {
  initialMs: number | null;
  lastSwitchMs: number | null;
  lastRestrictionMs: number | null;
  lastBatchMs: number | null;
  /** 本次冷开后实际过筛的来稿字节与份数（内存态，刷新即归零） */
  sessionBytes: number;
  sessionFilters: number;
  phaseCounts: Record<Phase, number>;
  phaseBytes: Record<Phase, number>;
}

const EMPTY_METRICS: SessionMetrics = {
  initialMs: null,
  lastSwitchMs: null,
  lastRestrictionMs: null,
  lastBatchMs: null,
  sessionBytes: 0,
  sessionFilters: 0,
  phaseCounts: { single: 0, batch: 0, recheck: 0 },
  phaseBytes: { single: 0, batch: 0, recheck: 0 },
};

function findRevision(label: LabelDraft, revisionId: string): Revision {
  return label.revisions.find((r) => r.id === revisionId) ?? label.revisions[0];
}

function fmtMs(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : `${v.toFixed(2)} ms`;
}

function keyOf(labelId: string, revisionId: string): string {
  return `${labelId}:${revisionId}`;
}

export default function App() {
  const [state, setState] = useState<DeskState>(loadState);
  const [labelId, setLabelId] = useState(LABELS[0].id);
  const [revisionId, setRevisionId] = useState(LABELS[0].revisions[0].id);
  const [tab, setTab] = useState<WorkbenchTab>('release');

  const sourcePreRef = useRef<HTMLPreElement>(null);
  const staffRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const publicRef = useRef<HTMLDivElement>(null);

  const metricsRef = useRef<SessionMetrics>({ ...EMPTY_METRICS, phaseCounts: { single: 0, batch: 0, recheck: 0 }, phaseBytes: { single: 0, batch: 0, recheck: 0 } });
  const [, forceTick] = useState(0);
  const firstRunRef = useRef(true);
  const prevKeyRef = useRef<string>(keyOf(LABELS[0].id, LABELS[0].revisions[0].id));
  const prevRestrictionRef = useRef(state.restrictionsActive);

  const label = useMemo(() => LABELS.find((l) => l.id === labelId) ?? LABELS[0], [labelId]);
  const revision = useMemo(() => findRevision(label, revisionId), [label, revisionId]);
  const currentKey = keyOf(label.id, revision.id);
  const restrictions: BlockRule[] = state.restrictionsActive ? RESTRICTION_RULES : [];
  const isReviewed = state.reviewed.includes(currentKey);
  const isApproved = state.approvals.includes(currentKey);

  useEffect(() => {
    saveState(state);
  }, [state]);

  function recordProcessing(phase: Phase, markup: string): number {
    const bytes = byteLength(markup);
    const m = metricsRef.current;
    m.sessionBytes += bytes;
    m.sessionFilters += 1;
    m.phaseCounts[phase] += 1;
    m.phaseBytes[phase] += bytes;
    setState((s) => ({
      ...s,
      counters: { ...s.counters, [phase]: s.counters[phase] + 1 },
      processedBytes: s.processedBytes + bytes,
    }));
    return bytes;
  }

  // 首次冷开：首份展签按“单份查看”记一次处理
  useEffect(() => {
    recordProcessing('single', LABELS[0].revisions[0].markup);
    setState((s) => (s.reviewed.includes(keyOf(LABELS[0].id, LABELS[0].revisions[0].id))
      ? s
      : { ...s, reviewed: [...s.reviewed, keyOf(LABELS[0].id, LABELS[0].revisions[0].id)] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 任一关键状态变化都重建三个视图，并按变化来源记录等待时间
  useLayoutEffect(() => {
    const start = performance.now();
    const m = metricsRef.current;
    const restrictionChanged = prevRestrictionRef.current !== state.restrictionsActive;
    const keyChanged = prevKeyRef.current !== currentKey;

    if (sourcePreRef.current) sourcePreRef.current.textContent = revision.markup;
    if (staffRef.current) staffRef.current.replaceChildren(renderStaffView(revision.markup));
    if (previewRef.current) {
      const { fragment } = filterMarkup(revision.markup, { labelId: label.id, restrictions });
      previewRef.current.replaceChildren(fragment);
    }
    if (publicRef.current) {
      if (state.published) {
        const { fragment } = filterMarkup(state.published.sourceMarkup, {
          labelId: state.published.labelId,
          restrictions,
        });
        publicRef.current.replaceChildren(fragment);
      } else {
        publicRef.current.replaceChildren(document.createTextNode('暂未发布'));
      }
    }

    const elapsed = performance.now() - start;
    if (firstRunRef.current) {
      m.initialMs = elapsed;
      setState((s) => ({ ...s, lastTimings: { ...s.lastTimings, initialMs: elapsed } }));
      firstRunRef.current = false;
    } else if (restrictionChanged) {
      m.lastRestrictionMs = elapsed;
      setState((s) => ({ ...s, lastTimings: { ...s.lastTimings, restrictionMs: elapsed } }));
    } else if (keyChanged) {
      m.lastSwitchMs = elapsed;
      setState((s) => ({ ...s, lastTimings: { ...s.lastTimings, switchMs: elapsed } }));
      recordProcessing('single', revision.markup);
      setState((s) => (s.reviewed.includes(currentKey)
        ? s
        : { ...s, reviewed: [...s.reviewed, currentKey] }));
    }
    prevKeyRef.current = currentKey;
    prevRestrictionRef.current = state.restrictionsActive;
    forceTick((t) => t + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey, state.restrictionsActive, state.published]);

  function selectLabel(nextId: string) {
    const next = LABELS.find((l) => l.id === nextId);
    if (!next) return;
    setLabelId(next.id);
    setRevisionId(next.revisions[0].id);
  }

  function selectRevision(nextRevId: string) {
    setRevisionId(nextRevId);
  }

  function approveCurrent() {
    setState((s) => (s.approvals.includes(currentKey)
      ? s
      : { ...s, approvals: [...s.approvals, currentKey] }));
  }

  function revokeCurrent() {
    // 退回：当前 key 的发布资格立即失效
    setState((s) => ({ ...s, approvals: s.approvals.filter((k) => k !== currentKey) }));
  }

  function batchApproveReviewed() {
    const start = performance.now();
    let bytes = 0;
    for (const key of state.reviewed) {
      const [lId, rId] = key.split(':');
      const l = LABELS.find((item) => item.id === lId);
      if (!l) continue;
      const r = findRevision(l, rId);
      filterMarkup(r.markup, { labelId: l.id, restrictions });
      bytes += byteLength(r.markup);
    }
    const m = metricsRef.current;
    m.lastBatchMs = performance.now() - start;
    m.phaseCounts.batch += state.reviewed.length;
    m.phaseBytes.batch += bytes;
    setState((s) => {
      const merged = new Set([...s.approvals, ...s.reviewed]);
      return {
        ...s,
        approvals: Array.from(merged),
        counters: { ...s.counters, batch: s.counters.batch + s.reviewed.length },
        processedBytes: s.processedBytes + bytes,
        lastTimings: { ...s.lastTimings, batchMs: m.lastBatchMs },
      };
    });
  }

  function publishCurrent() {
    if (!isApproved) return;
    const { fragment } = filterMarkup(revision.markup, { labelId: label.id, restrictions });
    const holder = document.createElement('div');
    holder.appendChild(fragment);
    const record: PublishedRecord = {
      key: currentKey,
      labelId: label.id,
      labelTitle: label.title,
      revisionId: revision.id,
      revisionName: revision.name,
      sourceMarkup: revision.markup,
      publicHtml: holder.innerHTML,
      publishedAt: new Date().toISOString(),
    };
    setState((s) => ({ ...s, published: record }));
  }

  function toggleRestrictions() {
    const nextActive = !state.restrictionsActive;
    const nextRules = nextActive ? RESTRICTION_RULES : [];
    let bytes = 0;
    // 收紧复核：整批来稿按新公开范围全部重新过筛
    for (const l of LABELS) {
      const r = l.revisions[0];
      filterMarkup(r.markup, { labelId: l.id, restrictions: nextRules });
      bytes += byteLength(r.markup);
    }
    const m = metricsRef.current;
    m.phaseCounts.recheck += LABELS.length;
    m.phaseBytes.recheck += bytes;
    setState((s) => ({
      ...s,
      restrictionsActive: nextActive,
      // 新公开范围下旧审定资格不再沿用，须重新检查/审定；发布版本保留并按新范围重渲染
      reviewed: [],
      approvals: [],
      counters: { ...s.counters, recheck: s.counters.recheck + LABELS.length },
      processedBytes: s.processedBytes + bytes,
    }));
  }

  function resetAll() {
    clearState();
    metricsRef.current = { ...EMPTY_METRICS, phaseCounts: { single: 0, batch: 0, recheck: 0 }, phaseBytes: { single: 0, batch: 0, recheck: 0 } };
    firstRunRef.current = true;
    setState(loadState());
    setLabelId(LABELS[0].id);
    setRevisionId(LABELS[0].revisions[0].id);
  }

  const m = metricsRef.current;
  const reviewedCount = state.reviewed.length;

  // 供 860×680 Chromium 自动化核对的只读状态出口
  useEffect(() => {
    (window as unknown as { __deskState: unknown }).__deskState = () => ({
      currentKey,
      restrictionsActive: state.restrictionsActive,
      reviewed: state.reviewed,
      approvals: state.approvals,
      published: state.published
        ? {
            key: state.published.key,
            labelId: state.published.labelId,
            revisionId: state.published.revisionId,
            publicHtml: state.published.publicHtml,
            sourceMarkup: state.published.sourceMarkup,
            publishedAt: state.published.publishedAt,
          }
        : null,
      counters: state.counters,
      processedBytes: state.processedBytes,
      lastTimings: state.lastTimings,
      affected: AFFECTED_LABELS,
      metrics: {
        initialMs: m.initialMs,
        lastSwitchMs: m.lastSwitchMs,
        lastRestrictionMs: m.lastRestrictionMs,
        lastBatchMs: m.lastBatchMs,
        sessionBytes: m.sessionBytes,
        sessionFilters: m.sessionFilters,
        phaseCounts: m.phaseCounts,
        phaseBytes: m.phaseBytes,
      },
    });
  });

  return (
    <main className="desk">
      <header>
        <h1>图书馆展签安全发布台</h1>
        <nav className="tab-nav" aria-label="工作台">
          <button
            id="tab-release"
            type="button"
            className={tab === 'release' ? 'on' : ''}
            onClick={() => setTab('release')}
          >
            发布包检查与诊断交接
          </button>
          <button
            id="tab-labels"
            type="button"
            className={tab === 'labels' ? 'on' : ''}
            onClick={() => setTab('labels')}
          >
            展签审定
          </button>
        </nav>
      </header>

      {/* 两个页签都保持挂载：仅用 hidden 切换，避免子树重挂后 refs 已就位但
          useLayoutEffect 依赖未变、不再重跑导致视图空白 */}
      <div hidden={tab !== 'release'}>
        <ReleaseDesk />
      </div>
      <div hidden={tab !== 'labels'}>
      <header>
        <div className="toolbar">
          <label>
            展签
            <select id="entry" value={labelId} onChange={(e) => selectLabel(e.target.value)}>
              {LABELS.map((l) => (
                <option key={l.id} value={l.id}>{l.title}（{l.id}）</option>
              ))}
            </select>
          </label>
          <label>
            修订
            <select id="revision" value={revisionId} onChange={(e) => selectRevision(e.target.value)}>
              {label.revisions.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
          <button id="approve" type="button" onClick={approveCurrent} disabled={isApproved}>
            审定当前稿
          </button>
          <button id="revoke" type="button" onClick={revokeCurrent} disabled={!isApproved}>
            退回
          </button>
          <button id="batch-approve" type="button" onClick={batchApproveReviewed} disabled={reviewedCount === 0}>
            批量审定已检查（{reviewedCount}）
          </button>
          <button id="publish" type="button" onClick={publishCurrent} disabled={!isApproved}>
            发布
          </button>
          <button id="restrict-toggle" type="button" className={state.restrictionsActive ? 'on' : ''} onClick={toggleRestrictions}>
            {state.restrictionsActive ? '关闭收紧规则' : '启用收紧规则'}
          </button>
          <button id="reset" type="button" onClick={resetAll}>重置</button>
        </div>
      </header>

      <section className="panels">
        <article className="panel">
          <h2>原始来稿（馆员视图，内部备注高亮）</h2>
          <div id="staff-view" ref={staffRef} className="staff-view" />
          <details>
            <summary>查看原始 HTML 源码</summary>
            <pre id="source" ref={sourcePreRef} />
          </details>
        </article>

        <article className="panel">
          <h2>公开预览<span className="scope">{state.restrictionsActive ? '收紧后公开范围' : '常规公开范围'}</span></h2>
          <div id="preview" ref={previewRef} className="public-view" />
          <p className="status-line">
            当前 key：<code>{currentKey}</code>
            ｜检查：{isReviewed ? '已检查' : '未检查'}
            ｜审定：{isApproved ? '已审定（可发布）' : '未审定'}
          </p>
        </article>

        <article className="panel">
          <h2>已发布</h2>
          <div id="public" ref={publicRef} className="public-view" />
          {state.published && (
            <p className="status-line">
              发布版本：<code>{state.published.key}</code>（{state.published.revisionName}）
              于 {new Date(state.published.publishedAt).toLocaleString()} 发布
            </p>
          )}
        </article>
      </section>

      <section className="panel metrics" id="metrics">
        <h2>处理计量</h2>
        <ul>
          <li>首份公开预览等待：<b data-metric="initial">{fmtMs(m.initialMs ?? state.lastTimings.initialMs)}</b>（限 900 ms）</li>
          <li>最近逐份切换等待：<b data-metric="switch">{fmtMs(m.lastSwitchMs ?? state.lastTimings.switchMs)}</b>（限 450 ms）</li>
          <li>收紧后预览更新等待：<b data-metric="restrict">{fmtMs(m.lastRestrictionMs ?? state.lastTimings.restrictionMs)}</b>（限 1200 ms）</li>
          <li>批量审定耗时：<b data-metric="batch">{fmtMs(m.lastBatchMs ?? state.lastTimings.batchMs)}</b></li>
          <li>本次冷开过筛：<b>{m.sessionFilters}</b> 份 / <b>{m.sessionBytes}</b> 字节</li>
          <li>单份查看重处理：<b>{state.counters.single}</b> 份；批量审定：<b>{state.counters.batch}</b> 份；收紧复核：<b>{state.counters.recheck}</b> 份</li>
          <li>累计过筛字节：<b>{state.processedBytes}</b></li>
        </ul>
      </section>
      </div>
    </main>
  );
}
