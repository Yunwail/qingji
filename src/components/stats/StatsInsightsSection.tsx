import { useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronRight, Coffee, Download, Hash, Leaf, Store, TrendingUp, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getMerchantAliasRules } from '../../db/database';
import type { Account, Category, LedgerEntry, MerchantGroup, Transaction } from '../../types';
import {
  computeMerchantSummaries,
  computeMonthlyCalendarStats,
  computeMultiMonthComparison,
  computeNetWorthTrend,
  computeTagSummaries,
  getEffectiveExpenseCents,
  getEffectiveIncomeCents
} from '../../services/statsService';
import { MERCHANT_GROUP_META, MERCHANT_GROUP_ORDER } from '../../services/merchantService';
import { formatCategoryDisplayName, sortDailyTransactionsByCategory } from '../../services/catalogService';
import { formatFriendlyDate } from '../../utils/date';
import { centsToYuanString, formatMoney } from '../../utils/money';
import { maskAmount } from '../common/PrivacyEyeButton';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import {
  buildSciAxisBase,
  buildSciTooltipBase,
  getSciSemanticColors,
  SCI_FONT_FAMILY
} from '../../utils/sciChartTheme';
import { exportEChartPng, type ExportableEChart } from '../../utils/sciExport';
import { EChartBox } from '../common/EChartBox';

interface StatsInsightsSectionProps {
  section?: 'all' | 'calendar' | 'trend' | 'tags';
  scope: 'month' | 'year';
  month: string;
  isDark: boolean;
  hideAmounts: boolean;
  scholarMode?: boolean;
  allTransactions: Transaction[];
  periodTransactions: Transaction[];
  categories: Category[];
  accounts: Account[];
  ledgerEntries: LedgerEntry[];
  onEditTransaction: (tx: Transaction) => void;
  onOpenDebtDetail: (debtId: string) => void;
}

const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日'];

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCompactYuanCell(cents: number): string {
  const yuan = cents / 100;
  if (yuan >= 10000) return `${(yuan / 10000).toFixed(1)}w`;
  if (yuan >= 1000) return `${(yuan / 1000).toFixed(1)}k`;
  if (yuan >= 100) return String(Math.round(yuan));
  return yuan % 1 === 0 ? String(yuan) : yuan.toFixed(1);
}

