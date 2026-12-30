import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Bell,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FolderKanban,
  Hash,
  Receipt,
  Search,
  Settings,
  Sparkles,
  SlidersHorizontal,
  Store,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getMerchantAliasRules } from '../db/database';
import type { Transaction, TransactionSnapshot } from '../types';
import { computeBudgetProgress, computeMerchantSummaries, computePeriodSummary, computeTagSummaries } from '../services/statsService';
import { buildMerchantSuggestions, inferMerchantFromTransaction, normalizeMerchantName } from '../services/merchantService';
import { buildCategoryTree, formatCategoryDisplayName, sortDailyTransactionsByCategory } from '../services/catalogService';
import { batchDeleteTransactions, batchUpdateTransactions, deleteTransactionWithSnapshot } from '../services/ledgerService';
import { isPendingReimbursement } from '../services/reimburseService';
import {
  computeTodayReminders,
  getTodayReminderCollapseKey,
  type TodayReminderCategory
} from '../services/todayReminderService';
import { useModalBackHandler } from '../hooks/useModalBackHandler';
import {
  formatFriendlyDate,
  formatMonthLabel,
  getDaysInMonth,
  getLocalDateString,
  getLocalMonthString,
  getMonthPrefix,
  shiftMonth
} from '../utils/date';
import { formatMoney } from '../utils/money';
import { DynamicIcon } from '../components/common/DynamicIcon';
import { MoneyDisplay } from '../components/common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../components/common/PrivacyEyeButton';

type TxSortKey = 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';

