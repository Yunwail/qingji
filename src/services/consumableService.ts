import { db, type QingJiDB } from '../db/database';
import type {
  ConsumableCaffeineSync,
  ConsumableHealthPlan,
  ConsumableItem,
  ConsumableStatus,
  ConsumableTrackingMode,
  ConsumableUsageLog,
  SupplementTimeSlot
} from '../types';
import { addDaysToDateString, daysBetween, getLocalDateString, getLocalTimeString, isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { createTransaction, generateId } from './ledgerService';
import { createDrinkLog, deleteDrinkLog } from './drinkService';

export const CONSUMABLE_TAGS = [
  '维生素补剂',
  '药品医疗',
  '护肤美妆',
  '洗护清洁',
  '食品饮品',
  '生活日用',
  '隐形/护理',
  '运动次卡',
  '数码装备',
  '其他'
] as const;

export const REMAINING_PERCENT_STEPS = [100, 75, 50, 25, 10] as const;

export const HABIT_FREQUENCY_OPTIONS: Array<{ label: string; perWeek: number }> = [
  { label: '不设习惯频率（按实际打卡或按天算）', perWeek: 0 },
  { label: '每天 2 次（如早晚洁面/牙膏）', perWeek: 14 },
  { label: '每天 1 次（如护肤/咖啡）', perWeek: 7 },
  { label: '每周 3 次（如洗发水/运动）', perWeek: 3 },
  { label: '每周 2 次（如洗衣液/面膜）', perWeek: 2 },
  { label: '每周 1 次', perWeek: 1 }
];

export interface ConsumableMetrics {
  usedDays: number;
  costPerDayCents: number | null;
  costPerUseCents: number | null;
  plannedUnitCostCents: number | null;
  remainingUnits: number | null;
  unitProgressPercent: number;
  /** 目测余量反推：预计总天数 / 剩余天数 / 预计空瓶日 / 预计最终日均 */
  estimatedTotalDays: number | null;
  estimatedRemainingDays: number | null;
  estimatedFinishDate: string | null;
  estimatedFinalCostPerDayCents: number | null;
  /** 打卡次数 + 目测余量反推：预计总次数 / 剩余次数 / 预计最终单次成本 */
  estimatedTotalUses: number | null;
  estimatedRemainingUses: number | null;
  estimatedFinalCostPerUseCents: number | null;
  /** 未手动打卡时，按习惯频率估算的累计次数与单次成本 */
  habitEstimatedUses: number | null;
  habitCostPerUseCents: number | null;
  /** 距离过期日期的剩余天数（负数表示已过期），已耗尽或未填效期为 null */
  daysUntilExpiry: number | null;
  expiryStatus: 'none' | 'normal' | 'expiring_soon' | 'expired';
  /** 是否触发快见底/补货提醒 */
  needsRestock: boolean;
}

/**
 * 纯函数计算单件消耗品的日均成本、单次成本、已用天数、份数进度，
 * 以及「打卡次数 + 目测余量百分比」双维度反推预测与补货预警。
 */
export function computeConsumableMetrics(
  item: ConsumableItem,
  todayStr: string = getLocalDateString()
): ConsumableMetrics {
  let usedDays = 0;
  if (item.status === 'in_use' && item.openedDate && isValidDateString(item.openedDate)) {
    const diff = daysBetween(item.openedDate, todayStr);
    usedDays = diff < 0 ? 0 : diff + 1;
  } else if (item.status === 'finished' && item.openedDate && isValidDateString(item.openedDate)) {
    const endDate = item.finishedDate && isValidDateString(item.finishedDate) ? item.finishedDate : todayStr;
    const diff = daysBetween(item.openedDate, endDate);
    usedDays = diff < 0 ? 0 : diff + 1;
  }

  const hasCost = item.totalAmountCents > 0;
  const costPerDayCents = hasCost && usedDays > 0 ? Math.round(item.totalAmountCents / usedDays) : null;
  const costPerUseCents = hasCost && item.usedCount > 0 ? Math.round(item.totalAmountCents / item.usedCount) : null;
  const plannedUnitCostCents =
    hasCost && item.totalUnits && item.totalUnits > 0 ? Math.round(item.totalAmountCents / item.totalUnits) : null;
  const remainingUnits =
    item.totalUnits && item.totalUnits > 0 ? Math.max(0, item.totalUnits - item.usedCount) : null;
  const unitProgressPercent =
    item.totalUnits && item.totalUnits > 0
      ? Math.max(0, Math.min(100, Math.round((item.usedCount / item.totalUnits) * 100)))
      : 0;

  let estimatedTotalDays: number | null = null;
  let estimatedRemainingDays: number | null = null;
  let estimatedFinishDate: string | null = null;
  let estimatedFinalCostPerDayCents: number | null = null;
  let estimatedTotalUses: number | null = null;
  let estimatedRemainingUses: number | null = null;
  let estimatedFinalCostPerUseCents: number | null = null;

  const remPct = item.remainingPercent;
  if (item.status === 'in_use' && typeof remPct === 'number' && remPct > 0 && remPct < 100) {
    const consumedRatio = (100 - remPct) / 100;
    if (usedDays > 0) {
      estimatedTotalDays = Math.max(usedDays + 1, Math.round(usedDays / consumedRatio));
      estimatedRemainingDays = Math.max(1, estimatedTotalDays - usedDays);
      estimatedFinishDate = addDaysToDateString(todayStr, estimatedRemainingDays);
      estimatedFinalCostPerDayCents = hasCost ? Math.round(item.totalAmountCents / estimatedTotalDays) : null;
    }
    if (item.usedCount > 0) {
      estimatedTotalUses = Math.max(item.usedCount + 1, Math.round(item.usedCount / consumedRatio));
      estimatedRemainingUses = Math.max(1, estimatedTotalUses - item.usedCount);
      estimatedFinalCostPerUseCents = hasCost ? Math.round(item.totalAmountCents / estimatedTotalUses) : null;
    }
  }

  let habitEstimatedUses: number | null = null;
  let habitCostPerUseCents: number | null = null;
  if (usedDays > 0 && item.habitUsesPerWeek && item.habitUsesPerWeek > 0) {
    habitEstimatedUses = Math.max(1, Math.round((usedDays * item.habitUsesPerWeek) / 7));
    habitCostPerUseCents = hasCost ? Math.round(item.totalAmountCents / habitEstimatedUses) : null;
  }

  let daysUntilExpiry: number | null = null;
  let expiryStatus: ConsumableMetrics['expiryStatus'] = 'none';
  if (item.status !== 'finished' && item.expiryDate && isValidDateString(item.expiryDate)) {
    daysUntilExpiry = daysBetween(todayStr, item.expiryDate);
    if (daysUntilExpiry < 0) expiryStatus = 'expired';
    else if (daysUntilExpiry <= 30) expiryStatus = 'expiring_soon';
    else expiryStatus = 'normal';
  }

  const needsRestock =
    item.status === 'in_use' &&
    ((typeof remPct === 'number' && remPct <= 25) ||
      (estimatedRemainingDays !== null && estimatedRemainingDays <= 10) ||
      (remainingUnits !== null &&
        item.totalUnits !== undefined &&
        remainingUnits <= Math.max(2, Math.ceil(item.totalUnits * 0.2))));

  return {
    usedDays,
    costPerDayCents,
    costPerUseCents,
    plannedUnitCostCents,
    remainingUnits,
    unitProgressPercent,
    estimatedTotalDays,
    estimatedRemainingDays,
    estimatedFinishDate,
    estimatedFinalCostPerDayCents,
    estimatedTotalUses,
    estimatedRemainingUses,
    estimatedFinalCostPerUseCents,
    habitEstimatedUses,
    habitCostPerUseCents,
    daysUntilExpiry,
    expiryStatus,
    needsRestock
  };
}

export interface ConsumablesOverview {
  inUseCount: number;
  unopenedCount: number;
  finishedCount: number;
  inUseTotalValueCents: number;
  /** 所有「使用中」物品当前日均成本之和 */
  activeDailyBurnCents: number;
  /** 未耗尽物品中已过期或 30 天内临期的总件数 */
  expiringOrExpiredCount: number;
}

export function computeConsumablesOverview(
  items: ConsumableItem[],
  todayStr: string = getLocalDateString()
): ConsumablesOverview {
  let inUseCount = 0;
  let unopenedCount = 0;
  let finishedCount = 0;
  let inUseTotalValueCents = 0;
  let activeDailyBurnCents = 0;
  let expiringOrExpiredCount = 0;

  for (const item of items) {
    const m = computeConsumableMetrics(item, todayStr);
    if (m.expiryStatus === 'expired' || m.expiryStatus === 'expiring_soon') {
      expiringOrExpiredCount += 1;
    }
    if (item.status === 'in_use') {
      inUseCount += 1;
      inUseTotalValueCents += item.totalAmountCents;
      if (m.costPerDayCents) activeDailyBurnCents += m.costPerDayCents;
    } else if (item.status === 'unopened') {
      unopenedCount += 1;
    } else {
      finishedCount += 1;
    }
  }

  return {
    inUseCount,
    unopenedCount,
    finishedCount,
    inUseTotalValueCents,
    activeDailyBurnCents,
    expiringOrExpiredCount
  };
}

export interface CreateConsumableInput {
  name: string;
  categoryLabel: string;
  totalAmountCents: number;
  trackingMode: ConsumableTrackingMode;
  startImmediately: boolean;
  purchaseDate: string;
  openedDate?: string;
  expiryDate?: string;
  totalUnits?: number;
  habitUsesPerWeek?: number;
  /** 可选：同步到「健康 → 补剂/家庭药箱」 */
  syncToHealth?: boolean;
  healthPlan?: ConsumableHealthPlan;
  /** 可选：速溶/浓缩咖啡液等使用打卡时自动同步咖啡因摄入 */
  caffeineSync?: ConsumableCaffeineSync;
  note?: string;
  /** 可选：同时记一笔真实消费流水 */
  syncTransaction?: boolean;
  /** 若调用方（如 AI 快记）已创建关联交易，直接绑定该 ID 避免重复入账 */
  existingTransactionId?: string;
  accountId?: string;
  expenseCategoryId?: string;
}

export async function createConsumable(
  input: CreateConsumableInput,
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  const name = input.name.trim();
  if (!name) throw new Error('请填写消耗品名称');
  if (!Number.isSafeInteger(input.totalAmountCents) || input.totalAmountCents < 0 || input.totalAmountCents > MAX_AMOUNT_CENTS) {
    throw new Error('总金额不能为负数且需在安全范围内');
  }
  if (!isValidDateString(input.purchaseDate)) {
    throw new Error(`购买日期格式无效: ${input.purchaseDate}`);
  }
  if (input.expiryDate && !isValidDateString(input.expiryDate)) {
    throw new Error(`过期日期格式无效: ${input.expiryDate}`);
  }

  const status: ConsumableStatus = input.startImmediately ? 'in_use' : 'unopened';
  const openedDate = input.startImmediately
    ? (input.openedDate && isValidDateString(input.openedDate) ? input.openedDate : input.purchaseDate)
    : undefined;

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.ledgerEntries, targetDb.consumables],
    async () => {
      let transactionId: string | undefined = input.existingTransactionId;
      if (!transactionId && input.syncTransaction) {
        if (input.totalAmountCents <= 0) {
          throw new Error('同步记账时总金额必须大于 0');
        }
        if (!input.accountId || !input.expenseCategoryId) {
          throw new Error('勾选同步记账时请选择付款账户与支出分类');
        }
        const tx = await createTransaction(
          {
            type: 'expense',
            amountCents: input.totalAmountCents,
            categoryId: input.expenseCategoryId,
            accountId: input.accountId,
            date: input.purchaseDate,
            time: getLocalTimeString(),
            note: `消耗品 · ${name}`,
            source: 'manual'
          },
          targetDb
        );
        transactionId = tx.id;
      }

      const catLabel = input.categoryLabel.trim() || '生活日用';
      const defaultHealthCat =
        catLabel === '维生素补剂' || catLabel === '药品医疗' || catLabel === '营养补剂';
      const syncToHealth =
        input.syncToHealth !== undefined ? input.syncToHealth : defaultHealthCat;
      const item: ConsumableItem = {
        id: generateId('cons'),
        name,
        categoryLabel: catLabel,
        totalAmountCents: input.totalAmountCents,
        trackingMode: input.trackingMode,
        status,
        purchaseDate: input.purchaseDate,
        openedDate,
        expiryDate: input.expiryDate || undefined,
        totalUnits: input.totalUnits && input.totalUnits > 0 ? Math.floor(input.totalUnits) : undefined,
        remainingPercent: 100,
        habitUsesPerWeek: input.habitUsesPerWeek && input.habitUsesPerWeek > 0 ? input.habitUsesPerWeek : undefined,
        usedCount: 0,
        usageLogs: [],
        syncToHealth: syncToHealth || undefined,
        healthPlan: syncToHealth ? input.healthPlan : undefined,
        caffeineSync: input.caffeineSync?.enabled ? input.caffeineSync : undefined,
        transactionId,
        note: (input.note ?? '').trim(),
        createdAt: now,
        updatedAt: now
      };

      await targetDb.consumables.add(item);
      return item;
    }
  );
}

