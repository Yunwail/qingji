import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Coffee,
  Download,
  Moon,
  Package,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getCustomDrinkPresets, getDrinkResistLogs, getPreferences, savePreferences } from '../../db/database';
import type { ConsumableItem, DrinkCategory, DrinkHealthTier, DrinkLog, DrinkSugarLevel } from '../../types';
import {
  addDrinkResistLog,
  applySugarLevelAdjustment,
  buildConsumedTimestamp,
  computeCaffeineRealtimeSnapshot,
  computeDailyCaffeineTrend,
  computeDrinkHealthStats,
  computeDrinkPeriodSummary,
  createDrinkLog,
  deleteCustomDrinkPreset,
  deleteDrinkLog,
  deleteDrinkResistLog,
  DRINK_CATEGORY_META,
  DRINK_CATEGORY_ORDER,
  DRINK_HEALTH_TIER_META,
  DRINK_HEALTH_TIER_ORDER,
  DRINK_PRESETS,
  DRINK_SUGAR_LEVEL_META,
  DRINK_SUGAR_LEVEL_ORDER,
  formatClockWithDayHint,
  getFrequentQuickPresets,
  inferFullSugarBaseG,
  resolveCaffeineSettings,
  resolveDrinkHealthInfo,
  saveCustomDrinkPreset,
  simulateAdditionalDrink,
  supportsSugarLevelToggle,
  updateDrinkLog,
  type DrinkPreset
} from '../../services/drinkService';
import { finishConsumable, logConsumableUsage } from '../../services/consumableService';
import { getLocalDateString, getLocalTimeString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { maskAmount } from '../common/PrivacyEyeButton';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import {
  buildSciAxisBase,
  buildSciTooltipBase,
  computeDescriptiveStats,
  getNpgColor,
  getSciSemanticColors,
  SCI_FONT_FAMILY
} from '../../utils/sciChartTheme';
import { exportEChartPng, type ExportableEChart } from '../../utils/sciExport';
import { EChartBox } from '../common/EChartBox';

interface DrinkCaffeineModalProps {
  isOpen: boolean;
  initialOpenAdd?: boolean;
  embedded?: boolean;
  isDark: boolean;
  hideAmounts: boolean;
  onClose: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function DrinkCaffeineModal({
  isOpen,
  initialOpenAdd = false,
  embedded = false,
  isDark,
  hideAmounts,
  onClose,
  onToast
}: DrinkCaffeineModalProps) {
  const drinkLogs = useLiveQuery(() => db.drinkLogs.orderBy('consumedAt').reverse().toArray(), []) ?? [];
  const customPresets = useLiveQuery(() => getCustomDrinkPresets(), []) ?? [];
  const resistLogs = useLiveQuery(() => getDrinkResistLogs(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);

  const caffeinatedConsumables = useMemo(
    () => consumables.filter((c) => c.status === 'in_use' && c.caffeineSync?.enabled),
    [consumables]
  );

  const activeAccounts = useMemo(() => accounts.filter((a) => !a.isArchived), [accounts]);
  const settings = useMemo(() => resolveCaffeineSettings(prefs), [prefs]);

  // 实时时钟（每分钟刷新一次代谢曲线与残余值）
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isOpen) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [isOpen]);

  const [activeView, setActiveView] = useState<'today' | 'review'>('today');
  const [showPkSettings, setShowPkSettings] = useState(false);
  const [showPresetLibrary, setShowPresetLibrary] = useState(false);
  const [presetCategory, setPresetCategory] = useState<DrinkCategory | 'all' | 'custom'>('all');
  const [presetQuery, setPresetQuery] = useState('');
  const [statsDays, setStatsDays] = useState<7 | 30>(7);
  const [barDays, setBarDays] = useState<14 | 30>(14);
  const [barMetric, setBarMetric] = useState<'caffeine' | 'sugar'>('caffeine');
  const [historyTierFilter, setHistoryTierFilter] = useState<'all' | DrinkHealthTier>('all');
  const [showQuickResistBar, setShowQuickResistBar] = useState(false);
  const [selectedMatrixDate, setSelectedMatrixDate] = useState<string | null>(null);
  const [showResistDrawer, setShowResistDrawer] = useState(false);

  // 录入 / 编辑抽屉状态
  const [formOpen, setFormOpen] = useState(false);
  const [editingLog, setEditingLog] = useState<DrinkLog | null>(null);
  const [formIsCustomMode, setFormIsCustomMode] = useState(false);
  const [formName, setFormName] = useState('');
  const [formBrand, setFormBrand] = useState('');
  const [formCategory, setFormCategory] = useState<DrinkCategory>('soda_bottled');
  const [formDate, setFormDate] = useState(getLocalDateString());
  const [formTime, setFormTime] = useState(getLocalTimeString());
  const [formCaffeineMg, setFormCaffeineMg] = useState('50');
  const [formVolumeMl, setFormVolumeMl] = useState('500');
  const [formPriceYuan, setFormPriceYuan] = useState('3.50');
  const [formHealthTier, setFormHealthTier] = useState<DrinkHealthTier>('moderate');
  const [formSugarG, setFormSugarG] = useState('0');
  const [formSugarLevel, setFormSugarLevel] = useState<DrinkSugarLevel | undefined>(undefined);
  const [formBaseSugarG, setFormBaseSugarG] = useState(0);
  const [formBaseTier, setFormBaseTier] = useState<DrinkHealthTier>('moderate');
  const [formSyncLedger, setFormSyncLedger] = useState(true);
  const [formSaveAsCustom, setFormSaveAsCustom] = useState(false);
  const [formAccountId, setFormAccountId] = useState('');
  const [formNote, setFormNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const formInitialSnapRef = useRef('');

  // 打开时若从首页点「+1杯」，直接弹出快捷饮品库
  useEffect(() => {
    if (isOpen && initialOpenAdd) {
      setShowPresetLibrary(true);
    }
    if (!isOpen) {
      setFormOpen(false);
      setShowPresetLibrary(false);
      setShowPkSettings(false);
    }
  }, [isOpen, initialOpenAdd]);

  useModalBackHandler(!embedded && isOpen && !formOpen && !showPresetLibrary, onClose, 'drink_main');
  useModalBackHandler(isOpen && showPresetLibrary && !formOpen, () => setShowPresetLibrary(false), 'drink_presets');
  useModalBackHandler(isOpen && formOpen, () => setFormOpen(false), 'drink_form');

  const snapshot = useMemo(
    () => computeCaffeineRealtimeSnapshot(drinkLogs, nowMs, settings),
    [drinkLogs, nowMs, settings]
  );

  const frequentPresets = useMemo(() => getFrequentQuickPresets(drinkLogs, 4), [drinkLogs]);

  const filteredPresets = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    const customMapped: Array<DrinkPreset & { isCustom?: boolean }> = customPresets.map((c) => {
      const h = resolveDrinkHealthInfo(c);
      return {
        ...c,
        healthTier: h.healthTier,
        sugarG: h.sugarG,
        sugarLevel: h.sugarLevel,
        isCustom: true
      };
    });
    const pool: Array<DrinkPreset & { isCustom?: boolean }> =
      presetCategory === 'custom'
        ? customMapped
        : [...customMapped, ...DRINK_PRESETS];

    return pool.filter((p) => {
      if (presetCategory !== 'all' && presetCategory !== 'custom' && p.category !== presetCategory) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.brand?.toLowerCase().includes(q) ?? false) ||
        DRINK_CATEGORY_META[p.category].label.toLowerCase().includes(q)
      );
    });
  }, [presetCategory, presetQuery, customPresets]);

  const todayStr = getLocalDateString(new Date(nowMs));

  const periodStats = useMemo(
    () => computeDrinkPeriodSummary(drinkLogs, statsDays, todayStr, settings.countModerateAsUnhealthy),
    [drinkLogs, statsDays, todayStr, settings.countModerateAsUnhealthy]
  );

  const healthStats = useMemo(
    () => computeDrinkHealthStats(drinkLogs, resistLogs, prefs, todayStr),
    [drinkLogs, resistLogs, prefs, todayStr]
  );

  const selectedMatrixDayLogs = useMemo(() => {
    if (!selectedMatrixDate) return [];
    return drinkLogs.filter((l) => l.date === selectedMatrixDate);
  }, [drinkLogs, selectedMatrixDate]);

  const dailyCaffeinePoints = useMemo(
    () => computeDailyCaffeineTrend(drinkLogs, barDays, todayStr),
    [drinkLogs, barDays, todayStr]
  );

  const dailyCaffeineStats = useMemo(
    () =>
      computeDescriptiveStats(
        dailyCaffeinePoints.map((p) => (barMetric === 'caffeine' ? p.caffeineMg : p.sugarG))
      ),
    [dailyCaffeinePoints, barMetric]
  );

  const todayLogs = useMemo(
    () => drinkLogs.filter((l) => l.date === todayStr),
    [drinkLogs, todayStr]
  );

  const filteredHistoryLogs = useMemo(() => {
    const list =
      historyTierFilter === 'all'
        ? drinkLogs
        : drinkLogs.filter((l) => resolveDrinkHealthInfo(l).healthTier === historyTierFilter);
    return list.slice(0, 40);
  }, [drinkLogs, historyTierFilter]);

  // 实时防失眠模拟（录入/编辑弹窗内动态计算）
  const formSimulation = useMemo(() => {
    if (!formOpen) return null;
    const mg = Math.max(0, Number(formCaffeineMg) || 0);
    let ts = nowMs;
    try {
      ts = buildConsumedTimestamp(formDate, formTime);
    } catch {
      ts = nowMs;
    }
    return simulateAdditionalDrink(drinkLogs, mg, ts, nowMs, settings, editingLog?.id);
  }, [formOpen, formCaffeineMg, formDate, formTime, drinkLogs, nowMs, settings, editingLog?.id]);

  // ECharts 实时药代动力学曲线 + 近 14/30 天每日柱状分布（GraphPad Prism 风格，统一交由 EChartBox 渲染）
  const pkChartInstRef = useRef<ExportableEChart | null>(null);
  const dailyBarInstRef = useRef<ExportableEChart | null>(null);

  const pkChartOption = useMemo(() => {
    if (!isOpen || activeView !== 'today') return null;
    const sciColors = getSciSemanticColors(isDark);
    const sciAxis = buildSciAxisBase(isDark);
    const sciTooltip = buildSciTooltipBase(isDark);

    const pts = snapshot.curve;
    const nowIdx = pts.findIndex((p) => p.isNow);

    // 找到曲线上最接近目标入睡时刻的索引
    let bedtimeIdx = -1;
    let minBedDiff = Infinity;
    pts.forEach((p, idx) => {
      const diff = Math.abs(p.timestampMs - snapshot.bedtimeMs);
      if (diff < minBedDiff && diff <= 20 * 60_000) {
        minBedDiff = diff;
        bedtimeIdx = idx;
      }
    });

    const maxCurveMg = pts.reduce((m, p) => Math.max(m, p.mg), 0);
    const yMax = Math.max(
      Math.ceil(Math.max(maxCurveMg * 1.18, settings.sleepThresholdMg * 2, 100) / 25) * 25,
      100
    );

    const markLineData: Array<Record<string, unknown>> = [
      {
        yAxis: settings.sleepThresholdMg,
        lineStyle: { color: sciColors.income, type: 'dashed', width: 1.2 },
        label: {
          show: true,
          position: 'insideEndTop',
          formatter: `安睡 ≤ ${settings.sleepThresholdMg}mg`,
          color: sciColors.income,
          fontSize: 9,
          fontFamily: SCI_FONT_FAMILY
        }
      }
    ];

    if (maxCurveMg >= 150) {
      markLineData.push({
        yAxis: 200,
        lineStyle: { color: sciColors.expense, type: 'dotted', width: 1.1 },
        label: {
          show: true,
          position: 'insideEndTop',
          formatter: '高负荷 200mg',
          color: sciColors.expense,
          fontSize: 9,
          fontFamily: SCI_FONT_FAMILY
        }
      });
    }

    if (nowIdx >= 0) {
      markLineData.push({
        xAxis: nowIdx,
        lineStyle: { color: sciColors.axisLine, type: 'solid', width: 1.3 },
        label: {
          show: true,
          position: 'insideEndTop',
          formatter: `Now ${Math.round(snapshot.currentMg)}mg`,
          color: sciColors.axisLine,
          fontSize: 9,
          fontWeight: 'bold',
          fontFamily: SCI_FONT_FAMILY
        }
      });
    }

    if (bedtimeIdx >= 0 && bedtimeIdx !== nowIdx) {
      markLineData.push({
        xAxis: bedtimeIdx,
        lineStyle: { color: '#8491B4', type: 'dashed', width: 1.1 },
        label: {
          show: true,
          position: 'insideStartTop',
          formatter: `睡 ${settings.bedtime}`,
          color: '#8491B4',
          fontSize: 9,
          fontFamily: SCI_FONT_FAMILY
        }
      });
    }

    const markPointData = snapshot.intakeMarkers.map((m) => ({
      coord: [m.curveIndex, pts[m.curveIndex]?.mg ?? 0],
      value: `+${m.caffeineMg}`,
      itemStyle: { color: sciColors.expense, borderColor: sciColors.cardBg, borderWidth: 1.5 }
    }));

    return {
      tooltip: {
        ...sciTooltip,
        trigger: 'axis',
        formatter: (params: Array<{ dataIndex: number }>) => {
          const p = params[0];
          if (!p) return '';
          const pt = pts[p.dataIndex];
          if (!pt) return '';
          const timeDesc = formatClockWithDayHint(pt.timestampMs, nowMs);
          const status =
            pt.mg <= settings.sleepThresholdMg
              ? '<span style="color:#00A087">适合入睡</span>'
              : pt.mg >= 200
                ? '<span style="color:#E64B35">高兴奋负荷</span>'
                : '<span style="color:#3C5488">代谢中</span>';
          return `<b>${escapeHtml(timeDesc)}</b><br/>体内残余: <b>${pt.mg.toFixed(1)} mg</b><br/>状态: ${status}`;
        }
      },
      grid: { left: 42, right: 14, top: 24, bottom: 26 },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: pts.map((p) => p.label),
        ...sciAxis,
        axisLabel: {
          ...sciAxis.axisLabel,
          interval: 15
        }
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: yMax,
        name: 'mg',
        nameTextStyle: {
          color: sciColors.axisTitle,
          fontSize: 9,
          fontFamily: SCI_FONT_FAMILY,
          padding: [0, 0, 0, -18]
        },
        ...sciAxis,
        splitLine: { show: true, lineStyle: { color: sciColors.splitLine, type: 'dashed' } }
      },
      series: [
        {
          name: '体内咖啡因',
          type: 'line',
          smooth: false,
          showSymbol: false,
          lineStyle: { width: 2.2, color: sciColors.netWorth },
          itemStyle: { color: sciColors.netWorth },
          areaStyle: { color: sciColors.netWorthArea },
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            data: markLineData
          },
          markPoint:
            markPointData.length > 0
              ? {
                  symbol: 'circle',
                  symbolSize: 8,
                  label: { show: false },
                  data: markPointData
                }
              : undefined,
          data: pts.map((p) => p.mg)
        }
      ]
    };
  }, [isOpen, activeView, snapshot, settings, isDark, nowMs]);

  const dailyBarOption = useMemo(() => {
    if (!isOpen || activeView !== 'review') return null;
    const sciColors = getSciSemanticColors(isDark);
    const sciAxis = buildSciAxisBase(isDark);
    const sciTooltip = buildSciTooltipBase(isDark);
    const isSugar = barMetric === 'sugar';
    const limitVal = isSugar ? settings.dailySugarLimitG : settings.dailyLimitMg;
    const unitLabel = isSugar ? 'g' : 'mg';
    const maxVal = dailyCaffeinePoints.reduce(
      (m, p) => Math.max(m, isSugar ? p.sugarG : p.caffeineMg),
      0
    );
    const yMax = isSugar
      ? Math.max(limitVal + 10, Math.ceil((maxVal * 1.15) / 10) * 10)
      : Math.max(limitVal + 50, Math.ceil((maxVal * 1.15) / 50) * 50);

    const markLines: Array<Record<string, unknown>> = [
      {
        yAxis: limitVal,
        lineStyle: { color: sciColors.expense, type: 'dashed', width: 1.2 },
        label: {
          show: true,
          position: 'insideEndTop',
          formatter: isSugar ? `WHO 参考 ${limitVal}g` : `安全上限 ${limitVal}mg`,
          color: sciColors.expense,
          fontSize: 9,
          fontFamily: SCI_FONT_FAMILY
        }
      }
    ];
    if (dailyCaffeineStats.mean > 0) {
      markLines.push({
        yAxis: Math.round(dailyCaffeineStats.mean),
        lineStyle: { color: sciColors.meanLine, type: 'dotted', width: 1.1 },
        label: {
          show: true,
          position: 'insideStartTop',
          formatter: `Mean ${Math.round(dailyCaffeineStats.mean)}${unitLabel}`,
          color: sciColors.axisLabel,
          fontSize: 9,
          fontFamily: SCI_FONT_FAMILY
        }
      });
    }

    return {
      tooltip: {
        ...sciTooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: Array<{ dataIndex: number }>) => {
          const p = params[0];
          if (!p) return '';
          const pt = dailyCaffeinePoints[p.dataIndex];
          if (!pt) return '';
          return `<b>${escapeHtml(pt.date)}</b><br/>咖啡因: <b>${pt.caffeineMg} mg</b><br/>游离糖: <b>${pt.sugarG} g</b><br/>饮品: ${pt.count} 杯 · ${pt.volumeMl} ml`;
        }
      },
      grid: { left: 42, right: 14, top: 22, bottom: 26 },
      xAxis: {
        type: 'category',
        data: dailyCaffeinePoints.map((p) => p.label),
        ...sciAxis
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: yMax,
        name: isSugar ? 'g/d' : 'mg/d',
        nameTextStyle: {
          color: sciColors.axisTitle,
          fontSize: 9,
          fontFamily: SCI_FONT_FAMILY,
          padding: [0, 0, 0, -14]
        },
        ...sciAxis,
        splitLine: { show: true, lineStyle: { color: sciColors.splitLine, type: 'dashed' } }
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: barDays === 14 ? 16 : 9,
          data: dailyCaffeinePoints.map((p) => {
            const val = isSugar ? p.sugarG : p.caffeineMg;
            const exceeded = val > limitVal;
            return {
              value: val,
              itemStyle: {
                borderRadius: [1, 1, 0, 0],
                color: exceeded ? sciColors.expense : isSugar ? '#D97706' : sciColors.balance,
                borderColor: exceeded ? sciColors.expenseBorder : isSugar ? '#B45309' : sciColors.axisLine,
                borderWidth: 0.8
              }
            };
          }),
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            data: markLines
          }
        }
      ]
    };
  }, [
    isOpen,
    activeView,
    barMetric,
    dailyCaffeinePoints,
    dailyCaffeineStats.mean,
    barDays,
    settings.dailyLimitMg,
    settings.dailySugarLimitG,
    isDark
  ]);

  const openFromPreset = (preset: DrinkPreset) => {
    const now = new Date();
    const health = resolveDrinkHealthInfo(preset);
    const nextDate = getLocalDateString(now);
    const nextTime = getLocalTimeString(now);
    const nextPrice = preset.defaultPriceCents > 0 ? centsToYuanString(preset.defaultPriceCents) : '';
    const nextCaffeine = String(preset.caffeineMg);
    const nextVol = String(preset.volumeMl);
    const nextSugar = String(health.sugarG);
    setEditingLog(null);
    setFormIsCustomMode(false);
    setFormName(preset.name);
    setFormBrand(preset.brand ?? '');
    setFormCategory(preset.category);
    setFormDate(nextDate);
    setFormTime(nextTime);
    setFormCaffeineMg(nextCaffeine);
    setFormVolumeMl(nextVol);
    setFormPriceYuan(nextPrice);
    setFormHealthTier(health.healthTier);
    setFormSugarG(nextSugar);
    setFormSugarLevel(health.sugarLevel);
    setFormBaseSugarG(inferFullSugarBaseG(health.sugarG, health.sugarLevel));
    setFormBaseTier(health.healthTier);
    setFormSyncLedger(preset.defaultPriceCents > 0);
    setFormSaveAsCustom(false);
    setFormAccountId(activeAccounts[0]?.id ?? '');
    setFormNote('');
    formInitialSnapRef.current = JSON.stringify([
      preset.name,
      preset.brand ?? '',
      preset.category,
      nextDate,
      nextTime,
      nextCaffeine,
      nextVol,
      nextPrice,
      health.healthTier,
      nextSugar,
      health.sugarLevel ?? '',
      ''
    ]);
    setFormOpen(true);
  };

  const openCustomNew = () => {
    const now = new Date();
    const nextDate = getLocalDateString(now);
    const nextTime = getLocalTimeString(now);
    setEditingLog(null);
    setFormIsCustomMode(true);
    setFormName('');
    setFormBrand('');
    setFormCategory('coffee');
    setFormDate(nextDate);
    setFormTime(nextTime);
    setFormCaffeineMg('100');
    setFormVolumeMl('350');
    setFormPriceYuan('');
    setFormHealthTier('clean');
    setFormSugarG('0');
    setFormSugarLevel('none');
    setFormBaseSugarG(0);
    setFormBaseTier('clean');
    setFormSyncLedger(false);
    setFormSaveAsCustom(true);
    setFormAccountId(activeAccounts[0]?.id ?? '');
    setFormNote('');
    formInitialSnapRef.current = JSON.stringify([
      '',
      '',
      'coffee',
      nextDate,
      nextTime,
      '100',
      '350',
      '',
      'clean',
      '0',
      'none',
      ''
    ]);
    setFormOpen(true);
  };

  const handleSelectSugarLevel = (lvl: DrinkSugarLevel) => {
    const adjusted = applySugarLevelAdjustment(formBaseSugarG, formBaseTier, lvl, formCategory);
    setFormSugarLevel(lvl);
    setFormSugarG(String(adjusted.sugarG));
    setFormHealthTier(adjusted.healthTier);
  };

  const handleResistDrink = async (swapPresetId?: string) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const drinkName = formName.trim() || '高糖饮品';
      const savedSugarG = Math.max(0, Math.round(Number(formSugarG) || 0));
      let savedPriceCents = 0;
      try {
        savedPriceCents = formPriceYuan.trim() ? parseAmountToCents(formPriceYuan) : 0;
      } catch {
        savedPriceCents = 0;
      }
      const swapPreset = swapPresetId ? DRINK_PRESETS.find((p) => p.id === swapPresetId) : undefined;
      await addDrinkResistLog({
        drinkName,
        savedSugarG,
        savedPriceCents,
        replacedWith: swapPreset ? swapPreset.name : '白水 / 纯茶',
        date: formDate || todayStr
      });
      if (swapPreset) {
        openFromPreset(swapPreset);
        onToast(
          `克制成功！少喝 ${savedSugarG}g 糖，已切换为「${swapPreset.name}」`,
          'success'
        );
      } else {
        setFormOpen(false);
        onToast(
          `克制成功！少摄入 ${savedSugarG}g 游离糖${
            savedPriceCents > 0 && !hideAmounts ? `，省下 ${formatMoney(savedPriceCents)}` : ''
          }`,
          'success'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '记录克制失败', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleQuickResistOneTap = async (label: string, savedSugarG: number, savedPriceCents: number) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await addDrinkResistLog({
        drinkName: label,
        savedSugarG,
        savedPriceCents,
        replacedWith: '白水 / 纯茶',
        date: todayStr
      });
      setShowQuickResistBar(false);
      onToast(
        `忍住「${label}」+1！少摄入 ${savedSugarG}g 糖${
          savedPriceCents > 0 && !hideAmounts ? ` · 省 ${formatMoney(savedPriceCents)}` : ''
        }`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : '记录克制失败', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleQuickUseConsumable = async (item: ConsumableItem) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const { item: updated, reachedTotalUnits, syncedCaffeineMg } = await logConsumableUsage(item.id, { count: 1 });
      setNowMs(Date.now());
      const remStr = updated.totalUnits ? ` · 剩 ${Math.max(0, updated.totalUnits - updated.usedCount)}/${updated.totalUnits}` : '';
      onToast(`已冲泡「${item.name}」+${syncedCaffeineMg}mg（库存 -1${remStr}）`, 'success');
      if (reachedTotalUnits && updated.status === 'in_use') {
        if (window.confirm(`「${item.name}」已用完预设份数，是否标记为已用完？`)) {
          await finishConsumable(item.id);
          onToast(`已将「${item.name}」标记为已用完`, 'info');
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '同步消耗品打卡失败', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteCustomPreset = async (id: string, name: string) => {
    if (!window.confirm(`删除自定义饮品「${name}」？（已记录的历史饮品不受影响）`)) return;
    await deleteCustomDrinkPreset(id);
    onToast(`已删除自定义饮品「${name}」`, 'info');
  };

  const openEditLog = (log: DrinkLog) => {
    const health = resolveDrinkHealthInfo(log);
    const nextPrice = log.priceCents > 0 ? centsToYuanString(log.priceCents) : '';
    const nextCaffeine = String(log.caffeineMg);
    const nextVol = String(log.volumeMl);
    const nextSugar = String(health.sugarG);
    setEditingLog(log);
    setFormIsCustomMode(false);
    setFormName(log.name);
    setFormBrand(log.brand ?? '');
    setFormCategory(log.category);
    setFormDate(log.date);
    setFormTime(log.time);
    setFormCaffeineMg(nextCaffeine);
    setFormVolumeMl(nextVol);
    setFormPriceYuan(nextPrice);
    setFormHealthTier(health.healthTier);
    setFormSugarG(nextSugar);
    setFormSugarLevel(health.sugarLevel);
    setFormBaseSugarG(inferFullSugarBaseG(health.sugarG, health.sugarLevel));
    setFormBaseTier(health.healthTier);
    setFormSyncLedger(false);
    setFormAccountId(activeAccounts[0]?.id ?? '');
    setFormNote(log.note);
    formInitialSnapRef.current = JSON.stringify([
      log.name,
      log.brand ?? '',
      log.category,
      log.date,
      log.time,
      nextCaffeine,
      nextVol,
      nextPrice,
      health.healthTier,
      nextSugar,
      health.sugarLevel ?? '',
      log.note
    ]);
    setFormOpen(true);
  };

  const requestCloseFormByBackdrop = () => {
    const currentSnap = JSON.stringify([
      formName,
      formBrand,
      formCategory,
      formDate,
      formTime,
      formCaffeineMg,
      formVolumeMl,
      formPriceYuan,
      formHealthTier,
      formSugarG,
      formSugarLevel ?? '',
      formNote
    ]);
    const isDirty = formInitialSnapRef.current !== '' && currentSnap !== formInitialSnapRef.current;
    if (formIsCustomMode || isDirty) {
      if (!window.confirm('当前表单有未保存内容，确认放弃并关闭吗？')) return;
    }
    setFormOpen(false);
  };

  const handleSaveLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      onToast('请输入饮品名称', 'error');
      return;
    }
    let priceCents = 0;
    try {
      priceCents = formPriceYuan.trim() ? parseAmountToCents(formPriceYuan) : 0;
    } catch (err) {
      onToast(err instanceof Error ? err.message : '金额格式无效', 'error');
      return;
    }
    if (!editingLog && formSyncLedger && priceCents > 0) {
      if (!formAccountId || !activeAccounts.some((a) => a.id === formAccountId)) {
        onToast('请先选择有效的扣款账户', 'error');
        return;
      }
    }
    setSaving(true);
    try {
      const caffeineMg = Math.max(0, Math.round(Number(formCaffeineMg) || 0));
      const volumeMl = Math.max(0, Math.round(Number(formVolumeMl) || 0));
      const sugarG = Math.max(0, Math.round(Number(formSugarG) || 0));

      if (editingLog) {
        await updateDrinkLog(editingLog.id, {
          name: formName,
          brand: formBrand,
          category: formCategory,
          date: formDate,
          time: formTime,
          caffeineMg,
          volumeMl,
          priceCents,
          healthTier: formHealthTier,
          sugarG,
          sugarLevel: formSugarLevel,
          note: formNote
        });
        onToast('饮品记录已更新', 'success');
      } else {
        await createDrinkLog({
          name: formName,
          brand: formBrand,
          category: formCategory,
          date: formDate,
          time: formTime,
          caffeineMg,
          volumeMl,
          priceCents,
          healthTier: formHealthTier,
          sugarG,
          sugarLevel: formSugarLevel,
          note: formNote,
          syncToLedger: formSyncLedger && priceCents > 0,
          accountId: formAccountId
        });
        if (formSaveAsCustom) {
          await saveCustomDrinkPreset({
            name: formName,
            brand: formBrand,
            category: formCategory,
            caffeineMg,
            volumeMl,
            defaultPriceCents: priceCents,
            healthTier: formHealthTier,
            sugarG,
            sugarLevel: formSugarLevel,
            note: formNote
          });
        }
        onToast(
          formSyncLedger && priceCents > 0
            ? `已记录「${formName.trim()}」并同步记账${formSaveAsCustom ? '（已存入自定义饮品）' : ''}`
            : `已记录「${formName.trim()}」${formSaveAsCustom ? '（已存入自定义饮品）' : ''}`,
          'success'
        );
      }
      setNowMs(Date.now());
      setFormOpen(false);
      setShowPresetLibrary(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLog = async (log: DrinkLog) => {
    const msg = log.linkedConsumableId
      ? `确认删除「${log.name}」这条饮品记录？将同时恢复对应消耗品库存（不会误删已关联的消费账单）`
      : `确认删除「${log.name}」这条饮品记录？（不会误删已关联的消费账单）`;
    if (!window.confirm(msg)) return;
    try {
      await deleteDrinkLog(log.id);
      setNowMs(Date.now());
      onToast(log.linkedConsumableId ? '已删除饮品记录并恢复消耗品库存' : '已删除饮品记录', 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  if (!isOpen) return null;

  const dailyPct = Math.min(100, Math.round(snapshot.dailyLimitRatio * 100));
  const bedtimeRisk = snapshot.bedtimePredictedMg > settings.sleepThresholdMg;

  return (
    <div
      className={
        embedded
          ? 'w-full'
          : 'fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center pt-6'
      }
      onClick={embedded ? undefined : onClose}
    >
      <div
        onClick={embedded ? undefined : (e) => e.stopPropagation()}
        className={
          embedded
            ? 'w-full flex flex-col'
            : 'w-full max-w-lg bg-slate-50 dark:bg-slate-950 rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[92dvh] flex flex-col overflow-hidden animate-sheet-up'
        }
      >
        {/* 顶部栏 */}
        {embedded ? (
          <div className="px-4 pt-2 pb-1 flex items-center justify-between gap-2">
            <div className="text-[11px] font-mono text-slate-400">
              PK Model · t½ = {settings.halfLifeHours}h · Sleep {settings.bedtime} · Safe ≤ {settings.sleepThresholdMg}mg
            </div>
            <button
              type="button"
              onClick={() => setShowPkSettings((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1 transition ${
                showPkSettings
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'surface-card text-slate-600 dark:text-slate-300'
              }`}
              aria-label="药代参数设置"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>参数</span>
            </button>
          </div>
        ) : (
          <div className="px-4 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-[#3C5488]/10 dark:bg-[#6E88C4]/20 text-[#3C5488] dark:text-[#6E88C4] flex items-center justify-center shrink-0">
                <Coffee className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  饮品与咖啡因代谢监测
                </div>
                <div className="text-[10px] font-mono text-slate-400">
                  PK Model · t½ = {settings.halfLifeHours}h · Sleep {settings.bedtime}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setShowPkSettings((v) => !v)}
                className={`p-2 rounded-xl transition ${
                  showPkSettings
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
                aria-label="药代参数设置"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
              <button type="button" onClick={onClose} className="p-2 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
        )}

        {/* 吸顶双 Tab 切换栏：今日记录（高频 3 秒打卡） | 周期复盘（30天矩阵 + 趋势 + 三线表 + 历史筛选） */}
        <div
          className={`sticky top-0 z-10 px-4 py-2 ${
            embedded
              ? 'bg-slate-50/95 dark:bg-slate-950/95 backdrop-blur-md'
              : 'bg-slate-50/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-black/[0.04] dark:border-white/[0.06]'
          }`}
        >
          <div className="grid grid-cols-2 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold gap-1">
            <button
              type="button"
              onClick={() => setActiveView('today')}
              className={`py-1.5 rounded-lg transition flex items-center justify-center gap-1.5 ${
                activeView === 'today'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <span>今日记录</span>
              {todayLogs.length > 0 && (
                <span className="text-[10px] font-mono px-1.5 py-0 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                  {todayLogs.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveView('review')}
              className={`py-1.5 rounded-lg transition flex items-center justify-center gap-1.5 ${
                activeView === 'review'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <span>周期复盘</span>
              {drinkLogs.length > 0 && (
                <span className="text-[10px] font-mono opacity-60">{drinkLogs.length}</span>
              )}
            </button>
          </div>
        </div>

        {/* 主滚动内容区 */}
        <div className={embedded ? 'px-4 pt-2 pb-28 space-y-3.5' : 'flex-1 overflow-y-auto px-4 py-3.5 space-y-3.5 safe-pb'}>
          {/* 可折叠 PK 生理参数调节条 */}
          {showPkSettings && (
            <div className="surface-card rounded-2xl p-3.5 space-y-3">
              <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                个人咖啡因代谢参数（实时重算曲线）
              </div>
              <div className="space-y-2.5 text-xs">
                <div>
                  <div className="text-[11px] text-slate-400 mb-1">代谢半衰期 t½（当前 {settings.halfLifeHours} 小时）</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      { label: '快代谢 3.5h', v: 3.5 },
                      { label: '标准 5.0h', v: 5.0 },
                      { label: '偏敏感 6.5h', v: 6.5 }
                    ].map((opt) => (
                      <button
                        key={opt.v}
                        type="button"
                        onClick={() => void savePreferences({ caffeineHalfLifeHours: opt.v })}
                        className={`py-1.5 rounded-lg text-[11px] font-bold transition ${
                          settings.halfLifeHours === opt.v
                            ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[11px] text-slate-400 block mb-1">目标入睡时间</label>
                    <input
                      type="time"
                      value={settings.bedtime}
                      onChange={(e) => {
                        if (e.target.value) void savePreferences({ caffeineBedtime: e.target.value });
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-mono font-bold outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400 block mb-1">安睡残余阈值</label>
                    <div className="grid grid-cols-3 gap-1">
                      {[30, 50, 80].map((th) => (
                        <button
                          key={th}
                          type="button"
                          onClick={() => void savePreferences({ caffeineSleepThresholdMg: th })}
                          className={`py-1.5 rounded-lg text-[11px] font-mono font-bold ${
                            settings.sleepThresholdMg === th
                              ? 'bg-[#00A087] text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {th}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* 控糖与红灯饮品管控参数 */}
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">
                        每周红灯上限（{settings.weeklyUnhealthyDrinkLimit} 杯）
                      </label>
                      <div className="grid grid-cols-4 gap-1">
                        {[1, 2, 3, 5].map((lim) => (
                          <button
                            key={lim}
                            type="button"
                            onClick={() => void savePreferences({ weeklyUnhealthyDrinkLimit: lim })}
                            className={`py-1.5 rounded-lg text-[11px] font-mono font-bold ${
                              settings.weeklyUnhealthyDrinkLimit === lim
                                ? 'bg-rose-500 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {lim}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">
                        每日游离糖上限（{settings.dailySugarLimitG}g）
                      </label>
                      <div className="grid grid-cols-3 gap-1">
                        {[25, 35, 50].map((g) => (
                          <button
                            key={g}
                            type="button"
                            onClick={() => void savePreferences({ dailySugarLimitG: g })}
                            className={`py-1.5 rounded-lg text-[11px] font-mono font-bold ${
                              settings.dailySugarLimitG === g
                                ? 'bg-amber-500 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {g}g
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <label className="flex items-center justify-between gap-2 text-[11px] cursor-pointer px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70">
                    <div>
                      <div className="font-bold text-slate-700 dark:text-slate-200">将黄灯代糖/轻负担一并计入周管控</div>
                      <div className="text-[10px] text-slate-400">默认关闭：无糖可乐等代糖碳酸记黄灯，不消耗红灯配额</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.countModerateAsUnhealthy}
                      onChange={(e) => void savePreferences({ countModerateAsUnhealthy: e.target.checked })}
                      className="w-4 h-4 accent-amber-500 shrink-0"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {activeView === 'today' ? (
            <>
              {/* 核心实时 KPI + 控糖概览卡 */}
              <div className="hero-minimal rounded-[22px] p-4 space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <div className="text-[10px] font-mono text-slate-400">当前体内残余</div>
                    <div
                      className={`text-xl font-extrabold tabular-nums mt-0.5 ${
                        snapshot.currentMg >= 200
                          ? 'text-[#E64B35]'
                          : snapshot.currentMg > settings.sleepThresholdMg
                            ? 'text-slate-900 dark:text-white'
                            : 'text-[#00A087] dark:text-[#19B89D]'
                      }`}
                    >
                      {Math.round(snapshot.currentMg)}
                      <span className="text-[11px] font-semibold text-slate-400 ml-0.5">mg</span>
                    </div>
                  </div>
                  <div className="border-x border-slate-100 dark:border-slate-800">
                    <div className="text-[10px] font-mono text-slate-400">今日累计摄入</div>
                    <div
                      className={`text-xl font-extrabold tabular-nums mt-0.5 ${
                        snapshot.todayIntakeMg > settings.dailyLimitMg
                          ? 'text-[#E64B35]'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {snapshot.todayIntakeMg}
                      <span className="text-[10px] font-mono text-slate-400">/{settings.dailyLimitMg}</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-mono text-slate-400">{settings.bedtime} 睡前预计</div>
                    <div
                      className={`text-xl font-extrabold tabular-nums mt-0.5 ${
                        bedtimeRisk ? 'text-[#E64B35]' : 'text-[#00A087] dark:text-[#19B89D]'
                      }`}
                    >
                      {Math.round(snapshot.bedtimePredictedMg)}
                      <span className="text-[11px] font-semibold text-slate-400 ml-0.5">mg</span>
                    </div>
                  </div>
                </div>

                {/* 每日 400mg 进度条 + 安全入睡结论 */}
                <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                  <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${dailyPct}%`,
                        backgroundColor:
                          snapshot.todayIntakeMg > settings.dailyLimitMg
                            ? '#E64B35'
                            : dailyPct >= 75
                              ? '#F39B7F'
                              : '#00A087'
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] gap-2">
                    <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                      今日 {snapshot.todayCount} 杯 · {snapshot.todayVolumeMl} ml
                      {snapshot.todaySpendCents > 0
                        ? ` · ${maskAmount(formatMoney(snapshot.todaySpendCents), hideAmounts)}`
                        : ''}
                    </span>
                    <span
                      className={`font-bold flex items-center gap-1 shrink-0 ${
                        bedtimeRisk ? 'text-[#E64B35]' : 'text-[#00A087] dark:text-[#19B89D]'
                      }`}
                    >
                      <Moon className="w-3 h-3" />
                      {snapshot.safeSleepAtMs
                        ? `≤${settings.sleepThresholdMg}mg: ${formatClockWithDayHint(snapshot.safeSleepAtMs, nowMs)}`
                        : '当前已达安睡水平'}
                    </span>
                  </div>
                </div>

                {/* 饮品健康分级与控糖紧凑指标行 */}
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl bg-slate-50/90 dark:bg-slate-800/60 px-2 py-1.5">
                      <div className="text-[10px] text-slate-400">
                        {healthStats.countModerateAsUnhealthy ? '本周管控' : '本周红灯'}
                      </div>
                      <div
                        className={`text-sm font-extrabold font-mono tabular-nums mt-0.5 ${
                          healthStats.weekControlledCount > healthStats.weeklyLimit
                            ? 'text-[#E64B35]'
                            : healthStats.weekControlledCount === healthStats.weeklyLimit && healthStats.weeklyLimit > 0
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-[#00A087] dark:text-[#19B89D]'
                        }`}
                      >
                        {healthStats.weekControlledCount}/{healthStats.weeklyLimit}
                        <span className="text-[10px] font-sans font-semibold text-slate-400 ml-0.5">杯</span>
                      </div>
                      <div className="h-1 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden mt-1">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.min(100, Math.round(healthStats.weekQuotaRatio * 100))}%`,
                            backgroundColor:
                              healthStats.weekControlledCount > healthStats.weeklyLimit
                                ? '#E64B35'
                                : healthStats.weekQuotaRatio >= 0.75
                                  ? '#D97706'
                                  : '#00A087'
                          }}
                        />
                      </div>
                    </div>

                    <div className="rounded-xl bg-slate-50/90 dark:bg-slate-800/60 px-2 py-1.5">
                      <div className="text-[10px] text-slate-400">控糖连胜</div>
                      <div className="text-sm font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                        {healthStats.cleanStreakDays > 0 ? (
                          <>
                            {healthStats.cleanStreakDays}
                            <span className="text-[10px] font-sans font-semibold text-slate-400 ml-0.5">天</span>
                          </>
                        ) : (
                          <span className="text-xs font-sans text-slate-400">待开启</span>
                        )}
                      </div>
                      <div className="text-[9px] text-slate-400 truncate mt-0.5">
                        本周黄灯 {healthStats.weekModerateCount} 杯
                      </div>
                    </div>

                    <div className="rounded-xl bg-slate-50/90 dark:bg-slate-800/60 px-2 py-1.5">
                      <div className="text-[10px] text-slate-400">今日游离糖</div>
                      <div
                        className={`text-sm font-extrabold font-mono tabular-nums mt-0.5 ${
                          healthStats.todaySugarG > healthStats.dailySugarLimitG
                            ? 'text-[#E64B35]'
                            : healthStats.todaySugarG > 0
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-[#00A087] dark:text-[#19B89D]'
                        }`}
                      >
                        {healthStats.todaySugarG}
                        <span className="text-[10px] font-normal text-slate-400">/{healthStats.dailySugarLimitG}g</span>
                      </div>
                      <div className="text-[9px] text-slate-400 truncate mt-0.5">
                        本周累计 {healthStats.weekTotalSugarG}g
                      </div>
                    </div>
                  </div>

                  {healthStats.resistCount > 0 && (
                    <div className="space-y-1.5">
                      <button
                        type="button"
                        onClick={() => setShowResistDrawer((v) => !v)}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/60 flex items-center justify-between text-[11px] text-emerald-800 dark:text-emerald-200"
                      >
                        <span className="flex items-center gap-1.5 font-bold truncate">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="truncate">
                            已忍住 {healthStats.resistCount} 次 · 少喝 {healthStats.resistSavedSugarG}g 糖
                            {healthStats.resistSavedPriceCents > 0
                              ? ` · 省 ${maskAmount(formatMoney(healthStats.resistSavedPriceCents, { compact: true }), hideAmounts)}`
                              : ''}
                          </span>
                        </span>
                        <span className="text-[10px] text-emerald-600 dark:text-emerald-400 shrink-0 ml-1">
                          {showResistDrawer ? '收起' : '明细'}
                        </span>
                      </button>
                      {showResistDrawer && (
                        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 divide-y divide-slate-100 dark:divide-slate-800 px-2.5">
                          {resistLogs.slice(0, 8).map((r) => (
                            <div key={r.id} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                              <div className="min-w-0">
                                <span className="font-semibold text-slate-700 dark:text-slate-200">
                                  忍住 {r.drinkName}
                                </span>
                                <span className="text-[10px] text-slate-400 ml-1.5 font-mono">
                                  {r.date.slice(5)} · -{r.savedSugarG}g糖
                                  {r.replacedWith ? ` → ${r.replacedWith}` : ''}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!window.confirm(`确认撤销「忍住 ${r.drinkName}」这条克制记录？`)) return;
                                  await deleteDrinkResistLog(r.id);
                                  onToast('已撤销该条克制记录', 'info');
                                }}
                                className="p-1 text-slate-400 hover:text-rose-500 shrink-0"
                                aria-label="删除克制记录"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* 快捷打卡 + 「忍住了 +1」入口 */}
              <div className="surface-card rounded-[22px] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="sci-panel-letter text-slate-900 dark:text-white">a</span>
                    <span className="text-[15px] font-extrabold text-slate-900 dark:text-white truncate">
                      常喝快点
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowQuickResistBar((v) => !v)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 transition active:scale-95 ${
                        showQuickResistBar
                          ? 'bg-emerald-600 text-white'
                          : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60'
                      }`}
                    >
                      <ShieldCheck className="w-3 h-3" />
                      忍住了 +1
                    </button>
                    <button
                      type="button"
                      onClick={openCustomNew}
                      className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                    >
                      + 自定义
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPresetLibrary(true)}
                      className="px-2 py-1 rounded-lg bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-0.5 active:scale-95"
                    >
                      <Plus className="w-3 h-3" />
                      全部
                    </button>
                  </div>
                </div>

                {showQuickResistBar && (
                  <div className="rounded-xl bg-emerald-50/75 dark:bg-emerald-950/35 border border-emerald-200/70 dark:border-emerald-800/60 p-2.5 space-y-2">
                    <div className="text-[11px] font-bold text-emerald-800 dark:text-emerald-200">
                      刚刚忍住了哪款高糖诱惑？（一键记入控糖成就）
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {[
                        { label: '高糖奶茶', sugarG: 30, priceCents: 1600 },
                        { label: '含糖可乐/汽水', sugarG: 35, priceCents: 350 },
                        { label: '瓶装甜茶/功能饮', sugarG: 27, priceCents: 600 }
                      ].map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleQuickResistOneTap(opt.label, opt.sugarG, opt.priceCents)}
                          className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 text-left active:scale-95 transition disabled:opacity-50"
                        >
                          <div className="text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate">
                            {opt.label}
                          </div>
                          <div className="text-[9px] font-mono text-emerald-600 dark:text-emerald-400">
                            -{opt.sugarG}g糖
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 我的自定义饮品快捷栏 */}
                {customPresets.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-bold text-slate-400 flex items-center gap-1">
                      <BookmarkPlus className="w-3 h-3 text-emerald-500" />
                      <span>我的自定义饮品（{customPresets.length}）</span>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                      {customPresets.map((cp) => {
                        const h = resolveDrinkHealthInfo(cp);
                        return (
                          <button
                            key={cp.id}
                            type="button"
                            onClick={() => openFromPreset({ ...cp, healthTier: h.healthTier, sugarG: h.sugarG })}
                            className="shrink-0 px-2.5 py-1.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/60 text-left active:scale-95 transition"
                          >
                            <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-900 dark:text-emerald-200 max-w-[140px]">
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: DRINK_HEALTH_TIER_META[h.healthTier].dotColor }}
                              />
                              <span className="truncate">{cp.name}</span>
                            </div>
                            <div className="text-[9px] font-mono text-emerald-700/80 dark:text-emerald-300/80">
                              {cp.caffeineMg}mg · {h.sugarG}g糖
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 我的在用咖啡消耗品直连栏 */}
                {caffeinatedConsumables.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-bold text-slate-400 flex items-center gap-1">
                      <Package className="w-3 h-3 text-amber-500" />
                      <span>在用咖啡 / 茶消耗品（点一下自动扣库存 + 入曲线）</span>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                      {caffeinatedConsumables.map((item) => {
                        const rem =
                          item.totalUnits && item.totalUnits > 0
                            ? Math.max(0, item.totalUnits - item.usedCount)
                            : null;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleQuickUseConsumable(item)}
                            className="shrink-0 px-2.5 py-1.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/35 border border-amber-200/70 dark:border-amber-800/60 text-left active:scale-95 transition disabled:opacity-50"
                          >
                            <div className="text-[11px] font-bold text-amber-900 dark:text-amber-200 max-w-[140px] truncate">
                              ☕ {item.name}
                            </div>
                            <div className="text-[9px] font-mono text-amber-700/80 dark:text-amber-300/80">
                              +{item.caffeineSync?.caffeineMgPerUse ?? 0}mg
                              {rem !== null ? ` · 剩 ${rem}/${item.totalUnits}` : ` · 已用${item.usedCount}次`}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  {frequentPresets.map((preset) => {
                    const tierMeta = DRINK_HEALTH_TIER_META[preset.healthTier];
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => openFromPreset(preset)}
                        className="text-left p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 active:scale-[0.98] transition space-y-1"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: tierMeta.dotColor }}
                            title={tierMeta.label}
                          />
                          <span className="text-xs font-bold text-slate-900 dark:text-white truncate">{preset.name}</span>
                        </div>
                        <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                          <span className={preset.caffeineMg > 0 ? 'text-[#3C5488] dark:text-[#6E88C4] font-bold' : ''}>
                            {preset.caffeineMg}mg · {preset.sugarG > 0 ? `${preset.sugarG}g糖` : '0糖'}
                          </span>
                          {preset.defaultPriceCents > 0 && (
                            <span>{maskAmount(formatMoney(preset.defaultPriceCents, { compact: true }), hideAmounts)}</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 今日饮品列表（编辑 / 删除） */}
              <div className="surface-card rounded-[22px] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="sci-panel-letter text-slate-900 dark:text-white">b</span>
                    <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                      今日饮品列表
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveView('review')}
                    className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400"
                  >
                    历史共 {drinkLogs.length} 杯 →
                  </button>
                </div>

                {todayLogs.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-400 space-y-1">
                    <div>今天还没有饮品记录，保持纯净白水日或点上方快点打卡</div>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {todayLogs.map((log) => {
                      const health = resolveDrinkHealthInfo(log);
                      const tierMeta = DRINK_HEALTH_TIER_META[health.healthTier];
                      return (
                        <div key={log.id} className="py-2.5 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => openEditLog(log)}
                            className="flex-1 min-w-0 text-left active:opacity-75"
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: tierMeta.dotColor }}
                                title={tierMeta.label}
                              />
                              <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                {log.name}
                              </span>
                              <span className={`px-1.5 py-0 rounded text-[9px] font-bold shrink-0 ${tierMeta.badgeClass}`}>
                                {tierMeta.shortLabel}
                              </span>
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                              <span>今天 {log.time}</span>
                              <span>·</span>
                              <span className="font-bold text-slate-600 dark:text-slate-300">{log.caffeineMg} mg</span>
                              <span>· {health.sugarG > 0 ? `${health.sugarG}g 糖` : '0g 糖'}</span>
                              {log.priceCents > 0 && (
                                <span>· {maskAmount(formatMoney(log.priceCents), hideAmounts)}</span>
                              )}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteLog(log)}
                            className="p-1.5 text-slate-300 hover:text-rose-500 shrink-0"
                            aria-label="删除饮品记录"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Panel c: SCI 实时 Bateman 咖啡因代谢曲线 */}
              <div className="surface-card rounded-[22px] p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="sci-panel-letter text-slate-900 dark:text-white">c</span>
                      <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                        咖啡因实时代谢曲线
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      Real-time Pharmacokinetics (-6h → +18h) · Bateman Model
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (exportEChartPng(pkChartInstRef.current, `qingji_caffeine_pk_${todayStr}.png`)) {
                          onToast('已保存高清白底 PK 曲线 PNG', 'success');
                        }
                      }}
                      className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 active:scale-95 transition"
                      aria-label="保存高清 PNG"
                      title="保存高清白底 PNG"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <EChartBox
                  key="pk-today"
                  option={pkChartOption}
                  isDark={isDark}
                  className="w-full h-52"
                  onChartReady={(inst) => {
                    pkChartInstRef.current = inst;
                  }}
                />
                <p className="text-[10px] text-slate-400 leading-relaxed">
                  <strong className="text-slate-500 dark:text-slate-300">Fig. PK-1 |</strong> 一室口服吸收-消除模型（达峰 Tmax ≈ 45 min，t½ = {settings.halfLifeHours} h），自动叠加过去 48 小时内所有含咖啡因饮品。
                </p>
              </div>
            </>
          ) : (
            <>
              {/* 周期复盘 Panel a: 近 30 天饮品健康分级矩阵 */}
              <div className="surface-card rounded-[22px] p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="sci-panel-letter text-slate-900 dark:text-white">a</span>
                      <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                        近 30 天饮品健康矩阵
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      30-Day Sugar & Drink Tier Matrix · Tap cell for daily logs
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400 shrink-0 pt-1">
                    <span className="inline-flex items-center gap-1">
                      <i className="w-2 h-2 rounded-[2px] inline-block bg-[#00A087]" />绿
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <i className="w-2 h-2 rounded-[2px] inline-block bg-[#D97706]" />黄
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <i className="w-2 h-2 rounded-[2px] inline-block bg-[#E64B35]" />红
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-10 gap-1.5">
                  {healthStats.matrix30d.map((cell) => {
                    const isSelected = selectedMatrixDate === cell.date;
                    const isTodayCell = cell.date === todayStr;
                    const bgStyle =
                      cell.status === 'unhealthy'
                        ? 'bg-[#E64B35] text-white'
                        : cell.status === 'moderate'
                          ? 'bg-[#D97706] text-white'
                          : cell.status === 'clean'
                            ? 'bg-[#00A087] text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-400';
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        onClick={() => setSelectedMatrixDate((prev) => (prev === cell.date ? null : cell.date))}
                        title={`${cell.date}：${cell.count}杯 · ${cell.sugarG}g糖`}
                        className={`aspect-square rounded-lg text-[9px] font-mono font-bold flex flex-col items-center justify-center transition active:scale-95 ${bgStyle} ${
                          isSelected
                            ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-white dark:ring-offset-slate-900'
                            : isTodayCell
                              ? 'ring-1 ring-slate-400 dark:ring-slate-500'
                              : ''
                        }`}
                      >
                        <span>{Number(cell.date.slice(8, 10))}</span>
                      </button>
                    );
                  })}
                </div>

                {selectedMatrixDate && (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-800 dark:text-slate-100 font-mono">
                        {selectedMatrixDate} 饮品明细（{selectedMatrixDayLogs.length} 杯）
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedMatrixDate(null)}
                        className="text-[11px] text-slate-400"
                      >
                        关闭
                      </button>
                    </div>
                    {selectedMatrixDayLogs.length === 0 ? (
                      <div className="text-[11px] text-slate-400">当日无饮品摄入记录（纯净白水日 ✨）</div>
                    ) : (
                      <div className="divide-y divide-slate-200/60 dark:divide-slate-700/60">
                        {selectedMatrixDayLogs.map((log) => {
                          const h = resolveDrinkHealthInfo(log);
                          const tierMeta = DRINK_HEALTH_TIER_META[h.healthTier];
                          return (
                            <div key={log.id} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                              <div className="min-w-0 flex items-center gap-1.5">
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: tierMeta.dotColor }}
                                />
                                <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                  {log.name}
                                </span>
                              </div>
                              <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 shrink-0">
                                {log.time} · {h.sugarG}g糖 · {log.caffeineMg}mg
                                {log.priceCents > 0
                                  ? ` · ${maskAmount(formatMoney(log.priceCents, { compact: true }), hideAmounts)}`
                                  : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 周期复盘 Panel b: 近 14/30 天咖啡因 & 游离糖柱状分布图 */}
              <div className="surface-card rounded-[22px] p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="sci-panel-letter text-slate-900 dark:text-white">b</span>
                      <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                        {barMetric === 'caffeine' ? '每日咖啡因趋势' : '每日游离糖趋势'}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      Daily {barMetric === 'caffeine' ? 'Caffeine' : 'Free Sugar'} ({barDays}d) · Dashed ={' '}
                      {barMetric === 'caffeine' ? `${settings.dailyLimitMg}mg` : `${settings.dailySugarLimitG}g`}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[10px] font-bold">
                      {(
                        [
                          { id: 'caffeine', label: '咖啡因' },
                          { id: 'sugar', label: '糖分' }
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setBarMetric(m.id)}
                          className={`px-2 py-1 rounded-md transition ${
                            barMetric === m.id
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-500'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[10px] font-bold">
                      {([14, 30] as const).map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setBarDays(d)}
                          className={`px-1.5 py-1 rounded-md transition ${
                            barDays === d
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-500'
                          }`}
                        >
                          {d}d
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          exportEChartPng(
                            dailyBarInstRef.current,
                            `qingji_drink_${barMetric}_${barDays}d_${todayStr}.png`
                          )
                        ) {
                          onToast('已保存每日趋势柱状图 PNG', 'success');
                        }
                      }}
                      className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 active:scale-95 transition"
                      aria-label="保存每日趋势 PNG"
                      title="保存高清白底 PNG"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <EChartBox
                  key={`bar-review-${barMetric}`}
                  option={dailyBarOption}
                  isDark={isDark}
                  className="w-full h-48"
                  onChartReady={(inst) => {
                    dailyBarInstRef.current = inst;
                  }}
                />
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
                  <div className="bg-slate-50 dark:bg-slate-800/50 rounded-lg px-2.5 py-1.5">
                    <div className="text-[9px] uppercase tracking-wider text-slate-400">Mean ± SD</div>
                    <div className="font-bold text-slate-800 dark:text-slate-100 mt-0.5">
                      {Math.round(dailyCaffeineStats.mean)} ± {Math.round(dailyCaffeineStats.sd)}{' '}
                      {barMetric === 'caffeine' ? 'mg/d' : 'g/d'}
                    </div>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/50 rounded-lg px-2.5 py-1.5">
                    <div className="text-[9px] uppercase tracking-wider text-slate-400">Median (IQR)</div>
                    <div className="font-bold text-slate-800 dark:text-slate-100 mt-0.5">
                      {Math.round(dailyCaffeineStats.median)} ({Math.round(dailyCaffeineStats.iqr)}){' '}
                      {barMetric === 'caffeine' ? 'mg/d' : 'g/d'}
                    </div>
                  </div>
                </div>
              </div>

              {/* 周期复盘 Panel c: Table 1 · 饮品摄入定量表 */}
              <div className="surface-card rounded-[22px] p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="sci-panel-letter text-slate-900 dark:text-white">c</span>
                      <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                        Table 1 · 饮品摄入定量表
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      Daily Mean {periodStats.dailyAvgCaffeineMg} mg/d · Sugar {periodStats.totalSugarG}g
                      {periodStats.centsPer100MgCaffeine !== null && !hideAmounts
                        ? ` · ${formatMoney(periodStats.centsPer100MgCaffeine)} / 100mg`
                        : ''}
                    </div>
                  </div>
                  <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-bold shrink-0">
                    {([7, 30] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setStatsDays(d)}
                        className={`px-2 py-1 rounded-md transition ${
                          statsDays === d
                            ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-500'
                        }`}
                      >
                        近{d}天
                      </button>
                    ))}
                  </div>
                </div>

                {periodStats.rows.length === 0 ? (
                  <div className="text-xs text-slate-400 py-4 text-center">近 {statsDays} 天暂无饮品统计数据</div>
                ) : (
                  <div className="space-y-2">
                    <table className="sci-table text-[11px]">
                      <thead>
                        <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                          <th className="py-2 text-left font-bold">Category</th>
                          <th className="py-2 px-1 text-center font-bold w-8">灯</th>
                          <th className="py-2 px-1 text-center font-bold w-7">n</th>
                          <th className="py-2 px-1 text-right font-bold">Caff.</th>
                          <th className="py-2 px-1 text-right font-bold">Sugar</th>
                          <th className="py-2 pl-1 text-right font-bold">Spend</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {periodStats.rows.map((row, idx) => {
                          const tierMeta = DRINK_HEALTH_TIER_META[row.dominantTier];
                          return (
                            <tr key={row.category}>
                              <td className="py-2 pr-1">
                                <span className="inline-flex items-center gap-1.5">
                                  <span
                                    className="w-2 h-2 rounded-[1.5px] shrink-0"
                                    style={{ backgroundColor: getNpgColor(idx, isDark) }}
                                  />
                                  <span className="font-bold text-slate-800 dark:text-slate-100">{row.shortLabel}</span>
                                </span>
                              </td>
                              <td className="py-2 px-1 text-center">
                                <span
                                  className="inline-block w-2 h-2 rounded-full"
                                  style={{ backgroundColor: tierMeta.dotColor }}
                                  title={`红${row.unhealthyCount}/黄${row.moderateCount}/绿${row.cleanCount}`}
                                />
                              </td>
                              <td className="py-2 px-1 text-center text-slate-500">{row.count}</td>
                              <td className="py-2 px-1 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">
                                {row.caffeineMg}mg
                              </td>
                              <td
                                className={`py-2 px-1 text-right font-mono whitespace-nowrap ${
                                  row.sugarG > 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-slate-400'
                                }`}
                              >
                                {row.sugarG}g
                              </td>
                              <td className="py-2 pl-1 text-right font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                                {row.spendCents > 0
                                  ? maskAmount(formatMoney(row.spendCents, { compact: true }), hideAmounts)
                                  : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="font-bold text-slate-900 dark:text-white bg-slate-50/70 dark:bg-slate-800/35">
                          <td className="py-2 font-mono uppercase">Total</td>
                          <td className="py-2 px-1 text-center text-[9px] font-mono text-slate-400">
                            {periodStats.unhealthyCount}红
                          </td>
                          <td className="py-2 px-1 text-center">{periodStats.totalCount}</td>
                          <td className="py-2 px-1 text-right whitespace-nowrap">{periodStats.totalCaffeineMg}mg</td>
                          <td className="py-2 px-1 text-right font-mono whitespace-nowrap">{periodStats.totalSugarG}g</td>
                          <td className="py-2 pl-1 text-right whitespace-nowrap">
                            {maskAmount(formatMoney(periodStats.totalSpendCents, { compact: true }), hideAmounts)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                    <div className="flex items-center justify-between text-[10px] px-2 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>
                        近 {statsDays} 天分级：绿 {periodStats.cleanCount} · 黄 {periodStats.moderateCount} · 红{' '}
                        {periodStats.unhealthyCount}
                      </span>
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {settings.countModerateAsUnhealthy ? '管控' : '红灯'}花费{' '}
                        {maskAmount(formatMoney(periodStats.unhealthySpendCents, { compact: true }), hideAmounts)}
                        {periodStats.totalSpendCents > 0 ? ` (${periodStats.unhealthySpendPercent}%)` : ''}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* 周期复盘 Panel d: 历史饮品明细与分级筛选 */}
              <div className="surface-card rounded-[22px] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="sci-panel-letter text-slate-900 dark:text-white">d</span>
                    <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                      历史饮品明细
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-slate-400">
                    n = {filteredHistoryLogs.length}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'clean', label: '绿灯清爽' },
                      { id: 'moderate', label: '黄灯轻负担' },
                      { id: 'unhealthy', label: '红灯高糖' }
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setHistoryTierFilter(opt.id)}
                      className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold transition ${
                        historyTierFilter === opt.id
                          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {filteredHistoryLogs.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    当前筛选下暂无饮品记录
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredHistoryLogs.map((log) => {
                      const health = resolveDrinkHealthInfo(log);
                      const tierMeta = DRINK_HEALTH_TIER_META[health.healthTier];
                      return (
                        <div key={log.id} className="py-2.5 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => openEditLog(log)}
                            className="flex-1 min-w-0 text-left active:opacity-75"
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: tierMeta.dotColor }}
                                title={tierMeta.label}
                              />
                              <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                {log.name}
                              </span>
                              <span className={`px-1.5 py-0 rounded text-[9px] font-bold shrink-0 ${tierMeta.badgeClass}`}>
                                {tierMeta.shortLabel}
                              </span>
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                              <span>{log.date === todayStr ? `今天 ${log.time}` : `${log.date.slice(5)} ${log.time}`}</span>
                              <span>·</span>
                              <span className="font-bold text-slate-600 dark:text-slate-300">{log.caffeineMg} mg</span>
                              <span>· {health.sugarG > 0 ? `${health.sugarG}g 糖` : '0g 糖'}</span>
                              {log.priceCents > 0 && (
                                <span>· {maskAmount(formatMoney(log.priceCents), hideAmounts)}</span>
                              )}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteLog(log)}
                            className="p-1.5 text-slate-300 hover:text-rose-500 shrink-0"
                            aria-label="删除饮品记录"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ==================== 子抽屉 1：全部 45+ 常见饮品预设库 ==================== */}
      {showPresetLibrary && (
        <div
          className="fixed inset-0 z-[54] bg-black/50 flex items-end sm:items-center justify-center pt-10"
          onClick={(e) => {
            e.stopPropagation();
            setShowPresetLibrary(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-4 safe-pb max-h-[86dvh] flex flex-col shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-base font-extrabold text-slate-900 dark:text-white">
                选择饮品（{DRINK_PRESETS.length} 内置{customPresets.length > 0 ? ` + ${customPresets.length} 自定义` : ''}）
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={openCustomNew}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  + 自定义
                </button>
                <button type="button" onClick={() => setShowPresetLibrary(false)} className="p-1 text-slate-400">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* 搜索框 */}
            <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="text"
                value={presetQuery}
                onChange={(e) => setPresetQuery(e.target.value)}
                placeholder="搜可乐、瑞幸、霸王茶姬、东方树叶、红牛..."
                className="flex-1 bg-transparent text-xs outline-none"
              />
              {presetQuery && (
                <button type="button" onClick={() => setPresetQuery('')} className="text-slate-400">
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* 品类筛选胶囊 */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              <button
                type="button"
                onClick={() => setPresetCategory('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 transition ${
                  presetCategory === 'all'
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                }`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setPresetCategory('custom')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 transition ${
                  presetCategory === 'custom'
                    ? 'bg-emerald-500 text-white'
                    : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                我的自定义 ({customPresets.length})
              </button>
              {DRINK_CATEGORY_ORDER.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setPresetCategory(cat)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 transition ${
                    presetCategory === cat
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                  }`}
                >
                  {DRINK_CATEGORY_META[cat].shortLabel}
                </button>
              ))}
            </div>

            {/* 饮品列表 */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {filteredPresets.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <div className="text-xs text-slate-400">没有找到匹配的预设饮品</div>
                  <button
                    type="button"
                    onClick={openCustomNew}
                    className="px-3.5 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold"
                  >
                    + 自定义新建这款饮品
                  </button>
                </div>
              ) : (
                filteredPresets.map((preset) => (
                  <div
                    key={preset.id}
                    className="w-full py-2.5 px-1 flex items-center justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => openFromPreset(preset)}
                      className="flex-1 min-w-0 text-left active:opacity-75"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: DRINK_HEALTH_TIER_META[preset.healthTier].dotColor }}
                          title={DRINK_HEALTH_TIER_META[preset.healthTier].label}
                        />
                        <span className="text-xs font-bold text-slate-900 dark:text-white truncate">{preset.name}</span>
                        {preset.isCustom && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 text-[9px] font-bold shrink-0">
                            自定义
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                        {DRINK_CATEGORY_META[preset.category].shortLabel} · {preset.sugarG > 0 ? `${preset.sugarG}g糖` : '0糖'} ·{' '}
                        {preset.volumeMl}ml
                        {preset.defaultPriceCents > 0
                          ? ` · 参考 ${maskAmount(formatMoney(preset.defaultPriceCents), hideAmounts)}`
                          : ' · 免费/自冲'}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold ${
                          preset.caffeineMg === 0
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                            : preset.caffeineMg >= 140
                              ? 'bg-[#E64B35]/10 text-[#E64B35]'
                              : 'bg-[#3C5488]/10 text-[#3C5488] dark:text-[#6E88C4]'
                        }`}
                      >
                        {preset.caffeineMg} mg
                      </span>
                      {preset.isCustom && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteCustomPreset(preset.id, preset.name)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500"
                          aria-label="删除自定义饮品"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== 子抽屉 2：确认录入 / 编辑饮品 + 防失眠实时模拟 ==================== */}
      {formOpen && (
        <div
          className="fixed inset-0 z-[56] bg-black/55 flex items-end sm:items-center justify-center pt-10"
          onClick={(e) => {
            e.stopPropagation();
            requestCloseFormByBackdrop();
          }}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSaveLog(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[88dvh] overflow-y-auto shadow-2xl space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <div className="text-base font-extrabold text-slate-900 dark:text-white">
                {editingLog ? '编辑饮品记录' : '确认饮品摄入'}
              </div>
              <button type="button" onClick={() => setFormOpen(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 实时防失眠预警模拟横幅 */}
            {formSimulation && Number(formCaffeineMg) > 0 && (
              <div
                className={`rounded-xl px-3 py-2.5 text-xs flex items-start gap-2 border ${
                  formSimulation.exceedsSleepThreshold
                    ? 'bg-[#E64B35]/10 border-[#E64B35]/25 text-[#B92E1C] dark:text-[#FF9482]'
                    : 'bg-[#00A087]/10 border-[#00A087]/25 text-[#007462] dark:text-[#7CE0CE]'
                }`}
              >
                {formSimulation.exceedsSleepThreshold ? (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <div className="leading-relaxed">
                  <div className="font-bold">
                    {formSimulation.exceedsSleepThreshold
                      ? `注意：${settings.bedtime} 睡前预计残余 ${Math.round(formSimulation.projectedBedtimeMg)} mg（高于 ${settings.sleepThresholdMg} mg）`
                      : `放心喝：${settings.bedtime} 睡前预计仅剩 ${Math.round(formSimulation.projectedBedtimeMg)} mg（≤ ${settings.sleepThresholdMg} mg）`}
                  </div>
                  <div className="text-[11px] opacity-85 mt-0.5">
                    {formSimulation.projectedSafeSleepAtMs
                      ? `预计 ${formatClockWithDayHint(formSimulation.projectedSafeSleepAtMs, nowMs)} 降至安睡阈值以下`
                      : '不会影响正常入睡'}
                    {formSimulation.exceedsDailyLimit ? ` · 今日累计将达 ${formSimulation.projectedDailyMg}mg (超${settings.dailyLimitMg}mg)` : ''}
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-500">饮品名称</label>
                <input
                  required
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：无糖可口可乐 (500ml 瓶装)"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-xs font-semibold text-slate-500">品类</label>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value as DrinkCategory)}
                    className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {DRINK_CATEGORY_ORDER.map((cat) => (
                      <option key={cat} value={cat}>
                        {DRINK_CATEGORY_META[cat].label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-500 flex items-center gap-1">
                    <Clock className="w-3 h-3" /> 饮用时间
                  </label>
                  <div className="mt-1 flex gap-1">
                    <input
                      type="date"
                      value={formDate}
                      onChange={(e) => setFormDate(e.target.value)}
                      className="w-[56%] px-1.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] outline-none"
                    />
                    <input
                      type="time"
                      value={formTime}
                      onChange={(e) => setFormTime(e.target.value)}
                      className="w-[44%] px-1.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-mono outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-xs font-semibold text-slate-500">咖啡因 (mg)</label>
                  <input
                    type="number"
                    min={0}
                    max={1000}
                    value={formCaffeineMg}
                    onChange={(e) => setFormCaffeineMg(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-mono font-bold outline-none"
                  />
                  <div className="flex gap-1 mt-1">
                    <button
                      type="button"
                      onClick={() => setFormCaffeineMg(String(Math.round((Number(formCaffeineMg) || 0) * 0.5)))}
                      className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-500"
                    >
                      半杯 ×0.5
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormCaffeineMg(String(Math.min(1000, (Number(formCaffeineMg) || 0) + 65)))}
                      className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-500"
                    >
                      +1份浓缩
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormCaffeineMg('0')}
                      className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-500"
                    >
                      0mg
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-500">容量 (ml)</label>
                  <input
                    type="number"
                    min={0}
                    max={3000}
                    value={formVolumeMl}
                    onChange={(e) => setFormVolumeMl(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-mono font-bold outline-none"
                  />
                  <div className="flex gap-1 mt-1">
                    {[330, 500, 650].map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setFormVolumeMl(String(v))}
                        className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-500"
                      >
                        {v}ml
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* 健康红/黄/绿分级与游离糖控制（现制/自定义支持糖度一键换算） */}
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3 space-y-2.5">
                {(supportsSugarLevelToggle(formCategory) || formIsCustomMode) && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-500">甜度档位（联动换算游离糖与分级）</div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {DRINK_SUGAR_LEVEL_ORDER.map((lvl) => {
                        const active = formSugarLevel === lvl;
                        return (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => handleSelectSugarLevel(lvl)}
                            className={`py-1.5 rounded-lg text-[11px] font-bold transition ${
                              active
                                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {DRINK_SUGAR_LEVEL_META[lvl].shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 items-end">
                  <div className="col-span-2 space-y-1">
                    <div className="text-[11px] font-semibold text-slate-500">健康分级（可手动调整）</div>
                    <div className="grid grid-cols-3 gap-1">
                      {DRINK_HEALTH_TIER_ORDER.map((tier) => {
                        const meta = DRINK_HEALTH_TIER_META[tier];
                        const active = formHealthTier === tier;
                        return (
                          <button
                            key={tier}
                            type="button"
                            onClick={() => setFormHealthTier(tier)}
                            className={`py-1.5 rounded-lg text-[11px] font-bold border flex items-center justify-center gap-1 transition ${
                              active
                                ? 'text-white border-transparent shadow-sm'
                                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                            style={active ? { backgroundColor: meta.dotColor } : undefined}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: active ? '#fff' : meta.dotColor }}
                            />
                            {meta.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500 block">游离糖 (g)</label>
                    <input
                      type="number"
                      min={0}
                      max={200}
                      value={formSugarG}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setFormSugarG(raw);
                        if (raw.trim() !== '') {
                          const val = Number(raw);
                          if (Number.isFinite(val) && val >= 0) {
                            const rounded = Math.round(val);
                            setFormBaseSugarG(inferFullSugarBaseG(rounded, formSugarLevel));
                            if (rounded >= 24) {
                              setFormHealthTier('unhealthy');
                            } else if (rounded > 0) {
                              setFormHealthTier('moderate');
                            } else {
                              setFormHealthTier(
                                formCategory === 'milk_tea' || formCategory === 'soda_bottled' ? 'moderate' : 'clean'
                              );
                            }
                          }
                        }
                      }}
                      className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* 金额与记账联动 */}
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500">金额 (元，免费可留空)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={formPriceYuan}
                      onChange={(e) => setFormPriceYuan(e.target.value)}
                      placeholder="0.00"
                      className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                    />
                  </div>
                  {editingLog?.linkedTransactionId && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/60 rounded-lg px-2.5 py-1.5 leading-relaxed">
                    该记录已关联消费账单，修改此处金额或日期不会自动改动原账单；如需改账请前往「明细」编辑对应流水。
                  </div>
                )}
                {!editingLog && (
                    <div>
                      <label className="text-[11px] font-semibold text-slate-500">扣款账户</label>
                      <select
                        disabled={!formSyncLedger}
                        value={formAccountId}
                        onChange={(e) => setFormAccountId(e.target.value)}
                        className="mt-1 w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none disabled:opacity-45"
                      >
                        {activeAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                {editingLog?.linkedTransactionId && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/60 rounded-lg px-2.5 py-1.5 leading-relaxed">
                    该记录已关联消费账单，修改此处金额或日期不会自动改动原账单；如需改账请前往「明细」编辑对应流水。
                  </div>
                )}
                {!editingLog && (
                  <>
                    <label className="flex items-center justify-between text-xs cursor-pointer">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        同时记入「吃喝玩乐 · 奶茶咖啡」账单
                      </span>
                      <input
                        type="checkbox"
                        checked={formSyncLedger}
                        onChange={(e) => setFormSyncLedger(e.target.checked)}
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </label>
                    <label className="flex items-center justify-between text-xs cursor-pointer pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        保存到「我的自定义饮品」库，下次 1 秒点选
                      </span>
                      <input
                        type="checkbox"
                        checked={formSaveAsCustom}
                        onChange={(e) => setFormSaveAsCustom(e.target.checked)}
                        className="w-4 h-4 accent-emerald-500"
                      />
                    </label>
                  </>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-500">备注（选填）</label>
                <input
                  type="text"
                  value={formNote}
                  onChange={(e) => setFormNote(e.target.value)}
                  placeholder="如：组会前续命、冰块加满..."
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
            </div>

            {/* 软冲动拦截提示（仅新建管控红灯饮品时出现，绝不强拦提交） */}
            {!editingLog &&
              (formHealthTier === 'unhealthy' ||
                (settings.countModerateAsUnhealthy && formHealthTier === 'moderate')) && (() => {
                const estSugar = Math.max(0, Math.round(Number(formSugarG) || 0));
                const sugarCubes = Math.max(1, Math.round((estSugar / 4.5) * 10) / 10);
                return (
                  <div className="rounded-2xl bg-rose-50/90 dark:bg-rose-950/40 border border-rose-200/80 dark:border-rose-900 p-3 space-y-2">
                    <div className="text-xs font-bold text-rose-800 dark:text-rose-200 leading-relaxed">
                      {estSugar > 0
                        ? `这杯约含 ${estSugar}g 游离糖（≈ ${sugarCubes} 块方糖）`
                        : '该饮品属于本周管控清单'}
                      {' · '}本周已喝 {healthStats.weekControlledCount}/{healthStats.weeklyLimit} 杯
                      {healthStats.weekControlledCount >= healthStats.weeklyLimit ? '（已达上限）' : ''}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleResistDrink()}
                        className="px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-bold active:scale-95 transition disabled:opacity-50"
                      >
                        忍住了不喝
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleResistDrink('preset_coke_zero_500')}
                        className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[11px] font-bold active:scale-95 transition disabled:opacity-50"
                      >
                        改喝无糖可乐(黄灯)
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleResistDrink('preset_oriental_leaf_500')}
                        className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold active:scale-95 transition disabled:opacity-50"
                      >
                        改喝东方树叶(绿灯)
                      </button>
                    </div>
                  </div>
                );
              })()}

            <button
              type="submit"
              disabled={saving}
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold active:scale-[0.99] transition disabled:opacity-50"
            >
              {saving ? '保存中...' : editingLog ? '保存修改' : '确认记录'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
