import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  BadgeCheck,
  Laptop,
  Plus,
  RotateCcw,
  ShieldCheck,
  Tag,
  Trash2,
  Wrench,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type { GearItem, GearStatus } from '../../types';
import {
  addGearExtraCost,
  computeGearMetrics,
  computeGearOverview,
  createGearItem,
  DEFAULT_GEAR_EXPENSE_CATEGORY_ID,
  deleteGearItem,
  GEAR_STATUS_LABELS,
  GEAR_TAGS,
  logGearUsage,
  removeGearExtraCost,
  undoLastGearUsage,
  updateGearItem,
  updateGearStatus
} from '../../services/gearService';
import { buildCategoryTree } from '../../services/catalogService';
import { getLocalDateString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { MoneyDisplay } from '../common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../common/PrivacyEyeButton';

type StatusFilter = 'active' | 'archived' | 'all';
type SortKey = 'daily_desc' | 'total_desc' | 'purchase_desc' | 'purchase_asc';

interface GearSectionProps {
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const TARGET_YEAR_PRESETS = [
  { label: '1年', days: 365 },
  { label: '2年', days: 730 },
  { label: '3年', days: 1095 },
  { label: '5年', days: 1825 }
];

export function GearSection({ hideAmounts, onToggleHideAmounts, onToast }: GearSectionProps) {
  const items =
    useLiveQuery(
      () => db.gearItems.toArray().then((list) => list.sort((a, b) => b.updatedAt - a.updatedAt)),
      []
    ) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];

  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const expenseCatTree = useMemo(() => buildCategoryTree(categories, 'expense'), [categories]);

  const todayStr = getLocalDateString();
  const overview = useMemo(() => computeGearOverview(items, todayStr), [items, todayStr]);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortKey>('daily_desc');

  // 新建 / 编辑装备表单
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [categoryLabel, setCategoryLabel] = useState<string>(GEAR_TAGS[0]);
  const [priceStr, setPriceStr] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(todayStr);
  const [warrantyEndDate, setWarrantyEndDate] = useState('');
  const [targetMode, setTargetMode] = useState<'none' | 'daily' | 'days'>('none');
  const [targetDailyStr, setTargetDailyStr] = useState('');
  const [targetDaysStr, setTargetDaysStr] = useState('');
  const [note, setNote] = useState('');
  const [syncTransaction, setSyncTransaction] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [expenseCategoryId, setExpenseCategoryId] = useState(DEFAULT_GEAR_EXPENSE_CATEGORY_ID);

  // 追加配件/保养弹窗
  const [extraTargetItem, setExtraTargetItem] = useState<GearItem | null>(null);
  const [extraTitle, setExtraTitle] = useState('');
  const [extraAmountStr, setExtraAmountStr] = useState('');
  const [extraDate, setExtraDate] = useState(todayStr);
  const [extraSyncTx, setExtraSyncTx] = useState(false);
  const [extraAccountId, setExtraAccountId] = useState('');
  const [extraCategoryId, setExtraCategoryId] = useState(DEFAULT_GEAR_EXPENSE_CATEGORY_ID);

  // 详情 & 状态变更（出二手/闲置/退役）
  const [detailId, setDetailId] = useState<string | null>(null);
  const [statusModalTarget, setStatusModalTarget] = useState<{ item: GearItem; nextStatus: GearStatus } | null>(null);
  const [statusDate, setStatusDate] = useState(todayStr);
  const [resaleStr, setResaleStr] = useState('');
  const [syncResaleIncome, setSyncResaleIncome] = useState(true);
  const [resaleAccountId, setResaleAccountId] = useState('');

  useEffect(() => {
    if (activeAccounts.length > 0) {
      if (!accountId) setAccountId(activeAccounts[0].id);
      if (!extraAccountId) setExtraAccountId(activeAccounts[0].id);
      if (!resaleAccountId) setResaleAccountId(activeAccounts[0].id);
    }
  }, [activeAccounts, accountId, extraAccountId, resaleAccountId]);

  useModalBackHandler(showForm, () => setShowForm(false), 'gear_form');
  useModalBackHandler(Boolean(extraTargetItem), () => setExtraTargetItem(null), 'gear_extra');
  useModalBackHandler(Boolean(detailId), () => setDetailId(null), 'gear_detail');
  useModalBackHandler(Boolean(statusModalTarget), () => setStatusModalTarget(null), 'gear_status');

  const detailItem = useMemo(() => items.find((i) => i.id === detailId) ?? null, [items, detailId]);

  const archivedCount = overview.idleCount + overview.soldCount + overview.retiredCount;

  const filteredItems = useMemo(() => {
    const list = items.filter((item) => {
      if (statusFilter === 'active' && item.status !== 'active') return false;
      if (statusFilter === 'archived' && item.status === 'active') return false;
      if (tagFilter && item.categoryLabel !== tagFilter) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      const ma = computeGearMetrics(a, todayStr);
      const mb = computeGearMetrics(b, todayStr);

      // 服役中列表：30天内临近过保优先置顶提醒
      if (statusFilter === 'active') {
        const wa = ma.warrantyStatus === 'expiring_soon' ? 0 : 1;
        const wb = mb.warrantyStatus === 'expiring_soon' ? 0 : 1;
        if (wa !== wb) return wa - wb;
      }

      if (sortBy === 'daily_desc') {
        return (mb.costPerDayCents ?? -1) - (ma.costPerDayCents ?? -1);
      }
      if (sortBy === 'total_desc') {
        return mb.totalInvestedCents - ma.totalInvestedCents;
      }
      if (sortBy === 'purchase_asc') {
        return a.purchaseDate.localeCompare(b.purchaseDate);
      }
      return b.purchaseDate.localeCompare(a.purchaseDate) || b.updatedAt - a.updatedAt;
    });
  }, [items, statusFilter, tagFilter, sortBy, todayStr]);

  const openCreateForm = () => {
    setEditingId(null);
    setName('');
    setCategoryLabel(GEAR_TAGS[0]);
    setPriceStr('');
    setPurchaseDate(getLocalDateString());
    setWarrantyEndDate('');
    setTargetMode('none');
    setTargetDailyStr('');
    setTargetDaysStr('');
    setNote('');
    setSyncTransaction(false);
    setShowForm(true);
  };

  const openEditForm = (item: GearItem) => {
    setEditingId(item.id);
    setName(item.name);
    setCategoryLabel(item.categoryLabel);
    setPriceStr(centsToYuanString(item.purchasePriceCents));
    setPurchaseDate(item.purchaseDate);
    setWarrantyEndDate(item.warrantyEndDate ?? '');
    if (item.targetDailyCents && item.targetDailyCents > 0) {
      setTargetMode('daily');
      setTargetDailyStr(centsToYuanString(item.targetDailyCents));
      setTargetDaysStr('');
    } else if (item.targetDays && item.targetDays > 0) {
      setTargetMode('days');
      setTargetDaysStr(String(item.targetDays));
      setTargetDailyStr('');
    } else {
      setTargetMode('none');
      setTargetDailyStr('');
      setTargetDaysStr('');
    }
    setNote(item.note);
    setSyncTransaction(false);
    setShowForm(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const purchasePriceCents = parseAmountToCents(priceStr);
      const targetDailyCents =
        targetMode === 'daily' && targetDailyStr.trim() ? parseAmountToCents(targetDailyStr) : undefined;
      const targetDays =
        targetMode === 'days' && targetDaysStr.trim() ? Math.round(Number(targetDaysStr)) : undefined;

      if (editingId) {
        await updateGearItem(editingId, {
          name,
          categoryLabel,
          purchasePriceCents,
          purchaseDate,
          warrantyEndDate: warrantyEndDate || undefined,
          targetDailyCents,
          targetDays,
          note
        });
        onToast('装备信息已更新', 'success');
      } else {
        await createGearItem({
          name,
          categoryLabel,
          purchasePriceCents,
          purchaseDate,
          warrantyEndDate: warrantyEndDate || undefined,
          targetDailyCents,
          targetDays,
          note,
          syncTransaction,
          accountId: syncTransaction ? accountId : undefined,
          expenseCategoryId: syncTransaction ? expenseCategoryId : undefined
        });
        setStatusFilter('active');
        onToast(
          syncTransaction ? '已登记装备并同步记入消费账单' : '已添加装备，开始计算日均持有成本',
          'success'
        );
      }
      setShowForm(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    }
  };

  const openExtraCostModal = (item: GearItem) => {
    setExtraTargetItem(item);
    setExtraTitle('');
    setExtraAmountStr('');
    setExtraDate(getLocalDateString());
    setExtraSyncTx(false);
  };

  const handleAddExtraCost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extraTargetItem) return;
    try {
      const amountCents = parseAmountToCents(extraAmountStr);
      await addGearExtraCost(extraTargetItem.id, {
        title: extraTitle,
        amountCents,
        date: extraDate,
        syncTransaction: extraSyncTx,
        accountId: extraSyncTx ? extraAccountId : undefined,
        expenseCategoryId: extraSyncTx ? extraCategoryId : undefined
      });
      onToast(
        extraSyncTx ? '已追加配件/保养费用并同步记账' : '已追加到该装备总投入成本',
        'success'
      );
      setExtraTargetItem(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '追加失败', 'error');
    }
  };

  const openStatusModal = (item: GearItem, nextStatus: GearStatus) => {
    setStatusModalTarget({ item, nextStatus });
    setStatusDate(getLocalDateString());
    setResaleStr(item.resalePriceCents ? centsToYuanString(item.resalePriceCents) : '');
    setSyncResaleIncome(true);
  };

  const handleConfirmStatusChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusModalTarget) return;
    const { item, nextStatus } = statusModalTarget;
    try {
      const resalePriceCents =
        nextStatus === 'sold' ? (resaleStr.trim() ? parseAmountToCents(resaleStr) : 0) : undefined;
      const done = await updateGearStatus(item.id, {
        status: nextStatus,
        retiredDate: statusDate,
        resalePriceCents,
        syncResaleIncome: nextStatus === 'sold' ? syncResaleIncome : false,
        accountId: nextStatus === 'sold' && syncResaleIncome ? resaleAccountId : undefined
      });
      const m = computeGearMetrics(done, todayStr);
      if (nextStatus === 'sold') {
        onToast(
          `已记录出二手回血！最终日均 ${m.costPerDayCents !== null ? maskAmount(formatMoney(m.costPerDayCents), hideAmounts) : '-'}/天`,
          'success'
        );
      } else {
        onToast(`已更新为「${GEAR_STATUS_LABELS[nextStatus]}」并定格天数`, 'info');
      }
      setStatusModalTarget(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新状态失败', 'error');
    }
  };

  const handleQuickLogUse = async (item: GearItem) => {
    try {
      const freshToday = getLocalDateString();
      const updated = await logGearUsage(item.id, { count: 1, date: freshToday });
      const m = computeGearMetrics(updated, freshToday);
      onToast(
        `已记录使用第 ${updated.usedCount} 次${m.costPerUseCents !== null ? ` · 当前 ${maskAmount(formatMoney(m.costPerUseCents), hideAmounts)}/次` : ''}`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : '记录失败', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* 极简通透白卡 · 装备资产总览 */}
      <div className="hero-minimal rounded-[22px] p-5 space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-400">在役装备总投入（{overview.activeCount} 件）</span>
              <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
            </div>
            <div className="text-[30px] leading-tight font-extrabold text-slate-900 dark:text-white mt-1">
              <MoneyDisplay cents={overview.activeTotalInvestedCents} hidden={hideAmounts} />
            </div>
          </div>
          <button
            type="button"
            onClick={openCreateForm}
            className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 shrink-0"
          >
            <Plus className="w-4 h-4" />
            记装备
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-center">
          <div>
            <div className="text-[10px] text-slate-400">在役合计日均</div>
            <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {maskAmount(formatMoney(overview.activeDailyCostCents), hideAmounts)}
              {!hideAmounts && <span className="text-[10px] font-normal text-slate-400">/天</span>}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">全部累计投入</div>
            <div className="text-sm font-extrabold text-slate-700 dark:text-slate-200 tabular-nums mt-0.5">
              {maskAmount(formatMoney(overview.allTotalInvestedCents, { compact: true }), hideAmounts)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">二手累计回血</div>
            <div className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
              {maskAmount(formatMoney(overview.totalResaleRecoveredCents, { compact: true }), hideAmounts)}
            </div>
          </div>
        </div>

        {overview.warrantySoonCount > 0 && (
          <div className="flex items-center gap-1.5 text-[11px] bg-amber-50 dark:bg-amber-950/50 border border-amber-200/70 dark:border-amber-800 rounded-xl px-2.5 py-1.5 text-amber-700 dark:text-amber-300 font-semibold">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span>有 {overview.warrantySoonCount} 件装备将在 30 天内过保，建议提前检查/保养</span>
          </div>
        )}
      </div>

      {/* 状态切换 + 排序 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
          {([
            { id: 'active', label: `服役中 (${overview.activeCount})` },
            { id: 'archived', label: `闲置/二手 (${archivedCount})` },
            { id: 'all', label: '全部' }
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-2.5 py-1.5 rounded-lg whitespace-nowrap transition ${
                statusFilter === tab.id
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2 py-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 shrink-0">
          <ArrowUpDown className="w-3.5 h-3.5 text-indigo-500" />
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="bg-transparent outline-none"
          >
            <option value="daily_desc">日均高→低</option>
            <option value="total_desc">总价高→低</option>
            <option value="purchase_desc">购买新→旧</option>
            <option value="purchase_asc">服役最久</option>
          </select>
        </label>
      </div>

      {/* 标签筛选 */}
      <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
        <button
          type="button"
          onClick={() => setTagFilter('')}
          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 transition ${
            tagFilter === ''
              ? 'bg-indigo-600 text-white'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500'
          }`}
        >
          全部类型
        </button>
        {GEAR_TAGS.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => setTagFilter(tag)}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 transition ${
              tagFilter === tag
                ? 'bg-indigo-600 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500'
            }`}
          >
            {tag}
          </button>
        ))}
      </div>

      {/* 装备卡片列表 */}
      {filteredItems.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-100 dark:border-slate-800 space-y-2">
          <Laptop className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
          <div className="text-sm font-bold text-slate-600 dark:text-slate-300">暂无装备记录</div>
          <p className="text-xs text-slate-400 leading-relaxed">
            把笔记本电脑、手机、自行车、耳机、相机等大件录入进来，自动追踪从购买日至今的使用时长、总投入（含配件）与日均成本
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const m = computeGearMetrics(item, todayStr);
            const isWarrantySoon = m.warrantyStatus === 'expiring_soon' && item.status !== 'sold' && item.status !== 'retired';

            return (
              <div
                key={item.id}
                className={`surface-card rounded-[22px] overflow-hidden ${
                  isWarrantySoon ? 'ring-1 ring-amber-400/80 dark:ring-amber-600/80' : ''
                }`}
              >
                {/* 醒目视觉重点标题栏：装备名 + 日均成本 */}
                <button
                  type="button"
                  onClick={() => setDetailId(item.id)}
                  className="w-full px-4 py-3 bg-slate-50/90 dark:bg-white/[0.03] border-b border-black/[0.045] dark:border-white/[0.06] flex items-center justify-between gap-2 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-extrabold text-slate-900 dark:text-white truncate">
                      {item.name}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-300">
                        {item.categoryLabel}
                      </span>
                      {item.status !== 'active' && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            item.status === 'sold'
                              ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {GEAR_STATUS_LABELS[item.status]}
                        </span>
                      )}
                      {isWarrantySoon && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300">
                          {m.daysUntilWarrantyEnd === 0 ? '今日过保' : `${m.daysUntilWarrantyEnd}天后过保`}
                        </span>
                      )}
                      <span className="text-[11px] text-slate-400">
                        购于 {item.purchaseDate}
                      </span>
                    </div>
                  </div>

                  {/* 右侧大号日均成本 */}
                  <div className="text-right shrink-0">
                    <div className="text-[10px] font-semibold text-slate-400">
                      {item.status === 'active' ? '当前日均' : '最终日均'}
                    </div>
                    {m.netCostCents <= 0 ? (
                      <div className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                        倒赚 {maskAmount(formatMoney(Math.abs(m.netCostCents)), hideAmounts)}
                      </div>
                    ) : (
                      <div className="text-base font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums">
                        {m.costPerDayCents !== null ? maskAmount(formatMoney(m.costPerDayCents), hideAmounts) : '-'}
                        {!hideAmounts && <span className="text-[11px] font-semibold text-slate-400">/天</span>}
                      </div>
                    )}
                  </div>
                </button>

                {/* 核心三列指标：总投入 / 使用时长 / 净成本或按次 */}
                <div className="p-3.5 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setDetailId(item.id)}
                    className="w-full grid grid-cols-3 gap-2 text-center bg-slate-50 dark:bg-slate-800/50 rounded-xl py-2.5 px-2"
                  >
                    <div>
                      <div className="text-[10px] text-slate-400">总投入</div>
                      <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
                        {maskAmount(formatMoney(m.totalInvestedCents), hideAmounts)}
                      </div>
                      {m.extraCostCents > 0 && (
                        <div className="text-[10px] text-indigo-500 truncate">
                          含配件 {maskAmount(formatMoney(m.extraCostCents, { compact: true }), hideAmounts)}
                        </div>
                      )}
                    </div>
                    <div className="border-x border-slate-200/70 dark:border-slate-700/70">
                      <div className="text-[10px] text-slate-400">
                        {item.status === 'active' ? '已服役' : '持有时长'}
                      </div>
                      <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
                        {m.usedDays} 天
                      </div>
                      <div className="text-[10px] text-slate-400">{m.durationLabel}</div>
                    </div>
                    <div>
                      {item.status === 'sold' ? (
                        <>
                          <div className="text-[10px] text-slate-400">二手回血</div>
                          <div className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                            {maskAmount(formatMoney(m.resaleCents), hideAmounts)}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            净花 {maskAmount(formatMoney(Math.max(0, m.netCostCents), { compact: true }), hideAmounts)}
                          </div>
                        </>
                      ) : item.usedCount > 0 ? (
                        <>
                          <div className="text-[10px] text-slate-400">按次成本</div>
                          <div className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                            {m.costPerUseCents !== null ? maskAmount(formatMoney(m.costPerUseCents), hideAmounts) : '-'}
                          </div>
                          <div className="text-[10px] text-slate-400">已用 {item.usedCount} 次</div>
                        </>
                      ) : (
                        <>
                          <div className="text-[10px] text-slate-400">初始购入价</div>
                          <div className="text-sm font-bold text-slate-700 dark:text-slate-200 tabular-nums mt-0.5">
                            {maskAmount(formatMoney(item.purchasePriceCents), hideAmounts)}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {m.warrantyStatus === 'valid'
                              ? '质保有效'
                              : m.warrantyStatus === 'expired'
                                ? '已过保'
                                : '未填质保'}
                          </div>
                        </>
                      )}
                    </div>
                  </button>

                  {/* 可选回本目标进度条 */}
                  {m.targetProgressPercent !== null && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                          <BadgeCheck
                            className={`w-3.5 h-3.5 ${m.targetReached ? 'text-emerald-500' : 'text-indigo-500'}`}
                          />
                          {m.targetReached
                            ? '已达成回本目标！越用越赚'
                            : item.targetDailyCents
                              ? `目标日均 ≤ ${maskAmount(formatMoney(item.targetDailyCents), hideAmounts)}`
                              : `目标服役 ${item.targetDays} 天`}
                        </span>
                        <span className="font-bold tabular-nums text-indigo-600 dark:text-indigo-400">
                          {m.targetReached ? '100%' : `${m.targetProgressPercent}% · 差${m.targetRemainingDays}天`}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            m.targetReached ? 'bg-emerald-500' : 'bg-indigo-500'
                          }`}
                          style={{ width: `${Math.max(4, m.targetProgressPercent)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* 底部操作栏 */}
                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => openExtraCostModal(item)}
                      className="flex-1 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1 active:scale-[0.98] transition"
                    >
                      <Wrench className="w-3.5 h-3.5 text-indigo-500" />
                      配件/保养
                    </button>
                    {item.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => void handleQuickLogUse(item)}
                        className="py-2 px-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 text-xs font-bold active:scale-[0.98] transition"
                      >
                        +1 次
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setDetailId(item.id)}
                      className="py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-xs font-semibold"
                    >
                      详情
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ---------- 新增 / 编辑装备抽屉 ---------- */}
      {showForm && (
        <div
          onClick={() => setShowForm(false)}
          className="fixed inset-0 z-[55] bg-black/50 flex items-end sm:items-center justify-center pt-10"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSubmitForm(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[86dvh] overflow-y-auto space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">{editingId ? '编辑装备信息' : '登记新装备 / 耐用品'}</h3>
              <button type="button" onClick={() => setShowForm(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs text-slate-500">装备名称 *</label>
                <input
                  required
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="如 MacBook、公路车"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
              <div>
                <label className="text-xs text-slate-500">初始购入价（元）*</label>
                <input
                  required
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={priceStr}
                  onChange={(e) => setPriceStr(e.target.value)}
                  placeholder="0.00"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-bold outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs text-slate-500">装备分类</label>
                <select
                  value={categoryLabel}
                  onChange={(e) => setCategoryLabel(e.target.value)}
                  className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                >
                  {!(GEAR_TAGS as readonly string[]).includes(categoryLabel) && categoryLabel && (
                    <option value={categoryLabel}>{categoryLabel}</option>
                  )}
                  {GEAR_TAGS.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-slate-500">购买/启用日期 *</label>
                <input
                  required
                  type="date"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                  className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
            </div>

            <div>
              <label className="text-xs text-slate-500">质保截止日期（选填，到期前 30 天置顶提醒）</label>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="date"
                  value={warrantyEndDate}
                  onChange={(e) => setWarrantyEndDate(e.target.value)}
                  className="flex-1 px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
                {warrantyEndDate && (
                  <button
                    type="button"
                    onClick={() => setWarrantyEndDate('')}
                    className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs text-slate-500"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            {/* 回本目标（选填） */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-200">回本目标（选填）</span>
                <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-semibold">
                  {([
                    { id: 'none', label: '不设' },
                    { id: 'daily', label: '目标日均' },
                    { id: 'days', label: '目标年限' }
                  ] as const).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setTargetMode(m.id)}
                      className={`px-2 py-1 rounded-md transition ${
                        targetMode === m.id
                          ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                          : 'text-slate-500'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {targetMode === 'daily' && (
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  value={targetDailyStr}
                  onChange={(e) => setTargetDailyStr(e.target.value)}
                  placeholder="希望日均降到多少元？例如 5"
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              )}

              {targetMode === 'days' && (
                <div className="space-y-1.5">
                  <div className="flex gap-1.5">
                    {TARGET_YEAR_PRESETS.map((p) => (
                      <button
                        key={p.days}
                        type="button"
                        onClick={() => setTargetDaysStr(String(p.days))}
                        className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold border ${
                          targetDaysStr === String(p.days)
                            ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="number"
                    min="1"
                    value={targetDaysStr}
                    onChange={(e) => setTargetDaysStr(e.target.value)}
                    placeholder="或手动填目标服役天数（如 1095）"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
              )}
            </div>

            {!editingId && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2.5">
                <label className="flex items-center justify-between text-xs cursor-pointer">
                  <div>
                    <div className="font-bold">同步记一笔消费账单</div>
                    <div className="text-[11px] text-slate-400">补录以前买的老装备请保持关闭，防止重复扣余额</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={syncTransaction}
                    onChange={(e) => setSyncTransaction(e.target.checked)}
                    className="w-4 h-4 accent-indigo-500"
                  />
                </label>
                {syncTransaction && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <select
                      value={accountId}
                      onChange={(e) => setAccountId(e.target.value)}
                      className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    >
                      {activeAccounts.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                    <select
                      value={expenseCategoryId}
                      onChange={(e) => setExpenseCategoryId(e.target.value)}
                      className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    >
                      {expenseCatTree.map((g) => (
                        <optgroup key={g.parent.id} label={g.parent.name}>
                          {(g.children.length > 0 ? g.children : [g.parent]).map((c) => (
                            <option key={c.id} value={c.id}>
                              {g.parent.name} · {c.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="备注（如配置参数、购买渠道、序列号等）"
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
            />

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold"
            >
              保存装备
            </button>
          </form>
        </div>
      )}

      {/* ---------- 追加配件 / 保养 / 维修费用抽屉 ---------- */}
      {extraTargetItem && (
        <div
          onClick={() => setExtraTargetItem(null)}
          className="fixed inset-0 z-[55] bg-black/50 flex items-end sm:items-center justify-center pt-10"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleAddExtraCost(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base truncate">追加投入 · {extraTargetItem.name}</h3>
              <button type="button" onClick={() => setExtraTargetItem(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              记录配件、升级、贴膜、换胎、维修或延保费用，自动累加到该装备总投入与日均成本中。
            </p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs text-slate-500">项目名称 *</label>
                <input
                  required
                  type="text"
                  value={extraTitle}
                  onChange={(e) => setExtraTitle(e.target.value)}
                  placeholder="如 头盔 / 换外胎 / 扩展坞"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
              <div>
                <label className="text-xs text-slate-500">金额（元）*</label>
                <input
                  required
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={extraAmountStr}
                  onChange={(e) => setExtraAmountStr(e.target.value)}
                  placeholder="0.00"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-bold outline-none"
                />
              </div>
            </div>

            <div>
              <label className="text-xs text-slate-500">发生日期</label>
              <input
                required
                type="date"
                value={extraDate}
                onChange={(e) => setExtraDate(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span className="font-bold">同步记一笔消费账单</span>
                <input
                  type="checkbox"
                  checked={extraSyncTx}
                  onChange={(e) => setExtraSyncTx(e.target.checked)}
                  className="w-4 h-4 accent-indigo-500"
                />
              </label>
              {extraSyncTx && (
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={extraAccountId}
                    onChange={(e) => setExtraAccountId(e.target.value)}
                    className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                  <select
                    value={extraCategoryId}
                    onChange={(e) => setExtraCategoryId(e.target.value)}
                    className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {expenseCatTree.map((g) => (
                      <optgroup key={g.parent.id} label={g.parent.name}>
                        {(g.children.length > 0 ? g.children : [g.parent]).map((c) => (
                          <option key={c.id} value={c.id}>
                            {g.parent.name} · {c.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold"
            >
              确认追加投入
            </button>
          </form>
        </div>
      )}

      {/* ---------- 装备详情抽屉 ---------- */}
      {detailItem && (() => {
        const m = computeGearMetrics(detailItem, todayStr);
        return (
          <div
            onClick={() => setDetailId(null)}
            className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[85dvh] overflow-y-auto space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-extrabold text-base truncate">{detailItem.name}</h3>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-300 shrink-0">
                      {GEAR_STATUS_LABELS[detailItem.status]}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {detailItem.categoryLabel} · 购于 {detailItem.purchaseDate}
                    {detailItem.retiredDate ? ` · 定格于 ${detailItem.retiredDate}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailItem;
                      setDetailId(null);
                      openEditForm(target);
                    }}
                    className="text-xs font-bold text-indigo-600 dark:text-indigo-400 px-2 py-1"
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(`确认删除装备「${detailItem.name}」？（不影响已产生的历史消费/收入账单）`)) return;
                      await deleteGearItem(detailItem.id);
                      setDetailId(null);
                      onToast('已删除装备记录', 'info');
                    }}
                    className="p-1.5 text-rose-500"
                    aria-label="删除"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <button type="button" onClick={() => setDetailId(null)} className="p-1.5 text-slate-400">
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* 关键数据摘要 */}
              <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 dark:bg-slate-800/70 rounded-2xl p-3">
                <div>
                  <div className="text-[10px] text-slate-400">总投入</div>
                  <div className="text-sm font-extrabold tabular-nums mt-0.5">
                    {maskAmount(formatMoney(m.totalInvestedCents), hideAmounts)}
                  </div>
                  {m.resaleCents > 0 && (
                    <div className="text-[10px] text-emerald-600">
                      回血 {maskAmount(formatMoney(m.resaleCents, { compact: true }), hideAmounts)}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">持有时长</div>
                  <div className="text-sm font-extrabold tabular-nums mt-0.5">{m.usedDays} 天</div>
                  <div className="text-[10px] text-slate-400">{m.durationLabel}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">
                    {m.netCostCents <= 0 ? '净收益' : '日均成本'}
                  </div>
                  <div
                    className={`text-sm font-extrabold tabular-nums mt-0.5 ${
                      m.netCostCents <= 0 ? 'text-emerald-600' : 'text-indigo-600 dark:text-indigo-400'
                    }`}
                  >
                    {m.netCostCents <= 0
                      ? `倒赚 ${maskAmount(formatMoney(Math.abs(m.netCostCents)), hideAmounts)}`
                      : m.costPerDayCents !== null
                        ? maskAmount(formatMoney(m.costPerDayCents), hideAmounts)
                        : '-'}
                  </div>
                  {m.costPerUseCents !== null && (
                    <div className="text-[10px] text-emerald-600">
                      单次 {maskAmount(formatMoney(m.costPerUseCents), hideAmounts)}
                    </div>
                  )}
                </div>
              </div>

              {detailItem.warrantyEndDate && (
                <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 text-xs">
                  <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 font-semibold">
                    <ShieldCheck className="w-4 h-4 text-indigo-500" />
                    质保至 {detailItem.warrantyEndDate}
                  </span>
                  <span
                    className={`font-bold ${
                      m.warrantyStatus === 'expired'
                        ? 'text-slate-400'
                        : m.warrantyStatus === 'expiring_soon'
                          ? 'text-amber-600'
                          : 'text-emerald-600'
                    }`}
                  >
                    {m.warrantyStatus === 'expired'
                      ? '已过保'
                      : m.daysUntilWarrantyEnd === 0
                        ? '今日到期'
                        : `剩 ${m.daysUntilWarrantyEnd} 天`}
                  </span>
                </div>
              )}

              {detailItem.note && (
                <div className="text-xs text-slate-500 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 rounded-xl">
                  备注：{detailItem.note}
                </div>
              )}

              {/* 状态操作按钮 */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="w-1 h-4 rounded-full bg-indigo-500 shrink-0" />
                  <span className="text-sm font-extrabold text-slate-900 dark:text-white">装备状态管理</span>
                </div>
                {detailItem.status === 'active' ? (
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => openStatusModal(detailItem, 'sold')}
                      className="py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1"
                    >
                      <Tag className="w-3.5 h-3.5" />
                      出二手回血
                    </button>
                    <button
                      type="button"
                      onClick={() => openStatusModal(detailItem, 'idle')}
                      className="py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
                    >
                      标记闲置
                    </button>
                    <button
                      type="button"
                      onClick={() => openStatusModal(detailItem, 'retired')}
                      className="py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
                    >
                      退役报废
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        let rollbackResaleTx = false;
                        if (detailItem.resaleTransactionId) {
                          rollbackResaleTx = window.confirm(
                            '该装备此前已同步记入一笔「闲置变现」收入，是否一并撤销该笔收入流水？（点「确定」撤销收入并恢复服役；点「取消」仅恢复服役并保留原收入）'
                          );
                        }
                        await updateGearStatus(detailItem.id, { status: 'active', rollbackResaleTx });
                        setStatusFilter('active');
                        onToast(
                          rollbackResaleTx ? '已恢复「服役中」并撤销原变现收入' : '已恢复为「服役中」',
                          'info'
                        );
                      }}
                      className="py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-bold flex items-center justify-center gap-1"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      恢复服役中
                    </button>
                    {detailItem.status !== 'sold' && (
                      <button
                        type="button"
                        onClick={() => openStatusModal(detailItem, 'sold')}
                        className="py-2.5 rounded-xl bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1"
                      >
                        <Tag className="w-3.5 h-3.5" />
                        转出二手回血
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 配件 / 保养 / 维修明细 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-1 h-4 rounded-full bg-indigo-500 shrink-0" />
                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                      配件 / 保养记录（{detailItem.extraCosts.length} 笔）
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openExtraCostModal(detailItem)}
                    className="text-xs font-bold text-indigo-600 dark:text-indigo-400"
                  >
                    + 追加一笔
                  </button>
                </div>
                {detailItem.extraCosts.length === 0 ? (
                  <div className="text-xs text-slate-400 py-3 text-center bg-slate-50/70 dark:bg-slate-800/40 rounded-xl">
                    暂无追加配件或保养记录
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-800/40 rounded-xl px-3">
                    {detailItem.extraCosts.map((ec) => (
                      <div key={ec.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">{ec.title}</div>
                          <div className="text-[11px] text-slate-400">{ec.date}</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                            {hideAmounts ? '****' : `+${formatMoney(ec.amountCents)}`}
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              const tip = ec.transactionId
                                ? `确认删除追加记录「${ec.title}」？（仅删除装备台账记录，不删除消费账单）`
                                : `确认删除追加记录「${ec.title}」？`;
                              if (!window.confirm(tip)) return;
                              await removeGearExtraCost(detailItem.id, ec.id);
                              onToast('已移除该条追加记录', 'info');
                            }}
                            className="text-slate-400 hover:text-rose-500 p-1"
                            aria-label="删除追加记录"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 可选按次使用记录 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-1 h-4 rounded-full bg-emerald-500 shrink-0" />
                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                      使用打卡记录（共 {detailItem.usedCount} 次）
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {detailItem.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => void handleQuickLogUse(detailItem)}
                        className="text-xs font-bold text-indigo-600 dark:text-indigo-400"
                      >
                        +1 次
                      </button>
                    )}
                    {detailItem.usageLogs.length > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm('确认撤回最近一次使用打卡记录？')) return;
                          await undoLastGearUsage(detailItem.id);
                          onToast('已撤回最近一次打卡', 'info');
                        }}
                        className="text-[11px] font-semibold text-rose-500 flex items-center gap-0.5"
                      >
                        <RotateCcw className="w-3 h-3" />
                        撤回
                      </button>
                    )}
                  </div>
                </div>
                {detailItem.usageLogs.length === 0 ? (
                  <div className="text-xs text-slate-400 py-3 text-center">
                    未按次打卡时仅按天数计算日均成本，点「+1 次」可同时统计单次成本
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-40 overflow-y-auto">
                    {detailItem.usageLogs.map((log) => (
                      <div key={log.id} className="py-2 flex items-center justify-between text-xs">
                        <span className="text-slate-600 dark:text-slate-300">{log.date}</span>
                        <span className="font-bold text-emerald-600">+{log.count} 次</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ---------- 出二手 / 闲置 / 退役确认弹窗 ---------- */}
      {statusModalTarget && (
        <div
          onClick={() => setStatusModalTarget(null)}
          className="fixed inset-0 z-[55] bg-black/50 flex items-end sm:items-center justify-center pt-10"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleConfirmStatusChange(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">
                {statusModalTarget.nextStatus === 'sold'
                  ? `出二手回血 · ${statusModalTarget.item.name}`
                  : `${GEAR_STATUS_LABELS[statusModalTarget.nextStatus]} · ${statusModalTarget.item.name}`}
              </h3>
              <button type="button" onClick={() => setStatusModalTarget(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="text-xs text-slate-500">
                {statusModalTarget.nextStatus === 'sold' ? '售出日期' : '停用/退役日期'}（定格持有天数）
              </label>
              <input
                required
                type="date"
                value={statusDate}
                onChange={(e) => setStatusDate(e.target.value)}
                className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm outline-none"
              />
            </div>

            {statusModalTarget.nextStatus === 'sold' && (
              <>
                <div>
                  <label className="text-xs text-slate-500">二手成交回血金额（元）*</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0"
                    value={resaleStr}
                    onChange={(e) => setResaleStr(e.target.value)}
                    placeholder="如 1800"
                    className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-base font-extrabold outline-none"
                  />
                </div>
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-3 space-y-2">
                  <label className="flex items-center justify-between text-xs cursor-pointer">
                    <div>
                      <div className="font-bold text-emerald-800 dark:text-emerald-200">同步记入「闲置变现」收入</div>
                      <div className="text-[11px] text-emerald-600/80 dark:text-emerald-400">自动计入下方收款账户余额</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={syncResaleIncome}
                      onChange={(e) => setSyncResaleIncome(e.target.checked)}
                      className="w-4 h-4 accent-emerald-500"
                    />
                  </label>
                  {syncResaleIncome && (
                    <select
                      value={resaleAccountId}
                      onChange={(e) => setResaleAccountId(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    >
                      {activeAccounts.map((a) => (
                        <option key={a.id} value={a.id}>收款账户：{a.name}</option>
                      ))}
                    </select>
                  )}
                </div>
              </>
            )}

            <button
              type="submit"
              className={`w-full py-3 rounded-xl text-white text-sm font-bold ${
                statusModalTarget.nextStatus === 'sold'
                  ? 'bg-emerald-500 hover:bg-emerald-600'
                  : 'bg-indigo-600 hover:bg-indigo-700'
              }`}
            >
              确认定格最终日均成本
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