interface TransactionsPageProps {
  month: string;
  onChangeMonth: (next: string) => void;
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onEditTransaction: (tx: Transaction) => void;
  onOpenDebtDetail: (debtId: string) => void;
  onOpenReimburseTab: () => void;
  onOpenReminderCategory?: (category: TodayReminderCategory) => void;
  onOpenAI: () => void;
  onOpenBudgetSettings: () => void;
  onOpenSettings: () => void;
  onDeletedWithUndo?: (snapshot: TransactionSnapshot) => void;
  onToast?: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function TransactionsPage({
  month,
  onChangeMonth,
  hideAmounts,
  onToggleHideAmounts,
  onEditTransaction,
  onOpenDebtDetail,
  onOpenReimburseTab,
  onOpenReminderCategory,
  onOpenAI,
  onOpenBudgetSettings,
  onOpenSettings,
  onDeletedWithUndo,
  onToast
}: TransactionsPageProps) {
  const transactions = useLiveQuery(() => db.transactions.toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? [];
  const merchantAliasRules = useLiveQuery(() => getMerchantAliasRules(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const careRoutines = useLiveQuery(() => db.careRoutines.toArray(), []) ?? [];
  const fixedPlans = useLiveQuery(() => db.fixedPlans.toArray(), []) ?? [];
  const wishlistItems = useLiveQuery(() => db.wishlistItems.toArray(), []) ?? [];
  const debts = useLiveQuery(() => db.debts.toArray(), []) ?? [];

  const todayStr = getLocalDateString();
  const reminderCollapseKey = getTodayReminderCollapseKey(todayStr);
  const [reminderCollapsed, setReminderCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(getTodayReminderCollapseKey()) === '1';
    } catch {
      return false;
    }
  });

  const toggleReminderCollapsed = () => {
    setReminderCollapsed((prev) => {
      const next = !prev;
      try {
        if (next) localStorage.setItem(reminderCollapseKey, '1');
        else localStorage.removeItem(reminderCollapseKey);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const todayReminders = useMemo(
    () =>
      computeTodayReminders({
        consumables,
        careRoutines,
        fixedPlans,
        wishlistItems,
        debts,
        todayStr
      }),
    [consumables, careRoutines, fixedPlans, wishlistItems, debts, todayStr]
  );

  const [keyword, setKeyword] = useState('');
  const deferredKeyword = useDeferredValue(keyword);
  const [searchAllMonths, setSearchAllMonths] = useState(false);
  const [filterTag, setFilterTag] = useState('');
  const [filterMerchant, setFilterMerchant] = useState('');
  const [filterAccountId, setFilterAccountId] = useState('');
  const [filterType, setFilterType] = useState('');
  const [hideAdjustments, setHideAdjustments] = useState(false);
  const [expandedAdjustDates, setExpandedAdjustDates] = useState<Record<string, boolean>>({});
  const [sortBy, setSortBy] = useState<TxSortKey>('date_desc');
  const [showFilters, setShowFilters] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(60);

  // 批量编辑 / 批量删除状态
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchAction, setBatchAction] = useState<'category' | 'merchant' | 'tags' | null>(null);
  const [batchCatTab, setBatchCatTab] = useState<'expense' | 'income'>('expense');
  const [batchCategoryId, setBatchCategoryId] = useState('');
  const [batchMerchantInput, setBatchMerchantInput] = useState('');
  const [batchTagsInput, setBatchTagsInput] = useState('');
  const [batchSubmitting, setBatchSubmitting] = useState(false);

  const exitBatchMode = () => {
    setBatchAction(null);
    setBatchMode(false);
    setSelectedIds(new Set());
  };

  useModalBackHandler(Boolean(batchAction), () => setBatchAction(null), 'tx_batch_sheet');
  useModalBackHandler(batchMode && !batchAction, exitBatchMode, 'tx_batch_mode');

  useEffect(() => {
    setBatchAction(null);
    setBatchMode(false);
    setSelectedIds(new Set());
  }, [month]);

  useEffect(() => {
    setVisibleLimit(60);
  }, [
    month,
    deferredKeyword,
    searchAllMonths,
    filterTag,
    filterMerchant,
    filterAccountId,
    filterType,
    hideAdjustments,
    sortBy
  ]);

  const expenseCatTree = useMemo(() => buildCategoryTree(categories, 'expense'), [categories]);
  const incomeCatTree = useMemo(() => buildCategoryTree(categories, 'income'), [categories]);
  const merchantSuggestions = useMemo(() => {
    if (batchAction !== 'merchant') return [];
    return buildMerchantSuggestions(transactions, undefined, merchantAliasRules, 12);
  }, [batchAction, transactions, merchantAliasRules]);

  const allTagSummaries = useMemo(() => computeTagSummaries(transactions), [transactions]);
  const activeTagStat = useMemo(
    () => (filterTag ? allTagSummaries.find((s) => s.tag === filterTag) ?? null : null),
    [filterTag, allTagSummaries]
  );
  const allMerchantSummaries = useMemo(() => {
    if (!filterMerchant) return [];
    return computeMerchantSummaries(transactions, categories, accounts, merchantAliasRules);
  }, [filterMerchant, transactions, categories, accounts, merchantAliasRules]);
  const activeMerchantStat = useMemo(
    () => (filterMerchant ? allMerchantSummaries.find((m) => m.merchant === filterMerchant) ?? null : null),
    [filterMerchant, allMerchantSummaries]
  );

  const pendingReimburseStats = useMemo(() => {
    const list = transactions.filter(isPendingReimbursement);
    return {
      count: list.length,
      totalCents: list.reduce((s, t) => s + t.amountCents, 0)
    };
  }, [transactions]);

  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const monthTxs = useMemo(() => {
    return transactions
      .filter((tx) => getMonthPrefix(tx.date) === month)
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        if ((a.time ?? '') !== (b.time ?? '')) return (b.time ?? '').localeCompare(a.time ?? '');
        return b.createdAt - a.createdAt;
      });
  }, [transactions, month]);

  const summary = useMemo(() => computePeriodSummary(monthTxs, categories), [monthTxs, categories]);
  const budgetProgress = useMemo(
    () => computeBudgetProgress(month, transactions, budgets, categories),
    [month, transactions, budgets, categories]
  );

  // 较上月同期环比 & 本月剩余日均可用预算（消费节奏感）
  const paceMetrics = useMemo(() => {
    const todayStr = getLocalDateString();
    const currentMonthStr = getLocalMonthString();
    const isCurrentMonth = month === currentMonthStr;
    const totalDays = getDaysInMonth(month);
    const todayDay = Number(todayStr.slice(8, 10));
    const cutoffDay = isCurrentMonth ? todayDay : totalDays;
    const remainingDays = isCurrentMonth ? Math.max(1, totalDays - todayDay + 1) : 0;

    const prevMonth = shiftMonth(month, -1);
    const prevMaxDay = Math.min(cutoffDay, getDaysInMonth(prevMonth));
    const prevCutoffDate = `${prevMonth}-${String(prevMaxDay).padStart(2, '0')}`;

    const prevTxsSamePace = transactions.filter(
      (tx) => getMonthPrefix(tx.date) === prevMonth && tx.date <= prevCutoffDate
    );
    const prevSummary = computePeriodSummary(prevTxsSamePace, categories);

    let momDeltaPercent: number | null = null;
    if (prevSummary.netExpenseCents > 0) {
      momDeltaPercent = Math.round(
        ((summary.netExpenseCents - prevSummary.netExpenseCents) / prevSummary.netExpenseCents) * 100
      );
    }

    const dailyAvailableCents =
      isCurrentMonth && budgetProgress.total && remainingDays > 0
        ? Math.floor(budgetProgress.total.remainingCents / remainingDays)
        : null;

    return {
      isCurrentMonth,
      remainingDays,
      momDeltaPercent,
      dailyAvailableCents
    };
  }, [month, transactions, categories, summary.netExpenseCents, budgetProgress.total]);

  const filteredTxs = useMemo(() => {
    const rawKw = deferredKeyword.trim().toLowerCase();
    const kw = rawKw.startsWith('#') ? rawKw.slice(1) : rawKw;
    const merchantLookup = filterMerchant ? { categoryMap: catMap, accountMap: accMap } : undefined;
    // 选中专项 #标签 或商户筛选时默认跨月展示完整账单
    const basePool = filterTag || filterMerchant || (kw && searchAllMonths) ? transactions : monthTxs;
    const list = basePool.filter((tx) => {
      if (filterTag && !(tx.tags ?? []).includes(filterTag)) {
        return false;
      }
      if (filterMerchant) {
        const resolved = inferMerchantFromTransaction(
          tx,
          categories,
          accounts,
          merchantAliasRules,
          merchantLookup
        );
        if (resolved !== filterMerchant) return false;
      }
      if (filterAccountId && tx.accountId !== filterAccountId && tx.toAccountId !== filterAccountId) {
        return false;
      }
      if (filterType && tx.type !== filterType) {
        return false;
      }
      if (hideAdjustments && filterType !== 'adjustment' && tx.type === 'adjustment') {
        return false;
      }
      if (kw) {
        const catName = formatCategoryDisplayName(tx.categoryId, catMap);
        const accName = tx.accountId ? (accMap.get(tx.accountId)?.name ?? '') : '';
        const tagText = (tx.tags ?? []).join(' ');
        const merchantText = tx.merchant ?? '';
        const text = `${tx.note} ${merchantText} ${catName} ${accName} ${tagText} ${tx.date}`.toLowerCase();
        if (!text.includes(kw)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'amount_desc') return b.amountCents - a.amountCents || b.date.localeCompare(a.date);
      if (sortBy === 'amount_asc') return a.amountCents - b.amountCents || b.date.localeCompare(a.date);
      if (sortBy === 'date_asc') {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return a.createdAt - b.createdAt;
      }
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if ((a.time ?? '') !== (b.time ?? '')) return (b.time ?? '').localeCompare(a.time ?? '');
      return b.createdAt - a.createdAt;
    });
  }, [
    transactions,
    monthTxs,
    deferredKeyword,
    searchAllMonths,
    filterTag,
    filterMerchant,
    filterAccountId,
    filterType,
    hideAdjustments,
    sortBy,
    categories,
    accounts,
    merchantAliasRules,
    catMap,
    accMap
  ]);

  // 仅当当前结果存在余额校准记录时按需查询对应分录正负方向，无校准记录时零额外查询开销
  const adjustmentTxIds = useMemo(
    () => filteredTxs.filter((tx) => tx.type === 'adjustment').map((tx) => tx.id),
    [filteredTxs]
  );
  const adjustmentTxIdsKey = adjustmentTxIds.join(',');
  const adjDeltaMap =
    useLiveQuery(async () => {
      if (adjustmentTxIds.length === 0) return new Map<string, number>();
      const entries = await db.ledgerEntries.where('transactionId').anyOf(adjustmentTxIds).toArray();
      const map = new Map<string, number>();
      for (const e of entries) {
        map.set(e.transactionId, (map.get(e.transactionId) ?? 0) + e.deltaCents);
      }
      return map;
    }, [adjustmentTxIdsKey]) ?? new Map<string, number>();

  const hasActiveFilters = Boolean(
    keyword.trim() || filterTag || filterMerchant || filterAccountId || filterType || hideAdjustments
  );

  const resetAllFilters = () => {
    setKeyword('');
    setFilterTag('');
    setFilterMerchant('');
    setFilterAccountId('');
    setFilterType('');
    setHideAdjustments(false);
  };

  const groupedByDate = useMemo(() => {
    const groups: Array<{
      date: string;
      items: Transaction[];
      dayExpenseCents: number;
      dayIncomeCents: number;
    }> = [];
    const map = new Map<string, (typeof groups)[number]>();

    for (const tx of filteredTxs) {
      let g = map.get(tx.date);
      if (!g) {
        g = { date: tx.date, items: [], dayExpenseCents: 0, dayIncomeCents: 0 };
        map.set(tx.date, g);
        groups.push(g);
      }
      g.items.push(tx);
      if (tx.type === 'expense') g.dayExpenseCents += tx.amountCents;
      else if (tx.type === 'refund') g.dayExpenseCents -= tx.amountCents;
      else if (tx.type === 'repay_out') g.dayExpenseCents += tx.interestCents ?? 0;
      else if (tx.type === 'income') g.dayIncomeCents += tx.amountCents;
      else if (tx.type === 'repay_in') g.dayIncomeCents += tx.interestCents ?? 0;
    }

    const timeOrder = sortBy === 'date_asc' ? 'asc' : 'desc';
    for (const g of groups) {
      g.items = sortDailyTransactionsByCategory(g.items, catMap, timeOrder);
    }

    return groups;
  }, [filteredTxs, catMap, sortBy]);

  const visibleFlatTxs = useMemo(
    () => filteredTxs.slice(0, visibleLimit),
    [filteredTxs, visibleLimit]
  );

  // 按日分组分批渲染：保留跨截断点的完整单日卡片，避免同一天被腰斩
  const visibleDateGroups = useMemo(() => {
    const groups: typeof groupedByDate = [];
    let shownCount = 0;
    for (const g of groupedByDate) {
      groups.push(g);
      shownCount += g.items.length;
      if (shownCount >= visibleLimit) break;
    }
    return { groups, shownCount };
  }, [groupedByDate, visibleLimit]);

  const visibleSelectedIds = useMemo(() => {
    if (!batchMode) return [];
    return filteredTxs.filter((tx) => selectedIds.has(tx.id)).map((tx) => tx.id);
  }, [batchMode, filteredTxs, selectedIds]);

  const allFilteredSelected =
    filteredTxs.length > 0 && visibleSelectedIds.length === filteredTxs.length;

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredTxs.map((t) => t.id)));
    }
  };

