import { describe, expect, it } from 'vitest';
import type { DrinkLog, SleepRecord } from '../types';
import { buildSleepTimestamps } from './sleepService';
import { buildConsumedTimestamp } from './drinkService';
import {
  buildCaffeineSleepPairs,
  computeClearanceHoursForDose,
  computeDoseTierGroups,
  computeDrinkCutoffTimetable,
  computeLinearRegression,
  estimatePersonalToleranceLine,
  twoTailedTTestPValue
} from './toleranceService';

function makeSleep(
  date: string,
  fallAsleepTime: string,
  wakeUpTime: string,
  opts: Partial<SleepRecord> = {}
): SleepRecord {
  const { fallAsleepAt, wakeUpAt } = buildSleepTimestamps(date, fallAsleepTime, wakeUpTime);
  const totalSleepMinutes = opts.totalSleepMinutes ?? 420;
  const deepPct = opts.deepPct ?? 24;
  const remPct = opts.remPct ?? 18;
  const lightPct = 100 - deepPct - remPct;
  return {
    id: `s_${date}`,
    date,
    fallAsleepTime,
    wakeUpTime,
    fallAsleepAt,
    wakeUpAt,
    totalSleepMinutes,
    deepPct,
    lightPct,
    remPct,
    deepMinutes: Math.round((totalSleepMinutes * deepPct) / 100),
    lightMinutes: Math.round((totalSleepMinutes * lightPct) / 100),
    remMinutes: Math.round((totalSleepMinutes * remPct) / 100),
    awakeCount: opts.awakeCount ?? 0,
    deepContinuity: opts.deepContinuity ?? 78,
    sleepScore: opts.sleepScore ?? 85,
    minHr: opts.minHr ?? 50,
    maxHr: opts.maxHr ?? 74,
    avgHr: opts.avgHr ?? 57,
    deepSleepAvgHr: opts.deepSleepAvgHr ?? 54,
    first2hAvgHr: opts.first2hAvgHr ?? 57,
    hrCurveType: opts.hrCurveType ?? 'hammock',
    confounders: opts.confounders,
    source: 'huawei_img2',
    note: '',
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
}

function makeDrink(date: string, time: string, caffeineMg: number): DrinkLog {
  return {
    id: `d_${date}_${time}_${caffeineMg}`,
    name: '测试咖啡',
    category: 'coffee',
    date,
    time,
    consumedAt: buildConsumedTimestamp(date, time),
    caffeineMg,
    volumeMl: 450,
    priceCents: 990,
    note: '',
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
}

describe('toleranceService N-of-1 biostatistics & caffeine tolerance engine', () => {
  it('computes exact two-tailed Student-t p-values matching reference tables', () => {
    // df = 10, t = 2.2281 -> two-tailed p ≈ 0.050
    const p05 = twoTailedTTestPValue(2.2281, 10);
    expect(p05).toBeGreaterThan(0.049);
    expect(p05).toBeLessThan(0.051);

    // df = 10, t = 3.1693 -> two-tailed p ≈ 0.010
    const p01 = twoTailedTTestPValue(3.1693, 10);
    expect(p01).toBeGreaterThan(0.0095);
    expect(p01).toBeLessThan(0.0105);
  });

  it('computes OLS regression, Pearson r, R^2 and detects strong negative correlation', () => {
    const pts = [
      { x: 0, y: 28 },
      { x: 20, y: 26 },
      { x: 45, y: 24 },
      { x: 75, y: 20 },
      { x: 100, y: 17 },
      { x: 130, y: 14 }
    ];
    const reg = computeLinearRegression(pts);
    expect(reg.n).toBe(6);
    expect(reg.r).toBeLessThan(-0.98);
    expect(reg.r2).toBeGreaterThan(0.96);
    expect(reg.pValue).not.toBeNull();
    expect(reg.pValue!).toBeLessThan(0.001);
    expect(reg.significance).toBe('***');
  });

  it('pairs sleep with bedtime caffeine, groups dose tiers, estimates personal tolerance line and drink cutoffs', () => {
    // 构造 8 晚清晰剂量-反应样本：<= 60mg 睡得极好，>= 85mg 深睡下降 + 最低心率升高 + 缓降斜坡
    const sleeps: SleepRecord[] = [
      makeSleep('2026-10-01', '01:00', '08:00', { deepPct: 27, minHr: 49, awakeCount: 0, sleepScore: 88, hrCurveType: 'hammock' }),
      makeSleep('2026-10-02', '01:00', '08:00', { deepPct: 26, minHr: 50, awakeCount: 0, sleepScore: 87, hrCurveType: 'hammock' }),
      makeSleep('2026-10-03', '01:00', '08:00', { deepPct: 25, minHr: 50, awakeCount: 0, sleepScore: 86, hrCurveType: 'hammock' }),
      makeSleep('2026-10-04', '01:00', '08:00', { deepPct: 24, minHr: 51, awakeCount: 1, sleepScore: 84, hrCurveType: 'hammock' }),
      makeSleep('2026-10-05', '01:00', '08:00', { deepPct: 17, minHr: 54, awakeCount: 2, sleepScore: 74, hrCurveType: 'downward_slope' }),
      makeSleep('2026-10-06', '01:00', '08:00', { deepPct: 15, minHr: 55, awakeCount: 2, sleepScore: 72, hrCurveType: 'downward_slope' }),
      makeSleep('2026-10-07', '01:00', '08:00', { deepPct: 14, minHr: 56, awakeCount: 3, sleepScore: 68, hrCurveType: 'elevated' }),
      // 第 8 晚标了干扰因子（饮酒），应被干净样本排除
      makeSleep('2026-10-08', '01:00', '08:00', { deepPct: 12, minHr: 59, awakeCount: 3, sleepScore: 65, confounders: ['alcohol'] })
    ];

    const drinks: DrinkLog[] = [
      // 10-01 无咖啡因 (0mg)
      // 10-02 中午 12:00 50mg 可乐 -> 01:00 约 8mg
      makeDrink('2026-10-01', '12:00', 50),
      // 10-03 16:00 100mg -> 01:00 约 29mg
      makeDrink('2026-10-02', '16:00', 100),
      // 10-04 18:00 140mg -> 01:00 约 53mg
      makeDrink('2026-10-03', '18:00', 140),
      // 10-05 20:00 180mg -> 01:00 约 90mg
      makeDrink('2026-10-04', '20:00', 180),
      // 10-06 21:00 200mg -> 01:00 约 115mg
      makeDrink('2026-10-05', '21:00', 200),
      // 10-07 22:00 240mg -> 01:00 约 158mg
      makeDrink('2026-10-06', '22:00', 240)
    ];

    const pairs = buildCaffeineSleepPairs(sleeps, drinks, 5.0);
    expect(pairs).toHaveLength(8);
    expect(pairs[0].bedtimeCaffeineMg).toBe(0);
    expect(pairs[4].bedtimeCaffeineMg).toBeGreaterThan(80);
    expect(pairs[7].hasConfounder).toBe(true);

    const tiers = computeDoseTierGroups(pairs.filter((p) => !p.hasConfounder));
    expect(tiers[0].n).toBe(3); // <30mg
    expect(tiers[1].n).toBe(1); // 30-80mg
    expect(tiers[2].n).toBe(3); // >=80mg
    expect(tiers[0].deepMean!).toBeGreaterThan(tiers[2].deepMean!);
    expect(tiers[2].minHrMean!).toBeGreaterThan(tiers[0].minHrMean!);

    const est = estimatePersonalToleranceLine({
      allSleepRecords: sleeps,
      pairs,
      currentThresholdMg: 50,
      fallbackBedtime: '01:00'
    });
    expect(est.confidence).toBe('preliminary');
    expect(est.cleanN).toBe(7);
    expect(est.estimatedToleranceMg).toBeGreaterThanOrEqual(50);
    expect(est.estimatedToleranceMg).toBeLessThanOrEqual(85);
    expect(est.dominantSignal).not.toBeNull();
    expect(Math.abs(est.dominantSignal!.r)).toBeGreaterThan(0.85);

    // Bateman 清除时间与最晚饮用时刻表
    const hrs180To50 = computeClearanceHoursForDose(180, 50, 5.0);
    // 180mg 降至 50mg，半衰期 5h 约需 9.2~9.6 小时
    expect(hrs180To50).toBeGreaterThan(8.5);
    expect(hrs180To50).toBeLessThan(10.5);

    const timetable = computeDrinkCutoffTimetable({
      drinkLogs: drinks,
      toleranceMg: 60,
      bedtime: '01:00',
      halfLifeHours: 5.0
    });
    expect(timetable.length).toBeGreaterThanOrEqual(4);
    const cokeZero = timetable.find((t) => t.name.includes('无糖可口可乐'));
    expect(cokeZero?.safeAnytime).toBe(true); // 50mg 峰值 < 60mg 阈值
  });

  it('最晚安全截断时刻表默认 6 个锚点全部命中 DRINK_PRESETS，且 thresholdMg=0 不反转成睡前也可', () => {
    // 1. 无历史饮品时，默认 6 个锚点必须全部命中（包含东方树叶、霸王茶姬伯牙绝弦、瑞幸冰美式等）
    const defaultTable = computeDrinkCutoffTimetable({
      drinkLogs: [],
      toleranceMg: 50,
      bedtime: '01:00',
      halfLifeHours: 5.0
    });
    expect(defaultTable).toHaveLength(6);
    expect(defaultTable.some((t) => t.name.includes('东方树叶'))).toBe(true);
    expect(defaultTable.some((t) => t.name.includes('伯牙绝弦'))).toBe(true);
    expect(defaultTable.some((t) => t.name.includes('瑞幸 冰美式'))).toBe(true);

    // 2. thresholdMg === 0（最严格安睡线）按 1mg 终点计算，绝不返回 0 导致 safeAnytime=true
    const hrsZeroThresh = computeClearanceHoursForDose(100, 0, 5.0);
    expect(hrsZeroThresh).toBeGreaterThan(20);

    const strictTable = computeDrinkCutoffTimetable({
      drinkLogs: [],
      toleranceMg: 0,
      bedtime: '01:00',
      halfLifeHours: 5.0
    });
    expect(strictTable.every((item) => !item.safeAnytime && item.hoursNeeded > 0)).toBe(true);
  });
});
