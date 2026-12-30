import { useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, Check, CheckCircle2, CheckSquare, FileText, Paperclip, Plus, Receipt, RotateCcw, Upload, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getPreferences } from '../../db/database';
import type { Invoice, ReimburseStage, Transaction } from '../../types';
import {
  getReimburseStage,
  isPendingReimbursement,
  isReimbursableExpense,
  REIMBURSE_STAGE_LABELS,
  REIMBURSE_STAGES,
  settleReimbursement,
  settleReimbursementsBatch,
  undoReimbursement,
  updateReimbursementStage
} from '../../services/reimburseService';
import { daysBetween, getLocalDateString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { MoneyDisplay } from '../common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../common/PrivacyEyeButton';

type SortKey = 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';

interface ReimburseSectionProps {
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  highlightedTxId?: string | null;
  onClearHighlightedTx?: () => void;
  onQuickAddReimburse: () => void;
  onEditTransaction: (tx: Transaction) => void;
  onOpenInvoiceCenter: (options?: {
    tab?: 'invoices' | 'headers';
    prefillTx?: Transaction | null;
    filterTxId?: string | null;
  }) => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function ReimburseSection({
  hideAmounts,
  onToggleHideAmounts,
  highlightedTxId,
  onClearHighlightedTx,
  onQuickAddReimburse,
  onEditTransaction,
  onOpenInvoiceCenter,
  onToast
}: ReimburseSectionProps) {
  const transactions = useLiveQuery(() => db.transactions.toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const invoices = useLiveQuery(() => db.invoices.toArray(), []) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);
  const scholarMode = prefs?.scholarMode ?? true;
  const todayStr = getLocalDateString();
  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const invoicesByTxId = useMemo(() => {
    const map = new Map<string, Invoice[]>();
    for (const inv of invoices) {
      if (!inv.transactionId) continue;
      const list = map.get(inv.transactionId) ?? [];
      list.push(inv);
      map.set(inv.transactionId, list);
    }
    return map;
  }, [invoices]);

  const [statusFilter, setStatusFilter] = useState<'pending' | 'reimbursed' | 'all'>('pending');
  const [stageFilter, setStageFilter] = useState<'all' | ReimburseStage>('all');
  const [sortBy, setSortBy] = useState<SortKey>('date_desc');
  const [settlingTxs, setSettlingTxs] = useState<Transaction[]>([]);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(() => new Set());

  const exitBatchMode = () => {
    setBatchMode(false);
    setSelectedBatchIds(new Set());
  };

  useModalBackHandler(settlingTxs.length > 0, () => setSettlingTxs([]), 'reimburse_settle');
  useModalBackHandler(batchMode && settlingTxs.length === 0, exitBatchMode, 'reimburse_batch');

  const [settleAmountStr, setSettleAmountStr] = useState('');
  const [settleAccountId, setSettleAccountId] = useState('');
  const [settleDate, setSettleDate] = useState(getLocalDateString());
  const [settleNote, setSettleNote] = useState('');

  useEffect(() => {
    if (!settleAccountId && activeAccounts.length > 0) {
      setSettleAccountId(activeAccounts[0].id);
    }
  }, [activeAccounts, settleAccountId]);

  // 若从发票页跳转定位某笔待报销单，自动切换筛选以便展示该订单
  useEffect(() => {
    if (!highlightedTxId) return;
    const target = transactions.find((t) => t.id === highlightedTxId);
    if (target) {
      setStatusFilter(isPendingReimbursement(target) ? 'pending' : 'reimbursed');
    }
  }, [highlightedTxId, transactions]);

  const allReimburseTxs = useMemo(() => transactions.filter(isReimbursableExpense), [transactions]);

  // 统计同一合并回款流水 reimburseTxId 对应的垫付单笔数
  const batchCountByRefundId = useMemo(() => {
    const map = new Map<string, number>();
    for (const tx of allReimburseTxs) {
      if (!tx.reimburseTxId) continue;
      map.set(tx.reimburseTxId, (map.get(tx.reimburseTxId) ?? 0) + 1);
    }
    return map;
  }, [allReimburseTxs]);

  const stats = useMemo(() => {
    let pendingCents = 0;
    let pendingCount = 0;
    let reimbursedCents = 0;
    let reimbursedCount = 0;
    const stageCounts: Record<ReimburseStage, number> = {
      unbilled: 0,
      waiting_invoice: 0,
      submitted: 0
    };
    for (const tx of allReimburseTxs) {
      if (isPendingReimbursement(tx)) {
        pendingCents += tx.amountCents;
        pendingCount += 1;
        stageCounts[getReimburseStage(tx)] += 1;
      } else {
        reimbursedCents += tx.amountCents;
        reimbursedCount += 1;
      }
    }
    return { pendingCents, pendingCount, reimbursedCents, reimbursedCount, stageCounts };
  }, [allReimburseTxs]);

  const filteredList = useMemo(() => {
    const list = allReimburseTxs.filter((tx) => {
      if (statusFilter === 'pending') {
        if (!isPendingReimbursement(tx)) return false;
        if (stageFilter !== 'all' && getReimburseStage(tx) !== stageFilter) return false;
        return true;
      }
      if (statusFilter === 'reimbursed') return !isPendingReimbursement(tx);
      if (stageFilter !== 'all') {
        return isPendingReimbursement(tx) && getReimburseStage(tx) === stageFilter;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'amount_desc') return b.amountCents - a.amountCents || b.date.localeCompare(a.date);
      if (sortBy === 'amount_asc') return a.amountCents - b.amountCents || b.date.localeCompare(a.date);
      if (sortBy === 'date_asc') return a.date.localeCompare(b.date) || a.createdAt - b.createdAt;
      return b.date.localeCompare(a.date) || b.createdAt - a.createdAt;
    });
  }, [allReimburseTxs, statusFilter, stageFilter, sortBy]);

  const handleChangeStage = async (tx: Transaction, nextStage: ReimburseStage) => {
    if (getReimburseStage(tx) === nextStage) return;
    try {
      await updateReimbursementStage(tx.id, nextStage);
      onToast(`已标记为「${REIMBURSE_STAGE_LABELS[nextStage]}」`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新状态失败', 'error');
    }
  };

  const selectedPendingTxs = useMemo(() => {
    if (!batchMode) return [];
    return filteredList.filter((tx) => isPendingReimbursement(tx) && selectedBatchIds.has(tx.id));
  }, [batchMode, filteredList, selectedBatchIds]);

  const selectedPendingTotalCents = useMemo(
    () => selectedPendingTxs.reduce((s, t) => s + t.amountCents, 0),
    [selectedPendingTxs]
  );

  const toggleSelectBatchId = (id: string) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openSettleModal = (tx: Transaction) => {
    setSettlingTxs([tx]);
    setSettleAmountStr(centsToYuanString(tx.amountCents));
    setSettleDate(getLocalDateString());
    setSettleNote(`报销到账 · ${tx.note || '待报销'}`);
    if (tx.accountId && activeAccounts.some((a) => a.id === tx.accountId)) {
      setSettleAccountId(tx.accountId);
    }
  };

  const openBatchSettleModal = () => {
    if (selectedPendingTxs.length === 0) return;
    const totalCents = selectedPendingTxs.reduce((s, t) => s + t.amountCents, 0);
    setSettlingTxs(selectedPendingTxs);
    setSettleAmountStr(centsToYuanString(totalCents));
    setSettleDate(getLocalDateString());
    setSettleNote(
      selectedPendingTxs.length === 1
        ? `报销到账 · ${selectedPendingTxs[0].note || '待报销'}`
        : `合并报销到账（${selectedPendingTxs.length}笔）`
    );
    const firstAcc = selectedPendingTxs[0]?.accountId;
    if (firstAcc && activeAccounts.some((a) => a.id === firstAcc)) {
      setSettleAccountId(firstAcc);
    }
  };

  const handleConfirmSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settlingTxs.length === 0) return;
    try {
      const amountCents = parseAmountToCents(settleAmountStr);
      if (settlingTxs.length === 1) {
        await settleReimbursement({
          expenseTxId: settlingTxs[0].id,
          amountCents,
          accountId: settleAccountId,
          date: settleDate,
          note: settleNote
        });
      } else {
        await settleReimbursementsBatch({
          expenseTxIds: settlingTxs.map((t) => t.id),
          amountCents,
          accountId: settleAccountId,
          date: settleDate,
          note: settleNote
        });
      }
      onToast(
        settlingTxs.length > 1
          ? `已合并核销 ${settlingTxs.length} 笔待报销并生成 1 条回款流水 🎉`
          : scholarMode
            ? '报销款到账！恭喜课题组还钱了 🎉'
            : '报销已到账！已自动计入收款账户并冲减待报销净支出',
        'success'
      );
      setSettlingTxs([]);
      exitBatchMode();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  };

  const handleUndo = async (tx: Transaction) => {
    const batchCount = tx.reimburseTxId ? (batchCountByRefundId.get(tx.reimburseTxId) ?? 1) : 1;
    const confirmMsg =
      batchCount > 1
        ? `该笔属于合并报销（共 ${batchCount} 笔），撤销将整批恢复为「未报销」并删除合并到账流水，确认继续？`
        : '确认撤销该笔报销到账？关联的报销回款流水将被删除并恢复为「未报销」。';
    if (!window.confirm(confirmMsg)) return;
    try {
      await undoReimbursement(tx.id);
      onToast(
        batchCount > 1
          ? `已整批撤销合并报销（共 ${batchCount} 笔恢复为未报销）`
          : '已撤销报销到账，恢复为未报销',
        'info'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : '撤销失败', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* 极简通透白卡 · 待报销总览 */}
      <div className="hero-minimal rounded-[22px] p-5">
        <div className="flex items-start justify-between gap-2 mb-3.5">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-400">未报销垫付总额（{stats.pendingCount} 笔）</span>
              <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
            </div>
            <div className="text-[30px] leading-tight font-extrabold text-slate-900 dark:text-white mt-1">
              <MoneyDisplay cents={stats.pendingCents} hidden={hideAmounts} />
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onOpenInvoiceCenter({ tab: 'invoices' })}
              className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1"
            >
              <FileText className="w-3.5 h-3.5" />
              发票/抬头
            </button>
            <button
              type="button"
              onClick={onQuickAddReimburse}
              className="px-2.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              记待报销
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-400">
          <span>
            已累计报销：{stats.reimbursedCount} 笔 ·{' '}
            <strong className="text-emerald-600 dark:text-emerald-400 font-bold">
              {maskAmount(formatMoney(stats.reimbursedCents), hideAmounts)}
            </strong>
          </span>
          <span>到账自动冲减支出</span>
        </div>
      </div>

      {/* 筛选与排序 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold">
            {([
              { id: 'pending', label: `未报销 (${stats.pendingCount})` },
              { id: 'reimbursed', label: `已报销 (${stats.reimbursedCount})` },
              { id: 'all', label: '全部' }
            ] as const).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setStatusFilter(item.id);
                  if (item.id !== 'pending') exitBatchMode();
                  if (item.id === 'reimbursed') setStageFilter('all');
                }}
                className={`px-2.5 py-1.5 rounded-lg whitespace-nowrap transition ${
                  statusFilter === item.id
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {statusFilter === 'pending' && stats.pendingCount >= 2 && (
              <button
                type="button"
                onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
                className={`px-2 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1 transition active:scale-95 ${
                  batchMode
                    ? 'bg-slate-900 text-white dark:bg-emerald-500'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                <span>{batchMode ? '退出' : '合并核销'}</span>
              </button>
            )}
            <label className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2 py-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 shrink-0">
              <ArrowUpDown className="w-3.5 h-3.5 text-emerald-500" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="bg-transparent outline-none"
              >
                <option value="date_desc">时间新→旧</option>
                <option value="date_asc">时间旧→新</option>
                <option value="amount_desc">金额高→低</option>
                <option value="amount_asc">金额低→高</option>
              </select>
            </label>
          </div>
        </div>

        {/* 细粒度开票与报销进度筛选条 */}
        {statusFilter !== 'reimbursed' && stats.pendingCount > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {([
              { id: 'all', label: '全部进度', count: stats.pendingCount },
              { id: 'unbilled', label: '未开票', count: stats.stageCounts.unbilled },
              { id: 'waiting_invoice', label: '等待开票', count: stats.stageCounts.waiting_invoice },
              { id: 'submitted', label: '已提交报销', count: stats.stageCounts.submitted }
            ] as const).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStageFilter(item.id)}
                className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold transition ${
                  stageFilter === item.id
                    ? 'bg-emerald-500 text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {item.label} {item.count > 0 ? item.count : ''}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 待报销列表 */}
      {filteredList.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-100 dark:border-slate-800">
          <Receipt className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto mb-2" />
          <div className="text-sm font-medium text-slate-500">
            {statusFilter === 'pending' ? '暂无未报销垫付账单' : '暂无符合条件的报销记录'}
          </div>
          <p className="text-xs text-slate-400 mt-1">
            记账时选择「其他刚需 · 待报销」或从鲸鲨账单导入的「待报销」都会自动归集到这里
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredList.map((tx) => {
            const pending = isPendingReimbursement(tx);
            const stage = getReimburseStage(tx);
            const waitDays = pending ? Math.max(0, daysBetween(tx.date, todayStr)) : 0;
            const acc = tx.accountId ? accMap.get(tx.accountId) : undefined;
            const linkedInvs = invoicesByTxId.get(tx.id) ?? [];
            const isHighlighted = highlightedTxId === tx.id;
            const batchCount = !pending && tx.reimburseTxId ? (batchCountByRefundId.get(tx.reimburseTxId) ?? 1) : 1;
            const isBatchSelected = batchMode && pending && selectedBatchIds.has(tx.id);
            const stageBadgeClass = !pending
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
              : stage === 'submitted'
                ? 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                : stage === 'waiting_invoice'
                  ? 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
            return (
              <div
                key={tx.id}
                onClick={() => {
                  if (batchMode && pending) {
                    toggleSelectBatchId(tx.id);
                    return;
                  }
                  if (isHighlighted) onClearHighlightedTx?.();
                }}
                className={`surface-card rounded-2xl p-3.5 space-y-2.5 transition ${
                  isBatchSelected
                    ? 'ring-2 ring-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/25'
                    : isHighlighted
                      ? 'ring-2 ring-emerald-400/70'
                      : ''
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  {batchMode && pending && (
                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                        isBatchSelected
                          ? 'bg-emerald-500 border-emerald-500 text-white'
                          : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                      }`}
                    >
                      {isBatchSelected && <Check className="w-3.5 h-3.5 stroke-[2.6]" />}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      if (batchMode && pending) {
                        e.stopPropagation();
                        toggleSelectBatchId(tx.id);
                        return;
                      }
                      onEditTransaction(tx);
                    }}
                    className="flex-1 min-w-0 text-left"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${stageBadgeClass}`}>
                        {pending ? REIMBURSE_STAGE_LABELS[stage] : '已报销'}
                      </span>
                      {!pending && batchCount > 1 && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 bg-teal-50 text-teal-700 dark:bg-teal-950 dark:text-teal-300">
                          合并到账 · {batchCount}笔
                        </span>
                      )}
                      <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {tx.note || '待报销垫付'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5 flex-wrap">
                      <span>{tx.date} · {acc?.name ?? '账户'}</span>
                      {pending && (
                        <span
                          className={`px-1.5 py-0.5 rounded font-semibold ${
                            waitDays >= 60
                              ? 'bg-rose-50 dark:bg-rose-950 text-rose-500'
                              : waitDays >= 30
                                ? 'bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {scholarMode && waitDays >= 60
                            ? `已垫付 ${waitDays} 天 · 记得催报销`
                            : scholarMode && waitDays >= 30
                              ? `财务处排队中 · ${waitDays}天`
                              : `已垫付 ${waitDays} 天`}
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className={`text-sm font-bold tabular-nums ${pending ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400 line-through'}`}>
                      {maskAmount(formatMoney(tx.amountCents), hideAmounts)}
                    </div>
                    {pending ? (
                      !batchMode && (
                        <button
                          type="button"
                          onClick={() => openSettleModal(tx)}
                          className="px-2.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 active:scale-95 transition"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          报销到账
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleUndo(tx)}
                        className="px-2 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-[11px] font-semibold flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        撤销
                      </button>
                    )}
                  </div>
                </div>

                {/* 手动切换进度条：未开票 / 等待开票 / 已提交报销 */}
                {pending && (
                  <div className="grid grid-cols-3 gap-1 bg-slate-50 dark:bg-slate-800/70 p-1 rounded-xl">
                    {REIMBURSE_STAGES.map((st) => {
                      const active = stage === st;
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() => void handleChangeStage(tx, st)}
                          className={`py-1.5 rounded-lg text-[11px] font-bold transition ${
                            active
                              ? st === 'submitted'
                                ? 'bg-sky-500 text-white shadow-sm'
                                : st === 'waiting_invoice'
                                  ? 'bg-amber-500 text-white shadow-sm'
                                  : 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {REIMBURSE_STAGE_LABELS[st]}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 发票附件定位与上传栏 */}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                  {linkedInvs.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => onOpenInvoiceCenter({ tab: 'invoices', filterTxId: tx.id })}
                      className="flex items-center gap-1.5 text-teal-600 dark:text-teal-400 font-semibold min-w-0"
                    >
                      <Paperclip className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        已关联 {linkedInvs.length} 张发票（{linkedInvs[0].title}）· 定位查看
                      </span>
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-400">尚未上传发票附件</span>
                  )}

                  <button
                    type="button"
                    onClick={() => onOpenInvoiceCenter({ tab: 'invoices', prefillTx: tx })}
                    className="shrink-0 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 active:scale-95"
                  >
                    <Upload className="w-3 h-3 text-emerald-500" />
                    {linkedInvs.length > 0 ? '追加发票' : '上传发票'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 合并核销底部操作条 */}
      {batchMode && statusFilter === 'pending' && (
        <div className="fixed bottom-0 left-0 right-0 z-[45] bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border-t border-slate-200 dark:border-slate-800 shadow-2xl safe-pb">
          <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-bold text-slate-900 dark:text-white">
                  已选 {selectedPendingTxs.length} 笔
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const allPendingIds = filteredList.filter(isPendingReimbursement).map((t) => t.id);
                    if (selectedPendingTxs.length === allPendingIds.length) {
                      setSelectedBatchIds(new Set());
                    } else {
                      setSelectedBatchIds(new Set(allPendingIds));
                    }
                  }}
                  className="text-emerald-600 dark:text-emerald-400 font-bold"
                >
                  {selectedPendingTxs.length === filteredList.filter(isPendingReimbursement).length
                    ? '取消全选'
                    : '全选'}
                </button>
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                合计垫付 {maskAmount(formatMoney(selectedPendingTotalCents), hideAmounts)}
              </div>
            </div>
            <button
              type="button"
              disabled={selectedPendingTxs.length === 0}
              onClick={openBatchSettleModal}
              className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-40 active:scale-95 transition shrink-0"
            >
              <CheckCircle2 className="w-4 h-4" />
              合并报销到账
            </button>
          </div>
        </div>
      )}

      {/* 报销到账确认弹窗（兼容单笔与多笔合并核销） */}
      {settlingTxs.length > 0 && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <form
            onSubmit={(e) => void handleConfirmSettle(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">
                {settlingTxs.length > 1 ? `确认合并报销到账（${settlingTxs.length} 笔）` : '确认报销到账'}
              </h3>
              <button type="button" onClick={() => setSettlingTxs([])} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-500 bg-slate-50 dark:bg-slate-800 p-3 rounded-xl space-y-1">
              {settlingTxs.length === 1 ? (
                <div>
                  原垫付记录：<strong>{settlingTxs[0].note || '待报销'}</strong>（{settlingTxs[0].date} ·{' '}
                  {maskAmount(formatMoney(settlingTxs[0].amountCents), hideAmounts)}）。
                </div>
              ) : (
                <div>
                  合并核销 <strong>{settlingTxs.length} 笔</strong>垫付单，合计原垫付{' '}
                  <strong>
                    {maskAmount(
                      formatMoney(settlingTxs.reduce((s, t) => s + t.amountCents, 0)),
                      hideAmounts
                    )}
                  </strong>
                  （可按财务处实打金额微调）。
                </div>
              )}
              <div>确认后将生成 1 笔报销退款流水，收款账户余额增加并自动冲减待报销净支出。</div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-slate-500">实际报销到账金额（元）</label>
                <input
                  required
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={settleAmountStr}
                  onChange={(e) => setSettleAmountStr(e.target.value)}
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-base font-bold outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-xs font-medium text-slate-500">到账收款账户</label>
                  <select
                    value={settleAccountId}
                    onChange={(e) => setSettleAccountId(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-500">到账日期</label>
                  <input
                    required
                    type="date"
                    value={settleDate}
                    onChange={(e) => setSettleDate(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-slate-500">备注</label>
                <input
                  type="text"
                  value={settleNote}
                  onChange={(e) => setSettleNote(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold"
            >
              确认到账并核销
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
