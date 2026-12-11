/**
 * 本地持久化：审定状态、发布快照与处理计数都保存在 localStorage。
 * 发布快照保存的是“本次审定版本”的原稿与过筛结果；切稿/退回后
 * 旧 key 不再具备发布资格（发布按钮按当前 key 的审定状态启停）。
 */

export interface PublishedRecord {
  key: string;
  labelId: string;
  labelTitle: string;
  revisionId: string;
  revisionName: string;
  /** 审定时刻的原始来稿 */
  sourceMarkup: string;
  /** 审定时刻按当时公开范围过筛后的 HTML 快照 */
  publicHtml: string;
  publishedAt: string;
}

export interface Counters {
  /** 单份查看重新处理的来稿份数 */
  single: number;
  /** 批量审定重新处理的来稿份数 */
  batch: number;
  /** 收紧复核重新处理的来稿份数 */
  recheck: number;
}

export interface LastTimings {
  initialMs: number | null;
  switchMs: number | null;
  restrictionMs: number | null;
  batchMs: number | null;
}

export interface DeskState {
  /** 当前公开范围下已检查过的展签 key（收紧切换会清空重算） */
  reviewed: string[];
  /** 已审定 key 列表，资格只绑定具体 key */
  approvals: string[];
  published: PublishedRecord | null;
  restrictionsActive: boolean;
  counters: Counters;
  /** 历次重处理实际过筛的来稿字节累计 */
  processedBytes: number;
  /** 最近一次各操作的实测等待（毫秒），持久化以便重开后仍可核对时限 */
  lastTimings: LastTimings;
}

const STORAGE_KEY = 'library-label-desk:v1';

export const EMPTY_STATE: DeskState = {
  reviewed: [],
  approvals: [],
  published: null,
  restrictionsActive: false,
  counters: { single: 0, batch: 0, recheck: 0 },
  processedBytes: 0,
  lastTimings: { initialMs: null, switchMs: null, restrictionMs: null, batchMs: null },
};

export function loadState(): DeskState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY_STATE, counters: { ...EMPTY_STATE.counters } };
    const parsed = JSON.parse(raw) as Partial<DeskState>;
    return {
      reviewed: Array.isArray(parsed.reviewed) ? parsed.reviewed : [],
      approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
      published: parsed.published ?? null,
      restrictionsActive: Boolean(parsed.restrictionsActive),
      counters: {
        single: Number(parsed.counters?.single) || 0,
        batch: Number(parsed.counters?.batch) || 0,
        recheck: Number(parsed.counters?.recheck) || 0,
      },
      processedBytes: Number(parsed.processedBytes) || 0,
      lastTimings: {
        initialMs: parsed.lastTimings?.initialMs ?? null,
        switchMs: parsed.lastTimings?.switchMs ?? null,
        restrictionMs: parsed.lastTimings?.restrictionMs ?? null,
        batchMs: parsed.lastTimings?.batchMs ?? null,
      },
    };
  } catch {
    return { ...EMPTY_STATE, counters: { ...EMPTY_STATE.counters } };
  }
}

export function saveState(state: DeskState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储不可用时退化为内存态，不阻塞审定流程
  }
}

export function clearState(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
