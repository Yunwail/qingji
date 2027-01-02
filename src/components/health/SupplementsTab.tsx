import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CalendarPlus,
  Check,
  CheckCheck,
  CheckCircle2,
  Edit3,
  Flame,
  Import,
  Package,
  Pill,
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
  ConsumableHealthPlan,
  ConsumableItem,
  ConsumableStatus,
  ConsumableUsageLog,
  SupplementScheduleType,
  SupplementTimeSlot
} from '../../types';
import {
  createConsumable,
  finishConsumable,
  openConsumable,
  reopenConsumable,
  updateConsumable
} from '../../services/consumableService';
import {
  batchSyncConsumablesToHealth,
  buildSupplementHeatmap,
  checkInAllRemainingToday,
  checkInSupplement,
  computeHealthSupplementsOverview,
  computeSupplementItemStats,
  createDefaultPlanForCategory,
  deleteSupplementCheckInLog,
  formatScheduleBadge,
  getDailyDoseProgress,
  getSupplementVerbMeta,
  isDefaultHealthCategory,
  isLikelyCountOnlyMedicine,
  resolveHealthPlan,
  SUPPLEMENT_TIME_SLOT_META,
  SUPPLEMENT_TIME_SLOT_ORDER,
  SUPPLEMENT_UNIT_OPTIONS,
  undoSupplementCheckInForDate,
  unsyncConsumableFromHealth
} from '../../services/supplementService';
import { getLocalDateString, getLocalTimeString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { maskAmount } from '../common/PrivacyEyeButton';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { CareRoutinesSection } from './CareRoutinesSection';
import { computeCareRoutinesOverview } from '../../services/careRoutineService';

export type SupplementsSubView = 'checkin' | 'laundry' | 'cabinet';

interface SupplementsTabProps {
  hideAmounts: boolean;
  externalSubView?: SupplementsSubView | null;
  onClearExternalSubView?: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function SupplementsTab({
  hideAmounts,
  externalSubView,
  onClearExternalSubView,
  onToast
}: SupplementsTabProps) {
  const allConsumables =
    useLiveQuery(
      () => db.consumables.toArray().then((l) => l.sort((a, b) => b.updatedAt - a.updatedAt)),
      []
    ) ?? [];
  const careRoutines = useLiveQuery(() => db.careRoutines.toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.isArchived), [accounts]);
  const careOverview = useMemo(() => computeCareRoutinesOverview(careRoutines), [careRoutines]);
  const careAttentionCount = careOverview.overdueCount + careOverview.dueTodayCount;

  const [todayStr, setTodayStr] = useState(() => getLocalDateString());
  useEffect(() => {
    const syncDate = () => {
      const next = getLocalDateString();
      setTodayStr((prev) => (prev === next ? prev : next));
    };
    const timer = window.setInterval(syncDate, 60_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') syncDate();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const syncedItems = useMemo(() => allConsumables.filter((i) => i.syncToHealth), [allConsumables]);
  const unsyncedItems = useMemo(() => {
    return allConsumables
      .filter((i) => !i.syncToHealth && i.status !== 'finished')
      .sort((a, b) => {
        const aScore = isDefaultHealthCategory(a.categoryLabel) || /维生|药|鱼油|钙|镁|褪黑|益生/.test(a.name) ? 1 : 0;
        const bScore = isDefaultHealthCategory(b.categoryLabel) || /维生|药|鱼油|钙|镁|褪黑|益生/.test(b.name) ? 1 : 0;
        return bScore - aScore || b.updatedAt - a.updatedAt;
      });
  }, [allConsumables]);

  const [subView, setSubView] = useState<SupplementsSubView>('checkin');
  useEffect(() => {
    if (externalSubView) {
      setSubView(externalSubView);
      onClearExternalSubView?.();
    }
  }, [externalSubView, onClearExternalSubView]);
  const [cabinetStatus, setCabinetStatus] = useState<ConsumableStatus>('in_use');
  const [heatmapTarget, setHeatmapTarget] = useState<string>('all');
  const [selectedHeatDate, setSelectedHeatDate] = useState<string | null>(null);

  // 批量从消耗品勾选同步弹窗
  const [importOpen, setImportOpen] = useState(false);
  const [selectedImportIds, setSelectedImportIds] = useState<Record<string, boolean>>({});
  const [importPlans, setImportPlans] = useState<Record<string, ConsumableHealthPlan>>({});

  // 新建 / 编辑 / 补货回购 表单弹窗
  const [formOpen, setFormOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState<'维生素补剂' | '药品医疗'>('维生素补剂');
  const [formScheduleType, setFormScheduleType] = useState<SupplementScheduleType>('daily');
  const [formTimesPerDay, setFormTimesPerDay] = useState(1);
  const [formDosePerTime, setFormDosePerTime] = useState(1);
  const [formUnitName, setFormUnitName] = useState('粒');
  const [formTimeSlots, setFormTimeSlots] = useState<SupplementTimeSlot[]>(['morning']);
  const [formCountMode, setFormCountMode] = useState<'fixed_total' | 'count_only'>('fixed_total');
  const [formCountModeTouched, setFormCountModeTouched] = useState(false);
  const [formTotalUnits, setFormTotalUnits] = useState('60');
  const [formAmountYuan, setFormAmountYuan] = useState('');
  const [formPurchaseDate, setFormPurchaseDate] = useState(todayStr);
  const [formStartNow, setFormStartNow] = useState(true);
  const [formExpiryDate, setFormExpiryDate] = useState('');
  const [formSyncLedger, setFormSyncLedger] = useState(false);
  const [formAccountId, setFormAccountId] = useState('');
  const [formNote, setFormNote] = useState('');
  const [savingForm, setSavingForm] = useState(false);

  // 单品详情 & 补卡弹窗
  const [detailItemId, setDetailItemId] = useState<string | null>(null);
  const [showAllDetailLogs, setShowAllDetailLogs] = useState(false);
  const [backfillDate, setBackfillDate] = useState(todayStr);
  const [backfillTime, setBackfillTime] = useState(getLocalTimeString());

  useEffect(() => {
    if (!formAccountId && activeAccounts.length > 0) {
      setFormAccountId(activeAccounts[0].id);
    }
  }, [activeAccounts, formAccountId]);

  useModalBackHandler(importOpen, () => setImportOpen(false), 'supp_import_modal');
  useModalBackHandler(formOpen, () => setFormOpen(false), 'supp_form_modal');
  useModalBackHandler(Boolean(detailItemId) && !formOpen, () => setDetailItemId(null), 'supp_detail_modal');

  const overview = useMemo(
    () => computeHealthSupplementsOverview(syncedItems, todayStr),
    [syncedItems, todayStr]
  );

  const itemStatsMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeSupplementItemStats>>();
    for (const item of syncedItems) {
      map.set(item.id, computeSupplementItemStats(item, todayStr, 30));
    }
    return map;
  }, [syncedItems, todayStr]);

  const activeDailyItems = useMemo(
    () => syncedItems.filter((i) => i.status === 'in_use' && resolveHealthPlan(i).scheduleType === 'daily'),
    [syncedItems]
  );
  const activePrnItems = useMemo(
    () => syncedItems.filter((i) => i.status === 'in_use' && resolveHealthPlan(i).scheduleType === 'prn'),
    [syncedItems]
  );

  // 按所有已选时段分组每日计划补剂（多时段如「早 + 晚」在对应分组均可打卡，共享同一今日进度）
  const dailySlotGroups = useMemo(() => {
    const groups: Array<{ slot: SupplementTimeSlot; items: ConsumableItem[] }> = [];
    for (const slot of SUPPLEMENT_TIME_SLOT_ORDER) {
      const matched = activeDailyItems.filter((item) => {
        const slots = resolveHealthPlan(item).timeSlots;
        if (slots.length === 0) return slot === 'any';
        return slots.includes(slot);
      });
      if (matched.length > 0) {
        groups.push({ slot, items: matched });
      }
    }
    return groups;
  }, [activeDailyItems]);

  const heatmapCells = useMemo(
    () => buildSupplementHeatmap(syncedItems, heatmapTarget, todayStr, 30),
    [syncedItems, heatmapTarget, todayStr]
  );

  const selectedHeatCell = useMemo(
    () => (selectedHeatDate ? heatmapCells.find((c) => c.date === selectedHeatDate) ?? null : null),
    [heatmapCells, selectedHeatDate]
  );

  // 家庭药箱列表（过期/临期优先置顶）
  const cabinetList = useMemo(() => {
    const rankExpiry = (item: ConsumableItem) => {
      const st = itemStatsMap.get(item.id);
      if (!st) return 3;
      if (st.expiryStatus === 'expired') return 0;
      if (st.expiryStatus === 'expiring_soon') return 1;
      if (st.needsRestock) return 2;
      return 3;
    };
    return syncedItems
      .filter((i) => i.status === cabinetStatus)
      .sort((a, b) => rankExpiry(a) - rankExpiry(b) || b.updatedAt - a.updatedAt);
  }, [syncedItems, cabinetStatus, itemStatsMap]);

  const detailItem = useMemo(
    () => (detailItemId ? syncedItems.find((i) => i.id === detailItemId) ?? null : null),
    [syncedItems, detailItemId]
  );

  const sortedDetailLogs = useMemo(() => {
    if (!detailItem) return [];
    return [...detailItem.usageLogs].sort((a, b) =>
      a.date === b.date
        ? (b.time ?? '').localeCompare(a.time ?? '') || b.createdAt - a.createdAt
        : b.date.localeCompare(a.date)
    );
  }, [detailItem]);

  useEffect(() => {
    setShowAllDetailLogs(false);
  }, [detailItemId]);

  // ==================== 交互操作 ====================

  const promptFinishIfReached = async (item: { id: string; name: string }, reachedTotalUnits: boolean) => {
    if (!reachedTotalUnits) return;
    if (window.confirm(`「${item.name}」已达预设总数量，是否标记为已用完？`)) {
      try {
        await finishConsumable(item.id, todayStr);
        onToast(`已将「${item.name}」标记为已用完`, 'info');
      } catch (err) {
        onToast(err instanceof Error ? err.message : '标记用完失败', 'error');
      }
    }
  };

  const handleToggleDailyCheckIn = async (item: ConsumableItem, slot?: SupplementTimeSlot) => {
    if (busyItemId === item.id || batchBusy) return;
    const plan = resolveHealthPlan(item);
    const prog = getDailyDoseProgress(item, todayStr);
    setBusyItemId(item.id);
    try {
      if (plan.timesPerDay === 1 && prog.isDone) {
        await undoSupplementCheckInForDate(item.id, todayStr);
        onToast(`已撤销今日「${item.name}」打卡`, 'info');
      } else {
        const { reachedTotalUnits } = await checkInSupplement(item.id, {
          date: todayStr,
          time: getLocalTimeString(),
          slot
        });
        const nextTimes = prog.takenTimes + 1;
        onToast(
          nextTimes >= plan.timesPerDay
            ? `已完成今日「${item.name}」（-${plan.dosePerTime}${plan.unitName}）`
            : `「${item.name}」已打卡 ${nextTimes}/${plan.timesPerDay} 次`,
          'success'
        );
        await promptFinishIfReached(item, reachedTotalUnits);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleUndoTodayOne = async (item: ConsumableItem) => {
    if (busyItemId === item.id || batchBusy) return;
    setBusyItemId(item.id);
    try {
      await undoSupplementCheckInForDate(item.id, todayStr);
      onToast(`已撤销一次「${item.name}」打卡`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '撤销失败', 'error');
    } finally {
      setBusyItemId(null);
    }
  };

  const handlePrnTake = async (item: ConsumableItem) => {
    if (busyItemId === item.id || batchBusy) return;
    const plan = resolveHealthPlan(item);
    const verbs = getSupplementVerbMeta(item, plan);
    const nowTime = getLocalTimeString();
    setBusyItemId(item.id);
    try {
      const { reachedTotalUnits } = await checkInSupplement(item.id, { date: todayStr, time: nowTime });
      onToast(`已记录 ${nowTime} ${verbs.actionVerb}「${item.name}」${plan.dosePerTime}${plan.unitName}`, 'success');
      await promptFinishIfReached(item, reachedTotalUnits);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '记录失败', 'error');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleCheckInAllRemaining = async () => {
    if (batchBusy) return;
    setBatchBusy(true);
    try {
      const { checkedCount, reachedItems } = await checkInAllRemainingToday(todayStr);
      if (checkedCount > 0) {
        onToast(`已一键完成今日剩余 ${checkedCount} 次打卡！`, 'success');
        for (const reached of reachedItems) {
          await promptFinishIfReached(reached, true);
        }
      } else {
        onToast('今日每日计划已全部完成', 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '一键打卡失败', 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const openImportModal = () => {
    const preChecked: Record<string, boolean> = {};
    const plans: Record<string, ConsumableHealthPlan> = {};
    for (const item of unsyncedItems) {
      plans[item.id] = createDefaultPlanForCategory(item.categoryLabel, item.name);
      if (isDefaultHealthCategory(item.categoryLabel) || /维生|药|鱼油|钙|镁|褪黑|益生/.test(item.name)) {
        preChecked[item.id] = true;
      }
    }
    setSelectedImportIds(preChecked);
    setImportPlans(plans);
    setImportOpen(true);
  };

  const handleConfirmBatchImport = async () => {
    const chosen = unsyncedItems.filter((i) => selectedImportIds[i.id]);
    if (chosen.length === 0) {
      onToast('请至少勾选一项消耗品', 'error');
      return;
    }
    try {
      const count = await batchSyncConsumablesToHealth(
        chosen.map((i) => {
          const p = importPlans[i.id] ?? resolveHealthPlan(i);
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
      setImportOpen(false);
      onToast(`已一键同步 ${count} 项到健康补剂与家庭药箱`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '同步失败', 'error');
    }
  };

  const openNewForm = (prefill?: ConsumableItem, isRestock = false) => {
    if (prefill && !isRestock) {
      const plan = resolveHealthPlan(prefill);
      const hasTotal = Boolean(prefill.totalUnits && prefill.totalUnits > 0);
      setEditingItemId(prefill.id);
      setFormName(prefill.name);
      setFormCategory(prefill.categoryLabel === '药品医疗' ? '药品医疗' : '维生素补剂');
      setFormScheduleType(plan.scheduleType);
      setFormTimesPerDay(plan.timesPerDay);
      setFormDosePerTime(plan.dosePerTime);
      setFormUnitName(plan.unitName);
      setFormTimeSlots(plan.timeSlots);
      setFormCountMode(hasTotal ? 'fixed_total' : 'count_only');
      setFormCountModeTouched(true);
      setFormTotalUnits(hasTotal ? String(prefill.totalUnits) : '');
      setFormAmountYuan(prefill.totalAmountCents > 0 ? centsToYuanString(prefill.totalAmountCents) : '');
      setFormPurchaseDate(prefill.purchaseDate);
      setFormStartNow(prefill.status !== 'unopened');
      setFormExpiryDate(prefill.expiryDate ?? '');
      setFormSyncLedger(false);
      setFormNote(prefill.note);
    } else if (prefill && isRestock) {
      const plan = resolveHealthPlan(prefill);
      const hasTotal = Boolean(prefill.totalUnits && prefill.totalUnits > 0);
      setEditingItemId(null);
      setFormName(prefill.name);
      setFormCategory(prefill.categoryLabel === '药品医疗' ? '药品医疗' : '维生素补剂');
      setFormScheduleType(plan.scheduleType);
      setFormTimesPerDay(plan.timesPerDay);
      setFormDosePerTime(plan.dosePerTime);
      setFormUnitName(plan.unitName);
      setFormTimeSlots(plan.timeSlots);
      setFormCountMode(hasTotal ? 'fixed_total' : 'count_only');
      setFormCountModeTouched(true);
      setFormTotalUnits(hasTotal ? String(prefill.totalUnits) : '');
      setFormAmountYuan(prefill.totalAmountCents > 0 ? centsToYuanString(prefill.totalAmountCents) : '');
      setFormPurchaseDate(todayStr);
      setFormStartNow(false); // 补货默认囤货未开封，可随时改
      setFormExpiryDate('');
      setFormSyncLedger(true);
      setFormNote(prefill.note);
    } else {
      setEditingItemId(null);
      setFormName('');
      setFormCategory('维生素补剂');
      setFormScheduleType('daily');
      setFormTimesPerDay(1);
      setFormDosePerTime(1);
      setFormUnitName('粒');
      setFormTimeSlots(['morning']);
      setFormCountMode('fixed_total');
      setFormCountModeTouched(false);
      setFormTotalUnits('60');
      setFormAmountYuan('');
      setFormPurchaseDate(todayStr);
      setFormStartNow(true);
      setFormExpiryDate('');
      setFormSyncLedger(false);
      setFormNote('');
    }
    setFormOpen(true);
  };

  const toggleFormSlot = (slot: SupplementTimeSlot) => {
    setFormTimeSlots((prev) => {
      if (slot === 'any') return ['any'];
      const cleaned = prev.filter((s) => s !== 'any');
      if (cleaned.includes(slot)) {
        const next = cleaned.filter((s) => s !== slot);
        return next.length > 0 ? next : ['any'];
      }
      return [...cleaned, slot];
    });
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      onToast('请输入药品或补剂名称', 'error');
      return;
    }
    setSavingForm(true);
    try {
      const amountCents = formAmountYuan.trim() ? parseAmountToCents(formAmountYuan) : 0;
      const totalUnits =
        formCountMode === 'count_only'
          ? undefined
          : formTotalUnits.trim()
            ? Math.max(1, Math.floor(Number(formTotalUnits)))
            : undefined;
      const healthPlan: ConsumableHealthPlan = {
        scheduleType: formScheduleType,
        timesPerDay: formScheduleType === 'prn' ? 1 : Math.max(1, formTimesPerDay),
        dosePerTime: Math.max(1, formDosePerTime),
        unitName: formUnitName.trim() || (formCountMode === 'count_only' ? '次' : '粒'),
        timeSlots: formTimeSlots.length > 0 ? formTimeSlots : ['any']
      };

      if (editingItemId) {
        await updateConsumable(editingItemId, {
          name: formName,
          categoryLabel: formCategory,
          totalAmountCents: amountCents,
          purchaseDate: formPurchaseDate,
          expiryDate: formExpiryDate,
          totalUnits,
          syncToHealth: true,
          healthPlan,
          note: formNote
        });
        onToast('计划与库存信息已更新', 'success');
      } else {
        await createConsumable({
          name: formName,
          categoryLabel: formCategory,
          totalAmountCents: amountCents,
          trackingMode: 'usage',
          startImmediately: formStartNow,
          purchaseDate: formPurchaseDate,
          openedDate: formStartNow ? formPurchaseDate : undefined,
          expiryDate: formExpiryDate || undefined,
          totalUnits,
          syncToHealth: true,
          healthPlan,
          syncTransaction: formSyncLedger && amountCents > 0,
          accountId: formAccountId,
          expenseCategoryId: 'cat_s_other_med',
          note: formNote
        });
        onToast(
          formSyncLedger && amountCents > 0
            ? `已加入药箱、消耗品库并同步记账`
            : `已加入药箱并同步到消耗品库`,
          'success'
        );
      }
      setFormOpen(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSavingForm(false);
    }
  };

  const handleBackfillCheckIn = async () => {
    if (!detailItem || busyItemId === detailItem.id) return;
    setBusyItemId(detailItem.id);
    try {
      const { reachedTotalUnits } = await checkInSupplement(detailItem.id, { date: backfillDate, time: backfillTime });
      onToast(`已补记 ${backfillDate} ${backfillTime} 服用记录`, 'success');
      await promptFinishIfReached(detailItem, reachedTotalUnits);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '补卡失败', 'error');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleDeleteSingleLog = async (item: ConsumableItem, log: ConsumableUsageLog) => {
    if (!window.confirm(`确认删除 ${log.date}${log.time ? ` ${log.time}` : ''} 的打卡记录？`)) return;
    try {
      await deleteSupplementCheckInLog(item.id, log.id);
      onToast(`已删除 ${log.date}${log.time ? ` ${log.time}` : ''} 的打卡记录`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  const handleUnsync = async (item: ConsumableItem) => {
    if (!window.confirm(`将「${item.name}」移出健康打卡与家庭药箱？（资产消耗品库中的原记录与历史账单将完好保留）`)) {
      return;
    }
    await unsyncConsumableFromHealth(item.id);
    setDetailItemId(null);
    onToast(`已将「${item.name}」移出健康同步`, 'info');
  };

  const todayPct =
    overview.dailyTotalCount > 0
      ? Math.round((overview.dailyCompletedToday / overview.dailyTotalCount) * 100)
      : 0;

  return (
    <div className="px-4 pt-2 pb-28 space-y-4">
      {/* 顶部三视角切换（补剂 | 洗护 | 药箱）+ 快捷入口 */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex bg-slate-200/65 dark:bg-slate-800 p-0.5 rounded-xl text-xs font-bold shrink-0">
          <button
            type="button"
            onClick={() => setSubView('checkin')}
            className={`px-2.5 py-1.5 rounded-lg transition whitespace-nowrap ${
              subView === 'checkin'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            补剂打卡
          </button>
          <button
            type="button"
            onClick={() => setSubView('laundry')}
            className={`px-2.5 py-1.5 rounded-lg transition flex items-center gap-1 whitespace-nowrap ${
              subView === 'laundry'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <span>洗护</span>
            {careAttentionCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[9px] font-mono leading-none">
                {careAttentionCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubView('cabinet')}
            className={`px-2.5 py-1.5 rounded-lg transition flex items-center gap-1 whitespace-nowrap ${
              subView === 'cabinet'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <span>药箱</span>
            {syncedItems.length > 0 && <span className="text-[10px] font-mono opacity-65">{syncedItems.length}</span>}
          </button>
        </div>

        {subView !== 'laundry' && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={openImportModal}
              className="px-2 py-1.5 rounded-xl surface-card text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 active:scale-95 transition whitespace-nowrap"
            >
              <Import className="w-3.5 h-3.5 text-emerald-500" />
              <span>同步</span>
            </button>
            <button
              type="button"
              onClick={() => openNewForm()}
              className="px-2 py-1.5 rounded-xl bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-0.5 active:scale-95 transition whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新增</span>
            </button>
          </div>
        )}
      </div>

      {/* ==================== 视角 B：洗衣 / 内裤 / 袜子周期打卡 ==================== */}
      {subView === 'laundry' && <CareRoutinesSection onToast={onToast} />}

      {/* ==================== 视角 A：今日打卡 + 打卡统计 ==================== */}
      {subView === 'checkin' && (
        <>
          {/* Hero 今日打卡总览卡 */}
          <div className="hero-minimal rounded-[22px] p-4 space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
                  <Pill className="w-3.5 h-3.5 text-emerald-500" />
                  <span>今日每日补剂计划 · {todayStr.slice(5)}</span>
                </div>
                <div className="flex items-baseline gap-2 mt-1">
                  <span className="text-[30px] leading-tight font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {overview.dailyCompletedToday}
                    <span className="text-base font-bold text-slate-400"> / {overview.dailyTotalCount}</span>
                  </span>
                  {overview.dailyTotalCount > 0 && overview.dailyRemainingToday === 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold">
                      今日全勤 ✓
                    </span>
                  )}
                </div>
              </div>

              {overview.dailyRemainingToday > 0 && (
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => void handleCheckInAllRemaining()}
                  className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 shrink-0 active:scale-95 transition disabled:opacity-50"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>{batchBusy ? '打卡中...' : '一键全打'}</span>
                </button>
              )}
            </div>

            {overview.dailyTotalCount > 0 && (
              <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${todayPct}%` }}
                />
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-center">
              <div>
                <div className="text-[10px] text-slate-400 flex items-center justify-center gap-0.5">
                  <Flame className="w-3 h-3 text-amber-500" />
                  连续全勤
                </div>
                <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                  {overview.overallStreakDays} 天
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">30天依从率</div>
                <div className="text-sm font-extrabold text-[#00A087] dark:text-[#19B89D] mt-0.5 tabular-nums">
                  {overview.overallAdherence30d !== null ? `${overview.overallAdherence30d}%` : '--'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">按需 / 囤货</div>
                <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                  {overview.prnCount} / {overview.unopenedCount}
                </div>
              </div>
            </div>

            {/* 临期 / 过期 / 余量不足预警 */}
            {overview.alerts.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {overview.alerts.slice(0, 3).map((al) => (
                  <button
                    key={`${al.itemId}_${al.kind}`}
                    type="button"
                    onClick={() => setDetailItemId(al.itemId)}
                    className={`w-full px-3 py-2 rounded-xl text-[11px] font-semibold flex items-center justify-between gap-2 text-left ${
                      al.kind === 'expired'
                        ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                        : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0 truncate">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{al.message}</span>
                    </span>
                    <span className="text-[10px] font-bold shrink-0">查看 →</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 空状态引导 */}
          {syncedItems.length === 0 ? (
            <div className="surface-card rounded-[22px] p-5 text-center space-y-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 mx-auto flex items-center justify-center">
                <Pill className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                  把维生素与常备药同步到这里
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  与「资产 → 消耗品」共用同一份库存：每次打卡自动扣减粒数、统计 30 天依从率、并在临期或快吃完时提醒回购。
                </p>
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                {unsyncedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={openImportModal}
                    className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold"
                  >
                    从消耗品勾选同步 ({unsyncedItems.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openNewForm()}
                  className="px-3.5 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold"
                >
                  + 新建维生素 / 药品
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* 每日计划打卡清单（按时段分组） */}
              {dailySlotGroups.length > 0 && (
                <div className="space-y-3">
                  {dailySlotGroups.map(({ slot, items }) => (
                    <div key={slot} className="space-y-1.5">
                      <div className="px-1 flex items-center justify-between text-[11px] font-bold text-slate-400">
                        <span>{SUPPLEMENT_TIME_SLOT_META[slot].label}</span>
                        <span className="font-mono text-[10px]">{SUPPLEMENT_TIME_SLOT_META[slot].hint}</span>
                      </div>
                      <div className="surface-card rounded-[22px] divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
                        {items.map((item) => {
                          const plan = resolveHealthPlan(item);
                          const prog = getDailyDoseProgress(item, todayStr);
                          const st = itemStatsMap.get(item.id);
                          const isBusy = busyItemId === item.id || batchBusy;
                          return (
                            <div
                              key={`${slot}_${item.id}`}
                              className="px-4 py-3 flex items-center justify-between gap-3"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setBackfillDate(todayStr);
                                  setBackfillTime(getLocalTimeString());
                                  setDetailItemId(item.id);
                                }}
                                className="flex-1 min-w-0 text-left"
                              >
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`text-sm font-bold truncate ${
                                      prog.isDone
                                        ? 'text-slate-400 line-through'
                                        : 'text-slate-900 dark:text-white'
                                    }`}
                                  >
                                    {item.name}
                                  </span>
                                  {st && st.currentStreak >= 3 && (
                                    <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 shrink-0">
                                      🔥{st.currentStreak}天
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono">
                                  <span>{formatScheduleBadge(plan)}</span>
                                  {st?.isCountOnly ? (
                                    <span>
                                      累计已用 {st.totalCheckInTimes} 次 · 近30天 {st.dosesInRange} 次
                                    </span>
                                  ) : (
                                    st?.remainingUnits !== null &&
                                    st?.remainingUnits !== undefined && (
                                      <span
                                        className={
                                          st.remainingDaysByPlan !== null && st.remainingDaysByPlan <= 7
                                            ? 'text-amber-600 dark:text-amber-400 font-bold'
                                            : ''
                                        }
                                      >
                                        剩 {st.remainingUnits}
                                        {plan.unitName}
                                        {st.remainingDaysByPlan !== null ? ` (约${st.remainingDaysByPlan}天)` : ''}
                                      </span>
                                    )
                                  )}
                                </div>
                              </button>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {plan.timesPerDay > 1 && prog.takenTimes > 0 && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleUndoTodayOne(item)}
                                    className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-700 disabled:opacity-45"
                                    aria-label="撤销一次打卡"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleToggleDailyCheckIn(item, slot)}
                                  className={`w-11 h-11 rounded-2xl font-mono text-xs font-extrabold flex items-center justify-center active:scale-95 transition disabled:opacity-50 ${
                                    prog.isDone
                                      ? 'bg-emerald-500 text-white shadow-sm'
                                      : prog.takenTimes > 0
                                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-400'
                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                  }`}
                                  aria-label={`打卡 ${item.name}`}
                                >
                                  {prog.isDone ? (
                                    <Check className="w-5 h-5 stroke-[2.6]" />
                                  ) : plan.timesPerDay > 1 ? (
                                    `${prog.takenTimes}/${plan.timesPerDay}`
                                  ) : (
                                    <Check className="w-4 h-4 opacity-35" />
                                  )}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* 按需服用区（PRN） */}
              {activePrnItems.length > 0 && (
                <div className="space-y-1.5">
                  <div className="px-1 flex items-center justify-between text-[11px] font-bold text-slate-400">
                    <span>按需用药（PRN · 不计入每日漏服率）</span>
                    <span>点击记此次服用时刻</span>
                  </div>
                  <div className="surface-card rounded-[22px] divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
                    {activePrnItems.map((item) => {
                      const plan = resolveHealthPlan(item);
                      const verbs = getSupplementVerbMeta(item, plan);
                      const prog = getDailyDoseProgress(item, todayStr);
                      const st = itemStatsMap.get(item.id);
                      return (
                        <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              setBackfillDate(todayStr);
                              setBackfillTime(getLocalTimeString());
                              setDetailItemId(item.id);
                            }}
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                {item.name}
                              </span>
                              {prog.takenTimes > 0 && (
                                <span className="px-1.5 py-0.5 rounded-md bg-[#3C5488]/10 text-[#3C5488] dark:text-[#6E88C4] text-[10px] font-bold">
                                  今日 {prog.takenTimes} 次
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                              {st?.lastLog
                                ? `上次 ${st.lastLog.date.slice(5)}${st.lastLog.time ? ` ${st.lastLog.time}` : ''}`
                                : `尚无${verbs.recordVerb}`}
                              {' · '}近30天 {st?.dosesInRange ?? 0} 次
                              {st?.isCountOnly
                                ? ` · 累计 ${st.totalCheckInTimes} 次`
                                : st?.remainingUnits !== null && st?.remainingUnits !== undefined
                                  ? ` · 剩 ${st.remainingUnits}${plan.unitName}`
                                  : ''}
                            </div>
                          </button>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {prog.takenTimes > 0 && (
                              <button
                                type="button"
                                disabled={busyItemId === item.id || batchBusy}
                                onClick={() => void handleUndoTodayOne(item)}
                                className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 disabled:opacity-45"
                                aria-label="撤销"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busyItemId === item.id || batchBusy}
                              onClick={() => void handlePrnTake(item)}
                              className="px-3 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold active:scale-95 transition disabled:opacity-50"
                            >
                              + {verbs.actionVerb}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 近 30 天打卡热力矩阵 */}
              <div className="surface-card rounded-[22px] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                      Figure M1 · 近 30 天打卡热力矩阵
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5">点击任意方块查看当日打卡明细</div>
                  </div>
                  <select
                    value={heatmapTarget}
                    onChange={(e) => {
                      setHeatmapTarget(e.target.value);
                      setSelectedHeatDate(null);
                    }}
                    className="max-w-[130px] px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 outline-none"
                  >
                    <option value="all">全部每日补剂</option>
                    {syncedItems
                      .filter((i) => i.status !== 'unopened')
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name}
                        </option>
                      ))}
                  </select>
                </div>

                <div className="grid grid-cols-10 gap-1.5">
                  {heatmapCells.map((cell) => {
                    const isSelected = selectedHeatDate === cell.date;
                    const bgClass =
                      cell.level === 2
                        ? 'bg-emerald-500 text-white'
                        : cell.level === 1
                          ? 'bg-emerald-200 dark:bg-emerald-800/70 text-emerald-900 dark:text-emerald-100'
                          : cell.level === 0
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                            : 'bg-slate-50 dark:bg-slate-900 text-slate-300 dark:text-slate-700 border border-dashed border-slate-200 dark:border-slate-800';
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        onClick={() => setSelectedHeatDate(isSelected ? null : cell.date)}
                        className={`aspect-square rounded-lg text-[9px] font-mono font-bold flex items-center justify-center transition ${bgClass} ${
                          isSelected ? 'ring-2 ring-slate-900 dark:ring-white scale-105' : ''
                        }`}
                        title={cell.date}
                      >
                        {cell.date.slice(8)}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>
                    {selectedHeatCell ? (
                      <strong className="text-slate-700 dark:text-slate-200 font-mono">
                        {selectedHeatCell.date}：
                        {selectedHeatCell.level === -1
                          ? '尚未开封'
                          : heatmapTarget === 'all'
                            ? `完成 ${selectedHeatCell.completedCount}/${selectedHeatCell.targetCount} 项（共 ${selectedHeatCell.takenUnits} 单位）`
                            : `打卡 ${selectedHeatCell.completedCount} 次（共 ${selectedHeatCell.takenUnits} 单位）`}
                      </strong>
                    ) : (
                      `${heatmapCells[0]?.label} → ${heatmapCells[heatmapCells.length - 1]?.label}`
                    )}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="inline-flex items-center gap-1">
                      <i className="w-2.5 h-2.5 rounded-sm bg-slate-100 dark:bg-slate-800 inline-block" />漏服
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <i className="w-2.5 h-2.5 rounded-sm bg-emerald-200 dark:bg-emerald-800/70 inline-block" />部分
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <i className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />全勤
                    </span>
                  </div>
                </div>
              </div>

              {/* Table M1 · LaTeX Booktabs 依从性与成本三线表 */}
              <div className="surface-card rounded-[22px] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                    Table M1 · 补剂与用药依从性及日均成本
                  </div>
                  <span className="text-[10px] text-slate-400">近 30 天</span>
                </div>
                <div className="overflow-x-auto -mx-1 px-1">
                  <table className="sci-table w-full text-[11px] font-mono tabular-nums">
                    <thead>
                      <tr className="text-[10px] text-slate-500 dark:text-slate-400">
                        <th className="py-2 text-left font-bold">品名</th>
                        <th className="py-2 text-right font-bold">达标/天</th>
                        <th className="py-2 text-right font-bold">依从率</th>
                        <th className="py-2 text-right font-bold">余量/次数</th>
                        <th className="py-2 text-right font-bold">日均/次均</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {syncedItems
                        .filter((i) => i.status === 'in_use')
                        .map((item) => {
                          const st = itemStatsMap.get(item.id);
                          if (!st) return null;
                          return (
                            <tr
                              key={item.id}
                              onClick={() => setDetailItemId(item.id)}
                              className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60"
                            >
                              <td className="py-2 text-left font-sans font-bold text-slate-800 dark:text-slate-100 max-w-[110px] truncate">
                                {item.name}
                              </td>
                              <td className="py-2 text-right">
                                {st.plan.scheduleType === 'prn'
                                  ? `${st.dosesInRange}次`
                                  : `${st.completedDays}/${st.eligibleDays}`}
                              </td>
                              <td className="py-2 text-right font-bold">
                                {st.adherencePct !== null ? (
                                  <span
                                    className={
                                      st.adherencePct >= 80
                                        ? 'text-[#00A087] dark:text-[#19B89D]'
                                        : st.adherencePct >= 50
                                          ? 'text-amber-600'
                                          : 'text-[#E64B35]'
                                    }
                                  >
                                    {st.adherencePct}%
                                  </span>
                                ) : (
                                  <span className="text-slate-400 font-sans text-[10px]">按需</span>
                                )}
                              </td>
                              <td className="py-2 text-right">
                                {st.isCountOnly
                                  ? `已用${st.totalCheckInTimes}次`
                                  : st.remainingDaysByPlan !== null
                                    ? `${st.remainingDaysByPlan}天`
                                    : st.remainingUnits !== null
                                      ? `${st.remainingUnits}${st.plan.unitName}`
                                      : '--'}
                              </td>
                              <td className="py-2 text-right">
                                {st.isCountOnly
                                  ? st.costPerUseCents !== null
                                    ? `${maskAmount(formatMoney(st.costPerUseCents), hideAmounts)}/次`
                                    : st.costPerDayByPlanCents !== null
                                      ? maskAmount(formatMoney(st.costPerDayByPlanCents), hideAmounts)
                                      : '--'
                                  : st.costPerDayByPlanCents !== null
                                    ? maskAmount(formatMoney(st.costPerDayByPlanCents), hideAmounts)
                                    : '--'}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* ==================== 视角 B：家庭药箱（专属药品与补剂库） ==================== */}
      {subView === 'cabinet' && (
        <div className="space-y-3">
          {/* 药箱状态分段 */}
          <div className="grid grid-cols-3 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-2xl text-xs font-bold gap-1">
            {(
              [
                { id: 'in_use', label: '在服 / 常备' },
                { id: 'unopened', label: '未开封囤货' },
                { id: 'finished', label: '已用完' }
              ] as const
            ).map((tab) => {
              const cnt = syncedItems.filter((i) => i.status === tab.id).length;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCabinetStatus(tab.id)}
                  className={`py-1.5 rounded-xl transition flex items-center justify-center gap-1 ${
                    cabinetStatus === tab.id
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="text-[10px] font-mono opacity-60">{cnt}</span>
                </button>
              );
            })}
          </div>

          {cabinetList.length === 0 ? (
            <div className="surface-card rounded-[22px] p-6 text-center space-y-2">
              <Package className="w-8 h-8 text-slate-300 mx-auto" />
              <div className="text-xs text-slate-400">当前分组暂无药品或补剂</div>
              <div className="flex items-center justify-center gap-2 pt-1">
                {unsyncedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={openImportModal}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    从消耗品勾选同步
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openNewForm()}
                  className="px-3 py-1.5 rounded-xl bg-emerald-500 text-white text-xs font-bold"
                >
                  + 新建入库
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {cabinetList.map((item) => {
                const plan = resolveHealthPlan(item);
                const verbs = getSupplementVerbMeta(item, plan);
                const st = itemStatsMap.get(item.id);
                const unitPct =
                  item.totalUnits && item.totalUnits > 0
                    ? Math.max(0, Math.min(100, Math.round(((item.totalUnits - item.usedCount) / item.totalUnits) * 100)))
                    : null;

                return (
                  <div key={item.id} className="surface-card rounded-[22px] p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setDetailItemId(item.id)}
                        className="min-w-0 text-left"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-extrabold text-slate-900 dark:text-white">{item.name}</span>
                          <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500">
                            {item.categoryLabel}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                              plan.scheduleType === 'prn'
                                ? 'bg-[#3C5488]/10 text-[#3C5488] dark:text-[#6E88C4]'
                                : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {formatScheduleBadge(plan)}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 mt-1">
                          购于 {item.purchaseDate}
                          {item.totalAmountCents > 0
                            ? ` · ${maskAmount(formatMoney(item.totalAmountCents), hideAmounts)}`
                            : ' · 未计价'}
                          {st?.isCountOnly
                            ? st.costPerUseCents !== null
                              ? ` · 单次 ${maskAmount(formatMoney(st.costPerUseCents), hideAmounts)}`
                              : st.costPerDayByPlanCents !== null
                                ? ` · 日均 ${maskAmount(formatMoney(st.costPerDayByPlanCents), hideAmounts)}`
                                : ''
                            : st?.costPerDayByPlanCents !== null && st?.costPerDayByPlanCents !== undefined
                              ? ` · 日均 ${maskAmount(formatMoney(st.costPerDayByPlanCents), hideAmounts)}`
                              : ''}
                        </div>
                      </button>

                      {/* 保质期状态徽章 */}
                      {st && st.expiryStatus !== 'none' && (
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold shrink-0 ${
                            st.expiryStatus === 'expired'
                              ? 'bg-rose-500 text-white'
                              : st.expiryStatus === 'expiring_soon'
                                ? 'bg-amber-500 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                          }`}
                        >
                          {st.expiryStatus === 'expired'
                            ? '已过期'
                            : st.expiryStatus === 'expiring_soon'
                              ? `剩${st.daysUntilExpiry}天到期`
                              : `效期 ${item.expiryDate?.slice(2)}`}
                        </span>
                      )}
                    </div>

                    {/* 库存余量条 / 未知总数纯计数条 */}
                    {item.totalUnits && item.totalUnits > 0 && unitPct !== null ? (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-mono">
                          <span className="text-slate-500">
                            剩余 <strong className="text-slate-900 dark:text-white">{Math.max(0, item.totalUnits - item.usedCount)}</strong> / {item.totalUnits}{' '}
                            {plan.unitName}
                          </span>
                          <span className="text-slate-400">
                            {st?.remainingDaysByPlan !== null && st?.remainingDaysByPlan !== undefined
                              ? `预计${verbs.supplyVerb} ${st.remainingDaysByPlan} 天`
                              : `余 ${unitPct}%`}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              unitPct <= 15 ? 'bg-rose-500' : unitPct <= 30 ? 'bg-amber-400' : 'bg-emerald-500'
                            }`}
                            style={{ width: `${unitPct}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2 flex items-center justify-between text-[11px] font-mono">
                        <span className="text-slate-500 dark:text-slate-400">
                          只记次数 · 累计已用{' '}
                          <strong className="text-slate-900 dark:text-white">{st?.totalCheckInTimes ?? item.usageLogs.length}</strong> 次
                        </span>
                        <span className="text-slate-400">
                          {item.status === 'finished'
                            ? item.finishedDate
                              ? `${item.finishedDate.slice(5)} 用完`
                              : '已用完'
                            : `近30天 ${st?.dosesInRange ?? 0} 次`}
                        </span>
                      </div>
                    )}

                    {/* 快捷动作栏 */}
                    <div className="flex items-center gap-1.5 pt-1">
                      {item.status === 'unopened' ? (
                        <button
                          type="button"
                          disabled={busyItemId === item.id}
                          onClick={async () => {
                            if (busyItemId === item.id) return;
                            setBusyItemId(item.id);
                            try {
                              await openConsumable(item.id, todayStr);
                              onToast(`已开封「${item.name}」，现已加入今日打卡`, 'success');
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : '开封失败', 'error');
                            } finally {
                              setBusyItemId(null);
                            }
                          }}
                          className="flex-1 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1 disabled:opacity-50"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>一键开封启用</span>
                        </button>
                      ) : item.status === 'in_use' ? (
                        <button
                          type="button"
                          disabled={busyItemId === item.id || batchBusy}
                          onClick={() => void handlePrnTake(item)}
                          className="flex-1 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-50"
                        >
                          {st?.isCountOnly && plan.unitName === '次'
                            ? `+ 记录 ${plan.dosePerTime} 次`
                            : `+ ${verbs.actionVerb} ${plan.dosePerTime}${plan.unitName}`}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyItemId === item.id}
                          onClick={async () => {
                            if (busyItemId === item.id) return;
                            setBusyItemId(item.id);
                            try {
                              await reopenConsumable(item.id);
                              onToast(`已恢复「${item.name}」为在服状态`, 'info');
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : '恢复失败', 'error');
                            } finally {
                              setBusyItemId(null);
                            }
                          }}
                          className="flex-1 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-50"
                        >
                          恢复在服
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openNewForm(item, true)}
                        className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-emerald-500" />
                        <span>补货</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openNewForm(item, false)}
                        className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
                        aria-label="编辑计划"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== 弹窗 1：从消耗品一键勾选同步 ==================== */}
      {importOpen && (
        <div
          onClick={() => setImportOpen(false)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[88vh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                  从资产消耗品一键勾选同步
                </div>
                <div className="text-[11px] text-slate-400">
                  共用同一份库存与保质期，打卡自动扣减剩余份数
                </div>
              </div>
              <button type="button" onClick={() => setImportOpen(false)} className="p-1.5 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
              {unsyncedItems.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400 space-y-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                  <div>当前消耗品中未耗尽的物品都已同步，或可直接点击「+ 新增」录入新药品/补剂。</div>
                </div>
              ) : (
                unsyncedItems.map((item) => {
                  const checked = Boolean(selectedImportIds[item.id]);
                  const plan = importPlans[item.id] ?? resolveHealthPlan(item);
                  return (
                    <div
                      key={item.id}
                      className={`rounded-2xl border p-3 space-y-2 transition ${
                        checked
                          ? 'border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <label className="flex items-center justify-between gap-2 cursor-pointer">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setSelectedImportIds((prev) => ({ ...prev, [item.id]: e.target.checked }))
                            }
                            className="w-4 h-4 accent-emerald-500 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                              {item.name}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {item.categoryLabel}
                              {item.totalUnits ? ` · 共 ${item.totalUnits} 份` : ''}
                              {item.expiryDate ? ` · 效期 ${item.expiryDate}` : ''}
                            </div>
                          </div>
                        </div>
                      </label>

                      {checked && (
                        <div className="pl-6 grid grid-cols-3 gap-1.5 text-[11px]">
                          <select
                            value={plan.scheduleType}
                            onChange={(e) =>
                              setImportPlans((prev) => ({
                                ...prev,
                                [item.id]: { ...plan, scheduleType: e.target.value as SupplementScheduleType }
                              }))
                            }
                            className="px-2 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold"
                          >
                            <option value="daily">每日计划</option>
                            <option value="prn">按需服用</option>
                          </select>
                          <select
                            value={plan.timesPerDay}
                            disabled={plan.scheduleType === 'prn'}
                            onChange={(e) =>
                              setImportPlans((prev) => ({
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
                            <span className="text-[10px] text-slate-400 shrink-0">每次</span>
                            <input
                              type="number"
                              min={1}
                              max={20}
                              value={plan.dosePerTime}
                              onChange={(e) =>
                                setImportPlans((prev) => ({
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
                })
              )}
            </div>

            {unsyncedItems.length > 0 && (
              <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 safe-pb">
                <button
                  type="button"
                  onClick={() => void handleConfirmBatchImport()}
                  className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold"
                >
                  确认批量同步（已选 {Object.values(selectedImportIds).filter(Boolean).length} 项）
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== 弹窗 2：新建 / 编辑 / 补货药品与补剂 ==================== */}
      {formOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center">
          <form
            onSubmit={(e) => void handleSaveForm(e)}
            className="w-full max-w-lg max-h-[92vh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                {editingItemId ? '编辑药品 / 补剂计划' : '新增药品 / 维生素补剂'}
              </div>
              <button type="button" onClick={() => setFormOpen(false)} className="p-1.5 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <label className="col-span-2 space-y-1">
                  <span className="text-[11px] text-slate-400">名称</span>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setFormName(nextName);
                      if (!editingItemId && !formCountModeTouched && isLikelyCountOnlyMedicine(nextName)) {
                        setFormCountMode('count_only');
                        setFormTotalUnits('');
                        if (/喷/.test(nextName)) setFormUnitName('喷');
                        else if (/滴|眼药水/.test(nextName)) setFormUnitName('滴');
                        else setFormUnitName('次');
                      }
                    }}
                    placeholder="如：维生素 D3 / 眼药水 / 鼻喷 / 布洛芬"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">分类</span>
                  <select
                    value={formCategory}
                    onChange={(e) => {
                      const val = e.target.value as '维生素补剂' | '药品医疗';
                      setFormCategory(val);
                      if (!editingItemId && val === '药品医疗') {
                        setFormScheduleType('prn');
                        if (!formCountModeTouched && formTotalUnits === '60') {
                          setFormTotalUnits('');
                        }
                      }
                      if (!editingItemId && val === '维生素补剂') {
                        setFormScheduleType('daily');
                      }
                    }}
                    className="w-full px-2 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold"
                  >
                    <option value="维生素补剂">维生素补剂</option>
                    <option value="药品医疗">药品医疗</option>
                  </select>
                </label>
              </div>

              {/* 服用模式：每日计划 vs 按需服用 */}
              <div className="grid grid-cols-2 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl font-bold">
                <button
                  type="button"
                  onClick={() => setFormScheduleType('daily')}
                  className={`py-2 rounded-lg transition ${
                    formScheduleType === 'daily'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  每日固定打卡
                </button>
                <button
                  type="button"
                  onClick={() => setFormScheduleType('prn')}
                  className={`py-2 rounded-lg transition ${
                    formScheduleType === 'prn'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  按需服用 (PRN)
                </button>
              </div>

              {/* 频次 + 每次剂量 + 单位 */}
              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">每日几次</span>
                  <select
                    value={formTimesPerDay}
                    disabled={formScheduleType === 'prn'}
                    onChange={(e) => setFormTimesPerDay(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold disabled:opacity-40"
                  >
                    <option value={1}>每日 1 次</option>
                    <option value={2}>每日 2 次</option>
                    <option value={3}>每日 3 次</option>
                    <option value={4}>每日 4 次</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">每次用量</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={formDosePerTime}
                    onChange={(e) => setFormDosePerTime(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">单位</span>
                  <select
                    value={formUnitName}
                    onChange={(e) => setFormUnitName(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold"
                  >
                    {SUPPLEMENT_UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* 建议服用时段 */}
              {formScheduleType === 'daily' && (
                <div className="space-y-1.5">
                  <span className="text-[11px] text-slate-400 block">建议服用时段（可多选，用于打卡分组）</span>
                  <div className="flex flex-wrap gap-1.5">
                    {SUPPLEMENT_TIME_SLOT_ORDER.map((s) => {
                      const active = formTimeSlots.includes(s);
                      return (
                        <button
                          key={s}
                          type="button"
                          onClick={() => toggleFormSlot(s)}
                          className={`px-2.5 py-1 rounded-xl text-[11px] font-bold transition ${
                            active
                              ? 'bg-emerald-500 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {SUPPLEMENT_TIME_SLOT_META[s].shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 库存计数方式：按固定总数 vs 未知总数只记次数 */}
              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">库存计数方式</span>
                <div className="grid grid-cols-2 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      setFormCountMode('fixed_total');
                      setFormCountModeTouched(true);
                      if (formUnitName === '次') setFormUnitName('粒');
                    }}
                    className={`py-2 rounded-lg transition ${
                      formCountMode === 'fixed_total'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    按固定总数扣减
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFormCountMode('count_only');
                      setFormCountModeTouched(true);
                      setFormTotalUnits('');
                      if (formUnitName === '粒' || formUnitName === '片') {
                        setFormUnitName('次');
                      }
                    }}
                    className={`py-2 rounded-lg transition ${
                      formCountMode === 'count_only'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    未知总数 · 只记次数
                  </button>
                </div>
                {formCountMode === 'count_only' && (
                  <p className="text-[10px] text-slate-400 leading-relaxed">
                    适合眼药水、药膏、鼻喷、糖浆等无法数清总次数的药品：每次打卡累计使用次数并自动算单次成本，用完后标记用完即可。
                  </p>
                )}
              </div>

              {/* 总粒数（固定总数模式） + 价格 + 购买日 + 效期 */}
              <div className="grid grid-cols-2 gap-2">
                {formCountMode === 'fixed_total' && (
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">整瓶/整盒总数量 ({formUnitName})</span>
                    <input
                      type="number"
                      min={1}
                      value={formTotalUnits}
                      onChange={(e) => setFormTotalUnits(e.target.value)}
                      placeholder="如 60（留空则只记次数）"
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold"
                    />
                  </label>
                )}
                <label className={`space-y-1 ${formCountMode === 'count_only' ? 'col-span-2' : ''}`}>
                  <span className="text-[11px] text-slate-400">购入总价 (元，选填)</span>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={formAmountYuan}
                    onChange={(e) => setFormAmountYuan(e.target.value)}
                    placeholder="如 89.00"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">购买日期</span>
                  <input
                    type="date"
                    value={formPurchaseDate}
                    onChange={(e) => setFormPurchaseDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-semibold"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">保质期 / 过期日 (选填)</span>
                  <input
                    type="date"
                    value={formExpiryDate}
                    onChange={(e) => setFormExpiryDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-semibold"
                  />
                </label>
              </div>

              {!editingItemId && (
                <div className="space-y-2 rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3">
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="font-bold text-slate-700 dark:text-slate-200">立即开封启用（关闭则记为囤货）</span>
                    <input
                      type="checkbox"
                      checked={formStartNow}
                      onChange={(e) => setFormStartNow(e.target.checked)}
                      className="w-4 h-4 accent-emerald-500"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="font-bold text-slate-700 dark:text-slate-200">同时记入「医疗健康」支出账单</span>
                    <input
                      type="checkbox"
                      checked={formSyncLedger}
                      onChange={(e) => setFormSyncLedger(e.target.checked)}
                      className="w-4 h-4 accent-emerald-500"
                    />
                  </label>
                  {formSyncLedger && activeAccounts.length > 0 && (
                    <select
                      value={formAccountId}
                      onChange={(e) => setFormAccountId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-semibold"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          付款账户：{acc.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">备注 / 用法说明（选填）</span>
                <input
                  type="text"
                  value={formNote}
                  onChange={(e) => setFormNote(e.target.value)}
                  placeholder="如：随餐服用吸收更好、2000IU..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800"
                />
              </label>
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 safe-pb">
              <button
                type="submit"
                disabled={savingForm}
                className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold disabled:opacity-50"
              >
                {savingForm ? '保存中...' : editingItemId ? '保存修改' : '确认加入药箱'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== 弹窗 3：单品详情、补卡与历史记录 ==================== */}
      {detailItem && (
        <div
          onClick={() => setDetailItemId(null)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[88vh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {detailItem.name}
                </div>
                <div className="text-[11px] font-mono text-slate-400">
                  {formatScheduleBadge(resolveHealthPlan(detailItem))}
                  {detailItem.expiryDate ? ` · 效期 ${detailItem.expiryDate}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = detailItem;
                    setDetailItemId(null);
                    openNewForm(target, false);
                  }}
                  className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="编辑"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => setDetailItemId(null)} className="p-2 text-slate-400">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3.5 safe-pb">
              {(() => {
                const st = itemStatsMap.get(detailItem.id);
                const plan = resolveHealthPlan(detailItem);
                return (
                  <div className="grid grid-cols-4 gap-2 text-center">
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                      <div className="text-[10px] text-slate-400">30天依从</div>
                      <div className="text-xs font-extrabold text-[#00A087] mt-0.5 font-mono">
                        {st?.adherencePct !== null && st?.adherencePct !== undefined ? `${st.adherencePct}%` : `${st?.dosesInRange ?? 0}次`}
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                      <div className="text-[10px] text-slate-400">当前连打</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono">
                        {st?.currentStreak ?? 0} 天
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                      <div className="text-[10px] text-slate-400">{st?.isCountOnly ? '累计已用' : '剩余'}</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono">
                        {st?.isCountOnly
                          ? `${st.totalCheckInTimes} 次`
                          : st?.remainingUnits !== null && st?.remainingUnits !== undefined
                            ? `${st.remainingUnits}${plan.unitName}`
                            : '--'}
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                      <div className="text-[10px] text-slate-400">{st?.isCountOnly ? '单次成本' : '日均成本'}</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono">
                        {st?.isCountOnly
                          ? st.costPerUseCents !== null
                            ? maskAmount(formatMoney(st.costPerUseCents), hideAmounts)
                            : '--'
                          : st?.costPerDayByPlanCents
                            ? maskAmount(formatMoney(st.costPerDayByPlanCents), hideAmounts)
                            : '--'}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* 补卡区域（支持补打昨天或任意历史日期） */}
              <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <CalendarPlus className="w-3.5 h-3.5 text-emerald-500" />
                  <span>补打 / 指定时间记录</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <input
                    type="date"
                    value={backfillDate}
                    onChange={(e) => setBackfillDate(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold"
                  />
                  <input
                    type="time"
                    value={backfillTime}
                    onChange={(e) => setBackfillTime(e.target.value)}
                    className="w-24 px-2 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold"
                  />
                  <button
                    type="button"
                    onClick={() => void handleBackfillCheckIn()}
                    className="px-3 py-1.5 rounded-xl bg-emerald-500 text-white font-bold shrink-0"
                  >
                    补记
                  </button>
                </div>
              </div>

              {/* 最近服用记录（支持任意单条删除） */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    最近服用记录（共 {sortedDetailLogs.length} 次）
                  </div>
                  {sortedDetailLogs.length > 0 && (
                    <span className="text-[10px] text-slate-400">点击右侧图标可删单条</span>
                  )}
                </div>
                {sortedDetailLogs.length === 0 ? (
                  <div className="text-xs text-slate-400 py-4 text-center">暂无打卡记录</div>
                ) : (
                  <>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-2xl border border-slate-100 dark:border-slate-800 overflow-hidden">
                      {(showAllDetailLogs ? sortedDetailLogs : sortedDetailLogs.slice(0, 25)).map((log) => (
                        <div
                          key={log.id}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono"
                        >
                          <span className="text-slate-700 dark:text-slate-200">
                            {log.date}
                            {log.time ? ` ${log.time}` : ''}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-bold text-emerald-600 dark:text-emerald-400">
                              +{log.count}
                              {resolveHealthPlan(detailItem).unitName}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSingleLog(detailItem, log)}
                              className="p-1 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                              aria-label="删除该条打卡记录"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {sortedDetailLogs.length > 25 && (
                      <button
                        type="button"
                        onClick={() => setShowAllDetailLogs((v) => !v)}
                        className="w-full py-1.5 text-[11px] font-bold text-slate-500 hover:text-slate-700 dark:text-slate-400"
                      >
                        {showAllDetailLogs ? '收起历史记录' : `展开全部 ${sortedDetailLogs.length} 条记录`}
                      </button>
                    )}
                  </>
                )}
              </div>

              {/* 管理动作：补货 / 标为用完 / 移出健康 */}
              <div className="grid grid-cols-3 gap-2 pt-1 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => {
                    const target = detailItem;
                    setDetailItemId(null);
                    openNewForm(target, true);
                  }}
                  className="py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 flex items-center justify-center gap-1"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>补货回购</span>
                </button>
                {detailItem.status === 'in_use' && (
                  <button
                    type="button"
                    disabled={busyItemId === detailItem.id}
                    onClick={async () => {
                      if (busyItemId === detailItem.id) return;
                      setBusyItemId(detailItem.id);
                      try {
                        await finishConsumable(detailItem.id, todayStr);
                        setDetailItemId(null);
                        onToast(`已将「${detailItem.name}」标记为用完`, 'info');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : '标记用完失败', 'error');
                      } finally {
                        setBusyItemId(null);
                      }
                    }}
                    className="py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 disabled:opacity-50"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>标为用完</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleUnsync(detailItem)}
                  className="py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>移出健康</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