export async function updateConsumable(
  id: string,
  patch: Partial<
    Pick<
      ConsumableItem,
      'name' | 'categoryLabel' | 'totalAmountCents' | 'trackingMode' | 'purchaseDate' | 'openedDate' | 'finishedDate' | 'expiryDate' | 'totalUnits' | 'remainingPercent' | 'habitUsesPerWeek' | 'syncToHealth' | 'healthPlan' | 'caffeineSync' | 'note'
    >
  >,
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  const existing = await targetDb.consumables.get(id);
  if (!existing) throw new Error('消耗品记录不存在');

  if (patch.purchaseDate !== undefined && !isValidDateString(patch.purchaseDate)) {
    throw new Error(`购买日期格式无效: ${patch.purchaseDate}`);
  }
  if (patch.openedDate && !isValidDateString(patch.openedDate)) {
    throw new Error(`开启日期格式无效: ${patch.openedDate}`);
  }
  if (patch.finishedDate && !isValidDateString(patch.finishedDate)) {
    throw new Error(`耗尽日期格式无效: ${patch.finishedDate}`);
  }
  if (patch.expiryDate && !isValidDateString(patch.expiryDate)) {
    throw new Error(`过期日期格式无效: ${patch.expiryDate}`);
  }

  const nextTotalUnits =
    'totalUnits' in patch
      ? (patch.totalUnits && patch.totalUnits > 0 ? Math.floor(patch.totalUnits) : undefined)
      : existing.totalUnits;
  const nextSyncToHealth = patch.syncToHealth !== undefined ? patch.syncToHealth : existing.syncToHealth;
  const nextRemainingPercent =
    'totalUnits' in patch && existing.status === 'in_use' && nextTotalUnits && nextTotalUnits > 0
      ? Math.max(0, Math.min(100, Math.round(((nextTotalUnits - existing.usedCount) / nextTotalUnits) * 100)))
      : patch.remainingPercent !== undefined
        ? patch.remainingPercent
        : existing.remainingPercent;

  const next: ConsumableItem = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    expiryDate: patch.expiryDate !== undefined ? (patch.expiryDate || undefined) : existing.expiryDate,
    totalUnits: nextTotalUnits,
    remainingPercent: nextRemainingPercent,
    habitUsesPerWeek:
      'habitUsesPerWeek' in patch
        ? (patch.habitUsesPerWeek && patch.habitUsesPerWeek > 0 ? patch.habitUsesPerWeek : undefined)
        : existing.habitUsesPerWeek,
    syncToHealth: nextSyncToHealth || undefined,
    healthPlan: nextSyncToHealth ? (patch.healthPlan !== undefined ? patch.healthPlan : existing.healthPlan) : undefined,
    note: patch.note !== undefined ? patch.note.trim() : existing.note,
    updatedAt: Date.now()
  };

  if (!next.name) throw new Error('物品名称不能为空');
  if (!Number.isSafeInteger(next.totalAmountCents) || next.totalAmountCents < 0 || next.totalAmountCents > MAX_AMOUNT_CENTS) {
    throw new Error('总金额不能为负数且需在安全范围内');
  }
  await targetDb.consumables.put(next);
  return next;
}

