import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coffee,
  Download,
  Filter,
  FlaskConical,
  Moon,
  Sparkles,
  Target
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getPreferences, savePreferences } from '../../db/database';
import { resolveCaffeineSettings } from '../../services/drinkService';
import { HR_CURVE_META } from '../../services/sleepService';
import {
  buildDailyStateTrendSeries,
  computeCrossDomainComparisons,
  computeGuiltFreeHabitSummary,
  type ComparisonMetricResult
} from '../../services/dailyStateService';
import {
  buildCaffeineSleepPairs,
  computeDoseTierGroups,
  computeDrinkCutoffTimetable,
  computeLinearRegression,
  estimatePersonalToleranceLine,
  formatPValueText,
  getPairMetricValue,
  TOLERANCE_METRICS,
  type ToleranceMetricKey
} from '../../services/toleranceService';
import { addDaysToDateString, getLocalDateString } from '../../utils/date';
import { formatMoney } from '../../utils/money';
import {
  buildSciAxisBase,
  buildSciTooltipBase,
  getSciSemanticColors,
  SCI_FONT_FAMILY
} from '../../utils/sciChartTheme';
import { exportEChartPng, type ExportableEChart } from '../../utils/sciExport';
import { EChartBox } from '../common/EChartBox';
import { maskAmount } from '../common/PrivacyEyeButton';

