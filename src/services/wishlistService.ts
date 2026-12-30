import { db, type QingJiDB } from '../db/database';
import type { WishlistItem, WishlistTargetType } from '../types';
import { addDaysToDateString, daysBetween, getLocalDateString, isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { createConsumable } from './consumableService';
import { createGearItem } from './gearService';
import { createTransaction, generateId } from './ledgerService';

export const COOLING_DAY_PRESETS = [3, 7, 14, 30] as const;

export const WISHLIST_TARGET_LABELS: Record<WishlistTargetType, string> = {
  gear: '装备资产',
  consumable: '消耗品',
  expense: '普通消费'
};

export interface WishlistMetrics {
  elapsedDays: number;
  remainingDays: number;
  isUnlocked: boolean;
  progressPercent: number;
  /** 按 ¥15/顿食堂饭折算 */
  canteenMeals: number;
  /** 按 ¥3.5/瓶 500ml 无糖可乐折算 */
  zeroColas: number;
  /** 若填写了预期使用天数，试算日均成本（分） */
  projectedDailyCents: number | null;
}

export interface WishlistOverview {
  coolingCount: number;
  unlockedCount: number;
  droppedCount: number;
  purchasedCount: number;
  coolingTotalCents: number;
  /** 累计成功拔草省下的总金额（整数分） */
  savedByDroppingCents: number;
}

export function computeWishlistMetrics(
  item: WishlistItem,
  todayStr: string = getLocalDateString()
): WishlistMetrics {
  const totalCooling = Math.max(1, item.coolingDays);
  const elapsedRaw = daysBetween(item.startDate, todayStr);
  const elapsedDays = Math.max(0, elapsedRaw);
  const remainingRaw = daysBetween(todayStr, item.unlockDate);
  const remainingDays = Math.max(0, remainingRaw);
  const isUnlocked = remainingDays === 0;
  const progressPercent = Math.max(0, Math.min(100, Math.round((elapsedDays / totalCooling) * 100)));

  const canteenMeals = Math.max(1, Math.round(item.estimatedPriceCents / 1500));
  const zeroColas = Math.max(1, Math.round(item.estimatedPriceCents / 350));
  const projectedDailyCents =
    item.expectedUseDays && item.expectedUseDays > 0
      ? Math.round(item.estimatedPriceCents / item.expectedUseDays)
      : null;

  return {
    elapsedDays,
    remainingDays,
    isUnlocked,
    progressPercent,
    canteenMeals,
    zeroColas,
    projectedDailyCents
  };
}

export function computeWishlistOverview(
  items: WishlistItem[],
  todayStr: string = getLocalDateString()
): WishlistOverview {
  let coolingCount = 0;
  let unlockedCount = 0;
  let droppedCount = 0;
  let purchasedCount = 0;
  let coolingTotalCents = 0;
  let savedByDroppingCents = 0;

  for (const item of items) {
    if (item.status === 'cooling') {
      coolingCount += 1;
      coolingTotalCents += item.estimatedPriceCents;
      if (computeWishlistMetrics(item, todayStr).isUnlocked) {
        unlockedCount += 1;
      }
    } else if (item.status === 'dropped') {
      droppedCount += 1;
      savedByDroppingCents += item.estimatedPriceCents;
    } else if (item.status === 'purchased') {
      purchasedCount += 1;
    }
  }

  return {
    coolingCount,
    unlockedCount,
    droppedCount,
    purchasedCount,
    coolingTotalCents,
    savedByDroppingCents
  };
}

export interface CreateWishlistInput {
  name: string;
  estimatedPriceCents: number;
  targetType?: WishlistTargetType;
  categoryLabel?: string;
  coolingDays?: number;
  expectedUseDays?: number;
  startDate?: string;
  reason?: string;
}

export async function createWishlistItem(
  input: CreateWishlistInput,
  targetDb: QingJiDB = db
): Promise<WishlistItem> {
  const name = input.name.trim();
  if (!name) throw new Error('请输入想买的物品名称');
  if (!Number.isSafeInteger(input.estimatedPriceCents) || input.estimatedPriceCents <= 0 || input.estimatedPriceCents > MAX_AMOUNT_CENTS) {
    throw new Error('预估价格必须大于 0');
  }
  const startDate = input.startDate && isValidDateString(input.startDate) ? input.startDate : getLocalDateString();
  const coolingDays = Math.max(1, Math.min(365, Math.round(input.coolingDays ?? 7)));
  const unlockDate = addDaysToDateString(startDate, coolingDays);
  const now = Date.now();

  const item: WishlistItem = {
    id: generateId('wish'),
    name,
    estimatedPriceCents: input.estimatedPriceCents,
    targetType: input.targetType ?? 'gear',
    categoryLabel: input.categoryLabel?.trim() || undefined,
    coolingDays,
    expectedUseDays:
      input.expectedUseDays && input.expectedUseDays > 0 ? Math.round(input.expectedUseDays) : undefined,
    startDate,
    unlockDate,
    status: 'cooling',
    reason: (input.reason ?? '').trim(),
    createdAt: now,
    updatedAt: now
  };

  await targetDb.wishlistItems.add(item);
  return item;
}

export interface UpdateWishlistPatch {
  name?: string;
  estimatedPriceCents?: number;
  targetType?: WishlistTargetType;
  categoryLabel?: string;
  coolingDays?: number;
  expectedUseDays?: number | null;
  reason?: string;
}

export async function updateWishlistItem(
  id: string,
  patch: UpdateWishlistPatch,
  targetDb: QingJiDB = db
): Promise<WishlistItem> {
  const existing = await targetDb.wishlistItems.get(id);
  if (!existing) throw new Error('心愿记录不存在');

  const coolingDays =
    patch.coolingDays !== undefined
      ? Math.max(1, Math.min(365, Math.round(patch.coolingDays)))
      : existing.coolingDays;
  const unlockDate = addDaysToDateString(existing.startDate, coolingDays);

  const updated: WishlistItem = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
    estimatedPriceCents:
      patch.estimatedPriceCents !== undefined && patch.estimatedPriceCents > 0
        ? Math.round(patch.estimatedPriceCents)
        : existing.estimatedPriceCents,
    targetType: patch.targetType ?? existing.targetType,
    categoryLabel: patch.categoryLabel !== undefined ? patch.categoryLabel.trim() || undefined : existing.categoryLabel,
    coolingDays,
    unlockDate,
    expectedUseDays:
      patch.expectedUseDays === null
        ? undefined
        : patch.expectedUseDays !== undefined
          ? Math.max(1, Math.round(patch.expectedUseDays))
          : existing.expectedUseDays,
    reason: patch.reason !== undefined ? patch.reason.trim() : existing.reason,
    updatedAt: Date.now()
  };

  await targetDb.wishlistItems.put(updated);
  return updated;
}