/** 开启使用（未开封 -> 使用中） */
export async function openConsumable(
  id: string,
  openedDate: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  if (!isValidDateString(openedDate)) throw new Error('开启日期无效');
  const existing = await targetDb.consumables.get(id);
  if (!existing) throw new Error('消耗品记录不存在');

  const next: ConsumableItem = {
    ...existing,
    status: 'in_use',
    openedDate,
    finishedDate: undefined,
    updatedAt: Date.now()
  };
  await targetDb.consumables.put(next);
  return next;
}

/** 打卡使用 +N 次（默认 +1），若开启了咖啡因同步则自动写入饮品与咖啡因代谢曲线（0元不重复记账） */
export async function logConsumableUsage(
  id: string,
  options: { date?: string; time?: string; slot?: SupplementTimeSlot; count?: number; note?: string } = {},
  targetDb: QingJiDB = db
): Promise<{ item: ConsumableItem; reachedTotalUnits: boolean; syncedCaffeineMg: number }> {
  const date = options.date ?? getLocalDateString();
  const time = options.time ?? getLocalTimeString();
  const count = options.count ?? 1;
  if (!isValidDateString(date)) throw new Error('打卡日期无效');
  if (!Number.isInteger(count) || count <= 0) throw new Error('使用次数必须为正整数');

  return targetDb.transaction('rw', [targetDb.consumables, targetDb.drinkLogs], async () => {
    const existing = await targetDb.consumables.get(id);
    if (!existing) throw new Error('消耗品记录不存在');
    if (existing.status === 'finished') {
      throw new Error('该消耗品已耗尽，请先恢复使用后再打卡');
    }

    let linkedDrinkLogId: string | undefined;
    let syncedCaffeineMg = 0;

    if (existing.caffeineSync?.enabled && existing.caffeineSync.caffeineMgPerUse >= 0) {
      syncedCaffeineMg = Math.round(existing.caffeineSync.caffeineMgPerUse * count);
      const syncedVolumeMl = Math.round((existing.caffeineSync.volumeMlPerUse || 250) * count);
      const perUseSugarG = Math.max(0, Number(existing.caffeineSync.sugarG ?? 0) || 0);
      const syncedSugarG = Math.round(perUseSugarG * count * 10) / 10;
      const drinkLog = await createDrinkLog(
        {
          name: count > 1 ? `${existing.name} ×${count}` : existing.name,
          category: existing.caffeineSync.drinkCategory || 'coffee',
          date,
          time,
          caffeineMg: syncedCaffeineMg,
          volumeMl: syncedVolumeMl,
          priceCents: 0, // 整盒购买价已在消耗品/账单记录，此处不重复记支出
          healthTier: existing.caffeineSync.healthTier ?? 'clean',
          sugarG: syncedSugarG,
          syncToLedger: false,
          linkedConsumableId: existing.id,
          note: options.note?.trim() ? `${options.note.trim()} · 来自消耗品` : '来自消耗品打卡'
        },
        targetDb
      );
      linkedDrinkLogId = drinkLog.id;
    }

    const log: ConsumableUsageLog = {
      id: generateId('ulog'),
      date,
      time,
      slot: options.slot,
      count,
      linkedDrinkLogId,
      note: options.note?.trim() || undefined,
      createdAt: Date.now()
    };

    const nextLogs = [log, ...existing.usageLogs];
    const nextCount = existing.usedCount + count;
    const nextRemainingPercent =
      existing.totalUnits && existing.totalUnits > 0
        ? Math.max(0, Math.min(100, Math.round(((existing.totalUnits - nextCount) / existing.totalUnits) * 100)))
        : existing.remainingPercent;
    const next: ConsumableItem = {
      ...existing,
      status: existing.status === 'unopened' ? 'in_use' : existing.status,
      openedDate: existing.openedDate ?? date,
      usedCount: nextCount,
      remainingPercent: nextRemainingPercent,
      usageLogs: nextLogs,
      updatedAt: Date.now()
    };
    await targetDb.consumables.put(next);

    const reachedTotalUnits = Boolean(next.totalUnits && next.usedCount >= next.totalUnits);
    return { item: next, reachedTotalUnits, syncedCaffeineMg };
  });
}

