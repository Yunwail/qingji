import { db, type QingJiDB } from '../db/database';
import type { CareRoutineItem, CareRoutineLog } from '../types';
import {
  addDaysToDateString,
  daysBetween,
  getLocalDateString,
  getLocalTimeString,
  isValidDateString,
  parseLocalDateParts
} from '../utils/date';
import { generateId } from './ledgerService';

export interface CareRoutineTemplate {
  name: string;
  icon: string;
  intervalDays: number;
  note: string;
}

export const CARE_ROUTINE_TEMPLATES: CareRoutineTemplate[] = [
  { name: '洗内裤', icon: 'droplets', intervalDays: 1, note: '建议每日换洗' },
  { name: '洗袜子', icon: 'footprints', intervalDays: 2, note: '建议 1–2 天清洗' },
  { name: '洗衣服', icon: 'shirt', intervalDays: 4, note: '常规衣物清洗周期' },
  { name: '换洗床单被套', icon: 'bed', intervalDays: 14, note: '建议每 2 周换洗' },
  { name: '洗枕套', icon: 'sparkles', intervalDays: 7, note: '减少面部油脂与螨虫' },
  { name: '洗浴巾 / 毛巾', icon: 'wind', intervalDays: 7, note: '建议每周清洗晾晒' },
  { name: '清理洗衣机槽', icon: 'waves', intervalDays: 30, note: '每月筒自洁一次' },
  { name: '剪指甲', icon: 'scissors', intervalDays: 7, note: '每周修剪一次' }
];

export const CARE_INTERVAL_PRESETS = [1, 2, 3, 4, 5, 7, 14, 30] as const;

export type CareUrgencyStatus = 'overdue' | 'due_today' | 'ok' | 'never';

export interface CareRoutineStatus {
  itemId: string;
  urgency: CareUrgencyStatus;
  /** 距离上次打卡的自然日天数（未打过为 null） */
  daysSinceLast: number | null;
  /** 超期天数（未超期为 0） */
  overdueDays: number;
  /** 距离下次提醒还剩几天（负数表示已超期，未打过为 null） */
  daysRemaining: number | null;
  /** 友好耗时文案，如 "今天 17:05（2小时前）" / "已隔 5 天（超期 1 天）" */
  elapsedLabel: string;
  /** 下次建议日期 YYYY-MM-DD */
  nextDueDate: string | null;
  /** 周期消耗进度百分比（0~100） */
  progressPct: number;
  /** 最近一次记录 */
  lastLog: CareRoutineLog | null;
  /** 近 30 天清洗次数 */
  count30d: number;
  /** 历史真实平均间隔天数（至少 2 次记录） */
  avgIntervalDays: number | null;
}

export function buildDoneAtTimestamp(dateStr: string, timeStr: string): number {
  const { year, month, day } = parseLocalDateParts(dateStr);
  const [hhRaw, mmRaw] = timeStr.split(':');
  const hh = Math.min(23, Math.max(0, Number(hhRaw) || 0));
  const mm = Math.min(59, Math.max(0, Number(mmRaw) || 0));
  return new Date(year, month - 1, day, hh, mm, 0, 0).getTime();
}

