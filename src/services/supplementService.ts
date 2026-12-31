import { db, type QingJiDB } from '../db/database';
import type {
  ConsumableHealthPlan,
  ConsumableItem,
  ConsumableUsageLog,
  SupplementScheduleType,
  SupplementTimeSlot
} from '../types';
import { addDaysToDateString, daysBetween, getLocalDateString, getLocalTimeString, isValidDateString } from '../utils/date';
import { generateId } from './ledgerService';
import { computeConsumableMetrics, deleteConsumableUsageLog, logConsumableUsage } from './consumableService';

export const HEALTH_CONSUMABLE_CATEGORIES = ['维生素补剂', '药品医疗', '营养补剂'] as const;

export const SUPPLEMENT_UNIT_OPTIONS = ['次', '粒', '片', '袋', '滴', '勺', '喷', '支', 'ml'] as const;

/** 根据名称判断是否属于常见「无法数清总次数、只记次数」的药品/外用制剂 */
export function isLikelyCountOnlyMedicine(name: string): boolean {
  return /膏|软膏|乳膏|凝胶|眼药水|滴眼|鼻喷|喷雾|糖浆|口服液|滴剂|漱口水|散剂|药水|外用|涂抹|洗液|洗剂|滴耳/.test(
    name.trim()
  );
}

/**
 * 判断药品/日护项是否属于外用（如酮康唑洗剂、眼药水、鼻喷、药膏等）。
 * 严禁单独依据 ml 或 次 判定外用，避免误伤口服液、咖啡液与饮品。
 */
export function isExternalCareItem(
  item: Pick<ConsumableItem, 'name' | 'categoryLabel'>,
  plan?: Pick<ConsumableHealthPlan, 'unitName'>
): boolean {
  const combined = `${item.name} ${item.categoryLabel}`.trim();
  if (/口服液|饮品|咖啡|茶|糖浆|维生素|鱼油|肌酸|钙|镁|益生菌|褪黑素/.test(item.name)) {
    return false;
  }
  if (/洗剂|洗液|药膏|软膏|乳膏|凝胶|眼药水|滴眼|鼻喷|喷雾|漱口水|外用|涂抹|洗发|洗护|护肤|洁面|沐浴|滴耳|贴剂|护手霜|唇膏/.test(combined)) {
    return true;
  }
  if (plan?.unitName === '喷') {
    return true;
  }
  return false;
}

export function getSupplementVerbMeta(
  item: Pick<ConsumableItem, 'name' | 'categoryLabel'>,
  plan?: Pick<ConsumableHealthPlan, 'unitName'>
): { actionVerb: '使用' | '服用'; supplyVerb: '够用' | '够吃'; recordVerb: '使用记录' | '服用记录' } {
  const external = isExternalCareItem(item, plan);
  return external
    ? { actionVerb: '使用', supplyVerb: '够用', recordVerb: '使用记录' }
    : { actionVerb: '服用', supplyVerb: '够吃', recordVerb: '服用记录' };
}

export const SUPPLEMENT_TIME_SLOT_ORDER: SupplementTimeSlot[] = [
  'morning',
  'noon',
  'evening',
  'bedtime',
  'any'
];

export const SUPPLEMENT_TIME_SLOT_META: Record<
  SupplementTimeSlot,
  { label: string; shortLabel: string; hint: string }
> = {
  morning: { label: '早间 · 随早饭', shortLabel: '早', hint: '07:00–10:30' },
  noon: { label: '午间 · 随午饭', shortLabel: '午', hint: '11:30–14:00' },
  evening: { label: '晚间 · 随晚饭', shortLabel: '晚', hint: '17:30–20:30' },
  bedtime: { label: '睡前服用', shortLabel: '睡前', hint: '22:00–01:00' },
  any: { label: '全天任意时段', shortLabel: '任意', hint: '不限时段' }
};

export const DEFAULT_HEALTH_PLAN: ConsumableHealthPlan = {
  scheduleType: 'daily',
  timesPerDay: 1,
  dosePerTime: 1,
  unitName: '粒',
  timeSlots: ['morning']
};