interface ToleranceTabProps {
  isDark: boolean;
  hideAmounts?: boolean;
  onGoSleepTab: () => void;
  onGoCaffeineTab: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

function formatMeanSd(mean: number | null, sd: number | null, decimals = 1): string {
  if (mean === null) return '--';
  if (sd === null || sd === 0) return mean.toFixed(decimals);
  return `${mean.toFixed(decimals)}±${sd.toFixed(decimals)}`;
}

export function ToleranceTab({
  isDark,
  hideAmounts = false,
  onGoSleepTab,
  onGoCaffeineTab,
  onToast
}: ToleranceTabProps) {
  const todayStr = getLocalDateString();
  const txLookbackStart = addDaysToDateString(todayStr, -90);
  const sleepRecords = useLiveQuery(() => db.sleepRecords.orderBy('date').toArray(), []) ?? [];
  const drinkLogs = useLiveQuery(() => db.drinkLogs.toArray(), []) ?? [];
  const dailyCheckIns = useLiveQuery(() => db.dailyCheckIns.orderBy('date').toArray(), []) ?? [];
  const careRoutines = useLiveQuery(() => db.careRoutines.toArray(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const recentTransactions =
    useLiveQuery(
      () => db.transactions.where('date').between(txLookbackStart, todayStr, true, true).toArray(),
      [txLookbackStart, todayStr]
    ) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);

  const settings = useMemo(() => resolveCaffeineSettings(prefs), [prefs]);
  const [excludeConfounders, setExcludeConfounders] = useState(true);
  const [selectedMetric, setSelectedMetric] = useState<ToleranceMetricKey>('deepPct');
  const [expandLowSamplePreview, setExpandLowSamplePreview] = useState(false);
  const [trendWindowDays, setTrendWindowDays] = useState<14 | 30>(14);

  const habitSummary = useMemo(
    () =>
      computeGuiltFreeHabitSummary({
        sleepRecords,
        drinkLogs,
        careRoutines,
        consumables,
        todayStr,
        targetBedtime: '23:30',
        windowDays: 30
      }),
    [sleepRecords, drinkLogs, careRoutines, consumables, todayStr]
  );

  const crossDomainComparisons = useMemo(
    () =>
      computeCrossDomainComparisons({
        dailyCheckIns,
        sleepRecords,
        drinkLogs,
        transactions: recentTransactions,
        todayStr,
        windowDays: 90
      }),
    [dailyCheckIns, sleepRecords, drinkLogs, recentTransactions, todayStr]
  );

  const stateTrendPoints = useMemo(
    () =>
      buildDailyStateTrendSeries({
        dailyCheckIns,
        sleepRecords,
        todayStr,
        days: trendWindowDays
      }),
    [dailyCheckIns, sleepRecords, todayStr, trendWindowDays]
  );

  const stateTrendOption = useMemo(() => {
    const hasAnyPoint = stateTrendPoints.some(
      (p) => p.energyScore !== null || p.moodScore !== null || p.sleepHours !== null
    );
    if (!hasAnyPoint) return null;
    const sem = getSciSemanticColors(isDark);
    const axisBase = buildSciAxisBase(isDark);
    return {
      tooltip: {
        ...buildSciTooltipBase(isDark),
        trigger: 'axis'
      },
      legend: {
        top: 0,
        right: 4,
        textStyle: { color: sem.axisLabel, fontSize: 10, fontFamily: SCI_FONT_FAMILY },
        itemWidth: 10,
        itemHeight: 6
      },
      grid: { left: 32, right: 34, top: 28, bottom: 24 },
      xAxis: {
        type: 'category',
        data: stateTrendPoints.map((p) => p.label),
        ...axisBase
      },
      yAxis: [
        {
          type: 'value',
          name: '分',
          min: 1,
          max: 5,
          interval: 1,
          nameTextStyle: { color: sem.axisLabel, fontSize: 10 },
          ...axisBase
        },
        {
          type: 'value',
          name: 'h',
          min: 3,
          max: 11,
          nameTextStyle: { color: sem.axisLabel, fontSize: 10 },
          splitLine: { show: false },
          axisLabel: axisBase.axisLabel,
          axisLine: axisBase.axisLine
        }
      ],
      series: [
        {
          name: '精力',
          type: 'line',
          yAxisIndex: 0,
          connectNulls: true,
          smooth: 0.25,
          symbolSize: 5,
          itemStyle: { color: '#00A087' },
          lineStyle: { width: 2, color: '#00A087' },
          data: stateTrendPoints.map((p) => p.energyScore)
        },
        {
          name: '心情',
          type: 'line',
          yAxisIndex: 0,
          connectNulls: true,
          smooth: 0.25,
          symbolSize: 5,
          itemStyle: { color: '#4DBBD5' },
          lineStyle: { width: 2, color: '#4DBBD5' },
          data: stateTrendPoints.map((p) => p.moodScore)
        },
        {
          name: '睡眠(h)',
          type: 'bar',
          yAxisIndex: 1,
          barMaxWidth: 12,
          itemStyle: {
            color: isDark ? 'rgba(110, 136, 196, 0.35)' : 'rgba(60, 84, 136, 0.22)',
            borderRadius: [4, 4, 0, 0]
          },
          data: stateTrendPoints.map((p) => p.sleepHours)
        }
      ]
    };
  }, [stateTrendPoints, isDark]);

  const formatMetricValue = (m: ComparisonMetricResult, val: number | null): string => {
    if (val === null) return '--';
    if (m.isMoney) {
      return maskAmount(formatMoney(Math.round(val)), hideAmounts);
    }
    return `${val.toFixed(2)}${m.unit}`;
  };

  const formatMetricDelta = (m: ComparisonMetricResult, delta: number | null): string => {
    if (delta === null) return '--';
    if (m.isMoney) {
      if (hideAmounts) return '****';
      const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
      return `${sign}${formatMoney(Math.abs(Math.round(delta)))}`;
    }
    const sign = delta > 0 ? '+' : '';
    return `${sign}${delta.toFixed(2)}${m.unit}`;
  };

  const allPairs = useMemo(
    () => buildCaffeineSleepPairs(sleepRecords, drinkLogs, settings.halfLifeHours),
    [sleepRecords, drinkLogs, settings.halfLifeHours]
  );

  const activePairs = useMemo(
    () => (excludeConfounders ? allPairs.filter((p) => !p.hasConfounder) : allPairs),
    [allPairs, excludeConfounders]
  );

  const estimate = useMemo(
    () =>
      estimatePersonalToleranceLine({
        allSleepRecords: sleepRecords,
        pairs: allPairs,
        currentThresholdMg: settings.sleepThresholdMg,
        fallbackBedtime: settings.bedtime
      }),
    [sleepRecords, allPairs, settings.sleepThresholdMg, settings.bedtime]
  );

  const metricMeta = useMemo(
    () => TOLERANCE_METRICS.find((m) => m.key === selectedMetric) ?? TOLERANCE_METRICS[0],
    [selectedMetric]
  );

  // 当前所选指标的散点与回归统计
  const scatterData = useMemo(() => {
    const items = activePairs
      .map((p) => {
        const y = getPairMetricValue(p, selectedMetric);
        if (y === null) return null;
        return {
          x: p.bedtimeCaffeineMg,
          y,
          pair: p
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);

    const regression = computeLinearRegression(items.map((i) => ({ x: i.x, y: i.y })));
    return { items, regression };
  }, [activePairs, selectedMetric]);

  // 全指标相关强度快览（帮助快速看出咖啡因最先影响心率还是深睡）
  const multiSignalRows = useMemo(() => {
    return TOLERANCE_METRICS.map((m) => {
      const pts = activePairs
        .map((p) => {
          const y = getPairMetricValue(p, m.key);
          return y === null ? null : { x: p.bedtimeCaffeineMg, y };
        })
        .filter((v): v is { x: number; y: number } => v !== null);
      const reg = computeLinearRegression(pts);
      return { meta: m, reg };
    }).filter((row) => row.reg.n >= 2);
  }, [activePairs]);

  // 低 / 中 / 高三组剂量-反应三线表
  const doseTiers = useMemo(() => computeDoseTierGroups(activePairs), [activePairs]);

  // 个性化最晚安全饮用时刻表（优先采用反推的个人安全线；蓄水期使用用户当前设定警戒线）
  const activeToleranceMg =
    estimate.confidence === 'collecting' ? settings.sleepThresholdMg : estimate.estimatedToleranceMg;

  const cutoffTimetable = useMemo(
    () =>
      computeDrinkCutoffTimetable({
        drinkLogs,
        toleranceMg: activeToleranceMg,
        bedtime: estimate.medianBedtime,
        halfLifeHours: settings.halfLifeHours
      }),
    [drinkLogs, activeToleranceMg, estimate.medianBedtime, settings.halfLifeHours]
  );

  const chartInstRef = useRef<ExportableEChart | null>(null);

  // GraphPad Prism 风格散点 + OLS 线性回归图配置
  const scatterOption = useMemo(() => {
    if (scatterData.items.length === 0) return null;
    const sciColors = getSciSemanticColors(isDark);
    const sciAxis = buildSciAxisBase(isDark);
    const sciTooltip = buildSciTooltipBase(isDark);

    const maxX = Math.max(
      100,
      activeToleranceMg + 25,
      ...scatterData.items.map((i) => i.x + 15)
    );
    const ys = scatterData.items.map((i) => i.y);
    const rawMinY = Math.min(...ys);
    const rawMaxY = Math.max(...ys);
    const yPad = Math.max(1, (rawMaxY - rawMinY) * 0.18);
    const yMin = selectedMetric === 'awakeCount' ? 0 : Math.max(0, Math.floor(rawMinY - yPad));
    const yMax = Math.ceil(rawMaxY + yPad);

    const scatterSeriesData = scatterData.items.map((item) => {
      const curveColor = item.pair.hrCurveType
        ? HR_CURVE_META[item.pair.hrCurveType].color
        : metricMeta.color;
      return {
        value: [item.x, item.y],
        date: item.pair.date,
        fallAsleepTime: item.pair.fallAsleepTime,
        curveLabel: item.pair.hrCurveType ? HR_CURVE_META[item.pair.hrCurveType].label : '未分型',
        itemStyle: {
          color: curveColor,
          borderColor: isDark ? '#0f172a' : '#ffffff',
          borderWidth: 1.5
        }
      };
    });

    return {
      backgroundColor: 'transparent',
      animationDuration: 360,
      tooltip: {
        ...sciTooltip,
        trigger: 'item',
        formatter: (p: {
          seriesType?: string;
          data?: { value?: [number, number]; date?: string; fallAsleepTime?: string; curveLabel?: string };
        }) => {
          if (p.seriesType !== 'scatter' || !p.data?.value) return '';
          const [xVal, yVal] = p.data.value;
          return [
            `<b>${p.data.date ?? ''}</b>（入睡 ${p.data.fallAsleepTime ?? '--'}）`,
            `入睡残余：<b>${xVal} mg</b>`,
            `${metricMeta.label}：<b>${yVal} ${metricMeta.unit}</b>`,
            `心率分型：${p.data.curveLabel ?? '--'}`
          ].join('<br/>');
        }
      },
      grid: { left: 42, right: 18, top: 24, bottom: 34 },
      xAxis: {
        ...sciAxis,
        type: 'value',
        min: 0,
        max: Math.ceil(maxX / 20) * 20,
        name: '入睡残余 C_bed (mg)',
        nameLocation: 'middle',
        nameGap: 20,
        nameTextStyle: { color: sciColors.axisLabel, fontSize: 9, fontFamily: SCI_FONT_FAMILY }
      },
      yAxis: {
        ...sciAxis,
        type: 'value',
        min: yMin,
        max: yMax,
        name: `${metricMeta.shortLabel} (${metricMeta.unit})`,
        nameTextStyle: { color: sciColors.axisLabel, fontSize: 9, fontFamily: SCI_FONT_FAMILY }
      },
      series: [
        {
          name: '样本夜',
          type: 'scatter',
          symbolSize: 10,
          data: scatterSeriesData,
          markLine: {
            silent: true,
            symbol: 'none',
            data: [
              {
                xAxis: activeToleranceMg,
                lineStyle: { color: '#00A087', type: 'dashed', width: 1.3 },
                label: {
                  show: true,
                  position: 'insideEndTop',
                  formatter: `C_tol ${activeToleranceMg}mg`,
                  fontSize: 9,
                  color: '#00A087',
                  fontFamily: SCI_FONT_FAMILY
                }
              }
            ]
          }
        },
        ...(scatterData.regression.linePoints.length === 2
          ? [
              {
                name: 'OLS 回归线',
                type: 'line',
                showSymbol: false,
                silent: true,
                lineStyle: {
                  color: isDark ? '#e2e8f0' : '#1e293b',
                  width: 1.8,
                  type: scatterData.regression.pValue !== null && scatterData.regression.pValue < 0.05 ? 'solid' : 'dashed'
                },
                data: scatterData.regression.linePoints
              }
            ]
          : [])
      ]
    };
  }, [scatterData, metricMeta, selectedMetric, isDark, activeToleranceMg]);

  const handleApplyPersonalThreshold = async () => {
    await savePreferences({ caffeineSleepThresholdMg: estimate.estimatedToleranceMg });
    onToast(`已将个人安睡线更新为 ${estimate.estimatedToleranceMg} mg，代谢曲线已同步`, 'success');
  };

  const progressPct = Math.min(100, Math.round((estimate.cleanN / 5) * 100));
  const thresholdAlreadyApplied = Math.round(settings.sleepThresholdMg) === estimate.estimatedToleranceMg;
  const isLowSample = activePairs.length < 3;
  const showChartsAndTable = !isLowSample || expandLowSamplePreview;

  return (
    <div className="px-4 pt-2 pb-28 space-y-4">
      {/* 顶部样本控制条：剔除干扰因子开关（AI 健康入口已统一收口至页面右上角） */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setExcludeConfounders((v) => !v)}
            className={`px-3 py-1.5 rounded-2xl text-[11px] font-bold flex items-center gap-1.5 transition ${
              excludeConfounders
                ? 'bg-emerald-500 text-white shadow-sm'
                : 'surface-card text-slate-600 dark:text-slate-300'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>
              {excludeConfounders ? `已剔除干扰夜 (${activePairs.length}/${allPairs.length})` : `全部样本 (${allPairs.length}晚)`}
            </span>
          </button>

          <button
            type="button"
            onClick={onGoSleepTab}
            className="px-3 py-1.5 rounded-2xl surface-card text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1 active:scale-95 transition"
          >
            <Moon className="w-3.5 h-3.5 text-emerald-500" />
            <span>补传华为图 2</span>
          </button>
        </div>
        <div className="text-[10px] text-slate-400 px-1">
          说明：「剔除干扰夜」仅控制散点图与分组展示；个人耐受线 C_tol 始终仅基于无混杂夜拟合。
        </div>
      </div>

      {/* Hero 卡：个人咖啡因安全线 C_tol 反推 */}
      <div className="hero-minimal rounded-[22px] p-4 space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#3C5488] dark:text-[#6E88C4] font-bold">
              <FlaskConical className="w-3.5 h-3.5" />
              <span>N-of-1 Personal Tolerance · C_tol</span>
            </div>
            <div className="flex items-baseline gap-2.5 mt-1">
              <span className="text-[32px] leading-tight font-extrabold text-slate-900 dark:text-white tabular-nums">
                {activeToleranceMg}
                <span className="text-sm font-bold text-slate-400 ml-1">mg</span>
              </span>
              <span
                className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                  estimate.confidence === 'collecting'
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    : estimate.phenotype === 'tolerant'
                      ? 'bg-[#00A087]/10 text-[#00A087] dark:text-[#19B89D]'
                      : estimate.phenotype === 'sensitive'
                        ? 'bg-[#E64B35]/10 text-[#E64B35]'
                        : 'bg-[#3C5488]/10 text-[#3C5488] dark:text-[#6E88C4]'
                }`}
              >
                {estimate.phenotypeLabel}
              </span>
            </div>
          </div>

          <span className="px-2 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-[10px] font-mono font-bold text-slate-500 shrink-0">
            {estimate.confidence === 'high'
              ? `高置信 n=${estimate.cleanN}`
              : estimate.confidence === 'preliminary'
                ? `初步反推 n=${estimate.cleanN}`
                : `蓄水中 ${estimate.cleanN}/5`}
          </span>
        </div>

        {/* 样本 < 5 显示蓄水进度条；>= 5 显示一键应用为代谢曲线警戒线 */}
        {estimate.confidence === 'collecting' ? (
          <div className="space-y-1.5">
            <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${progressPct}%` }} />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">{estimate.summary}</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{estimate.summary}</p>
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[10px] font-mono text-slate-400">
                当前代谢警戒线：{settings.sleepThresholdMg} mg
              </span>
              <button
                type="button"
                disabled={thresholdAlreadyApplied}
                onClick={() => void handleApplyPersonalThreshold()}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1 transition ${
                  thresholdAlreadyApplied
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                    : 'bg-emerald-500 hover:bg-emerald-600 text-white active:scale-95'
                }`}
              >
                {thresholdAlreadyApplied ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>已应用到曲线</span>
                  </>
                ) : (
                  <>
                    <Target className="w-3.5 h-3.5" />
                    <span>设为我的安睡警戒线</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 低样本引导折叠卡（n < 3 时避免大块空散点图与满屏 -- 表格占屏，支持按需展开预览） */}
      {isLowSample && (
        <div className="surface-card rounded-[22px] p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                样本采集中（当前 {activePairs.length} 晚 · 再补 {Math.max(1, 3 - activePairs.length)} 晚解锁回归图）
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                线性回归与高/中/低剂量分组表需要至少 3 晚配对样本才有统计意义。每天上传华为睡眠图 2 即可自动配对。
              </p>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onGoSleepTab}
                className="px-3 py-1.5 rounded-xl bg-emerald-500 text-white text-xs font-bold flex items-center gap-1"
              >
                <Moon className="w-3.5 h-3.5" />
                传华为图 2
              </button>
              <button
                type="button"
                onClick={onGoCaffeineTab}
                className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1"
              >
                <Coffee className="w-3.5 h-3.5" />
                记饮品
              </button>
            </div>
            <button
              type="button"
              onClick={() => setExpandLowSamplePreview((v) => !v)}
              className="text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 flex items-center gap-0.5"
            >
              <span>{expandLowSamplePreview ? '收起预览' : '展开预览'}</span>
              {expandLowSamplePreview ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      )}

      {/* Figure T1 · GraphPad Prism 散点 + OLS 线性回归图 */}
      {showChartsAndTable && (
        <div className="surface-card rounded-[22px] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-xs font-extrabold text-slate-900 dark:text-white">
              Figure T1 · 睡前残余咖啡因 × {metricMeta.label}
            </div>
            <div className="text-[10px] font-mono text-slate-400 mt-0.5">
              {scatterData.regression.n >= 2
                ? `n = ${scatterData.regression.n} · r = ${scatterData.regression.r > 0 ? '+' : ''}${scatterData.regression.r.toFixed(2)} · R² = ${scatterData.regression.r2.toFixed(2)} · ${formatPValueText(scatterData.regression.pValue)} (${scatterData.regression.significance})`
                : '录入 ≥ 2 晚华为图 2 自动绘制剂量-反应回归线'}
            </div>
          </div>
          {scatterData.items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (chartInstRef.current) {
                  exportEChartPng(chartInstRef.current, `轻记_咖啡因耐受回归_${metricMeta.key}.png`);
                  onToast('已导出 3x 高清白底科研散点图', 'success');
                }
              }}
              className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-800 shrink-0"
              aria-label="导出高清PNG"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Y 轴生理指标切换胶囊 */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {TOLERANCE_METRICS.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setSelectedMetric(m.key)}
              className={`px-2.5 py-1 rounded-xl text-[11px] font-bold shrink-0 transition ${
                selectedMetric === m.key
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              {m.shortLabel}
            </button>
          ))}
        </div>

        {scatterData.items.length > 0 ? (
          <>
            <EChartBox
              option={scatterOption}
              isDark={isDark}
              className="w-full h-56"
              onChartReady={(inst) => {
                chartInstRef.current = inst;
              }}
            />
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[10px] text-slate-400">
              {(['hammock', 'downward_slope', 'early_dip', 'elevated', 'fragmented'] as const).map((k) => (
                <span key={k} className="inline-flex items-center gap-1">
                  <i className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: HR_CURVE_META[k].color }} />
                  {HR_CURVE_META[k].label.split(' · ')[0]}
                </span>
              ))}
            </div>
          </>
        ) : (
          <div className="py-8 text-center space-y-3">
            <div className="text-xs text-slate-400">暂无睡眠 × 饮品配对样本，上传华为睡眠图 2 即可自动配对</div>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={onGoSleepTab}
                className="px-3.5 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold flex items-center gap-1"
              >
                <Moon className="w-3.5 h-3.5" />
                上传华为图 2
              </button>
              <button
                type="button"
                onClick={onGoCaffeineTab}
                className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1"
              >
                <Coffee className="w-3.5 h-3.5" />
                记录饮品
              </button>
            </div>
          </div>
        )}

        {/* 全指标敏感度快览（n >= 3 显示） */}
        {multiSignalRows.length > 0 && activePairs.length >= 3 && (
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
            <div className="text-[10px] font-bold text-slate-400">多指标相关性热力快览（点击可切换上方散点图）</div>
            <div className="grid grid-cols-2 gap-1.5">
              {multiSignalRows.map(({ meta, reg }) => {
                const isHarmfulDir =
                  (meta.badDirection === 'higher_bad' && reg.r > 0.25) ||
                  (meta.badDirection === 'lower_bad' && reg.r < -0.25);
                return (
                  <button
                    key={meta.key}
                    type="button"
                    onClick={() => setSelectedMetric(meta.key)}
                    className={`px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between text-[11px] transition ${
                      selectedMetric === meta.key
                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                        : 'bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <span className="font-semibold truncate">{meta.shortLabel}</span>
                    <span
                      className={`font-mono font-bold text-[10px] ${
                        selectedMetric === meta.key
                          ? ''
                          : isHarmfulDir
                            ? 'text-[#E64B35]'
                            : 'text-slate-400'
                      }`}
                    >
                      r={reg.r > 0 ? '+' : ''}
                      {reg.r.toFixed(2)} {reg.significance !== 'ns' && reg.significance !== '--' ? reg.significance : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        </div>
      )}

      {/* 个人专属「最晚安全饮用时刻表」 */}
      <div className="surface-card rounded-[22px] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-emerald-500" />
              <span>个人饮品最晚安全时刻表</span>
            </div>
            <div className="text-[10px] font-mono text-slate-400 mt-0.5">
              {estimate.usedActualMedianBedtime
                ? `基于你实测中位入睡 ${estimate.medianBedtime}`
                : `基于目标入睡 ${estimate.medianBedtime}`}{' '}
              · 目标残余 ≤ {activeToleranceMg}mg · t½={settings.halfLifeHours}h
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {cutoffTimetable.map((item) => (
            <div
              key={item.name}
              className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3 flex flex-col justify-between gap-1.5"
            >
              <div>
                <div className="text-xs font-bold text-slate-800 dark:text-slate-100 leading-snug line-clamp-1">
                  {item.name}
                </div>
                <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                  {item.caffeineMg}mg · {item.safeAnytime ? '不超安全线' : `需代谢 ${item.hoursNeeded}h`}
                </div>
              </div>
              <div className="flex items-baseline justify-between pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                <span className="text-[10px] text-slate-400">最晚饮用</span>
                <span
                  className={`text-sm font-mono font-extrabold tabular-nums ${
                    item.safeAnytime
                      ? 'text-[#00A087] dark:text-[#19B89D]'
                      : 'text-slate-900 dark:text-white'
                  }`}
                >
                  {item.latestClock}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Table T1 · LaTeX Booktabs 低 / 中 / 高剂量分组三线表 */}
      {showChartsAndTable && (
        <div className="surface-card rounded-[22px] p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="text-xs font-extrabold text-slate-900 dark:text-white">
            Table T1 · 不同睡前咖啡因残余分组对照（Mean ± SD）
          </div>
        </div>
        <div className="overflow-x-auto -mx-1 px-1">
          <table className="sci-table w-full text-[11px] font-mono tabular-nums">
            <thead>
              <tr className="text-[10px] text-slate-500 dark:text-slate-400">
                <th className="py-2 text-left font-bold">剂量组 (C_bed)</th>
                <th className="py-2 text-center font-bold">n</th>
                <th className="py-2 text-right font-bold">时长(h)</th>
                <th className="py-2 text-right font-bold">深睡(%)</th>
                <th className="py-2 text-right font-bold">最低HR</th>
                <th className="py-2 text-right font-bold">清醒</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {doseTiers.map((tier) => (
                <tr key={tier.tierId}>
                  <td className="py-2 text-left">
                    <div className="font-sans font-bold text-slate-800 dark:text-slate-100">{tier.label}</div>
                    <div className="text-[9px] text-slate-400">{tier.rangeLabel}</div>
                  </td>
                  <td className="py-2 text-center font-semibold">{tier.n}</td>
                  <td className="py-2 text-right">{formatMeanSd(tier.durationMean, tier.durationSd, 1)}</td>
                  <td className="py-2 text-right">{formatMeanSd(tier.deepMean, tier.deepSd, 0)}</td>
                  <td className="py-2 text-right">{formatMeanSd(tier.minHrMean, tier.minHrSd, 1)}</td>
                  <td className="py-2 text-right">{formatMeanSd(tier.awakeMean, tier.awakeSd, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="text-[10px] text-slate-400 leading-relaxed">
          注：C_bed 按临床 Bateman 一室模型以每晚实际入睡时刻精确回溯计算；开启上方「已剔除干扰夜」可自动排除熬夜赶工、饮酒、生病等混杂样本。
        </div>
        </div>
      )}

      {/* ==================== 无负罪感习惯 × 状态对照板块 ==================== */}
      <div className="surface-card rounded-[22px] p-4 space-y-4">
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-[#00A087]" />
              无负罪感习惯 × 状态对照
            </div>
            <span className="text-[10px] font-mono text-slate-400">近 30 / 90 天</span>
          </div>
          <p className="text-[10px] text-slate-400 leading-relaxed">
            基于个人历史记录的统计相关性模式，不代表严格因果关系
          </p>
        </div>

        {/* 板块 A：近 30 天无负罪感习惯达成率 */}
        <div className="space-y-2.5">
          <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
            近 30 天习惯达成率（无断签惩罚，只看整体趋势）
          </div>
          <div className="space-y-2">
            {habitSummary.habits.map((h) => (
              <div
                key={h.id}
                className="rounded-2xl bg-slate-50/90 dark:bg-slate-800/60 p-3 space-y-2"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-100">{h.label}</div>
                    <div className="text-[10px] text-slate-400 truncate">{h.subtitle}</div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <span className="text-sm font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                      {h.ratePercent !== null ? `${h.ratePercent}%` : '--'}
                    </span>
                    <div className="text-[10px] text-slate-400">
                      {h.validDays > 0 ? `${h.metDays}/${h.validDays} 天` : '待积累记录'}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-15 gap-1" style={{ gridTemplateColumns: 'repeat(15, minmax(0, 1fr))' }}>
                  {h.dailyDots.map((dot) => (
                    <span
                      key={dot.date}
                      title={`${dot.date}: ${dot.status === 'hit' ? '达标' : dot.status === 'miss' ? '未达标' : '无记录'}`}
                      className={`h-2 rounded-full ${
                        dot.status === 'hit'
                          ? 'bg-emerald-500'
                          : dot.status === 'miss'
                            ? 'bg-amber-300 dark:bg-amber-600/80'
                            : 'bg-slate-200/80 dark:bg-slate-700/70'
                      }`}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 板块 B：双变量对照组卡片（有 vs 无，单侧 n < 3 不输出均值差结论） */}
        <div className="space-y-2.5">
          <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
            双变量对照组（单侧有效样本 ≥ {crossDomainComparisons.minGroupSample} 天出数）
          </div>
          <div className="space-y-2.5">
            {crossDomainComparisons.groups.map((grp) => (
              <div
                key={grp.id}
                className="rounded-2xl border border-slate-200/70 dark:border-slate-800 p-3 space-y-2"
              >
                <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">{grp.title}</div>
                <div className="space-y-2">
                  {grp.metrics.map((m) => (
                    <div
                      key={m.key}
                      className="rounded-xl bg-slate-50 dark:bg-slate-800/70 px-3 py-2 space-y-1 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">{m.label}</span>
                        <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                          n={m.nWith} vs {m.nWithout}
                        </span>
                      </div>
                      {m.insufficientSample ? (
                        <div className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                          样本积累中（还差 {m.neededDays} 天，单侧需满 {crossDomainComparisons.minGroupSample} 天）
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 tabular-nums">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {grp.withLabel}{' '}
                            <strong className="text-slate-900 dark:text-white">
                              {formatMetricValue(m, m.meanWith)}
                            </strong>
                            {' · '}
                            {grp.withoutLabel}{' '}
                            <strong className="text-slate-900 dark:text-white">
                              {formatMetricValue(m, m.meanWithout)}
                            </strong>
                          </div>
                          <span
                            className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold shrink-0 ${
                              (m.delta ?? 0) === 0
                                ? 'bg-slate-200/80 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                                : 'bg-[#3C5488]/10 text-[#3C5488] dark:text-[#9AB2E6]'
                            }`}
                          >
                            Δ {formatMetricDelta(m, m.delta)}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 趋势对照图：精力 × 心情 × 睡眠 */}
        <div className="space-y-2 pt-1">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
              <Activity className="w-3.5 h-3.5 text-[#3C5488]" />
              精力 × 心情 × 睡眠趋势对照
            </div>
            <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[10px] font-bold">
              {([14, 30] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setTrendWindowDays(days)}
                  className={`px-2 py-0.5 rounded-md ${
                    trendWindowDays === days
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-400'
                  }`}
                >
                  近{days}天
                </button>
              ))}
            </div>
          </div>

          {stateTrendOption ? (
            <div className="rounded-2xl bg-slate-50/70 dark:bg-slate-800/40 p-2">
              <EChartBox option={stateTrendOption} isDark={isDark} className="w-full h-48" />
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/50 py-6 px-3 text-center text-[11px] text-slate-400">
              在工作台点两下记录「今日状态」或导入睡眠记录后，将自动绘制多维趋势图
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
