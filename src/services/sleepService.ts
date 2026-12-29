import { db, type QingJiDB } from '../db/database';
import type {
  AIConfig,
  DrinkLog,
  HRCurveType,
  SleepConfounder,
  SleepHRPoint,
  SleepRecord,
  SleepSource,
  SleepStageSegment
} from '../types';
import { addDaysToDateString, getLocalDateString, isValidDateString, parseLocalDateParts } from '../utils/date';
import { generateId } from './ledgerService';
import { computeTotalCaffeineAt } from './drinkService';
import { compressImageForAI } from './aiService';
import {
  classifyHRCurveType,
  digitizeHuaweiImage2FromFile,
  type Image2DigitizeResult
} from '../utils/huaweiSleepDigitizer';

export const HR_CURVE_META: Record<
  HRCurveType,
  { label: string; enLabel: string; color: string; summary: string }
> = {
  hammock: {
    label: '吊床型 · 最佳恢复',
    enLabel: 'Hammock',
    color: '#00A087',
    summary: '前半夜心率稳步探底，副交感神经修复充分，咖啡因或压力无明显残余干扰。'
  },
  downward_slope: {
    label: '缓降斜坡 · 代谢延迟',
    enLabel: 'Downward Slope',
    color: '#F39B7F',
    summary: '入睡前 2 小时心率偏高、探底偏晚，常见于晚间咖啡因代谢延迟、宵夜或睡前高度用脑。'
  },
  elevated: {
    label: '高位平台 · 疲劳预警',
    enLabel: 'Elevated',
    color: '#E64B35',
    summary: '整晚最低心率较个人基线抬升 ≥ 4 bpm，提示近期疲劳累积、压力偏大或轻度免疫应激。'
  },
  fragmented: {
    label: '锯齿波动 · 睡眠易醒',
    enLabel: 'Fragmented',
    color: '#8491B4',
    summary: '夜间清醒或心率骤升次数偏多，深睡被切碎，建议排查咖啡因摄入时间与睡眠环境。'
  }
};

export const SLEEP_CONFOUNDER_META: Record<SleepConfounder, { label: string }> = {
  ddl: { label: '熬夜赶工 / DDL' },
  exercise: { label: '剧烈运动' },
  alcohol: { label: '饮酒' },
  illness: { label: '感冒 / 身体不适' },
  stress: { label: '焦虑 / 高压力' },
  late_meal: { label: '宵夜 / 睡前进食' }
};

export const SLEEP_CONFOUNDER_ORDER: SleepConfounder[] = [
  'ddl',
  'exercise',
  'late_meal',
  'stress',
  'alcohol',
  'illness'
];

export interface HuaweiVisionTextExtract {
  date?: string;
  totalSleepMinutes?: number;
  fallAsleepTime?: string;
  wakeUpTime?: string;
  xAxisTicks?: string[];
  minHr?: number;
  maxHr?: number;
  minSpo2?: number;
  maxSpo2?: number;
  sleepScore?: number;
  breathingQuality?: number;
  deepPct?: number;
  lightPct?: number;
  remPct?: number;
  awakeCount?: number;
  deepContinuity?: number;
}

export interface SleepDraft {
  id: string;
  fileName?: string;
  previewDataUrl?: string;
  date: string;
  fallAsleepTime: string;
  wakeUpTime: string;
  totalSleepMinutes: number;
  deepPct: number;
  lightPct: number;
  remPct: number;
  awakeCount: number;
  deepContinuity?: number;
  sleepScore?: number;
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
  minSpo2?: number;
  maxSpo2?: number;
  breathingQuality?: number;
  hrSeries?: SleepHRPoint[];
  stageSegments?: SleepStageSegment[];
  confounders: SleepConfounder[];
  subjectiveFeeling?: number;
  source: SleepSource;
  note: string;
  engineStatus: {
    aiOk: boolean;
    aiMessage: string;
    pixelOk: boolean;
    pixelConfidence: 'high' | 'medium' | 'low';
    pixelNotes: string[];
  };
}

