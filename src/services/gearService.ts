import { db, type QingJiDB } from '../db/database';
import type { GearExtraCost, GearItem, GearStatus, GearUsageLog } from '../types';
import { daysBetween, getLocalDateString, isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { createTransaction, generateId } from './ledgerService';

export const GEAR_TAGS = [
  '数码手机',
  '电脑办公',
  '自行车/骑行',
  '影音游戏',
  '摄影器材',
  '家电家具',
  '运动户外',
  '服饰包表',
  '其他装备'
] as const;

export const GEAR_STATUS_LABELS: Record<GearStatus, string> = {
  active: '服役中',
  idle: '闲置中',
  sold: '已出二手',
  retired: '已退役'
};

export const WARRANTY_SOON_DAYS = 30;
export const SECONDHAND_INCOME_CATEGORY_ID = 'cat_s_inc_secondhand';
export const DEFAULT_GEAR_EXPENSE_CATEGORY_ID = 'cat_s_shop_digital';

export type WarrantyStatus = 'none' | 'valid' | 'expiring_soon' | 'expired';

export interface GearMetrics {
  /** 追加配件/保养/维修费用合计 */
  extraCostCents: number;
  /** 总投入 = 购入价 + 追加费用 */
  totalInvestedCents: number;
  /** 二手回血金额（仅已出二手计入） */
  resaleCents: number;
  /** 净持有成本 = 总投入 - 二手回血（可能为负表示倒赚） */
  netCostCents: number;
  /** 服役 / 持有天数（至少 1 天，未到购买日为 0） */
  usedDays: number;
  /** 人性化时长展示，如 "1年2个月" / "45天" */
  durationLabel: string;
  /** 日均成本（整数分/天），未开始时为 null */
  costPerDayCents: number | null;
  /** 按次成本（整数分/次），无打卡记录时为 null */
  costPerUseCents: number | null;
  /** 质保状态 */
  warrantyStatus: WarrantyStatus;
  /** 距离质保截止天数（负数表示已过保） */
  daysUntilWarrantyEnd: number | null;
  /** 回本目标进度 */
  targetRequiredDays: number | null;
  targetRemainingDays: number | null;
  targetProgressPercent: number | null;
  targetReached: boolean;
}

export interface GearOverview {
  activeCount: number;
  idleCount: number;
  soldCount: number;
  retiredCount: number;
  activeTotalInvestedCents: number;
  activeDailyCostCents: number;
  allTotalInvestedCents: number;
  totalResaleRecoveredCents: number;
  warrantySoonCount: number;
}

export function formatDurationLabel(days: number): string {
  if (days <= 0) return '0天';
  if (days < 30) return `${days}天`;
  if (days < 365) {
    const months = Math.floor(days / 30);
    const remDays = days % 30;
    return remDays > 0 ? `${months}个月${remDays}天` : `${months}个月`;
  }
  const years = Math.floor(days / 365);
  const remMonths = Math.floor((days % 365) / 30);
  return remMonths > 0 ? `${years}年${remMonths}个月` : `${years}年`;
}

export function computeGearMetrics(item: GearItem, todayStr = getLocalDateString()): GearMetrics {
  const extraCostCents = (item.extraCosts ?? []).reduce((s, e) => s + e.amountCents, 0);
  const totalInvestedCents = item.purchasePriceCents + extraCostCents;
  const resaleCents = item.status === 'sold' ? Math.max(0, item.resalePriceCents ?? 0) : 0;
  const netCostCents = totalInvestedCents - resaleCents;

  // 质保状态（已售出或已退役仍可查询是否过保，但看板提醒只统计在役/闲置）
  let warrantyStatus: WarrantyStatus = 'none';
  let daysUntilWarrantyEnd: number | null = null;
  if (item.warrantyEndDate && isValidDateString(item.warrantyEndDate)) {
    daysUntilWarrantyEnd = daysBetween(todayStr, item.warrantyEndDate);
    if (daysUntilWarrantyEnd < 0) {
      warrantyStatus = 'expired';
    } else if (daysUntilWarrantyEnd <= WARRANTY_SOON_DAYS) {
      warrantyStatus = 'expiring_soon';
    } else {
      warrantyStatus = 'valid';
    }
  }

  const endDate = item.status === 'active' ? todayStr : (item.retiredDate || todayStr);
  const rawSpan = daysBetween(item.purchaseDate, endDate);
  const usedDays = rawSpan < 0 ? 0 : rawSpan + 1;
  const durationLabel = usedDays > 0 ? formatDurationLabel(usedDays) : '未开始';

  const costPerDayCents = usedDays > 0 ? Math.round(netCostCents / usedDays) : null;
  const costPerUseCents = item.usedCount > 0 ? Math.round(netCostCents / item.usedCount) : null;

  // 回本目标计算：优先按 targetDailyCents，其次按 targetDays
  let targetRequiredDays: number | null = null;
  let targetRemainingDays: number | null = null;
  let targetProgressPercent: number | null = null;
  let targetReached = false;

  if (item.targetDailyCents && item.targetDailyCents > 0) {
    if (netCostCents <= 0) {
      targetRequiredDays = 1;
      targetRemainingDays = 0;
      targetProgressPercent = 100;
      targetReached = true;
    } else {
      targetRequiredDays = Math.max(1, Math.ceil(netCostCents / item.targetDailyCents));
      targetRemainingDays = Math.max(0, targetRequiredDays - usedDays);
      targetProgressPercent = Math.min(100, Math.round((usedDays / targetRequiredDays) * 100));
      targetReached = usedDays >= targetRequiredDays;
    }
  } else if (item.targetDays && item.targetDays > 0) {
    targetRequiredDays = item.targetDays;
    targetRemainingDays = Math.max(0, targetRequiredDays - usedDays);
    targetProgressPercent = Math.min(100, Math.round((usedDays / targetRequiredDays) * 100));
    targetReached = usedDays >= targetRequiredDays;
  }

  return {
    extraCostCents,
    totalInvestedCents,
    resaleCents,
    netCostCents,
    usedDays,
    durationLabel,
    costPerDayCents,
    costPerUseCents,
    warrantyStatus,
    daysUntilWarrantyEnd,
    targetRequiredDays,
    targetRemainingDays,
    targetProgressPercent,
    targetReached
  };
}

export function computeGearOverview(items: GearItem[], todayStr = getLocalDateString()): GearOverview {
  let activeCount = 0;
  let idleCount = 0;
  let soldCount = 0;
  let retiredCount = 0;
  let activeTotalInvestedCents = 0;
  let activeDailyCostCents = 0;
  let allTotalInvestedCents = 0;
  let totalResaleRecoveredCents = 0;
  let warrantySoonCount = 0;

  for (const item of items) {
    const m = computeGearMetrics(item, todayStr);
    allTotalInvestedCents += m.totalInvestedCents;

    if (item.status === 'active') {
      activeCount += 1;
      activeTotalInvestedCents += m.totalInvestedCents;
      if (m.costPerDayCents !== null && m.costPerDayCents > 0) {
        activeDailyCostCents += m.costPerDayCents;
      }
      if (m.warrantyStatus === 'expiring_soon') {
        warrantySoonCount += 1;
      }
    } else if (item.status === 'idle') {
      idleCount += 1;
      if (m.warrantyStatus === 'expiring_soon') {
        warrantySoonCount += 1;
      }
    } else if (item.status === 'sold') {
      soldCount += 1;
      totalResaleRecoveredCents += m.resaleCents;
    } else if (item.status === 'retired') {
      retiredCount += 1;
    }
  }

  return {
    activeCount,
    idleCount,
    soldCount,
    retiredCount,
    activeTotalInvestedCents,
    activeDailyCostCents,
    allTotalInvestedCents,
    totalResaleRecoveredCents,
    warrantySoonCount
  };
}

export interface CreateGearInput {
  name: string;
  categoryLabel: string;
  purchasePriceCents: number;
  purchaseDate: string;
  warrantyEndDate?: string;
  targetDailyCents?: number;
  targetDays?: number;
  note?: string;
  /** 是否同步记一笔消费账单（老装备补录默认关闭，避免破坏现有账户余额） */
  syncTransaction?: boolean;
  /** 若调用方（如 AI 快记）已创建关联交易，直接绑定该 ID 避免重复入账 */
  existingTransactionId?: string;
  accountId?: string;
  expenseCategoryId?: string;
}

export async function createGearItem(input: CreateGearInput, targetDb: QingJiDB = db): Promise<GearItem> {
  const name = input.name.trim();
  if (!name) throw new Error('请填写装备名称');
  if (
    !Number.isSafeInteger(input.purchasePriceCents) ||
    input.purchasePriceCents <= 0 ||
    input.purchasePriceCents > MAX_AMOUNT_CENTS
  ) {
    throw new Error('购入金额必须大于 0 且在安全范围内');
  }
  if (!isValidDateString(input.purchaseDate)) {
    throw new Error('购买日期格式不正确');
  }
  if (input.warrantyEndDate && !isValidDateString(input.warrantyEndDate)) {
    throw new Error('质保截止日期格式不正确');
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.ledgerEntries, targetDb.gearItems],
    async () => {
      let transactionId: string | undefined = input.existingTransactionId;
      if (!transactionId && input.syncTransaction) {
        if (!input.accountId) throw new Error('同步记账时请选择付款账户');
        const tx = await createTransaction(
          {
            type: 'expense',
            amountCents: input.purchasePriceCents,
            categoryId: input.expenseCategoryId || DEFAULT_GEAR_EXPENSE_CATEGORY_ID,
            accountId: input.accountId,
            date: input.purchaseDate,
            note: `装备购入 · ${name}`,
            source: 'manual'
          },
          targetDb
        );
        transactionId = tx.id;
      }

      const item: GearItem = {
        id: generateId('gear'),
        name,
        categoryLabel: input.categoryLabel.trim() || '数码手机',
        purchasePriceCents: input.purchasePriceCents,
        purchaseDate: input.purchaseDate,
        status: 'active',
        warrantyEndDate: input.warrantyEndDate || undefined,
        targetDailyCents:
          input.targetDailyCents && input.targetDailyCents > 0 ? Math.round(input.targetDailyCents) : undefined,
        targetDays: input.targetDays && input.targetDays > 0 ? Math.round(input.targetDays) : undefined,
        extraCosts: [],
        usedCount: 0,
        usageLogs: [],
        transactionId,
        note: (input.note ?? '').trim(),
        createdAt: now,
        updatedAt: now
      };

      await targetDb.gearItems.add(item);
      return item;
    }
  );
}

