import type { DrinkLog, HRCurveType, SleepRecord } from '../types';
import {
  CAFFEINE_KA_PER_HOUR,
  computeSingleDoseCaffeineMg,
  computeTotalCaffeineAt,
  DRINK_PRESETS,
  getFrequentQuickPresets
} from './drinkService';
import { computePersonalHrBaseline } from './sleepService';
import { formatMinutesAsClock } from '../utils/huaweiSleepDigitizer';

export type ToleranceMetricKey =
  | 'deepPct'
  | 'minHr'
  | 'deepSleepAvgHr'
  | 'first2hAvgHr'
  | 'awakeCount'
  | 'sleepScore'
  | 'totalSleepHours';

export interface ToleranceMetricMeta {
  key: ToleranceMetricKey;
  label: string;
  shortLabel: string;
  unit: string;
  /** 咖啡因不利影响的方向：'higher_bad'（如心率/清醒次数）或 'lower_bad'（如深睡/时长/评分） */
  badDirection: 'higher_bad' | 'lower_bad';
  color: string;
}

export const TOLERANCE_METRICS: ToleranceMetricMeta[] = [
  {
    key: 'deepPct',
    label: '深睡占比',
    shortLabel: '深睡%',
    unit: '%',
    badDirection: 'lower_bad',
    color: '#3C5488'
  },
  {
    key: 'minHr',
    label: '夜间最低心率',
    shortLabel: '最低HR',
    unit: 'bpm',
    badDirection: 'higher_bad',
    color: '#E64B35'
  },
  {
    key: 'deepSleepAvgHr',
    label: '深睡均心率',
    shortLabel: '深睡HR',
    unit: 'bpm',
    badDirection: 'higher_bad',
    color: '#DC0000'
  },
  {
    key: 'first2hAvgHr',
    label: '入睡前2h心率',
    shortLabel: '前2h HR',
    unit: 'bpm',
    badDirection: 'higher_bad',
    color: '#F39B7F'
  },
  {
    key: 'awakeCount',
    label: '夜间清醒次数',
    shortLabel: '清醒次',
    unit: '次',
    badDirection: 'higher_bad',
    color: '#8491B4'
  },
  {
    key: 'sleepScore',
    label: '睡眠综合评分',
    shortLabel: '评分',
    unit: '分',
    badDirection: 'lower_bad',
    color: '#00A087'
  },
  {
    key: 'totalSleepHours',
    label: '夜间睡眠时长',
    shortLabel: '时长',
    unit: 'h',
    badDirection: 'lower_bad',
    color: '#4DBBD5'
  }
];

export interface CaffeineSleepPair {
  sleepId: string;
  date: string;
  fallAsleepTime: string;
  wakeUpTime: string;
  /** 实际入睡瞬间的体内咖啡因残余量（mg） */
  bedtimeCaffeineMg: number;
  /** 入睡前 24 小时内累计摄入咖啡因（mg） */
  prior24hIntakeMg: number;
  /** 最后一杯含咖啡因饮品距离实际入睡的小时数（无摄入为 null） */
  lastDrinkHoursBeforeSleep: number | null;
  hasConfounder: boolean;
  hrCurveType?: HRCurveType;
  totalSleepHours: number;
  deepPct: number;
  lightPct: number;
  remPct: number;
  awakeCount: number;
  deepContinuity?: number;
  sleepScore?: number;
  minHr?: number;
  deepSleepAvgHr?: number;
  first2hAvgHr?: number;
  hrDipLatencyMin?: number;
}

export interface LinearRegressionResult {
  n: number;
  slope: number;
  intercept: number;
  r: number;
  r2: number;
  pValue: number | null;
  significance: '***' | '**' | '*' | 'ns' | '--';
  /** 回归线两端点（用于 ECharts 绘制） */
  linePoints: Array<[number, number]>;
}