/** 精准删除指定某一条使用/打卡记录，准确回退 usedCount、余量并联动清理咖啡因记录 */
export async function deleteConsumableUsageLog(
  id: string,
  logId: string,
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  return targetDb.transaction('rw', [targetDb.consumables, targetDb.drinkLogs], async () => {
    const existing = await targetDb.consumables.get(id);
    if (!existing) throw new Error('消耗品记录不存在');

    const target = existing.usageLogs.find((l) => l.id === logId);
    if (!target) return existing;

    if (target.linkedDrinkLogId) {
      await deleteDrinkLog(target.linkedDrinkLogId, targetDb, { rollbackConsumable: false });
    }

    const nextLogs = existing.usageLogs.filter((l) => l.id !== logId);
    const nextCount = Math.max(0, existing.usedCount - target.count);
    const nextRemainingPercent =
      existing.status === 'finished'
        ? 0
        : existing.totalUnits && existing.totalUnits > 0
          ? Math.max(0, Math.min(100, Math.round(((existing.totalUnits - nextCount) / existing.totalUnits) * 100)))
          : existing.remainingPercent;

    const next: ConsumableItem = {
      ...existing,
      usedCount: nextCount,
      remainingPercent: nextRemainingPercent,
      usageLogs: nextLogs,
      updatedAt: Date.now()
    };
    await targetDb.consumables.put(next);
    return next;
  });
}