/** 成功拔草（决定不买了），计入冷静避坑省钱总额 */
export async function dropWishlistItem(
  id: string,
  todayStr: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<WishlistItem> {
  const existing = await targetDb.wishlistItems.get(id);
  if (!existing) throw new Error('心愿记录不存在');
  const updated: WishlistItem = {
    ...existing,
    status: 'dropped',
    decidedDate: todayStr,
    updatedAt: Date.now()
  };
  await targetDb.wishlistItems.put(updated);
  return updated;
}

/** 重新放回冷静期（可延长冷静天数） */
export async function reopenWishlistItem(
  id: string,
  coolingDays?: number,
  todayStr: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<WishlistItem> {
  const existing = await targetDb.wishlistItems.get(id);
  if (!existing) throw new Error('心愿记录不存在');
  const days = Math.max(1, Math.round(coolingDays ?? existing.coolingDays));
  const updated: WishlistItem = {
    ...existing,
    status: 'cooling',
    startDate: todayStr,
    coolingDays: days,
    unlockDate: addDaysToDateString(todayStr, days),
    decidedDate: undefined,
    updatedAt: Date.now()
  };
  await targetDb.wishlistItems.put(updated);
  return updated;
}

export interface PurchaseWishlistOptions {
  finalPriceCents: number;
  purchaseDate?: string;
  convertTo: WishlistTargetType;
  categoryLabel?: string;
  syncTransaction?: boolean;
  accountId?: string;
  expenseCategoryId?: string;
}

/**
 * 冷静期结束决定拿下：一键流转为「装备资产」「消耗品」或「普通支出」，并可选同步记账。
 */
export async function purchaseWishlistItem(
  id: string,
  opts: PurchaseWishlistOptions,
  targetDb: QingJiDB = db
): Promise<WishlistItem> {
  const finalPriceCents = Math.round(opts.finalPriceCents);
  if (!Number.isSafeInteger(finalPriceCents) || finalPriceCents <= 0 || finalPriceCents > MAX_AMOUNT_CENTS) {
    throw new Error('实际成交价格必须大于 0');
  }
  const purchaseDate =
    opts.purchaseDate && isValidDateString(opts.purchaseDate) ? opts.purchaseDate : getLocalDateString();

  return targetDb.transaction(
    'rw',
    [
      targetDb.accounts,
      targetDb.categories,
      targetDb.transactions,
      targetDb.ledgerEntries,
      targetDb.gearItems,
      targetDb.consumables,
      targetDb.wishlistItems
    ],
    async () => {
      const existing = await targetDb.wishlistItems.get(id);
      if (!existing) throw new Error('心愿记录不存在');
      if (existing.status === 'purchased') {
        throw new Error('该心愿已拿下转化，请勿重复操作');
      }

      let linkedGearId: string | undefined;
      let linkedConsumableId: string | undefined;
      let linkedTransactionId: string | undefined;

      if (opts.convertTo === 'gear') {
        const gear = await createGearItem(
          {
            name: existing.name,
            categoryLabel: opts.categoryLabel || existing.categoryLabel || '数码手机',
            purchasePriceCents: finalPriceCents,
            purchaseDate,
            targetDays: existing.expectedUseDays,
            note: existing.reason ? `冷静心愿转化 · ${existing.reason}` : '冷静心愿转化',
            syncTransaction: Boolean(opts.syncTransaction),
            accountId: opts.accountId,
            expenseCategoryId: opts.expenseCategoryId
          },
          targetDb
        );
        linkedGearId = gear.id;
        linkedTransactionId = gear.transactionId;
      } else if (opts.convertTo === 'consumable') {
        const cons = await createConsumable(
          {
            name: existing.name,
            categoryLabel: opts.categoryLabel || existing.categoryLabel || '生活日用',
            totalAmountCents: finalPriceCents,
            trackingMode: 'daily',
            startImmediately: true,
            purchaseDate,
            openedDate: purchaseDate,
            note: existing.reason ? `冷静心愿转化 · ${existing.reason}` : '冷静心愿转化',
            syncTransaction: Boolean(opts.syncTransaction),
            accountId: opts.accountId,
            expenseCategoryId: opts.expenseCategoryId || 'cat_s_daily_goods'
          },
          targetDb
        );
        linkedConsumableId = cons.id;
        linkedTransactionId = cons.transactionId;
      } else if (opts.syncTransaction) {
        if (!opts.accountId) throw new Error('同步记账时请选择付款账户');
        const tx = await createTransaction(
          {
            type: 'expense',
            amountCents: finalPriceCents,
            categoryId: opts.expenseCategoryId || 'cat_s_shop_online',
            accountId: opts.accountId,
            date: purchaseDate,
            note: existing.name,
            source: 'manual'
          },
          targetDb
        );
        linkedTransactionId = tx.id;
      }

      const updated: WishlistItem = {
        ...existing,
        estimatedPriceCents: finalPriceCents,
        targetType: opts.convertTo,
        status: 'purchased',
        decidedDate: purchaseDate,
        linkedGearId,
        linkedConsumableId,
        linkedTransactionId,
        updatedAt: Date.now()
      };

      await targetDb.wishlistItems.put(updated);
      return updated;
    }
  );
}

export async function deleteWishlistItem(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.wishlistItems.delete(id);
}