export interface DoseTierSummary {
  tierId: 'low' | 'mid' | 'high';
  label: string;
  rangeLabel: string;
  n: number;
  avgBedtimeMg: number;
  durationMean: number | null;
  durationSd: number | null;
  deepMean: number | null;
  deepSd: number | null;
  awakeMean: number | null;
  awakeSd: number | null;
  minHrMean: number | null;
  minHrSd: number | null;
  deepHrMean: number | null;
  deepHrSd: number | null;
  scoreMean: number | null;
  scoreSd: number | null;
}

export type TolerancePhenotype = 'sensitive' | 'standard' | 'tolerant';

export interface PersonalToleranceEstimate {
  confidence: 'collecting' | 'preliminary' | 'high';
  cleanN: number;
  totalN: number;
  /** 估算的个人睡前咖啡因安全线 C_tol（mg） */
  estimatedToleranceMg: number;
  phenotype: TolerancePhenotype;
  phenotypeLabel: string;
  /** 最敏感的生理指标及其相关系数 */
  dominantSignal: {
    metricKey: ToleranceMetricKey;
    label: string;
    r: number;
    pValue: number | null;
    significance: string;
  } | null;
  /** 通俗中文科研解读 */
  summary: string;
  /** 用户实际中位入睡时刻（HH:mm），样本 < 3 时回退设置值 */
  medianBedtime: string;
  usedActualMedianBedtime: boolean;
}

export interface DrinkCutoffItem {
  name: string;
  caffeineMg: number;
  volumeMl: number;
  /** 代谢降至个人安全线 C_tol 所需小时数 */
  hoursNeeded: number;
  /** 最晚安全饮用时刻 HH:mm */
  latestClock: string;
  /** 若该饮品本身剂量 <= C_tol，即使睡前也能喝 */
  safeAnytime: boolean;
}

// ==================== 精确统计学基础函数（Lanczos LogGamma + Lentz 不完全 Beta） ====================

function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zz = z - 1;
  let x = p[0];
  for (let i = 1; i < p.length; i += 1) {
    x += p[i] / (zz + i);
  }
  const t = zz + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
}

function betacf(a: number, b: number, x: number): number {
  const maxIter = 200;
  const eps = 3e-12;
  const fpmin = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpmin) d = fpmin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

/** 正则化不完全 Beta 函数 I_x(a, b) */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** 精确双尾 Student-t 检验 p 值（与 R cor.test / GraphPad Prism 对齐） */
export function twoTailedTTestPValue(tStat: number, df: number): number {
  if (df <= 0 || !Number.isFinite(tStat)) return 1;
  const t2 = tStat * tStat;
  const x = df / (df + t2);
  const p = regularizedIncompleteBeta(x, df / 2, 0.5);
  return Math.min(1, Math.max(0, p));
}

export function formatPValueStars(p: number | null): '***' | '**' | '*' | 'ns' | '--' {
  if (p === null || !Number.isFinite(p)) return '--';
  if (p < 0.001) return '***';
  if (p < 0.01) return '**';
  if (p < 0.05) return '*';
  return 'ns';
}

export function formatPValueText(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return 'p = --';
  if (p < 0.0001) return 'p < 0.0001';
  if (p < 0.001) return `p = ${p.toFixed(4)}`;
  return `p = ${p.toFixed(3)}`;
}

// ==================== 核心分析引擎 ====================

export function getPairMetricValue(pair: CaffeineSleepPair, metric: ToleranceMetricKey): number | null {
  switch (metric) {
    case 'deepPct':
      return pair.deepPct;
    case 'minHr':
      return pair.minHr ?? null;
    case 'deepSleepAvgHr':
      return pair.deepSleepAvgHr ?? null;
    case 'first2hAvgHr':
      return pair.first2hAvgHr ?? null;
    case 'awakeCount':
      return pair.awakeCount;
    case 'sleepScore':
      return pair.sleepScore ?? null;
    case 'totalSleepHours':
      return pair.totalSleepHours;
  }
}

