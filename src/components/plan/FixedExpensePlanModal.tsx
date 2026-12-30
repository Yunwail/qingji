import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, PauseCircle, PlayCircle, Plus, ReceiptText, Trash2, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type { FixedExpensePlan, FixedPlanCycle } from '../../types';
import {
  computeFixedPlanSummary,
  CYCLE_LABELS,
  deleteFixedPlan,
  FIXED_PLAN_TEMPLATES,
  getFixedPlanDueStatus,
  isPlanRecordedInCurrentPeriod,
  normalizePlanAmounts,
  recordTransactionFromFixedPlan,
  saveFixedPlan,
  toggleFixedPlanActive
} from '../../services/fixedPlanService';
import { buildCategoryTree, formatCategoryDisplayName } from '../../services/catalogService';
import { getLocalDateString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { MoneyDisplay } from '../common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../common/PrivacyEyeButton';

interface FixedExpensePlanModalProps {
  isOpen: boolean;
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onClose: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function FixedExpensePlanModal({
  isOpen,
  hideAmounts,
  onToggleHideAmounts,
  onClose,
  onToast
}: FixedExpensePlanModalProps) {
  const rawPlans = useLiveQuery(() => db.fixedPlans.toArray(), []) ?? [];
  const todayStr = getLocalDateString();
  const plans = useMemo(() => {
    const rank = (plan: FixedExpensePlan): number => {
      const s = getFixedPlanDueStatus(plan, todayStr).status;
      if (s === 'overdue') return 0;
      if (s === 'due_soon') return 1;
      if (s === 'pending') return 2;
      if (s === 'recorded') return 3;
      return 4; // inactive
    };
    return [...rawPlans].sort((a, b) => rank(a) - rank(b) || b.createdAt - a.createdAt);
  }, [rawPlans, todayStr]);
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const activeAccounts = accounts.filter((a) => !a.isArchived);

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const expenseCatTree = useMemo(() => buildCategoryTree(categories, 'expense'), [categories]);
  const summary = useMemo(() => computeFixedPlanSummary(plans), [plans]);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [name, setName] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [cycle, setCycle] = useState<FixedPlanCycle>('monthly');
  const [categoryId, setCategoryId] = useState('cat_s_fixed_software');
  const [accountId, setAccountId] = useState('');
  const [dueMonthStr, setDueMonthStr] = useState('');
  const [dueDayStr, setDueDayStr] = useState('');
  const [merchant, setMerchant] = useState('');
  const [note, setNote] = useState('');

  // 一键入账轻量确认抽屉状态
  const [recordingPlan, setRecordingPlan] = useState<FixedExpensePlan | null>(null);
  const [recAmountStr, setRecAmountStr] = useState('');
  const [recDate, setRecDate] = useState(todayStr);
  const [recAccountId, setRecAccountId] = useState('');
  const [recMerchant, setRecMerchant] = useState('');
  const [recNote, setRecNote] = useState('');
  const [recSubmitting, setRecSubmitting] = useState(false);

  useModalBackHandler(
    isOpen,
    () => {
      if (recordingPlan) setRecordingPlan(null);
      else if (showForm) setShowForm(false);
      else onClose();
    },
    'fixed_plans'
  );

  useEffect(() => {
    if (!accountId && activeAccounts.length > 0) {
      setAccountId(activeAccounts[0].id);
    }
  }, [activeAccounts, accountId]);

  if (!isOpen) return null;

  const openEditor = (plan?: FixedExpensePlan) => {
    if (plan) {
      setEditingId(plan.id);
      setName(plan.name);
      setAmountStr(centsToYuanString(plan.amountCents));
      setCycle(plan.cycle);
      setCategoryId(plan.categoryId);
      setAccountId(plan.accountId ?? activeAccounts[0]?.id ?? '');
      setDueMonthStr(plan.dueMonth ? String(plan.dueMonth) : '');
      setDueDayStr(plan.dueDay ? String(plan.dueDay) : '');
      setMerchant(plan.merchant ?? '');
      setNote(plan.note);
    } else {
      setEditingId(undefined);
      setName('');
      setAmountStr('');
      setCycle('monthly');
      setCategoryId('cat_s_fixed_software');
      setAccountId(activeAccounts[0]?.id ?? '');
      setDueMonthStr('');
      setDueDayStr('');
      setMerchant('');
      setNote('');
    }
    setShowForm(true);
  };

  const applyTemplate = (tpl: (typeof FIXED_PLAN_TEMPLATES)[number]) => {
    setEditingId(undefined);
    setName(tpl.name);
    setAmountStr(tpl.placeholderYuan);
    setCycle(tpl.cycle);
    setCategoryId(tpl.categoryId);
    setAccountId(activeAccounts[0]?.id ?? '');
    setDueMonthStr('');
    setDueDayStr('');
    setMerchant('');
    setNote('');
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const amountCents = parseAmountToCents(amountStr);
      await saveFixedPlan({
        id: editingId,
        name,
        amountCents,
        cycle,
        categoryId,
        accountId: accountId || undefined,
        dueMonth: dueMonthStr ? Number(dueMonthStr) : undefined,
        dueDay: dueDayStr ? Number(dueDayStr) : undefined,
        merchant,
        note
      });
      onToast(editingId ? '固定支出规划已更新' : '已加入固定支出前置规划', 'success');
      setShowForm(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    }
  };

  const openQuickRecordDrawer = (plan: FixedExpensePlan) => {
    const fallbackAcc = activeAccounts[0]?.id;
    if (!plan.accountId && !fallbackAcc) {
      onToast('请先创建至少一个可用账户', 'error');
      return;
    }
    setRecordingPlan(plan);
    setRecAmountStr(centsToYuanString(plan.amountCents));
    setRecDate(todayStr);
    setRecAccountId(plan.accountId || fallbackAcc || '');
    setRecMerchant(plan.merchant ?? '');
    setRecNote(`${plan.name}${plan.note ? ` · ${plan.note}` : ''}`);
  };

  const handleConfirmQuickRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recordingPlan) return;
    const fallbackAcc = activeAccounts[0]?.id;
    if (!recAccountId && !fallbackAcc) {
      onToast('请先选择扣款账户', 'error');
      return;
    }
    setRecSubmitting(true);
    try {
      const amountCents = parseAmountToCents(recAmountStr);
      await recordTransactionFromFixedPlan(recordingPlan, fallbackAcc || recAccountId, {
        amountCents,
        date: recDate,
        accountId: recAccountId || fallbackAcc,
        merchant: recMerchant,
        note: recNote
      });
      onToast(`已成功记账：${recordingPlan.name} ${formatMoney(amountCents)}`, 'success');
      setRecordingPlan(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '记账失败', 'error');
    } finally {
      setRecSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50 dark:bg-slate-950 app-viewport">
      {/* 顶部栏 */}
      <div className="safe-pt bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onClose}
          className="w-9 h-9 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300"
          aria-label="关闭"
        >
          <X className="w-5 h-5" />
        </button>
        <div className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-1.5">
          <CalendarClock className="w-4 h-4 text-violet-500" />
          固定支出前置规划
        </div>
        <button
          type="button"
          onClick={() => openEditor()}
          className="px-2.5 py-1.5 rounded-xl bg-violet-50 dark:bg-violet-950 text-violet-600 dark:text-violet-300 text-xs font-bold flex items-center gap-1"
        >
          <Plus className="w-3.5 h-3.5" />
          新增项
        </button>
      </div>

      {/* 主体内容 */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* 极简通透白卡 · 月摊销 & 全年固定总额看板 */}
        <div className="hero-minimal rounded-[22px] p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-400">每月需前置预留（月摊销）</span>
                <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
              </div>
              <div className="text-[32px] leading-tight font-extrabold text-slate-900 dark:text-white mt-1.5 flex items-baseline">
                <MoneyDisplay cents={summary.monthlyReserveCents} hidden={hideAmounts} />
                {!hideAmounts && <span className="text-xs font-medium text-slate-400 ml-1">/ 月</span>}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[11px] text-slate-400">启用项</div>
              <div className="text-lg font-bold text-slate-900 dark:text-white">{summary.activeCount} 项</div>
            </div>
          </div>

          <div
            className={`grid gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-center ${
              summary.quarterlyCycleCents > 0 ? 'grid-cols-4' : 'grid-cols-3'
            }`}
          >
            <div>
              <div className="text-[10px] text-slate-400">全年固定总额</div>
              <div className="text-sm font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                {maskAmount(formatMoney(summary.yearlyTotalCents, { compact: true }), hideAmounts)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">按月付合计</div>
              <div className="text-sm font-bold text-slate-700 dark:text-slate-200 tabular-nums mt-0.5">
                {maskAmount(`${formatMoney(summary.monthlyCycleCents, { compact: true })}/月`, hideAmounts)}
              </div>
            </div>
            {summary.quarterlyCycleCents > 0 && (
              <div>
                <div className="text-[10px] text-slate-400">按季付合计</div>
                <div className="text-sm font-bold text-slate-700 dark:text-slate-200 tabular-nums mt-0.5">
                  {maskAmount(`${formatMoney(summary.quarterlyCycleCents, { compact: true })}/季`, hideAmounts)}
                </div>
              </div>
            )}
            <div>
              <div className="text-[10px] text-slate-400">按年付合计</div>
              <div className="text-sm font-bold text-slate-700 dark:text-slate-200 tabular-nums mt-0.5">
                {maskAmount(`${formatMoney(summary.yearlyCycleCents, { compact: true })}/年`, hideAmounts)}
              </div>
            </div>
          </div>
        </div>

        {/* 常见固定支出快捷模板 */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200/70 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center gap-2">
            <span className="w-1 h-4 rounded-full bg-violet-500 shrink-0" />
            <div className="text-sm font-extrabold text-slate-900 dark:text-white">快捷添加常用固定支出</div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {FIXED_PLAN_TEMPLATES.map((tpl) => (
              <button
                key={tpl.name}
                type="button"
                onClick={() => applyTemplate(tpl)}
                className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 active:scale-95 transition"
              >
                + {tpl.name}（{CYCLE_LABELS[tpl.cycle]}）
              </button>
            ))}
          </div>
        </div>

        {/* 固定支出规划清单 */}
        {plans.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-100 dark:border-slate-800 space-y-2">
            <CalendarClock className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
            <div className="text-sm font-medium text-slate-500">还没有录入固定支出规划</div>
            <p className="text-xs text-slate-400">
              把学费、健身房、话费、加速器等固定开支提前填好，系统会自动帮你算出每月应预留的摊销金额，也会同步给 AI 财务分析参考
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {plans.map((plan) => {
              const { monthlyCents, yearlyCents } = normalizePlanAmounts(plan);
              const catName = formatCategoryDisplayName(plan.categoryId, catMap);
              const accName = plan.accountId ? accMap.get(plan.accountId)?.name : undefined;
              const dueInfo = getFixedPlanDueStatus(plan, todayStr);
              return (
                <div
                  key={plan.id}
                  className={`bg-white dark:bg-slate-900 rounded-2xl p-4 border shadow-sm space-y-2.5 transition ${
                    !plan.isActive
                      ? 'border-slate-200 dark:border-slate-800 opacity-55'
                      : dueInfo.status === 'overdue' || dueInfo.status === 'due_soon'
                        ? 'border-amber-300/80 dark:border-amber-800/70'
                        : 'border-slate-100 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openEditor(plan)}
                      className="text-left flex-1 min-w-0"
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            plan.cycle === 'yearly'
                              ? 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300'
                              : plan.cycle === 'quarterly'
                                ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                          }`}
                        >
                          {CYCLE_LABELS[plan.cycle]}
                        </span>
                        <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {plan.name}
                        </span>
                        {!plan.isActive ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-400">
                            已暂停
                          </span>
                        ) : dueInfo.status === 'recorded' ? (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                            <CheckCircle2 className="w-3 h-3" />
                            本期已记
                          </span>
                        ) : dueInfo.status === 'overdue' ? (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                            已过账单日
                          </span>
                        ) : dueInfo.status === 'due_soon' ? (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                            {dueInfo.daysUntilDue === 0 ? '今日账单日' : `${dueInfo.daysUntilDue}天后账单日`}
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                            待入账
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-1">
                        {catName}
                        {plan.merchant ? ` · ${plan.merchant}` : ''}
                        {accName ? ` · ${accName}` : ''}
                        {plan.dueMonth
                          ? plan.cycle === 'quarterly'
                            ? ` · 每季第${((plan.dueMonth - 1) % 3) + 1}月`
                            : ` · ${plan.dueMonth}月缴费`
                          : ''}
                        {plan.dueDay ? ` · ${plan.dueDay}号扣款` : ''}
                      </div>
                    </button>

                    <div className="text-right shrink-0">
                      <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                        {maskAmount(formatMoney(plan.amountCents), hideAmounts)}
                        {!hideAmounts && (
                          <span className="text-[10px] font-normal text-slate-400">/{CYCLE_LABELS[plan.cycle].replace('每', '')}</span>
                        )}
                      </div>
                      <div className="text-[11px] text-violet-600 dark:text-violet-400 font-semibold tabular-nums mt-0.5">
                        {plan.cycle === 'monthly'
                          ? `全年 ${maskAmount(formatMoney(yearlyCents, { compact: true }), hideAmounts)}`
                          : `月摊 ${maskAmount(formatMoney(monthlyCents), hideAmounts)}`}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => openQuickRecordDrawer(plan)}
                      className={`px-2.5 py-1 rounded-lg font-bold flex items-center gap-1 active:scale-95 ${
                        dueInfo.status === 'recorded'
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
                          : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      <ReceiptText className="w-3.5 h-3.5" />
                      {dueInfo.status === 'recorded' ? '再记一笔' : '一键记一笔'}
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await toggleFixedPlanActive(plan.id);
                          onToast(plan.isActive ? '已暂停计入摊销' : '已恢复计入摊销', 'info');
                        }}
                        className="text-slate-500 hover:text-violet-600 flex items-center gap-1 text-[11px] font-semibold"
                      >
                        {plan.isActive ? (
                          <>
                            <PauseCircle className="w-3.5 h-3.5" />
                            暂停
                          </>
                        ) : (
                          <>
                            <PlayCircle className="w-3.5 h-3.5" />
                            启用
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`确认删除固定支出规划「${plan.name}」？`)) return;
                          await deleteFixedPlan(plan.id);
                          onToast('已删除规划项', 'info');
                        }}
                        className="p-1 text-slate-400 hover:text-rose-500"
                        aria-label="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 新增 / 编辑规划弹窗 */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[85dvh] overflow-y-auto space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">{editingId ? '编辑固定支出规划' : '新增固定支出规划'}</h3>
              <button type="button" onClick={() => setShowForm(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
              {(['monthly', 'quarterly', 'yearly'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setCycle(c);
                    if (c === 'quarterly' && dueMonthStr) {
                      const num = Number(dueMonthStr);
                      if (Number.isFinite(num) && num > 3) {
                        setDueMonthStr(String(((Math.floor(num) - 1) % 3) + 1));
                      }
                    }
                  }}
                  className={`py-2 rounded-lg transition ${
                    cycle === c ? 'bg-violet-600 text-white shadow-sm' : 'text-slate-500'
                  }`}
                >
                  {CYCLE_LABELS[c]}付
                </button>
              ))}
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-500">项目名称 *</label>
                <input
                  required
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：学费、健身房年卡、手机话费、加速器"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <div>
                <label className="text-xs text-slate-500">
                  {CYCLE_LABELS[cycle]}金额（元）*
                </label>
                <input
                  required
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  placeholder="0.00"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-base font-bold outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-500">归属分类</label>
                  <select
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {expenseCatTree.map((g) => (
                      <optgroup key={g.parent.id} label={g.parent.name}>
                        {(g.children.length > 0 ? g.children : [g.parent]).map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {g.parent.name} · {cat.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-slate-500">默认扣款账户</label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {accounts
                      .filter((a) => !a.isArchived || a.id === accountId)
                      .map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                          {acc.isArchived ? ' (已归档)' : ''}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {cycle === 'quarterly' && (
                  <div>
                    <label className="text-xs text-slate-500">季内扣款月份（选填）</label>
                    <select
                      value={dueMonthStr}
                      onChange={(e) => setDueMonthStr(e.target.value)}
                      className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    >
                      <option value="">不指定月份</option>
                      <option value="1">每季第 1 个月（1/4/7/10月）</option>
                      <option value="2">每季第 2 个月（2/5/8/11月）</option>
                      <option value="3">每季第 3 个月（3/6/9/12月）</option>
                    </select>
                  </div>
                )}
                {cycle === 'yearly' && (
                  <div>
                    <label className="text-xs text-slate-500">缴费月份（1~12，选填）</label>
                    <input
                      type="number"
                      min="1"
                      max="12"
                      value={dueMonthStr}
                      onChange={(e) => setDueMonthStr(e.target.value)}
                      placeholder="如 9"
                      className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    />
                  </div>
                )}
                <div className={cycle === 'monthly' ? 'col-span-2' : ''}>
                  <label className="text-xs text-slate-500">每期几号扣款（1~31，选填）</label>
                  <input
                    type="number"
                    min="1"
                    max="31"
                    value={dueDayStr}
                    onChange={(e) => setDueDayStr(e.target.value)}
                    placeholder="如 1"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs text-slate-500">默认商户 / 平台（选填，联动商户统计）</label>
                <input
                  type="text"
                  value={merchant}
                  onChange={(e) => setMerchant(e.target.value)}
                  placeholder="如：DeepSeek、UU加速器、中国移动、健身房"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="备注（如自动续费平台、优惠方案等）"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold flex items-center justify-center gap-1"
            >
              <CheckCircle2 className="w-4 h-4" />
              保存固定支出规划
            </button>
          </form>
        </div>
      )}

      {/* 一键记账轻量确认抽屉（支持微调金额/日期/账户/商户/备注 + 防重提醒） */}
      {recordingPlan && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10"
          onClick={() => setRecordingPlan(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleConfirmQuickRecord(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[85dvh] overflow-y-auto space-y-3.5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">确认入账 · {recordingPlan.name}</h3>
              <button type="button" onClick={() => setRecordingPlan(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            {isPlanRecordedInCurrentPeriod(recordingPlan, recDate || todayStr) && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <span>该固定支出在本期已记过一次，请确认是否需要重复入账。</span>
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-500">本次实付金额（元）*</label>
                <input
                  required
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={recAmountStr}
                  onChange={(e) => setRecAmountStr(e.target.value)}
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-base font-bold outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-500">扣款账户</label>
                  <select
                    value={recAccountId}
                    onChange={(e) => setRecAccountId(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {accounts
                      .filter((a) => !a.isArchived || a.id === recAccountId)
                      .map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                          {acc.isArchived ? ' (已归档)' : ''}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-slate-500">记账日期</label>
                  <input
                    required
                    type="date"
                    value={recDate}
                    onChange={(e) => setRecDate(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs text-slate-500">商户 / 平台（选填）</label>
                <input
                  type="text"
                  value={recMerchant}
                  onChange={(e) => setRecMerchant(e.target.value)}
                  placeholder="可微调本次扣款商户/平台"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <div>
                <label className="text-xs text-slate-500">备注</label>
                <input
                  type="text"
                  value={recNote}
                  onChange={(e) => setRecNote(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={recSubmitting}
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold disabled:opacity-50"
            >
              {recSubmitting ? '正在入账...' : '确认记入支出明细'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
