import { useEffect, useMemo, useState } from 'react';
import { Download, Eye, EyeOff, FileText, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getMerchantAliasRules } from '../../db/database';
import type { Category, DrinkLog, GearItem, SleepRecord, Transaction, WishlistItem } from '../../types';
import {
  computeMerchantSummaries,
  computePeriodSummary,
  computeTagSummaries,
  computeYearlyMonthlyTrend,
  getEffectiveExpenseCents
} from '../../services/statsService';
import { computeGearMetrics, computeGearOverview } from '../../services/gearService';
import { isPendingReimbursement, isReimbursableExpense } from '../../services/reimburseService';
import { computeWishlistOverview } from '../../services/wishlistService';
import { computePersonalHrBaseline, formatSleepDuration } from '../../services/sleepService';
import { daysBetween, formatMonthLabel, getLocalDateString, getYearPrefix } from '../../utils/date';
import { formatMoney } from '../../utils/money';
import { maskAmount } from '../common/PrivacyEyeButton';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { NPG_PALETTE_LIGHT } from '../../utils/sciChartTheme';
import { exportPaperReportPng } from '../../utils/sciExport';

interface PaperReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  scope: 'month' | 'year';
  month: string;
  initialHideAmounts: boolean;
  periodTransactions: Transaction[];
  allTransactions: Transaction[];
  categories: Category[];
  gearItems: GearItem[];
  drinkLogs?: DrinkLog[];
  wishlistItems?: WishlistItem[];
  sleepRecords?: SleepRecord[];
}

