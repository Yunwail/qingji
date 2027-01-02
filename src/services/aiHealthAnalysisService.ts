import type {
  AIConfig,
  AppPreferences,
  ConsumableItem,
  DailyCheckIn,
  DrinkLog,
  DrinkResistLog,
  SleepRecord
} from '../types';
import type { AnalysisChatMessage } from './aiAnalysisService';
import {
  computeCaffeineRealtimeSnapshot,
  computeDrinkHealthStats,
  computeDrinkPeriodSummary,
  resolveCaffeineSettings
} from './drinkService';
import {
  computePersonalHrBaseline,
  formatSleepDuration,
  HR_CURVE_META,
  SLEEP_CONFOUNDER_META
} from './sleepService';
import {
  buildCaffeineSleepPairs,
  computeDoseTierGroups,
  computeDrinkCutoffTimetable,
  estimatePersonalToleranceLine,
  formatPValueText
} from './toleranceService';
import {
  computeHealthSupplementsOverview,
  computeSupplementItemStats,
  formatScheduleBadge,
  resolveHealthPlan
} from './supplementService';
import { addDaysToDateString, getLocalDateString } from '../utils/date';

export interface HealthSnapshotInput {
  drinkLogs: DrinkLog[];
  drinkResistLogs?: DrinkResistLog[];
  sleepRecords: SleepRecord[];
  consumables: ConsumableItem[];
  dailyCheckIns?: DailyCheckIn[];
  prefs?: Partial<AppPreferences> | null;
  nowMs?: number;
}

export interface HealthContextSummary {
  contextText: string;
  metrics: {
    sleepCount: number;
    avgSleepMinutes14d: number | null;
    avgDeepPct14d: number | null;
    baselineMinHr: number | null;
    dailyAvgCaffeineMg30d: number;
    currentCaffeineMg: number;
    bedtimePredictedMg: number;
    estimatedToleranceMg: number;
    toleranceConfidence: 'collecting' | 'preliminary' | 'high';
    dailySupplementsCount: number;
    adherence30d: number | null;
    alertsCount: number;
    checkInCount30d: number;
    avgEnergy14d: number | null;
    avgMood14d: number | null;
  };
}

/**
 * 构建纯健康领域结构化上下文（完全独立于财务账本，无消费金额干扰），
 * 覆盖：咖啡因实时与30天代谢、华为睡眠与夜间心率曲线、N-of-1 耐受反推、补剂与家庭药箱打卡。
 */