/** 判断某分类是否默认属于药品 / 维生素补剂类 */
export function isDefaultHealthCategory(categoryLabel: string): boolean {
  const c = categoryLabel.trim();
  return (
    (HEALTH_CONSUMABLE_CATEGORIES as readonly string[]).includes(c) ||
    /药|维生|补剂|保健|钙|鱼油|益生菌|褪黑素/.test(c)
  );
}

/** 判断消耗品是否已同步到健康模块 */
export function isHealthSyncedConsumable(item: ConsumableItem): boolean {
  return Boolean(item.syncToHealth);
}

/** 返回安全的标准化服用计划 */
export function resolveHealthPlan(item: ConsumableItem): ConsumableHealthPlan {
  const p = item.healthPlan;
  if (!p) {
    const isLikelyPrn = /布洛芬|止痛|退烧|感冒|消炎|过敏|氯雷他定|创可贴|喷雾|肠胃|蒙脱石|褪黑素/.test(item.name);
    return {
      ...DEFAULT_HEALTH_PLAN,
      scheduleType: isLikelyPrn ? 'prn' : 'daily',
      timeSlots: isLikelyPrn ? ['any'] : ['morning']
    };
  }
  return {
    scheduleType: p.scheduleType === 'prn' ? 'prn' : 'daily',
    timesPerDay: Math.max(1, Math.min(6, Math.round(p.timesPerDay || 1))),
    dosePerTime: Math.max(1, Math.min(20, Math.round(p.dosePerTime || 1))),
    unitName: p.unitName?.trim() || '粒',
    timeSlots: p.timeSlots && p.timeSlots.length > 0 ? p.timeSlots : ['any']
  };
}

export interface DailyDoseProgress {
  date: string;
  /** 当日打卡次数（每次打卡记 1 次，无论单次吃几粒） */
  takenTimes: number;
  /** 当日计划次数（PRN 按需为 0） */
  targetTimes: number;
  /** 当日实际摄入单位总数（如 2 次 × 2 粒 = 4 粒） */
  takenUnits: number;
  isDone: boolean;
  logs: ConsumableUsageLog[];
}

/** 统计单品在指定日期的服药/补剂打卡进度 */
export function getDailyDoseProgress(item: ConsumableItem, dateStr: string): DailyDoseProgress {
  const plan = resolveHealthPlan(item);
  const logs = item.usageLogs.filter((l) => l.date === dateStr);
  const takenTimes = logs.length;
  const takenUnits = logs.reduce((s, l) => s + l.count, 0);
  const targetTimes = plan.scheduleType === 'daily' ? plan.timesPerDay : 0;
  const isDone = plan.scheduleType === 'daily' ? takenTimes >= targetTimes : takenTimes > 0;
  return {
    date: dateStr,
    takenTimes,
    targetTimes,
    takenUnits,
    isDone,
    logs
  };
}

export interface SupplementItemStats {
  itemId: string;
  name: string;
  plan: ConsumableHealthPlan;
  /** 近 rangeDays 天内达标天数（每日计划：takenTimes >= timesPerDay；PRN：有服用天数） */
  completedDays: number;
  /** 近 rangeDays 天内有部分打卡的天数 */
  activeDays: number;
  /** 统计窗口内应打卡天数（从 openedDate 或 rangeDays 前起算，避免刚开瓶拉低依从率） */
  eligibleDays: number;
  /** 依从率（0~100，PRN 返回 null） */
  adherencePct: number | null;
  /** 当前连续达标天数（若今天尚未打，从昨天往前算不提前清零） */
  currentStreak: number;
  /** 近 rangeDays 天内最长连续达标天数 */
  longestStreak: number;
  /** 近 rangeDays 天累计服用次数 / 单位量 */
  dosesInRange: number;
  unitsInRange: number;
  /** 是否为「未知总次数 · 只记次数」模式（未设置 totalUnits） */
  isCountOnly: boolean;
  /** 历史累计打卡次数 */
  totalCheckInTimes: number;
  /** 按计划用量推算的瓶内剩余可服天数（需 totalUnits） */
  remainingDaysByPlan: number | null;
  remainingUnits: number | null;
  /** 按计划单日花费（分） */
  costPerDayByPlanCents: number | null;
  /** 实际按次成本（分/次，适用于未知总数·只记次数药品） */
  costPerUseCents: number | null;
  /** 最近一次服用记录 */
  lastLog: ConsumableUsageLog | null;
  expiryStatus: 'none' | 'normal' | 'expiring_soon' | 'expired';
  daysUntilExpiry: number | null;
  needsRestock: boolean;
}