export function PaperReportModal({
  isOpen,
  onClose,
  scope,
  month,
  initialHideAmounts,
  periodTransactions,
  allTransactions,
  categories,
  gearItems,
  drinkLogs = [],
  wishlistItems = [],
  sleepRecords = []
}: PaperReportModalProps) {
  useModalBackHandler(isOpen, onClose, 'paper_report');
  const accounts = useLiveQuery(() => db.accounts.toArray(), []) ?? [];
  const merchantAliasRules = useLiveQuery(() => getMerchantAliasRules(), []) ?? [];
  const [maskForShare, setMaskForShare] = useState(initialHideAmounts);
  const [reportMode, setReportMode] = useState<'monthly' | 'annual'>(scope === 'year' ? 'annual' : 'monthly');

  useEffect(() => {
    if (isOpen) {
      setReportMode(scope === 'year' ? 'annual' : 'monthly');
    }
  }, [isOpen, scope]);

  const yearStr = month.slice(0, 4);

  const report = useMemo(() => {
    const isAnnual = reportMode === 'annual';
    const targetTxs = isAnnual
      ? allTransactions.filter((t) => getYearPrefix(t.date) === yearStr)
      : periodTransactions;

    const summary = computePeriodSummary(targetTxs, categories);
    const merchantStats = computeMerchantSummaries(targetTxs, categories, accounts, merchantAliasRules);
    const gearOverview = computeGearOverview(gearItems);
    const tagStats = computeTagSummaries(targetTxs);
    const wishOverview = computeWishlistOverview(wishlistItems);

    const savingsRate =
      summary.netIncomeCents > 0
        ? Math.round((summary.balanceCents / summary.netIncomeCents) * 100)
        : null;

    const topParent = summary.expenseParentCategories[0];
    const funCat = summary.expenseParentCategories.find((c) => c.categoryId === 'cat_p_fun');
    const drinkCat = summary.expenseCategories.find((c) => c.categoryId === 'cat_s_fun_drink');
    const infraCents = targetTxs
      .filter(
        (t) =>
          t.categoryId === 'cat_s_fixed_software' ||
          t.categoryId === 'cat_s_other_study' ||
          t.categoryId === 'cat_s_fixed_telecom'
      )
      .reduce((s, t) => s + getEffectiveExpenseCents(t), 0);

    const pendingReimburse = allTransactions.filter(isPendingReimbursement);
    const pendingReimburseCents = pendingReimburse.reduce((s, t) => s + t.amountCents, 0);

    // 年度跨模块实证数据（白皮书专属）
    const yearlyMonthly = computeYearlyMonthlyTrend(yearStr, targetTxs);
    const peakMonth = yearlyMonthly.reduce(
      (best, m) => (m.expenseCents > best.expenseCents ? m : best),
      { label: '-', key: '', expenseCents: 0, incomeCents: 0 }
    );

    const dayTotals = new Map<string, number>();
    for (const tx of targetTxs) {
      const eff = getEffectiveExpenseCents(tx);
      if (eff !== 0) {
        dayTotals.set(tx.date, (dayTotals.get(tx.date) ?? 0) + eff);
      }
    }
    let peakDay: { date: string; cents: number } | null = null;
    let frugalDayCount = 0;
    for (const [d, cents] of dayTotals.entries()) {
      if (cents > 0 && (!peakDay || cents > peakDay.cents)) {
        peakDay = { date: d, cents };
      }
      if (cents <= 3000) frugalDayCount += 1;
    }

    // 年度最值装备 Top 3（在役且日均最低）
    const topValueGears = gearItems
      .filter((g) => g.status === 'active')
      .map((g) => ({ item: g, m: computeGearMetrics(g) }))
      .filter((x) => x.m.costPerDayCents !== null && x.m.usedDays >= 7)
      .sort((a, b) => (a.m.costPerDayCents ?? Infinity) - (b.m.costPerDayCents ?? Infinity))
      .slice(0, 3);

    // 年度饮品与咖啡因实证
    const yearDrinks = drinkLogs.filter((d) =>
      isAnnual ? d.date.startsWith(yearStr) : d.date.startsWith(month)
    );
    const totalCaffeineMg = yearDrinks.reduce((s, d) => s + d.caffeineMg, 0);
    const totalDrinkSpendCents = yearDrinks.reduce((s, d) => s + d.priceCents, 0);
    const drinkDayMg = new Map<string, number>();
    for (const d of yearDrinks) {
      drinkDayMg.set(d.date, (drinkDayMg.get(d.date) ?? 0) + d.caffeineMg);
    }
    let peakCaffeineDay: { date: string; mg: number } | null = null;
    for (const [d, mg] of drinkDayMg.entries()) {
      if (mg > 0 && (!peakCaffeineDay || mg > peakCaffeineDay.mg)) {
        peakCaffeineDay = { date: d, mg };
      }
    }

    // 年度报销战绩与最长等待天数
    const todayStr = getLocalDateString();
    const txById = new Map(allTransactions.map((t) => [t.id, t]));
    const yearReimburseAll = targetTxs.filter(isReimbursableExpense);
    const settledReimburse = yearReimburseAll.filter((t) => t.reimburseStatus === 'reimbursed');
    const settledReimburseCents = settledReimburse.reduce((s, t) => s + t.amountCents, 0);
    let maxWaitDays = 0;
    for (const r of yearReimburseAll) {
      const settledTx = r.reimburseTxId ? txById.get(r.reimburseTxId) : undefined;
      const endDate =
        r.reimburseStatus === 'reimbursed'
          ? (settledTx?.date ?? getLocalDateString(new Date(r.updatedAt)))
          : todayStr;
      const wait = Math.max(0, daysBetween(r.date, endDate));
      if (wait > maxWaitDays) maxWaitDays = wait;
    }

    // 冷静心愿单拔草（年度 / 累计）
    const yearDroppedWishes = wishlistItems.filter(
      (w) => w.status === 'dropped' && (!isAnnual || (w.decidedDate ?? w.startDate).startsWith(yearStr))
    );
    const yearSavedByDropCents = yearDroppedWishes.reduce((s, w) => s + w.estimatedPriceCents, 0);

    // 睡眠与夜间心率生理档案（年度 / 当月）
    const periodSleeps = sleepRecords.filter((s) =>
      isAnnual ? s.date.startsWith(yearStr) : s.date.startsWith(month)
    );
    const avgSleepMin =
      periodSleeps.length > 0
        ? Math.round(periodSleeps.reduce((sum, s) => sum + s.totalSleepMinutes, 0) / periodSleeps.length)
        : null;
    const avgDeepPct =
      periodSleeps.length > 0
        ? Math.round(periodSleeps.reduce((sum, s) => sum + s.deepPct, 0) / periodSleeps.length)
        : null;
    const hrBase = computePersonalHrBaseline(periodSleeps);

    const totalTxCount =
      summary.expenseParentCategories.reduce((s, c) => s + c.count, 0) +
      summary.incomeParentCategories.reduce((s, c) => s + c.count, 0);

    let verdictTag: 'Strong Accept' | 'Minor Revision' | 'Major Revision' = 'Minor Revision';
    let verdictDesc = '收支基本平衡，建议对非刚需类目做小幅微调。';
    if (savingsRate !== null && savingsRate >= 30 && (funCat?.piePercent ?? 0) < 35) {
      verdictTag = 'Strong Accept';
      verdictDesc = isAnnual
        ? '年度储蓄率优异、资产结构稳健，建议评为年度 Oral Presentation（Best Paper Candidate）。'
        : '储蓄率表现优异，消费结构稳健，建议直接录用（Oral Presentation）。';
    } else if (summary.balanceCents < 0 || (funCat?.piePercent ?? 0) >= 45) {
      verdictTag = 'Major Revision';
      verdictDesc = isAnnual
        ? '年度赤字或享乐类支出占比偏高，请作者在下一年提交详尽预算 Rebuttal。'
        : '本周期赤字或娱乐消费占比偏高，请作者在下周期提交 Rebuttal 控预算。';
    }

    const keywords = [
      ...summary.expenseParentCategories.slice(0, 3).map((c) => c.name),
      ...tagStats.slice(0, 2).map((t) => `#${t.tag}`)
    ];
    if (keywords.length === 0) keywords.push('Personal Finance', 'Local-First Ledger');

    return {
      isAnnual,
      summary,
      merchantStats,
      gearOverview,
      wishOverview,
      tagStats,
      savingsRate,
      topParent,
      funCat,
      drinkCat,
      infraCents,
      pendingReimburseCount: pendingReimburse.length,
      pendingReimburseCents,
      peakMonth,
      peakDay,
      frugalDayCount,
      topValueGears,
      yearDrinkCount: yearDrinks.length,
      totalCaffeineMg: Math.round(totalCaffeineMg),
      totalDrinkSpendCents,
      peakCaffeineDay,
      settledReimburseCount: settledReimburse.length,
      settledReimburseCents,
      maxWaitDays,
      yearDroppedCount: yearDroppedWishes.length,
      yearSavedByDropCents,
      sleepCount: periodSleeps.length,
      avgSleepMin,
      avgDeepPct,
      baselineMinHr: hrBase.baselineMinHr,
      totalTxCount,
      verdictTag,
      verdictDesc,
      keywords
    };
  }, [reportMode, periodTransactions, allTransactions, yearStr, month, categories, accounts, merchantAliasRules, gearItems, drinkLogs, wishlistItems, sleepRecords]);

  if (!isOpen) return null;

  const periodTitle = report.isAnnual ? `${yearStr}年度` : formatMonthLabel(month);
  const enPeriod = report.isAnnual ? yearStr : month;
  const fmt = (cents: number, opts?: { showSign?: boolean; compact?: boolean }) =>
    maskAmount(formatMoney(cents, opts), maskForShare);

  const buildAnnualExtraSections = () => {
    if (!report.isAnnual) return [];
    const sections: Array<{ title: string; items: string[] }> = [];

    // Section 3: 消费峰值 & 标签事件
    const sec1Items: string[] = [];
    if (report.peakMonth.expenseCents > 0) {
      sec1Items.push(`年度消费最高月：${report.peakMonth.label}（净支出 ${fmt(report.peakMonth.expenseCents)}）`);
    }
    if (report.peakDay) {
      sec1Items.push(`单日最高消费峰值：${report.peakDay.date}（${fmt(report.peakDay.cents)}）`);
    }
    if (report.tagStats.length > 0) {
      const topTags = report.tagStats
        .slice(0, 3)
        .map((t) => `#${t.tag} ${fmt(t.netExpenseCents)}`)
        .join('；');
      sec1Items.push(`年度专项事件 Top：${topTags}`);
    }
    if (sec1Items.length > 0) {
      sections.push({ title: '3. Expenditure Peaks & Event Cohorts', items: sec1Items });
    }

    // Section 4: 装备折旧 & 冷静拔草
    const sec2Items: string[] = [];
    if (report.topValueGears.length > 0) {
      const gText = report.topValueGears
        .map(
          (g) =>
            `${g.item.name}（持有 ${g.m.usedDays} 天 · 日均 ${fmt(g.m.costPerDayCents ?? 0)}/天）`
        )
        .join('；');
      sec2Items.push(`年度最值在役装备 Top：${gText}`);
    }
    if (report.wishOverview.droppedCount > 0 || report.wishOverview.coolingCount > 0) {
      sec2Items.push(
        `冷静心愿单战绩：累计成功拔草 ${report.wishOverview.droppedCount} 件，理智省下 ${fmt(
          report.wishOverview.savedByDroppingCents
        )}（当前另有 ${report.wishOverview.coolingCount} 件冷静中）`
      );
    }
    if (sec2Items.length > 0) {
      sections.push({ title: '4. Durable Gear Depreciation & Impulse Control', items: sec2Items });
    }

    // Section 5: 咖啡因 & 课题组报销战绩
    const sec3Items: string[] = [];
    if (report.yearDrinkCount > 0) {
      const cokeEquiv = Math.round(report.totalCaffeineMg / 50);
      const americanoEquiv = Math.round(report.totalCaffeineMg / 180);
      sec3Items.push(
        `饮品与咖啡因：共记录 ${report.yearDrinkCount} 杯，累计摄入 ${report.totalCaffeineMg} mg 咖啡因（≈ ${cokeEquiv} 瓶 500ml 无糖可乐 ≈ ${americanoEquiv} 杯瑞幸冰美式）`
      );
      if (report.peakCaffeineDay) {
        sec3Items.push(`年度最猛赶 DDL 日：${report.peakCaffeineDay.date} 单日摄入 ${report.peakCaffeineDay.mg} mg`);
      }
    }
    if (report.sleepCount > 0 && report.avgSleepMin !== null && report.avgDeepPct !== null) {
      sec3Items.push(
        `睡眠与心率生理档案（n = ${report.sleepCount} 晚）：平均夜间睡眠 ${formatSleepDuration(
          report.avgSleepMin
        )}，平均深睡占比 ${report.avgDeepPct}%${
          report.baselineMinHr !== null ? `，夜间静息心率基线 ${report.baselineMinHr} bpm` : ''
        }`
      );
    }
    if (report.settledReimburseCount > 0 || report.pendingReimburseCount > 0) {
      sec3Items.push(
        `课题组报销战绩：本年已核销 ${report.settledReimburseCount} 笔（${fmt(
          report.settledReimburseCents
        )}），当前待报销 ${report.pendingReimburseCount} 笔（${fmt(
          report.pendingReimburseCents
        )}），最长等待纪录 ${report.maxWaitDays} 天`
      );
    }
    if (sec3Items.length > 0) {
      sections.push({ title: '5. Caffeine, Sleep Physiology & Lab Audit', items: sec3Items });
    }

    return sections;
  };

  const annualSections = buildAnnualExtraSections();

  const handleExportPng = () => {
    const abstractParts = [
      `本报告基于本地不可篡改双层流水账本（n = ${report.totalTxCount} 笔有效样本），对 ${periodTitle} 的个人现金流与生活量化数据进行了实证评估。结果表明，本周期共录得净支出 ${fmt(report.summary.netExpenseCents)}、净收入 ${fmt(report.summary.netIncomeCents)}，实现净结余 ${fmt(report.summary.balanceCents, { showSign: true })}${report.savingsRate !== null ? `（综合储蓄率 ${report.savingsRate}%）` : ''}。`
    ];
    if (report.topParent) {
      abstractParts.push(`主要开销集中在「${report.topParent.name}」（占比 ${report.topParent.piePercent}%）。`);
    }
    if (report.merchantStats.length > 0) {
      const topM = report.merchantStats
        .slice(0, 3)
        .map((m) => `${m.merchant}(${fmt(m.netExpenseCents)})`)
        .join('、');
      abstractParts.push(`高频消费商户 Top 3 为：${topM}。`);
    }
    if (report.drinkCat && report.drinkCat.count > 0) {
      abstractParts.push(`本周期累计补充续命饮品 ${report.drinkCat.count} 次（${fmt(report.drinkCat.netCents)}）。`);
    }
    if (report.pendingReimburseCount > 0) {
      abstractParts.push(`另有 ${report.pendingReimburseCount} 笔课题组/工作垫付（${fmt(report.pendingReimburseCents)}）尚在报销队列中。`);
    }

    const table1Rows: Array<{ label: string; value: string; highlight?: boolean }> = [
      { label: '净支出 / Net Expenditure', value: fmt(report.summary.netExpenseCents) },
      { label: '净收入 / Net Income', value: fmt(report.summary.netIncomeCents), highlight: true },
      { label: '综合储蓄率 / Savings Rate', value: report.savingsRate !== null ? `${report.savingsRate}%` : 'N/A' },
      { label: '科研基建 (软件/学习/通讯)', value: fmt(Math.max(0, report.infraCents)) }
    ];
    if (report.gearOverview.activeCount > 0) {
      table1Rows.push({
        label: `在役装备折旧 (${report.gearOverview.activeCount} 件)`,
        value: `${fmt(report.gearOverview.activeDailyCostCents)}/天`
      });
    }
    if (report.isAnnual && report.wishOverview.savedByDroppingCents > 0) {
      table1Rows.push({
        label: `冷静心愿拔草省下 (${report.wishOverview.droppedCount} 件)`,
        value: fmt(report.wishOverview.savedByDroppingCents),
        highlight: true
      });
    }

    const table2Rows = report.summary.expenseParentCategories.slice(0, 6).map((cat) => ({
      name: cat.name,
      count: cat.count,
      value: fmt(cat.netCents),
      share: cat.netCents > 0 ? `${cat.piePercent.toFixed(1)}%` : '—'
    }));

    exportPaperReportPng(
      {
        yearStr,
        enPeriod,
        periodTitle,
        customMasthead: report.isAnnual
          ? 'ANNUAL REVIEW OF PERSONAL SURVIVAL & CASH FLOW'
          : 'QINGJI TRANS. ON PERSONAL FINANCE',
        customEnTitle: report.isAnnual
          ? `A Comprehensive Empirical Whitepaper on Personal Survival in ${yearStr}`
          : `An Empirical Analysis of Personal Cash Flow in ${enPeriod}`,
        abstractText: abstractParts.join(''),
        table1Rows,
        table2Rows,
        extraSections: annualSections,
        keywords: report.keywords,
        verdictTag: report.verdictTag,
        verdictDesc: report.verdictDesc
      },
      report.isAnnual ? `qingji_annual_whitepaper_${yearStr}.png` : `qingji_paper_report_${enPeriod}.png`
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center pt-8 px-3 pb-3"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl overflow-hidden shadow-2xl max-h-[88dvh] flex flex-col animate-sheet-up"
      >
        {/* 顶部工具条（月度快报 / 年度白皮书切换 + 保存高清图 + 脱敏开关） */}
        <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 truncate">
              <FileText className="w-4 h-4 text-emerald-500 shrink-0" />
              {report.isAnnual ? `${yearStr} 年度生存白皮书` : '论文风财务快报'}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleExportPng}
                className="px-2.5 py-1 rounded-lg bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 active:scale-95 transition"
              >
                <Download className="w-3.5 h-3.5" />
                保存高清图
              </button>
              <button
                type="button"
                onClick={() => setMaskForShare((v) => !v)}
                className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-semibold flex items-center gap-1"
              >
                {maskForShare ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                {maskForShare ? '显额' : '脱敏'}
              </button>
              <button type="button" onClick={onClose} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl text-[11px] font-bold gap-1">
            <button
              type="button"
              onClick={() => setReportMode('monthly')}
              className={`py-1.5 rounded-lg transition ${
                reportMode === 'monthly'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              月度快报 ({month})
            </button>
            <button
              type="button"
              onClick={() => setReportMode('annual')}
              className={`py-1.5 rounded-lg transition ${
                reportMode === 'annual'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              年度白皮书 ({yearStr} Wrapped)
            </button>
          </div>
        </div>

        {/* 论文正文排版区（模仿顶刊黑白极简学术排版 + booktabs 三线表） */}
        <div className="flex-1 overflow-y-auto px-5 py-5 bg-[#FCFCFB] dark:bg-[#121215] text-slate-900 dark:text-slate-100 space-y-4">
          {/* 期刊眉题 */}
          <div className="flex items-center justify-between text-[9px] tracking-[0.12em] uppercase text-slate-400 border-b border-slate-200 dark:border-slate-800 pb-2 font-mono">
            <span>
              {report.isAnnual
                ? 'ANNUAL REVIEW OF PERSONAL SURVIVAL'
                : 'QINGJI TRANS. ON PERSONAL FINANCE'}
            </span>
            <span>VOL. {yearStr} · LOCAL</span>
          </div>

          {/* 论文标题与作者 */}
          <div className="text-center space-y-1.5 pt-1">
            <h2
              className="text-[16px] leading-snug font-extrabold text-slate-900 dark:text-white tracking-tight"
              style={{ fontFamily: 'Georgia, "Noto Serif SC", "Songti SC", serif' }}
            >
              {report.isAnnual
                ? `A Comprehensive Empirical Whitepaper on Personal Survival in ${yearStr}`
                : `An Empirical Analysis of Personal Cash Flow in ${enPeriod}`}
            </h2>
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              {report.isAnnual
                ? `${yearStr} 年度个人生存与现金流实证白皮书`
                : `${periodTitle}个人财务实证分析报告`}
            </div>
            <div className="text-[11px] text-slate-400 pt-0.5">
              Principal Investigator (Self) · Local IndexedDB Research Lab
            </div>
          </div>

          {/* Abstract */}
          <div className="space-y-1.5 pt-1">
            <div
              className="text-xs font-extrabold uppercase tracking-widest text-slate-900 dark:text-white text-center"
              style={{ fontFamily: 'Georgia, serif' }}
            >
              Abstract
            </div>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 text-justify">
              本报告基于本地不可篡改双层流水账本（n = {report.totalTxCount} 笔有效样本），对{' '}
              <strong>{periodTitle}</strong> 的个人现金流与生活量化数据进行了定量评估。实验结果表明，本周期共录得净支出{' '}
              <strong className="text-slate-900 dark:text-white">{fmt(report.summary.netExpenseCents)}</strong>
              、净收入{' '}
              <strong className="text-slate-900 dark:text-white">{fmt(report.summary.netIncomeCents)}</strong>
              ，实现净结余{' '}
              <strong className="text-slate-900 dark:text-white">
                {fmt(report.summary.balanceCents, { showSign: true })}
              </strong>
              {report.savingsRate !== null ? `（综合储蓄率 ${report.savingsRate}%）` : ''}。
              {report.topParent && (
                <>
                  主要开销集中在「{report.topParent.name}」（占比 {report.topParent.piePercent}%）。
                </>
              )}
              {report.merchantStats.length > 0 && (
                <>
                  高频消费商户 Top 3 为{' '}
                  {report.merchantStats
                    .slice(0, 3)
                    .map((m) => `${m.merchant}（${fmt(m.netExpenseCents)}）`)
                    .join('、')}
                  。
                </>
              )}
              {report.drinkCat && report.drinkCat.count > 0 && (
                <>本周期累计补充续命饮品 {report.drinkCat.count} 次（{fmt(report.drinkCat.netCents)}）。</>
              )}
              {report.pendingReimburseCount > 0 && (
                <>
                  另有 {report.pendingReimburseCount} 笔课题组/工作垫付（{fmt(report.pendingReimburseCents)}）尚在报销队列中。
                </>
              )}
            </p>
          </div>

          {/* Table 1: 经典学术三线表 (LaTeX booktabs) */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200 text-center">
              Table 1 | Key Financial Metrics ({enPeriod})
            </div>
            <table className="sci-table text-xs">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                  <th className="py-1.5 text-left font-bold">Indicator</th>
                  <th className="py-1.5 text-right font-bold">Observed Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                <tr>
                  <td className="py-1.5 text-slate-600 dark:text-slate-300">净支出 / Net Expenditure</td>
                  <td className="py-1.5 text-right font-bold">{fmt(report.summary.netExpenseCents)}</td>
                </tr>
                <tr>
                  <td className="py-1.5 text-slate-600 dark:text-slate-300">净收入 / Net Income</td>
                  <td className="py-1.5 text-right font-bold text-[#00A087] dark:text-[#19B89D]">
                    {fmt(report.summary.netIncomeCents)}
                  </td>
                </tr>
                <tr>
                  <td className="py-1.5 text-slate-600 dark:text-slate-300">综合储蓄率 / Savings Rate</td>
                  <td className="py-1.5 text-right font-bold">
                    {report.savingsRate !== null ? `${report.savingsRate}%` : 'N/A'}
                  </td>
                </tr>
                <tr>
                  <td className="py-1.5 text-slate-600 dark:text-slate-300">科研基建 (软件/学习/通讯)</td>
                  <td className="py-1.5 text-right font-bold">{fmt(Math.max(0, report.infraCents))}</td>
                </tr>
                {report.gearOverview.activeCount > 0 && (
                  <tr>
                    <td className="py-1.5 text-slate-600 dark:text-slate-300">
                      在役装备折旧 ({report.gearOverview.activeCount} 件)
                    </td>
                    <td className="py-1.5 text-right font-bold">
                      {fmt(report.gearOverview.activeDailyCostCents)}/天
                    </td>
                  </tr>
                )}
                {report.isAnnual && report.wishOverview.savedByDroppingCents > 0 && (
                  <tr>
                    <td className="py-1.5 text-slate-600 dark:text-slate-300">
                      冷静心愿拔草省下 ({report.wishOverview.droppedCount} 件)
                    </td>
                    <td className="py-1.5 text-right font-bold text-[#00A087] dark:text-[#19B89D]">
                      {fmt(report.wishOverview.savedByDroppingCents)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Table 2: 前 6 支出大类分布 (NPG 配色微条) */}
          {report.summary.expenseParentCategories.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200 text-center">
                Table 2 | Expenditure Structure by Category ({enPeriod})
              </div>
              <table className="sci-table text-[11px]">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-mono">
                    <th className="py-1.5 text-left font-bold">Category</th>
                    <th className="py-1.5 px-1 text-center font-bold w-8">n</th>
                    <th className="py-1.5 px-1 text-right font-bold">Net</th>
                    <th className="py-1.5 pl-1.5 text-right font-bold w-14">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800">
                  {report.summary.expenseParentCategories.slice(0, 6).map((cat, idx) => (
                    <tr key={cat.categoryId}>
                      <td className="py-1.5 pr-1">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-[1.5px] shrink-0"
                            style={{ backgroundColor: NPG_PALETTE_LIGHT[idx % NPG_PALETTE_LIGHT.length] }}
                          />
                          <span className="font-semibold text-slate-700 dark:text-slate-200">{cat.name}</span>
                        </span>
                      </td>
                      <td className="py-1.5 px-1 text-center text-slate-500">{cat.count}</td>
                      <td className="py-1.5 px-1 text-right font-bold">{fmt(cat.netCents)}</td>
                      <td className="py-1.5 pl-1.5 text-right text-slate-600 dark:text-slate-300">
                        {cat.netCents > 0 ? `${cat.piePercent.toFixed(1)}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* 年度白皮书跨模块实证章节 */}
          {annualSections.map((sec) => (
            <div key={sec.title} className="space-y-1.5 pt-1">
              <div className="text-[11px] font-extrabold text-slate-800 dark:text-slate-100 border-b border-slate-200 dark:border-slate-800 pb-1 font-mono">
                {sec.title}
              </div>
              <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {sec.items.map((line, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <span className="text-slate-400 shrink-0">•</span>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}

          {/* Keywords */}
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-bold italic text-slate-700 dark:text-slate-200 mr-1.5">Keywords:</span>
            {report.keywords.join('; ')}
          </div>

          {/* Peer Review Verdict */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-slate-400 font-mono">
                Peer Review Decision
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">{report.verdictDesc}</div>
            </div>
            <span
              className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-extrabold font-mono ${
                report.verdictTag === 'Strong Accept'
                  ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                  : report.verdictTag === 'Minor Revision'
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                    : 'bg-rose-50 dark:bg-rose-950 text-rose-600 dark:text-rose-300'
              }`}
            >
              {report.verdictTag}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
