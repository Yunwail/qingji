import { useMemo, useState } from 'react';
import { Download, Eye, EyeOff, FileText, X } from 'lucide-react';
import type { Category, GearItem, Transaction } from '../../types';
import { computePeriodSummary, computeTagSummaries, getEffectiveExpenseCents } from '../../services/statsService';
import { computeGearOverview } from '../../services/gearService';
import { isPendingReimbursement } from '../../services/reimburseService';
import { formatMonthLabel } from '../../utils/date';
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
  gearItems
}: PaperReportModalProps) {
  useModalBackHandler(isOpen, onClose, 'paper_report');
  const [maskForShare, setMaskForShare] = useState(initialHideAmounts);

  const report = useMemo(() => {
    const summary = computePeriodSummary(periodTransactions, categories);
    const gearOverview = computeGearOverview(gearItems);
    const tagStats = computeTagSummaries(periodTransactions);

    const savingsRate =
      summary.netIncomeCents > 0
        ? Math.round((summary.balanceCents / summary.netIncomeCents) * 100)
        : null;

    const topParent = summary.expenseParentCategories[0];
    const funCat = summary.expenseParentCategories.find((c) => c.categoryId === 'cat_p_fun');
    const drinkCat = summary.expenseCategories.find((c) => c.categoryId === 'cat_s_fun_drink');
    const infraCents = periodTransactions
      .filter((t) =>
        t.categoryId === 'cat_s_fixed_software' ||
        t.categoryId === 'cat_s_other_study' ||
        t.categoryId === 'cat_s_fixed_telecom'
      )
      .reduce((s, t) => s + getEffectiveExpenseCents(t), 0);

    const pendingReimburse = allTransactions.filter(isPendingReimbursement);
    const pendingReimburseCents = pendingReimburse.reduce((s, t) => s + t.amountCents, 0);

    const totalTxCount = summary.expenseParentCategories.reduce((s, c) => s + c.count, 0) +
      summary.incomeParentCategories.reduce((s, c) => s + c.count, 0);

    let verdictTag: 'Strong Accept' | 'Minor Revision' | 'Major Revision' = 'Minor Revision';
    let verdictDesc = '收支基本平衡，建议对非刚需类目做小幅微调。';
    if (savingsRate !== null && savingsRate >= 30 && (funCat?.piePercent ?? 0) < 35) {
      verdictTag = 'Strong Accept';
      verdictDesc = '储蓄率表现优异，消费结构稳健，建议直接录用（Oral Presentation）。';
    } else if (summary.balanceCents < 0 || (funCat?.piePercent ?? 0) >= 45) {
      verdictTag = 'Major Revision';
      verdictDesc = '本周期赤字或娱乐消费占比偏高，请作者在下周期提交 Rebuttal 控预算。';
    }

    const keywords = [
      ...summary.expenseParentCategories.slice(0, 3).map((c) => c.name),
      ...tagStats.slice(0, 2).map((t) => `#${t.tag}`)
    ];
    if (keywords.length === 0) keywords.push('Personal Finance', 'Local-First Ledger');

    return {
      summary,
      gearOverview,
      savingsRate,
      topParent,
      funCat,
      drinkCat,
      infraCents,
      pendingReimburseCount: pendingReimburse.length,
      pendingReimburseCents,
      totalTxCount,
      verdictTag,
      verdictDesc,
      keywords
    };
  }, [periodTransactions, allTransactions, categories, gearItems]);

  if (!isOpen) return null;

  const yearStr = month.slice(0, 4);
  const periodTitle = scope === 'month' ? formatMonthLabel(month) : `${yearStr}年度`;
  const enPeriod = scope === 'month' ? month : yearStr;
  const fmt = (cents: number, opts?: { showSign?: boolean; compact?: boolean }) =>
    maskAmount(formatMoney(cents, opts), maskForShare);

  const handleExportPng = () => {
    const abstractParts = [
      `本报告基于本地不可篡改双层流水账本（n = ${report.totalTxCount} 笔有效样本），对 ${periodTitle} 的个人现金流进行了定量评估。实验结果表明，本周期共录得净支出 ${fmt(report.summary.netExpenseCents)}、净收入 ${fmt(report.summary.netIncomeCents)}，实现净结余 ${fmt(report.summary.balanceCents, { showSign: true })}${report.savingsRate !== null ? `（综合储蓄率 ${report.savingsRate}%）` : ''}。`
    ];
    if (report.topParent) {
      abstractParts.push(`主要开销集中在「${report.topParent.name}」（占比 ${report.topParent.piePercent}%）。`);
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
        abstractText: abstractParts.join(''),
        table1Rows,
        table2Rows,
        keywords: report.keywords,
        verdictTag: report.verdictTag,
        verdictDesc: report.verdictDesc
      },
      `qingji_paper_report_${enPeriod}.png`
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center pt-10 px-3 pb-3"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl overflow-hidden shadow-2xl max-h-[86dvh] flex flex-col animate-sheet-up"
      >
        {/* 顶部工具条（截图隐私脱敏开关） */}
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-300">
            <FileText className="w-4 h-4 text-emerald-500" />
            论文风财务月报（适合直接截图留档）
          </div>
          <div className="flex items-center gap-1">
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
            <button type="button" onClick={onClose} className="p-1.5 text-slate-400">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 论文正文排版区（模仿顶刊黑白极简学术排版 + booktabs 三线表） */}
        <div className="flex-1 overflow-y-auto px-5 py-5 bg-[#FCFCFB] dark:bg-[#121215] text-slate-900 dark:text-slate-100 space-y-4">
          {/* 期刊眉题 */}
          <div className="flex items-center justify-between text-[9px] tracking-[0.14em] uppercase text-slate-400 border-b border-slate-200 dark:border-slate-800 pb-2 font-mono">
            <span>QINGJI TRANS. ON PERSONAL FINANCE</span>
            <span>VOL. {yearStr} · LOCAL</span>
          </div>

          {/* 论文标题与作者 */}
          <div className="text-center space-y-1.5 pt-1">
            <h2
              className="text-[17px] leading-snug font-extrabold text-slate-900 dark:text-white tracking-tight"
              style={{ fontFamily: 'Georgia, "Noto Serif SC", "Songti SC", serif' }}
            >
              An Empirical Analysis of Personal Cash Flow in {enPeriod}
            </h2>
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              {periodTitle}个人财务实证分析报告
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
              <strong>{periodTitle}</strong> 的个人现金流进行了定量评估。实验结果表明，本周期共录得净支出{' '}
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
              </tbody>
            </table>
          </div>

          {/* Table 2: 前 5 支出大类分布 (NPG 配色微条) */}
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