/**
 * 将醒来日期（YYYY-MM-DD）与入睡/醒来时刻（HH:mm）精确换算为本地毫秒时间戳。
 * 例：date = 2026-10-28, fallAsleepTime = "23:40", wakeUpTime = "07:30" -> fallAsleep 在 10-27 23:40。
 * 例：date = 2026-10-28, fallAsleepTime = "00:34", wakeUpTime = "08:25" -> fallAsleep 在 10-28 00:34。
 */
export function buildSleepTimestamps(
  wakeDate: string,
  fallAsleepTime: string,
  wakeUpTime: string
): { fallAsleepAt: number; wakeUpAt: number } {
  const parseClock = (t: string, fallbackH: number, fallbackM: number) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
    if (!m) return { h: fallbackH, m: fallbackM };
    return {
      h: Math.min(23, Math.max(0, Number(m[1]))),
      m: Math.min(59, Math.max(0, Number(m[2])))
    };
  };

  const wParts = parseLocalDateParts(wakeDate);
  const wakeClock = parseClock(wakeUpTime, 8, 0);
  const fallClock = parseClock(fallAsleepTime, 1, 0);

  const wakeUpAt = new Date(wParts.year, wParts.month - 1, wParts.day, wakeClock.h, wakeClock.m, 0, 0).getTime();

  // 若入睡钟点晚于醒来钟点（如 23:30 睡、07:30 醒），说明入睡属于前一天
  const fallMins = fallClock.h * 60 + fallClock.m;
  const wakeMins = wakeClock.h * 60 + wakeClock.m;
  const fallDateStr = fallMins > wakeMins ? addDaysToDateString(wakeDate, -1) : wakeDate;
  const fParts = parseLocalDateParts(fallDateStr);
  const fallAsleepAt = new Date(fParts.year, fParts.month - 1, fParts.day, fallClock.h, fallClock.m, 0, 0).getTime();

  return { fallAsleepAt, wakeUpAt };
}