/** 计算单个药品 / 补剂近 N 天的依从率、连打纪录、余量天数与日均成本 */
export function computeSupplementItemStats(
  item: ConsumableItem,
  todayStr: string = getLocalDateString(),
  rangeDays = 30
): SupplementItemStats {
  const plan = resolveHealthPlan(item);
  const baseMetrics = computeConsumableMetrics(item, todayStr);

  // 按日期聚合 usageLogs
  const logsByDate = new Map<string, ConsumableUsageLog[]>();
  for (const log of item.usageLogs) {
    const list = logsByDate.get(log.date) ?? [];
    list.push(log);
    logsByDate.set(log.date, list);
  }

  const windowStart = addDaysToDateString(todayStr, -(rangeDays - 1));
  const openStart = item.openedDate && isValidDateString(item.openedDate) ? item.openedDate : item.purchaseDate;
  const effectiveStart = openStart > windowStart && openStart <= todayStr ? openStart : windowStart;
  const eligibleDays = Math.max(1, Math.min(rangeDays, daysBetween(effectiveStart, todayStr) + 1));

  let completedDays = 0;
  let activeDays = 0;
  let dosesInRange = 0;
  let unitsInRange = 0;
  let longestStreak = 0;
  let runningStreak = 0;

  for (let i = 0; i < eligibleDays; i += 1) {
    const d = addDaysToDateString(effectiveStart, i);
    const dayLogs = logsByDate.get(d) ?? [];
    const times = dayLogs.length;
    const units = dayLogs.reduce((s, l) => s + l.count, 0);
    dosesInRange += times;
    unitsInRange += units;
    if (times > 0) activeDays += 1;

    const done = plan.scheduleType === 'daily' ? times >= plan.timesPerDay : times > 0;
    if (done) {
      completedDays += 1;
      runningStreak += 1;
      if (runningStreak > longestStreak) longestStreak = runningStreak;
    } else {
      runningStreak = 0;
    }
  }

  // 计算当前连续达标天数（解除 30 天截断，按自然日回溯至 openStart，上限 3650 天）
  let currentStreak = 0;
  if (plan.scheduleType === 'daily') {
    const todayDone = (logsByDate.get(todayStr)?.length ?? 0) >= plan.timesPerDay;
    let cursor = todayDone ? todayStr : addDaysToDateString(todayStr, -1);
    let steps = 0;
    while (cursor >= openStart && steps < 3650) {
      const done = (logsByDate.get(cursor)?.length ?? 0) >= plan.timesPerDay;
      if (!done) break;
      currentStreak += 1;
      steps += 1;
      cursor = addDaysToDateString(cursor, -1);
    }
  }

  const adherencePct =
    plan.scheduleType === 'daily' ? Math.round((completedDays / Math.max(1, eligibleDays)) * 100) : null;

  const isCountOnly = !(item.totalUnits && item.totalUnits > 0);
  const totalCheckInTimes = item.usageLogs.length;

  const dailyUnits = plan.timesPerDay * plan.dosePerTime;
  const remainingUnits = isCountOnly ? null : baseMetrics.remainingUnits;
  const remainingDaysByPlan = isCountOnly
    ? null
    : plan.scheduleType === 'daily' && remainingUnits !== null && dailyUnits > 0
      ? Math.floor(remainingUnits / dailyUnits)
      : baseMetrics.estimatedRemainingDays;

  let costPerDayByPlanCents: number | null = item.totalAmountCents > 0 ? baseMetrics.costPerDayCents : null;
  if (
    item.totalAmountCents > 0 &&
    !isCountOnly &&
    plan.scheduleType === 'daily' &&
    item.totalUnits &&
    item.totalUnits > 0 &&
    dailyUnits > 0
  ) {
    const plannedTotalDays = item.totalUnits / dailyUnits;
    costPerDayByPlanCents = Math.round(item.totalAmountCents / Math.max(1, plannedTotalDays));
  }

  const costPerUseCents =
    item.totalAmountCents > 0
      ? totalCheckInTimes > 0
        ? Math.round(item.totalAmountCents / totalCheckInTimes)
        : baseMetrics.costPerUseCents
      : null;

  const sortedLogs = [...item.usageLogs].sort((a, b) =>
    a.date === b.date
      ? (b.time ?? '').localeCompare(a.time ?? '') || b.createdAt - a.createdAt
      : b.date.localeCompare(a.date)
  );

  const needsRestock =
    item.status === 'in_use' &&
    ((!isCountOnly && remainingDaysByPlan !== null && remainingDaysByPlan <= 7) ||
      (!isCountOnly && baseMetrics.needsRestock) ||
      baseMetrics.expiryStatus === 'expiring_soon' ||
      baseMetrics.expiryStatus === 'expired');

  return {
    itemId: item.id,
    name: item.name,
    plan,
    completedDays,
    activeDays,
    eligibleDays,
    adherencePct,
    currentStreak,
    longestStreak,
    dosesInRange,
    unitsInRange,
    isCountOnly,
    totalCheckInTimes,
    remainingDaysByPlan,
    remainingUnits,
    costPerDayByPlanCents,
    costPerUseCents,
    lastLog: sortedLogs[0] ?? null,
    expiryStatus: baseMetrics.expiryStatus,
    daysUntilExpiry: baseMetrics.daysUntilExpiry,
    needsRestock
  };
}

