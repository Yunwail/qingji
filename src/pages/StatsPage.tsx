import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpDown, CalendarClock, ChevronLeft, ChevronRight, Coffee, Download, FileText, Settings, Sparkles, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getPreferences } from '../db/database';
import type { Transaction } from '../types';
import {
  computeMonthlyDailyTrend,
  computePeriodSummary,
  computeYearlyMonthlyTrend,
  getEffectiveExpenseCents,
  getEffectiveIncomeCents,
  type CategoryStatItem
} from '../services/statsService';
import { formatMonthLabel, getMonthPrefix, getYearPrefix, shiftMonth } from '../utils/date';
import { centsToYuanString, formatMoney } from '../utils/money';
import { DynamicIcon } from '../components/common/DynamicIcon';
import { MoneyDisplay } from '../components/common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../components/common/PrivacyEyeButton';
import { StatsInsightsSection } from '../components/stats/StatsInsightsSection';
import { PaperReportModal } from '../components/stats/PaperReportModal';
import { useModalBackHandler } from '../hooks/useModalBackHandler';
import {
  buildSciAxisBase,
  buildSciTooltipBase,
  computeDescriptiveStats,
  getNpgColor,
  getSciSemanticColors,
  SCI_FONT_FAMILY
} from '../utils/sciChartTheme';
import { exportEChartPng, type ExportableEChart } from '../utils/sciExport';

type DrillSortKey = 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface StatsPageProps {
  month: string;
  onChangeMonth: (next: string) => void;
  isDark: boolean;
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onEditTransaction: (tx: Transaction) => void;
  onOpenDebtDetail: (debtId: string) => void;
  onOpenAIAnalysis: (scope: 'month' | 'year', month: string) => void;
  onOpenFixedPlans: () => void;
  onOpenDrinkModal: () => void;
  onOpenSettings: () => void;
}