/** 构建「实际入睡残余咖啡因 × 睡眠/心率指标」配对样本集 */
export function buildCaffeineSleepPairs(
  sleepRecords: SleepRecord[],
  drinkLogs: DrinkLog[],
  halfLifeHours = 5.0
): CaffeineSleepPair[] {
  const caffeinatedDrinks = drinkLogs.filter((d) => d.caffeineMg > 0);

  return [...sleepRecords]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((rec) => {
      const bedtimeCaffeineMg =
        Math.round(computeTotalCaffeineAt(drinkLogs, rec.fallAsleepAt, halfLifeHours) * 10) / 10;

      const winStart = rec.fallAsleepAt - 24 * 3_600_000;
      let prior24hIntakeMg = 0;
      let latestDrinkTs: number | null = null;

      for (const d of caffeinatedDrinks) {
        if (d.consumedAt >= winStart && d.consumedAt <= rec.fallAsleepAt) {
          prior24hIntakeMg += d.caffeineMg;
          if (latestDrinkTs === null || d.consumedAt > latestDrinkTs) {
            latestDrinkTs = d.consumedAt;
          }
        }
      }

      const lastDrinkHoursBeforeSleep =
        latestDrinkTs !== null
          ? Math.round(((rec.fallAsleepAt - latestDrinkTs) / 3_600_000) * 10) / 10
          : null;

      return {
        sleepId: rec.id,
        date: rec.date,
        fallAsleepTime: rec.fallAsleepTime,
        wakeUpTime: rec.wakeUpTime,
        bedtimeCaffeineMg,
        prior24hIntakeMg: Math.round(prior24hIntakeMg),
        lastDrinkHoursBeforeSleep,
        hasConfounder: Boolean(rec.confounders && rec.confounders.length > 0),
        hrCurveType: rec.hrCurveType,
        totalSleepHours: Math.round((rec.totalSleepMinutes / 60) * 100) / 100,
        deepPct: rec.deepPct,
        lightPct: rec.lightPct,
        remPct: rec.remPct,
        awakeCount: rec.awakeCount,
        deepContinuity: rec.deepContinuity,
        sleepScore: rec.sleepScore,
        minHr: rec.minHr,
        deepSleepAvgHr: rec.deepSleepAvgHr,
        first2hAvgHr: rec.first2hAvgHr,
        hrDipLatencyMin: rec.hrDipLatencyMin
      };
    });
}

/** OLS 一元线性回归 + Pearson r + R² + 精确双尾 t 检验 p 值 */
export function computeLinearRegression(points: Array<{ x: number; y: number }>): LinearRegressionResult {
  const n = points.length;
  if (n < 2) {
    return { n, slope: 0, intercept: 0, r: 0, r2: 0, pValue: null, significance: '--', linePoints: [] };
  }

  let sumX = 0;
  let sumY = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const pt of points) {
    sumX += pt.x;
    sumY += pt.y;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const pt of points) {
    const dx = pt.x - meanX;
    const dy = pt.y - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  if (sxx < 1e-9 || syy < 1e-9) {
    return {
      n,
      slope: 0,
      intercept: meanY,
      r: 0,
      r2: 0,
      pValue: n >= 3 ? 1 : null,
      significance: n >= 3 ? 'ns' : '--',
      linePoints:
        maxX > minX
          ? [
              [minX, Math.round(meanY * 100) / 100],
              [maxX, Math.round(meanY * 100) / 100]
            ]
          : []
    };
  }

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r = Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
  const r2 = r * r;

  let pValue: number | null = null;
  if (n >= 3) {
    if (Math.abs(r) >= 0.9999999) {
      pValue = 0;
    } else {
      const df = n - 2;
      const tStat = Math.abs(r) * Math.sqrt(df / (1 - r2));
      pValue = twoTailedTTestPValue(tStat, df);
    }
  }

  const y1 = intercept + slope * minX;
  const y2 = intercept + slope * maxX;

  return {
    n,
    slope,
    intercept,
    r: Math.round(r * 1000) / 1000,
    r2: Math.round(r2 * 1000) / 1000,
    pValue,
    significance: formatPValueStars(pValue),
    linePoints: [
      [Math.round(minX * 10) / 10, Math.round(y1 * 100) / 100],
      [Math.round(maxX * 10) / 10, Math.round(y2 * 100) / 100]
    ]
  };
}