export interface HeatmapDayCell {
  date: string;
  label: string;
  /** -1: 尚未启用/无计划; 0: 漏服; 1: 部分完成; 2: 全部达标 */
  level: -1 | 0 | 1 | 2;
  completedCount: number;
  targetCount: number;
  takenUnits: number;
}

/** 构建近 N 天打卡热力矩阵（支持「全部每日补剂综合视图」或「单个药品/补剂视图」） */
export function buildSupplementHeatmap(
  items: ConsumableItem[],
  selectedItemId: string | 'all',
  todayStr: string = getLocalDateString(),
  rangeDays = 30
): HeatmapDayCell[] {
  const startDate = addDaysToDateString(todayStr, -(rangeDays - 1));
  const targetItems =
    selectedItemId === 'all'
      ? items.filter((i) => i.status === 'in_use' && resolveHealthPlan(i).scheduleType === 'daily')
      : items.filter((i) => i.id === selectedItemId);

  const cells: HeatmapDayCell[] = [];
  for (let i = 0; i < rangeDays; i += 1) {
    const d = addDaysToDateString(startDate, i);
    const label = d.slice(5);

    if (targetItems.length === 0) {
      cells.push({ date: d, label, level: -1, completedCount: 0, targetCount: 0, takenUnits: 0 });
      continue;
    }

    if (selectedItemId !== 'all') {
      const item = targetItems[0];
      const plan = resolveHealthPlan(item);
      const openStart = item.openedDate && isValidDateString(item.openedDate) ? item.openedDate : item.purchaseDate;
      const prog = getDailyDoseProgress(item, d);
      if (d < openStart && prog.takenTimes === 0) {
        cells.push({ date: d, label, level: -1, completedCount: 0, targetCount: 0, takenUnits: 0 });
      } else if (plan.scheduleType === 'prn') {
        cells.push({
          date: d,
          label,
          level: prog.takenTimes > 0 ? 2 : 0,
          completedCount: prog.takenTimes,
          targetCount: prog.takenTimes,
          takenUnits: prog.takenUnits
        });
      } else {
        const level: 0 | 1 | 2 =
          prog.takenTimes >= prog.targetTimes ? 2 : prog.takenTimes > 0 ? 1 : 0;
        cells.push({
          date: d,
          label,
          level,
          completedCount: prog.takenTimes,
          targetCount: prog.targetTimes,
          takenUnits: prog.takenUnits
        });
      }
      continue;
    }

    // 「全部每日补剂」综合视图：只统计当天已开封的每日计划项
    let eligibleToday = 0;
    let doneToday = 0;
    let partialToday = 0;
    let totalUnits = 0;

    for (const item of targetItems) {
      const openStart = item.openedDate && isValidDateString(item.openedDate) ? item.openedDate : item.purchaseDate;
      const prog = getDailyDoseProgress(item, d);
      totalUnits += prog.takenUnits;
      if (d < openStart && prog.takenTimes === 0) continue;
      eligibleToday += 1;
      if (prog.isDone) doneToday += 1;
      else if (prog.takenTimes > 0) partialToday += 1;
    }

    if (eligibleToday === 0) {
      cells.push({ date: d, label, level: -1, completedCount: 0, targetCount: 0, takenUnits: totalUnits });
    } else {
      const level: 0 | 1 | 2 =
        doneToday >= eligibleToday ? 2 : doneToday > 0 || partialToday > 0 ? 1 : 0;
      cells.push({
        date: d,
        label,
        level,
        completedCount: doneToday,
        targetCount: eligibleToday,
        takenUnits: totalUnits
      });
    }
  }

  return cells;
}

