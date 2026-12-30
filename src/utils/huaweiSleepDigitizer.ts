import type { HRCurveType, SleepHRPoint, SleepStageSegment } from '../types';

export interface Image2DigitizeHints {
  /** 图2底部文字读取的夜间总睡眠时长（分钟），如 448 或 360 */
  totalSleepMinutes?: number;
  /** 图2心率 X 轴刻度列表，如 ['23:00', '01:00', '03:00', '05:00', '07:00'] */
  xAxisTicks?: string[];
  /** 图2粉色卡片文字读取的最低睡眠心率（bpm），如 49 */
  minHr?: number;
  /** 图2粉色卡片文字读取的最高睡眠心率（bpm），如 79 */
  maxHr?: number;
  /** 个人近期最低心率基线（用于 elevated 高位平台型判型） */
  personalMinHrBaseline?: number;
}

export interface Image2DigitizeResult {
  success: boolean;
  /** 图表检测到的关键像素框 */
  detectedChartBox: {
    left: number;
    right: number;
    hypnoTop: number;
    hypnoBottom: number;
    hrTop: number;
    hrBottom: number;
  } | null;
  /** 像素反推的入睡/醒来时刻（HH:mm），需提供 xAxisTicks */
  fallAsleepTime?: string;
  wakeUpTime?: string;
  /** 在床总时长（分钟，含清醒） */
  timeInBedMinutes?: number;
  /** 睡眠分期占比（仅计算深睡+浅睡+REM，合计 100%） */
  deepPct: number;
  lightPct: number;
  remPct: number;
  /** 估算各阶段时长（分钟） */
  deepMinutes: number;
  lightMinutes: number;
  remMinutes: number;
  /** 清醒次数（黄色独立峰值个数） */
  awakeCount: number;
  /** 深睡连续性估算（0~100，基于深紫块集中度与最长连续段） */
  deepContinuity: number;
  /** 压缩后的睡眠分期段落 */
  stageSegments: SleepStageSegment[];
  /** 夜间心率指标（由红线逐列扫描 + [minHr, maxHr] 线性锚定） */
  hrDetected: boolean;
  minHr?: number;
  maxHr?: number;
  avgHr?: number;
  first2hAvgHr?: number;
  deepSleepAvgHr?: number;
  remAvgHr?: number;
  hrNadirOffsetMin?: number;
  hrNadirTime?: string;
  hrDipLatencyMin?: number;
  hrCurveType?: HRCurveType;
  hrCurveReason?: string;
  hrSeries: SleepHRPoint[];
  /** 调试与置信度说明 */
  confidence: 'high' | 'medium' | 'low';
  notes: string[];
}

type StageCode = 'deep' | 'light' | 'rem' | 'awake';