function calcMeanSd(values: number[]): { mean: number | null; sd: number | null } {
  if (values.length === 0) return { mean: null, sd: null };
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  if (values.length === 1) return { mean: Math.round(m * 10) / 10, sd: 0 };
  const variance = values.reduce((s, v) => s + (v - m) * (v - m), 0) / (values.length - 1);
  return {
    mean: Math.round(m * 10) / 10,
    sd: Math.round(Math.sqrt(variance) * 10) / 10
  };
}

/** 计算低 / 中 / 高三组睡前残余剂量 Mean ± SD（LaTeX Booktabs Table T1） */
export function computeDoseTierGroups(pairs: CaffeineSleepPair[]): DoseTierSummary[] {
  const buckets: Array<{
    tierId: 'low' | 'mid' | 'high';
    label: string;
    rangeLabel: string;
    items: CaffeineSleepPair[];
  }> = [
    { tierId: 'low', label: '低残余组', rangeLabel: '< 30 mg', items: [] },
    { tierId: 'mid', label: '中残余组', rangeLabel: '30–80 mg', items: [] },
    { tierId: 'high', label: '高残余组', rangeLabel: '≥ 80 mg', items: [] }
  ];

  for (const p of pairs) {
    if (p.bedtimeCaffeineMg < 30) buckets[0].items.push(p);
    else if (p.bedtimeCaffeineMg < 80) buckets[1].items.push(p);
    else buckets[2].items.push(p);
  }

  return buckets.map((b) => {
    const dur = calcMeanSd(b.items.map((x) => x.totalSleepHours));
    const deep = calcMeanSd(b.items.map((x) => x.deepPct));
    const awake = calcMeanSd(b.items.map((x) => x.awakeCount));
    const minHr = calcMeanSd(b.items.filter((x) => typeof x.minHr === 'number').map((x) => x.minHr!));
    const deepHr = calcMeanSd(
      b.items.filter((x) => typeof x.deepSleepAvgHr === 'number').map((x) => x.deepSleepAvgHr!)
    );
    const score = calcMeanSd(b.items.filter((x) => typeof x.sleepScore === 'number').map((x) => x.sleepScore!));
    const avgMg =
      b.items.length > 0
        ? Math.round(b.items.reduce((s, x) => s + x.bedtimeCaffeineMg, 0) / b.items.length)
        : 0;

    return {
      tierId: b.tierId,
      label: b.label,
      rangeLabel: b.rangeLabel,
      n: b.items.length,
      avgBedtimeMg: avgMg,
      durationMean: dur.mean,
      durationSd: dur.sd,
      deepMean: deep.mean,
      deepSd: deep.sd,
      awakeMean: awake.mean,
      awakeSd: awake.sd,
      minHrMean: minHr.mean,
      minHrSd: minHr.sd,
      deepHrMean: deepHr.mean,
      deepHrSd: deepHr.sd,
      scoreMean: score.mean,
      scoreSd: score.sd
    };
  });
}

/** 计算用户实际入睡时刻的中位数（跨午夜安全，以 18:00 为零点展开） */
export function computeMedianBedtime(records: SleepRecord[], fallbackBedtime = '01:00'): {
  bedtime: string;
  usedActual: boolean;
} {
  if (records.length < 3) {
    return { bedtime: fallbackBedtime, usedActual: false };
  }
  const shiftedMins = records
    .map((r) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(r.fallAsleepTime);
      if (!m) return null;
      const raw = Number(m[1]) * 60 + Number(m[2]);
      // 将 18:00~23:59 映射到 0~359，00:00~17:59 映射到 360~1439，彻底避免跨零点均值错位
      return raw >= 18 * 60 ? raw - 18 * 60 : raw + 6 * 60;
    })
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);

  if (shiftedMins.length < 3) return { bedtime: fallbackBedtime, usedActual: false };
  const mid = Math.floor(shiftedMins.length / 2);
  const medShifted =
    shiftedMins.length % 2 === 0 ? (shiftedMins[mid - 1] + shiftedMins[mid]) / 2 : shiftedMins[mid];
  const actualClockMin = (medShifted + 18 * 60) % 1440;
  return { bedtime: formatMinutesAsClock(actualClockMin), usedActual: true };
}