/** 格式化分钟时长，例如 448 -> "7h 28m" 或 "7小时28分" */
export function formatSleepDuration(minutes: number, compact = true): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (compact) {
    return m === 0 ? `${h}h` : `${h}h ${String(m).padStart(2, '0')}m`;
  }
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分钟`;
}

/**
 * 透明客观睡眠综合指数（0~100），用于图2未包含华为总分时提供稳定可比评分：
 * - 时长（40分）：7~8.5h 满分，低于 6h 阶梯扣分
 * - 深睡占比（25分）：20%~35% 满分
 * - REM 占比（15分）：15%~25% 满分
 * - 清醒次数（10分）：0~1 次满分，每多 1 次扣 3.5 分
 * - 深睡连续性（10分）：>= 75 满分
 */
export function computeObjectiveSleepScore(params: {
  totalSleepMinutes: number;
  deepPct: number;
  remPct: number;
  awakeCount: number;
  deepContinuity?: number;
}): number {
  const { totalSleepMinutes, deepPct, remPct, awakeCount, deepContinuity = 75 } = params;
  const hours = totalSleepMinutes / 60;
  let durScore = 40;
  if (hours < 7) {
    durScore = Math.max(10, 40 - (7 - hours) * 11);
  } else if (hours > 9.5) {
    durScore = Math.max(24, 40 - (hours - 9.5) * 6);
  }

  let deepScore = 25;
  if (deepPct < 20) {
    deepScore = Math.max(6, 25 - (20 - deepPct) * 1.1);
  } else if (deepPct > 45) {
    deepScore = Math.max(16, 25 - (deepPct - 45) * 0.5);
  }

  let remScore = 15;
  if (remPct < 15) {
    remScore = Math.max(4, 15 - (15 - remPct) * 0.9);
  } else if (remPct > 32) {
    remScore = Math.max(10, 15 - (remPct - 32) * 0.4);
  }

  const awakeScore = awakeCount <= 1 ? 10 : Math.max(0, 10 - (awakeCount - 1) * 3.5);
  const contScore = deepContinuity >= 75 ? 10 : Math.max(2, (deepContinuity / 75) * 10);

  return Math.round(Math.min(100, Math.max(30, durScore + deepScore + remScore + awakeScore + contScore)));
}

/** 计算个人静息心率基线（近 14 晚有效 minHr 中位数） */
export function computePersonalHrBaseline(records: SleepRecord[]): {
  baselineMinHr: number | null;
  sampleCount: number;
} {
  const recentMins = records
    .filter((r) => typeof r.minHr === 'number' && r.minHr > 30 && r.minHr < 110)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 14)
    .map((r) => r.minHr!);

  if (recentMins.length < 3) {
    return { baselineMinHr: null, sampleCount: recentMins.length };
  }
  const sorted = [...recentMins].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return { baselineMinHr: Math.round(med * 10) / 10, sampleCount: recentMins.length };
}

/** 结合饮品记录，计算该晚实际入睡时刻的体内咖啡因残余量（mg） */
export function computeBedtimeCaffeineForSleep(
  record: Pick<SleepRecord, 'fallAsleepAt'>,
  drinkLogs: DrinkLog[],
  halfLifeHours = 5.0
): number {
  if (drinkLogs.length === 0) return 0;
  return Math.round(computeTotalCaffeineAt(drinkLogs, record.fallAsleepAt, halfLifeHours) * 10) / 10;
}

/** 宽容解析视觉模型返回的华为睡眠图2 JSON */
export function parseHuaweiVisionJson(rawText: string, todayStr = getLocalDateString()): HuaweiVisionTextExtract {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) {
      throw new Error('AI 未返回有效 JSON 结构');
    }
    obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  }

  const num = (v: unknown): number | undefined => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
      const m = /-?\d+(?:\.\d+)?/.exec(v);
      if (m) return Number(m[0]);
    }
    return undefined;
  };

  const clockStr = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const m = /(\d{1,2}):(\d{2})/.exec(v.trim());
    if (!m) return undefined;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh > 23 || mm > 59) return undefined;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };

  // 日期解析：支持 "2026-10-28" 或 "10月28日" / "10-28"
  let date: string | undefined;
  if (typeof obj.date === 'string') {
    const rawDate = obj.date.trim();
    if (isValidDateString(rawDate)) {
      date = rawDate;
    } else {
      const md = /(\d{1,2})\s*[月/.-]\s*(\d{1,2})/.exec(rawDate);
      if (md) {
        const curYear = Number(todayStr.slice(0, 4));
        const mm = String(Number(md[1])).padStart(2, '0');
        const dd = String(Number(md[2])).padStart(2, '0');
        const candidate = `${curYear}-${mm}-${dd}`;
        if (isValidDateString(candidate)) {
          // 若识别出 12 月而当前是 1 月，则归属上一年
          const curMonth = Number(todayStr.slice(5, 7));
          date = Number(mm) > curMonth + 1 ? `${curYear - 1}-${mm}-${dd}` : candidate;
        }
      }
    }
  }

  // 时长解析：优先 totalSleepMinutes，兼容 hours + minutes 或 "7小时28分钟" / "6小时"
  let totalSleepMinutes = num(obj.totalSleepMinutes);
  if (!totalSleepMinutes || totalSleepMinutes <= 0) {
    const h = num(obj.hours);
    const m = num(obj.minutes) ?? 0;
    if (h !== undefined && h >= 0) {
      totalSleepMinutes = Math.round(h * 60 + m);
    } else if (typeof obj.durationText === 'string') {
      const hm = /(\d+)\s*小时(?:\s*(\d+)\s*分)?/.exec(obj.durationText);
      if (hm) {
        totalSleepMinutes = Number(hm[1]) * 60 + (hm[2] ? Number(hm[2]) : 0);
      }
    }
  }
  if (totalSleepMinutes !== undefined) {
    totalSleepMinutes = Math.round(totalSleepMinutes);
    if (totalSleepMinutes < 30 || totalSleepMinutes > 1200) totalSleepMinutes = undefined;
  }

  // X 轴时间刻度解析
  let xAxisTicks: string[] | undefined;
  if (Array.isArray(obj.xAxisTicks)) {
    const ticks = obj.xAxisTicks.map(clockStr).filter((v): v is string => Boolean(v));
    if (ticks.length >= 2) xAxisTicks = ticks;
  }

  const minHr = num(obj.minHr);
  const maxHr = num(obj.maxHr);
  const minSpo2 = num(obj.minSpo2);
  const maxSpo2 = num(obj.maxSpo2);

  return {
    date,
    totalSleepMinutes,
    fallAsleepTime: clockStr(obj.fallAsleepTime),
    wakeUpTime: clockStr(obj.wakeUpTime),
    xAxisTicks,
    minHr: minHr && minHr >= 30 && minHr <= 140 ? Math.round(minHr) : undefined,
    maxHr: maxHr && maxHr >= 40 && maxHr <= 200 ? Math.round(maxHr) : undefined,
    minSpo2: minSpo2 && minSpo2 >= 60 && minSpo2 <= 100 ? Math.round(minSpo2) : undefined,
    maxSpo2: maxSpo2 && maxSpo2 >= 60 && maxSpo2 <= 100 ? Math.round(maxSpo2) : undefined,
    sleepScore: num(obj.sleepScore),
    breathingQuality: num(obj.breathingQuality),
    deepPct: num(obj.deepPct),
    lightPct: num(obj.lightPct),
    remPct: num(obj.remPct),
    awakeCount: num(obj.awakeCount),
    deepContinuity: num(obj.deepContinuity)
  };
}

/** 调用已配置的视觉大模型提取华为睡眠图2中的所有清晰文字字段 */
export async function extractHuaweiSleepTextWithAI(
  config: AIConfig,
  imageDataUrl: string,
  todayStr = getLocalDateString()
): Promise<HuaweiVisionTextExtract> {
  if (!config.apiKey.trim()) {
    throw new Error('尚未配置 AI API Key');
  }
  if (!config.baseUrl.trim() || !config.model.trim()) {
    throw new Error('请先完善 AI 接口地址与模型名称');
  }
  if (!config.supportsVision) {
    throw new Error(`当前模型（${config.model}）未开启多模态识图，请在设置中切换支持视觉的模型（如 deepseek-flash）`);
  }

  const currentYear = todayStr.slice(0, 4);
  const systemPrompt = [
    `你是华为运动健康「睡眠期间健康数据」（图2）高精度 OCR 结构化提取助手。当前日期是 ${todayStr}（年份 ${currentYear}）。`,
    '你只需要准确读取图片上的**文字数字与横轴刻度**（不要猜测波形面积占比），严格输出单对象 JSON：',
    '{"date":"YYYY-MM-DD","totalSleepMinutes":448,"hours":7,"minutes":28,"xAxisTicks":["23:00","01:00","03:00","05:00","07:00"],"minHr":49,"maxHr":79,"minSpo2":97,"maxSpo2":99,"fallAsleepTime":"可选HH:mm","wakeUpTime":"可选HH:mm","sleepScore":null,"deepPct":null,"lightPct":null,"remPct":null,"awakeCount":null}',
    '关键规则：',
    `1) 页面左上角日期如「10月28日 周三」转换为 "${currentYear}-10-28"；`,
    '2) 夜间睡眠如「7 小时 28 分钟」-> totalSleepMinutes=448；如「6 小时」（无分钟）-> totalSleepMinutes=360, hours=6, minutes=0；',
    '3) xAxisTicks 按从左到右顺序列出心率图下方所有时间刻度（例如 ["00:00","02:00","04:00","06:00"] 或 ["23:00","01:00","03:00","05:00","07:00"]）；',
    '4) 粉色卡片「睡眠心率 49-79 次/分钟」-> minHr=49, maxHr=79；下方「睡眠血氧饱和度 97-99%」-> minSpo2=97, maxSpo2=99；',
    '5) 若图片中未显示某字段（例如图2没有文字写深睡%或入睡时刻），该字段直接省略或填 null，绝不要瞎猜；不要输出任何多余解释。'
  ].join('\n');

  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: config.model.trim(),
        temperature: 0.05,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: '请精确读取这张华为运动健康睡眠截图中的日期、夜间睡眠时长、心率横轴刻度、睡眠心率范围和血氧范围，输出纯 JSON。'
              },
              {
                type: 'image_url',
                image_url: { url: imageDataUrl }
              }
            ]
          }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`AI 服务返回错误 (${res.status}): ${errBody.slice(0, 120) || res.statusText}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('AI 未返回有效内容');

    return parseHuaweiVisionJson(content, todayStr);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('视觉模型请求超时（30秒）');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 华为睡眠图 2 双引擎解析主入口：
 * Engine A: deepseek-flash（或用户配置的视觉模型）精准读出文字（日期、时长、X 轴刻度、心率极值、血氧）
 * Engine B: 本地 Canvas 像素扫描仪（0ms 离线算力）精准扫出深睡/浅睡/REM 比例、清醒次数、深睡连续性、整晚心率曲线与生理分型
 * 即使断网或未配 AI，Engine B 依然工作并产出可编辑草稿！
 */