export interface HealthSupplementsOverview {
  dailyTotalCount: number;
  dailyCompletedToday: number;
  dailyRemainingToday: number;
  prnCount: number;
  prnTakenTodayCount: number;
  unopenedCount: number;
  overallAdherence30d: number | null;
  overallStreakDays: number;
  alerts: Array<{
    itemId: string;
    name: string;
    kind: 'expired' | 'expiring_soon' | 'low_stock';
    message: string;
  }>;
}

/** 计算「健康 → 补剂」首页总览 KPI 与预警 */
export function computeHealthSupplementsOverview(
  syncedItems: ConsumableItem[],
  todayStr: string = getLocalDateString()
): HealthSupplementsOverview {
  const activeDaily = syncedItems.filter(
    (i) => i.status === 'in_use' && resolveHealthPlan(i).scheduleType === 'daily'
  );
  const activePrn = syncedItems.filter(
    (i) => i.status === 'in_use' && resolveHealthPlan(i).scheduleType === 'prn'
  );
  const unopenedCount = syncedItems.filter((i) => i.status === 'unopened').length;

  const dailyCompletedToday = activeDaily.filter((i) => getDailyDoseProgress(i, todayStr).isDone).length;
  const prnTakenTodayCount = activePrn.filter((i) => getDailyDoseProgress(i, todayStr).takenTimes > 0).length;

  const heatmap = buildSupplementHeatmap(syncedItems, 'all', todayStr, 30);
  const validCells = heatmap.filter((c) => c.level >= 0);
  const fullDays = validCells.filter((c) => c.level === 2).length;
  const overallAdherence30d =
    validCells.length > 0 ? Math.round((fullDays / validCells.length) * 100) : null;

  // 综合全勤连续天数（解除 30 天热力图截断，按自然日逐日回溯至最早 openStart，上限 3650 天）
  let overallStreakDays = 0;
  if (activeDaily.length > 0) {
    const dailyMeta = activeDaily.map((item) => {
      const plan = resolveHealthPlan(item);
      const openStart = item.openedDate && isValidDateString(item.openedDate) ? item.openedDate : item.purchaseDate;
      const countByDate = new Map<string, number>();
      for (const l of item.usageLogs) {
        countByDate.set(l.date, (countByDate.get(l.date) ?? 0) + 1);
      }
      return { openStart, targetTimes: plan.timesPerDay, countByDate };
    });

    let earliestOpen = todayStr;
    for (const m of dailyMeta) {
      if (m.openStart < earliestOpen) earliestOpen = m.openStart;
    }

    const checkDayFull = (d: string): 'none' | 'full' | 'miss' => {
      let eligible = 0;
      let done = 0;
      for (const m of dailyMeta) {
        const taken = m.countByDate.get(d) ?? 0;
        if (d < m.openStart && taken === 0) continue;
        eligible += 1;
        if (taken >= m.targetTimes) done += 1;
      }
      if (eligible === 0) return 'none';
      return done >= eligible ? 'full' : 'miss';
    };

    const todayStatus = checkDayFull(todayStr);
    let cursor = todayStatus === 'full' ? todayStr : addDaysToDateString(todayStr, -1);
    let steps = 0;
    while (cursor >= earliestOpen && steps < 3650) {
      const status = checkDayFull(cursor);
      if (status !== 'full') break;
      overallStreakDays += 1;
      steps += 1;
      cursor = addDaysToDateString(cursor, -1);
    }
  }

  // 效期 & 余量预警（覆盖在服与未开封囤货）
  const alerts: HealthSupplementsOverview['alerts'] = [];
  for (const item of syncedItems) {
    if (item.status === 'finished') continue;
    const st = computeSupplementItemStats(item, todayStr, 30);
    if (st.expiryStatus === 'expired') {
      alerts.push({
        itemId: item.id,
        name: item.name,
        kind: 'expired',
        message: `${item.name} 已过期（效期 ${item.expiryDate}），请及时清理`
      });
    } else if (st.expiryStatus === 'expiring_soon' && st.daysUntilExpiry !== null) {
      alerts.push({
        itemId: item.id,
        name: item.name,
        kind: 'expiring_soon',
        message: `${item.name} 还有 ${st.daysUntilExpiry} 天到期`
      });
    } else if (
      item.status === 'in_use' &&
      !st.isCountOnly &&
      st.remainingUnits !== null &&
      st.remainingDaysByPlan !== null &&
      st.remainingDaysByPlan <= 7
    ) {
      alerts.push({
        itemId: item.id,
        name: item.name,
        kind: 'low_stock',
        message: `${item.name} 预计仅剩 ${st.remainingDaysByPlan} 天（剩 ${st.remainingUnits}${st.plan.unitName}）`
      });
    }
  }

  return {
    dailyTotalCount: activeDaily.length,
    dailyCompletedToday,
    dailyRemainingToday: Math.max(0, activeDaily.length - dailyCompletedToday),
    prnCount: activePrn.length,
    prnTakenTodayCount,
    unopenedCount,
    overallAdherence30d,
    overallStreakDays,
    alerts
  };
}