/**
 * 个人咖啡因安全线 C_tol 自动反推（多指标 N-of-1 模型）：
 * 1. 先检查所有生理指标对 C_bed 的相关强度，找到最敏感的主导信号；
 * 2. 结合个人低咖啡因基线（深睡%、最低心率、清醒次数、心率分型）标注「正常恢复」vs「恢复受扰」夜；
 * 3. 扫描候选阈值 c ∈ [25, 130] mg 最大化 Youden's J 平衡准确率，并与回归拐点加权融合。
 */
export function estimatePersonalToleranceLine(params: {
  allSleepRecords: SleepRecord[];
  pairs: CaffeineSleepPair[];
  currentThresholdMg: number;
  fallbackBedtime?: string;
}): PersonalToleranceEstimate {
  const { allSleepRecords, pairs, currentThresholdMg, fallbackBedtime = '01:00' } = params;
  const cleanPairs = pairs.filter((p) => !p.hasConfounder);
  const cleanN = cleanPairs.length;
  const totalN = pairs.length;
  const { bedtime: medianBedtime, usedActual: usedActualMedianBedtime } = computeMedianBedtime(
    allSleepRecords,
    fallbackBedtime
  );

  // 扫描最敏感的生理指标（方向与临床药理一致）
  let dominantSignal: PersonalToleranceEstimate['dominantSignal'] = null;
  let bestScore = 0;

  if (cleanN >= 3) {
    for (const meta of TOLERANCE_METRICS) {
      const pts = cleanPairs
        .map((p) => {
          const y = getPairMetricValue(p, meta.key);
          return y === null ? null : { x: p.bedtimeCaffeineMg, y };
        })
        .filter((v): v is { x: number; y: number } => v !== null);
      if (pts.length < 3) continue;
      const reg = computeLinearRegression(pts);
      const aligned =
        (meta.badDirection === 'higher_bad' && reg.r > 0) ||
        (meta.badDirection === 'lower_bad' && reg.r < 0);
      if (!aligned) continue;
      const strength = Math.abs(reg.r);
      if (strength > bestScore) {
        bestScore = strength;
        dominantSignal = {
          metricKey: meta.key,
          label: meta.label,
          r: reg.r,
          pValue: reg.pValue,
          significance: reg.significance
        };
      }
    }
  }

  // 样本 < 5：蓄水期，保留当前设定值（或基于已有 ≥3 晚给出温和提示）
  if (cleanN < 5) {
    return {
      confidence: 'collecting',
      cleanN,
      totalN,
      estimatedToleranceMg: Math.round(currentThresholdMg),
      phenotype: currentThresholdMg >= 80 ? 'tolerant' : currentThresholdMg <= 40 ? 'sensitive' : 'standard',
      phenotypeLabel: '样本蓄水中',
      dominantSignal,
      summary:
        cleanN === 0
          ? '上传华为睡眠图 2 并记录日常饮品后，系统会自动按实际入睡时刻配对分析你的个人咖啡因耐受度。'
          : `当前已收集 ${cleanN} 晚无干扰有效样本，达到 5 晚即可解锁初步个人安全线反推（12 晚以上进入高置信度）。`,
      medianBedtime,
      usedActualMedianBedtime
    };
  }

  // 建立个人低剂量基线（取 C_bed 最低的 40% 样本，至少 2 晚）
  const sortedByMg = [...cleanPairs].sort((a, b) => a.bedtimeCaffeineMg - b.bedtimeCaffeineMg);
  const lowCount = Math.max(2, Math.floor(cleanN * 0.4));
  const lowSlice = sortedByMg.slice(0, lowCount);
  const baseDeep = lowSlice.reduce((s, p) => s + p.deepPct, 0) / lowSlice.length;
  const lowHrs = lowSlice.filter((p) => typeof p.minHr === 'number').map((p) => p.minHr!);
  const { baselineMinHr: globalBaseHr } = computePersonalHrBaseline(allSleepRecords);
  const baseMinHr = lowHrs.length > 0 ? lowHrs.reduce((s, v) => s + v, 0) / lowHrs.length : globalBaseHr;
  const lowScores = lowSlice.filter((p) => typeof p.sleepScore === 'number').map((p) => p.sleepScore!);
  const baseScore = lowScores.length > 0 ? lowScores.reduce((s, v) => s + v, 0) / lowScores.length : 82;

  // 标注每晚是否出现客观恢复受扰（>= 1.5 权重分）
  const labeled = cleanPairs.map((p) => {
    let strain = 0;
    if (p.deepPct < Math.max(16, baseDeep - 4)) strain += 1;
    if (p.awakeCount >= 2) strain += 0.8;
    if (baseMinHr !== null && typeof p.minHr === 'number' && p.minHr >= baseMinHr + 2.5) strain += 1.2;
    if (p.hrCurveType === 'downward_slope' || p.hrCurveType === 'elevated') strain += 0.9;
    else if (p.hrCurveType === 'early_dip' || p.hrCurveType === 'fragmented') strain += 0.65;
    if (typeof p.sleepScore === 'number' && p.sleepScore < baseScore - 6) strain += 0.8;
    return {
      mg: p.bedtimeCaffeineMg,
      degraded: strain >= 1.5
    };
  });

  const degradedN = labeled.filter((x) => x.degraded).length;
  const goodN = labeled.length - degradedN;

  let estMg = 50;
  if (degradedN === 0) {
    // 全部样本恢复良好：取目前实测最高残余量（封顶 115mg）作为高耐受估算
    const maxTested = Math.max(...cleanPairs.map((p) => p.bedtimeCaffeineMg));
    estMg = Math.min(115, Math.max(60, Math.round(maxTested / 5) * 5));
  } else if (goodN === 0) {
    // 全部样本偏弱：偏保守建议 35mg
    estMg = 35;
  } else {
    // 扫描候选阈值最大化 Youden's J = TPR + TNR - 1
    let bestJ = -Infinity;
    let bestC = 50;
    for (let c = 25; c <= 130; c += 5) {
      let tp = 0; // mg > c 且 degraded
      let tn = 0; // mg <= c 且 !degraded
      for (const item of labeled) {
        if (item.mg > c && item.degraded) tp += 1;
        else if (item.mg <= c && !item.degraded) tn += 1;
      }
      const tpr = tp / degradedN;
      const tnr = tn / goodN;
      const j = tpr + tnr - 1;
      if (j > bestJ) {
        bestJ = j;
        bestC = c;
      }
    }
    estMg = bestC;
  }

  estMg = Math.min(130, Math.max(25, Math.round(estMg / 5) * 5));
  const phenotype: TolerancePhenotype = estMg >= 80 ? 'tolerant' : estMg <= 40 ? 'sensitive' : 'standard';
  const phenotypeLabel =
    phenotype === 'tolerant'
      ? '高耐受咖啡党'
      : phenotype === 'sensitive'
        ? '咖啡因敏感型'
        : '标准耐受型';

  const confidence: PersonalToleranceEstimate['confidence'] = cleanN >= 12 ? 'high' : 'preliminary';

  let summary = `基于 ${cleanN} 晚无干扰配对数据，你的个人睡前安睡线约在 ${estMg} mg（${phenotypeLabel}）。`;
  if (dominantSignal && Math.abs(dominantSignal.r) >= 0.35) {
    const dirWord = dominantSignal.r > 0 ? '升高' : '下降';
    summary += `其中「${dominantSignal.label}」对睡前咖啡因最敏感（r = ${dominantSignal.r > 0 ? '+' : ''}${dominantSignal.r.toFixed(2)}，${formatPValueText(dominantSignal.pValue)}，残余越高越容易${dirWord}）。`;
  } else {
    summary += '目前各睡眠与心率指标未见剧烈恶化，可继续积累不同剂量夜晚样本提升精度。';
  }

  return {
    confidence,
    cleanN,
    totalN,
    estimatedToleranceMg: estMg,
    phenotype,
    phenotypeLabel,
    dominantSignal,
    summary,
    medianBedtime,
    usedActualMedianBedtime
  };
}