/** 计算单条洗护打卡项目的距上次时长、是否超期（隔太久）及历史统计 */
export function computeCareRoutineStatus(
  item: CareRoutineItem,
  nowMs: number = Date.now()
): CareRoutineStatus {
  const todayStr = getLocalDateString(new Date(nowMs));
  const sortedLogs = [...item.logs].sort((a, b) => b.doneAt - a.doneAt);
  const lastLog = sortedLogs[0] ?? null;

  const winStart = addDaysToDateString(todayStr, -29);
  const count30d = sortedLogs.filter((l) => l.date >= winStart && l.date <= todayStr).length;

  let avgIntervalDays: number | null = null;
  if (sortedLogs.length >= 2) {
    const uniqueDates = Array.from(new Set(sortedLogs.map((l) => l.date))).sort();
    if (uniqueDates.length >= 2) {
      let sumGap = 0;
      for (let i = 1; i < uniqueDates.length; i += 1) {
        sumGap += Math.max(1, daysBetween(uniqueDates[i - 1], uniqueDates[i]));
      }
      avgIntervalDays = Math.round((sumGap / (uniqueDates.length - 1)) * 10) / 10;
    }
  }

  if (!lastLog) {
    return {
      itemId: item.id,
      urgency: 'never',
      daysSinceLast: null,
      overdueDays: 0,
      daysRemaining: null,
      elapsedLabel: '尚未记录',
      nextDueDate: todayStr,
      progressPct: 0,
      lastLog: null,
      count30d: 0,
      avgIntervalDays: null
    };
  }

  const rawDaysDiff = daysBetween(lastLog.date, todayStr);
  const daysSinceLast = Math.max(0, rawDaysDiff);
  const daysRemaining = item.intervalDays - daysSinceLast;
  const overdueDays = Math.max(0, daysSinceLast - item.intervalDays);

  let urgency: CareUrgencyStatus = 'ok';
  if (overdueDays > 0) urgency = 'overdue';
  else if (daysRemaining <= 0) urgency = 'due_today';

  let elapsedLabel = '';
  if (rawDaysDiff < 0) {
    elapsedLabel = `计划于 ${lastLog.date.slice(5)} ${lastLog.time}`;
  } else if (daysSinceLast === 0) {
    const diffMin = Math.max(0, Math.round((nowMs - lastLog.doneAt) / 60_000));
    if (diffMin < 15) elapsedLabel = `今天 ${lastLog.time}（刚刚）`;
    else if (diffMin < 60) elapsedLabel = `今天 ${lastLog.time}（${diffMin} 分钟前）`;
    else elapsedLabel = `今天 ${lastLog.time}（${Math.floor(diffMin / 60)} 小时前）`;
  } else if (daysSinceLast === 1) {
    elapsedLabel = `昨天 ${lastLog.time}（1 天前）`;
  } else {
    elapsedLabel = `${daysSinceLast} 天前（${lastLog.date.slice(5)} ${lastLog.time}）`;
  }

  const nextDueDate = addDaysToDateString(lastLog.date, item.intervalDays);
  const progressPct = Math.min(100, Math.round((daysSinceLast / Math.max(1, item.intervalDays)) * 100));

  return {
    itemId: item.id,
    urgency,
    daysSinceLast,
    overdueDays,
    daysRemaining,
    elapsedLabel,
    nextDueDate,
    progressPct,
    lastLog,
    count30d,
    avgIntervalDays
  };
}

export interface CareRoutinesOverview {
  totalActive: number;
  overdueCount: number;
  dueTodayCount: number;
  okCount: number;
  neverCount: number;
  /** 需要关注的提醒条目（已超期 + 今日该洗） */
  attentionItems: Array<{ item: CareRoutineItem; status: CareRoutineStatus }>;
}

export function computeCareRoutinesOverview(
  items: CareRoutineItem[],
  nowMs: number = Date.now()
): CareRoutinesOverview {
  const active = items.filter((i) => !i.isArchived);
  let overdueCount = 0;
  let dueTodayCount = 0;
  let okCount = 0;
  let neverCount = 0;
  const attentionItems: Array<{ item: CareRoutineItem; status: CareRoutineStatus }> = [];

  for (const item of active) {
    const status = computeCareRoutineStatus(item, nowMs);
    if (status.urgency === 'overdue') {
      overdueCount += 1;
      attentionItems.push({ item, status });
    } else if (status.urgency === 'due_today') {
      dueTodayCount += 1;
      attentionItems.push({ item, status });
    } else if (status.urgency === 'ok') {
      okCount += 1;
    } else {
      neverCount += 1;
    }
  }

  attentionItems.sort((a, b) => b.status.overdueDays - a.status.overdueDays);

  return {
    totalActive: active.length,
    overdueCount,
    dueTodayCount,
    okCount,
    neverCount,
    attentionItems
  };
}