/** 撤回最近一次打卡记录（若该次同步生成了咖啡因记录，自动联动删除） */
export async function undoLastConsumableUsage(
  id: string,
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  const existing = await targetDb.consumables.get(id);
  if (!existing) throw new Error('消耗品记录不存在');
  if (existing.usageLogs.length === 0) throw new Error('暂无可撤回的使用记录');

  return deleteConsumableUsageLog(id, existing.usageLogs[0].id, targetDb);
}

/** 更新目测余量百分比（如 100 / 75 / 50 / 25 / 10）用于实时校准剩余天数、总次数与空瓶预测 */
export async function updateConsumableRemainingPercent(
  id: string,
  remainingPercent: number,
  date: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  const clamped = Math.max(0, Math.min(100, Math.round(remainingPercent)));
  const existing = await targetDb.consumables.get(id);
  if (!existing) throw new Error('消耗品记录不存在');

  const next: ConsumableItem = {
    ...existing,
    remainingPercent: clamped,
    remainingUpdatedDate: date,
    updatedAt: Date.now()
  };
  await targetDb.consumables.put(next);
  return next;
}

/** 标记耗尽（使用中 -> 已耗尽，定格日均与单次成本） */
export async function finishConsumable(
  id: string,
  finishedDate: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  if (!isValidDateString(finishedDate)) throw new Error('耗尽日期无效');
  const existing = await targetDb.consumables.get(id);
  if (!existing) throw new Error('消耗品记录不存在');

  const openedDate = existing.openedDate ?? existing.purchaseDate;
  if (finishedDate < openedDate) {
    throw new Error(`耗尽日期（${finishedDate}）不能早于开启日期（${openedDate}）`);
  }

  const next: ConsumableItem = {
    ...existing,
    status: 'finished',
    openedDate,
    finishedDate,
    remainingPercent: 0,
    updatedAt: Date.now()
  };
  await targetDb.consumables.put(next);
  return next;
}