export function StatsPage({
  month,
  onChangeMonth,
  isDark,
  hideAmounts,
  onToggleHideAmounts,
  onEditTransaction,
  onOpenDebtDetail,
  onOpenAIAnalysis,
  onOpenFixedPlans,
  onOpenDrinkModal,
  onOpenSettings
}: StatsPageProps) {
  const transactions = useLiveQuery(() => db.transactions.toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.toArray(), []) ?? [];
  const ledgerEntries = useLiveQuery(() => db.ledgerEntries.toArray(), []) ?? [];
  const gearItems = useLiveQuery(() => db.gearItems.toArray(), []) ?? [];
  const drinkLogs = useLiveQuery(() => db.drinkLogs.toArray(), []) ?? [];
  const wishlistItems = useLiveQuery(() => db.wishlistItems.toArray(), []) ?? [];
  const sleepRecords = useLiveQuery(() => db.sleepRecords.toArray(), []) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);
  const scholarMode = prefs?.scholarMode ?? true;
  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const [scope, setScope] = useState<'month' | 'year'>('month');
  const [metric, setMetric] = useState<'expense' | 'income'>('expense');
  const [levelMode, setLevelMode] = useState<'parent' | 'leaf'>('parent');
  const [statsTab, setStatsTab] = useState<'breakdown' | 'calendar' | 'trend'>('breakdown');
  const [paperReportOpen, setPaperReportOpen] = useState(false);

  // 三级下钻状态（按 ID 保存，编辑账单后自动从最新 summary 实时刷新金额与列表）
  const [drillParentId, setDrillParentId] = useState<string | null>(null);
  const [drillLeafId, setDrillLeafId] = useState<string | null>(null);
  const [drillLeafIsParentAll, setDrillLeafIsParentAll] = useState(false);
  const [drillSortBy, setDrillSortBy] = useState<DrillSortKey>('date_desc');

  const isDrillOpen = Boolean(drillParentId || drillLeafId);
  const closeDrill = () => {
    if (drillLeafId && drillParentId) {
      setDrillLeafId(null);
      setDrillLeafIsParentAll(false);
    } else {
      setDrillLeafId(null);
      setDrillParentId(null);
      setDrillLeafIsParentAll(false);
    }
  };
  useModalBackHandler(isDrillOpen, closeDrill, 'stats_drill');

  const yearStr = month.slice(0, 4);

  const periodTxs = useMemo(() => {
    return transactions.filter((tx) =>
      scope === 'month' ? getMonthPrefix(tx.date) === month : getYearPrefix(tx.date) === yearStr
    );
  }, [transactions, scope, month, yearStr]);

  const prevPeriodTxs = useMemo(() => {
    const prevKey = scope === 'month' ? shiftMonth(month, -1) : String(Number(yearStr) - 1);
    return transactions.filter((tx) =>
      scope === 'month' ? getMonthPrefix(tx.date) === prevKey : getYearPrefix(tx.date) === prevKey
    );
  }, [transactions, scope, month, yearStr]);

  const summary = useMemo(() => computePeriodSummary(periodTxs, categories), [periodTxs, categories]);
  const prevSummary = useMemo(() => computePeriodSummary(prevPeriodTxs, categories), [prevPeriodTxs, categories]);

  const prevNetByCategoryId = useMemo(() => {
    const pool =
      metric === 'expense'
        ? levelMode === 'parent'
          ? prevSummary.expenseParentCategories
          : prevSummary.expenseCategories
        : levelMode === 'parent'
          ? prevSummary.incomeParentCategories
          : prevSummary.incomeCategories;
    return new Map(pool.map((c) => [c.categoryId, c.netCents]));
  }, [prevSummary, metric, levelMode]);

  const periodDeltaPercent = useMemo(() => {
    const curVal = metric === 'expense' ? summary.netExpenseCents : summary.netIncomeCents;
    const prevVal = metric === 'expense' ? prevSummary.netExpenseCents : prevSummary.netIncomeCents;
    if (prevVal <= 0) return null;
    return Math.round(((curVal - prevVal) / prevVal) * 100);
  }, [metric, summary, prevSummary]);

  const trendPoints = useMemo(
    () =>
      scope === 'month'
        ? computeMonthlyDailyTrend(month, periodTxs)
        : computeYearlyMonthlyTrend(yearStr, periodTxs),
    [scope, month, yearStr, periodTxs]
  );

  const listItems =
    metric === 'expense'
      ? levelMode === 'parent'
        ? summary.expenseParentCategories
        : summary.expenseCategories
      : levelMode === 'parent'
        ? summary.incomeParentCategories
        : summary.incomeCategories;
  const pieItems =
    metric === 'expense'
      ? levelMode === 'parent'
        ? summary.expenseParentPieCategories
        : summary.expensePieCategories
      : levelMode === 'parent'
        ? summary.incomeParentPieCategories
        : summary.incomePieCategories;
  const totalMetricCents = metric === 'expense' ? summary.netExpenseCents : summary.netIncomeCents;
  const totalMetricTxCount = useMemo(() => listItems.reduce((s, c) => s + c.count, 0), [listItems]);

  // 为分类建立稳定的 NPG 色板映射（科研风下使用 Nature Publishing Group 经典学术色）
  const colorByCategoryId = useMemo(() => {
    const map = new Map<string, string>();
    pieItems.forEach((item, idx) => {
      map.set(item.categoryId, scholarMode ? getNpgColor(idx, isDark) : item.color);
    });
    listItems.forEach((item, idx) => {
      if (!map.has(item.categoryId)) {
        map.set(item.categoryId, scholarMode ? getNpgColor(idx, isDark) : item.color);
      }
    });
    return map;
  }, [pieItems, listItems, scholarMode, isDark]);

  // 柱状分布图对应的描述性统计（仅统计有数据的有效天/月，避免未来空白日拉低均值）
  const barDescriptiveStats = useMemo(() => {
    const nowMonth = new Date().toISOString().slice(0, 7);
    const todayDay = new Date().getDate();
    const activePoints =
      scope === 'month' && month === nowMonth
        ? trendPoints.slice(0, Math.min(todayDay, trendPoints.length))
        : trendPoints;
    const rawValues = activePoints.map((p) => {
      const raw = metric === 'expense' ? p.expenseCents : p.incomeCents;
      return Math.max(0, raw);
    });
    return computeDescriptiveStats(rawValues);
  }, [trendPoints, scope, month, metric]);

  // 从最新 summary 实时派生下钻对象，确保编辑分类/金额后抽屉数据瞬间更新
  const drillParent = useMemo(() => {
    if (!drillParentId) return null;
    const pool = metric === 'expense' ? summary.expenseParentCategories : summary.incomeParentCategories;
    const found = pool.find((p) => p.categoryId === drillParentId);
    if (found) return found;
    const c = catMap.get(drillParentId);
    return {
      categoryId: drillParentId,
      name: c?.name ?? '未分类',
      icon: c?.icon ?? 'MoreHorizontal',
      color: c?.color ?? '#64748b',
      netCents: 0,
      count: 0,
      piePercent: 0,
      children: []
    };
  }, [drillParentId, metric, summary, catMap]);

  const drillLeaf = useMemo(() => {
    if (!drillLeafId) return null;
    if (drillLeafIsParentAll && drillParent) return drillParent;
    const pool = metric === 'expense' ? summary.expenseCategories : summary.incomeCategories;
    const found = pool.find((c) => c.categoryId === drillLeafId);
    if (found) return found;
    const c = catMap.get(drillLeafId);
    const p = c?.parentId ? catMap.get(c.parentId) : undefined;
    return {
      categoryId: drillLeafId,
      name: c?.name ?? '未分类',
      parentName: p?.name,
      icon: c?.icon ?? 'MoreHorizontal',
      color: c?.color ?? '#64748b',
      netCents: 0,
      count: 0,
      piePercent: 0
    };
  }, [drillLeafId, drillLeafIsParentAll, drillParent, metric, summary, catMap]);

  // 当前一级大类下钻时的二级分类列表与正值饼图数据（重新计算二级在当前大类内的占比！）
  const subBreakdown = useMemo(() => {
    if (!drillParent) return { all: [] as CategoryStatItem[], pie: [] as CategoryStatItem[] };
    const children = drillParent.children && drillParent.children.length > 0 ? drillParent.children : [drillParent];
    const positiveTotal = children.reduce((s, c) => (c.netCents > 0 ? s + c.netCents : s), 0);
    const enriched = children.map((c) => ({
      ...c,
      piePercent:
        c.netCents > 0 && positiveTotal > 0 ? Number(((c.netCents / positiveTotal) * 100).toFixed(1)) : 0
    }));
    return {
      all: enriched,
      pie: enriched.filter((c) => c.netCents > 0)
    };
  }, [drillParent]);

  const pieRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const subPieRef = useRef<HTMLDivElement | null>(null);
  const pieInstRef = useRef<ExportableEChart | null>(null);
  const barInstRef = useRef<ExportableEChart | null>(null);

  // 主页面：一级/二级饼图 + 趋势柱状图（科研模式下采用 Nature/Cell NPG + GraphPad Prism 绘图规范）
  useEffect(() => {
    let disposed = false;
    let pieChart: { dispose: () => void; resize: () => void } | null = null;
    let barChart: { dispose: () => void; resize: () => void } | null = null;

    const renderCharts = async () => {
      const [
        echarts,
        { PieChart, BarChart },
        { TooltipComponent, GridComponent, MarkLineComponent },
        { CanvasRenderer }
      ] = await Promise.all([
        import('echarts/core'),
        import('echarts/charts'),
        import('echarts/components'),
        import('echarts/renderers')
      ]);

      if (disposed) return;
      echarts.use([PieChart, BarChart, TooltipComponent, GridComponent, MarkLineComponent, CanvasRenderer]);

      const textColor = isDark ? '#cbd5e1' : '#475569';
      const splitColor = isDark ? '#1e293b' : '#f1f5f9';
      const sciColors = getSciSemanticColors(isDark);
      const sciAxis = buildSciAxisBase(isDark);
      const sciTooltip = buildSciTooltipBase(isDark);

      if (pieRef.current && pieItems.length > 0) {
        const instance = echarts.init(pieRef.current);
        pieChart = instance;
        pieInstRef.current = instance;
        instance.setOption({
          tooltip: {
            ...(scholarMode ? sciTooltip : { confine: true }),
            trigger: 'item',
            formatter: (params: { name: string; value: number; percent: number }) =>
              `<b>${escapeHtml(params.name)}</b><br/>${hideAmounts ? '****' : `¥${params.value.toFixed(2)}`} (${params.percent}%)`
          },
          series: [
            {
              type: 'pie',
              radius: scholarMode ? ['54%', '82%'] : ['52%', '82%'],
              center: ['50%', '50%'],
              avoidLabelOverlap: true,
              itemStyle: {
                borderRadius: scholarMode ? 2 : 6,
                borderColor: sciColors.cardBg,
                borderWidth: scholarMode ? 1.8 : 2
              },
              label: { show: false },
              labelLine: { show: false },
              emphasis: {
                scale: true,
                scaleSize: 5
              },
              data: pieItems.slice(0, 10).map((item, idx) => ({
                name: item.name,
                value: Number(centsToYuanString(item.netCents)),
                itemStyle: { color: scholarMode ? getNpgColor(idx, isDark) : item.color }
              }))
            }
          ]
        });
      }

      if (barRef.current) {
        const instance = echarts.init(barRef.current);
        barChart = instance;
        barInstRef.current = instance;
        const barFill = scholarMode
          ? metric === 'expense'
            ? sciColors.expense
            : sciColors.income
          : metric === 'expense'
            ? '#f43f5e'
            : '#10b981';
        const barBorder = scholarMode
          ? metric === 'expense'
            ? sciColors.expenseBorder
            : sciColors.incomeBorder
          : 'transparent';
        const meanYuan = Number((barDescriptiveStats.mean / 100).toFixed(2));

        instance.setOption({
          tooltip: {
            ...(scholarMode ? sciTooltip : { confine: true }),
            trigger: 'axis',
            axisPointer: { type: 'shadow' },
            formatter: (params: Array<{ name: string; value: number }>) => {
              const p = params[0];
              if (!p) return '';
              return `<b>${escapeHtml(p.name)}</b><br/>${metric === 'expense' ? '支出' : '收入'}: ${
                hideAmounts ? '****' : `¥${Number(p.value).toFixed(2)}`
              }`;
            }
          },
          grid: { left: 46, right: 14, top: scholarMode ? 22 : 16, bottom: 28 },
          xAxis: scholarMode
            ? {
                type: 'category',
                data: trendPoints.map((p) => p.label),
                ...sciAxis
              }
            : {
                type: 'category',
                data: trendPoints.map((p) => p.label),
                axisLabel: { color: textColor, fontSize: 10 },
                axisLine: { lineStyle: { color: splitColor } }
              },
          yAxis: scholarMode
            ? {
                type: 'value',
                name: 'CNY (¥)',
                nameTextStyle: {
                  color: sciColors.axisTitle,
                  fontSize: 9,
                  fontFamily: SCI_FONT_FAMILY,
                  padding: [0, 0, 0, -14]
                },
                ...sciAxis,
                axisLabel: {
                  ...sciAxis.axisLabel,
                  formatter: (v: number) => (hideAmounts ? '*' : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v))
                },
                splitLine: { show: true, lineStyle: { color: sciColors.splitLine, type: 'dashed' } }
              }
            : {
                type: 'value',
                axisLabel: { color: textColor, fontSize: 10 },
                splitLine: { lineStyle: { color: splitColor } }
              },
          series: [
            {
              type: 'bar',
              barMaxWidth: scholarMode ? 14 : 18,
              itemStyle: {
                borderRadius: scholarMode ? [1, 1, 0, 0] : [4, 4, 0, 0],
                color: barFill,
                borderColor: barBorder,
                borderWidth: scholarMode ? 0.9 : 0
              },
              markLine:
                scholarMode && meanYuan > 0
                  ? {
                      silent: true,
                      symbol: ['none', 'none'],
                      lineStyle: { color: sciColors.meanLine, type: 'dashed', width: 1.1 },
                      label: {
                        show: true,
                        position: 'insideEndTop',
                        color: sciColors.axisLabel,
                        fontSize: 9,
                        fontFamily: SCI_FONT_FAMILY,
                        formatter: () => (hideAmounts ? 'Mean' : `Mean ¥${meanYuan.toFixed(0)}`)
                      },
                      data: [{ yAxis: meanYuan }]
                    }
                  : undefined,
              data: trendPoints.map((p) => {
                const raw = metric === 'expense' ? p.expenseCents : p.incomeCents;
                return Number(centsToYuanString(Math.max(0, raw)));
              })
            }
          ]
        });
      }
    };

    void renderCharts();

    const handleResize = () => {
      pieChart?.resize();
      barChart?.resize();
    };
    window.addEventListener('resize', handleResize);

    return () => {
      disposed = true;
      window.removeEventListener('resize', handleResize);
      pieInstRef.current = null;
      barInstRef.current = null;
      pieChart?.dispose();
      barChart?.dispose();
    };
  }, [pieItems, trendPoints, metric, isDark, statsTab, scholarMode, hideAmounts, barDescriptiveStats.mean]);

  // 下钻抽屉内：一级分类下的「二级分类占比饼状图」
  useEffect(() => {
    if (!drillParent || drillLeaf || subBreakdown.pie.length === 0) return;
    let disposed = false;
    let chart: { dispose: () => void; resize: () => void } | null = null;

    const renderSubPie = async () => {
      const [echarts, { PieChart }, { TooltipComponent }, { CanvasRenderer }] = await Promise.all([
        import('echarts/core'),
        import('echarts/charts'),
        import('echarts/components'),
        import('echarts/renderers')
      ]);
      if (disposed || !subPieRef.current) return;
      echarts.use([PieChart, TooltipComponent, CanvasRenderer]);

      const sciColors = getSciSemanticColors(isDark);
      const sciTooltip = buildSciTooltipBase(isDark);
      const instance = echarts.init(subPieRef.current);
      chart = instance;
      instance.setOption({
        tooltip: {
          ...(scholarMode ? sciTooltip : { confine: true }),
          trigger: 'item',
          formatter: (params: { name: string; value: number; percent: number }) =>
            `<b>${escapeHtml(params.name)}</b><br/>${hideAmounts ? '****' : `¥${params.value.toFixed(2)}`} (${params.percent}%)`
        },
        series: [
          {
            type: 'pie',
            radius: scholarMode ? ['54%', '82%'] : ['52%', '82%'],
            center: ['50%', '50%'],
            itemStyle: {
              borderRadius: scholarMode ? 2 : 6,
              borderColor: sciColors.cardBg,
              borderWidth: scholarMode ? 1.8 : 2
            },
            label: { show: false },
            labelLine: { show: false },
            emphasis: { scale: true, scaleSize: 5 },
            data: subBreakdown.pie.map((item, idx) => ({
              name: item.name,
              value: Number(centsToYuanString(item.netCents)),
              itemStyle: { color: scholarMode ? getNpgColor(idx, isDark) : item.color }
            }))
          }
        ]
      });
    };

    void renderSubPie();
    const handleResize = () => chart?.resize();
    window.addEventListener('resize', handleResize);
    return () => {
      disposed = true;
      window.removeEventListener('resize', handleResize);
      chart?.dispose();
    };
  }, [drillParent, drillLeaf, subBreakdown.pie, isDark, scholarMode, hideAmounts]);

  // 第三级详细账单（支持按时间/按金额排序）
  const drillTransactions = useMemo(() => {
    if (!drillLeaf) return [];
    const targetIds =
      drillLeaf.children && drillLeaf.children.length > 0
        ? new Set([drillLeaf.categoryId, ...drillLeaf.children.map((c) => c.categoryId)])
        : new Set([drillLeaf.categoryId]);

    const matched = periodTxs.filter((tx) => {
      const val = metric === 'expense' ? getEffectiveExpenseCents(tx) : getEffectiveIncomeCents(tx);
      if (val === 0) return false;
      const cid = tx.categoryId ?? (metric === 'expense' ? 'cat_s_other_misc' : 'cat_s_inc_other');
      return targetIds.has(cid);
    });

    return [...matched].sort((a, b) => {
      const effA = Math.abs(metric === 'expense' ? getEffectiveExpenseCents(a) : getEffectiveIncomeCents(a));
      const effB = Math.abs(metric === 'expense' ? getEffectiveExpenseCents(b) : getEffectiveIncomeCents(b));
      if (drillSortBy === 'amount_desc') return effB - effA || b.date.localeCompare(a.date);
      if (drillSortBy === 'amount_asc') return effA - effB || b.date.localeCompare(a.date);
      if (drillSortBy === 'date_asc') return a.date.localeCompare(b.date) || a.createdAt - b.createdAt;
      return b.date.localeCompare(a.date) || b.createdAt - a.createdAt;
    });
  }, [drillLeaf, periodTxs, metric, drillSortBy]);

  const shiftPeriod = (delta: number) => {
    onChangeMonth(shiftMonth(month, scope === 'month' ? delta : delta * 12));
  };

  const handleClickRankItem = (item: CategoryStatItem) => {
    setDrillSortBy('date_desc');
    setDrillLeafIsParentAll(false);
    if (levelMode === 'parent') {
      setDrillParentId(item.categoryId);
      setDrillLeafId(null);
    } else {
      setDrillParentId(null);
      setDrillLeafId(item.categoryId);
    }
  };

  const handleClickDrillTx = (tx: Transaction) => {
    if (tx.debtId) {
      onOpenDebtDetail(tx.debtId);
      return;
    }
    if (tx.type === 'adjustment') return;
    onEditTransaction(tx);
  };

  return (
    <div className="px-4 pt-3 pb-24 space-y-4">
      {/* 顶部控制栏 */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex bg-slate-200/70 dark:bg-slate-800 p-0.5 rounded-xl text-xs font-bold shrink-0">
          <button
            type="button"
            onClick={() => setScope('month')}
            className={`px-2.5 py-1.5 rounded-lg whitespace-nowrap transition ${
              scope === 'month' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
            }`}
          >
            月报
          </button>
          <button
            type="button"
            onClick={() => setScope('year')}
            className={`px-2.5 py-1.5 rounded-lg whitespace-nowrap transition ${
              scope === 'year' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
            }`}
          >
            年报
          </button>
        </div>

        <div className="flex items-center gap-0.5 bg-white dark:bg-slate-900 rounded-xl px-1 py-1 border border-slate-200 dark:border-slate-800 shrink-0">
          <button type="button" onClick={() => shiftPeriod(-1)} className="p-1 text-slate-500">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs font-bold px-1 whitespace-nowrap">
            {scope === 'month' ? formatMonthLabel(month) : `${yearStr}年`}
          </span>
          <button type="button" onClick={() => shiftPeriod(1)} className="p-1 text-slate-500">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex bg-slate-200/70 dark:bg-slate-800 p-0.5 rounded-xl text-xs font-bold shrink-0">
          <button
            type="button"
            onClick={() => setMetric('expense')}
            className={`px-2.5 py-1.5 rounded-lg whitespace-nowrap transition ${
              metric === 'expense' ? 'bg-rose-500 text-white' : 'text-slate-500'
            }`}
          >
            支出
          </button>
          <button
            type="button"
            onClick={() => setMetric('income')}
            className={`px-2 py-1.5 rounded-lg whitespace-nowrap transition ${
              metric === 'income' ? 'bg-emerald-500 text-white' : 'text-slate-500'
            }`}
          >
            收入
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2 rounded-xl surface-card text-slate-600 dark:text-slate-300 shrink-0 active:scale-95 transition"
          aria-label="打开设置与数据"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {/* 极简通透白卡 · 总览数字 + AI 分析入口 */}
      <div className="hero-minimal rounded-[22px] p-5 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-medium text-slate-400">
                {scope === 'month' ? '本月' : '本年'}净{metric === 'expense' ? '支出' : '收入'}
              </span>
              {periodDeltaPercent !== null && (
                <span
                  className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md tabular-nums ${
                    (metric === 'expense' ? periodDeltaPercent <= 0 : periodDeltaPercent >= 0)
                      ? 'bg-[#00A087]/10 text-[#00A087] dark:text-[#19B89D]'
                      : 'bg-[#E64B35]/10 text-[#E64B35] dark:text-[#F06550]'
                  }`}
                >
                  较上{scope === 'month' ? '月' : '年'}{' '}
                  {periodDeltaPercent > 0 ? `+${periodDeltaPercent}%` : `${periodDeltaPercent}%`}
                </span>
              )}
              <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
            </div>
            <div className={`text-[30px] leading-tight font-extrabold mt-1 ${metric === 'expense' ? 'text-slate-900 dark:text-white' : 'text-emerald-600 dark:text-emerald-400'}`}>
              <MoneyDisplay cents={totalMetricCents} hidden={hideAmounts} />
            </div>
          </div>
          <div className="text-right text-xs text-slate-400 space-y-1 pt-0.5">
            <div className="font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
              净结余 {maskAmount(formatMoney(summary.balanceCents, { showSign: true }), hideAmounts)}
            </div>
            <div>共 {listItems.reduce((s, c) => s + c.count, 0)} 笔有效记录</div>
          </div>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => onOpenAIAnalysis(scope, month)}
            className="w-full py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.99] transition whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            AI 财务分析 · 深度诊断
          </button>
          <div className={`grid gap-2 ${scholarMode ? 'grid-cols-3' : 'grid-cols-2'}`}>
            <button
              type="button"
              onClick={onOpenFixedPlans}
              className="py-2 px-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1 active:scale-[0.99] transition whitespace-nowrap"
            >
              <CalendarClock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
              固定规划
            </button>
            <button
              type="button"
              onClick={onOpenDrinkModal}
              className="py-2 px-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1 active:scale-[0.99] transition whitespace-nowrap"
            >
              <Coffee className="w-3.5 h-3.5 text-[#3C5488] dark:text-[#6E88C4] shrink-0" />
              咖啡因
            </button>
            {scholarMode && (
              <button
                type="button"
                onClick={() => setPaperReportOpen(true)}
                className="py-2 px-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1 active:scale-[0.99] transition whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                论文月报
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 3 段式清爽切换：构成 / 日历 / 趋势（告别超长瀑布流） */}
      <div className="grid grid-cols-3 bg-slate-200/65 dark:bg-slate-800 p-1 rounded-2xl text-xs font-bold gap-1">
        {([
          { id: 'breakdown', label: '收支构成' },
          { id: 'calendar', label: scope === 'month' ? '消费日历' : '月度柱图' },
          { id: 'trend', label: '长期趋势' }
        ] as const).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setStatsTab(t.id)}
            className={`py-2 rounded-xl transition whitespace-nowrap ${
              statsTab === t.id
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ==================== 视图 1：收支构成（Nature Panel a 环形图 + Table 1 三线表 + 专项 #标签） ==================== */}
      {statsTab === 'breakdown' && (
        <>
          <div className="surface-card rounded-[22px] p-4">
            <div className="flex items-start justify-between gap-2 mb-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {scholarMode && (
                    <span className="sci-panel-letter text-slate-900 dark:text-white">a</span>
                  )}
                  <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                    分类构成占比
                  </span>
                </div>
                {scholarMode && (
                  <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                    Category Composition · NPG Palette · n = {totalMetricTxCount}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setLevelMode('parent')}
                    className={`px-2 py-1 rounded-md transition ${
                      levelMode === 'parent'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    一级大类
                  </button>
                  <button
                    type="button"
                    onClick={() => setLevelMode('leaf')}
                    className={`px-2 py-1 rounded-md transition ${
                      levelMode === 'leaf'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    二级细项
                  </button>
                </div>
                {pieItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => exportEChartPng(pieInstRef.current, `qingji_composition_${scope === 'month' ? month : yearStr}.png`)}
                    className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 active:scale-95 transition"
                    aria-label="保存高清白底图"
                    title="保存高清白底 PNG"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            {pieItems.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                当前周期暂无正向{metric === 'expense' ? '支出' : '收入'}数据
              </div>
            ) : (
              <div className="space-y-3">
                <div className="relative flex items-center justify-center">
                  <div ref={pieRef} className="w-full h-48" />
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-16">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      {scholarMode
                        ? levelMode === 'parent'
                          ? 'Total (L1)'
                          : 'Total (L2)'
                        : levelMode === 'parent'
                          ? '一级大类'
                          : '二级细项'}
                    </span>
                    <span className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {maskAmount(formatMoney(totalMetricCents), hideAmounts)}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                  {pieItems.slice(0, 10).map((item, idx) => {
                    const swatchColor = scholarMode ? getNpgColor(idx, isDark) : item.color;
                    return (
                      <button
                        key={item.categoryId}
                        type="button"
                        onClick={() => handleClickRankItem(item)}
                        className="flex items-center justify-between gap-1.5 text-left text-xs py-0.5 active:opacity-75"
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`w-2.5 h-2.5 shrink-0 ${scholarMode ? 'rounded-[2px]' : 'rounded-full'}`}
                            style={{ backgroundColor: swatchColor }}
                          />
                          <span className="text-slate-700 dark:text-slate-200 font-medium truncate">
                            {item.name}
                          </span>
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 font-semibold tabular-nums shrink-0">
                          {item.piePercent}%
                        </span>
                      </button>
                    );
                  })}
                </div>
                {scholarMode && (
                  <p className="text-[10px] text-slate-400 leading-relaxed pt-0.5">
                    <strong className="text-slate-500 dark:text-slate-300">Fig. 1a |</strong>{' '}
                    {scope === 'month' ? formatMonthLabel(month) : `${yearStr}年`}净
                    {metric === 'expense' ? '支出' : '收入'}分类比例分布（已冲减退款，点击图例或下表任意行可下钻）。
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="surface-card rounded-[22px] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {scholarMode && (
                    <span className="sci-panel-letter text-slate-900 dark:text-white">b</span>
                  )}
                  <span className="text-[15px] font-extrabold text-slate-900 dark:text-white truncate">
                    {scholarMode
                      ? levelMode === 'parent'
                        ? 'Table 1 · 一级分类定量表'
                        : 'Table 1 · 二级细项定量表'
                      : levelMode === 'parent'
                        ? '一级分类排行（点击看二级饼图）'
                        : '二级分类排行（点击看明细）'}
                  </span>
                </div>
                {scholarMode && (
                  <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                    {levelMode === 'parent'
                      ? 'Tap any row → Sub-category Donut & Table'
                      : 'Tap any row → Itemized Ledger'}
                  </div>
                )}
              </div>
              <span className="text-[10px] font-mono text-slate-400 shrink-0 pt-0.5">
                {scholarMode ? 'Refunds net' : '已扣退款'}
              </span>
            </div>

            {listItems.length === 0 ? (
              <div className="text-xs text-slate-400 py-6 text-center">暂无分类记录</div>
            ) : scholarMode ? (
              /* SCI 生物/医学期刊经典三线表 (LaTeX booktabs + 内联比例微条) */
              <div className="space-y-2">
                <table className="sci-table text-xs">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                      <th className="py-2 text-left font-bold">Category</th>
                      <th className="py-2 px-1.5 text-center font-bold w-9">n</th>
                      <th className="py-2 px-1 text-right font-bold">Net (¥)</th>
                      <th className="py-2 pl-2 text-right font-bold w-[72px]">Share</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {listItems.map((item, idx) => {
                      const rowColor = colorByCategoryId.get(item.categoryId) ?? getNpgColor(idx, isDark);
                      const barWidth = item.netCents > 0 ? Math.max(4, item.piePercent) : 0;
                      const prevVal = prevNetByCategoryId.get(item.categoryId) ?? 0;
                      const rowDeltaPct =
                        prevVal > 0 && item.netCents >= 0
                          ? Math.round(((item.netCents - prevVal) / prevVal) * 100)
                          : null;
                      return (
                        <tr
                          key={item.categoryId}
                          onClick={() => handleClickRankItem(item)}
                          className="cursor-pointer active:bg-slate-50 dark:active:bg-slate-800/60 transition"
                        >
                          <td className="py-2.5 pr-1.5 align-middle">
                            <div className="flex items-start gap-1.5 min-w-0">
                              <span
                                className="w-2 h-2 rounded-[1.5px] shrink-0 mt-1"
                                style={{ backgroundColor: rowColor }}
                              />
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 dark:text-slate-100 leading-tight truncate">
                                  {item.parentName ? `${item.parentName} · ${item.name}` : item.name}
                                  {item.netCents < 0 && (
                                    <span className="ml-1 text-[9px] font-mono text-amber-600 dark:text-amber-400">
                                      [净退]
                                    </span>
                                  )}
                                </div>
                                {levelMode === 'parent' && item.children && item.children.length > 0 && (
                                  <div className="text-[10px] text-slate-400 truncate max-w-[148px] mt-0.5">
                                    {item.children.slice(0, 3).map((c) => c.name).join(' / ')}
                                    {item.children.length > 3 ? '…' : ''}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-1.5 text-center text-[11px] text-slate-500 dark:text-slate-400 align-middle">
                            {item.count}
                          </td>
                          <td className="py-2.5 px-1 text-right align-middle whitespace-nowrap">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {maskAmount(formatMoney(item.netCents), hideAmounts)}
                            </div>
                            {rowDeltaPct !== null && (
                              <div
                                className={`text-[9px] font-mono leading-tight mt-0.5 ${
                                  (metric === 'expense' ? rowDeltaPct <= 0 : rowDeltaPct >= 0)
                                    ? 'text-[#00A087] dark:text-[#19B89D]'
                                    : 'text-[#E64B35] dark:text-[#F06550]'
                                }`}
                              >
                                {rowDeltaPct > 0 ? `↑+${rowDeltaPct}%` : rowDeltaPct < 0 ? `↓${rowDeltaPct}%` : '0%'}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 pl-2 align-middle">
                            <div className="flex flex-col items-end gap-1">
                              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 leading-none">
                                {item.netCents > 0 ? `${item.piePercent.toFixed(1)}%` : '—'}
                              </span>
                              <div className="w-full h-[4px] bg-slate-100 dark:bg-slate-800 rounded-[1px] overflow-hidden">
                                <div
                                  className="h-full rounded-[1px]"
                                  style={{ width: `${barWidth}%`, backgroundColor: rowColor }}
                                />
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="font-bold text-slate-900 dark:text-white bg-slate-50/70 dark:bg-slate-800/35">
                      <td className="py-2 text-[11px] font-mono uppercase tracking-wider">Total</td>
                      <td className="py-2 px-1.5 text-center text-[11px]">{totalMetricTxCount}</td>
                      <td className="py-2 px-1 text-right whitespace-nowrap">
                        {maskAmount(formatMoney(totalMetricCents), hideAmounts)}
                      </td>
                      <td className="py-2 pl-2 text-right text-[11px] font-mono">100.0%</td>
                    </tr>
                  </tfoot>
                </table>
                <div className="text-[10px] text-slate-400 flex items-center justify-between gap-2">
                  <span>
                    <strong className="text-slate-500 dark:text-slate-300">Note:</strong> 表格按净额降序排列，点击任意行查看二级拆解或账单明细。
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {listItems.map((item) => (
                  <button
                    key={item.categoryId}
                    type="button"
                    onClick={() => handleClickRankItem(item)}
                    className="w-full text-left space-y-1.5 active:opacity-80"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                          style={{ backgroundColor: `${item.color}14`, color: item.color }}
                        >
                          <DynamicIcon name={item.icon} className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                            {item.parentName ? `${item.parentName} · ${item.name}` : item.name}
                            {item.netCents < 0 && (
                              <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300">
                                净退款
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {item.count} 笔{item.netCents > 0 ? ` · ${item.piePercent}%` : ''}
                            {levelMode === 'parent' && item.children && item.children.length > 0
                              ? ` · 含 ${item.children.slice(0, 3).map((c) => c.name).join('、')}${item.children.length > 3 ? '等' : ''}`
                              : ''}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
                          {maskAmount(formatMoney(item.netCents), hideAmounts)}
                        </span>
                        <ChevronRight className="w-4 h-4 text-slate-300" />
                      </div>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${item.netCents > 0 ? Math.max(3, item.piePercent) : 0}%`,
                          backgroundColor: item.color
                        }}
                      />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <StatsInsightsSection
            section="tags"
            scope={scope}
            month={month}
            isDark={isDark}
            hideAmounts={hideAmounts}
            scholarMode={scholarMode}
            allTransactions={transactions}
            periodTransactions={periodTxs}
            categories={categories}
            accounts={accounts}
            ledgerEntries={ledgerEntries}
            onEditTransaction={onEditTransaction}
            onOpenDebtDetail={onOpenDebtDetail}
          />
        </>
      )}

      {/* ==================== 视图 2：消费日历 & GraphPad Prism 风格柱状分布图 ==================== */}
      {statsTab === 'calendar' && (
        <>
          <StatsInsightsSection
            section="calendar"
            scope={scope}
            month={month}
            isDark={isDark}
            hideAmounts={hideAmounts}
            scholarMode={scholarMode}
            allTransactions={transactions}
            periodTransactions={periodTxs}
            categories={categories}
            accounts={accounts}
            ledgerEntries={ledgerEntries}
            onEditTransaction={onEditTransaction}
            onOpenDebtDetail={onOpenDebtDetail}
          />
          <div className="surface-card rounded-[22px] p-4 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5">
                  {scholarMode && (
                    <span className="sci-panel-letter text-slate-900 dark:text-white">
                      {scope === 'month' ? 'b' : 'a'}
                    </span>
                  )}
                  <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                    {scope === 'month' ? '每日' : '每月'}{metric === 'expense' ? '支出' : '收入'}柱状分布
                  </span>
                </div>
                {scholarMode && (
                  <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                    {scope === 'month' ? 'Daily' : 'Monthly'} {metric === 'expense' ? 'Expenditure' : 'Income'} ·
                    Prism Classic Axes · Dashed = Mean
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => exportEChartPng(barInstRef.current, `qingji_bar_${scope === 'month' ? month : yearStr}.png`)}
                className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 active:scale-95 transition shrink-0"
                aria-label="保存柱状图 PNG"
                title="保存高清白底 PNG"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </div>
            <div ref={barRef} className="w-full h-56" />
            {scholarMode && barDescriptiveStats.n > 0 && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
                <div className="bg-slate-50 dark:bg-slate-800/50 rounded-lg px-2.5 py-1.5">
                  <div className="text-[9px] uppercase tracking-wider text-slate-400">Mean ± SD</div>
                  <div className="font-bold text-slate-800 dark:text-slate-100 mt-0.5">
                    {hideAmounts
                      ? '****'
                      : `${formatMoney(Math.round(barDescriptiveStats.mean))} ± ${formatMoney(
                          Math.round(barDescriptiveStats.sd)
                        )}`}
                  </div>
                </div>
                <div className="bg-slate-50 dark:bg-slate-800/50 rounded-lg px-2.5 py-1.5">
                  <div className="text-[9px] uppercase tracking-wider text-slate-400">Median (IQR)</div>
                  <div className="font-bold text-slate-800 dark:text-slate-100 mt-0.5">
                    {hideAmounts
                      ? '****'
                      : `${formatMoney(Math.round(barDescriptiveStats.median))} (${formatMoney(
                          Math.round(barDescriptiveStats.iqr)
                        )})`}
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* ==================== 视图 3：长期收支对比 & 储蓄率 & 净资产曲线 ==================== */}
      {statsTab === 'trend' && (
        <StatsInsightsSection
          section="trend"
          scope={scope}
          month={month}
          isDark={isDark}
          hideAmounts={hideAmounts}
          scholarMode={scholarMode}
          allTransactions={transactions}
          periodTransactions={periodTxs}
          categories={categories}
          accounts={accounts}
          ledgerEntries={ledgerEntries}
          onEditTransaction={onEditTransaction}
          onOpenDebtDetail={onOpenDebtDetail}
        />
      )}

      {/* ---------- 二级占比饼图 & 三级详细账单下钻抽屉 ---------- */}
      {isDrillOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-12">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[82dvh] flex flex-col shadow-2xl">
            {/* 抽屉头部 */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {drillLeaf && drillParent && (
                  <button
                    type="button"
                    onClick={() => {
                      setDrillLeafId(null);
                      setDrillLeafIsParentAll(false);
                    }}
                    className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0"
                    aria-label="返回二级占比"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                <div className="min-w-0">
                  <div className="font-bold text-base truncate">
                    {drillLeaf
                      ? drillLeaf.parentName
                        ? `${drillLeaf.parentName} · ${drillLeaf.name}`
                        : drillLeaf.name
                      : drillParent?.name}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    净额 {formatMoney((drillLeaf ?? drillParent)!.netCents)} · {(drillLeaf ?? drillParent)!.count} 笔
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDrillLeafId(null);
                  setDrillParentId(null);
                  setDrillLeafIsParentAll(false);
                }}
                className="p-1.5 text-slate-400 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 视图 A：一级分类下的「二级分类占比饼状图 + 二级总金额列表」 */}
            {drillParent && !drillLeaf && (
              <div className="flex-1 overflow-y-auto pt-3 space-y-4">
                {subBreakdown.pie.length > 0 && (
                  <div className="bg-slate-50/70 dark:bg-slate-800/50 rounded-2xl p-3 space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="w-1 h-3.5 rounded-full bg-emerald-500 shrink-0" />
                      <div className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
                        「{drillParent.name}」二级分类占比
                      </div>
                    </div>
                    <div className="relative flex items-center justify-center">
                      <div ref={subPieRef} className="w-full h-44" />
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-16">
                        <span className="text-[11px] text-slate-400">{drillParent.name}</span>
                        <span className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white mt-0.5">
                          {formatMoney(drillParent.netCents)}
                        </span>
                      </div>
                    </div>
                    {/* 完整双列图例，零截断 */}
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
                      {subBreakdown.pie.map((sub, idx) => (
                        <button
                          key={sub.categoryId}
                          type="button"
                          onClick={() => {
                            setDrillSortBy('date_desc');
                            setDrillLeafIsParentAll(false);
                            setDrillLeafId(sub.categoryId);
                          }}
                          className="flex items-center justify-between gap-1.5 text-left text-xs py-0.5 active:opacity-75"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`w-2.5 h-2.5 shrink-0 ${scholarMode ? 'rounded-[2px]' : 'rounded-full'}`}
                              style={{ backgroundColor: scholarMode ? getNpgColor(idx, isDark) : sub.color }}
                            />
                            <span className="text-slate-700 dark:text-slate-200 font-medium truncate">
                              {sub.name}
                            </span>
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 font-semibold tabular-nums shrink-0">
                            {sub.piePercent}%
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between px-1 gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {scholarMode ? (
                        <span className="sci-panel-letter text-slate-900 dark:text-white">s</span>
                      ) : (
                        <span className="w-1 h-3.5 rounded-full bg-emerald-500 shrink-0" />
                      )}
                      <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                        {scholarMode ? 'Sub-table · 二级细项定量' : '二级分类总金额'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDrillLeafIsParentAll(true);
                        setDrillLeafId(drillParent.categoryId);
                      }}
                      className="text-xs font-bold text-emerald-600 dark:text-emerald-400 shrink-0"
                    >
                      查看大类全部明细 →
                    </button>
                  </div>

                  {scholarMode ? (
                    <table className="sci-table text-xs">
                      <thead>
                        <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                          <th className="py-2 text-left font-bold">Sub-category</th>
                          <th className="py-2 px-1.5 text-center font-bold w-8">n</th>
                          <th className="py-2 px-1 text-right font-bold">Net (¥)</th>
                          <th className="py-2 pl-2 text-right font-bold w-[68px]">Share</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {subBreakdown.all.map((sub, idx) => {
                          const subColor = getNpgColor(idx, isDark);
                          return (
                            <tr
                              key={sub.categoryId}
                              onClick={() => {
                                setDrillSortBy('date_desc');
                                setDrillLeafIsParentAll(false);
                                setDrillLeafId(sub.categoryId);
                              }}
                              className="cursor-pointer active:bg-slate-50 dark:active:bg-slate-800/60"
                            >
                              <td className="py-2.5 pr-1.5">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className="w-2 h-2 rounded-[1.5px] shrink-0"
                                    style={{ backgroundColor: subColor }}
                                  />
                                  <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                                    {sub.name}
                                  </span>
                                  {sub.netCents < 0 && (
                                    <span className="text-[9px] font-mono text-amber-600">[净退]</span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-1.5 text-center text-[11px] text-slate-500 dark:text-slate-400">
                                {sub.count}
                              </td>
                              <td className="py-2.5 px-1 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">
                                {maskAmount(formatMoney(sub.netCents), hideAmounts)}
                              </td>
                              <td className="py-2.5 pl-2">
                                <div className="flex flex-col items-end gap-1">
                                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 leading-none">
                                    {sub.netCents > 0 ? `${sub.piePercent.toFixed(1)}%` : '—'}
                                  </span>
                                  <div className="w-full h-[3.5px] bg-slate-100 dark:bg-slate-800 rounded-[1px] overflow-hidden">
                                    <div
                                      className="h-full rounded-[1px]"
                                      style={{
                                        width: `${sub.netCents > 0 ? Math.max(4, sub.piePercent) : 0}%`,
                                        backgroundColor: subColor
                                      }}
                                    />
                                  </div>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    subBreakdown.all.map((sub) => (
                      <button
                        key={sub.categoryId}
                        type="button"
                        onClick={() => {
                          setDrillSortBy('date_desc');
                          setDrillLeafIsParentAll(false);
                          setDrillLeafId(sub.categoryId);
                        }}
                        className="w-full text-left p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 active:scale-[0.99] transition space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div
                              className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                              style={{ backgroundColor: `${sub.color}20`, color: sub.color }}
                            >
                              <DynamicIcon name={sub.icon} className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                                {sub.name}
                                {sub.netCents < 0 && (
                                  <span className="ml-1 text-[10px] text-amber-600">(净退款)</span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {sub.count} 笔{sub.netCents > 0 ? ` · 占大类 ${sub.piePercent}%` : ''}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                              {maskAmount(formatMoney(sub.netCents), hideAmounts)}
                            </span>
                            <ChevronRight className="w-4 h-4 text-slate-400" />
                          </div>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-200/80 dark:bg-slate-700 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${sub.netCents > 0 ? Math.max(4, sub.piePercent) : 0}%`,
                              backgroundColor: sub.color
                            }}
                          />
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* 视图 B：二级分类（或大类全部）详细账单列表，带时间/金额排序 */}
            {drillLeaf && (
              <>
                <div className="flex items-center justify-between py-2.5 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-1.5">
                    <span className="w-1 h-3.5 rounded-full bg-emerald-500 shrink-0" />
                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                      共 {drillTransactions.length} 笔详细账单
                    </span>
                  </div>
                  <label className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 rounded-xl px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                    <ArrowUpDown className="w-3 h-3 text-emerald-500" />
                    <select
                      value={drillSortBy}
                      onChange={(e) => setDrillSortBy(e.target.value as DrillSortKey)}
                      className="bg-transparent outline-none"
                    >
                      <option value="date_desc">按时间（最新优先）</option>
                      <option value="date_asc">按时间（最早优先）</option>
                      <option value="amount_desc">按金额（从大到小）</option>
                      <option value="amount_asc">按金额（从小到大）</option>
                    </select>
                  </label>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {drillTransactions.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400">该分类下暂无账单</div>
                  ) : (
                    drillTransactions.map((tx) => {
                      const eff = metric === 'expense' ? getEffectiveExpenseCents(tx) : getEffectiveIncomeCents(tx);
                      const subName = tx.categoryId ? catMap.get(tx.categoryId)?.name : undefined;
                      return (
                        <button
                          key={tx.id}
                          type="button"
                          onClick={() => handleClickDrillTx(tx)}
                          className="w-full py-3 flex items-center justify-between gap-2 text-left active:bg-slate-50 dark:active:bg-slate-800/60 transition"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                              {tx.note || subName || drillLeaf.name}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {tx.date}
                              {subName && subName !== drillLeaf.name ? ` · ${subName}` : ''}
                              {' · '}
                              {tx.accountId ? (accMap.get(tx.accountId)?.name ?? '账户') : '未联动账户'}
                              {tx.type === 'refund'
                                ? ' · 退款冲减'
                                : tx.type === 'repay_out' || tx.type === 'repay_in'
                                  ? ' · 借贷利息'
                                  : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className={`text-sm font-bold tabular-nums ${eff < 0 ? 'text-amber-600' : 'text-slate-900 dark:text-white'}`}>
                              {formatMoney(eff)}
                            </span>
                            <ChevronRight className="w-4 h-4 text-slate-300" />
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {/* 论文风月度财务实证报告 & 年度生存白皮书抽屉 */}
      <PaperReportModal
        isOpen={paperReportOpen}
        onClose={() => setPaperReportOpen(false)}
        scope={scope}
        month={month}
        initialHideAmounts={hideAmounts}
        periodTransactions={periodTxs}
        allTransactions={transactions}
        categories={categories}
        gearItems={gearItems}
        drinkLogs={drinkLogs}
        wishlistItems={wishlistItems}
        sleepRecords={sleepRecords}
      />
    </div>
  );
}