// ==================== 数据库读写操作 ====================

/** 补剂 / 用药打卡一次（自动按每次 dosePerTime 扣减消耗品库存，记录精确 HH:mm 时刻） */
export async function checkInSupplement(
  itemId: string,
  options: {
    date?: string;
    time?: string;
    slot?: SupplementTimeSlot;
    doseUnits?: number;
    note?: string;
  } = {},
  targetDb: QingJiDB = db
): Promise<{ item: ConsumableItem; reachedTotalUnits: boolean }> {
  const existing = await targetDb.consumables.get(itemId);
  if (!existing) throw new Error('未找到该补剂或药品记录');
  const plan = resolveHealthPlan(existing);
  const count = Math.max(1, Math.round(options.doseUnits ?? plan.dosePerTime));
  const date = options.date ?? getLocalDateString();
  const time = options.time ?? getLocalTimeString();

  const res = await logConsumableUsage(
    itemId,
    {
      date,
      time,
      slot: options.slot ?? plan.timeSlots[0],
      count,
      note: options.note
    },
    targetDb
  );
  return { item: res.item, reachedTotalUnits: res.reachedTotalUnits };
}

/** 精准删除某一条补剂/药品打卡记录（支持今日及任意历史日期，自动回退库存与联动咖啡因） */
export async function deleteSupplementCheckInLog(
  itemId: string,
  logId: string,
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  return deleteConsumableUsageLog(itemId, logId, targetDb);
}

/** 撤销指定日期最近一次打卡，并准确回退消耗品库存 */
export async function undoSupplementCheckInForDate(
  itemId: string,
  dateStr: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  const existing = await targetDb.consumables.get(itemId);
  if (!existing) throw new Error('记录不存在');

  let removeLogId: string | null = null;
  let bestCreated = -1;
  for (const log of existing.usageLogs) {
    if (log.date === dateStr && log.createdAt >= bestCreated) {
      bestCreated = log.createdAt;
      removeLogId = log.id;
    }
  }
  if (!removeLogId) return existing;

  return deleteConsumableUsageLog(itemId, removeLogId, targetDb);
}