// ==================== 数据库读写操作 ====================

const CARE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function createCareRoutine(
  input: {
    name: string;
    icon?: string;
    intervalDays: number;
    note?: string;
  },
  targetDb: QingJiDB = db
): Promise<CareRoutineItem> {
  const name = input.name.trim();
  if (!name) throw new Error('请输入洗护项目名称');
  if (!Number.isFinite(input.intervalDays)) throw new Error('提醒周期必须为有效数字');
  const intervalDays = Math.max(1, Math.min(365, Math.round(input.intervalDays)));
  const count = await targetDb.careRoutines.count();
  const now = Date.now();
  const item: CareRoutineItem = {
    id: generateId('care'),
    name,
    icon: input.icon || 'sparkles',
    intervalDays,
    logs: [],
    isArchived: false,
    sortOrder: count + 1,
    note: (input.note ?? '').trim(),
    createdAt: now,
    updatedAt: now
  };
  await targetDb.careRoutines.add(item);
  return item;
}

export async function updateCareRoutine(
  id: string,
  patch: Partial<Pick<CareRoutineItem, 'name' | 'icon' | 'intervalDays' | 'note' | 'isArchived'>>,
  targetDb: QingJiDB = db
): Promise<CareRoutineItem> {
  const existing = await targetDb.careRoutines.get(id);
  if (!existing) throw new Error('洗护项目不存在');
  if (patch.intervalDays !== undefined && !Number.isFinite(patch.intervalDays)) {
    throw new Error('提醒周期必须为有效数字');
  }
  const next: CareRoutineItem = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    intervalDays:
      patch.intervalDays !== undefined
        ? Math.max(1, Math.min(365, Math.round(patch.intervalDays)))
        : existing.intervalDays,
    note: patch.note !== undefined ? patch.note.trim() : existing.note,
    updatedAt: Date.now()
  };
  if (!next.name) throw new Error('名称不能为空');
  await targetDb.careRoutines.put(next);
  return next;
}

export async function deleteCareRoutine(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.careRoutines.delete(id);
}

/** 打卡清洗一次（默认当前时间，支持补记任意日期时刻） */
export async function checkInCareRoutine(
  id: string,
  options: { date?: string; time?: string; note?: string } = {},
  targetDb: QingJiDB = db
): Promise<CareRoutineItem> {
  const existing = await targetDb.careRoutines.get(id);
  if (!existing) throw new Error('洗护项目不存在');
  const date = options.date ?? getLocalDateString();
  const time = options.time ?? getLocalTimeString();
  if (!isValidDateString(date)) throw new Error('日期格式无效');
  if (!CARE_TIME_RE.test(time)) throw new Error('时间格式无效');

  const doneAt = buildDoneAtTimestamp(date, time);
  const log: CareRoutineLog = {
    id: generateId('clog'),
    date,
    time,
    doneAt,
    note: options.note?.trim() || undefined
  };

  const nextLogs = [log, ...existing.logs].sort((a, b) => b.doneAt - a.doneAt);
  const next: CareRoutineItem = {
    ...existing,
    logs: nextLogs,
    lastDoneAt: nextLogs[0]?.doneAt,
    updatedAt: Date.now()
  };
  await targetDb.careRoutines.put(next);
  return next;
}

/** 删除指定一条清洗记录并重新同步 lastDoneAt */
export async function deleteCareRoutineLog(
  itemId: string,
  logId: string,
  targetDb: QingJiDB = db
): Promise<CareRoutineItem> {
  const existing = await targetDb.careRoutines.get(itemId);
  if (!existing) throw new Error('洗护项目不存在');
  const nextLogs = existing.logs.filter((l) => l.id !== logId).sort((a, b) => b.doneAt - a.doneAt);
  const next: CareRoutineItem = {
    ...existing,
    logs: nextLogs,
    lastDoneAt: nextLogs[0]?.doneAt,
    updatedAt: Date.now()
  };
  await targetDb.careRoutines.put(next);
  return next;
}