/**
 * 基于 Bateman 一室口服方程精确二分求解：喝下 doseMg 后，需要多少小时体内残余才稳定降到 thresholdMg 以下。
 */
export function computeClearanceHoursForDose(
  doseMg: number,
  thresholdMg: number,
  halfLifeHours = 5.0
): number {
  if (doseMg <= 0) return 0;
  const effectiveThreshold = thresholdMg <= 0 ? 1 : thresholdMg;
  if (doseMg <= effectiveThreshold) return 0;
  // 先求峰值时间 t_max = ln(ka/ke) / (ka - ke)
  const ke = Math.LN2 / Math.max(1.0, Math.min(15.0, halfLifeHours));
  const ka = CAFFEINE_KA_PER_HOUR;
  const tPeak = Math.log(ka / ke) / (ka - ke);
  const peakMg = computeSingleDoseCaffeineMg(doseMg, tPeak, halfLifeHours);
  if (peakMg <= effectiveThreshold) return 0;

  // 在 [tPeak, 48h] 区间单调递减，二分查找精确截断时刻
  let lo = tPeak;
  let hi = 48;
  for (let i = 0; i < 32; i += 1) {
    const mid = (lo + hi) / 2;
    const val = computeSingleDoseCaffeineMg(doseMg, mid, halfLifeHours);
    if (val > effectiveThreshold) lo = mid;
    else hi = mid;
  }
  return Math.round(hi * 10) / 10;
}