export async function parseHuaweiImage2DualEngine(params: {
  file: File;
  aiConfig: AIConfig | null;
  personalMinHrBaseline?: number;
  todayStr?: string;
}): Promise<SleepDraft> {
  const { file, aiConfig, personalMinHrBaseline } = params;
  const todayStr = params.todayStr ?? getLocalDateString();

  // 1. 压缩图片供预览与视觉模型上传
  const previewDataUrl = await compressImageForAI(file);

  // 2. Engine A：尝试调用视觉模型读取文字字段
  let aiText: HuaweiVisionTextExtract = {};
  let aiOk = false;
  let aiMessage = '未配置视觉 AI，已使用本地像素引擎';

  if (aiConfig && aiConfig.apiKey.trim() && aiConfig.supportsVision) {
    try {
      aiText = await extractHuaweiSleepTextWithAI(aiConfig, previewDataUrl, todayStr);
      aiOk = true;
      aiMessage = `已由 ${aiConfig.model} 读取文字参数`;
    } catch (err) {
      aiOk = false;
      aiMessage = err instanceof Error ? `AI 读字失败（已切本地像素兜底）：${err.message}` : 'AI 读字失败';
    }
  }

  // 3. Engine B：用 AI 读到的刻度与心率极值作为像素校准锚点，运行本地像素扫描仪
  let pixelRes: Image2DigitizeResult | null = null;
  try {
    pixelRes = await digitizeHuaweiImage2FromFile(file, {
      totalSleepMinutes: aiText.totalSleepMinutes,
      xAxisTicks: aiText.xAxisTicks,
      minHr: aiText.minHr,
      maxHr: aiText.maxHr,
      personalMinHrBaseline
    });
  } catch (err) {
    pixelRes = {
      success: false,
      detectedChartBox: null,
      deepPct: 22,
      lightPct: 60,
      remPct: 18,
      deepMinutes: 92,
      lightMinutes: 252,
      remMinutes: 76,
      awakeCount: 0,
      deepContinuity: 75,
      stageSegments: [],
      hrDetected: false,
      hrSeries: [],
      confidence: 'low',
      notes: [err instanceof Error ? err.message : '像素扫描异常']
    };
  }

  // 4. 融合双引擎结果
  const date = aiText.date ?? todayStr;
  const totalSleepMinutes = aiText.totalSleepMinutes ?? (pixelRes.success ? pixelRes.deepMinutes + pixelRes.lightMinutes + pixelRes.remMinutes : 420);
  const fallAsleepTime = aiText.fallAsleepTime ?? pixelRes.fallAsleepTime ?? '01:00';
  const wakeUpTime = aiText.wakeUpTime ?? pixelRes.wakeUpTime ?? '08:00';

  const deepPct =
    typeof aiText.deepPct === 'number' && aiText.deepPct > 0
      ? Math.round(aiText.deepPct)
      : pixelRes.success
        ? pixelRes.deepPct
        : 22;
  const remPct =
    typeof aiText.remPct === 'number' && aiText.remPct > 0
      ? Math.round(aiText.remPct)
      : pixelRes.success
        ? pixelRes.remPct
        : 18;
  const lightPct =
    typeof aiText.lightPct === 'number' && aiText.lightPct > 0
      ? Math.round(aiText.lightPct)
      : Math.max(0, 100 - deepPct - remPct);

  const awakeCount =
    typeof aiText.awakeCount === 'number' ? Math.max(0, Math.round(aiText.awakeCount)) : pixelRes.awakeCount;
  const deepContinuity =
    typeof aiText.deepContinuity === 'number'
      ? Math.round(aiText.deepContinuity)
      : pixelRes.success
        ? pixelRes.deepContinuity
        : 75;

  const minHr = aiText.minHr ?? pixelRes.minHr;
  const maxHr = aiText.maxHr ?? pixelRes.maxHr;

  const sleepScore =
    typeof aiText.sleepScore === 'number'
      ? Math.round(aiText.sleepScore)
      : computeObjectiveSleepScore({
          totalSleepMinutes,
          deepPct,
          remPct,
          awakeCount,
          deepContinuity
        });

  return {
    id: generateId('sleep_draft'),
    fileName: file.name,
    previewDataUrl,
    date,
    fallAsleepTime,
    wakeUpTime,
    totalSleepMinutes,
    deepPct,
    lightPct,
    remPct,
    awakeCount,
    deepContinuity,
    sleepScore,
    minHr,
    maxHr,
    avgHr: pixelRes.avgHr,
    first2hAvgHr: pixelRes.first2hAvgHr,
    deepSleepAvgHr: pixelRes.deepSleepAvgHr,
    remAvgHr: pixelRes.remAvgHr,
    hrNadirOffsetMin: pixelRes.hrNadirOffsetMin,
    hrNadirTime: pixelRes.hrNadirTime,
    hrDipLatencyMin: pixelRes.hrDipLatencyMin,
    hrCurveType:
      pixelRes.hrCurveType ??
      (minHr && maxHr && pixelRes.avgHr
        ? classifyHRCurveType({
            minHr,
            maxHr,
            avgHr: pixelRes.avgHr,
            first2hAvgHr: pixelRes.first2hAvgHr ?? pixelRes.avgHr,
            nadirFraction: 0.4,
            awakeCount,
            spikeCount: 0,
            personalMinHrBaseline
          })
        : undefined),
    minSpo2: aiText.minSpo2,
    maxSpo2: aiText.maxSpo2,
    breathingQuality: aiText.breathingQuality,
    hrSeries: pixelRes.hrSeries.length > 0 ? pixelRes.hrSeries : undefined,
    stageSegments: pixelRes.stageSegments.length > 0 ? pixelRes.stageSegments : undefined,
    confounders: [],
    source: 'huawei_img2',
    note: '',
    engineStatus: {
      aiOk,
      aiMessage,
      pixelOk: pixelRes.success,
      pixelConfidence: pixelRes.confidence,
      pixelNotes: pixelRes.notes
    }
  };
}