export function buildHealthContextSummary(input: HealthSnapshotInput): HealthContextSummary {
  const nowMs = input.nowMs ?? Date.now();
  const todayStr = getLocalDateString(new Date(nowMs));
  const settings = resolveCaffeineSettings(input.prefs);

  // 1. 咖啡因实时 & 30天统计 & 饮品健康分级与控糖统计
  const realtimeSnap = computeCaffeineRealtimeSnapshot(input.drinkLogs, nowMs, settings);
  const drink14 = computeDrinkPeriodSummary(
    input.drinkLogs,
    14,
    todayStr,
    settings.countModerateAsUnhealthy
  );
  const drink30 = computeDrinkPeriodSummary(
    input.drinkLogs,
    30,
    todayStr,
    settings.countModerateAsUnhealthy
  );
  const drinkHealth = computeDrinkHealthStats(
    input.drinkLogs,
    input.drinkResistLogs ?? [],
    input.prefs,
    todayStr
  );
  const winStart30 = addDaysToDateString(todayStr, -29);
  const recent30Drinks = input.drinkLogs
    .filter((d) => d.caffeineMg > 0 && d.date >= winStart30 && d.date <= todayStr)
    .sort((a, b) => b.consumedAt - a.consumedAt);
  const lateAfter16Count = recent30Drinks.filter((d) => {
    const hh = Number(d.time.split(':')[0] ?? 0);
    return hh >= 16 || hh < 4;
  }).length;
  const topDrinkCounts = new Map<string, { count: number; mg: number }>();
  for (const d of recent30Drinks) {
    const cur = topDrinkCounts.get(d.name) ?? { count: 0, mg: d.caffeineMg };
    cur.count += 1;
    topDrinkCounts.set(d.name, cur);
  }
  const topDrinksStr = Array.from(topDrinkCounts.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 5)
    .map(([name, v]) => `${name}(${v.count}次·${v.mg}mg/杯)`)
    .join('、');

  // 2. 睡眠 & 夜间心率曲线（近 14 晚）
  const sortedSleeps = [...input.sleepRecords].sort((a, b) => b.date.localeCompare(a.date));
  const recent14 = sortedSleeps.slice(0, 14);
  const hrBase = computePersonalHrBaseline(input.sleepRecords);

  const avgSleepMinutes14d =
    recent14.length > 0
      ? Math.round(recent14.reduce((s, r) => s + r.totalSleepMinutes, 0) / recent14.length)
      : null;
  const avgDeepPct14d =
    recent14.length > 0
      ? Math.round(recent14.reduce((s, r) => s + r.deepPct, 0) / recent14.length)
      : null;
  const avgRemPct14d =
    recent14.length > 0
      ? Math.round(recent14.reduce((s, r) => s + r.remPct, 0) / recent14.length)
      : null;
  const avgAwake14d =
    recent14.length > 0
      ? (recent14.reduce((s, r) => s + r.awakeCount, 0) / recent14.length).toFixed(1)
      : null;

  const curveDistribution = recent14.reduce(
    (acc, r) => {
      if (r.hrCurveType) acc[r.hrCurveType] = (acc[r.hrCurveType] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  );

  // 3. N-of-1 咖啡因耐受配对与个人安全线
  const allPairs = buildCaffeineSleepPairs(input.sleepRecords, input.drinkLogs, settings.halfLifeHours);
  const cleanPairs = allPairs.filter((p) => !p.hasConfounder);
  const tolerance = estimatePersonalToleranceLine({
    allSleepRecords: input.sleepRecords,
    pairs: allPairs,
    currentThresholdMg: settings.sleepThresholdMg,
    fallbackBedtime: settings.bedtime
  });
  const tiers = computeDoseTierGroups(cleanPairs);
  const cutoffTable = computeDrinkCutoffTimetable({
    drinkLogs: input.drinkLogs,
    toleranceMg:
      tolerance.confidence === 'collecting' ? settings.sleepThresholdMg : tolerance.estimatedToleranceMg,
    bedtime: tolerance.medianBedtime,
    halfLifeHours: settings.halfLifeHours
  });

  const pairMap = new Map(allPairs.map((p) => [p.sleepId, p]));
  const recentNightLines = sortedSleeps.slice(0, 10).map((r) => {
    const p = pairMap.get(r.id);
    const curve = r.hrCurveType ? HR_CURVE_META[r.hrCurveType].label.split(' · ')[0] : '未分型';
    const conf =
      r.confounders && r.confounders.length > 0
        ? ` [干扰:${r.confounders.map((c) => SLEEP_CONFOUNDER_META[c].label).join('/')}]`
        : '';
    return `  - ${r.date} (${r.fallAsleepTime}→${r.wakeUpTime}, ${formatSleepDuration(r.totalSleepMinutes)}): 深睡${r.deepPct}%/浅睡${r.lightPct}%/REM${r.remPct}%, 清醒${r.awakeCount}次, HR ${r.minHr ?? '--'}-${r.maxHr ?? '--'}(深睡均${r.deepSleepAvgHr ?? '--'}/前2h均${r.first2hAvgHr ?? '--'}, ${curve}), 血氧${r.minSpo2 ?? '--'}-${r.maxSpo2 ?? '--'}%, 入睡残余咖啡因=${p?.bedtimeCaffeineMg ?? 0}mg${conf}`;
  });

  // 4. 维生素补剂 & 家庭药箱
  const syncedSupps = input.consumables.filter((c) => c.syncToHealth);
  const suppOverview = computeHealthSupplementsOverview(syncedSupps, todayStr);
  const suppLines = syncedSupps
    .filter((c) => c.status !== 'finished')
    .slice(0, 14)
    .map((c) => {
      const st = computeSupplementItemStats(c, todayStr, 30);
      const plan = resolveHealthPlan(c);
      const statusTag = c.status === 'unopened' ? '未开封囤货' : '在服/常备';
      const adhStr =
        st.adherencePct !== null
          ? `30天依从率${st.adherencePct}% (连打${st.currentStreak}天)`
          : `按需近30天服用${st.dosesInRange}次${st.lastLog ? `(上次${st.lastLog.date}${st.lastLog.time ? ` ${st.lastLog.time}` : ''})` : ''}`;
      const stockStr =
        st.remainingUnits !== null
          ? `剩${st.remainingUnits}${plan.unitName}${st.remainingDaysByPlan !== null ? `(约${st.remainingDaysByPlan}天)` : ''}`
          : '未设总粒数';
      const expStr = c.expiryDate ? `效期${c.expiryDate}` : '';
      return `  - ${c.name} [${statusTag} · ${formatScheduleBadge(plan)}]: ${adhStr}, ${stockStr}${expStr ? `, ${expStr}` : ''}`;
    });

  // 5. 主观精力与心情微打卡（近 14 / 30 天）
  const winStart14 = addDaysToDateString(todayStr, -13);
  const allCheckIns = [...(input.dailyCheckIns ?? [])].sort((a, b) => b.date.localeCompare(a.date));
  const checkIns14 = allCheckIns.filter((c) => c.date >= winStart14 && c.date <= todayStr);
  const checkIns30 = allCheckIns.filter((c) => c.date >= winStart30 && c.date <= todayStr);

  const avgScore = (list: DailyCheckIn[], key: 'energyScore' | 'moodScore'): number | null => {
    if (list.length === 0) return null;
    return Number((list.reduce((sum, item) => sum + item[key], 0) / list.length).toFixed(2));
  };
  const avgEnergy14d = avgScore(checkIns14, 'energyScore');
  const avgMood14d = avgScore(checkIns14, 'moodScore');
  const avgEnergy30d = avgScore(checkIns30, 'energyScore');
  const avgMood30d = avgScore(checkIns30, 'moodScore');

  const tagFreq = new Map<string, number>();
  for (const ci of checkIns30) {
    for (const tag of ci.tags ?? []) {
      tagFreq.set(tag, (tagFreq.get(tag) ?? 0) + 1);
    }
  }
  const topStateTagsStr = Array.from(tagFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([t, cnt]) => `#${t}(${cnt}次)`)
    .join('、');

  const recentNoteLines = checkIns30
    .filter((ci) => Boolean(ci.note?.trim()) || (ci.tags && ci.tags.length > 0))
    .slice(0, 5)
    .map(
      (ci) =>
        `  - ${ci.date}: 精力${ci.energyScore}/5, 心情${ci.moodScore}/5${
          ci.tags && ci.tags.length > 0 ? `, 标签[${ci.tags.join('/')}]` : ''
        }${ci.note?.trim() ? `, 微日志「${ci.note.trim()}」` : ''}`
    );

  const lines: string[] = [
    `【当前日期】${todayStr}（目标入睡 ${settings.bedtime}，咖啡因半衰期 t½ = ${settings.halfLifeHours}h，当前安睡警戒线 ${settings.sleepThresholdMg}mg）`,
    `【实时与近30天咖啡因代谢】当前体内残余 ${Math.round(realtimeSnap.currentMg)}mg，今日已摄入 ${Math.round(realtimeSnap.todayIntakeMg)}mg（${realtimeSnap.todayCount}杯），预计入睡(${realtimeSnap.bedtimeLabel})残余 ${Math.round(realtimeSnap.bedtimePredictedMg)}mg；近30天共 ${drink30.totalCount} 杯，日均 ${drink30.dailyAvgCaffeineMg}mg/天，其中 16:00 后饮用 ${lateAfter16Count} 次${topDrinksStr ? `；常喝：${topDrinksStr}` : ''}`,
    `【饮品健康分级与控糖监测】本周红灯 ${drinkHealth.weekUnhealthyCount} 杯 / 黄灯(代糖/轻负担) ${drinkHealth.weekModerateCount} 杯 / 绿灯 ${drinkHealth.weekCleanCount} 杯（本周管控配额 ${drinkHealth.weekControlledCount}/${drinkHealth.weeklyLimit} 杯，控糖连胜 ${drinkHealth.cleanStreakDays} 天，今日游离糖 ${drinkHealth.todaySugarG}g/${drinkHealth.dailySugarLimitG}g）；近14天红灯 ${drink14.unhealthyCount} 杯/黄灯 ${drink14.moderateCount} 杯/游离糖 ${drink14.totalSugarG}g；近30天红灯 ${drink30.unhealthyCount} 杯/黄灯 ${drink30.moderateCount} 杯/游离糖 ${drink30.totalSugarG}g；累计冲动克制 ${drinkHealth.resistCount} 次（少摄入游离糖 ${drinkHealth.resistSavedSugarG}g）`,
    `【睡眠与夜间心率总览（共 ${sortedSleeps.length} 晚）】${
      recent14.length > 0
        ? `近${recent14.length}晚均时长 ${formatSleepDuration(avgSleepMinutes14d!)}，均深睡 ${avgDeepPct14d}%，均REM ${avgRemPct14d}%，均清醒 ${avgAwake14d} 次，个人夜间静息最低心率基线 ${hrBase.baselineMinHr ?? '--'} bpm；心率曲线分型：吊床型 ${curveDistribution.hammock ?? 0} 晚 / 缓降斜坡 ${curveDistribution.downward_slope ?? 0} 晚 / 早谷反弹 ${curveDistribution.early_dip ?? 0} 晚 / 高位平台 ${curveDistribution.elevated ?? 0} 晚 / 锯齿波动 ${curveDistribution.fragmented ?? 0} 晚`
        : '暂无睡眠记录'
    }`,
    ...(recentNightLines.length > 0 ? [`【最近睡眠与心率明细（最多10晚）】\n${recentNightLines.join('\n')}`] : []),
    `【N-of-1 咖啡因耐受研究】干净样本 n=${tolerance.cleanN}（总 ${tolerance.totalN} 晚，置信度 ${tolerance.confidence}），反推个人安全线 C_tol ≈ ${tolerance.estimatedToleranceMg}mg（${tolerance.phenotypeLabel}），实测中位入睡 ${tolerance.medianBedtime}${
      tolerance.dominantSignal
        ? `；最敏感指标「${tolerance.dominantSignal.label}」r=${tolerance.dominantSignal.r > 0 ? '+' : ''}${tolerance.dominantSignal.r.toFixed(2)} (${formatPValueText(tolerance.dominantSignal.pValue)})`
        : ''
    }`,
    `【低/中/高残余分组对照】${tiers
      .map(
        (t) =>
          `${t.label}(${t.rangeLabel}, n=${t.n}): 时长${t.durationMean ?? '--'}h, 深睡${t.deepMean ?? '--'}%, 最低HR ${t.minHrMean ?? '--'}, 清醒${t.awakeMean ?? '--'}次`
      )
      .join('；')}`,
    `【个人最晚饮用参考】${cutoffTable.map((c) => `${c.name}→${c.latestClock}`).join('、')}`,
    `【维生素补剂与家庭药箱】每日计划 ${suppOverview.dailyTotalCount} 项（今日完成 ${suppOverview.dailyCompletedToday}/${suppOverview.dailyTotalCount}，连续全勤 ${suppOverview.overallStreakDays} 天，近30天综合全勤率 ${suppOverview.overallAdherence30d ?? '--'}%），按需常备药 ${suppOverview.prnCount} 项，未开封囤货 ${suppOverview.unopenedCount} 项${
      suppOverview.alerts.length > 0
        ? `；预警：${suppOverview.alerts.map((a) => a.message).join('；')}`
        : ''
    }`,
    ...(suppLines.length > 0 ? [`【在服与囤货清单】\n${suppLines.join('\n')}`] : []),
    `【主观精力与心情微打卡】${
      checkIns30.length > 0
        ? `近14天打卡 ${checkIns14.length} 天（均精力 ${avgEnergy14d ?? '--'}/5，均心情 ${avgMood14d ?? '--'}/5）；近30天打卡 ${checkIns30.length} 天（均精力 ${avgEnergy30d ?? '--'}/5，均心情 ${avgMood30d ?? '--'}/5）${
            topStateTagsStr ? `；高频状态标签：${topStateTagsStr}` : ''
          }`
        : '暂无每日状态微打卡记录'
    }`,
    ...(recentNoteLines.length > 0 ? [`【近期状态微日志（最多5条）】\n${recentNoteLines.join('\n')}`] : [])
  ];

  return {
    contextText: lines.join('\n'),
    metrics: {
      sleepCount: sortedSleeps.length,
      avgSleepMinutes14d,
      avgDeepPct14d,
      baselineMinHr: hrBase.baselineMinHr,
      dailyAvgCaffeineMg30d: drink30.dailyAvgCaffeineMg,
      currentCaffeineMg: Math.round(realtimeSnap.currentMg),
      bedtimePredictedMg: Math.round(realtimeSnap.bedtimePredictedMg),
      estimatedToleranceMg:
        tolerance.confidence === 'collecting' ? settings.sleepThresholdMg : tolerance.estimatedToleranceMg,
      toleranceConfidence: tolerance.confidence,
      dailySupplementsCount: suppOverview.dailyTotalCount,
      adherence30d: suppOverview.overallAdherence30d,
      alertsCount: suppOverview.alerts.length,
      checkInCount30d: checkIns30.length,
      avgEnergy14d,
      avgMood14d
    }
  };
}

/** 离线 / 未配置 API Key 时的本地健康数据诊断（100% 基于真实健康数据，不编造数字） */
export function generateLocalHealthAnalysis(input: HealthSnapshotInput, userQuestion: string): string {
  const { metrics } = buildHealthContextSummary(input);
  const settings = resolveCaffeineSettings(input.prefs);
  const syncedSupps = input.consumables.filter((c) => c.syncToHealth);
  const suppOverview = computeHealthSupplementsOverview(syncedSupps);
  const lines: string[] = ['🩺 **本地个人健康数据诊断**（基于本机真实记录）'];

  const askSleep = /睡|心率|深睡|清醒|恢复|曲线/.test(userQuestion);
  const askCaffeine = /咖啡|可乐|耐受|最晚|代谢|安睡/.test(userQuestion);
  const askSupp = /补剂|维生|药|打卡|依从|库存/.test(userQuestion);
  const askState = /精力|心情|状态|疲惫|微日志|情绪/.test(userQuestion);
  const showAll = !askSleep && !askCaffeine && !askSupp && !askState;

  if (showAll || askCaffeine) {
    lines.push(
      `\n**1. 咖啡因代谢与耐受概况**\n- 当前体内残余 **${metrics.currentCaffeineMg} mg**，按 t½ = ${settings.halfLifeHours}h 预测在目标入睡时间（${settings.bedtime}）残余约 **${metrics.bedtimePredictedMg} mg**（当前警戒线 ${settings.sleepThresholdMg} mg）。\n- 近 30 天日均摄入 **${metrics.dailyAvgCaffeineMg30d} mg/天**；个人耐受估算 C_tol ≈ **${metrics.estimatedToleranceMg} mg**（状态：${metrics.toleranceConfidence === 'collecting' ? '样本蓄水中' : metrics.toleranceConfidence === 'preliminary' ? '初步反推' : '高置信'}）。`
    );
  }

  if (showAll || askSleep) {
    if (metrics.sleepCount === 0) {
      lines.push('\n**2. 睡眠与夜间心率**\n- 尚未录入华为睡眠图 2，上传几晚截图后即可解锁深睡占比、静息心率基线与恢复曲线分型诊断。');
    } else {
      lines.push(
        `\n**2. 睡眠与夜间心率（共 ${metrics.sleepCount} 晚）**\n- 近 14 晚平均睡眠 **${formatSleepDuration(metrics.avgSleepMinutes14d ?? 0)}**，平均深睡占比 **${metrics.avgDeepPct14d ?? '--'}%**${
          metrics.baselineMinHr !== null ? `，个人夜间静息最低心率基线 **${metrics.baselineMinHr} bpm**` : ''
        }。`
      );
    }
  }

  if (showAll || askSupp) {
    if (syncedSupps.length === 0) {
      lines.push('\n**3. 补剂与家庭药箱**\n- 尚未同步药品或维生素到健康模块，可在「健康 → 补剂」点击「勾选同步」快速导入。');
    } else {
      const alertText =
        suppOverview.alerts.length > 0
          ? `\n- ⚠️ 重点提醒：${suppOverview.alerts.map((a) => a.message).join('；')}`
          : '\n- 库存与效期状态良好，暂无临期或紧缺项。';
      lines.push(
        `\n**3. 补剂与家庭药箱**\n- 每日计划 **${suppOverview.dailyTotalCount}** 项（今日完成 ${suppOverview.dailyCompletedToday}/${suppOverview.dailyTotalCount}，连续全勤 ${suppOverview.overallStreakDays} 天，近 30 天全勤率 **${suppOverview.overallAdherence30d ?? '--'}%**），按需常备药 **${suppOverview.prnCount}** 项。${alertText}`
      );
    }
  }

  if (showAll || askState) {
    if (metrics.checkInCount30d === 0) {
      lines.push('\n**4. 主观精力与心情微打卡**\n- 暂无每日状态打卡记录，可在「今日工作台」点选精力与心情 1–5 分积累体感对照。');
    } else {
      lines.push(
        `\n**4. 主观精力与心情微打卡**\n- 近 30 天累计打卡 **${metrics.checkInCount30d}** 天；近 14 天平均精力 **${metrics.avgEnergy14d ?? '--'}/5**、平均心情 **${metrics.avgMood14d ?? '--'}/5**，可结合睡眠与咖啡因变化在「耐受」页查看跨维对照。`
      );
    }
  }

  lines.push(
    '\n> 💡 当前为离线/未配置 API Key 时的本地健康诊断。在右上角齿轮「设置 → AI 识别模型配置」配置 Key 后，即可与大模型进行深度多轮健康探讨。'
  );
  return lines.join('\n');
}

export async function askOnlineAIHealthAnalyst(params: {
  config: AIConfig;
  contextText: string;
  history: AnalysisChatMessage[];
  question: string;
  signal?: AbortSignal;
}): Promise<string> {
  const { config, contextText, history, question, signal: externalSignal } = params;
  if (!config.apiKey.trim()) {
    throw new Error('尚未配置 AI API Key');
  }
  if (!config.baseUrl.trim() || !config.model.trim()) {
    throw new Error('请先完善 AI 接口地址和模型名称');
  }

  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const systemPrompt = [
    '你是一位严谨、懂临床药代动力学（咖啡因 Bateman 代谢）、睡眠生理学（深睡/REM/夜间心率恢复曲线 Hammock vs Downward Slope）与营养补剂依从管理的个人 N-of-1 健康量化顾问。',
    '核心要求：',
    '1) 严格基于下方提供的用户真实健康监测数据作答，所有数字必须真实引用，绝不编造；',
    '2) 善于结合多维信号交叉分析（例如咖啡因残余量与夜间最低心率/前2h心率/深睡占比、干扰因子夜晚、补剂服用习惯与主观精力/心情微打卡变化）；',
    '3) 当样本量偏少（如 n < 7）时客观提醒相关性尚属初步观察，给出可执行的下周微调实验建议；',
    '4) 涉及血氧偏低、心率异常或药物使用时，提供清晰温和的科学参考，但不替代临床医生诊断；',
    '5) 使用简洁分点的中文回答，重点结论加粗。',
    '',
    '=== 用户本机真实健康监测数据 ===',
    contextText
  ].join('\n');

  const recentHistory = history.slice(-8).map((m) => ({
    role: m.role,
    content: m.content
  }));

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 30_000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: config.model.trim(),
        temperature: 0.35,
        messages: [
          { role: 'system', content: systemPrompt },
          ...recentHistory,
          { role: 'user', content: question }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`AI 服务返回错误 (${res.status}): ${errBody.slice(0, 120) || res.statusText}`);
    }

    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const reply = data.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      throw new Error('AI 未返回有效回复');
    }
    return reply;
  } catch (err) {
    if (externalSignal?.aborted) {
      throw err;
    }
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error('AI 健康分析请求超时（30秒），请稍后重试');
    }
    if (err instanceof TypeError) {
      throw new Error('网络请求失败，请检查网络连接或 AI 接口跨域设置');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