export async function updateGearItem(
  id: string,
  patch: Partial<
    Pick<
      GearItem,
      | 'name'
      | 'categoryLabel'
      | 'purchasePriceCents'
      | 'purchaseDate'
      | 'warrantyEndDate'
      | 'targetDailyCents'
      | 'targetDays'
      | 'note'
    >
  >,
  targetDb: QingJiDB = db
): Promise<GearItem> {
  const existing = await targetDb.gearItems.get(id);
  if (!existing) throw new Error('装备记录不存在');

  const updated: GearItem = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    note: patch.note !== undefined ? patch.note.trim() : existing.note,
    updatedAt: Date.now()
  };

  if (!updated.name) throw new Error('装备名称不能为空');
  if (
    !Number.isSafeInteger(updated.purchasePriceCents) ||
    updated.purchasePriceCents <= 0 ||
    updated.purchasePriceCents > MAX_AMOUNT_CENTS
  ) {
    throw new Error('购入金额必须大于 0 且在安全范围内');
  }
  if (!isValidDateString(updated.purchaseDate)) {
    throw new Error('购买日期格式不正确');
  }
  if (updated.warrantyEndDate && !isValidDateString(updated.warrantyEndDate)) {
    throw new Error('质保截止日期格式不正确');
  }

  await targetDb.gearItems.put(updated);
  return updated;
}

