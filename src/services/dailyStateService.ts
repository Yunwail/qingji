import { db, type QingJiDB } from '../db/database';
import type {
  CareRoutineItem,
  ConsumableItem,
  DailyCheckIn,
  DrinkLog,
  SleepRecord,
  Transaction
} from '../types';
import { addDaysToDateString, daysBetween, getLocalDateString, isValidDateString } from '../utils/date';
import { resolveDrinkHealthInfo } from './drinkService';
import { getEffectiveExpenseCents } from './statsService';

export const MIN_GROUP_SAMPLE = 3;

export const DAILY_STATE_QUICK_TAGS = ['实验顺', '论文顺', '熬夜', '约会', '疲惫', '运动'] as const;

export interface UpsertDailyCheckInInput {
  date?: string;
  energyScore: number;
  moodScore: number;
  tags?: string[];
  note?: string;
}

function assertScore1To5(val: number, label: string): 1 | 2 | 3 | 4 | 5 {
  if (!Number.isInteger(val) || val < 1 || val > 5) {
    throw new Error(`${label}必须是 1 到 5 之间的整数`);
  }
  return val as 1 | 2 | 3 | 4 | 5;
}

export async function upsertDailyCheckIn(
  input: UpsertDailyCheckInInput,
  targetDb: QingJiDB = db
): Promise<DailyCheckIn> {
  const date = (input.date ?? getLocalDateString()).trim();
  if (!isValidDateString(date)) {
    throw new Error(`日期格式无效: ${date}`);
  }
  const energyScore = assertScore1To5(input.energyScore, '精力评分');
  const moodScore = assertScore1To5(input.moodScore, '心情评分');

  const seen = new Set<string>();
  const cleanedTags: string[] = [];
  for (const raw of input.tags ?? []) {
    const t = raw.trim().replace(/^#+/, '').trim().slice(0, 12);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    cleanedTags.push(t);
    if (cleanedTags.length >= 4) break;
  }

  const cleanedNote = (input.note ?? '').trim().slice(0, 80);
  const record: DailyCheckIn = {
    date,
    energyScore,
    moodScore,
    tags: cleanedTags.length > 0 ? cleanedTags : undefined,
    note: cleanedNote || undefined,
    updatedAt: Date.now()
  };

  await targetDb.dailyCheckIns.put(record);
  return record;
}

export async function deleteDailyCheckIn(date: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.dailyCheckIns.delete(date);
}

// ==================== 无负罪感 30 天习惯达成率 ====================

export type HabitDotStatus = 'hit' | 'miss' | 'empty';

export interface HabitDailyDot {
  date: string;
  status: HabitDotStatus;
}

export interface GuiltFreeHabitItem {
  id: 'early_sleep' | 'sugar_control' | 'care_on_schedule';
  label: string;
  subtitle: string;
  metDays: number;
  validDays: number;
  ratePercent: number | null;
  dailyDots: HabitDailyDot[];
}

export interface GuiltFreeHabitSummary {
  windowDays: number;
  startDate: string;
  endDate: string;
  habits: GuiltFreeHabitItem[];
}

/** 将 HH:mm 映射到以 18:00 为起点的连续夜间分钟轴（18:00=0, 23:30=330, 00:30=390, 05:00=660） */
function toNightClockOffsetMinutes(hhmm: string): number | null {
  const parts = hhmm.trim().split(':');
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  const raw = h * 60 + m;
  return raw >= 18 * 60 ? raw - 18 * 60 : raw + 6 * 60;
}

export function computeGuiltFreeHabitSummary(input: {
  sleepRecords: SleepRecord[];
  drinkLogs: DrinkLog[];
  careRoutines: CareRoutineItem[];
  consumables?: ConsumableItem[];
  todayStr?: string;
  targetBedtime?: string;
  windowDays?: number;
}): GuiltFreeHabitSummary {
  const todayStr = input.todayStr ?? getLocalDateString();
  const windowDays = Math.max(7, Math.min(90, Math.round(input.windowDays ?? 30)));
  const startDate = addDaysToDateString(todayStr, -(windowDays - 1));
  const targetBedtime = input.targetBedtime ?? '23:30';
  const targetOffset = toNightClockOffsetMinutes(targetBedtime) ?? 330;

  const dates: string[] = [];
  for (let i = 0; i < windowDays; i += 1) {
    dates.push(addDaysToDateString(startDate, i));
  }

  // 1. 早睡达标（仅按有睡眠记录的天数计算分母，不惩罚漏记）
  const sleepByDate = new Map<string, SleepRecord>();
  for (const rec of input.sleepRecords) {
    if (rec.date >= startDate && rec.date <= todayStr) {
      sleepByDate.set(rec.date, rec);
    }
  }
  let earlySleepMet = 0;
  let earlySleepValid = 0;
  const earlySleepDots: HabitDailyDot[] = dates.map((d) => {
    const rec = sleepByDate.get(d);
    if (!rec) return { date: d, status: 'empty' };
    const fallOffset = toNightClockOffsetMinutes(rec.fallAsleepTime);
    if (fallOffset === null) return { date: d, status: 'empty' };
    earlySleepValid += 1;
    if (fallOffset <= targetOffset) {
      earlySleepMet += 1;
      return { date: d, status: 'hit' };
    }
    return { date: d, status: 'miss' };
  });

  // 2. 控糖日（窗口内从最早一条饮品记录日期 earliestDrinkDate 起统计，避免刚记 1 杯出现 29/30 天虚高）
  const windowDrinks = input.drinkLogs.filter((l) => l.date >= startDate && l.date <= todayStr);
  const redDrinkDates = new Set<string>();
  for (const log of windowDrinks) {
    if (resolveDrinkHealthInfo(log).healthTier === 'unhealthy') {
      redDrinkDates.add(log.date);
    }
  }
  let earliestDrinkDate: string | null = null;
  for (const log of input.drinkLogs) {
    if (!isValidDateString(log.date)) continue;
    if (!earliestDrinkDate || log.date < earliestDrinkDate) {
      earliestDrinkDate = log.date;
    }
  }
  let sugarMet = 0;
  let sugarValid = 0;
  const sugarDots: HabitDailyDot[] = dates.map((d) => {
    if (!earliestDrinkDate || d < earliestDrinkDate) {
      return { date: d, status: 'empty' };
    }
    sugarValid += 1;
    if (redDrinkDates.has(d)) return { date: d, status: 'miss' };
    sugarMet += 1;
    return { date: d, status: 'hit' };
  });

  // 3. 补剂 / 洗护按期（基于活跃洗护项周期状态 + 在用每日补剂打卡记录，无断签惩罚）
  const activeCare = input.careRoutines.filter((c) => !c.isArchived && c.logs.length > 0);
  const dailySupps = (input.consumables ?? []).filter(
    (c) => c.syncToHealth && c.status === 'in_use' && c.healthPlan?.scheduleType !== 'prn'
  );

  // 为每个活跃洗护项整理升序打卡日期，用于判定某天 d 是否处于按期状态
  const careDatesByItem = activeCare.map((c) => ({
    intervalDays: c.intervalDays,
    sortedDates: Array.from(new Set(c.logs.map((l) => l.date))).sort()
  }));
  const suppDates = new Set<string>();
  for (const s of dailySupps) {
    for (const l of s.usageLogs) {
      if (l.date >= startDate && l.date <= todayStr) {
        suppDates.add(l.date);
      }
    }
  }

  let careMet = 0;
  let careValid = 0;
  const careDots: HabitDailyDot[] = dates.map((d) => {
    let checkedCareCount = 0;
    let onScheduleCareCount = 0;
    for (const item of careDatesByItem) {
      // 找到 <= d 的最近一次打卡日
      let latestOnOrBefore: string | null = null;
      for (const logDate of item.sortedDates) {
        if (logDate <= d) latestOnOrBefore = logDate;
        else break;
      }
      if (!latestOnOrBefore) continue;
      checkedCareCount += 1;
      if (daysBetween(latestOnOrBefore, d) <= item.intervalDays) {
        onScheduleCareCount += 1;
      }
    }

    const hasSuppCheckToday = suppDates.has(d);
    if (checkedCareCount === 0 && !hasSuppCheckToday) {
      return { date: d, status: 'empty' };
    }
    careValid += 1;
    const isHit =
      checkedCareCount > 0 ? onScheduleCareCount === checkedCareCount : hasSuppCheckToday;
    if (isHit) {
      careMet += 1;
      return { date: d, status: 'hit' };
    }
    return { date: d, status: 'miss' };
  });

  const calcPct = (met: number, valid: number): number | null =>
    valid > 0 ? Math.round((met / valid) * 100) : null;

  return {
    windowDays,
    startDate,
    endDate: todayStr,
    habits: [
      {
        id: 'early_sleep',
        label: '早睡达标',
        subtitle: `入睡 ≤ ${targetBedtime}（按已录睡眠日统计）`,
        metDays: earlySleepMet,
        validDays: earlySleepValid,
        ratePercent: calcPct(earlySleepMet, earlySleepValid),
        dailyDots: earlySleepDots
      },
      {
        id: 'sugar_control',
        label: '控糖日',
        subtitle: '当日未摄入红灯高糖饮品',
        metDays: sugarMet,
        validDays: sugarValid,
        ratePercent: calcPct(sugarMet, sugarValid),
        dailyDots: sugarDots
      },
      {
        id: 'care_on_schedule',
        label: '补剂 / 洗护按期',
        subtitle: '洗护周期未超期或按期完成打卡',
        metDays: careMet,
        validDays: careValid,
        ratePercent: calcPct(careMet, careValid),
        dailyDots: careDots
      }
    ]
  };
}

// ==================== 双变量对照组洞察（N-of-1） ====================

export interface ComparisonMetricResult {
  key: string;
  label: string;
  unit: string;
  isMoney?: boolean;
  nWith: number;
  nWithout: number;
  meanWith: number | null;
  meanWithout: number | null;
  delta: number | null;
  sufficient: boolean;
  insufficientSample: boolean;
  neededDays: number;
}

export interface CrossDomainComparisonGroup {
  id: 'late_caffeine' | 'sleep_7h' | 'red_drink';
  title: string;
  withLabel: string;
  withoutLabel: string;
  metrics: ComparisonMetricResult[];
}

export interface CrossDomainComparisonsSummary {
  windowDays: number;
  minGroupSample: number;
  groups: CrossDomainComparisonGroup[];
}

function buildMetricComparison(params: {
  key: string;
  label: string;
  unit: string;
  isMoney?: boolean;
  withValues: number[];
  withoutValues: number[];
  decimals?: number;
}): ComparisonMetricResult {
  const nWith = params.withValues.length;
  const nWithout = params.withoutValues.length;
  const sufficient = nWith >= MIN_GROUP_SAMPLE && nWithout >= MIN_GROUP_SAMPLE;
  const neededDays =
    Math.max(0, MIN_GROUP_SAMPLE - nWith) + Math.max(0, MIN_GROUP_SAMPLE - nWithout);

  if (!sufficient) {
    return {
      key: params.key,
      label: params.label,
      unit: params.unit,
      isMoney: params.isMoney,
      nWith,
      nWithout,
      meanWith: null,
      meanWithout: null,
      delta: null,
      sufficient: false,
      insufficientSample: true,
      neededDays
    };
  }

  const avg = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const rawWith = avg(params.withValues);
  const rawWithout = avg(params.withoutValues);
  const decimals = params.isMoney ? 0 : (params.decimals ?? 2);
  const factor = Math.pow(10, decimals);
  const meanWith = Math.round(rawWith * factor) / factor;
  const meanWithout = Math.round(rawWithout * factor) / factor;
  const delta = Math.round((rawWith - rawWithout) * factor) / factor;

  return {
    key: params.key,
    label: params.label,
    unit: params.unit,
    isMoney: params.isMoney,
    nWith,
    nWithout,
    meanWith,
    meanWithout,
    delta,
    sufficient: true,
    insufficientSample: false,
    neededDays: 0
  };
}

function isAfter14Clock(timeStr: string): boolean {
  const [hhRaw, mmRaw] = timeStr.split(':');
  const hh = Number(hhRaw);
  const mm = Number(mmRaw) || 0;
  if (!Number.isFinite(hh)) return false;
  return hh * 60 + mm >= 14 * 60;
}

const SNACK_DRINK_CATEGORY_IDS = new Set(['cat_s_fun_snack', 'cat_s_fun_drink']);

export function computeCrossDomainComparisons(input: {
  dailyCheckIns: DailyCheckIn[];
  sleepRecords: SleepRecord[];
  drinkLogs: DrinkLog[];
  transactions: Transaction[];
  todayStr?: string;
  windowDays?: number;
}): CrossDomainComparisonsSummary {
  const todayStr = input.todayStr ?? getLocalDateString();
  const windowDays = Math.max(14, Math.min(365, Math.round(input.windowDays ?? 90)));
  const startDate = addDaysToDateString(todayStr, -(windowDays - 1));

  const checkInByDate = new Map<string, DailyCheckIn>();
  for (const ci of input.dailyCheckIns) {
    if (ci.date >= startDate && ci.date <= todayStr) {
      checkInByDate.set(ci.date, ci);
    }
  }

  const sleepByDate = new Map<string, SleepRecord>();
  for (const sl of input.sleepRecords) {
    if (sl.date >= startDate && sl.date <= todayStr) {
      sleepByDate.set(sl.date, sl);
    }
  }

  const lateCaffeineDates = new Set<string>();
  const redDrinkDates = new Set<string>();
  const drinkStartDate = addDaysToDateString(startDate, -1);
  for (const log of input.drinkLogs) {
    if (log.date < drinkStartDate || log.date > todayStr) continue;
    if (log.caffeineMg > 0 && isAfter14Clock(log.time)) {
      lateCaffeineDates.add(log.date);
    }
    if (resolveDrinkHealthInfo(log).healthTier === 'unhealthy') {
      redDrinkDates.add(log.date);
    }
  }

  const snackDrinkSpendByDate = new Map<string, number>();
  for (const tx of input.transactions) {
    if (tx.date < startDate || tx.date > todayStr) continue;
    if (!tx.categoryId || !SNACK_DRINK_CATEGORY_IDS.has(tx.categoryId)) continue;
    const eff = getEffectiveExpenseCents(tx);
    if (eff !== 0) {
      snackDrinkSpendByDate.set(tx.date, (snackDrinkSpendByDate.get(tx.date) ?? 0) + eff);
    }
  }

  // ---------- 对照组 1：14:00 后摄入咖啡因 vs 未摄入 -> 当晚睡眠(h) & 次日精力(1-5) ----------
  // 注意：华为睡眠记录的 date 是醒来日（即前一天 D 晚上的睡眠存在 D+1 的 sleep.date 上）
  const caffSleepWith: number[] = [];
  const caffSleepWithout: number[] = [];
  for (const [wakeDate, sl] of sleepByDate.entries()) {
    const prevDay = addDaysToDateString(wakeDate, -1);
    const hours = sl.totalSleepMinutes / 60;
    if (lateCaffeineDates.has(prevDay)) caffSleepWith.push(hours);
    else caffSleepWithout.push(hours);
  }

  const caffEnergyWith: number[] = [];
  const caffEnergyWithout: number[] = [];
  for (const [checkDate, ci] of checkInByDate.entries()) {
    const prevDay = addDaysToDateString(checkDate, -1);
    if (lateCaffeineDates.has(prevDay)) caffEnergyWith.push(ci.energyScore);
    else caffEnergyWithout.push(ci.energyScore);
  }

  // ---------- 对照组 2：睡眠 >= 7h vs < 7h -> 当日精力/心情均分 & 当日零食奶茶消费均额 ----------
  const sleepStateWith: number[] = [];
  const sleepStateWithout: number[] = [];
  const sleepSpendWith: number[] = [];
  const sleepSpendWithout: number[] = [];
  for (const [d, sl] of sleepByDate.entries()) {
    const isGoodSleep = sl.totalSleepMinutes >= 420;
    const ci = checkInByDate.get(d);
    if (ci) {
      const composite = (ci.energyScore + ci.moodScore) / 2;
      if (isGoodSleep) sleepStateWith.push(composite);
      else sleepStateWithout.push(composite);
    }
    const spend = Math.max(0, snackDrinkSpendByDate.get(d) ?? 0);
    if (isGoodSleep) sleepSpendWith.push(spend);
    else sleepSpendWithout.push(spend);
  }

  // ---------- 对照组 3：红灯饮品日 vs 控糖日 -> 当日心情均分 & 当晚睡眠(h) ----------
  const redMoodWith: number[] = [];
  const redMoodWithout: number[] = [];
  for (const [d, ci] of checkInByDate.entries()) {
    if (redDrinkDates.has(d)) redMoodWith.push(ci.moodScore);
    else redMoodWithout.push(ci.moodScore);
  }

  const redSleepWith: number[] = [];
  const redSleepWithout: number[] = [];
  for (const [wakeDate, sl] of sleepByDate.entries()) {
    const prevDay = addDaysToDateString(wakeDate, -1);
    const hours = sl.totalSleepMinutes / 60;
    if (redDrinkDates.has(prevDay)) redSleepWith.push(hours);
    else redSleepWithout.push(hours);
  }

  return {
    windowDays,
    minGroupSample: MIN_GROUP_SAMPLE,
    groups: [
      {
        id: 'late_caffeine',
        title: '14:00 后摄入咖啡因 vs 未摄入',
        withLabel: '14点后有咖啡因',
        withoutLabel: '14点后未摄入',
        metrics: [
          buildMetricComparison({
            key: 'sleep_hours',
            label: '当晚睡眠时长',
            unit: 'h',
            withValues: caffSleepWith,
            withoutValues: caffSleepWithout,
            decimals: 2
          }),
          buildMetricComparison({
            key: 'next_energy',
            label: '次日精力均分',
            unit: '分',
            withValues: caffEnergyWith,
            withoutValues: caffEnergyWithout,
            decimals: 2
          })
        ]
      },
      {
        id: 'sleep_7h',
        title: '睡眠 ≥ 7h vs < 7h',
        withLabel: '睡足 ≥ 7h',
        withoutLabel: '不足 7h',
        metrics: [
          buildMetricComparison({
            key: 'state_score',
            label: '当日精力/心情均分',
            unit: '分',
            withValues: sleepStateWith,
            withoutValues: sleepStateWithout,
            decimals: 2
          }),
          buildMetricComparison({
            key: 'snack_drink_spend',
            label: '当日零食+奶茶咖啡均额',
            unit: '元',
            isMoney: true,
            withValues: sleepSpendWith,
            withoutValues: sleepSpendWithout
          })
        ]
      },
      {
        id: 'red_drink',
        title: '红灯高糖饮品日 vs 控糖日',
        withLabel: '红灯饮品日',
        withoutLabel: '控糖日',
        metrics: [
          buildMetricComparison({
            key: 'same_day_mood',
            label: '当日心情均分',
            unit: '分',
            withValues: redMoodWith,
            withoutValues: redMoodWithout,
            decimals: 2
          }),
          buildMetricComparison({
            key: 'night_sleep_hours',
            label: '当晚睡眠时长',
            unit: 'h',
            withValues: redSleepWith,
            withoutValues: redSleepWithout,
            decimals: 2
          })
        ]
      }
    ]
  };
}

export interface DailyStateTrendPoint {
  date: string;
  label: string;
  energyScore: number | null;
  moodScore: number | null;
  sleepHours: number | null;
}

export function buildDailyStateTrendSeries(input: {
  dailyCheckIns: DailyCheckIn[];
  sleepRecords: SleepRecord[];
  todayStr?: string;
  days?: 14 | 30;
}): DailyStateTrendPoint[] {
  const todayStr = input.todayStr ?? getLocalDateString();
  const days = input.days ?? 14;
  const startDate = addDaysToDateString(todayStr, -(days - 1));

  const ciMap = new Map(input.dailyCheckIns.map((c) => [c.date, c]));
  const slMap = new Map(input.sleepRecords.map((s) => [s.date, s]));

  const points: DailyStateTrendPoint[] = [];
  for (let i = 0; i < days; i += 1) {
    const d = addDaysToDateString(startDate, i);
    const ci = ciMap.get(d);
    const sl = slMap.get(d);
    points.push({
      date: d,
      label: d.slice(5),
      energyScore: ci ? ci.energyScore : null,
      moodScore: ci ? ci.moodScore : null,
      sleepHours: sl ? Math.round((sl.totalSleepMinutes / 60) * 10) / 10 : null
    });
  }
  return points;
}