export interface UpsertSleepInput {
  id?: string;
  date: string;
  fallAsleepTime: string;
  wakeUpTime: string;
  totalSleepMinutes: number;
  deepPct: number;
  lightPct: number;
  remPct: number;
  awakeCount: number;
  deepContinuity?: number;
  sleepScore?: number;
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
  minSpo2?: number;
  maxSpo2?: number;
  breathingQuality?: number;
  hrSeries?: SleepHRPoint[];
  stageSegments?: SleepStageSegment[];
  confounders?: SleepConfounder[];
  subjectiveFeeling?: number;
  source?: SleepSource;
  note?: string;
}

/** 新增或按同日期覆盖更新睡眠记录（保证每天只有一条干净的夜间睡眠主记录） */
export async function upsertSleepRecord(
  input: UpsertSleepInput,
  targetDb: QingJiDB = db
): Promise<SleepRecord> {
  if (!isValidDateString(input.date)) {
    throw new Error('请选择有效的睡眠日期');
  }
  const totalSleepMinutes = Math.max(30, Math.round(input.totalSleepMinutes));
  const deepPct = Math.min(100, Math.max(0, Math.round(input.deepPct)));
  const remPct = Math.min(100 - deepPct, Math.max(0, Math.round(input.remPct)));
  const lightPct = Math.max(0, 100 - deepPct - remPct);

  const deepMinutes = Math.round((totalSleepMinutes * deepPct) / 100);
  const remMinutes = Math.round((totalSleepMinutes * remPct) / 100);
  const lightMinutes = Math.max(0, totalSleepMinutes - deepMinutes - remMinutes);

  const { fallAsleepAt, wakeUpAt } = buildSleepTimestamps(input.date, input.fallAsleepTime, input.wakeUpTime);
  const now = Date.now();

  // 若未传 id，检查同一日期是否已有记录，有则原地更新避免重复
  let existing: SleepRecord | undefined;
  if (input.id) {
    existing = await targetDb.sleepRecords.get(input.id);
  } else {
    existing = await targetDb.sleepRecords.where('date').equals(input.date).first();
  }

  const sleepScore =
    typeof input.sleepScore === 'number' && Number.isFinite(input.sleepScore)
      ? Math.min(100, Math.max(0, Math.round(input.sleepScore)))
      : computeObjectiveSleepScore({
          totalSleepMinutes,
          deepPct,
          remPct,
          awakeCount: Math.max(0, Math.round(input.awakeCount)),
          deepContinuity: input.deepContinuity
        });

  const record: SleepRecord = {
    id: existing?.id ?? input.id ?? generateId('sleep'),
    date: input.date,
    fallAsleepTime: input.fallAsleepTime,
    wakeUpTime: input.wakeUpTime,
    fallAsleepAt,
    wakeUpAt,
    totalSleepMinutes,
    deepPct,
    lightPct,
    remPct,
    deepMinutes,
    lightMinutes,
    remMinutes,
    awakeCount: Math.max(0, Math.round(input.awakeCount)),
    deepContinuity: input.deepContinuity !== undefined ? Math.round(input.deepContinuity) : undefined,
    sleepScore,
    minHr: input.minHr,
    maxHr: input.maxHr,
    avgHr: input.avgHr,
    first2hAvgHr: input.first2hAvgHr,
    deepSleepAvgHr: input.deepSleepAvgHr,
    remAvgHr: input.remAvgHr,
    hrNadirOffsetMin: input.hrNadirOffsetMin,
    hrNadirTime: input.hrNadirTime,
    hrDipLatencyMin: input.hrDipLatencyMin,
    hrCurveType: input.hrCurveType,
    minSpo2: input.minSpo2,
    maxSpo2: input.maxSpo2,
    breathingQuality: input.breathingQuality,
    hrSeries: input.hrSeries,
    stageSegments: input.stageSegments,
    confounders: input.confounders && input.confounders.length > 0 ? input.confounders : undefined,
    subjectiveFeeling: input.subjectiveFeeling,
    source: input.source ?? existing?.source ?? 'manual',
    note: (input.note ?? '').trim(),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };

  await targetDb.sleepRecords.put(record);
  return record;
}

export async function deleteSleepRecord(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.sleepRecords.delete(id);
}