export interface AddGearExtraCostInput {
  title: string;
  amountCents: number;
  date?: string;
  syncTransaction?: boolean;
  accountId?: string;
  expenseCategoryId?: string;
}

export async function addGearExtraCost(
  gearId: string,
  input: AddGearExtraCostInput,
  targetDb: QingJiDB = db
): Promise<GearItem> {
  const title = input.title.trim();
  if (!title) throw new Error('请填写配件/保养名称');
  if (
    !Number.isSafeInteger(input.amountCents) ||
    input.amountCents <= 0 ||
    input.amountCents > MAX_AMOUNT_CENTS
  ) {
    throw new Error('追加金额必须大于 0 且在安全范围内');
  }
  const date = input.date || getLocalDateString();
  if (!isValidDateString(date)) throw new Error('日期格式不正确');

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.ledgerEntries, targetDb.gearItems],
    async () => {
      const existing = await targetDb.gearItems.get(gearId);
      if (!existing) throw new Error('装备记录不存在');

      let transactionId: string | undefined;
      if (input.syncTransaction) {
        if (!input.accountId) throw new Error('同步记账时请选择付款账户');
        const tx = await createTransaction(
          {
            type: 'expense',
            amountCents: input.amountCents,
            categoryId: input.expenseCategoryId || DEFAULT_GEAR_EXPENSE_CATEGORY_ID,
            accountId: input.accountId,
            date,
            note: `${existing.name} · ${title}`,
            source: 'manual'
          },
          targetDb
        );
        transactionId = tx.id;
      }

      const entry: GearExtraCost = {
        id: generateId('gcost'),
        title,
        amountCents: input.amountCents,
        date,
        transactionId,
        createdAt: now
      };

      const updated: GearItem = {
        ...existing,
        extraCosts: [entry, ...(existing.extraCosts ?? [])],
        updatedAt: now
      };

      await targetDb.gearItems.put(updated);
      return updated;
    }
  );
}

export async function removeGearExtraCost(
  gearId: string,
  extraCostId: string,
  targetDb: QingJiDB = db
): Promise<GearItem> {
  const existing = await targetDb.gearItems.get(gearId);
  if (!existing) throw new Error('装备记录不存在');

  const updated: GearItem = {
    ...existing,
    extraCosts: (existing.extraCosts ?? []).filter((e) => e.id !== extraCostId),
    updatedAt: Date.now()
  };
  await targetDb.gearItems.put(updated);
  return updated;
}