export function StatsInsightsSection({
  section = 'all',
  scope,
  month,
  isDark,
  hideAmounts,
  scholarMode = true,
  allTransactions,
  periodTransactions,
  categories,
  accounts,
  ledgerEntries,
  onEditTransaction,
  onOpenDebtDetail
}: StatsInsightsSectionProps) {
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  // 1. 月度消费日历 & 零消费日打卡
  const calendarStats = useMemo(
    () => computeMonthlyCalendarStats(month, allTransactions),
    [month, allTransactions]
  );
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  useModalBackHandler(Boolean(selectedDay), () => setSelectedDay(null), 'stats_cal_day');

  const selectedDayTxs = useMemo(() => {
    if (!selectedDay) return [];
    const dayList = allTransactions.filter((tx) => tx.date === selectedDay);
    return sortDailyTransactionsByCategory(dayList, catMap, 'desc');
  }, [allTransactions, selectedDay, catMap]);

  const selectedDaySummary = useMemo(() => {
    let exp = 0;
    let inc = 0;
    for (const tx of selectedDayTxs) {
      exp += getEffectiveExpenseCents(tx);
      inc += getEffectiveIncomeCents(tx);
    }
    return { exp, inc };
  }, [selectedDayTxs]);

  // 2. 长期收支对比 & 储蓄率 & 净资产趋势
  const [trendRange, setTrendRange] = useState<6 | 12>(6);
  const [trendTab, setTrendTab] = useState<'cashflow' | 'networth'>('cashflow');
  const trendChartInstRef = useRef<ExportableEChart | null>(null);

  const multiMonthCmp = useMemo(
    () => computeMultiMonthComparison(month, trendRange, allTransactions),
    [month, trendRange, allTransactions]
  );
  const netWorthTrend = useMemo(
    () => computeNetWorthTrend(month, trendRange, accounts, ledgerEntries),
    [month, trendRange, accounts, ledgerEntries]
  );

  const trendChartOption = useMemo(() => {
    if (section !== 'all' && section !== 'trend') return null;
    const textColor = isDark ? '#cbd5e1' : '#475569';
    const splitColor = isDark ? '#1e293b' : '#f1f5f9';
    const sciColors = getSciSemanticColors(isDark);
    const sciAxis = buildSciAxisBase(isDark);
    const sciTooltip = buildSciTooltipBase(isDark);

    if (trendTab === 'cashflow') {
      const pts = multiMonthCmp.points;
      return {
        tooltip: {
          ...(scholarMode ? sciTooltip : { confine: true }),
          trigger: 'axis',
          formatter: (params: Array<{ dataIndex: number; seriesName: string; value: number; color: string }>) => {
            if (!params || params.length === 0) return '';
            const pt = pts[params[0].dataIndex];
            if (!pt) return '';
            const rows = params.map(
              (p) =>
                `<span style="display:inline-block;width:7px;height:7px;border-radius:1px;background:${escapeHtml(p.color)};margin-right:5px;"></span>${escapeHtml(p.seriesName)}: ${hideAmounts ? '****' : `¥${Number(p.value).toFixed(2)}`}`
            );
            const sr = pt.savingsRatePercent !== null ? `<br/>储蓄率: <b>${pt.savingsRatePercent}%</b>` : '';
            return `<b>${escapeHtml(pt.month)}</b><br/>${rows.join('<br/>')}${sr}`;
          }
        },
        legend: {
          top: 0,
          textStyle: {
            color: scholarMode ? sciColors.axisLabel : textColor,
            fontSize: 10,
            fontFamily: SCI_FONT_FAMILY
          },
          itemWidth: 14,
          itemHeight: 8
        },
        grid: { left: 46, right: 14, top: 32, bottom: 28 },
        xAxis: scholarMode
          ? {
              type: 'category',
              data: pts.map((p) => p.label),
              ...sciAxis
            }
          : {
              type: 'category',
              data: pts.map((p) => p.label),
              axisLabel: { color: textColor, fontSize: 10 },
              axisLine: { lineStyle: { color: splitColor } }
            },
        yAxis: scholarMode
          ? {
              type: 'value',
              ...sciAxis,
              axisLabel: {
                ...sciAxis.axisLabel,
                show: !hideAmounts,
                formatter: (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))
              },
              splitLine: { show: true, lineStyle: { color: sciColors.splitLine, type: 'dashed' } }
            }
          : {
              type: 'value',
              axisLabel: {
                show: !hideAmounts,
                color: textColor,
                fontSize: 10,
                formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))
              },
              splitLine: { lineStyle: { color: splitColor } }
            },
        series: scholarMode
          ? [
              {
                name: '收入',
                type: 'line',
                smooth: false,
                symbol: 'circle',
                symbolSize: 6,
                itemStyle: { color: sciColors.cardBg, borderColor: sciColors.income, borderWidth: 1.8 },
                lineStyle: { width: 2, color: sciColors.income },
                data: pts.map((p) => Number(centsToYuanString(p.incomeCents)))
              },
              {
                name: '支出',
                type: 'line',
                smooth: false,
                symbol: 'rect',
                symbolSize: 6,
                itemStyle: { color: sciColors.expense, borderColor: sciColors.expense, borderWidth: 1 },
                lineStyle: { width: 2, color: sciColors.expense },
                data: pts.map((p) => Number(centsToYuanString(p.expenseCents)))
              },
              {
                name: '结余',
                type: 'line',
                smooth: false,
                symbol: 'diamond',
                symbolSize: 6,
                itemStyle: { color: sciColors.balance },
                lineStyle: { width: 1.6, type: 'dashed', color: sciColors.balance },
                data: pts.map((p) => Number(centsToYuanString(p.balanceCents)))
              }
            ]
          : [
              {
                name: '收入',
                type: 'line',
                smooth: true,
                symbolSize: 5,
                itemStyle: { color: '#10b981' },
                lineStyle: { width: 2.5, color: '#10b981' },
                data: pts.map((p) => Number(centsToYuanString(p.incomeCents)))
              },
              {
                name: '支出',
                type: 'line',
                smooth: true,
                symbolSize: 5,
                itemStyle: { color: '#f43f5e' },
                lineStyle: { width: 2.5, color: '#f43f5e' },
                data: pts.map((p) => Number(centsToYuanString(p.expenseCents)))
              },
              {
                name: '结余',
                type: 'line',
                smooth: true,
                symbolSize: 4,
                itemStyle: { color: '#6366f1' },
                lineStyle: { width: 2, type: 'dashed', color: '#6366f1' },
                data: pts.map((p) => Number(centsToYuanString(p.balanceCents)))
              }
            ]
      };
    }

    const pts = netWorthTrend.points;
    return {
      tooltip: {
        ...(scholarMode ? sciTooltip : { confine: true }),
        trigger: 'axis',
        formatter: (params: Array<{ dataIndex: number }>) => {
          if (!params || params.length === 0) return '';
          const pt = pts[params[0].dataIndex];
          if (!pt) return '';
          return `<b>${escapeHtml(pt.month)} 月末</b><br/>账户净资产: ${
            hideAmounts ? '****' : formatMoney(pt.netWorthCents)
          }<br/>资产: ${hideAmounts ? '****' : formatMoney(pt.assetsCents)} · 负债: ${
            hideAmounts ? '****' : formatMoney(pt.liabilitiesCents)
          }`;
        }
      },
      grid: { left: 48, right: 14, top: 20, bottom: 28 },
      xAxis: scholarMode
        ? {
            type: 'category',
            data: pts.map((p) => p.label),
            ...sciAxis
          }
        : {
            type: 'category',
            data: pts.map((p) => p.label),
            axisLabel: { color: textColor, fontSize: 10 },
            axisLine: { lineStyle: { color: splitColor } }
          },
      yAxis: scholarMode
        ? {
            type: 'value',
            ...sciAxis,
            axisLabel: {
              ...sciAxis.axisLabel,
              show: !hideAmounts,
              formatter: (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))
            },
            splitLine: { show: true, lineStyle: { color: sciColors.splitLine, type: 'dashed' } }
          }
        : {
            type: 'value',
            axisLabel: {
              show: !hideAmounts,
              color: textColor,
              fontSize: 10,
              formatter: (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))
            },
            splitLine: { lineStyle: { color: splitColor } }
          },
      series: [
        {
          name: '账户净资产',
          type: 'line',
          smooth: !scholarMode,
          symbol: 'circle',
          symbolSize: 6,
          itemStyle: scholarMode
            ? { color: sciColors.cardBg, borderColor: sciColors.netWorth, borderWidth: 2 }
            : { color: '#0ea5e9' },
          lineStyle: { width: scholarMode ? 2.2 : 2.5, color: scholarMode ? sciColors.netWorth : '#0ea5e9' },
          areaStyle: {
            color: scholarMode
              ? sciColors.netWorthArea
              : isDark
                ? 'rgba(14, 165, 233, 0.16)'
                : 'rgba(14, 165, 233, 0.14)'
          },
          data: pts.map((p) => Number(centsToYuanString(p.netWorthCents)))
        }
      ]
    };
  }, [section, trendTab, multiMonthCmp, netWorthTrend, isDark, hideAmounts, scholarMode]);

  // 2.5 商户 / 品牌 / 食堂 / 软件游戏消费排行（随顶部 月报 / 年报 周期自动切换）
  const merchantAliasRules = useLiveQuery(() => getMerchantAliasRules(), []) ?? [];
  const [merchantGroupFilter, setMerchantGroupFilter] = useState<'all' | MerchantGroup>('all');
  const [selectedMerchant, setSelectedMerchant] = useState<string | null>(null);
  useModalBackHandler(Boolean(selectedMerchant), () => setSelectedMerchant(null), 'stats_merchant_drill');

  const allPeriodMerchantStats = useMemo(
    () => computeMerchantSummaries(periodTransactions, categories, accounts, merchantAliasRules),
    [periodTransactions, categories, accounts, merchantAliasRules]
  );

  const filteredMerchantStats = useMemo(() => {
    if (merchantGroupFilter === 'all') return allPeriodMerchantStats;
    return allPeriodMerchantStats.filter((m) => m.group === merchantGroupFilter);
  }, [allPeriodMerchantStats, merchantGroupFilter]);

  const maxMerchantCents = useMemo(
    () => filteredMerchantStats.reduce((m, s) => Math.max(m, s.netExpenseCents), 0),
    [filteredMerchantStats]
  );

  const selectedMerchantStat = useMemo(
    () => (selectedMerchant ? allPeriodMerchantStats.find((m) => m.merchant === selectedMerchant) ?? null : null),
    [selectedMerchant, allPeriodMerchantStats]
  );

  const selectedMerchantTxs = useMemo(() => {
    if (!selectedMerchantStat) return [];
    const idSet = new Set(selectedMerchantStat.txIds);
    return periodTransactions
      .filter((tx) => idSet.has(tx.id))
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  }, [selectedMerchantStat, periodTransactions]);

  // 3. 专项事件 #标签 汇总
  const [tagScope, setTagScope] = useState<'all' | 'period'>('all');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  useModalBackHandler(Boolean(selectedTag), () => setSelectedTag(null), 'stats_tag_drill');

  const tagStats = useMemo(
    () => computeTagSummaries(tagScope === 'all' ? allTransactions : periodTransactions),
    [tagScope, allTransactions, periodTransactions]
  );
  const maxTagAbsCents = useMemo(
    () => tagStats.reduce((m, s) => Math.max(m, Math.abs(s.netExpenseCents)), 0),
    [tagStats]
  );

  const selectedTagTxs = useMemo(() => {
    if (!selectedTag) return [];
    const pool = tagScope === 'all' ? allTransactions : periodTransactions;
    return pool
      .filter((tx) => (tx.tags ?? []).includes(selectedTag))
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  }, [selectedTag, tagScope, allTransactions, periodTransactions]);

  const selectedTagStat = useMemo(
    () => (selectedTag ? tagStats.find((t) => t.tag === selectedTag) ?? null : null),
    [selectedTag, tagStats]
  );

  // 4. 科研人消费换算尺（续命燃料、科研基建、食堂/美式折算）
  const scholarMetrics = useMemo(() => {
    let totalExpCents = 0;
    let drinkCount = 0;
    let drinkCents = 0;
    let infraCents = 0;
    for (const tx of periodTransactions) {
      const eff = getEffectiveExpenseCents(tx);
      if (eff === 0) continue;
      totalExpCents += eff;
      if (tx.categoryId === 'cat_s_fun_drink') {
        if (eff > 0) drinkCount += 1;
        drinkCents += eff;
      }
      if (
        tx.categoryId === 'cat_s_fixed_software' ||
        tx.categoryId === 'cat_s_other_study' ||
        tx.categoryId === 'cat_s_fixed_telecom'
      ) {
        infraCents += eff;
      }
    }
    const positiveTotal = Math.max(0, totalExpCents);
    return {
      totalExpCents: positiveTotal,
      drinkCount,
      drinkCents: Math.max(0, drinkCents),
      infraCents: Math.max(0, infraCents),
      canteenMeals: Math.round(positiveTotal / 1500), // 按 ¥15/顿食堂餐折算
      icedAmericanos: Math.round(positiveTotal / 990) // 按 ¥9.9/杯冰美式折算
    };
  }, [periodTransactions]);

  const handleTxClick = (tx: Transaction) => {
    if (tx.debtId) {
      onOpenDebtDetail(tx.debtId);
      return;
    }
    if (tx.type === 'adjustment') return;
    onEditTransaction(tx);
  };

  return (
    <div className="space-y-4">
      {/* ==================== 模块 3：月度消费热图（生信 pheatmap 矩阵风格） ==================== */}
      {(section === 'all' || section === 'calendar') && scope === 'month' && (
        <div className="surface-card rounded-[22px] p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[15px] font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                {scholarMode ? (
                  <span className="sci-panel-letter text-slate-900 dark:text-white">a</span>
                ) : (
                  <CalendarDays className="w-4 h-4 text-emerald-500" />
                )}
                {scholarMode ? '月度消费热图' : '月度消费日历'}
              </div>
              {scholarMode && (
                <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                  Daily Expenditure Heatmap · Quantile-scaled
                </div>
              )}
            </div>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold font-mono shrink-0">
              <Leaf className="w-3 h-3" />
              ≤¥30 · {calendarStats.frugalDays}d
            </span>
          </div>

          {/* 日历 KPI 摘要 */}
          <div
            className={`grid grid-cols-3 gap-2 text-center py-2 px-2 ${
              scholarMode
                ? 'border-y border-slate-200 dark:border-slate-800'
                : 'bg-slate-50 dark:bg-slate-800/60 rounded-xl'
            }`}
          >
            <div>
              <div className="text-[10px] text-slate-400 font-mono">
                {scholarMode ? 'Frugal (≤¥30)' : '省钱日 (≤¥30)'}
              </div>
              <div className="text-xs font-extrabold text-[#00A087] dark:text-[#19B89D] tabular-nums mt-0.5">
                {calendarStats.frugalDays} / {calendarStats.elapsedDays} d
              </div>
            </div>
            <div className="border-x border-slate-200/70 dark:border-slate-700/70">
              <div className="text-[10px] text-slate-400 font-mono">
                {scholarMode ? 'Daily Mean' : '本月日均花销'}
              </div>
              <div className="text-xs font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
                {maskAmount(formatMoney(calendarStats.dailyAvgExpenseCents), hideAmounts)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400 font-mono">
                {scholarMode ? 'Peak Day' : '单日最高'}
              </div>
              <div className="text-xs font-extrabold text-[#E64B35] dark:text-[#F06550] tabular-nums mt-0.5 truncate">
                {calendarStats.maxExpenseDay
                  ? `${calendarStats.maxExpenseDay.day}日 ${maskAmount(
                      formatMoney(calendarStats.maxExpenseDay.amountCents, { compact: true }),
                      hideAmounts
                    )}`
                  : '-'}
              </div>
            </div>
          </div>

          {/* 星期表头 + 热图矩阵 */}
          <div>
            <div className="grid grid-cols-7 gap-1 mb-1">
              {WEEKDAY_HEADERS.map((w) => (
                <div key={w} className="text-center text-[10px] font-bold text-slate-400 py-0.5 font-mono">
                  {w}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: calendarStats.leadingEmptyCells }).map((_, idx) => (
                <div key={`empty_${idx}`} className="h-12" />
              ))}
              {calendarStats.days.map((cell) => {
                const heatBg = scholarMode
                  ? cell.isFuture
                    ? 'bg-slate-50 dark:bg-slate-800/25 text-slate-300 dark:text-slate-600'
                    : cell.isZeroSpend
                      ? 'bg-[#E3F4F0] dark:bg-[#0D312B] text-[#007B68] dark:text-[#7CE0CE]'
                      : cell.heatLevel === 4
                        ? 'bg-[#C93B2B] dark:bg-[#C93B2B] text-white'
                        : cell.heatLevel === 3
                          ? 'bg-[#EC8269] dark:bg-[#9E3929] text-white dark:text-rose-50'
                          : cell.heatLevel === 2
                            ? 'bg-[#F7CBB8] dark:bg-[#6E342A] text-[#7A2317] dark:text-[#FFD6C7]'
                            : 'bg-[#F5F1E8] dark:bg-[#332E28] text-slate-700 dark:text-slate-200'
                  : cell.isFuture
                    ? 'bg-slate-50/70 dark:bg-slate-800/30 text-slate-300 dark:text-slate-600'
                    : cell.isZeroSpend
                      ? 'bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                      : cell.heatLevel === 4
                        ? 'bg-rose-500 text-white'
                        : cell.heatLevel === 3
                          ? 'bg-rose-300/80 dark:bg-rose-800/80 text-rose-950 dark:text-rose-50'
                          : cell.heatLevel === 2
                            ? 'bg-rose-200/75 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200'
                            : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300';

                return (
                  <button
                    key={cell.date}
                    type="button"
                    onClick={() => setSelectedDay(cell.date)}
                    className={`h-12 ${scholarMode ? 'rounded-[4px]' : 'rounded-xl'} flex flex-col items-center justify-center px-0.5 transition active:scale-95 ${heatBg} ${
                      cell.isToday
                        ? scholarMode
                          ? 'ring-2 ring-slate-900 dark:ring-white'
                          : 'ring-2 ring-emerald-500 dark:ring-emerald-400'
                        : ''
                    }`}
                  >
                    <span className="text-[11px] font-extrabold leading-none">{cell.day}</span>
                    {cell.isFuture ? (
                      <span className="text-[9px] mt-1 opacity-50">-</span>
                    ) : cell.isZeroSpend ? (
                      <span className="text-[9px] font-bold mt-1 leading-none">
                        {cell.expenseCents < 0 ? '净退' : '0元'}
                      </span>
                    ) : (
                      <span className="text-[9px] font-bold tabular-nums mt-1 leading-none truncate max-w-full">
                        {hideAmounts ? '••' : formatCompactYuanCell(cell.expenseCents)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[10px] text-slate-400 mt-2.5 px-0.5">
              <span>点击任意方格查看当天明细</span>
              {scholarMode ? (
                <span className="flex items-center gap-1.5 font-mono">
                  <span>0</span>
                  <span className="inline-flex h-2.5 rounded-[2px] overflow-hidden border border-slate-200 dark:border-slate-700">
                    <span className="w-3.5 h-full bg-[#E3F4F0] dark:bg-[#0D312B]" />
                    <span className="w-3.5 h-full bg-[#F5F1E8] dark:bg-[#332E28]" />
                    <span className="w-3.5 h-full bg-[#F7CBB8] dark:bg-[#6E342A]" />
                    <span className="w-3.5 h-full bg-[#EC8269] dark:bg-[#9E3929]" />
                    <span className="w-3.5 h-full bg-[#C93B2B]" />
                  </span>
                  <span>High</span>
                </span>
              ) : (
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded bg-emerald-100 dark:bg-emerald-900 inline-block" /> 零消费
                  <span className="w-2.5 h-2.5 rounded bg-rose-100 dark:bg-rose-950 inline-block ml-1" /> 低
                  <span className="w-2.5 h-2.5 rounded bg-rose-300 inline-block" /> 中
                  <span className="w-2.5 h-2.5 rounded bg-rose-500 inline-block" /> 高
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== 模块 4：长期收支对比 & 储蓄率 & 净资产趋势 + 学术三线数据表 ==================== */}
      {(section === 'all' || section === 'trend') && (
        <>
          <div className="surface-card rounded-[22px] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[15px] font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                  {scholarMode ? (
                    <span className="sci-panel-letter text-slate-900 dark:text-white">a</span>
                  ) : (
                    <TrendingUp className="w-4 h-4 text-emerald-500" />
                  )}
                  长期财务趋势
                </div>
                {scholarMode && (
                  <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                    Longitudinal Trajectory ({trendRange} mo) · NPG Markers
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-bold">
                  {([6, 12] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setTrendRange(r)}
                      className={`px-2 py-1 rounded-md transition ${
                        trendRange === r
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-500'
                      }`}
                    >
                      近{r}月
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => exportEChartPng(trendChartInstRef.current, `qingji_trend_${trendTab}_${month}.png`)}
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 active:scale-95 transition"
                  aria-label="保存趋势图 PNG"
                  title="保存高清白底 PNG"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 双模式胶囊切换：收支对比 vs 净资产曲线 */}
            <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold gap-1">
              <button
                type="button"
                onClick={() => setTrendTab('cashflow')}
                className={`py-1.5 rounded-lg transition ${
                  trendTab === 'cashflow'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                收支对比 & 储蓄率
              </button>
              <button
                type="button"
                onClick={() => setTrendTab('networth')}
                className={`py-1.5 rounded-lg transition ${
                  trendTab === 'networth'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                账户净资产曲线
              </button>
            </div>

            {trendTab === 'cashflow' ? (
              <div
                className={`grid grid-cols-3 gap-2 text-center py-2.5 px-2 ${
                  scholarMode
                    ? 'border-y border-slate-200 dark:border-slate-800'
                    : 'bg-slate-50 dark:bg-slate-800/60 rounded-xl'
                }`}
              >
                <div>
                  <div className="text-[10px] text-slate-400 font-mono">
                    {scholarMode ? 'Mean Inc.' : '月均收入'}
                  </div>
                  <div className="text-xs font-extrabold text-[#00A087] dark:text-[#19B89D] tabular-nums mt-0.5">
                    {maskAmount(formatMoney(multiMonthCmp.avgIncomeCents, { compact: true }), hideAmounts)}
                  </div>
                </div>
                <div className="border-x border-slate-200/70 dark:border-slate-700/70">
                  <div className="text-[10px] text-slate-400 font-mono">
                    {scholarMode ? 'Mean Exp.' : '月均支出'}
                  </div>
                  <div className="text-xs font-extrabold text-[#E64B35] dark:text-[#F06550] tabular-nums mt-0.5">
                    {maskAmount(formatMoney(multiMonthCmp.avgExpenseCents, { compact: true }), hideAmounts)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 font-mono">
                    {scholarMode ? 'Savings Rate' : '综合储蓄率'}
                  </div>
                  <div
                    className={`text-xs font-extrabold tabular-nums mt-0.5 ${
                      multiMonthCmp.overallSavingsRatePercent === null
                        ? 'text-slate-400'
                        : multiMonthCmp.overallSavingsRatePercent >= 0
                          ? 'text-[#3C5488] dark:text-[#6E88C4]'
                          : 'text-[#E64B35]'
                    }`}
                  >
                    {multiMonthCmp.overallSavingsRatePercent !== null
                      ? `${multiMonthCmp.overallSavingsRatePercent}%`
                      : '-'}
                  </div>
                </div>
              </div>
            ) : (
              <div
                className={`grid grid-cols-2 gap-2 text-center py-2.5 px-2 ${
                  scholarMode
                    ? 'border-y border-slate-200 dark:border-slate-800'
                    : 'bg-slate-50 dark:bg-slate-800/60 rounded-xl'
                }`}
              >
                <div>
                  <div className="text-[10px] text-slate-400 font-mono">{month} 月末账户净资产</div>
                  <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
                    {maskAmount(formatMoney(netWorthTrend.latestNetWorthCents), hideAmounts)}
                  </div>
                </div>
                <div className="border-l border-slate-200/70 dark:border-slate-700/70">
                  <div className="text-[10px] text-slate-400 font-mono">近 {trendRange} 个月净变化</div>
                  <div
                    className={`text-sm font-extrabold tabular-nums mt-0.5 ${
                      netWorthTrend.deltaCents >= 0
                        ? 'text-[#00A087] dark:text-[#19B89D]'
                        : 'text-[#E64B35]'
                    }`}
                  >
                    {maskAmount(formatMoney(netWorthTrend.deltaCents, { showSign: true }), hideAmounts)}
                  </div>
                </div>
              </div>
            )}

            <EChartBox
            option={trendChartOption}
            isDark={isDark}
            className="w-full h-56"
            onChartReady={(inst) => {
              trendChartInstRef.current = inst;
            }}
          />
          </div>

          {/* SCI 生物/医学论文三线表：多月量化明细表（Table 3 纵向收支 / Table 4 资产负债） */}
          {scholarMode && (
            <div className="surface-card rounded-[22px] p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="sci-panel-letter text-slate-900 dark:text-white">b</span>
                    <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                      {trendTab === 'cashflow' ? 'Table 4 · 纵向收支数据表' : 'Table 5 · 资产负债快照表'}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                    {trendTab === 'cashflow'
                      ? `Monthly Cash Flow Cohort (n = ${multiMonthCmp.points.length} months)`
                      : `Month-end Ledger Net Worth (n = ${netWorthTrend.points.length} snapshots)`}
                  </div>
                </div>
                <span className="text-[10px] font-mono text-slate-400 shrink-0 pt-0.5">CNY (¥)</span>
              </div>

              {trendTab === 'cashflow' ? (
                <table className="sci-table text-[11px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                      <th className="py-2 text-left font-bold">Month</th>
                      <th className="py-2 px-1 text-right font-bold">Inc.</th>
                      <th className="py-2 px-1 text-right font-bold">Exp.</th>
                      <th className="py-2 px-1 text-right font-bold">Net</th>
                      <th className="py-2 pl-1 text-right font-bold w-11">SR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {[...multiMonthCmp.points].reverse().map((pt) => (
                      <tr key={pt.month}>
                        <td className="py-2 font-mono font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {pt.month}
                        </td>
                        <td className="py-2 px-1 text-right text-[#00A087] dark:text-[#19B89D] whitespace-nowrap">
                          {maskAmount(formatMoney(pt.incomeCents, { compact: true }), hideAmounts)}
                        </td>
                        <td className="py-2 px-1 text-right text-slate-800 dark:text-slate-100 whitespace-nowrap">
                          {maskAmount(formatMoney(pt.expenseCents, { compact: true }), hideAmounts)}
                        </td>
                        <td
                          className={`py-2 px-1 text-right font-bold whitespace-nowrap ${
                            pt.balanceCents >= 0
                              ? 'text-[#3C5488] dark:text-[#6E88C4]'
                              : 'text-[#E64B35] dark:text-[#F06550]'
                          }`}
                        >
                          {maskAmount(formatMoney(pt.balanceCents, { showSign: true, compact: true }), hideAmounts)}
                        </td>
                        <td className="py-2 pl-1 text-right font-mono text-slate-500 dark:text-slate-400">
                          {pt.savingsRatePercent !== null ? `${pt.savingsRatePercent}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="font-bold text-slate-900 dark:text-white bg-slate-50/70 dark:bg-slate-800/35">
                      <td className="py-2 font-mono uppercase">Mean</td>
                      <td className="py-2 px-1 text-right text-[#00A087] dark:text-[#19B89D] whitespace-nowrap">
                        {maskAmount(formatMoney(multiMonthCmp.avgIncomeCents, { compact: true }), hideAmounts)}
                      </td>
                      <td className="py-2 px-1 text-right whitespace-nowrap">
                        {maskAmount(formatMoney(multiMonthCmp.avgExpenseCents, { compact: true }), hideAmounts)}
                      </td>
                      <td className="py-2 px-1 text-right whitespace-nowrap">
                        {maskAmount(
                          formatMoney(
                            Math.round(multiMonthCmp.totalBalanceCents / multiMonthCmp.points.length),
                            { showSign: true, compact: true }
                          ),
                          hideAmounts
                        )}
                      </td>
                      <td className="py-2 pl-1 text-right font-mono">
                        {multiMonthCmp.overallSavingsRatePercent !== null
                          ? `${multiMonthCmp.overallSavingsRatePercent}%`
                          : '—'}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              ) : (
                <table className="sci-table text-[11px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                      <th className="py-2 text-left font-bold">Month</th>
                      <th className="py-2 px-1 text-right font-bold">Assets</th>
                      <th className="py-2 px-1 text-right font-bold">Debt</th>
                      <th className="py-2 pl-1 text-right font-bold">Net Worth</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {[...netWorthTrend.points].reverse().map((pt) => (
                      <tr key={pt.month}>
                        <td className="py-2 font-mono font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {pt.month}
                        </td>
                        <td className="py-2 px-1 text-right text-[#00A087] dark:text-[#19B89D] whitespace-nowrap">
                          {maskAmount(formatMoney(pt.assetsCents, { compact: true }), hideAmounts)}
                        </td>
                        <td className="py-2 px-1 text-right text-[#E64B35] dark:text-[#F06550] whitespace-nowrap">
                          {maskAmount(formatMoney(pt.liabilitiesCents, { compact: true }), hideAmounts)}
                        </td>
                        <td className="py-2 pl-1 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          {maskAmount(formatMoney(pt.netWorthCents, { compact: true }), hideAmounts)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </>
      )}

      {/* ==================== 模块 2：商户/品牌排行 + 专项事件 #标签 三线表 + 科研消费换算尺 ==================== */}
      {(section === 'all' || section === 'tags') && (
      <>
      {/* Table 2 · 商户 / 品牌 / 小店 / 食堂 / 软件游戏消费排行 */}
      <div className="surface-card rounded-[22px] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[15px] font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
              {scholarMode ? (
                <span className="sci-panel-letter text-slate-900 dark:text-white">c</span>
              ) : (
                <Store className="w-4 h-4 text-emerald-500" />
              )}
              {scholarMode ? 'Table 2 · 商户 / 品牌消费排行' : '商户 / 品牌消费排行'}
            </div>
            {scholarMode && (
              <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                {scope === 'month' ? 'Monthly' : 'Annual'} Merchant & Brand Attribution (n = {filteredMerchantStats.length}) · Tap row for details
              </div>
            )}
          </div>
          <span className="text-[10px] font-mono text-slate-400 shrink-0 pt-1">
            {scope === 'month' ? '月报' : '年报'}
          </span>
        </div>

        {/* 分组筛选胶囊：全部 / 食堂 / 餐饮小店 / 品牌 / 软件游戏 / 其他 */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <button
            type="button"
            onClick={() => setMerchantGroupFilter('all')}
            className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold transition ${
              merchantGroupFilter === 'all'
                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            全部 ({allPeriodMerchantStats.length})
          </button>
          {MERCHANT_GROUP_ORDER.map((grp) => {
            const cnt = allPeriodMerchantStats.filter((m) => m.group === grp).length;
            if (cnt === 0 && merchantGroupFilter !== grp) return null;
            const active = merchantGroupFilter === grp;
            return (
              <button
                key={grp}
                type="button"
                onClick={() => setMerchantGroupFilter(grp)}
                className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold transition ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {MERCHANT_GROUP_META[grp].shortLabel} ({cnt})
              </button>
            );
          })}
        </div>

        {filteredMerchantStats.length === 0 ? (
          <div className="text-xs text-slate-400 py-5 text-center leading-relaxed">
            本周期暂无匹配的商户消费记录。记账时选填「商户/品牌」或导入微信/支付宝账单后，将自动聚合食堂、餐饮小店、品牌与软件游戏开销。
          </div>
        ) : (
          <table className="sci-table text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                <th className="py-2 text-left font-bold">Merchant</th>
                <th className="py-2 px-1 text-center font-bold w-8">n</th>
                <th className="py-2 px-1 text-right font-bold">Avg</th>
                <th className="py-2 pl-1.5 text-right font-bold">Net Exp.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredMerchantStats.slice(0, 15).map((item) => {
                const meta = MERCHANT_GROUP_META[item.group];
                const barPct =
                  maxMerchantCents > 0
                    ? Math.max(6, Math.round((item.netExpenseCents / maxMerchantCents) * 100))
                    : 0;
                return (
                  <tr
                    key={item.merchant}
                    onClick={() => setSelectedMerchant(item.merchant)}
                    className="cursor-pointer active:bg-slate-50 dark:active:bg-slate-800/60"
                  >
                    <td className="py-2.5 pr-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-[1px] shrink-0"
                          style={{ backgroundColor: meta.color }}
                        />
                        <span className="font-bold text-slate-900 dark:text-white truncate">
                          {item.merchant}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1.5">
                        <span className={`px-1.5 py-0 rounded text-[9px] font-semibold ${meta.pillClass}`}>
                          {meta.shortLabel}
                        </span>
                        <span className="font-mono">{item.sharePercent.toFixed(1)}%</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-1 text-center text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {item.count}
                    </td>
                    <td className="py-2.5 px-1 text-right text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {maskAmount(formatMoney(item.avgCents, { compact: true }), hideAmounts)}
                    </td>
                    <td className="py-2.5 pl-1.5 text-right">
                      <div className="font-bold text-slate-900 dark:text-white whitespace-nowrap tabular-nums">
                        {maskAmount(formatMoney(item.netExpenseCents), hideAmounts)}
                      </div>
                      <div className="w-16 ml-auto h-[3.5px] bg-slate-100 dark:bg-slate-800 rounded-[1px] overflow-hidden mt-1">
                        <div className="h-full" style={{ width: `${barPct}%`, backgroundColor: meta.color }} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="surface-card rounded-[22px] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[15px] font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
              {scholarMode ? (
                <span className="sci-panel-letter text-slate-900 dark:text-white">d</span>
              ) : (
                <Hash className="w-4 h-4 text-slate-500" />
              )}
              {scholarMode ? 'Table 3 · 专项事件标签汇总' : '专项事件标签汇总'}
            </div>
            {scholarMode && (
              <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                Cross-Category #Tag Cohorts · Tap row for details
              </div>
            )}
          </div>
          <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-bold shrink-0">
            <button
              type="button"
              onClick={() => setTagScope('all')}
              className={`px-2 py-1 rounded-md transition ${
                tagScope === 'all'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              全部历史
            </button>
            <button
              type="button"
              onClick={() => setTagScope('period')}
              className={`px-2 py-1 rounded-md transition ${
                tagScope === 'period'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              当前周期
            </button>
          </div>
        </div>

        {tagStats.length === 0 ? (
          <div className="text-xs text-slate-400 py-5 text-center leading-relaxed">
            暂无带标签的账单。记账或编辑账单时加上 <span className="text-[#3C5488] dark:text-[#6E88C4] font-semibold">#旅行</span>、
            <span className="text-[#3C5488] dark:text-[#6E88C4] font-semibold">#开会</span>、
            <span className="text-[#3C5488] dark:text-[#6E88C4] font-semibold">#618</span> 等标签，即可在此跨分类一键汇总！
          </div>
        ) : scholarMode ? (
          <table className="sci-table text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                <th className="py-2 text-left font-bold">Cohort (#Tag)</th>
                <th className="py-2 px-1.5 text-center font-bold w-9">n</th>
                <th className="py-2 pl-2 text-right font-bold">Net Exp.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {tagStats.map((item) => {
                const barPct =
                  maxTagAbsCents > 0
                    ? Math.max(6, Math.round((Math.abs(item.netExpenseCents) / maxTagAbsCents) * 100))
                    : 0;
                return (
                  <tr
                    key={item.tag}
                    onClick={() => setSelectedTag(item.tag)}
                    className="cursor-pointer active:bg-slate-50 dark:active:bg-slate-800/60"
                  >
                    <td className="py-2.5 pr-2">
                      <div className="font-bold text-slate-900 dark:text-white flex items-center gap-0.5 truncate">
                        <span className="text-[#3C5488] dark:text-[#6E88C4]">#</span>
                        <span className="truncate">{item.tag}</span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                        {item.firstDate === item.lastDate ? item.firstDate : `${item.firstDate} ~ ${item.lastDate}`}
                      </div>
                    </td>
                    <td className="py-2.5 px-1.5 text-center text-[11px] text-slate-500 dark:text-slate-400">
                      {item.count}
                    </td>
                    <td className="py-2.5 pl-2 text-right">
                      <div className="font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {maskAmount(formatMoney(item.netExpenseCents), hideAmounts)}
                      </div>
                      <div className="w-16 ml-auto h-[3.5px] bg-slate-100 dark:bg-slate-800 rounded-[1px] overflow-hidden mt-1">
                        <div className="h-full bg-[#3C5488] dark:bg-[#6E88C4]" style={{ width: `${barPct}%` }} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="space-y-2.5">
            {tagStats.map((item) => {
              const barPct =
                maxTagAbsCents > 0 ? Math.max(6, Math.round((Math.abs(item.netExpenseCents) / maxTagAbsCents) * 100)) : 0;
              return (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => setSelectedTag(item.tag)}
                  className="w-full text-left space-y-1.5 p-2.5 rounded-xl bg-slate-50/80 dark:bg-slate-800/50 active:scale-[0.99] transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <span className="text-indigo-500">#</span>
                        <span className="truncate">{item.tag}</span>
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 text-slate-500 shrink-0">
                          {item.count} 笔
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {item.firstDate === item.lastDate ? item.firstDate : `${item.firstDate} ~ ${item.lastDate}`}
                        {item.netIncomeCents !== 0 && ` · 收入 ${maskAmount(formatMoney(item.netIncomeCents), hideAmounts)}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                        {maskAmount(formatMoney(item.netExpenseCents), hideAmounts)}
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-300" />
                    </div>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-200/80 dark:bg-slate-700 overflow-hidden">
                    <div className="h-full rounded-full bg-emerald-500" style={{ width: `${barPct}%` }} />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 科研人专属消费换算尺（极简轻量化，不打扰主统计） */}
      {scholarMode && scholarMetrics.totalExpCents > 0 && (
        <div className="surface-card rounded-[22px] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-[15px] font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
              <span className="sci-panel-letter text-slate-900 dark:text-white">e</span>
              <Coffee className="w-4 h-4 text-[#00A087]" />
              科研人消费换算尺
            </div>
            <span className="text-[10px] font-mono text-slate-400">{scope === 'month' ? 'Monthly' : 'Annual'} Scale</span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2.5">
              <div className="text-[10px] text-slate-400 font-mono">续命饮品 (奶茶/咖啡)</div>
              <div className="font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                n = {scholarMetrics.drinkCount} · {maskAmount(formatMoney(scholarMetrics.drinkCents), hideAmounts)}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2.5">
              <div className="text-[10px] text-slate-400 font-mono">科研基建 (软件/学习/网费)</div>
              <div className="font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                {maskAmount(formatMoney(scholarMetrics.infraCents), hideAmounts)}
              </div>
            </div>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 px-0.5">
            {hideAmounts
              ? '已开启隐私隐藏，展开金额后可查看食堂与咖啡折算'
              : `Equivalent: ≈ ${scholarMetrics.canteenMeals} 顿食堂饭（¥15/顿） ≈ ${scholarMetrics.icedAmericanos} 杯冰美式（¥9.9/杯）`}
          </div>
        </div>
      )}
      </>
      )}

      {/* ---------- 日历某日详细账单抽屉 ---------- */}
      {selectedDay && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-12">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[80dvh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <div className="text-base font-extrabold text-slate-900 dark:text-white">
                  {formatFriendlyDate(selectedDay)}
                </div>
                <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                  {selectedDayTxs.length === 0
                    ? '当日零消费打卡成功 ✨'
                    : `共 ${selectedDayTxs.length} 笔 · 支 ${maskAmount(formatMoney(selectedDaySummary.exp), hideAmounts)}${
                        selectedDaySummary.inc !== 0
                          ? ` · 收 ${maskAmount(formatMoney(selectedDaySummary.inc), hideAmounts)}`
                          : ''
                      }`}
                </div>
              </div>
              <button type="button" onClick={() => setSelectedDay(null)} className="p-1.5 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 mt-1">
              {selectedDayTxs.length === 0 ? (
                <div className="py-10 text-center space-y-1.5">
                  <Leaf className="w-9 h-9 text-emerald-400 mx-auto" />
                  <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400">这一天没有花钱！</div>
                  <div className="text-xs text-slate-400">保持理性消费节奏，继续加油</div>
                </div>
              ) : (
                selectedDayTxs.map((tx) => {
                  const catName = formatCategoryDisplayName(tx.categoryId, catMap);
                  const accName = tx.accountId ? (accMap.get(tx.accountId)?.name ?? '账户') : '未联动';
                  const isExp = tx.type === 'expense';
                  const isInc = tx.type === 'income' || tx.type === 'refund';
                  return (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() => handleTxClick(tx)}
                      className="w-full py-3 flex items-center justify-between gap-2 text-left active:bg-slate-50 dark:active:bg-slate-800/60"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {tx.note || catName}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1 flex-wrap">
                          <span>{catName} · {accName}{tx.time ? ` · ${tx.time}` : ''}</span>
                          {(tx.tags ?? []).map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.2 rounded bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-300 text-[10px] font-semibold"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span
                          className={`text-sm font-bold tabular-nums ${
                            isExp
                              ? 'text-slate-900 dark:text-white'
                              : isInc
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-blue-500'
                          }`}
                        >
                          {maskAmount(
                            isExp
                              ? `-${formatMoney(tx.amountCents)}`
                              : isInc
                                ? `+${formatMoney(tx.amountCents)}`
                                : formatMoney(tx.amountCents),
                            hideAmounts
                          )}
                        </span>
                        <ChevronRight className="w-4 h-4 text-slate-300" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ---------- 专项 #标签 详细账单抽屉 ---------- */}
      {selectedTag && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-12">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[82dvh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="min-w-0">
                <div className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                  #{selectedTag} 专项明细
                </div>
                {selectedTagStat && (
                  <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                    共 {selectedTagStat.count} 笔 · 净支出 {maskAmount(formatMoney(selectedTagStat.netExpenseCents), hideAmounts)}
                    {selectedTagStat.netIncomeCents !== 0 &&
                      ` · 净收入 ${maskAmount(formatMoney(selectedTagStat.netIncomeCents), hideAmounts)}`}
                  </div>
                )}
              </div>
              <button type="button" onClick={() => setSelectedTag(null)} className="p-1.5 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 mt-1">
              {selectedTagTxs.map((tx) => {
                const catName = formatCategoryDisplayName(tx.categoryId, catMap);
                const accName = tx.accountId ? (accMap.get(tx.accountId)?.name ?? '账户') : '未联动';
                const effExp = getEffectiveExpenseCents(tx);
                const effInc = getEffectiveIncomeCents(tx);
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => handleTxClick(tx)}
                    className="w-full py-3 flex items-center justify-between gap-2 text-left active:bg-slate-50 dark:active:bg-slate-800/60"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {tx.note || catName}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {tx.date} · {catName} · {accName}
                        {tx.type === 'refund' ? ' · 退款冲减' : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`text-sm font-bold tabular-nums ${
                          effInc > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : effExp < 0
                              ? 'text-amber-600'
                              : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {maskAmount(
                          effInc > 0 ? `+${formatMoney(effInc)}` : formatMoney(effExp),
                          hideAmounts
                        )}
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-300" />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ---------- 商户 / 品牌 详细账单抽屉 ---------- */}
      {selectedMerchant && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-12">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[82dvh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="min-w-0">
                <div className="text-base font-extrabold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                  <Store className="w-4 h-4 text-emerald-500 shrink-0" />
                  <span className="truncate">{selectedMerchant} · 消费明细</span>
                </div>
                {selectedMerchantStat && (
                  <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
                    共 {selectedMerchantStat.count} 笔 · 净支出{' '}
                    {maskAmount(formatMoney(selectedMerchantStat.netExpenseCents), hideAmounts)} · 均单{' '}
                    {maskAmount(formatMoney(selectedMerchantStat.avgCents), hideAmounts)}
                  </div>
                )}
              </div>
              <button type="button" onClick={() => setSelectedMerchant(null)} className="p-1.5 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 mt-1">
              {selectedMerchantTxs.map((tx) => {
                const catName = formatCategoryDisplayName(tx.categoryId, catMap);
                const accName = tx.accountId ? (accMap.get(tx.accountId)?.name ?? '账户') : '未联动';
                const effExp = getEffectiveExpenseCents(tx);
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => handleTxClick(tx)}
                    className="w-full py-3 flex items-center justify-between gap-2 text-left active:bg-slate-50 dark:active:bg-slate-800/60"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {tx.note || selectedMerchant}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {tx.date} · {catName} · {accName}
                        {tx.type === 'refund' ? ' · 退款冲减' : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`text-sm font-bold tabular-nums ${
                          effExp < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {maskAmount(
                          effExp < 0 ? `+${formatMoney(Math.abs(effExp))}` : `-${formatMoney(effExp)}`,
                          hideAmounts
                        )}
                      </span>
                      <ChevronRight className="w-4 h-4 text-slate-300" />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