function parseClockMinutes(clock: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(clock.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function formatMinutesAsClock(totalMinutes: number): string {
  const norm = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hh = Math.floor(norm / 60);
  const mm = norm % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function getPixel(rgba: Uint8ClampedArray, width: number, x: number, y: number): [number, number, number] {
  const idx = (y * width + x) * 4;
  return [rgba[idx], rgba[idx + 1], rgba[idx + 2]];
}

/** 华为睡眠图2 颜色分类（基于实机 Mate 80 Pro Max 截图 RGB 标定） */
function isYellowAwake(r: number, g: number, b: number): boolean {
  return r >= 210 && g >= 162 && b <= 135 && r - b >= 85 && g - b >= 45;
}

function isOrangeRem(r: number, g: number, b: number): boolean {
  return r >= 200 && g >= 105 && g <= 178 && b >= 65 && b <= 165 && r - b >= 70 && r - g >= 55;
}

function isLightPurple(r: number, g: number, b: number): boolean {
  return b >= 185 && r >= 152 && r <= 235 && g >= 72 && g <= 165 && b - g >= 75 && b - r >= 22;
}

function isDeepPurple(r: number, g: number, b: number): boolean {
  return b >= 175 && r >= 95 && r <= 165 && g <= 78 && b - g >= 115 && b - r >= 45;
}

function isHrCrimson(r: number, g: number, b: number): boolean {
  // 华为心率曲线玫瑰红/绯红色（同时排除灰色网格与浅灰文字）
  return r >= 155 && r - g >= 36 && r - b >= 20 && g <= 165 && b <= 175;
}

function isPinkSummaryPill(r: number, g: number, b: number): boolean {
  // 底部「睡眠心率」大号粉红药丸卡片背景（RGB 约 235, 65, 105）
  return r >= 190 && g <= 115 && b <= 145 && r - g >= 95;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

export interface HRCurveClassifyInput {
  minHr: number;
  maxHr: number;
  avgHr: number;
  first2hAvgHr: number;
  nadirFraction: number; // 0~1，最低心率出现在整晚的相对位置
  awakeCount: number;
  spikeCount: number;
  personalMinHrBaseline?: number;
  /** 可选：整晚心率点序列，用于 5 项形态学特征精确判型 */
  hrSeries?: SleepHRPoint[];
  /** 可选：入睡时刻 HH:mm，用于生成可读的骤升时刻说明 */
  fallAsleepTime?: string;
}

export interface HRCurveClassifyResult {
  curveType: HRCurveType;
  reason: string;
  features?: {
    earlyAvg: number;
    midAvg: number;
    lateAvg: number;
    firstHalfAvg: number;
    secondHalfAvg: number;
    midMaxJump: number;
    midJumpOffsetMin: number;
    roughness: number;
    nadirFraction: number;
    spikeCount: number;
  };
}

/**
 * 5 型夜间心率恢复曲线形态学判别引擎（取消 hammock 盲兜底，解除 fragmented 与 awakeCount>=2 硬绑定）：
 * 1) elevated: 高位平台（最低心率较个人静息基线抬升 >= +4 bpm）
 * 2) fragmented: 锯齿波动（多次清醒，或中段剧烈骤升 >= 14 bpm 伴随锯齿高粗糙度）
 * 3) downward_slope: 缓降斜坡（前 2h 显著偏高或探底靠后 > 58%）
 * 4) early_dip: 早谷反弹（前半夜早探底 <= 44%，且后半夜明显反弹抬头）
 * 5) hammock: 吊床型（显式满足平滑 U 型低谷恢复特征，无中段剧烈尖峰）
 */
export function classifyHRCurveWithReason(params: HRCurveClassifyInput): HRCurveClassifyResult {
  const {
    minHr,
    avgHr,
    first2hAvgHr,
    nadirFraction,
    awakeCount,
    spikeCount,
    personalMinHrBaseline,
    hrSeries,
    fallAsleepTime
  } = params;

  // 若提供完整 hrSeries（>= 8 点），计算 5 项形态学特征
  let features: HRCurveClassifyResult['features'];
  let effNadirFraction = nadirFraction;
  let effSpikeCount = spikeCount;

  if (hrSeries && hrSeries.length >= 8) {
    const n = hrSeries.length;
    const seriesMinOffset = hrSeries[0].offsetMin;
    const seriesMaxOffset = hrSeries[n - 1].offsetMin;
    const span = Math.max(1, seriesMaxOffset - seriesMinOffset);
    const fracAt = (idx: number) =>
      span > 1 ? (hrSeries[idx].offsetMin - seriesMinOffset) / span : idx / Math.max(1, n - 1);

    const earlyVals: number[] = [];
    const midVals: number[] = [];
    const lateVals: number[] = []; // 排除最后 12% 临醒段
    const firstHalfVals: number[] = [];
    const secondHalfVals: number[] = []; // 排除最后 12% 临醒段
    let minVal = Infinity;
    let minIdx = 0;

    for (let i = 0; i < n; i += 1) {
      const f = fracAt(i);
      const v = hrSeries[i].bpm;
      if (v < minVal && f <= 0.9) {
        minVal = v;
        minIdx = i;
      }
      if (f <= 0.35) earlyVals.push(v);
      else if (f <= 0.7) midVals.push(v);
      else if (f <= 0.88) lateVals.push(v);

      if (f <= 0.48) firstHalfVals.push(v);
      else if (f <= 0.88) secondHalfVals.push(v);
    }

    effNadirFraction = fracAt(minIdx);
    const earlyAvg = earlyVals.length > 0 ? mean(earlyVals) : avgHr;
    const midAvg = midVals.length > 0 ? mean(midVals) : avgHr;
    const lateAvg = lateVals.length > 0 ? mean(lateVals) : midAvg;
    const firstHalfAvg = firstHalfVals.length > 0 ? mean(firstHalfVals) : avgHr;
    const secondHalfAvg = secondHalfVals.length > 0 ? mean(secondHalfVals) : avgHr;

    // 中段（进程 18% ~ 85%，避开入睡初始与临醒 15%）单次/双步最大向上骤升跳幅
    let midMaxJump = 0;
    let midJumpOffsetMin = 0;
    for (let i = 1; i < n; i += 1) {
      const f = fracAt(i);
      if (f < 0.18 || f > 0.85) continue;
      const jump1 = hrSeries[i].bpm - hrSeries[i - 1].bpm;
      const jump2 = i >= 2 && fracAt(i - 2) >= 0.12 ? hrSeries[i].bpm - hrSeries[i - 2].bpm : 0;
      const jump = Math.max(jump1, jump2);
      if (jump > midMaxJump) {
        midMaxJump = jump;
        midJumpOffsetMin = hrSeries[i].offsetMin;
      }
    }

    // 相邻点锯齿粗糙度（进程 10% ~ 88%）及显著尖峰数
    const diffs: number[] = [];
    let highStepCount = 0;
    let seriesSpikes = 0;
    let inSpike = false;
    const spikeThr = avgHr + 7.5;
    for (let i = 1; i < n; i += 1) {
      const f = fracAt(i);
      if (f < 0.1 || f > 0.88) continue;
      const d = Math.abs(hrSeries[i].bpm - hrSeries[i - 1].bpm);
      diffs.push(d);
      if (d >= 5) highStepCount += 1;
      const isHigh = hrSeries[i].bpm >= spikeThr;
      if (isHigh && !inSpike) {
        seriesSpikes += 1;
        inSpike = true;
      } else if (!isHigh) {
        inSpike = false;
      }
    }
    const roughness = diffs.length > 0 ? mean(diffs) : 0;
    effSpikeCount = Math.max(spikeCount, seriesSpikes);

    features = {
      earlyAvg: Math.round(earlyAvg * 10) / 10,
      midAvg: Math.round(midAvg * 10) / 10,
      lateAvg: Math.round(lateAvg * 10) / 10,
      firstHalfAvg: Math.round(firstHalfAvg * 10) / 10,
      secondHalfAvg: Math.round(secondHalfAvg * 10) / 10,
      midMaxJump: Math.round(midMaxJump * 10) / 10,
      midJumpOffsetMin: Math.round(midJumpOffsetMin),
      roughness: Math.round(roughness * 100) / 100,
      nadirFraction: Math.round(effNadirFraction * 100) / 100,
      spikeCount: effSpikeCount
    };

    const formatJumpClock = (): string => {
      const base = fallAsleepTime ? parseClockMinutes(fallAsleepTime) : null;
      if (base !== null) return formatMinutesAsClock(base + midJumpOffsetMin);
      return `入睡后 ${Math.round(midJumpOffsetMin / 60 * 10) / 10}h`;
    };

    // 1. 高位平台型优先：较个人静息基线明显抬升 >= +4 bpm
    if (personalMinHrBaseline && minHr - personalMinHrBaseline >= 4) {
      return {
        curveType: 'elevated',
        reason: `最低心率 ${Math.round(minHr)} bpm，较个人基线抬升 +${(minHr - personalMinHrBaseline).toFixed(1)} bpm`,
        features
      };
    }

    // 2. 锯齿波动型：解除 awakeCount >= 2 硬绑定，支持中段骤升 + 锯齿粗糙度独立识别
    if (awakeCount >= 3 || (awakeCount >= 2 && effSpikeCount >= 3)) {
      return {
        curveType: 'fragmented',
        reason: `夜间清醒 ${awakeCount} 次并伴随 ${effSpikeCount} 次心率尖峰波动`,
        features
      };
    }
    if (midMaxJump >= 16 || (midMaxJump >= 14 && (roughness >= 2.6 || highStepCount >= 3 || effSpikeCount >= 2))) {
      return {
        curveType: 'fragmented',
        reason: `中段 ${formatJumpClock()} 骤升 +${Math.round(midMaxJump)} bpm，后半夜锯齿波动偏高`,
        features
      };
    }
    if (effSpikeCount >= 4 && roughness >= 3.2) {
      return {
        curveType: 'fragmented',
        reason: `夜间出现 ${effSpikeCount} 次显著心率尖峰，曲线粗糙度偏高`,
        features
      };
    }

    // 3. 缓降斜坡型：前 2 小时显著偏高或探底明显靠后（> 58%）
    if (
      (first2hAvgHr - avgHr >= 1.3 && first2hAvgHr - minHr >= 7.5) ||
      first2hAvgHr - avgHr >= 2.5 ||
      (effNadirFraction > 0.58 && first2hAvgHr - minHr >= 8)
    ) {
      return {
        curveType: 'downward_slope',
        reason: `入睡前 2h 均心率 ${first2hAvgHr.toFixed(1)} bpm 偏高，探底靠后（进程 ${Math.round(effNadirFraction * 100)}%）`,
        features
      };
    }

    // 4. 早谷反弹型：前半夜过早探底（<= 44%），中后段心率明显抬头（排除临醒段）
    const halfDelta = secondHalfAvg - firstHalfAvg;
    const lateEarlyDelta = lateAvg - earlyAvg;
    if (effNadirFraction <= 0.44 && (halfDelta >= 2.5 || lateEarlyDelta >= 3.0)) {
      return {
        curveType: 'early_dip',
        reason: `前半夜早探底（进程 ${Math.round(effNadirFraction * 100)}%），后半夜心率反弹 +${Math.max(halfDelta, lateEarlyDelta).toFixed(1)} bpm`,
        features
      };
    }

    // 5. 吊床型：显式满足平滑 U 形低谷特征（无中段剧烈尖峰、粗糙度平稳、前后半夜均衡或中段最低）
    if (midMaxJump < 14 && roughness < 3.8 && halfDelta < 3.0) {
      return {
        curveType: 'hammock',
        reason: `前半夜至中段平稳探底（进程 ${Math.round(effNadirFraction * 100)}%），整晚波动柔和`,
        features
      };
    }

    // 未满足平滑吊床条件时，不再盲目落入 hammock，归入锯齿波动提醒复核
    return {
      curveType: 'fragmented',
      reason: `后半夜心率起伏偏大（波动粗糙度 ${roughness.toFixed(1)} bpm），恢复不够平稳`,
      features
    };
  }

  // 无 hrSeries 时的摘要指标兼容分支
  if (personalMinHrBaseline && minHr - personalMinHrBaseline >= 4) {
    return {
      curveType: 'elevated',
      reason: `最低心率 ${Math.round(minHr)} bpm，较个人基线抬升 +${(minHr - personalMinHrBaseline).toFixed(1)} bpm`
    };
  }
  if (awakeCount >= 3 || (awakeCount >= 2 && effSpikeCount >= 3)) {
    return {
      curveType: 'fragmented',
      reason: `夜间清醒 ${awakeCount} 次，心率出现多次明显尖峰`
    };
  }
  if (
    (first2hAvgHr - avgHr >= 1.3 && first2hAvgHr - minHr >= 7.5) ||
    first2hAvgHr - avgHr >= 2.5 ||
    (effNadirFraction > 0.58 && first2hAvgHr - minHr >= 8)
  ) {
    return {
      curveType: 'downward_slope',
      reason: `入睡前 2h 均心率 ${first2hAvgHr.toFixed(1)} bpm 偏高，降温偏慢`
    };
  }
  return {
    curveType: 'hammock',
    reason: '前半夜顺利探底，夜间心率恢复平稳'
  };
}

/** 保持向后兼容的简化入口：仅返回 HRCurveType */
export function classifyHRCurveType(params: HRCurveClassifyInput): HRCurveType {
  return classifyHRCurveWithReason(params).curveType;
}

/**
 * 华为运动健康图 2（「查看睡眠期间健康数据」）纯像素级双轴数字化引擎。
 * 可在浏览器 Canvas 和 Node.js 单元测试中直接运行，零外部依赖。
 */
export function digitizeHuaweiImage2Pixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  hints: Image2DigitizeHints = {}
): Image2DigitizeResult {
  const notes: string[] = [];
  const emptyResult: Image2DigitizeResult = {
    success: false,
    detectedChartBox: null,
    deepPct: 0,
    lightPct: 0,
    remPct: 0,
    deepMinutes: 0,
    lightMinutes: 0,
    remMinutes: 0,
    awakeCount: 0,
    deepContinuity: 75,
    stageSegments: [],
    hrDetected: false,
    hrSeries: [],
    confidence: 'low',
    notes
  };

  if (width < 120 || height < 200 || rgba.length < width * height * 4) {
    notes.push('图片尺寸过小，无法进行像素扫描');
    return emptyResult;
  }

  // ==================== 1. 定位睡眠分期图 Y 轴紫带 ====================
  const searchYMin = Math.floor(height * 0.16);
  const searchYMax = Math.floor(height * 0.56);
  const searchXMin = Math.floor(width * 0.04);
  const searchXMax = Math.floor(width * 0.96);

  const rowLightCounts = new Int32Array(height);
  const rowDeepCounts = new Int32Array(height);
  const rowRemCounts = new Int32Array(height);
  const rowAwakeCounts = new Int32Array(height);

  for (let y = searchYMin; y < searchYMax; y += 1) {
    let lc = 0;
    let dc = 0;
    let rc = 0;
    let ac = 0;
    for (let x = searchXMin; x < searchXMax; x += 1) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (isDeepPurple(r, g, b)) dc += 1;
      else if (isLightPurple(r, g, b)) lc += 1;
      else if (isYellowAwake(r, g, b)) ac += 1;
      else if (isOrangeRem(r, g, b)) rc += 1;
    }
    rowLightCounts[y] = lc;
    rowDeepCounts[y] = dc;
    rowRemCounts[y] = rc;
    rowAwakeCounts[y] = ac;
  }

  // 找浅睡紫带中心（全图最宽的水平浅紫带）
  let lightPeakY = -1;
  let lightPeakCount = 0;
  for (let y = searchYMin; y < searchYMax; y += 1) {
    if (rowLightCounts[y] > lightPeakCount) {
      lightPeakCount = rowLightCounts[y];
      lightPeakY = y;
    }
  }

  if (lightPeakY < 0 || lightPeakCount < Math.max(12, width * 0.05)) {
    notes.push('未检测到华为睡眠分期紫色波形，请确认上传的是「查看睡眠期间健康数据」截图');
    return emptyResult;
  }

  // 找浅睡带上下边界
  let lightTopY = lightPeakY;
  while (lightTopY > searchYMin && rowLightCounts[lightTopY - 1] >= lightPeakCount * 0.35) {
    lightTopY -= 1;
  }
  let lightBotY = lightPeakY;
  while (lightBotY < searchYMax - 1 && rowLightCounts[lightBotY + 1] >= lightPeakCount * 0.35) {
    lightBotY += 1;
  }
  const barThickness = Math.max(4, lightBotY - lightTopY + 1);

  // 在浅睡带下方寻找深睡紫带
  let deepPeakY = -1;
  let deepPeakCount = 0;
  const deepSearchStart = lightBotY + 2;
  const deepSearchEnd = Math.min(searchYMax - 1, lightBotY + Math.round(barThickness * 4.5));
  for (let y = deepSearchStart; y <= deepSearchEnd; y += 1) {
    if (rowDeepCounts[y] > deepPeakCount) {
      deepPeakCount = rowDeepCounts[y];
      deepPeakY = y;
    }
  }
  let deepTopY = deepPeakY >= 0 ? deepPeakY : lightBotY + Math.round(barThickness * 1.4);
  let deepBotY = deepPeakY >= 0 ? deepPeakY : deepTopY + barThickness;
  if (deepPeakY >= 0 && deepPeakCount >= 6) {
    while (deepTopY > deepSearchStart && rowDeepCounts[deepTopY - 1] >= deepPeakCount * 0.35) {
      deepTopY -= 1;
    }
    while (deepBotY < deepSearchEnd && rowDeepCounts[deepBotY + 1] >= deepPeakCount * 0.35) {
      deepBotY += 1;
    }
  }

  // 在浅睡带上方寻找 REM 橙带与清醒黄带
  const remSearchStart = Math.max(searchYMin, lightTopY - Math.round(barThickness * 4.2));
  const remSearchEnd = Math.max(remSearchStart, lightTopY - Math.max(4, Math.round(barThickness * 0.8)));
  let remPeakY = -1;
  let remPeakCount = 0;
  for (let y = remSearchStart; y <= remSearchEnd; y += 1) {
    if (rowRemCounts[y] > remPeakCount) {
      remPeakCount = rowRemCounts[y];
      remPeakY = y;
    }
  }
  const remCenterY = remPeakY >= 0 && remPeakCount >= 4 ? remPeakY : lightTopY - Math.round(barThickness * 2.2);

  // 清醒黄带严格在 REM 橙带更上方
  const awakeSearchStart = Math.max(searchYMin, remCenterY - Math.round(barThickness * 3.5));
  const awakeSearchEnd = Math.max(awakeSearchStart, remCenterY - Math.max(3, Math.round(barThickness * 0.6)));
  let awakePeakY = -1;
  let awakePeakCount = 0;
  for (let y = awakeSearchStart; y <= awakeSearchEnd; y += 1) {
    if (rowAwakeCounts[y] > awakePeakCount) {
      awakePeakCount = rowAwakeCounts[y];
      awakePeakY = y;
    }
  }
  const awakeCenterY =
    awakePeakY >= 0 && awakePeakCount >= 2 ? awakePeakY : remCenterY - Math.round(barThickness * 1.8);

  const hypnoTop = Math.max(searchYMin, awakeCenterY - Math.round(barThickness * 1.5));
  const hypnoBottom = Math.min(height - 1, deepBotY + Math.round(barThickness * 2.2));

  // ==================== 2. 精确检测图表水平边框 [boxLeft, boxRight] ====================
  // 华为睡眠分期图底部有一条贯穿整个图表宽度的细灰框线（位于 deepBotY 下方约 6~26px）
  let boxLeft = Math.round(width * 0.072);
  let boxRight = Math.round(width * 0.916);
  let bestBorderGrayCount = 0;
  const borderSearchStart = deepBotY + 3;
  const borderSearchEnd = Math.min(height - 1, deepBotY + Math.max(24, Math.round(height * 0.045)));
  for (let y = borderSearchStart; y <= borderSearchEnd; y += 1) {
    let cnt = 0;
    let minX = width;
    let maxX = 0;
    for (let x = Math.floor(width * 0.03); x < Math.floor(width * 0.97); x += 1) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (r < 248 && r > 205 && Math.abs(r - g) <= 5 && Math.abs(g - b) <= 5) {
        cnt += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (cnt > width * 0.62 && cnt > bestBorderGrayCount) {
      bestBorderGrayCount = cnt;
      boxLeft = minX;
      boxRight = maxX;
    }
  }

  // ==================== 3. 逐列扫描睡眠分期波形 ====================
  // 为每列分别统计 4 个水平带中心附近的特征像素数，完全免疫垂直过渡细线干扰
  const halfBand = Math.max(2, Math.round(barThickness * 0.45));
  const rawStages: Array<StageCode | null> = new Array(width).fill(null);

  let waveXStart = width;
  let waveXEnd = -1;

  for (let x = boxLeft; x <= boxRight; x += 1) {
    let awakeHits = 0;
    for (let y = Math.max(0, awakeCenterY - halfBand); y <= Math.min(height - 1, awakeCenterY + halfBand); y += 1) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (isYellowAwake(r, g, b)) awakeHits += 1;
    }

    let remHits = 0;
    for (let y = Math.max(0, remCenterY - halfBand); y <= Math.min(height - 1, remCenterY + halfBand); y += 1) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (isOrangeRem(r, g, b)) remHits += 1;
    }

    let lightHits = 0;
    for (let y = Math.max(0, lightTopY); y <= Math.min(height - 1, lightBotY); y += 1) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (isLightPurple(r, g, b)) lightHits += 1;
    }

    let deepHits = 0;
    for (let y = Math.max(0, deepTopY); y <= Math.min(height - 1, deepBotY); y += 1) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (isDeepPurple(r, g, b)) deepHits += 1;
    }

    // 优先级：顶部清醒峰 / REM 峰 > 底部深睡块 > 中部浅睡带
    // （因为从浅睡拉到顶峰的垂直细线可能同时路过浅睡中心，但峰顶宽于 2px）
    let stage: StageCode | null = null;
    if (awakeHits >= 2) {
      stage = 'awake';
    } else if (remHits >= 2) {
      stage = 'rem';
    } else if (deepHits >= Math.max(2, Math.floor(barThickness * 0.45))) {
      stage = 'deep';
    } else if (lightHits >= Math.max(2, Math.floor(barThickness * 0.45))) {
      stage = 'light';
    }

    if (stage) {
      rawStages[x] = stage;
      if (x < waveXStart) waveXStart = x;
      if (x > waveXEnd) waveXEnd = x;
    }
  }

  if (waveXEnd - waveXStart < 20) {
    notes.push('睡眠波形水平跨度过短，像素识别置信度偏低');
    return emptyResult;
  }

  // 华为睡眠条两端为圆角胶囊抗锯齿边缘，左右各补偿 1px 使起止时刻精准对齐到分钟级
  waveXStart = Math.max(boxLeft, waveXStart - 1);
  waveXEnd = Math.min(boxRight, waveXEnd + 1);

  // 对波形内部因垂直过渡细线造成的 1~3px 空白间隙做近邻填补
  const stages: StageCode[] = [];
  for (let x = waveXStart; x <= waveXEnd; x += 1) {
    let st = rawStages[x];
    if (!st) {
      // 找左右最近非空列（优先左侧保持分段平滑）
      for (let d = 1; d <= 6; d += 1) {
        if (x - d >= waveXStart && rawStages[x - d]) {
          st = rawStages[x - d];
          break;
        }
        if (x + d <= waveXEnd && rawStages[x + d]) {
          st = rawStages[x + d];
          break;
        }
      }
    }
    stages.push(st ?? 'light');
  }

  // 合并相邻段落，统计各阶段像素宽度与清醒独立峰数
  interface PixelSeg {
    stage: StageCode;
    startIdx: number;
    endIdx: number; // exclusive
    len: number;
  }
  const pixelSegs: PixelSeg[] = [];
  for (let i = 0; i < stages.length; i += 1) {
    const st = stages[i];
    const last = pixelSegs[pixelSegs.length - 1];
    if (last && last.stage === st) {
      last.endIdx = i + 1;
      last.len += 1;
    } else {
      pixelSegs.push({ stage: st, startIdx: i, endIdx: i + 1, len: 1 });
    }
  }

  // 过滤极窄噪点（< 2px）
  let deepPx = 0;
  let lightPx = 0;
  let remPx = 0;
  let awakePx = 0;
  let awakeCount = 0;
  const deepBlockLens: number[] = [];

  for (const seg of pixelSegs) {
    if (seg.stage === 'deep') {
      deepPx += seg.len;
      if (seg.len >= 3) deepBlockLens.push(seg.len);
    } else if (seg.stage === 'light') {
      lightPx += seg.len;
    } else if (seg.stage === 'rem') {
      remPx += seg.len;
    } else if (seg.stage === 'awake') {
      awakePx += seg.len;
      // 仅独立黄色峰（>= 2px）计为一次清醒
      if (seg.len >= 2) awakeCount += 1;
    }
  }

  const asleepPx = Math.max(1, deepPx + lightPx + remPx);
  const deepPct = Math.round((deepPx / asleepPx) * 100);
  const remPct = Math.round((remPx / asleepPx) * 100);
  const lightPct = Math.max(0, 100 - deepPct - remPct);

  // ==================== 4. X 轴时间刻度反推精确入睡 / 醒来时刻 ====================
  let fallAsleepTime: string | undefined;
  let wakeUpTime: string | undefined;
  let fallAsleepMinAbs: number | undefined;
  let timeInBedMinutes: number | undefined;

  if (hints.xAxisTicks && hints.xAxisTicks.length >= 2 && boxRight > boxLeft) {
    const parsedTicks = hints.xAxisTicks
      .map(parseClockMinutes)
      .filter((v): v is number => v !== null);
    if (parsedTicks.length >= 2) {
      const firstTick = parsedTicks[0];
      let stepMin = parsedTicks[1] - parsedTicks[0];
      if (stepMin <= 0) stepMin += 1440;
      if (stepMin >= 30 && stepMin <= 360) {
        // 华为图2严格将图表框等分为 N 个 stepMin 区间（N = 刻度个数）
        const boxTotalMin = parsedTicks.length * stepMin;
        const boxSpanPx = boxRight - boxLeft;
        const startOffsetMin = ((waveXStart - boxLeft) / boxSpanPx) * boxTotalMin;
        const endOffsetMin = ((waveXEnd - boxLeft) / boxSpanPx) * boxTotalMin;

        fallAsleepMinAbs = firstTick + startOffsetMin;
        const wakeUpMinAbs = firstTick + endOffsetMin;
        timeInBedMinutes = Math.max(30, Math.round(endOffsetMin - startOffsetMin));
        fallAsleepTime = formatMinutesAsClock(fallAsleepMinAbs);
        wakeUpTime = formatMinutesAsClock(wakeUpMinAbs);
      }
    }
  }

  // 估算各阶段分钟数（优先使用文字读取的精确 totalSleepMinutes）
  const totalSleepMin =
    hints.totalSleepMinutes && hints.totalSleepMinutes > 0
      ? hints.totalSleepMinutes
      : timeInBedMinutes
        ? Math.max(30, Math.round(timeInBedMinutes * (asleepPx / Math.max(1, asleepPx + awakePx))))
        : 420;

  const deepMinutes = Math.round((totalSleepMin * deepPct) / 100);
  const remMinutes = Math.round((totalSleepMin * remPct) / 100);
  const lightMinutes = Math.max(0, totalSleepMin - deepMinutes - remMinutes);

  // 估算深睡连续性（0~100）：结合最长深睡连续块时长与深睡块碎片化程度
  const bedDurationForSegs = timeInBedMinutes ?? Math.round((totalSleepMin * (asleepPx + awakePx)) / asleepPx);
  const longestDeepPx = deepBlockLens.length > 0 ? Math.max(...deepBlockLens) : 0;
  const longestDeepRatio = deepPx > 0 ? longestDeepPx / deepPx : 0;
  const longestDeepMin = (longestDeepPx / Math.max(1, stages.length)) * bedDurationForSegs;
  const rawContinuity =
    deepBlockLens.length === 0
      ? 50
      : Math.round(
          Math.min(
            98,
            Math.max(
              45,
              61 + longestDeepRatio * 34 + Math.min(20, longestDeepMin * 0.28) - Math.max(0, deepBlockLens.length - 2) * 3.5
            )
          )
        );

  const stageSegments: SleepStageSegment[] = pixelSegs
    .filter((s) => s.len >= 2)
    .map((s) => ({
      startMin: Math.round((s.startIdx / stages.length) * bedDurationForSegs),
      endMin: Math.round((s.endIdx / stages.length) * bedDurationForSegs),
      stage: s.stage
    }))
    .filter((s) => s.endMin > s.startMin);

  // ==================== 5. 定位底部粉红心率卡片 & 扫描夜间心率红线 ====================
  let pillTopY = Math.min(height - 1, Math.round(height * 0.555));
  const pillScanStart = Math.min(height - 1, deepBotY + Math.round(height * 0.08));
  const pillScanEnd = Math.min(height - 1, Math.round(height * 0.82));
  for (let y = pillScanStart; y <= pillScanEnd; y += 1) {
    let pinkCnt = 0;
    for (let x = boxLeft; x <= boxRight; x += 2) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (isPinkSummaryPill(r, g, b)) pinkCnt += 1;
    }
    if (pinkCnt > ((boxRight - boxLeft) / 2) * 0.45) {
      pillTopY = y;
      break;
    }
  }

  const hrSearchTop = Math.min(pillTopY - 12, deepBotY + Math.max(18, Math.round(height * 0.038)));
  const hrSearchBottom = Math.max(hrSearchTop + 10, pillTopY - Math.max(24, Math.round(height * 0.038)));

  // 逐列扫描心率红线像素 Y 坐标（范围与睡眠波形 [waveXStart, waveXEnd] 完全对齐！）
  const hrRawY: Array<number | null> = new Array(stages.length).fill(null);
  let hrHitCols = 0;

  for (let i = 0; i < stages.length; i += 1) {
    const x = waveXStart + i;
    const ys: number[] = [];
    for (let y = hrSearchTop; y <= hrSearchBottom; y += 1) {
      const [r, g, b] = getPixel(rgba, width, x, y);
      if (isHrCrimson(r, g, b)) {
        ys.push(y);
      }
    }
    if (ys.length > 0 && ys.length <= 28) {
      hrRawY[i] = median(ys);
      hrHitCols += 1;
    }
  }

  // 对心率曲线做轻度线性插值填补缺失列
  const hrDetected = hrHitCols >= Math.max(18, stages.length * 0.35);
  let avgHr: number | undefined;
  let first2hAvgHr: number | undefined;
  let deepSleepAvgHr: number | undefined;
  let remAvgHr: number | undefined;
  let hrNadirOffsetMin: number | undefined;
  let hrNadirTime: string | undefined;
  let hrDipLatencyMin: number | undefined;
  let hrCurveType: HRCurveType | undefined;
  let hrCurveReason: string | undefined;
  let resolvedMinHr = hints.minHr;
  let resolvedMaxHr = hints.maxHr;
  const hrSeries: SleepHRPoint[] = [];

  if (hrDetected) {
    const validYs = hrRawY.filter((v): v is number => v !== null);
    const minY = Math.min(...validYs); // 像素最靠上 = 最高心率
    const maxY = Math.max(...validYs); // 像素最靠下 = 最低心率
    const ySpan = Math.max(1, maxY - minY);

    // 若未传入文字极值，用默认生理范围兜底
    const hiBpm = resolvedMaxHr ?? 78;
    const loBpm = resolvedMinHr ?? 50;
    resolvedMinHr = loBpm;
    resolvedMaxHr = hiBpm;

    const colBpm: Array<number | null> = hrRawY.map((py) => {
      if (py === null) return null;
      const ratio = (py - minY) / ySpan; // 0 = maxHr, 1 = minHr
      return hiBpm - ratio * (hiBpm - loBpm);
    });

    // 插值补全小缺口
    for (let i = 0; i < colBpm.length; i += 1) {
      if (colBpm[i] !== null) continue;
      let l = i - 1;
      while (l >= 0 && colBpm[l] === null) l -= 1;
      let r = i + 1;
      while (r < colBpm.length && colBpm[r] === null) r += 1;
      if (l >= 0 && r < colBpm.length) {
        const t = (i - l) / (r - l);
        colBpm[i] = colBpm[l]! * (1 - t) + colBpm[r]! * t;
      } else if (l >= 0) {
        colBpm[i] = colBpm[l];
      } else if (r < colBpm.length) {
        colBpm[i] = colBpm[r];
      }
    }

    const allBpms: number[] = [];
    const first2hBpms: number[] = [];
    const deepBpms: number[] = [];
    const remBpms: number[] = [];

    let nadirIdx = 0;
    let nadirVal = Infinity;

    for (let i = 0; i < colBpm.length; i += 1) {
      const bpm = colBpm[i];
      if (bpm === null) continue;
      const offsetMin = (i / Math.max(1, colBpm.length - 1)) * bedDurationForSegs;
      allBpms.push(bpm);
      if (offsetMin <= 120) first2hBpms.push(bpm);
      if (stages[i] === 'deep') deepBpms.push(bpm);
      if (stages[i] === 'rem') remBpms.push(bpm);
      if (bpm < nadirVal) {
        nadirVal = bpm;
        nadirIdx = i;
      }
    }

    avgHr = Math.round(mean(allBpms) * 10) / 10;
    first2hAvgHr = first2hBpms.length > 0 ? Math.round(mean(first2hBpms) * 10) / 10 : avgHr;
    deepSleepAvgHr = deepBpms.length > 0 ? Math.round(mean(deepBpms) * 10) / 10 : undefined;
    remAvgHr = remBpms.length > 0 ? Math.round(mean(remBpms) * 10) / 10 : undefined;

    hrNadirOffsetMin = Math.round((nadirIdx / Math.max(1, colBpm.length - 1)) * bedDurationForSegs);
    if (fallAsleepMinAbs !== undefined) {
      hrNadirTime = formatMinutesAsClock(fallAsleepMinAbs + hrNadirOffsetMin);
    }

    // 计算心率降温潜伏期：首次连续 15 分钟稳定降到低位恢复阈值（minHr + 0.30 * (avgHr - minHr) + 1.5）以下的时间
    const dipThreshold = loBpm + Math.max(2.5, (avgHr - loBpm) * 0.55);
    const windowCols = Math.max(3, Math.round((12 / Math.max(60, bedDurationForSegs)) * colBpm.length));
    let foundDipIdx = nadirIdx;
    for (let i = 0; i <= colBpm.length - windowCols; i += 1) {
      let ok = true;
      for (let j = 0; j < windowCols; j += 1) {
        if ((colBpm[i + j] ?? 999) > dipThreshold) {
          ok = false;
          break;
        }
      }
      if (ok) {
        foundDipIdx = i;
        break;
      }
    }
    hrDipLatencyMin = Math.round((foundDipIdx / Math.max(1, colBpm.length - 1)) * bedDurationForSegs);

    // 统计夜间心率剧烈尖峰次数（局部高于均值 +8 bpm 的独立峰）
    let spikeCount = 0;
    let inSpike = false;
    const spikeThreshold = avgHr + 7.5;
    for (let i = 0; i < colBpm.length; i += 1) {
      const isHigh = (colBpm[i] ?? 0) >= spikeThreshold;
      if (isHigh && !inSpike) {
        spikeCount += 1;
        inSpike = true;
      } else if (!isHigh) {
        inSpike = false;
      }
    }

    // 下采样为 48 个紧凑点用于回放与双轴耦合绘图，并基于完整曲线执行 5 型形态学判型
    const sampleCount = 48;
    for (let k = 0; k < sampleCount; k += 1) {
      const idx = Math.round((k / (sampleCount - 1)) * (colBpm.length - 1));
      const bpm = colBpm[idx];
      if (bpm !== null) {
        hrSeries.push({
          offsetMin: Math.round((idx / Math.max(1, colBpm.length - 1)) * bedDurationForSegs),
          bpm: Math.round(bpm * 10) / 10
        });
      }
    }

    const classified = classifyHRCurveWithReason({
      minHr: loBpm,
      maxHr: hiBpm,
      avgHr,
      first2hAvgHr,
      nadirFraction: nadirIdx / Math.max(1, colBpm.length - 1),
      awakeCount,
      spikeCount,
      personalMinHrBaseline: hints.personalMinHrBaseline,
      hrSeries,
      fallAsleepTime
    });
    hrCurveType = classified.curveType;
    hrCurveReason = classified.reason;
  } else {
    notes.push('未检测到清晰的红色心率曲线（可确认截图中包含心率折线区）');
  }

  const confidence: 'high' | 'medium' | 'low' =
    hrDetected && fallAsleepTime && deepPct > 0 && lightPct > 0
      ? 'high'
      : deepPct > 0 || hrDetected
        ? 'medium'
        : 'low';

  return {
    success: true,
    detectedChartBox: {
      left: boxLeft,
      right: boxRight,
      hypnoTop,
      hypnoBottom,
      hrTop: hrSearchTop,
      hrBottom: hrSearchBottom
    },
    fallAsleepTime,
    wakeUpTime,
    timeInBedMinutes,
    deepPct,
    lightPct,
    remPct,
    deepMinutes,
    lightMinutes,
    remMinutes,
    awakeCount,
    deepContinuity: rawContinuity,
    stageSegments,
    hrDetected,
    minHr: resolvedMinHr,
    maxHr: resolvedMaxHr,
    avgHr,
    first2hAvgHr,
    deepSleepAvgHr,
    remAvgHr,
    hrNadirOffsetMin,
    hrNadirTime,
    hrDipLatencyMin,
    hrCurveType,
    hrCurveReason,
    hrSeries,
    confidence,
    notes
  };
}

/**
 * 浏览器端便捷入口：将上传的华为图2 File 绘制到离屏 Canvas 并调用像素扫描引擎。
 */
export async function digitizeHuaweiImage2FromFile(
  file: File,
  hints: Image2DigitizeHints = {}
): Promise<Image2DigitizeResult> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('睡眠截图读取失败，请重新选择图片'));
      el.src = objectUrl;
    });

    // 缩放到宽度约 520px 左右，兼顾手机端极速扫描（<30ms）与像素边缘锐利度
    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;
    const targetW = origW > 640 ? 520 : origW;
    const targetH = Math.max(1, Math.round((origH * targetW) / Math.max(1, origW)));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('当前浏览器不支持 Canvas 像素扫描');
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    return digitizeHuaweiImage2Pixels(imgData.data, targetW, targetH, hints);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