export async function logGearUsage(
  gearId: string,
  options?: { count?: number; date?: string; note?: string },
  targetDb: QingJiDB = db
): Promise<GearItem> {
  const existing = await targetDb.gearItems.get(gearId);
  if (!existing) throw new Error('装备记录不存在');

  const count = options?.count ?? 1;
  if (!Number.isInteger(count) || count <= 0) throw new Error('打卡次数必须大于 0');
  const date = options?.date || getLocalDateString();
  if (!isValidDateString(date)) throw new Error('日期格式不正确');

  const now = Date.now();
  const log: GearUsageLog = {
    id: generateId('guse'),
    date,
    count,
    note: options?.note?.trim() || undefined,
    createdAt: now
  };

  const updated: GearItem = {
    ...existing,
    usedCount: existing.usedCount + count,
    usageLogs: [log, ...(existing.usageLogs ?? [])],
    updatedAt: now
  };

  await targetDb.gearItems.put(updated);
  return updated;
}

export async function undoLastGearUsage(gearId: string, targetDb: QingJiDB = db): Promise<GearItem> {
  const existing = await targetDb.gearItems.get(gearId);
  if (!existing) throw new Error('装备记录不存在');
  if (!existing.usageLogs || existing.usageLogs.length === 0) {
    throw new Error('没有可撤回的使用打卡记录');
  }

  const [latest, ...rest] = existing.usageLogs;
  const updated: GearItem = {
    ...existing,
    usedCount: Math.max(0, existing.usedCount - latest.count),
    usageLogs: rest,
    updatedAt: Date.now()
  };

  await targetDb.gearItems.put(updated);
  return updated;
}

export interface UpdateGearStatusInput {
  status: GearStatus;
  retiredDate?: string;
  resalePriceCents?: number;
  syncResaleIncome?: boolean;
  accountId?: string;
  /** 从「已出二手」恢复「服役中」时，是否一并撤销此前同步的闲置变现收入流水 */
  rollbackResaleTx?: boolean;
}

export async function updateGearStatus(
  gearId: string,
  input: UpdateGearStatusInput,
  targetDb: QingJiDB = db
): Promise<GearItem> {
  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.ledgerEntries, targetDb.gearItems],
    async () => {
      const existing = await targetDb.gearItems.get(gearId);
      if (!existing) throw new Error('装备记录不存在');

      if (input.status === 'active') {
        if (input.rollbackResaleTx && existing.resaleTransactionId) {
          await targetDb.ledgerEntries.where('transactionId').equals(existing.resaleTransactionId).delete();
          await targetDb.transactions.delete(existing.resaleTransactionId);
        }
        const updated: GearItem = {
          ...existing,
          status: 'active',
          retiredDate: undefined,
          resalePriceCents: undefined,
          resaleTransactionId: undefined,
          updatedAt: now
        };
        await targetDb.gearItems.put(updated);
        return updated;
      }

      const date = input.retiredDate || getLocalDateString();
      if (!isValidDateString(date)) throw new Error('日期格式不正确');
      if (date < existing.purchaseDate) {
        throw new Error('变更日期不能早于购买日期');
      }

      let resalePriceCents: number | undefined;
      let resaleTransactionId = existing.resaleTransactionId;

      if (input.status === 'sold') {
        if (
          input.resalePriceCents === undefined ||
          !Number.isSafeInteger(input.resalePriceCents) ||
          input.resalePriceCents < 0 ||
          input.resalePriceCents > MAX_AMOUNT_CENTS
        ) {
          throw new Error('请填写有效的二手成交金额');
        }
        resalePriceCents = input.resalePriceCents;

        if (input.syncResaleIncome && resalePriceCents > 0) {
          if (!input.accountId) throw new Error('同步回血收入时请选择收款账户');
          const tx = await createTransaction(
            {
              type: 'income',
              amountCents: resalePriceCents,
              categoryId: SECONDHAND_INCOME_CATEGORY_ID,
              accountId: input.accountId,
              date,
              note: `出二手回血 · ${existing.name}`,
              source: 'manual'
            },
            targetDb
          );
          resaleTransactionId = tx.id;
        }
      }

      const updated: GearItem = {
        ...existing,
        status: input.status,
        retiredDate: date,
        resalePriceCents: input.status === 'sold' ? resalePriceCents : undefined,
        resaleTransactionId,
        updatedAt: now
      };

      await targetDb.gearItems.put(updated);
      return updated;
    }
  );
}

export async function deleteGearItem(gearId: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.gearItems.delete(gearId);
}