/** 生成个人专属「最晚安全饮用时刻表」（优先结合用户常喝饮品 + 经典代表款） */
export function computeDrinkCutoffTimetable(params: {
  drinkLogs: DrinkLog[];
  toleranceMg: number;
  bedtime: string;
  halfLifeHours: number;
}): DrinkCutoffItem[] {
  const { drinkLogs, toleranceMg, bedtime, halfLifeHours } = params;
  const m = /^(\d{1,2}):(\d{2})$/.exec(bedtime);
  const bedMin = m ? Number(m[1]) * 60 + Number(m[2]) : 60; // 默认 01:00

  // 合并用户常喝（带咖啡因） + 典型剂量阶梯（50/80/115/120/180 mg）
  const freq = getFrequentQuickPresets(drinkLogs, 4).filter((p) => p.caffeineMg > 0);
  const anchorIds = [
    'preset_coke_zero_500',
    'preset_oriental_leaf_500',
    'preset_chagee_boya_m',
    'preset_luckin_coconut_latte',
    'preset_luckin_americano',
    'preset_redbull_250'
  ];
  const anchors = anchorIds
    .map((id) => DRINK_PRESETS.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const seenNames = new Set<string>();
  const combined = [...freq, ...anchors].filter((p) => {
    if (seenNames.has(p.name)) return false;
    seenNames.add(p.name);
    return true;
  });

  return combined
    .slice(0, 6)
    .sort((a, b) => a.caffeineMg - b.caffeineMg)
    .map((p) => {
      const hoursNeeded = computeClearanceHoursForDose(p.caffeineMg, toleranceMg, halfLifeHours);
      const safeAnytime = hoursNeeded <= 0.05;
      const latestClock = safeAnytime
        ? '睡前也可'
        : formatMinutesAsClock(bedMin - Math.round(hoursNeeded * 60));
      return {
        name: p.name,
        caffeineMg: p.caffeineMg,
        volumeMl: p.volumeMl,
        hoursNeeded,
        latestClock,
        safeAnytime
      };
    });
}