  const handleBatchApplyCategory = async () => {
    if (visibleSelectedIds.length === 0 || !batchCategoryId) return;
    setBatchSubmitting(true);
    try {
      const res = await batchUpdateTransactions(visibleSelectedIds, { categoryId: batchCategoryId });
      onToast?.(
        res.skippedCount > 0
          ? `已修改 ${res.updatedCount} 笔分类，跳过 ${res.skippedCount} 笔不适用记录`
          : `已批量修改 ${res.updatedCount} 笔流水的分类`,
        res.updatedCount > 0 ? 'success' : 'info'
      );
      exitBatchMode();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '批量改分类失败', 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleBatchApplyMerchant = async (clearMerchant = false) => {
    if (visibleSelectedIds.length === 0) return;
    const val = clearMerchant ? '' : batchMerchantInput.trim();
    if (!clearMerchant && !val) {
      onToast?.('请输入商户/品牌名，或点击「清空商户」', 'error');
      return;
    }
    setBatchSubmitting(true);
    try {
      const res = await batchUpdateTransactions(visibleSelectedIds, { merchant: val });
      onToast?.(
        res.skippedCount > 0
          ? `${clearMerchant ? '已清空' : '已更新'} ${res.updatedCount} 笔商户，跳过 ${res.skippedCount} 笔校准/借贷记录`
          : `${clearMerchant ? '已批量清空' : '已批量更新'} ${res.updatedCount} 笔流水的商户`,
        res.updatedCount > 0 ? 'success' : 'info'
      );
      exitBatchMode();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '批量改商户失败', 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleBatchApplyTags = async () => {
    if (visibleSelectedIds.length === 0) return;
    const parsedTags = batchTagsInput
      .split(/[\s,，#]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsedTags.length === 0) {
      onToast?.('请输入至少一个标签名称', 'error');
      return;
    }
    setBatchSubmitting(true);
    try {
      const res = await batchUpdateTransactions(visibleSelectedIds, { addTags: parsedTags });
      onToast?.(
        res.skippedCount > 0
          ? `已为 ${res.updatedCount} 笔流水追加标签，跳过 ${res.skippedCount} 笔校准/借贷记录`
          : `已为 ${res.updatedCount} 笔流水追加标签`,
        res.updatedCount > 0 ? 'success' : 'info'
      );
      exitBatchMode();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '批量加标签失败', 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleBatchDelete = async () => {
    if (visibleSelectedIds.length === 0) return;
    if (
      !window.confirm(
        `确认批量删除已选的 ${visibleSelectedIds.length} 笔流水？（借贷与已报销流水将自动跳过保护，普通关联记录会自动解除关联）`
      )
    ) {
      return;
    }
    setBatchSubmitting(true);
    try {
      const res = await batchDeleteTransactions(visibleSelectedIds);
      const parts = [`已删除 ${res.deletedCount} 笔流水`];
      if (res.unlinkedCount > 0) parts.push(`解除 ${res.unlinkedCount} 处模块关联`);
      if (res.skippedCount > 0) parts.push(`跳过 ${res.skippedCount} 笔受保护记录`);
      onToast?.(parts.join('，'), res.deletedCount > 0 ? 'success' : 'info');
      exitBatchMode();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '批量删除失败', 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  const handleToggleMerchantChip = (rawMerchant: string) => {
    const normalized = normalizeMerchantName(rawMerchant, merchantAliasRules) ?? rawMerchant;
    setFilterMerchant((prev) => (prev === normalized ? '' : normalized));
  };

  const handleRowClick = (tx: Transaction) => {
    if (batchMode) {
      toggleSelectId(tx.id);
      return;
    }
    if (tx.debtId) {
      onOpenDebtDetail(tx.debtId);
      return;
    }
    if (tx.type === 'adjustment') {
      const accName = tx.accountId ? (accMap.get(tx.accountId)?.name ?? '账户') : '账户';
      const delta = adjDeltaMap.get(tx.id);
      const dirLabel =
        delta !== undefined
          ? delta >= 0
            ? `调增 +${formatMoney(delta)}`
            : `调减 -${formatMoney(Math.abs(delta))}`
          : formatMoney(tx.amountCents);
      const ok = window.confirm(
        `余额校准记录详情\n账户：${accName}\n日期：${tx.date}\n变动：${dirLabel}\n备注：${tx.note || '余额校准'}\n\n确认删除该条余额校准记录并回退账户余额吗？`
      );
      if (!ok) return;
      void deleteTransactionWithSnapshot(tx.id)
        .then((snapshot) => {
          if (onDeletedWithUndo) {
            onDeletedWithUndo(snapshot);
          } else {
            onToast?.('已删除该条余额校准记录', 'info');
          }
        })
        .catch((err) => {
          onToast?.(err instanceof Error ? err.message : '删除失败', 'error');
        });
      return;
    }
    onEditTransaction(tx);
  };

  const renderTxMeta = (tx: Transaction) => {
    const cat = tx.categoryId ? catMap.get(tx.categoryId) : undefined;
    const acc = tx.accountId ? accMap.get(tx.accountId) : undefined;
    const toAcc = tx.toAccountId ? accMap.get(tx.toAccountId) : undefined;

    if (tx.type === 'transfer') {
      return {
        title: tx.note || '账户转账',
        subtitle: `${acc?.name ?? '账户'} → ${toAcc?.name ?? '账户'}`,
        icon: 'ArrowRightLeft',
        color: '#3b82f6',
        amountText: maskAmount(formatMoney(tx.amountCents), hideAmounts),
        amountClass: 'text-blue-600 dark:text-blue-400'
      };
    }

    if (tx.type === 'lend' || tx.type === 'borrow' || tx.type === 'repay_in' || tx.type === 'repay_out') {
      const labelMap = {
        lend: '借出',
        borrow: '借入',
        repay_in: '收回借款',
        repay_out: '归还借款'
      } as const;
      const isOut = tx.type === 'lend' || tx.type === 'repay_out';
      return {
        title: tx.note || labelMap[tx.type],
        subtitle: `${labelMap[tx.type]} · ${acc?.name ?? '未联动账户'}${tx.interestCents ? ` · 含息${maskAmount(formatMoney(tx.interestCents), hideAmounts)}` : ''}`,
        icon: 'Wallet',
        color: isOut ? '#f59e0b' : '#10b981',
        amountText: maskAmount(`${isOut ? '-' : '+'}${formatMoney(tx.amountCents)}`, hideAmounts),
        amountClass: isOut ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'
      };
    }

    if (tx.type === 'adjustment') {
      const delta = adjDeltaMap.get(tx.id);
      const hasDelta = delta !== undefined && delta !== 0;
      const isPositive = hasDelta && delta > 0;
      const rawAmountText = hasDelta
        ? `${isPositive ? '调增 +' : '调减 -'}${formatMoney(Math.abs(delta))}`
        : formatMoney(tx.amountCents);
      return {
        title: tx.note || '余额校准',
        subtitle: `系统校准 · ${acc?.name ?? '账户'}`,
        icon: 'SlidersHorizontal',
        color: '#64748b',
        amountText: maskAmount(rawAmountText, hideAmounts),
        amountClass: hasDelta
          ? isPositive
            ? 'text-emerald-600 dark:text-emerald-400'
            : 'text-rose-600 dark:text-rose-400'
          : 'text-slate-500'
      };
    }

    const isRefund = tx.type === 'refund';
    const isIncome = tx.type === 'income';
    const catDisplay = formatCategoryDisplayName(tx.categoryId, catMap);
    return {
      title: tx.note || cat?.name || (isIncome ? '收入' : '支出'),
      subtitle: `${catDisplay}${isRefund ? '(退款)' : ''} · ${acc?.name ?? '账户'}`,
      icon: cat?.icon ?? 'MoreHorizontal',
      color: cat?.color ?? '#64748b',
      amountText: maskAmount(`${isIncome || isRefund ? '+' : '-'}${formatMoney(tx.amountCents)}`, hideAmounts),
      amountClass: isIncome
        ? 'text-emerald-600 dark:text-emerald-400'
        : isRefund
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-slate-900 dark:text-slate-100'
    };
  };

  return (
    <div className="px-4 pt-3 pb-36 space-y-4">
      {/* 顶部月份切换 + 排序筛选 + 设置 */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center surface-card rounded-2xl px-1 py-1 shrink-0">
          <button
            type="button"
            onClick={() => onChangeMonth(shiftMonth(month, -1))}
            className="p-1.5 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            aria-label="上个月"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-[13px] font-extrabold tracking-tight px-1 text-slate-900 dark:text-white whitespace-nowrap tabular-nums">
            {formatMonthLabel(month)}
          </span>
          <button
            type="button"
            onClick={() => onChangeMonth(shiftMonth(month, 1))}
            className="p-1.5 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            aria-label="下个月"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <label className="flex items-center gap-1 surface-card rounded-2xl px-2 py-2 text-[11px] font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
            <ArrowUpDown className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as TxSortKey)}
              className="bg-transparent outline-none"
              aria-label="账单排序方式"
            >
              <option value="date_desc">时间新→旧</option>
              <option value="date_asc">时间旧→新</option>
              <option value="amount_desc">金额高→低</option>
              <option value="amount_asc">金额低→高</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`p-2 rounded-2xl transition shrink-0 ${
              showFilters || keyword || filterTag || filterMerchant || filterAccountId || filterType || hideAdjustments
                ? 'bg-emerald-500 text-white shadow-sm'
                : 'surface-card text-slate-600 dark:text-slate-300'
            }`}
            aria-label="搜索与筛选"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="p-2 rounded-2xl surface-card text-slate-600 dark:text-slate-300 active:scale-95 transition shrink-0"
            aria-label="打开设置与数据"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 极简通透白卡 · 月度总览 */}
      <div className="hero-minimal rounded-[22px] p-5 space-y-4">
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-medium text-slate-400">本月净支出</span>
              {paceMetrics.momDeltaPercent !== null && (
                <span
                  className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md tabular-nums ${
                    paceMetrics.momDeltaPercent <= 0
                      ? 'bg-[#00A087]/10 text-[#00A087] dark:text-[#19B89D]'
                      : 'bg-[#E64B35]/10 text-[#E64B35] dark:text-[#F06550]'
                  }`}
                >
                  较上月{paceMetrics.isCurrentMonth ? '同期' : ''}{' '}
                  {paceMetrics.momDeltaPercent > 0 ? `+${paceMetrics.momDeltaPercent}%` : `${paceMetrics.momDeltaPercent}%`}
                </span>
              )}
            </div>
            <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
          </div>
          <div className="text-[34px] leading-tight font-extrabold text-slate-900 dark:text-white mt-1">
            <MoneyDisplay cents={summary.netExpenseCents} hidden={hideAmounts} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 pt-3.5 border-t border-slate-100 dark:border-slate-800">
          <div>
            <div className="text-[11px] font-medium text-slate-400">本月收入</div>
            <div className="text-base font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
              <MoneyDisplay cents={summary.netIncomeCents} hidden={hideAmounts} />
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-400">本月结余</div>
            <div className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
              <MoneyDisplay cents={summary.balanceCents} hidden={hideAmounts} showSign />
            </div>
          </div>
        </div>

        {/* 预算迷你进度条 */}
        {budgetProgress.total ? (
          <button
            type="button"
            onClick={onOpenBudgetSettings}
            className="w-full text-left bg-slate-50 dark:bg-slate-800/70 rounded-xl p-3 space-y-1.5 active:scale-[0.99] transition"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                月总预算 {maskAmount(formatMoney(budgetProgress.total.budgetCents, { compact: true }), hideAmounts)}
              </span>
              <span
                className={`font-bold ${
                  budgetProgress.total.status === 'exceeded'
                    ? 'text-rose-500'
                    : budgetProgress.total.status === 'warning'
                      ? 'text-amber-500'
                      : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {budgetProgress.total.status === 'exceeded'
                  ? `超支 ${maskAmount(formatMoney(Math.abs(budgetProgress.total.remainingCents)), hideAmounts)}`
                  : `剩余 ${maskAmount(formatMoney(budgetProgress.total.remainingCents), hideAmounts)}`}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-200/80 dark:bg-slate-700 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  budgetProgress.total.status === 'exceeded'
                    ? 'bg-rose-500'
                    : budgetProgress.total.status === 'warning'
                      ? 'bg-amber-400'
                      : 'bg-emerald-500'
                }`}
                style={{ width: `${budgetProgress.total.barPercent}%` }}
              />
            </div>
            {paceMetrics.isCurrentMonth && paceMetrics.dailyAvailableCents !== null && (
              <div className="text-[11px] text-slate-400 flex items-center justify-between tabular-nums pt-0.5">
                <span>本月剩 {paceMetrics.remainingDays} 天</span>
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  {paceMetrics.dailyAvailableCents > 0
                    ? `日均可花 ${maskAmount(formatMoney(paceMetrics.dailyAvailableCents), hideAmounts)}`
                    : '预算已用尽，建议放缓非刚需消费'}
                </span>
              </div>
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenBudgetSettings}
            className="text-xs font-medium text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition"
          >
            + 设置本月预算
          </button>
        )}
      </div>

      {/* 可折叠「今日提醒条」（零待办时完全隐藏，手动折叠按天记忆） */}
      {todayReminders.totalCount > 0 && (
        <div className="surface-card rounded-2xl px-3.5 py-2.5 space-y-2">
          <button
            type="button"
            onClick={toggleReminderCollapsed}
            className="w-full flex items-center justify-between gap-2 text-left"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-4 h-4 text-amber-500 shrink-0" />
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                今日提醒 · {todayReminders.totalCount} 项待处理
              </span>
            </div>
            <span className="text-[11px] font-semibold text-slate-400 flex items-center gap-0.5 shrink-0">
              {reminderCollapsed ? '展开' : '收起'}
              {reminderCollapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </span>
          </button>

          {!reminderCollapsed && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {todayReminders.items.map((item) => {
                const toneClass =
                  item.tone === 'violet'
                    ? 'bg-violet-50 text-violet-700 border-violet-200/80 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800'
                    : item.tone === 'rose'
                      ? 'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                      : item.tone === 'blue'
                        ? 'bg-blue-50 text-blue-700 border-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800'
                        : item.tone === 'amber'
                          ? 'bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800';
                return (
                  <button
                    key={item.category}
                    type="button"
                    onClick={() => onOpenReminderCategory?.(item.category)}
                    title={item.detail}
                    className={`px-2.5 py-1 rounded-full border text-[11px] font-bold flex items-center gap-1 active:scale-95 transition ${toneClass}`}
                  >
                    <span>{item.label}</span>
                    <ChevronRight className="w-3 h-3 opacity-70" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 极简轻量化单行待报销提醒条 */}
      {pendingReimburseStats.count > 0 && (
        <button
          type="button"
          onClick={onOpenReimburseTab}
          className="w-full px-3.5 py-2.5 surface-card rounded-2xl flex items-center justify-between gap-2 text-left active:scale-[0.99] transition"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Receipt className="w-4 h-4 text-emerald-500 shrink-0" />
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">
              待报销 {pendingReimburseStats.count} 笔 ·{' '}
              <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                {maskAmount(formatMoney(pendingReimburseStats.totalCents), hideAmounts)}
              </span>
            </span>
          </div>
          <span className="text-[11px] font-semibold text-slate-400 flex items-center gap-0.5 shrink-0">
            去处理
            <ChevronRight className="w-3.5 h-3.5" />
          </span>
        </button>
      )}

      {/* 常驻显眼搜索栏 + 轻量批量模式切换 */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-2 surface-card rounded-2xl px-3.5 py-2.5">
            <Search className="w-4 h-4 text-emerald-500 shrink-0" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索备注、商户、分类、账户或 #标签..."
              className="flex-1 min-w-0 bg-transparent text-xs outline-none text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => setKeyword('')}
                className="p-0.5 text-slate-400 hover:text-slate-600"
                aria-label="清空搜索"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (batchMode) exitBatchMode();
              else setBatchMode(true);
            }}
            className={`px-3 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-1 shrink-0 transition active:scale-95 ${
              batchMode
                ? 'bg-slate-900 text-white dark:bg-emerald-500 dark:text-white shadow-sm'
                : 'surface-card text-slate-600 dark:text-slate-300'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>{batchMode ? '完成' : '批量'}</span>
          </button>
        </div>

        {/* 批量选择顶部控制条 */}
        {batchMode && (
          <div className="rounded-2xl bg-slate-900 dark:bg-slate-800 text-white px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <button
              type="button"
              onClick={toggleSelectAllFiltered}
              className="font-bold text-emerald-400 active:opacity-80"
            >
              {allFilteredSelected
                ? '取消全选'
                : `全选当前筛选（${filteredTxs.length} 条）`}
            </button>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-[11px] text-slate-300 tabular-nums">
                已选 <strong className="text-white">{visibleSelectedIds.length}</strong> 笔
              </span>
              <button
                type="button"
                onClick={exitBatchMode}
                className="text-[11px] text-slate-300 hover:text-white"
              >
                退出
              </button>
            </div>
          </div>
        )}

        {keyword.trim() && !filterTag && !filterMerchant && (
          <div className="flex items-center justify-between px-1 text-[11px]">
            <span className="text-slate-500">
              在{searchAllMonths ? '全部月份' : formatMonthLabel(month)}中找到{' '}
              <strong className="text-slate-900 dark:text-white">{filteredTxs.length}</strong> 笔账单
            </span>
            <button
              type="button"
              onClick={() => setSearchAllMonths((v) => !v)}
              className="font-bold text-emerald-600 dark:text-emerald-400 underline underline-offset-2"
            >
              {searchAllMonths ? `仅看 ${formatMonthLabel(month)}` : '搜全部月份 →'}
            </button>
          </div>
        )}

        {/* 专项事件 #标签 快捷筛选条（有带标签账单时自动展示） */}
        {allTagSummaries.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            <span className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-bold text-slate-400 pl-0.5">
              <Hash className="w-3 h-3 text-indigo-500" />
              专项
            </span>
            {allTagSummaries.slice(0, 12).map((ts) => {
              const active = filterTag === ts.tag;
              return (
                <button
                  key={ts.tag}
                  type="button"
                  onClick={() => setFilterTag((prev) => (prev === ts.tag ? '' : ts.tag))}
                  className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold transition ${
                    active
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  #{ts.tag} ({ts.count})
                </button>
              );
            })}
          </div>
        )}

        {/* 选中某专项标签时的跨月汇总卡 */}
        {activeTagStat && (
          <div className="rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200/80 dark:border-indigo-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-indigo-900 dark:text-indigo-100 flex items-center gap-1.5">
                <span>#{activeTagStat.tag} 专项汇总（全周期 {activeTagStat.count} 笔）</span>
              </div>
              <div className="text-[11px] text-indigo-700 dark:text-indigo-300 mt-0.5 tabular-nums">
                净支出 <strong>{maskAmount(formatMoney(activeTagStat.netExpenseCents), hideAmounts)}</strong>
                {activeTagStat.netIncomeCents !== 0 && (
                  <> · 净收入 <strong>{maskAmount(formatMoney(activeTagStat.netIncomeCents), hideAmounts)}</strong></>
                )}
                {' · '}
                {activeTagStat.firstDate === activeTagStat.lastDate
                  ? activeTagStat.firstDate
                  : `${activeTagStat.firstDate} ~ ${activeTagStat.lastDate}`}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFilterTag('')}
              className="shrink-0 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-300 text-[11px] font-bold border border-indigo-200 dark:border-indigo-800"
            >
              退出筛选
            </button>
          </div>
        )}

        {/* 选中某商户时的跨月汇总卡 */}
        {activeMerchantStat && (
          <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-emerald-900 dark:text-emerald-100 flex items-center gap-1.5">
                <Store className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="truncate">{activeMerchantStat.merchant} 消费汇总（全周期 {activeMerchantStat.count} 笔）</span>
              </div>
              <div className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-0.5 tabular-nums">
                净支出 <strong>{maskAmount(formatMoney(activeMerchantStat.netExpenseCents), hideAmounts)}</strong>
                {' · '}均单 <strong>{maskAmount(formatMoney(activeMerchantStat.avgCents), hideAmounts)}</strong>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFilterMerchant('')}
              className="shrink-0 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-300 text-[11px] font-bold border border-emerald-200 dark:border-emerald-800"
            >
              退出筛选
            </button>
          </div>
        )}
      </div>

      {/* 折叠高级筛选栏（按账户/类型/隐藏校准） */}
      {showFilters && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-3 border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <select
              value={filterAccountId}
              onChange={(e) => setFilterAccountId(e.target.value)}
              className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none"
            >
              <option value="">全部账户</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none"
            >
              <option value="">全部类型</option>
              <option value="expense">支出</option>
              <option value="income">收入</option>
              <option value="refund">退款</option>
              <option value="transfer">转账</option>
              <option value="lend">借出</option>
              <option value="borrow">借入</option>
              <option value="repay_in">收回借款</option>
              <option value="repay_out">归还借款</option>
              <option value="adjustment">余额校准</option>
            </select>
          </div>
          <label className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 cursor-pointer px-1">
            <span>隐藏「余额校准」系统记录</span>
            <input
              type="checkbox"
              checked={hideAdjustments}
              onChange={(e) => setHideAdjustments(e.target.checked)}
              className="w-4 h-4 accent-emerald-500"
            />
          </label>
        </div>
      )}

      {/* 账单明细：按时间排序时按日分组，按金额排序时平铺排行展示 */}
      {filteredTxs.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-10 text-center border border-slate-100 dark:border-slate-800 space-y-2.5">
          <div className="text-sm font-semibold text-slate-600 dark:text-slate-300">
            {hasActiveFilters ? '当前筛选条件下暂无匹配账单' : '本月暂无账单记录'}
          </div>
          <p className="text-xs text-slate-400">
            {hasActiveFilters
              ? '可尝试放宽关键词、关闭账户/类型/商户筛选，或切换搜索全部月份'
              : '点击底部「+」手动记一笔，或点右下角用 AI 一句话/截图快速记账'}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-bold active:scale-95 transition"
            >
              一键清空筛选
            </button>
          )}
        </div>
      ) : sortBy === 'amount_desc' || sortBy === 'amount_asc' ? (
        <div className="space-y-3">
          <div className="surface-card rounded-[22px] overflow-hidden">
            <div className="px-4 py-3 bg-slate-50/80 dark:bg-white/[0.025] border-b border-black/[0.045] dark:border-white/[0.06] flex items-center justify-between gap-2">
              <span className="text-[15px] font-extrabold text-slate-900 dark:text-white truncate">
                {sortBy === 'amount_desc' ? '按金额从大到小' : '按金额从小到大'}
              </span>
              <span className="text-xs font-semibold text-slate-400 shrink-0 tabular-nums">
                共 {filteredTxs.length} 笔
              </span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {visibleFlatTxs.map((tx) => {
                const meta = renderTxMeta(tx);
                const isSelected = batchMode && selectedIds.has(tx.id);
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => handleRowClick(tx)}
                    className={`w-full px-4 py-3 flex items-center gap-3 text-left transition ${
                      isSelected
                        ? 'bg-emerald-50/70 dark:bg-emerald-950/35'
                        : 'active:bg-slate-50 dark:active:bg-slate-800/60'
                    }`}
                  >
                    {batchMode && (
                      <span
                        className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                          isSelected
                            ? 'bg-emerald-500 border-emerald-500 text-white'
                            : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                        }`}
                      >
                        {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.6]" />}
                      </span>
                    )}
                    <div
                      className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: `${meta.color}14`, color: meta.color }}
                    >
                      <DynamicIcon name={meta.icon} className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {meta.title}
                      </div>
                      <div className="text-xs text-slate-400 truncate mt-0.5 flex items-center gap-1 flex-wrap">
                        <span>{tx.date} · {meta.subtitle}</span>
                        {tx.merchant && (
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleMerchantChip(tx.merchant!);
                            }}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold"
                          >
                            <Store className="w-2.5 h-2.5" />
                            {tx.merchant}
                          </span>
                        )}
                        {(tx.tags ?? []).map((t) => (
                          <span
                            key={t}
                            className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-semibold"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className={`text-sm font-bold tabular-nums shrink-0 ${meta.amountClass}`}>
                      {meta.amountText}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
          {filteredTxs.length > visibleFlatTxs.length && (
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 60)}
              className="w-full py-2.5 rounded-2xl surface-card text-xs font-bold text-emerald-600 dark:text-emerald-400 active:scale-[0.99] transition"
            >
              加载更多（剩余 {filteredTxs.length - visibleFlatTxs.length} 笔）
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleDateGroups.groups.map((group) => (
            <div
              key={group.date}
              className="surface-card rounded-[22px] overflow-hidden"
            >
              <div className="px-4 py-3 bg-slate-50/80 dark:bg-white/[0.025] border-b border-black/[0.045] dark:border-white/[0.06] flex items-center justify-between gap-2">
                <span className="text-[15px] font-extrabold text-slate-900 dark:text-white tracking-tight whitespace-nowrap">
                  {formatFriendlyDate(group.date)}
                </span>
                <div className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 tabular-nums">
                  {group.dayIncomeCents !== 0 && (
                    <span className="inline-flex items-baseline gap-1">
                      <span className="text-[11px] font-semibold text-emerald-600/80 dark:text-emerald-400/80">收</span>
                      <span className="text-[15px] font-extrabold text-emerald-600 dark:text-emerald-400">
                        {maskAmount(formatMoney(group.dayIncomeCents), hideAmounts)}
                      </span>
                    </span>
                  )}
                  {group.dayExpenseCents !== 0 && (
                    <span className="inline-flex items-baseline gap-1">
                      <span className="text-[11px] font-semibold text-rose-500/80 dark:text-rose-400/80">支</span>
                      <span className="text-[15px] font-extrabold text-rose-600 dark:text-rose-400">
                        {maskAmount(formatMoney(group.dayExpenseCents), hideAmounts)}
                      </span>
                    </span>
                  )}
                </div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {(() => {
                  const normalItems = group.items.filter((t) => t.type !== 'adjustment');
                  const adjItems = group.items.filter((t) => t.type === 'adjustment');
                  const shouldFoldAdj = adjItems.length >= 2 && !expandedAdjustDates[group.date];
                  const visibleItems = shouldFoldAdj ? normalItems : group.items;

                  return (
                    <>
                      {visibleItems.map((tx) => {
                        const meta = renderTxMeta(tx);
                        const isSelected = batchMode && selectedIds.has(tx.id);
                        return (
                          <button
                            key={tx.id}
                            type="button"
                            onClick={() => handleRowClick(tx)}
                            className={`w-full px-4 py-3 flex items-center gap-3 text-left transition ${
                              isSelected
                                ? 'bg-emerald-50/70 dark:bg-emerald-950/35'
                                : 'active:bg-slate-50 dark:active:bg-slate-800/60'
                            }`}
                          >
                            {batchMode && (
                              <span
                                className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                                  isSelected
                                    ? 'bg-emerald-500 border-emerald-500 text-white'
                                    : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                                }`}
                              >
                                {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.6]" />}
                              </span>
                            )}
                            <div
                              className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                              style={{ backgroundColor: `${meta.color}14`, color: meta.color }}
                            >
                              <DynamicIcon name={meta.icon} className="w-5 h-5" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {meta.title}
                              </div>
                              <div className="text-xs text-slate-400 truncate mt-0.5 flex items-center gap-1 flex-wrap">
                                <span>
                                  {meta.subtitle}
                                  {tx.time ? ` · ${tx.time}` : ''}
                                </span>
                                {tx.merchant && (
                                  <span
                                    role="button"
                                    tabIndex={0}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleToggleMerchantChip(tx.merchant!);
                                    }}
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold"
                                  >
                                    <Store className="w-2.5 h-2.5" />
                                    {tx.merchant}
                                  </span>
                                )}
                                {(tx.tags ?? []).map((t) => (
                                  <span
                                    key={t}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-semibold"
                                  >
                                    #{t}
                                  </span>
                                ))}
                              </div>
                            </div>
                            <div className={`text-sm font-bold tabular-nums shrink-0 ${meta.amountClass}`}>
                              {meta.amountText}
                            </div>
                          </button>
                        );
                      })}
                      {adjItems.length >= 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedAdjustDates((prev) => ({ ...prev, [group.date]: !prev[group.date] }))
                          }
                          className="w-full px-4 py-2.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 bg-slate-50/50 dark:bg-slate-800/30 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 transition"
                        >
                          <span className="flex items-center gap-2">
                            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
                            <span>系统余额校准（共 {adjItems.length} 笔）</span>
                          </span>
                          <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                            {shouldFoldAdj ? '展开查看' : '收起'}
                          </span>
                        </button>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          ))}
          {filteredTxs.length > visibleDateGroups.shownCount && (
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 60)}
              className="w-full py-2.5 rounded-2xl surface-card text-xs font-bold text-emerald-600 dark:text-emerald-400 active:scale-[0.99] transition"
            >
              加载更多（剩余 {filteredTxs.length - visibleDateGroups.shownCount} 笔）
            </button>
          )}
        </div>
      )}

      {/* 右下角清晰悬浮 AI 快记胶囊（批量模式下隐藏避免遮挡底部操作栏） */}
      {!batchMode && (
        <button
          type="button"
          onClick={onOpenAI}
          className="fixed right-4 bottom-20 z-30 h-11 px-4 rounded-full bg-slate-900 dark:bg-emerald-500 text-white shadow-lg shadow-black/20 dark:shadow-emerald-500/25 flex items-center gap-1.5 active:scale-95 transition"
          aria-label="AI 识别快记"
        >
          <Sparkles className="w-4 h-4 text-emerald-400 dark:text-white" />
          <span className="text-xs font-bold">AI 快记</span>
        </button>
      )}

      {/* 批量模式底部悬浮操作栏（z-[45] 覆盖底部导航栏，含 safe-pb） */}
      {batchMode && (
        <div className="fixed bottom-0 left-0 right-0 z-[45] bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border-t border-slate-200 dark:border-slate-800 shadow-2xl safe-pb">
          <div className="max-w-lg mx-auto px-3 py-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px] px-1">
              <span className="font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                已选择 {visibleSelectedIds.length} 笔流水
              </span>
              <span className="text-slate-400">余额校准与借贷记录将自动跳过</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              <button
                type="button"
                disabled={visibleSelectedIds.length === 0 || batchSubmitting}
                onClick={() => {
                  setBatchCatTab('expense');
                  const firstChild = expenseCatTree[0]?.children[0]?.id ?? expenseCatTree[0]?.parent.id ?? '';
                  setBatchCategoryId(firstChild);
                  setBatchAction('category');
                }}
                className="py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-[11px] font-bold flex flex-col items-center gap-1 disabled:opacity-40 active:scale-95 transition"
              >
                <FolderKanban className="w-4 h-4 text-blue-500" />
                <span>改分类</span>
              </button>
              <button
                type="button"
                disabled={visibleSelectedIds.length === 0 || batchSubmitting}
                onClick={() => {
                  setBatchMerchantInput('');
                  setBatchAction('merchant');
                }}
                className="py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-[11px] font-bold flex flex-col items-center gap-1 disabled:opacity-40 active:scale-95 transition"
              >
                <Store className="w-4 h-4 text-emerald-500" />
                <span>改商户</span>
              </button>
              <button
                type="button"
                disabled={visibleSelectedIds.length === 0 || batchSubmitting}
                onClick={() => {
                  setBatchTagsInput('');
                  setBatchAction('tags');
                }}
                className="py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-[11px] font-bold flex flex-col items-center gap-1 disabled:opacity-40 active:scale-95 transition"
              >
                <Tag className="w-4 h-4 text-indigo-500" />
                <span>加标签</span>
              </button>
              <button
                type="button"
                disabled={visibleSelectedIds.length === 0 || batchSubmitting}
                onClick={() => void handleBatchDelete()}
                className="py-2 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 text-[11px] font-bold flex flex-col items-center gap-1 disabled:opacity-40 active:scale-95 transition"
              >
                <Trash2 className="w-4 h-4" />
                <span>批量删除</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 批量操作子抽屉：改分类 / 改商户 / 加标签 */}
      {batchAction && (
        <div
          className="fixed inset-0 z-[55] bg-black/50 flex items-end sm:items-center justify-center pt-10"
          onClick={() => setBatchAction(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[82dvh] flex flex-col space-y-3.5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                {batchAction === 'category'
                  ? `批量改分类（已选 ${visibleSelectedIds.length} 笔）`
                  : batchAction === 'merchant'
                    ? `批量改商户（已选 ${visibleSelectedIds.length} 笔）`
                    : `批量追加标签（已选 ${visibleSelectedIds.length} 笔）`}
              </h3>
              <button type="button" onClick={() => setBatchAction(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            {batchAction === 'category' && (
              <>
                <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
                  {(
                    [
                      { id: 'expense', label: '支出 / 退款分类' },
                      { id: 'income', label: '收入分类' }
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setBatchCatTab(t.id);
                        const tree = t.id === 'expense' ? expenseCatTree : incomeCatTree;
                        setBatchCategoryId(tree[0]?.children[0]?.id ?? tree[0]?.parent.id ?? '');
                      }}
                      className={`py-1.5 rounded-lg transition ${
                        batchCatTab === t.id
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-500'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
                  {(batchCatTab === 'expense' ? expenseCatTree : incomeCatTree).map((group) => (
                    <div key={group.parent.id} className="space-y-1.5">
                      <div className="text-[11px] font-bold text-slate-400">{group.parent.name}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {(group.children.length > 0 ? group.children : [group.parent]).map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => setBatchCategoryId(cat.id)}
                            className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold transition ${
                              batchCategoryId === cat.id
                                ? 'bg-emerald-500 text-white shadow-sm'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {cat.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={!batchCategoryId || batchSubmitting}
                  onClick={() => void handleBatchApplyCategory()}
                  className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold disabled:opacity-50"
                >
                  {batchSubmitting ? '正在更新...' : '确认修改分类（自动跳过不匹配类型）'}
                </button>
              </>
            )}

            {batchAction === 'merchant' && (
              <>
                <div className="space-y-2">
                  <input
                    type="text"
                    value={batchMerchantInput}
                    onChange={(e) => setBatchMerchantInput(e.target.value)}
                    placeholder="输入目标商户/品牌（如：瑞幸、食堂、Steam）..."
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                  {merchantSuggestions.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-slate-400">历史高频商户快捷点选</div>
                      <div className="flex flex-wrap gap-1.5">
                        {merchantSuggestions.map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setBatchMerchantInput(m)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                              batchMerchantInput === m
                                ? 'bg-emerald-500 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={batchSubmitting}
                    onClick={() => void handleBatchApplyMerchant(true)}
                    className="py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold"
                  >
                    清空商户
                  </button>
                  <button
                    type="button"
                    disabled={!batchMerchantInput.trim() || batchSubmitting}
                    onClick={() => void handleBatchApplyMerchant(false)}
                    className="col-span-2 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold disabled:opacity-50"
                  >
                    {batchSubmitting ? '正在更新...' : '应用商户（自动别名归一化）'}
                  </button>
                </div>
              </>
            )}

            {batchAction === 'tags' && (
              <>
                <div className="space-y-2">
                  <input
                    type="text"
                    value={batchTagsInput}
                    onChange={(e) => setBatchTagsInput(e.target.value)}
                    placeholder="输入要追加的标签（多个用空格或逗号分隔）..."
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                  {allTagSummaries.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-slate-400">已有专项标签快捷点选</div>
                      <div className="flex flex-wrap gap-1.5">
                        {allTagSummaries.slice(0, 12).map((ts) => (
                          <button
                            key={ts.tag}
                            type="button"
                            onClick={() =>
                              setBatchTagsInput((prev) =>
                                prev.trim() ? `${prev.trim()} ${ts.tag}` : ts.tag
                              )
                            }
                            className="px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold"
                          >
                            #{ts.tag}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={!batchTagsInput.trim() || batchSubmitting}
                  onClick={() => void handleBatchApplyTags()}
                  className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
                >
                  {batchSubmitting ? '正在追加...' : '确认追加标签（保留原有标签）'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