/** 误点耗尽时恢复为使用中 */
export async function reopenConsumable(
  id: string,
  targetDb: QingJiDB = db
): Promise<ConsumableItem> {
  const existing = await targetDb.consumables.get(id);
  if (!existing) throw new Error('消耗品记录不存在');

  const nextRemainingPercent =
    existing.totalUnits && existing.totalUnits > 0
      ? Math.max(0, Math.min(100, Math.round(((existing.totalUnits - existing.usedCount) / existing.totalUnits) * 100)))
      : existing.remainingPercent === 0
        ? 10
        : existing.remainingPercent;

  const next: ConsumableItem = {
    ...existing,
    status: 'in_use',
    openedDate: existing.openedDate ?? existing.purchaseDate,
    finishedDate: undefined,
    remainingPercent: nextRemainingPercent,
    updatedAt: Date.now()
  };
  await targetDb.consumables.put(next);
  return next;
}

export async function deleteConsumable(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.transaction('rw', [targetDb.consumables, targetDb.drinkLogs], async () => {
    const existing = await targetDb.consumables.get(id);
    if (existing) {
      for (const log of existing.usageLogs) {
        if (log.linkedDrinkLogId) {
          await deleteDrinkLog(log.linkedDrinkLogId, targetDb, { rollbackConsumable: false });
        }
      }
    }
    await targetDb.consumables.delete(id);
  });
}
