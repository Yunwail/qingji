import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  HeartPulse,
  Package,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type {
  ConsumableCaffeineSync,
  ConsumableHealthPlan,
  ConsumableItem,
  ConsumableStatus,
  ConsumableTrackingMode,
  DrinkCategory,
  DrinkHealthTier,
  SupplementScheduleType,
  SupplementTimeSlot
} from '../../types';
import {
  computeConsumableMetrics,
  computeConsumablesOverview,
  CONSUMABLE_TAGS,
  createConsumable,
  deleteConsumable,
  deleteConsumableUsageLog,
  finishConsumable,
  HABIT_FREQUENCY_OPTIONS,
  logConsumableUsage,
  openConsumable,
  REMAINING_PERCENT_STEPS,
  reopenConsumable,
  undoLastConsumableUsage,
  updateConsumable,
  updateConsumableRemainingPercent
} from '../../services/consumableService';
import {
  batchSyncConsumablesToHealth,
  createDefaultPlanForCategory,
  isDefaultHealthCategory,
  resolveHealthPlan,
  SUPPLEMENT_TIME_SLOT_META,
  SUPPLEMENT_TIME_SLOT_ORDER,
  SUPPLEMENT_UNIT_OPTIONS
} from '../../services/supplementService';
import { buildCategoryTree } from '../../services/catalogService';
import { getLocalDateString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { MoneyDisplay } from '../common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../common/PrivacyEyeButton';

interface ConsumableSectionProps {
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function ConsumableSection({
  hideAmounts,
  onToggleHideAmounts,
  onToast
}: ConsumableSectionProps) {
  const items =
    useLiveQuery(
      () => db.consumables.toArray().then((l) => l.sort((a, b) => b.updatedAt - a.updatedAt)),
      []
    ) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];

  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const expenseCatTree = useMemo(() => buildCategoryTree(categories, 'expense'), [categories]);

  const todayStr = getLocalDateString();
  const overview = useMemo(() => computeConsumablesOverview(items, todayStr), [items, todayStr]);

  const [statusTab, setStatusTab] = useState<ConsumableStatus>('in_use');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [openCalibIds, setOpenCalibIds] = useState<Record<string, boolean>>({});

  // 新建 / 编辑 / 回购 表单状态
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [categoryLabel, setCategoryLabel] = useState<string>(CONSUMABLE_TAGS[0]);
  const [amountStr, setAmountStr] = useState('');
  const [trackingMode, setTrackingMode] = useState<ConsumableTrackingMode>('daily');
  const [startImmediately, setStartImmediately] = useState(true);
  const [purchaseDate, setPurchaseDate] = useState(todayStr);
  const [openedDate, setOpenedDate] = useState(todayStr);
  const [expiryDate, setExpiryDate] = useState('');
  const [totalUnitsStr, setTotalUnitsStr] = useState('');
  const [habitUsesPerWeek, setHabitUsesPerWeek] = useState<number>(0);
  const [note, setNote] = useState('');
  const [syncTransaction, setSyncTransaction] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [expenseCategoryId, setExpenseCategoryId] = useState('cat_s_daily_goods');
  // 同步到健康（补剂/家庭药箱）配置
  const [syncToHealth, setSyncToHealth] = useState(false);
  const [healthScheduleType, setHealthScheduleType] = useState<SupplementScheduleType>('daily');
  const [healthTimesPerDay, setHealthTimesPerDay] = useState(1);
  const [healthDosePerTime, setHealthDosePerTime] = useState(1);
  const [healthUnitName, setHealthUnitName] = useState('粒');
  const [healthTimeSlots, setHealthTimeSlots] = useState<SupplementTimeSlot[]>(['morning']);
  // 速溶咖啡 / 浓缩咖啡液 / 茶包：同步咖啡因摄入配置
  const [caffeineSyncEnabled, setCaffeineSyncEnabled] = useState(false);
  const [caffeineMgPerUse, setCaffeineMgPerUse] = useState('85');
  const [caffeineVolPerUse, setCaffeineVolPerUse] = useState('250');
  const [caffeineDrinkCat, setCaffeineDrinkCat] = useState<DrinkCategory>('coffee');
  const [caffeineHealthTier, setCaffeineHealthTier] = useState<DrinkHealthTier>('clean');
  const [caffeineSugarG, setCaffeineSugarG] = useState('0');

  // 一键批量勾选同步到健康弹窗
  const [batchSyncOpen, setBatchSyncOpen] = useState(false);
  const [batchSyncSelected, setBatchSyncSelected] = useState<Record<string, boolean>>({});
  const [batchSyncPlans, setBatchSyncPlans] = useState<Record<string, ConsumableHealthPlan>>({});

  // 详情 / 耗尽日期确认弹窗
  const [detailId, setDetailId] = useState<string | null>(null);
  const [finishingItem, setFinishingItem] = useState<ConsumableItem | null>(null);
  const [finishDateStr, setFinishDateStr] = useState(todayStr);

  useEffect(() => {
    if (!accountId && activeAccounts.length > 0) {
      setAccountId(activeAccounts[0].id);
    }
  }, [activeAccounts, accountId]);

  useModalBackHandler(showForm, () => setShowForm(false), 'cons_form');
  useModalBackHandler(batchSyncOpen, () => setBatchSyncOpen(false), 'cons_batch_sync');
  useModalBackHandler(Boolean(detailId), () => setDetailId(null), 'cons_detail');
  useModalBackHandler(Boolean(finishingItem), () => setFinishingItem(null), 'cons_finish');

  const detailItem = useMemo(() => items.find((i) => i.id === detailId) ?? null, [items, detailId]);

  const filteredItems = useMemo(() => {
    const list = items.filter((item) => {
      if (item.status !== statusTab) return false;
      if (tagFilter && item.categoryLabel !== tagFilter) return false;
      return true;
    });
    // 未耗尽列表：已过期 / 临期自动置顶提醒，避免放到过期忘记用
    if (statusTab !== 'finished') {
      const rank = (it: ConsumableItem) => {
        const s = computeConsumableMetrics(it, todayStr).expiryStatus;
        if (s === 'expired') return 0;
        if (s === 'expiring_soon') return 1;
        return 2;
      };
      return [...list].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
    }
    return list;
  }, [items, statusTab, tagFilter, todayStr]);

  const openCreateForm = (repurchaseFrom?: ConsumableItem) => {
    setEditingId(null);
    if (repurchaseFrom) {
      setName(repurchaseFrom.name);
      setCategoryLabel(repurchaseFrom.categoryLabel);
      setAmountStr(centsToYuanString(repurchaseFrom.totalAmountCents));
      setTrackingMode(repurchaseFrom.trackingMode);
      setTotalUnitsStr(repurchaseFrom.totalUnits ? String(repurchaseFrom.totalUnits) : '');
      setHabitUsesPerWeek(repurchaseFrom.habitUsesPerWeek ?? 0);
      setStartImmediately(true);
      setPurchaseDate(todayStr);
      setOpenedDate(todayStr);
      setExpiryDate('');
      setNote(repurchaseFrom.note);
      setSyncTransaction(false);
      setSyncToHealth(Boolean(repurchaseFrom.syncToHealth));
      const p = resolveHealthPlan(repurchaseFrom);
      setHealthScheduleType(p.scheduleType);
      setHealthTimesPerDay(p.timesPerDay);
      setHealthDosePerTime(p.dosePerTime);
      setHealthUnitName(p.unitName);
      setHealthTimeSlots(p.timeSlots);
      setCaffeineSyncEnabled(Boolean(repurchaseFrom.caffeineSync?.enabled));
      setCaffeineMgPerUse(String(repurchaseFrom.caffeineSync?.caffeineMgPerUse ?? 85));
      setCaffeineVolPerUse(String(repurchaseFrom.caffeineSync?.volumeMlPerUse ?? 250));
      setCaffeineDrinkCat(repurchaseFrom.caffeineSync?.drinkCategory ?? 'coffee');
      setCaffeineHealthTier(repurchaseFrom.caffeineSync?.healthTier ?? 'clean');
      setCaffeineSugarG(String(repurchaseFrom.caffeineSync?.sugarG ?? 0));
    } else {
      setName('');
      setCategoryLabel(CONSUMABLE_TAGS[0]);
      setAmountStr('');
      setTrackingMode('usage');
      setTotalUnitsStr('');
      setHabitUsesPerWeek(0);
      setStartImmediately(true);
      setPurchaseDate(todayStr);
      setOpenedDate(todayStr);
      setExpiryDate('');
      setNote('');
      setSyncTransaction(false);
      const isHealthCat = isDefaultHealthCategory(CONSUMABLE_TAGS[0]);
      setSyncToHealth(isHealthCat);
      setHealthScheduleType('daily');
      setHealthTimesPerDay(1);
      setHealthDosePerTime(1);
      setHealthUnitName('粒');
      setHealthTimeSlots(['morning']);
      setCaffeineSyncEnabled(false);
      setCaffeineMgPerUse('85');
      setCaffeineVolPerUse('250');
      setCaffeineDrinkCat('coffee');
      setCaffeineHealthTier('clean');
      setCaffeineSugarG('0');
    }
    setShowForm(true);
  };

  const openEditForm = (item: ConsumableItem) => {
    setEditingId(item.id);
    setName(item.name);
    setCategoryLabel(item.categoryLabel);
    setAmountStr(centsToYuanString(item.totalAmountCents));
    setTrackingMode(item.trackingMode);
    setTotalUnitsStr(item.totalUnits ? String(item.totalUnits) : '');
    setHabitUsesPerWeek(item.habitUsesPerWeek ?? 0);
    setStartImmediately(item.status !== 'unopened');
    setPurchaseDate(item.purchaseDate);
    setOpenedDate(item.openedDate ?? item.purchaseDate);
    setExpiryDate(item.expiryDate ?? '');
    setNote(item.note);
    setSyncTransaction(false);
    setSyncToHealth(Boolean(item.syncToHealth));
    const p = resolveHealthPlan(item);
    setHealthScheduleType(p.scheduleType);
    setHealthTimesPerDay(p.timesPerDay);
    setHealthDosePerTime(p.dosePerTime);
    setHealthUnitName(p.unitName);
    setHealthTimeSlots(p.timeSlots);
    setCaffeineSyncEnabled(Boolean(item.caffeineSync?.enabled));
    setCaffeineMgPerUse(String(item.caffeineSync?.caffeineMgPerUse ?? 85));
    setCaffeineVolPerUse(String(item.caffeineSync?.volumeMlPerUse ?? 250));
    setCaffeineDrinkCat(item.caffeineSync?.drinkCategory ?? 'coffee');
    setCaffeineHealthTier(item.caffeineSync?.healthTier ?? 'clean');
    setCaffeineSugarG(String(item.caffeineSync?.sugarG ?? 0));
    setShowForm(true);
  };

  const unsyncedForHealth = useMemo(
    () => items.filter((i) => !i.syncToHealth && i.status !== 'finished'),
    [items]
  );

  const openBatchSyncModal = () => {
    const sel: Record<string, boolean> = {};
    const plans: Record<string, ConsumableHealthPlan> = {};
    for (const item of unsyncedForHealth) {
      plans[item.id] = createDefaultPlanForCategory(item.categoryLabel, item.name);
      if (isDefaultHealthCategory(item.categoryLabel) || /维生|药|鱼油|钙|镁|褪黑|益生/.test(item.name)) {
        sel[item.id] = true;
      }
    }
    setBatchSyncSelected(sel);
    setBatchSyncPlans(plans);
    setBatchSyncOpen(true);
  };

  const handleConfirmBatchSync = async () => {
    const chosen = unsyncedForHealth.filter((i) => batchSyncSelected[i.id]);
    if (chosen.length === 0) {
      onToast('请至少勾选一项要同步的消耗品', 'error');
      return;
    }
    const count = await batchSyncConsumablesToHealth(
      chosen.map((i) => {
        const p = batchSyncPlans[i.id] ?? resolveHealthPlan(i);
        return {
          id: i.id,
          scheduleType: p.scheduleType,
          timesPerDay: p.timesPerDay,
          dosePerTime: p.dosePerTime,
          unitName: p.unitName,
          timeSlots: p.timeSlots
        };
      })
    );
    setBatchSyncOpen(false);
    onToast(`已一键同步 ${count} 项到「健康 → 补剂/药箱」`, 'success');
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const totalAmountCents = parseAmountToCents(amountStr);
      const totalUnits = totalUnitsStr.trim() ? Number(totalUnitsStr) : undefined;
      const healthPlan: ConsumableHealthPlan | undefined = syncToHealth
        ? {
            scheduleType: healthScheduleType,
            timesPerDay: healthScheduleType === 'prn' ? 1 : Math.max(1, healthTimesPerDay),
            dosePerTime: Math.max(1, healthDosePerTime),
            unitName: healthUnitName.trim() || '粒',
            timeSlots: healthTimeSlots.length > 0 ? healthTimeSlots : ['any']
          }
        : undefined;
      const caffeineSync: ConsumableCaffeineSync | undefined = caffeineSyncEnabled
        ? {
            enabled: true,
            caffeineMgPerUse: Math.max(0, Math.round(Number(caffeineMgPerUse) || 0)),
            volumeMlPerUse: Math.max(0, Math.round(Number(caffeineVolPerUse) || 250)),
            drinkCategory: caffeineDrinkCat,
            healthTier: caffeineHealthTier,
            sugarG: Math.max(0, Math.round((Number(caffeineSugarG) || 0) * 10) / 10)
          }
        : undefined;
      if (editingId) {
        await updateConsumable(editingId, {
          name,
          categoryLabel,
          totalAmountCents,
          trackingMode,
          purchaseDate,
          openedDate: startImmediately ? openedDate : undefined,
          expiryDate: expiryDate || undefined,
          totalUnits,
          habitUsesPerWeek: habitUsesPerWeek > 0 ? habitUsesPerWeek : undefined,
          syncToHealth,
          healthPlan,
          caffeineSync,
          note
        });
        onToast('消耗品信息已更新', 'success');
      } else {
        await createConsumable({
          name,
          categoryLabel,
          totalAmountCents,
          trackingMode,
          startImmediately,
          purchaseDate,
          openedDate: startImmediately ? openedDate : undefined,
          expiryDate: expiryDate || undefined,
          totalUnits,
          habitUsesPerWeek: habitUsesPerWeek > 0 ? habitUsesPerWeek : undefined,
          syncToHealth,
          healthPlan,
          caffeineSync,
          note,
          syncTransaction,
          accountId: syncTransaction ? accountId : undefined,
          expenseCategoryId: syncTransaction ? expenseCategoryId : undefined
        });
        setStatusTab(startImmediately ? 'in_use' : 'unopened');
        onToast(
          syncTransaction
            ? '已登记消耗品并同步记入消费明细'
            : startImmediately
              ? '已开启使用，开始追踪日均/单次成本'
              : '已存入未开封囤货清单',
          'success'
        );
      }
      setShowForm(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    }
  };

  const handleQuickCheckIn = async (item: ConsumableItem) => {
    try {
      const { item: updated, reachedTotalUnits, syncedCaffeineMg } = await logConsumableUsage(item.id, { count: 1 });
      const m = computeConsumableMetrics(updated, todayStr);
      const caffNote = syncedCaffeineMg > 0 ? ` · 已同步 +${syncedCaffeineMg}mg 咖啡因` : '';
      onToast(
        `已打卡第 ${updated.usedCount} 次${m.costPerUseCents ? ` · ${formatMoney(m.costPerUseCents)}/次` : ''}${caffNote}`,
        'success'
      );
      if (reachedTotalUnits && updated.status === 'in_use') {
        if (window.confirm(`「${updated.name}」已用满设定的 ${updated.totalUnits} 次，是否立即标记为「已耗尽」？`)) {
          await finishConsumable(updated.id, todayStr);
          onToast('已标记耗尽并定格最终成本', 'info');
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '打卡失败', 'error');
    }
  };

  const handleConfirmFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!finishingItem) return;
    try {
      const done = await finishConsumable(finishingItem.id, finishDateStr);
      const m = computeConsumableMetrics(done, todayStr);
      onToast(
        `已耗尽！历时 ${m.usedDays} 天，最终日均 ${m.costPerDayCents ? formatMoney(m.costPerDayCents) : '-'}/天`,
        'success'
      );
      setFinishingItem(null);
      setDetailId(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* 极简通透白卡 · 消耗品总览 */}
      <div className="hero-minimal rounded-[22px] p-5 space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-400">使用中消耗品日均总摊销</span>
              <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
            </div>
            <div className="text-[30px] leading-tight font-extrabold text-slate-900 dark:text-white mt-1 flex items-baseline">
              <MoneyDisplay cents={overview.activeDailyBurnCents} hidden={hideAmounts} />
              {!hideAmounts && <span className="text-xs font-medium text-slate-400 ml-1">/ 天</span>}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {unsyncedForHealth.length > 0 && (
              <button
                type="button"
                onClick={openBatchSyncModal}
                className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1"
                title="一键勾选药品/维生素同步到健康打卡"
              >
                <HeartPulse className="w-3.5 h-3.5 text-emerald-500" />
                <span>同步健康</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => openCreateForm()}
              className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1"
            >
              <Plus className="w-4 h-4" />
              记消耗品
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-center text-xs">
          <div>
            <div className="text-[10px] text-slate-400">使用中总价</div>
            <div className="font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {maskAmount(formatMoney(overview.inUseTotalValueCents, { compact: true }), hideAmounts)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">未开封囤货</div>
            <div className="font-bold text-slate-900 dark:text-white mt-0.5">{overview.unopenedCount} 件</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">已耗尽复盘</div>
            <div className="font-bold text-slate-900 dark:text-white mt-0.5">{overview.finishedCount} 件</div>
          </div>
        </div>
      </div>

      {/* 临期/已过期预警条 */}
      {overview.expiringOrExpiredCount > 0 && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 flex items-center gap-2 text-xs text-rose-700 dark:text-rose-200 font-semibold">
          <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
          <span>有 {overview.expiringOrExpiredCount} 件未耗尽消耗品已过期或 30 天内临期，已自动置顶提醒！</span>
        </div>
      )}

      {/* 状态分段 + 标签过滤 */}
      <div className="space-y-2">
        <div className="grid grid-cols-3 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
          <button
            type="button"
            onClick={() => setStatusTab('in_use')}
            className={`py-1.5 rounded-lg transition ${
              statusTab === 'in_use' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
            }`}
          >
            使用中 ({overview.inUseCount})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('unopened')}
            className={`py-1.5 rounded-lg transition ${
              statusTab === 'unopened' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
            }`}
          >
            未开封 ({overview.unopenedCount})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('finished')}
            className={`py-1.5 rounded-lg transition ${
              statusTab === 'finished' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
            }`}
          >
            已耗尽 ({overview.finishedCount})
          </button>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <button
            type="button"
            onClick={() => setTagFilter('')}
            className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
              tagFilter === ''
                ? 'bg-slate-900 dark:bg-orange-500 text-white'
                : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-800'
            }`}
          >
            全部
          </button>
          {CONSUMABLE_TAGS.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setTagFilter(tag)}
              className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                tagFilter === tag
                  ? 'bg-slate-900 dark:bg-orange-500 text-white'
                  : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-800'
              }`}
            >
              {tag}
            </button>
          ))}
        </div>
      </div>

      {/* 消耗品卡片列表 */}
      {filteredItems.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-100 dark:border-slate-800 space-y-2">
          <Package className="w-10 h-10 text-slate-300 dark:text-slate-700 mx-auto" />
          <div className="text-sm font-medium text-slate-500">
            暂无{statusTab === 'in_use' ? '使用中' : statusTab === 'unopened' ? '未开封' : '已耗尽'}消耗品
          </div>
          <p className="text-xs text-slate-400">
            记录护肤品、咖啡豆、洗护、日抛或次卡的开启与耗尽，自动算清每天/每次真实花销
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const m = computeConsumableMetrics(item, todayStr);
            return (
              <div
                key={item.id}
                className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3"
              >
                <button
                  type="button"
                  onClick={() => setDetailId(item.id)}
                  className="w-full text-left flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-orange-50 dark:bg-orange-950 text-orange-600 dark:text-orange-300">
                        {item.categoryLabel}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500">
                        {item.trackingMode === 'usage' ? '按次+按天' : '按天'}
                      </span>
                      {item.syncToHealth && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400">
                          已同步健康
                        </span>
                      )}
                      {item.caffeineSync?.enabled && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                          ☕ {item.caffeineSync.caffeineMgPerUse}mg/次
                        </span>
                      )}
                      <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {item.name}
                      </span>
                      {m.expiryStatus === 'expired' && m.daysUntilExpiry !== null && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-500 text-white">
                          已过期 {Math.abs(m.daysUntilExpiry)} 天
                        </span>
                      )}
                      {m.expiryStatus === 'expiring_soon' && m.daysUntilExpiry !== null && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                          {m.daysUntilExpiry === 0 ? '今日过期' : `临期 · 剩 ${m.daysUntilExpiry} 天`}
                        </span>
                      )}
                      {m.needsRestock && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-600 dark:bg-rose-950 dark:text-rose-300">
                          快见底 · 建议补货
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      {item.status === 'unopened'
                        ? `购于 ${item.purchaseDate} · 囤货待开封`
                        : item.status === 'in_use'
                          ? `开启于 ${item.openedDate} · 已用 ${m.usedDays} 天`
                          : `${item.openedDate} ~ ${item.finishedDate} · 共用 ${m.usedDays} 天`}
                      {item.expiryDate ? ` · 效期至 ${item.expiryDate}` : ''}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[10px] text-slate-400">总金额</div>
                    <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                      {maskAmount(formatMoney(item.totalAmountCents), hideAmounts)}
                    </div>
                  </div>
                </button>

                {/* 成本核心数据格 */}
                {item.status === 'unopened' ? (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="text-xs text-slate-500">
                      {m.plannedUnitCostCents
                        ? `共 ${item.totalUnits} 份 · 预计 ${maskAmount(formatMoney(m.plannedUnitCostCents), hideAmounts)}/次`
                        : '拆封时点右侧按钮开始计时'}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await openConsumable(item.id, todayStr);
                        setStatusTab('in_use');
                        onToast(`已开启「${item.name}」并开始计日均`, 'success');
                      }}
                      className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 active:scale-95"
                    >
                      <Play className="w-3.5 h-3.5" />
                      开启使用
                    </button>
                  </div>
                ) : (
                  <>
                    {(() => {
                      const hasFixedUnits = Boolean(item.totalUnits && item.totalUnits > 0);
                      const isEarlyFixed = item.status === 'in_use' && hasFixedUnits && m.usedDays < 7 && m.plannedUnitCostCents !== null;
                      const showCalibBar = item.status === 'in_use' && (!hasFixedUnits || Boolean(openCalibIds[item.id]));

                      return (
                        <>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="rounded-xl bg-orange-50/70 dark:bg-orange-950/30 px-3 py-2">
                              <div className="text-[10px] text-orange-600 dark:text-orange-300">
                                {item.status === 'finished'
                                  ? '最终日均成本'
                                  : isEarlyFixed
                                    ? `按份均摊（开封第 ${m.usedDays} 天）`
                                    : '当前日均成本'}
                              </div>
                              <div className="text-sm font-extrabold text-orange-700 dark:text-orange-200 tabular-nums mt-0.5">
                                {isEarlyFixed
                                  ? `${maskAmount(formatMoney(m.plannedUnitCostCents!), hideAmounts)}${hideAmounts ? '' : ' / 份'}`
                                  : m.costPerDayCents !== null
                                    ? `${maskAmount(formatMoney(m.costPerDayCents), hideAmounts)}${hideAmounts ? '' : ' / 天'}`
                                    : '-'}
                              </div>
                            </div>

                            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2">
                              <div className="text-[10px] text-emerald-700 dark:text-emerald-300">
                                {item.usedCount > 0
                                  ? `${item.status === 'finished' ? '最终' : '当前'}每次成本（${item.usedCount}${item.totalUnits ? `/${item.totalUnits}` : ''}次）`
                                  : m.habitCostPerUseCents !== null
                                    ? `按习惯频率估（约 ${m.habitEstimatedUses} 次）`
                                    : m.plannedUnitCostCents
                                      ? `预估每次（共 ${item.totalUnits} 份）`
                                      : '按次打卡'}
                              </div>
                              <div className="text-sm font-extrabold text-emerald-700 dark:text-emerald-200 tabular-nums mt-0.5">
                                {m.costPerUseCents !== null
                                  ? `${maskAmount(formatMoney(m.costPerUseCents), hideAmounts)}${hideAmounts ? '' : ' / 次'}`
                                  : m.habitCostPerUseCents !== null
                                    ? `${hideAmounts ? '' : '约 '}${maskAmount(formatMoney(m.habitCostPerUseCents), hideAmounts)}${hideAmounts ? '' : ' / 次'}`
                                    : m.plannedUnitCostCents !== null
                                      ? `${maskAmount(formatMoney(m.plannedUnitCostCents), hideAmounts)}${hideAmounts ? '' : ' / 次'}`
                                      : '未打卡'}
                              </div>
                            </div>
                          </div>

                          {/* 份数进度条（若填了总份数）+ 轻量按需展开「校准余量」入口 */}
                          {hasFixedUnits && (
                            <div className="space-y-1">
                              <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-orange-500 transition-all"
                                  style={{ width: `${m.unitProgressPercent}%` }}
                                />
                              </div>
                              <div className="flex items-center justify-between text-[10px] text-slate-400">
                                <span>已用 {item.usedCount} / {item.totalUnits} 次</span>
                                <div className="flex items-center gap-2">
                                  <span>剩余 {m.remainingUnits} 次</span>
                                  {item.status === 'in_use' && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setOpenCalibIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                                      }
                                      className="font-bold text-orange-500 dark:text-orange-400 underline underline-offset-2"
                                    >
                                      {openCalibIds[item.id] ? '收起校准' : '校准余量'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}

                          {/* 目测余量校准条：未填总份数常驻展示，已填总份数按需展开 */}
                          {showCalibBar && (
                            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                  目测余量校准
                                </span>
                                <div className="flex items-center gap-1">
                                  {REMAINING_PERCENT_STEPS.map((pct) => {
                                    const currentPct = item.remainingPercent ?? 100;
                                    const active = currentPct === pct;
                                    return (
                                      <button
                                        key={pct}
                                        type="button"
                                        onClick={async () => {
                                          await updateConsumableRemainingPercent(item.id, pct, todayStr);
                                          onToast(`已校准余量为 ${pct}%`, 'info');
                                        }}
                                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition ${
                                          active
                                            ? pct <= 25
                                              ? 'bg-rose-500 text-white shadow-sm'
                                              : 'bg-orange-500 text-white shadow-sm'
                                            : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200/80 dark:border-slate-700'
                                        }`}
                                      >
                                        {pct === 100 ? '满' : pct === 10 ? '快空' : `${pct}%`}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              {(m.estimatedFinalCostPerUseCents !== null || m.estimatedRemainingDays !== null) && (
                                <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed bg-white/80 dark:bg-slate-900/70 rounded-lg px-2.5 py-1.5 space-y-0.5">
                                  {m.estimatedFinalCostPerUseCents !== null && m.estimatedTotalUses !== null && (
                                    <div>
                                      🔢 按已用 {item.usedCount} 次 + 余量 {item.remainingPercent}% 推算：整件约{' '}
                                      <strong className="text-emerald-600 dark:text-emerald-400">{m.estimatedTotalUses} 次</strong>
                                      （剩约 {m.estimatedRemainingUses} 次）· 预计{' '}
                                      <strong className="text-emerald-600 dark:text-emerald-400">
                                        {maskAmount(formatMoney(m.estimatedFinalCostPerUseCents), hideAmounts)}/次
                                      </strong>
                                    </div>
                                  )}
                                  {m.estimatedRemainingDays !== null && m.estimatedFinishDate && (
                                    <div>
                                      📅 按时间推算：预计还能用{' '}
                                      <strong className="text-orange-600 dark:text-orange-400">{m.estimatedRemainingDays} 天</strong>
                                      （约 {m.estimatedFinishDate.slice(5)} 空瓶）
                                      {m.estimatedFinalCostPerDayCents !== null
                                        ? ` · 预计最终日均 ${maskAmount(formatMoney(m.estimatedFinalCostPerDayCents), hideAmounts)}/天`
                                        : ''}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      );
                    })()}

                    {/* 底部快捷动作 */}
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                      {item.status === 'in_use' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleQuickCheckIn(item)}
                            className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold flex items-center justify-center gap-1 active:scale-95 transition"
                          >
                            <Flame className="w-3.5 h-3.5" />
                            用一次 (+1)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFinishDateStr(todayStr);
                              setFinishingItem(item);
                            }}
                            className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold flex items-center gap-1 active:scale-95"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-orange-500" />
                            标记耗尽
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => openCreateForm(item)}
                            className="flex-1 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold flex items-center justify-center gap-1 active:scale-95"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            一键回购 / 再开一件
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailId(item.id)}
                            className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold"
                          >
                            详情
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ---------- 新建 / 编辑消耗品抽屉 ---------- */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10">
          <form
            onSubmit={(e) => void handleSubmitForm(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[85dvh] overflow-y-auto space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">{editingId ? '编辑消耗品' : '新增消耗品记录'}</h3>
              <button type="button" onClick={() => setShowForm(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setTrackingMode('daily')}
                className={`py-2 rounded-lg transition ${
                  trackingMode === 'daily' ? 'bg-orange-500 text-white shadow-sm' : 'text-slate-500'
                }`}
              >
                按天算日均（如洗护）
              </button>
              <button
                type="button"
                onClick={() => setTrackingMode('usage')}
                className={`py-2 rounded-lg transition ${
                  trackingMode === 'usage' ? 'bg-orange-500 text-white shadow-sm' : 'text-slate-500'
                }`}
              >
                按次+按天（如面膜/次卡）
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-500">物品名称 *</label>
                  <input
                    required
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="如 适乐肤洁面、挂耳咖啡"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500">总花费金额（元）*</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={amountStr}
                    onChange={(e) => setAmountStr(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-bold outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-500">分组标签</label>
                  <select
                    value={categoryLabel}
                    onChange={(e) => {
                      const nextCat = e.target.value;
                      setCategoryLabel(nextCat);
                      if (!editingId && isDefaultHealthCategory(nextCat)) {
                        setSyncToHealth(true);
                        if (nextCat === '药品医疗') setHealthScheduleType('prn');
                        else setHealthScheduleType('daily');
                      }
                    }}
                    className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    {CONSUMABLE_TAGS.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-slate-500">
                    总份数/总次数{trackingMode === 'usage' ? '（选填）' : '（选填）'}
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={totalUnitsStr}
                    onChange={(e) => setTotalUnitsStr(e.target.value)}
                    placeholder="如 30 片 / 20 次"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
              </div>

              {/* 同步到「健康 → 补剂/家庭药箱」打卡配置 */}
              <div className="rounded-xl bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/70 dark:border-emerald-900/60 p-3 space-y-2.5 text-xs">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <div className="font-bold text-emerald-800 dark:text-emerald-200">同步到「健康 → 补剂/药箱」</div>
                    <div className="text-[11px] text-emerald-700/70 dark:text-emerald-300/70">
                      开启后可在健康页每日打卡、统计依从率并自动扣库存
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={syncToHealth}
                    onChange={(e) => setSyncToHealth(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500 shrink-0"
                  />
                </label>

                {syncToHealth && (
                  <div className="space-y-2 pt-1 border-t border-emerald-200/50 dark:border-emerald-900/50">
                    <div className="grid grid-cols-3 gap-1.5">
                      <select
                        value={healthScheduleType}
                        onChange={(e) => setHealthScheduleType(e.target.value as SupplementScheduleType)}
                        className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold"
                      >
                        <option value="daily">每日打卡</option>
                        <option value="prn">按需服用</option>
                      </select>
                      <select
                        value={healthTimesPerDay}
                        disabled={healthScheduleType === 'prn'}
                        onChange={(e) => setHealthTimesPerDay(Number(e.target.value))}
                        className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold disabled:opacity-40"
                      >
                        <option value={1}>每日 1 次</option>
                        <option value={2}>每日 2 次</option>
                        <option value={3}>每日 3 次</option>
                      </select>
                      <div className="flex items-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-1.5">
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={healthDosePerTime}
                          onChange={(e) => setHealthDosePerTime(Math.max(1, Number(e.target.value) || 1))}
                          className="w-full py-1 bg-transparent text-center text-[11px] font-bold outline-none"
                        />
                        <select
                          value={healthUnitName}
                          onChange={(e) => setHealthUnitName(e.target.value)}
                          className="bg-transparent text-[10px] font-bold outline-none"
                        >
                          {SUPPLEMENT_UNIT_OPTIONS.map((u) => (
                            <option key={u} value={u}>{u}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {healthScheduleType === 'daily' && (
                      <div className="flex flex-wrap gap-1">
                        {SUPPLEMENT_TIME_SLOT_ORDER.map((s) => {
                          const active = healthTimeSlots.includes(s);
                          return (
                            <button
                              key={s}
                              type="button"
                              onClick={() =>
                                setHealthTimeSlots((prev) => {
                                  if (s === 'any') return ['any'];
                                  const cleaned = prev.filter((x) => x !== 'any');
                                  if (cleaned.includes(s)) {
                                    const next = cleaned.filter((x) => x !== s);
                                    return next.length > 0 ? next : ['any'];
                                  }
                                  return [...cleaned, s];
                                })
                              }
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                                active
                                  ? 'bg-emerald-500 text-white'
                                  : 'bg-white dark:bg-slate-800 text-slate-500'
                              }`}
                            >
                              {SUPPLEMENT_TIME_SLOT_META[s].shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 速溶 / 浓缩咖啡液 / 茶包：同步咖啡因摄入到健康代谢曲线 */}
              <div className="rounded-xl bg-amber-50/60 dark:bg-amber-950/25 border border-amber-200/70 dark:border-amber-900/60 p-3 space-y-2.5 text-xs">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <div className="font-bold text-amber-900 dark:text-amber-200">
                      ☕ 同步咖啡因摄入（速溶 / 浓缩液 / 茶包）
                    </div>
                    <div className="text-[11px] text-amber-700/75 dark:text-amber-300/75">
                      开启后每次点「+1 次」自动同步对应咖啡因至健康代谢曲线（0 元不重复记账）
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={caffeineSyncEnabled}
                    onChange={(e) => setCaffeineSyncEnabled(e.target.checked)}
                    className="w-4 h-4 accent-amber-500 shrink-0"
                  />
                </label>

                {caffeineSyncEnabled && (
                  <div className="space-y-2 pt-1 border-t border-amber-200/60 dark:border-amber-900/50">
                    <div className="grid grid-cols-3 gap-1.5">
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">每次咖啡因(mg)</span>
                        <input
                          type="number"
                          min={0}
                          max={600}
                          value={caffeineMgPerUse}
                          onChange={(e) => setCaffeineMgPerUse(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">冲泡容量(ml)</span>
                        <input
                          type="number"
                          min={0}
                          max={1500}
                          value={caffeineVolPerUse}
                          onChange={(e) => setCaffeineVolPerUse(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">饮品类型</span>
                        <select
                          value={caffeineDrinkCat}
                          onChange={(e) => setCaffeineDrinkCat(e.target.value as DrinkCategory)}
                          className="w-full px-1.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold outline-none"
                        >
                          <option value="coffee">咖啡</option>
                          <option value="tea">纯茶</option>
                          <option value="milk_tea">奶茶</option>
                          <option value="soda_bottled">碳酸饮料</option>
                          <option value="energy">功能饮料</option>
                        </select>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">控糖健康分级</span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'clean', label: '绿灯', active: 'bg-emerald-500 text-white' },
                              { id: 'moderate', label: '黄灯', active: 'bg-amber-500 text-white' },
                              { id: 'unhealthy', label: '红灯', active: 'bg-rose-500 text-white' }
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setCaffeineHealthTier(opt.id)}
                              className={`py-1 rounded-lg text-[11px] font-bold transition ${
                                caffeineHealthTier === opt.id
                                  ? opt.active
                                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">每份含糖量(g)</span>
                        <input
                          type="number"
                          min={0}
                          max={200}
                          step="0.5"
                          value={caffeineSugarG}
                          onChange={(e) => setCaffeineSugarG(e.target.value)}
                          className="w-full px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {!editingId && (
                <label className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs cursor-pointer">
                  <div>
                    <div className="font-bold">立即开启使用</div>
                    <div className="text-[11px] text-slate-400">关闭则先存入「未开封囤货」，拆封时再开始计日均</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={startImmediately}
                    onChange={(e) => setStartImmediately(e.target.checked)}
                    className="w-4 h-4 accent-orange-500"
                  />
                </label>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-500">购买日期</label>
                  <input
                    required
                    type="date"
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
                {startImmediately && (
                  <div>
                    <label className="text-xs text-slate-500">开启日期</label>
                    <input
                      required
                      type="date"
                      value={openedDate}
                      onChange={(e) => setOpenedDate(e.target.value)}
                      className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    />
                  </div>
                )}
              </div>

              <div>
                <label className="text-xs text-slate-500">过期日期 / 保质期至（选填，30天内自动临期提醒）</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="date"
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="flex-1 px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                  {expiryDate && (
                    <button
                      type="button"
                      onClick={() => setExpiryDate('')}
                      className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs text-slate-500"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="text-xs text-slate-500">习惯使用频率（选填，不打卡也能自动估算单次成本）</label>
                <select
                  value={habitUsesPerWeek}
                  onChange={(e) => setHabitUsesPerWeek(Number(e.target.value))}
                  className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                >
                  {HABIT_FREQUENCY_OPTIONS.map((opt) => (
                    <option key={opt.perWeek} value={opt.perWeek}>{opt.label}</option>
                  ))}
                </select>
              </div>

              {/* 同步到「健康 → 补剂/家庭药箱」打卡配置 */}
              <div className="rounded-xl bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/70 dark:border-emerald-900/60 p-3 space-y-2.5 text-xs">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <div className="font-bold text-emerald-800 dark:text-emerald-200">同步到「健康 → 补剂/药箱」</div>
                    <div className="text-[11px] text-emerald-700/70 dark:text-emerald-300/70">
                      开启后可在健康页每日打卡、统计依从率并自动扣库存
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={syncToHealth}
                    onChange={(e) => setSyncToHealth(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500 shrink-0"
                  />
                </label>

                {syncToHealth && (
                  <div className="space-y-2 pt-1 border-t border-emerald-200/50 dark:border-emerald-900/50">
                    <div className="grid grid-cols-3 gap-1.5">
                      <select
                        value={healthScheduleType}
                        onChange={(e) => setHealthScheduleType(e.target.value as SupplementScheduleType)}
                        className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold"
                      >
                        <option value="daily">每日打卡</option>
                        <option value="prn">按需服用</option>
                      </select>
                      <select
                        value={healthTimesPerDay}
                        disabled={healthScheduleType === 'prn'}
                        onChange={(e) => setHealthTimesPerDay(Number(e.target.value))}
                        className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold disabled:opacity-40"
                      >
                        <option value={1}>每日 1 次</option>
                        <option value={2}>每日 2 次</option>
                        <option value={3}>每日 3 次</option>
                      </select>
                      <div className="flex items-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-1.5">
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={healthDosePerTime}
                          onChange={(e) => setHealthDosePerTime(Math.max(1, Number(e.target.value) || 1))}
                          className="w-full py-1 bg-transparent text-center text-[11px] font-bold outline-none"
                        />
                        <select
                          value={healthUnitName}
                          onChange={(e) => setHealthUnitName(e.target.value)}
                          className="bg-transparent text-[10px] font-bold outline-none"
                        >
                          {SUPPLEMENT_UNIT_OPTIONS.map((u) => (
                            <option key={u} value={u}>{u}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {healthScheduleType === 'daily' && (
                      <div className="flex flex-wrap gap-1">
                        {SUPPLEMENT_TIME_SLOT_ORDER.map((s) => {
                          const active = healthTimeSlots.includes(s);
                          return (
                            <button
                              key={s}
                              type="button"
                              onClick={() =>
                                setHealthTimeSlots((prev) => {
                                  if (s === 'any') return ['any'];
                                  const cleaned = prev.filter((x) => x !== 'any');
                                  if (cleaned.includes(s)) {
                                    const next = cleaned.filter((x) => x !== s);
                                    return next.length > 0 ? next : ['any'];
                                  }
                                  return [...cleaned, s];
                                })
                              }
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                                active
                                  ? 'bg-emerald-500 text-white'
                                  : 'bg-white dark:bg-slate-800 text-slate-500'
                              }`}
                            >
                              {SUPPLEMENT_TIME_SLOT_META[s].shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 速溶 / 浓缩咖啡液 / 茶包：同步咖啡因摄入到健康代谢曲线 */}
              <div className="rounded-xl bg-amber-50/60 dark:bg-amber-950/25 border border-amber-200/70 dark:border-amber-900/60 p-3 space-y-2.5 text-xs">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <div className="font-bold text-amber-900 dark:text-amber-200">
                      ☕ 同步咖啡因摄入（速溶 / 浓缩液 / 茶包）
                    </div>
                    <div className="text-[11px] text-amber-700/75 dark:text-amber-300/75">
                      开启后每次点「+1 次」自动同步对应咖啡因至健康代谢曲线（0 元不重复记账）
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={caffeineSyncEnabled}
                    onChange={(e) => setCaffeineSyncEnabled(e.target.checked)}
                    className="w-4 h-4 accent-amber-500 shrink-0"
                  />
                </label>

                {caffeineSyncEnabled && (
                  <div className="space-y-2 pt-1 border-t border-amber-200/60 dark:border-amber-900/50">
                    <div className="grid grid-cols-3 gap-1.5">
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">每次咖啡因(mg)</span>
                        <input
                          type="number"
                          min={0}
                          max={600}
                          value={caffeineMgPerUse}
                          onChange={(e) => setCaffeineMgPerUse(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">冲泡容量(ml)</span>
                        <input
                          type="number"
                          min={0}
                          max={1500}
                          value={caffeineVolPerUse}
                          onChange={(e) => setCaffeineVolPerUse(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">饮品类型</span>
                        <select
                          value={caffeineDrinkCat}
                          onChange={(e) => setCaffeineDrinkCat(e.target.value as DrinkCategory)}
                          className="w-full px-1.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold outline-none"
                        >
                          <option value="coffee">咖啡</option>
                          <option value="tea">纯茶</option>
                          <option value="milk_tea">奶茶</option>
                          <option value="soda_bottled">碳酸饮料</option>
                          <option value="energy">功能饮料</option>
                        </select>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">控糖健康分级</span>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'clean', label: '绿灯', active: 'bg-emerald-500 text-white' },
                              { id: 'moderate', label: '黄灯', active: 'bg-amber-500 text-white' },
                              { id: 'unhealthy', label: '红灯', active: 'bg-rose-500 text-white' }
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setCaffeineHealthTier(opt.id)}
                              className={`py-1 rounded-lg text-[11px] font-bold transition ${
                                caffeineHealthTier === opt.id
                                  ? opt.active
                                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block mb-0.5">每份含糖量(g)</span>
                        <input
                          type="number"
                          min={0}
                          max={200}
                          step="0.5"
                          value={caffeineSugarG}
                          onChange={(e) => setCaffeineSugarG(e.target.value)}
                          className="w-full px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold outline-none"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {!editingId && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2.5">
                  <label className="flex items-center justify-between text-xs cursor-pointer">
                    <div>
                      <div className="font-bold">同步记一笔消费账单</div>
                      <div className="text-[11px] text-slate-400">已记过账的旧物品请保持关闭，防止重复扣款</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={syncTransaction}
                      onChange={(e) => setSyncTransaction(e.target.checked)}
                      className="w-4 h-4 accent-emerald-500"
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
                placeholder="备注（如规格 500ml、购买渠道、使用感受）"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-bold"
            >
              保存消耗品
            </button>
          </form>
        </div>
      )}

      {/* ---------- 标记耗尽确认弹窗 ---------- */}
      {finishingItem && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10">
          <form
            onSubmit={(e) => void handleConfirmFinish(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">标记「{finishingItem.name}」已耗尽</h3>
              <button type="button" onClick={() => setFinishingItem(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="text-xs text-slate-500">
              开启日期：{finishingItem.openedDate ?? finishingItem.purchaseDate} · 总金额：{formatMoney(finishingItem.totalAmountCents)}
            </div>
            <div>
              <label className="text-xs font-medium text-slate-500">耗尽日期</label>
              <input
                required
                type="date"
                value={finishDateStr}
                onChange={(e) => setFinishDateStr(e.target.value)}
                className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm outline-none"
              />
            </div>
            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-bold"
            >
              确认耗尽并定格最终成本
            </button>
          </form>
        </div>
      )}

      {/* ---------- 消耗品详情与使用打卡历史抽屉 ---------- */}
      {detailItem && (() => {
        const m = computeConsumableMetrics(detailItem, todayStr);
        return (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10">
            <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[85dvh] overflow-y-auto space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-bold text-base truncate">{detailItem.name}</h3>
                  <div className="text-[11px] text-slate-400">
                    {detailItem.categoryLabel} · 购于 {detailItem.purchaseDate}
                    {detailItem.expiryDate ? ` · 效期至 ${detailItem.expiryDate}` : ''}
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
                    className="text-xs font-semibold text-emerald-600 px-2 py-1"
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(`确认删除消耗品「${detailItem.name}」？（不影响已产生的历史消费账单）`)) return;
                      await deleteConsumable(detailItem.id);
                      setDetailId(null);
                      onToast('已删除消耗品记录', 'info');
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

              <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 dark:bg-slate-800/70 rounded-2xl p-3">
                <div>
                  <div className="text-[10px] text-slate-400">总金额</div>
                  <div className="text-sm font-bold tabular-nums mt-0.5">
                    {maskAmount(formatMoney(detailItem.totalAmountCents), hideAmounts)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">日均（{m.usedDays}天）</div>
                  <div className="text-sm font-bold text-orange-600 tabular-nums mt-0.5">
                    {m.costPerDayCents !== null ? maskAmount(formatMoney(m.costPerDayCents), hideAmounts) : '-'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">单次（{detailItem.usedCount}次）</div>
                  <div className="text-sm font-bold text-emerald-600 tabular-nums mt-0.5">
                    {m.costPerUseCents !== null ? maskAmount(formatMoney(m.costPerUseCents), hideAmounts) : '-'}
                  </div>
                </div>
              </div>

              {detailItem.note && (
                <div className="text-xs text-slate-500 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 rounded-xl">
                  备注：{detailItem.note}
                </div>
              )}

              {detailItem.status === 'finished' && (
                <button
                  type="button"
                  onClick={async () => {
                    await reopenConsumable(detailItem.id);
                    setStatusTab('in_use');
                    onToast('已恢复为「使用中」', 'info');
                  }}
                  className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  误点耗尽？恢复为「使用中」
                </button>
              )}

              {/* 打卡记录与撤回 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-1 h-4 rounded-full bg-orange-500 shrink-0" />
                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                      使用打卡记录（共 {detailItem.usedCount} 次）
                    </span>
                  </div>
                  {detailItem.usageLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        await undoLastConsumableUsage(detailItem.id);
                        onToast('已撤回最近一次打卡', 'info');
                      }}
                      className="text-[11px] font-semibold text-rose-500 flex items-center gap-0.5"
                    >
                      <RotateCcw className="w-3 h-3" />
                      撤回最近一次
                    </button>
                  )}
                </div>

                {detailItem.usageLogs.length === 0 ? (
                  <div className="text-xs text-slate-400 py-4 text-center">暂无按次打卡记录</div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
                    {detailItem.usageLogs.map((log) => (
                      <div key={log.id} className="py-2 flex items-center justify-between gap-2 text-xs font-mono">
                        <span className="text-slate-600 dark:text-slate-300">
                          {log.date}
                          {log.time ? ` ${log.time}` : ''}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-bold text-emerald-600">+{log.count} 次</span>
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteConsumableUsageLog(detailItem.id, log.id);
                              onToast(`已删除 ${log.date} 的打卡记录`, 'info');
                            }}
                            className="p-1 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                            aria-label="删除该条记录"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ---------- 一键批量勾选同步到「健康 → 补剂/药箱」弹窗 ---------- */}
      {batchSyncOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center">
          <div className="w-full max-w-lg max-h-[85dvh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <div className="text-sm font-extrabold text-slate-900 dark:text-white">一键勾选同步到健康</div>
                <div className="text-[11px] text-slate-400">勾中的物品会同步进入「健康 → 补剂 / 家庭药箱」共用同一份库存</div>
              </div>
              <button type="button" onClick={() => setBatchSyncOpen(false)} className="p-1.5 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
              {unsyncedForHealth.map((item) => {
                const checked = Boolean(batchSyncSelected[item.id]);
                const plan = batchSyncPlans[item.id] ?? resolveHealthPlan(item);
                return (
                  <div
                    key={item.id}
                    className={`rounded-2xl border p-3 space-y-2 transition ${
                      checked
                        ? 'border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <label className="flex items-center gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setBatchSyncSelected((prev) => ({ ...prev, [item.id]: e.target.checked }))
                        }
                        className="w-4 h-4 accent-emerald-500 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate">{item.name}</div>
                        <div className="text-[10px] text-slate-400">
                          {item.categoryLabel}
                          {item.totalUnits ? ` · 共 ${item.totalUnits} 份` : ''}
                          {item.expiryDate ? ` · 效期 ${item.expiryDate}` : ''}
                        </div>
                      </div>
                    </label>
                    {checked && (
                      <div className="pl-6 grid grid-cols-3 gap-1.5 text-[11px]">
                        <select
                          value={plan.scheduleType}
                          onChange={(e) =>
                            setBatchSyncPlans((prev) => ({
                              ...prev,
                              [item.id]: { ...plan, scheduleType: e.target.value as SupplementScheduleType }
                            }))
                          }
                          className="px-2 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold"
                        >
                          <option value="daily">每日打卡</option>
                          <option value="prn">按需服用</option>
                        </select>
                        <select
                          value={plan.timesPerDay}
                          disabled={plan.scheduleType === 'prn'}
                          onChange={(e) =>
                            setBatchSyncPlans((prev) => ({
                              ...prev,
                              [item.id]: { ...plan, timesPerDay: Number(e.target.value) }
                            }))
                          }
                          className="px-2 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold disabled:opacity-40"
                        >
                          <option value={1}>每日 1 次</option>
                          <option value={2}>每日 2 次</option>
                          <option value={3}>每日 3 次</option>
                        </select>
                        <div className="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-2">
                          <input
                            type="number"
                            min={1}
                            max={20}
                            value={plan.dosePerTime}
                            onChange={(e) =>
                              setBatchSyncPlans((prev) => ({
                                ...prev,
                                [item.id]: { ...plan, dosePerTime: Math.max(1, Number(e.target.value) || 1) }
                              }))
                            }
                            className="w-full py-1 bg-transparent text-center font-bold outline-none"
                          />
                          <span className="text-[10px] text-slate-400 shrink-0">{plan.unitName}</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 safe-pb">
              <button
                type="button"
                onClick={() => void handleConfirmBatchSync()}
                className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold"
              >
                确认同步到健康（已选 {Object.values(batchSyncSelected).filter(Boolean).length} 项）
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