/** 一键完成今日所有剩余的每日计划补剂打卡 */
export async function checkInAllRemainingToday(
  todayStr: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<{ checkedCount: number; reachedItems: Array<{ id: string; name: string }> }> {
  const all = await targetDb.consumables.toArray();
  const activeDaily = all.filter(
    (i) => i.syncToHealth && i.status === 'in_use' && resolveHealthPlan(i).scheduleType === 'daily'
  );

  let checkedCount = 0;
  const reachedItems: Array<{ id: string; name: string }> = [];
  const reachedIds = new Set<string>();
  const nowTime = getLocalTimeString();

  for (const item of activeDaily) {
    const plan = resolveHealthPlan(item);
    const prog = getDailyDoseProgress(item, todayStr);
    const remainingTimes = Math.max(0, prog.targetTimes - prog.takenTimes);
    for (let k = 0; k < remainingTimes; k += 1) {
      const slot = plan.timeSlots[prog.takenTimes + k] ?? plan.timeSlots[0];
      const { reachedTotalUnits } = await checkInSupplement(
        item.id,
        { date: todayStr, time: nowTime, slot },
        targetDb
      );
      checkedCount += 1;
      if (reachedTotalUnits && !reachedIds.has(item.id)) {
        reachedIds.add(item.id);
        reachedItems.push({ id: item.id, name: item.name });
      }
    }
  }
  return { checkedCount, reachedItems };
}

/** 一键批量把已有消耗品勾选同步到「健康 → 补剂/药箱」 */
export async function batchSyncConsumablesToHealth(
  itemsConfig: Array<{
    id: string;
    scheduleType?: SupplementScheduleType;
    timesPerDay?: number;
    dosePerTime?: number;
    unitName?: string;
    timeSlots?: SupplementTimeSlot[];
  }>,
  targetDb: QingJiDB = db
): Promise<number> {
  if (itemsConfig.length === 0) return 0;
  let updated = 0;
  const now = Date.now();

  await targetDb.transaction('rw', [targetDb.consumables], async () => {
    for (const cfg of itemsConfig) {
      const existing = await targetDb.consumables.get(cfg.id);
      if (!existing) continue;
      const basePlan = resolveHealthPlan(existing);
      const nextPlan: ConsumableHealthPlan = {
        scheduleType: cfg.scheduleType ?? basePlan.scheduleType,
        timesPerDay: cfg.timesPerDay ?? basePlan.timesPerDay,
        dosePerTime: cfg.dosePerTime ?? basePlan.dosePerTime,
        unitName: cfg.unitName?.trim() || basePlan.unitName,
        timeSlots: cfg.timeSlots && cfg.timeSlots.length > 0 ? cfg.timeSlots : basePlan.timeSlots
      };
      await targetDb.consumables.put({
        ...existing,
        syncToHealth: true,
        healthPlan: nextPlan,
        updatedAt: now
      });
      updated += 1;
    }
  });

  return updated;
}

/** 移出健康同步（保留消耗品原记录与历史账单，不删除数据） */
export async function unsyncConsumableFromHealth(
  itemId: string,
  targetDb: QingJiDB = db
): Promise<void> {
  const existing = await targetDb.consumables.get(itemId);
  if (!existing) return;
  await targetDb.consumables.put({
    ...existing,
    syncToHealth: false,
    updatedAt: Date.now()
  });
}

export function formatScheduleBadge(plan: ConsumableHealthPlan): string {
  if (plan.scheduleType === 'prn') {
    return `按需 · 每次 ${plan.dosePerTime}${plan.unitName}`;
  }
  const slotText = plan.timeSlots
    .filter((s) => s !== 'any')
    .map((s) => SUPPLEMENT_TIME_SLOT_META[s].shortLabel)
    .join('/');
  const freqText = plan.timesPerDay === 1 ? '每日1次' : `每日${plan.timesPerDay}次`;
  return `${freqText} × ${plan.dosePerTime}${plan.unitName}${slotText ? ` · ${slotText}` : ''}`;
}

export function createDefaultPlanForCategory(categoryLabel: string, name = ''): ConsumableHealthPlan {
  const isCountOnly = isLikelyCountOnlyMedicine(name);
  const isMed =
    categoryLabel === '药品医疗' ||
    isCountOnly ||
    /布洛芬|止痛|退烧|感冒|消炎|过敏|氯雷他定|创可贴|喷雾|肠胃|褪黑素/.test(name);
  const unitName = /喷/.test(name)
    ? '喷'
    : /滴|眼药水/.test(name)
      ? '滴'
      : isCountOnly
        ? '次'
        : /片/.test(name)
          ? '片'
          : '粒';
  return {
    scheduleType: isMed ? 'prn' : 'daily',
    timesPerDay: 1,
    dosePerTime: 1,
    unitName,
    timeSlots: isMed ? ['any'] : ['morning']
  };
}

export function makeUsageLogPreviewId(): string {
  return generateId('use');
}
