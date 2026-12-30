import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Pencil, Plus, RotateCcw, Trash2, UserRound, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type { Debt, DebtDirection } from '../../types';
import { addDebtRepayment, createDebt, deleteDebt, deleteDebtRepayment, updateDebt } from '../../services/debtService';
import { daysBetween, getLocalDateString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { MoneyDisplay } from '../common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../common/PrivacyEyeButton';

interface DebtSectionProps {
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  selectedDebtIdExternal?: string | null;
  onClearExternalDebt?: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function DebtSection({
  hideAmounts,
  onToggleHideAmounts,
  selectedDebtIdExternal,
  onClearExternalDebt,
  onToast
}: DebtSectionProps) {
  const debts =
    useLiveQuery(
      () => db.debts.toArray().then((list) => list.sort((a, b) => b.createdAt - a.createdAt)),
      []
    ) ?? [];
  const repayments =
    useLiveQuery(
      () => db.debtRepayments.toArray().then((list) => list.sort((a, b) => b.createdAt - a.createdAt)),
      []
    ) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const [statusFilter, setStatusFilter] = useState<'active' | 'settled'>('active');
  const [dirFilter, setDirFilter] = useState<'all' | DebtDirection>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [detailDebtId, setDetailDebtId] = useState<string | null>(null);
  const [editingDebt, setEditingDebt] = useState(false);
  const [editPerson, setEditPerson] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editNote, setEditNote] = useState('');

  useEffect(() => {
    if (selectedDebtIdExternal) {
      setRepayDate(getLocalDateString());
      setEditingDebt(false);
      setDetailDebtId(selectedDebtIdExternal);
    }
  }, [selectedDebtIdExternal]);

  const closeDetail = () => {
    setDetailDebtId(null);
    setEditingDebt(false);
    onClearExternalDebt?.();
  };

  const openCreateModal = () => {
    setDate(getLocalDateString());
    setShowCreateModal(true);
  };

  const openDetailModal = (debtId: string) => {
    setRepayDate(getLocalDateString());
    setEditingDebt(false);
    setDetailDebtId(debtId);
  };

  const startEditDebt = (debt: Debt) => {
    setEditPerson(debt.person);
    setEditDueDate(debt.dueDate ?? '');
    setEditNote(debt.note);
    setEditingDebt(true);
  };

  const handleSaveEditDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailDebt) return;
    try {
      await updateDebt(detailDebt.id, {
        person: editPerson,
        dueDate: editDueDate || null,
        note: editNote
      });
      setEditingDebt(false);
      onToast('借贷信息已更新', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新失败', 'error');
    }
  };

  useModalBackHandler(showCreateModal, () => setShowCreateModal(false), 'debt_create');
  useModalBackHandler(Boolean(detailDebtId), closeDetail, 'debt_detail');

  // 新建表单状态
  const [direction, setDirection] = useState<DebtDirection>('lend');
  const [person, setPerson] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [date, setDate] = useState(getLocalDateString());
  const [dueDate, setDueDate] = useState('');
  const [syncAccount, setSyncAccount] = useState(true);
  const [accountId, setAccountId] = useState('');
  const [note, setNote] = useState('');

  // 还款表单状态
  const [repayPrincipalStr, setRepayPrincipalStr] = useState('');
  const [repayInterestStr, setRepayInterestStr] = useState('');
  const [repayDate, setRepayDate] = useState(getLocalDateString());
  const [repaySyncAccount, setRepaySyncAccount] = useState(true);
  const [repayAccountId, setRepayAccountId] = useState('');
  const [repayNote, setRepayNote] = useState('');

  useEffect(() => {
    if (!accountId && activeAccounts.length > 0) setAccountId(activeAccounts[0].id);
    if (!repayAccountId && activeAccounts.length > 0) setRepayAccountId(activeAccounts[0].id);
  }, [activeAccounts, accountId, repayAccountId]);

  const summary = useMemo(() => {
    let receivable = 0;
    let payable = 0;
    for (const d of debts) {
      if (d.status !== 'active') continue;
      const rem = Math.max(0, d.principalCents - d.settledPrincipalCents);
      if (d.direction === 'lend') receivable += rem;
      else payable += rem;
    }
    return { receivable, payable, net: receivable - payable };
  }, [debts]);

  const filteredDebts = useMemo(() => {
    return debts.filter((d) => {
      if (d.status !== statusFilter) return false;
      if (dirFilter !== 'all' && d.direction !== dirFilter) return false;
      return true;
    });
  }, [debts, statusFilter, dirFilter]);

  const detailDebt: Debt | undefined = debts.find((d) => d.id === detailDebtId);
  const detailRepayments = useMemo(
    () => repayments.filter((r) => r.debtId === detailDebtId),
    [repayments, detailDebtId]
  );

  const todayStr = getLocalDateString();

  const handleCreateDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const principalCents = parseAmountToCents(amountStr);
      await createDebt({
        direction,
        person,
        principalCents,
        date,
        dueDate: dueDate || undefined,
        syncAccount,
        accountId: syncAccount ? accountId : null,
        note
      });
      onToast(direction === 'lend' ? '已记录借出' : '已记录借入', 'success');
      setPerson('');
      setAmountStr('');
      setDueDate('');
      setNote('');
      setShowCreateModal(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '创建失败', 'error');
    }
  };

  const handleAddRepayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailDebt) return;
    try {
      const principalCents = repayPrincipalStr.trim() ? parseAmountToCents(repayPrincipalStr) : 0;
      const interestCents = repayInterestStr.trim() ? parseAmountToCents(repayInterestStr) : 0;
      await addDebtRepayment({
        debtId: detailDebt.id,
        principalCents,
        interestCents,
        date: repayDate,
        syncAccount: repaySyncAccount,
        accountId: repaySyncAccount ? repayAccountId : null,
        note: repayNote
      });
      onToast('还款记录已登记', 'success');
      setRepayPrincipalStr('');
      setRepayInterestStr('');
      setRepayNote('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '登记失败', 'error');
    }
  };

  const handleUndoRepayment = async (repaymentId: string) => {
    if (!window.confirm('确认撤销该笔还款记录并回滚账户余额？')) return;
    try {
      await deleteDebtRepayment(repaymentId);
      onToast('已撤销该笔还款并回滚账户余额', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '撤销失败', 'error');
    }
  };

  const handleDeleteDebt = async (debt: Debt) => {
    const hasReps = detailRepayments.length > 0;
    const confirmed = window.confirm(
      hasReps
        ? `「${debt.person}」已有 ${detailRepayments.length} 笔还款记录，确认连同建账与所有还款流水一并回滚删除？`
        : `确认删除「${debt.person}」的这笔借贷记录并回滚关联账户流水？`
    );
    if (!confirmed) return;

    try {
      await deleteDebt(debt.id, { cascadeRepayments: true });
      onToast('已删除借贷并回滚关联流水', 'success');
      closeDetail();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* 极简通透白卡 · 借贷总览 */}
      <div className="hero-minimal rounded-[22px] p-5">
        <div className="flex items-start justify-between mb-3.5 gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-400">净借贷差额（应收 - 应付）</span>
              <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
            </div>
            <div className="text-[30px] leading-tight font-extrabold text-slate-900 dark:text-white mt-1">
              <MoneyDisplay cents={summary.net} hidden={hideAmounts} showSign />
            </div>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 shrink-0"
          >
            <Plus className="w-4 h-4" />
            记借贷
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div>
            <div className="text-[11px] text-slate-400">待收回（他人欠我）</div>
            <div className="text-base font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
              <MoneyDisplay cents={summary.receivable} hidden={hideAmounts} />
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">待归还（我欠他人）</div>
            <div className="text-base font-bold text-rose-500 mt-0.5">
              <MoneyDisplay cents={summary.payable} hidden={hideAmounts} />
            </div>
          </div>
        </div>
      </div>

      {/* 筛选栏 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold">
          <button
            type="button"
            onClick={() => setStatusFilter('active')}
            className={`px-3 py-1.5 rounded-lg transition ${
              statusFilter === 'active'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            未结清
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('settled')}
            className={`px-3 py-1.5 rounded-lg transition ${
              statusFilter === 'settled'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            已结清
          </button>
        </div>

        <div className="flex gap-1.5 text-xs">
          {(['all', 'lend', 'borrow'] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              onClick={() => setDirFilter(dir)}
              className={`px-2.5 py-1.5 rounded-xl font-medium border transition ${
                dirFilter === dir
                  ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
              }`}
            >
              {dir === 'all' ? '全部' : dir === 'lend' ? '借出' : '借入'}
            </button>
          ))}
        </div>
      </div>

      {/* 借贷列表 */}
      {filteredDebts.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-100 dark:border-slate-800">
          <UserRound className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto mb-2" />
          <div className="text-sm font-medium text-slate-500">暂无{statusFilter === 'active' ? '未结清' : '已结清'}借贷记录</div>
          <p className="text-xs text-slate-400 mt-1">借出本金不计日常消费，收回本金不计日常收入，利息自动归类统计</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredDebts.map((debt) => {
            const remaining = Math.max(0, debt.principalCents - debt.settledPrincipalCents);
            const pct = debt.principalCents > 0 ? Math.min(100, Math.round((debt.settledPrincipalCents / debt.principalCents) * 100)) : 0;
            const daysLeft = debt.dueDate && debt.status === 'active' ? daysBetween(todayStr, debt.dueDate) : null;

            return (
              <button
                key={debt.id}
                type="button"
                onClick={() => openDetailModal(debt.id)}
                className="w-full text-left bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm active:scale-[0.99] transition space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                        debt.direction === 'lend'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                      }`}
                    >
                      {debt.direction === 'lend' ? '借出' : '借入'}
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white">{debt.person}</span>
                    {daysLeft !== null && (
                      <span
                        className={`text-[11px] px-1.5 py-0.5 rounded-md font-medium flex items-center gap-0.5 ${
                          daysLeft < 0
                            ? 'bg-rose-100 text-rose-600 dark:bg-rose-950 dark:text-rose-300'
                            : daysLeft <= 7
                              ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                              : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {daysLeft < 0 ? (
                          <>
                            <AlertCircle className="w-3 h-3" /> 逾期 {Math.abs(daysLeft)} 天
                          </>
                        ) : daysLeft === 0 ? (
                          '今天到期'
                        ) : (
                          `${daysLeft}天后到期`
                        )}
                      </span>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-slate-400">
                      {debt.status === 'settled' ? '已结清' : '剩余本金'}
                    </div>
                    <div
                      className={`font-bold tabular-nums ${
                        debt.status === 'settled'
                          ? 'text-slate-400'
                          : debt.direction === 'lend'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {maskAmount(formatMoney(debt.status === 'settled' ? debt.principalCents : remaining), hideAmounts)}
                    </div>
                  </div>
                </div>

                {/* 进度条 */}
                <div className="space-y-1">
                  <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        debt.direction === 'lend' ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      本金 {maskAmount(formatMoney(debt.principalCents), hideAmounts)} · 已还{' '}
                      {maskAmount(formatMoney(debt.settledPrincipalCents), hideAmounts)}
                      {debt.settledInterestCents > 0
                        ? ` · 利息 ${maskAmount(formatMoney(debt.settledInterestCents), hideAmounts)}`
                        : ''}
                    </span>
                    <span>{debt.date}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* 新建借贷弹窗 */}
      {showCreateModal && (
        <div
          onClick={() => setShowCreateModal(false)}
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleCreateDebt(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-slate-900 dark:text-white">新增借出 / 借入</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setDirection('lend')}
                className={`py-2 rounded-lg text-sm font-bold transition ${
                  direction === 'lend' ? 'bg-emerald-500 text-white' : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                我借出（应收）
              </button>
              <button
                type="button"
                onClick={() => setDirection('borrow')}
                className={`py-2 rounded-lg text-sm font-bold transition ${
                  direction === 'borrow' ? 'bg-rose-500 text-white' : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                我借入（应付）
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-500">对方姓名</label>
                <input
                  required
                  type="text"
                  value={person}
                  onChange={(e) => setPerson(e.target.value)}
                  placeholder="例如：张三"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm outline-none"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-slate-500">本金金额（元）</label>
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

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-xs font-medium text-slate-500">发生日期</label>
                  <input
                    required
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-500">约定还款日（选填）</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
              </div>

              <label className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">同步变动账户余额</div>
                  <div className="text-[11px] text-slate-400">历史旧欠款可关闭，仅登记债权债务</div>
                </div>
                <input
                  type="checkbox"
                  checked={syncAccount}
                  onChange={(e) => setSyncAccount(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500"
                />
              </label>

              {syncAccount && (
                <div>
                  <label className="text-xs font-medium text-slate-500">
                    {direction === 'lend' ? '出款账户' : '收款账户'}
                  </label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm outline-none"
                  >
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="text-xs font-medium text-slate-500">备注</label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="用途或约定说明..."
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-sm"
            >
              保存借贷记录
            </button>
          </form>
        </div>
      )}

      {/* 借贷详情与部分还款抽屉 */}
      {detailDebt && (
        <div
          onClick={closeDetail}
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded-md text-xs font-bold ${
                    detailDebt.direction === 'lend'
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                      : 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                  }`}
                >
                  {detailDebt.direction === 'lend' ? '借出' : '借入'}
                </span>
                <h3 className="font-bold text-base text-slate-900 dark:text-white">{detailDebt.person}</h3>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => (editingDebt ? setEditingDebt(false) : startEditDebt(detailDebt))}
                  className="p-2 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 rounded-full"
                  title="编辑借贷信息"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteDebt(detailDebt)}
                  className="p-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 rounded-full"
                  title="删除借贷并回滚流水"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button type="button" onClick={closeDetail} className="p-2 text-slate-400">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* 概览卡片 */}
            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3.5 grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="text-[11px] text-slate-400">总本金</div>
                <div className="text-sm font-bold tabular-nums mt-0.5">
                  {maskAmount(formatMoney(detailDebt.principalCents), hideAmounts)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">已还本金</div>
                <div className="text-sm font-bold text-emerald-600 tabular-nums mt-0.5">
                  {maskAmount(formatMoney(detailDebt.settledPrincipalCents), hideAmounts)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">未结清</div>
                <div className="text-sm font-bold text-rose-600 tabular-nums mt-0.5">
                  {maskAmount(formatMoney(Math.max(0, detailDebt.principalCents - detailDebt.settledPrincipalCents)), hideAmounts)}
                </div>
              </div>
            </div>

            {editingDebt ? (
              <form
                onSubmit={(e) => void handleSaveEditDebt(e)}
                className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 p-3.5 space-y-2.5"
              >
                <div className="text-xs font-bold text-slate-700 dark:text-slate-200">编辑借贷信息</div>
                <div>
                  <label className="text-[11px] text-slate-500">对方姓名 *</label>
                  <input
                    required
                    type="text"
                    value={editPerson}
                    onChange={(e) => setEditPerson(e.target.value)}
                    className="mt-0.5 w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-slate-500">约定还款日（留空则清除）</label>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <input
                      type="date"
                      value={editDueDate}
                      onChange={(e) => setEditDueDate(e.target.value)}
                      className="flex-1 px-2.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    />
                    {editDueDate && (
                      <button
                        type="button"
                        onClick={() => setEditDueDate('')}
                        className="px-2.5 py-2 rounded-xl bg-slate-200/70 dark:bg-slate-700 text-xs text-slate-600 dark:text-slate-200"
                      >
                        清空
                      </button>
                    )}
                  </div>
                </div>
                <div>
                  <label className="text-[11px] text-slate-500">备注</label>
                  <input
                    type="text"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    placeholder="用途或约定说明..."
                    className="mt-0.5 w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
                <div className="flex gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setEditingDebt(false)}
                    className="flex-1 py-2 rounded-xl bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold"
                  >
                    保存修改
                  </button>
                </div>
              </form>
            ) : (
              <div className="text-xs text-slate-500 space-y-1 px-1">
                <div>发生日期：{detailDebt.date}{detailDebt.dueDate ? ` · 约定还款日：${detailDebt.dueDate}` : ''}</div>
                <div>
                  初始账户：{detailDebt.accountId ? (accMap.get(detailDebt.accountId)?.name ?? '已删除账户') : '未联动账户余额'}
                </div>
                {detailDebt.settledInterestCents > 0 && (
                  <div>
                    累计利息：{maskAmount(formatMoney(detailDebt.settledInterestCents), hideAmounts)}（已自动计入
                    {detailDebt.direction === 'lend' ? '借出利息收入' : '借入利息支出'}）
                  </div>
                )}
                {detailDebt.note && <div>备注：{detailDebt.note}</div>}
              </div>
            )}

            {/* 登记新还款表单 */}
            {detailDebt.status === 'active' && (
              <form
                onSubmit={(e) => void handleAddRepayment(e)}
                className="rounded-2xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300">
                    登记{detailDebt.direction === 'lend' ? '收款' : '还款'}（支持部分还款与本息拆分）
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setRepayPrincipalStr(
                        centsToYuanString(Math.max(0, detailDebt.principalCents - detailDebt.settledPrincipalCents))
                      )
                    }
                    className="text-[11px] font-semibold text-emerald-600 underline"
                  >
                    填满剩余本金
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] text-slate-500">归还本金（元）</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={repayPrincipalStr}
                      onChange={(e) => setRepayPrincipalStr(e.target.value)}
                      placeholder="0.00"
                      className="mt-0.5 w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-semibold outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-500">利息（选填，计收支）</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={repayInterestStr}
                      onChange={(e) => setRepayInterestStr(e.target.value)}
                      placeholder="0.00"
                      className="mt-0.5 w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-semibold outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="date"
                    value={repayDate}
                    onChange={(e) => setRepayDate(e.target.value)}
                    className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                  <label className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={repaySyncAccount}
                      onChange={(e) => setRepaySyncAccount(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    同步变动账户
                  </label>
                </div>

                {repaySyncAccount && (
                  <select
                    value={repayAccountId}
                    onChange={(e) => setRepayAccountId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {detailDebt.direction === 'lend' ? `收款账户: ${a.name}` : `付款账户: ${a.name}`}
                      </option>
                    ))}
                  </select>
                )}

                <input
                  type="text"
                  value={repayNote}
                  onChange={(e) => setRepayNote(e.target.value)}
                  placeholder="本次还款备注（选填）"
                  className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />

                <button
                  type="submit"
                  className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  确认登记还款
                </button>
              </form>
            )}

            {/* 还款明细列表 */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="w-1 h-4 rounded-full bg-emerald-500 shrink-0" />
                <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                  还款明细（{detailRepayments.length} 笔）
                </div>
              </div>
              {detailRepayments.length === 0 ? (
                <div className="text-xs text-slate-400 py-3 text-center">暂无还款记录</div>
              ) : (
                detailRepayments.map((rep) => (
                  <div
                    key={rep.id}
                    className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        本金 {maskAmount(formatMoney(rep.principalCents), hideAmounts)}
                        {rep.interestCents > 0
                          ? ` + 利息 ${maskAmount(formatMoney(rep.interestCents), hideAmounts)}`
                          : ''}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {rep.date} · {rep.accountId ? (accMap.get(rep.accountId)?.name ?? '账户') : '未联动账户'}
                        {rep.note ? ` · ${rep.note}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleUndoRepayment(rep.id)}
                      className="px-2 py-1 rounded-lg text-[11px] font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      撤销
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
