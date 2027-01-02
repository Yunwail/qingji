import { db, getMerchantAliasRules, QingJiDB } from '../db/database';
import type {
  Account,
  LedgerEntry,
  ReimburseStage,
  Transaction,
  TransactionSnapshot,
  TransactionSource,
  TransactionType,
  TransactionUnlinkedRefs
} from '../types';
import { isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { normalizeMerchantName } from './merchantService';

export function generateId(prefix: string): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    const uuid = cryptoObj.randomUUID().replace(/-/g, '').slice(0, 14);
    return `${prefix}_${uuid}`;
  }
  // 非安全上下文（如局域网 HTTP 真机）降级方案
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`;
}

export interface CreateTransactionInput {
  type: 'expense' | 'income' | 'transfer' | 'refund';
  amountCents: number;
  categoryId?: string;
  accountId: string;
  toAccountId?: string | null;
  date: string;
  time?: string;
  merchant?: string;
  note?: string;
  tags?: string[];
  reimburseStatus?: 'pending';
  reimburseStage?: ReimburseStage;
  source?: TransactionSource;
  importBatchId?: string;
  externalTradeNo?: string;
  importHash?: string;
  splitGroupId?: string;
}

export interface SplitTransactionItemInput {
  amountCents: number;
  categoryId: string;
  note?: string;
  tags?: string[];
  /** 仅 expense 生效 */
  reimburseStatus?: 'pending';
  reimburseStage?: ReimburseStage;
}

export interface CreateSplitTransactionsInput {
  type: 'expense' | 'income';
  totalAmountCents: number;
  accountId: string;
  date: string;
  time?: string;
  merchant?: string;
  note?: string;
  source?: TransactionSource;
  importBatchId?: string;
  items: SplitTransactionItemInput[];
}

export interface UpdateTransactionPatch {
  type?: 'expense' | 'income' | 'transfer' | 'refund';
  amountCents?: number;
  categoryId?: string;
  accountId?: string;
  toAccountId?: string | null;
  date?: string;
  time?: string;
  merchant?: string;
  note?: string;
  tags?: string[];
  reimburseStatus?: 'pending' | null;
  reimburseStage?: ReimburseStage | null;
}

export function normalizeTransactionMerchant(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 32);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function normalizeTransactionTags(raw?: string[]): string[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of raw) {
    const t = item.trim().replace(/^#+/, '').trim().slice(0, 16);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    cleaned.push(t);
    if (cleaned.length >= 6) break;
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function assertValidAmount(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
    throw new Error('金额必须是大于 0 且在安全范围内的整数分');
  }
}

/**
 * 根据业务交易生成对应的资金流水（LedgerEntry）。
 * adjustment 需通过 signedDeltaCents 显式指定正负方向。
 */
export function buildLedgerEntriesForTransaction(
  tx: Transaction,
  signedAdjustmentDeltaCents?: number
): LedgerEntry[] {
  const entries: LedgerEntry[] = [];

  switch (tx.type) {
    case 'expense':
      if (tx.accountId) {
        entries.push({
          id: generateId('le'),
          transactionId: tx.id,
          accountId: tx.accountId,
          deltaCents: -tx.amountCents,
          date: tx.date
        });
      }
      break;

    case 'income':
    case 'refund':
      if (tx.accountId) {
        entries.push({
          id: generateId('le'),
          transactionId: tx.id,
          accountId: tx.accountId,
          deltaCents: tx.amountCents,
          date: tx.date
        });
      }
      break;

    case 'transfer':
      if (!tx.accountId || !tx.toAccountId) {
        throw new Error('转账必须指定转出账户和转入账户');
      }
      if (tx.accountId === tx.toAccountId) {
        throw new Error('转出账户和转入账户不能相同');
      }
      entries.push(
        {
          id: generateId('le'),
          transactionId: tx.id,
          accountId: tx.accountId,
          deltaCents: -tx.amountCents,
          date: tx.date
        },
        {
          id: generateId('le'),
          transactionId: tx.id,
          accountId: tx.toAccountId,
          deltaCents: tx.amountCents,
          date: tx.date
        }
      );
      break;

    case 'lend':
    case 'repay_out':
      if (tx.accountId) {
        entries.push({
          id: generateId('le'),
          transactionId: tx.id,
          accountId: tx.accountId,
          deltaCents: -tx.amountCents,
          date: tx.date
        });
      }
      break;

    case 'borrow':
    case 'repay_in':
      if (tx.accountId) {
        entries.push({
          id: generateId('le'),
          transactionId: tx.id,
          accountId: tx.accountId,
          deltaCents: tx.amountCents,
          date: tx.date
        });
      }
      break;

    case 'adjustment':
      if (tx.accountId && signedAdjustmentDeltaCents && signedAdjustmentDeltaCents !== 0) {
        entries.push({
          id: generateId('le'),
          transactionId: tx.id,
          accountId: tx.accountId,
          deltaCents: signedAdjustmentDeltaCents,
          date: tx.date
        });
      }
      break;
  }

  return entries;
}

async function validateOrdinaryTransaction(
  targetDb: QingJiDB,
  type: TransactionType,
  amountCents: number,
  date: string,
  accountId: string | null,
  toAccountId: string | null | undefined,
  categoryId: string | undefined
): Promise<void> {
  assertValidAmount(amountCents);
  if (!isValidDateString(date)) {
    throw new Error(`记账日期格式无效: ${date}`);
  }
  if (!accountId) {
    throw new Error('请选择账户');
  }

  const acc = await targetDb.accounts.get(accountId);
  if (!acc) {
    throw new Error('所选账户不存在');
  }

  if (type === 'transfer') {
    if (!toAccountId) {
      throw new Error('转账必须选择转入账户');
    }
    if (accountId === toAccountId) {
      throw new Error('转出账户和转入账户不能相同');
    }
    const toAcc = await targetDb.accounts.get(toAccountId);
    if (!toAcc) {
      throw new Error('所选转入账户不存在');
    }
    return;
  }

  if (type === 'expense' || type === 'income' || type === 'refund') {
    if (!categoryId) {
      throw new Error('请选择分类');
    }
    const cat = await targetDb.categories.get(categoryId);
    if (!cat) {
      throw new Error('所选分类不存在');
    }
    if ((type === 'expense' || type === 'refund') && cat.type !== 'expense') {
      throw new Error(type === 'refund' ? '退款必须绑定支出分类以冲减对应净支出' : '支出必须绑定支出分类');
    }
    if (type === 'income' && cat.type !== 'income') {
      throw new Error('收入必须绑定收入分类');
    }
  }
}

export async function createTransaction(
  input: CreateTransactionInput,
  targetDb: QingJiDB = db
): Promise<Transaction> {
  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      await validateOrdinaryTransaction(
        targetDb,
        input.type,
        input.amountCents,
        input.date,
        input.accountId,
        input.toAccountId,
        input.categoryId
      );

      const isReimburseTx =
        input.type === 'expense' &&
        (input.reimburseStatus === 'pending' || input.categoryId === 'cat_s_other_reimburse');

      const tx: Transaction = {
        id: generateId('tx'),
        type: input.type,
        amountCents: input.amountCents,
        categoryId: input.type === 'transfer' ? undefined : input.categoryId,
        accountId: input.accountId,
        toAccountId: input.type === 'transfer' ? (input.toAccountId ?? null) : null,
        date: input.date,
        time: input.time,
        merchant: normalizeTransactionMerchant(input.merchant),
        note: (input.note ?? '').trim(),
        tags: normalizeTransactionTags(input.tags),
        reimburseStatus: isReimburseTx ? 'pending' : undefined,
        reimburseStage: isReimburseTx ? (input.reimburseStage ?? 'unbilled') : input.reimburseStage,
        source: input.source ?? 'manual',
        importBatchId: input.importBatchId,
        externalTradeNo: input.externalTradeNo || undefined,
        importHash: input.importHash,
        splitGroupId: input.splitGroupId,
        createdAt: now,
        updatedAt: now
      };

      const entries = buildLedgerEntriesForTransaction(tx);
      await targetDb.transactions.add(tx);
      if (entries.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(entries);
      }
      return tx;
    }
  );
}

/**
 * 纯校验函数：验证拆分记账子项的数量（2~8）、总额与子项金额合法性、分类存在性及严格金额守恒。
 */
export function validateSplitItems(
  totalAmountCents: number,
  items: SplitTransactionItemInput[],
  categories?: { id: string; type: 'expense' | 'income' }[],
  txType?: 'expense' | 'income'
): void {
  assertValidAmount(totalAmountCents);
  if (!Array.isArray(items) || items.length < 2 || items.length > 8) {
    throw new Error('拆分记账子项数量必须在 2 到 8 项之间');
  }

  const catMap = categories ? new Map(categories.map((c) => [c.id, c])) : null;
  let sumCents = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0 || item.amountCents > MAX_AMOUNT_CENTS) {
      throw new Error(`第 ${i + 1} 项拆分金额必须是大于 0 的有效整数分`);
    }
    const cid = (item.categoryId ?? '').trim();
    if (!cid) {
      throw new Error(`第 ${i + 1} 项拆分必须选择分类`);
    }
    if (catMap) {
      const cat = catMap.get(cid);
      if (!cat) {
        throw new Error(`第 ${i + 1} 项拆分所选分类不存在`);
      }
      if (txType && cat.type !== txType) {
        throw new Error(`第 ${i + 1} 项拆分分类类型与${txType === 'expense' ? '支出' : '收入'}不匹配`);
      }
    }
    sumCents += item.amountCents;
  }

  if (sumCents !== totalAmountCents) {
    const diff = totalAmountCents - sumCents;
    const diffYuan = (Math.abs(diff) / 100).toFixed(2);
    throw new Error(
      diff > 0
        ? `拆分金额之和小于实付总额，尚有 ¥${diffYuan} 未分配`
        : `拆分金额之和超出实付总额 ¥${diffYuan}，请核对各项金额`
    );
  }
}

/**
 * 原子事务新建拆分记账：生成共享 splitGroupId，依次写入子 Transaction 与 LedgerEntry。
 */
export async function createSplitTransactions(
  input: CreateSplitTransactionsInput,
  targetDb: QingJiDB = db
): Promise<Transaction[]> {
  if (input.type !== 'expense' && input.type !== 'income') {
    throw new Error('拆分记账仅支持支出或收入类型');
  }
  if (!isValidDateString(input.date)) {
    throw new Error(`记账日期格式无效: ${input.date}`);
  }
  if (!input.accountId) {
    throw new Error('请选择账户');
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const [acc, categories] = await Promise.all([
        targetDb.accounts.get(input.accountId),
        targetDb.categories.toArray()
      ]);
      if (!acc) {
        throw new Error('所选账户不存在');
      }

      validateSplitItems(input.totalAmountCents, input.items, categories, input.type);

      const splitGroupId = generateId('split');
      const normalizedMerchant = normalizeTransactionMerchant(input.merchant);
      const baseNote = (input.note ?? '').trim();
      const createdTxs: Transaction[] = [];
      const createdEntries: LedgerEntry[] = [];

      for (let i = 0; i < input.items.length; i += 1) {
        const item = input.items[i];
        const isReimburseItem =
          input.type === 'expense' &&
          (item.reimburseStatus === 'pending' || item.categoryId === 'cat_s_other_reimburse');
        const tx: Transaction = {
          id: generateId('tx'),
          type: input.type,
          amountCents: item.amountCents,
          categoryId: item.categoryId,
          accountId: input.accountId,
          toAccountId: null,
          date: input.date,
          time: input.time,
          merchant: normalizedMerchant,
          note: (item.note ?? '').trim() || baseNote,
          tags: normalizeTransactionTags(item.tags),
          reimburseStatus: isReimburseItem ? 'pending' : undefined,
          reimburseStage: isReimburseItem ? (item.reimburseStage ?? 'unbilled') : undefined,
          source: input.source ?? 'manual',
          importBatchId: input.importBatchId,
          splitGroupId,
          createdAt: now + i,
          updatedAt: now + i
        };
        createdTxs.push(tx);
        createdEntries.push(...buildLedgerEntriesForTransaction(tx));
      }

      await targetDb.transactions.bulkAdd(createdTxs);
      if (createdEntries.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(createdEntries);
      }
      return createdTxs;
    }
  );
}

export interface SplitExistingOverrides {
  accountId?: string;
  date?: string;
  time?: string;
  merchant?: string;
  note?: string;
}

/**
 * 原子事务将单笔已有普通支出/收入原地拆分为多笔子交易（共享 splitGroupId），严格保持账户余额守恒。
 * 兼容 2 参 `(txId, items)`、旧 3 参 `(txId, items, targetDb)`、新 3 参 `(txId, items, overrides)` 与 4 参 `(txId, items, overrides, targetDb)`。
 */
export async function splitExistingTransaction(
  txId: string,
  items: SplitTransactionItemInput[],
  overridesOrDb?: SplitExistingOverrides | QingJiDB,
  targetDbArg?: QingJiDB
): Promise<Transaction[]> {
  const isDbThirdArg = overridesOrDb instanceof QingJiDB;
  const overrides: SplitExistingOverrides | undefined = isDbThirdArg ? undefined : overridesOrDb;
  const targetDb: QingJiDB = isDbThirdArg ? overridesOrDb : (targetDbArg ?? db);

  if (overrides?.date !== undefined && !isValidDateString(overrides.date)) {
    throw new Error(`记账日期格式无效: ${overrides.date}`);
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [
      targetDb.accounts,
      targetDb.categories,
      targetDb.transactions,
      targetDb.ledgerEntries,
      targetDb.drinkLogs,
      targetDb.consumables,
      targetDb.gearItems,
      targetDb.invoices,
      targetDb.wishlistItems,
      targetDb.todoItems,
      targetDb.fixedPlans
    ],
    async () => {
      const existing = await targetDb.transactions.get(txId);
      if (!existing) {
        throw new Error('交易记录不存在');
      }
      if (isDebtTransaction(existing)) {
        throw new Error('借贷及还款流水不支持拆分记账');
      }
      if (existing.type !== 'expense' && existing.type !== 'income') {
        throw new Error('仅支持拆分普通支出或收入交易');
      }
      const reimburseOwner = await targetDb.transactions
        .filter((t) => t.id !== txId && t.reimburseTxId === txId)
        .first();
      if (existing.reimburseStatus === 'reimbursed' || reimburseOwner) {
        throw new Error('已报销完成的流水不支持拆分，请先在报销管理中撤销到账');
      }

      const nextAccountId = overrides?.accountId !== undefined ? overrides.accountId : existing.accountId;
      if (!nextAccountId) {
        throw new Error('该交易未关联账户，无法拆分');
      }
      const acc = await targetDb.accounts.get(nextAccountId);
      if (!acc) {
        throw new Error('所选账户不存在');
      }

      const nextDate = overrides?.date ?? existing.date;
      if (!isValidDateString(nextDate)) {
        throw new Error(`记账日期格式无效: ${nextDate}`);
      }
      const nextTime = overrides?.time !== undefined ? overrides.time : existing.time;
      const nextMerchant =
        overrides?.merchant !== undefined ? normalizeTransactionMerchant(overrides.merchant) : existing.merchant;
      const baseNote = overrides?.note !== undefined ? overrides.note.trim() : existing.note;

      const categories = await targetDb.categories.toArray();
      validateSplitItems(existing.amountCents, items, categories, existing.type);

      // 清理指向原交易的跨模块悬空外键，再删除原交易与旧分录
      await unlinkTransactionReferencesInTx(txId, targetDb, now);
      await targetDb.ledgerEntries.where('transactionId').equals(txId).delete();
      await targetDb.transactions.delete(txId);

      const splitGroupId = existing.splitGroupId || generateId('split');
      const createdTxs: Transaction[] = [];
      const createdEntries: LedgerEntry[] = [];

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const isReimburseItem =
          existing.type === 'expense' &&
          (item.reimburseStatus === 'pending' || item.categoryId === 'cat_s_other_reimburse');
        const tx: Transaction = {
          id: generateId('tx'),
          type: existing.type,
          amountCents: item.amountCents,
          categoryId: item.categoryId,
          accountId: nextAccountId,
          toAccountId: null,
          date: nextDate,
          time: nextTime,
          merchant: nextMerchant,
          note: (item.note ?? '').trim() || baseNote,
          tags: normalizeTransactionTags(item.tags ?? existing.tags),
          reimburseStatus: isReimburseItem ? 'pending' : undefined,
          reimburseStage: isReimburseItem ? (item.reimburseStage ?? 'unbilled') : undefined,
          source: existing.source,
          importBatchId: existing.importBatchId,
          splitGroupId,
          createdAt: now + i,
          updatedAt: now + i
        };
        createdTxs.push(tx);
        createdEntries.push(...buildLedgerEntriesForTransaction(tx));
      }

      await targetDb.transactions.bulkAdd(createdTxs);
      if (createdEntries.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(createdEntries);
      }
      return createdTxs;
    }
  );
}

export interface TransactionLinkInspection {
  exists: boolean;
  isDebtTx: boolean;
  isReimbursedExpense: boolean;
  isReimburseRefundTx: boolean;
  linkedReimburseExpenseId?: string;
  drinkLogCount: number;
  consumableCount: number;
  gearCount: number;
  invoiceCount: number;
  wishlistCount: number;
  todoCount: number;
  totalCrossModuleLinks: number;
}

export function isDebtTransaction(tx: Transaction): boolean {
  return Boolean(
    tx.debtId ||
      tx.type === 'lend' ||
      tx.type === 'borrow' ||
      tx.type === 'repay_in' ||
      tx.type === 'repay_out'
  );
}

/**
 * 只读检查某笔流水是否受到借贷/报销保护，以及与其他 5 个业务模块的外键关联数量。
 */
export async function inspectTransactionLinks(
  txId: string,
  targetDb: QingJiDB = db
): Promise<TransactionLinkInspection> {
  const [tx, allTxs, drinkLogs, consumables, gearItems, invoices, wishlistItems, todoItems] = await Promise.all([
    targetDb.transactions.get(txId),
    targetDb.transactions.toArray(),
    targetDb.drinkLogs.toArray(),
    targetDb.consumables.toArray(),
    targetDb.gearItems.toArray(),
    targetDb.invoices.toArray(),
    targetDb.wishlistItems.toArray(),
    targetDb.todoItems.toArray()
  ]);

  if (!tx) {
    return {
      exists: false,
      isDebtTx: false,
      isReimbursedExpense: false,
      isReimburseRefundTx: false,
      drinkLogCount: 0,
      consumableCount: 0,
      gearCount: 0,
      invoiceCount: 0,
      wishlistCount: 0,
      todoCount: 0,
      totalCrossModuleLinks: 0
    };
  }

  const reimburseOwner = allTxs.find((item) => item.id !== txId && item.reimburseTxId === txId);
  const drinkLogCount = drinkLogs.filter((d) => d.linkedTransactionId === txId).length;
  const consumableCount = consumables.filter((c) => c.transactionId === txId).length;
  const gearCount = gearItems.filter(
    (g) =>
      g.transactionId === txId ||
      g.resaleTransactionId === txId ||
      g.extraCosts.some((ec) => ec.transactionId === txId)
  ).length;
  const invoiceCount = invoices.filter((inv) => inv.transactionId === txId).length;
  const wishlistCount = wishlistItems.filter((w) => w.linkedTransactionId === txId).length;
  const todoCount = todoItems.filter((td) => td.linkedTransactionId === txId).length;

  return {
    exists: true,
    isDebtTx: isDebtTransaction(tx),
    isReimbursedExpense: tx.reimburseStatus === 'reimbursed',
    isReimburseRefundTx: Boolean(reimburseOwner),
    linkedReimburseExpenseId: reimburseOwner?.id,
    drinkLogCount,
    consumableCount,
    gearCount,
    invoiceCount,
    wishlistCount,
    todoCount,
    totalCrossModuleLinks: drinkLogCount + consumableCount + gearCount + invoiceCount + wishlistCount + todoCount
  };
}

/**
 * 在已有 rw 事务内将 5 张业务表指向 txId 的外键置空，并返回可用于原子撤销的引用清单。
 */
async function unlinkTransactionReferencesInTx(
  txId: string,
  targetDb: QingJiDB,
  now: number
): Promise<{ unlinkedRefs?: TransactionUnlinkedRefs; unlinkedCount: number }> {
  const refs: TransactionUnlinkedRefs = {};
  let unlinkedCount = 0;

  const linkedDrinks = await targetDb.drinkLogs.filter((d) => d.linkedTransactionId === txId).toArray();
  if (linkedDrinks.length > 0) {
    refs.drinkLogIds = linkedDrinks.map((d) => d.id);
    unlinkedCount += linkedDrinks.length;
    await targetDb.drinkLogs.bulkPut(
      linkedDrinks.map((d) => ({ ...d, linkedTransactionId: undefined, updatedAt: now }))
    );
  }

  const linkedConsumables = await targetDb.consumables.filter((c) => c.transactionId === txId).toArray();
  if (linkedConsumables.length > 0) {
    refs.consumableIds = linkedConsumables.map((c) => c.id);
    unlinkedCount += linkedConsumables.length;
    await targetDb.consumables.bulkPut(
      linkedConsumables.map((c) => ({ ...c, transactionId: undefined, updatedAt: now }))
    );
  }

  const linkedGears = await targetDb.gearItems
    .filter(
      (g) =>
        g.transactionId === txId ||
        g.resaleTransactionId === txId ||
        g.extraCosts.some((ec) => ec.transactionId === txId)
    )
    .toArray();
  if (linkedGears.length > 0) {
    const purchaseIds: string[] = [];
    const resaleIds: string[] = [];
    const extraRefs: Array<{ gearId: string; extraCostId: string }> = [];
    const nextGears = linkedGears.map((g) => {
      let nextTransactionId = g.transactionId;
      let nextResaleTxId = g.resaleTransactionId;
      if (nextTransactionId === txId) {
        purchaseIds.push(g.id);
        nextTransactionId = undefined;
      }
      if (nextResaleTxId === txId) {
        resaleIds.push(g.id);
        nextResaleTxId = undefined;
      }
      const nextExtraCosts = g.extraCosts.map((ec) => {
        if (ec.transactionId === txId) {
          extraRefs.push({ gearId: g.id, extraCostId: ec.id });
          return { ...ec, transactionId: undefined };
        }
        return ec;
      });
      return {
        ...g,
        transactionId: nextTransactionId,
        resaleTransactionId: nextResaleTxId,
        extraCosts: nextExtraCosts,
        updatedAt: now
      };
    });
    if (purchaseIds.length > 0) refs.gearPurchaseIds = purchaseIds;
    if (resaleIds.length > 0) refs.gearResaleIds = resaleIds;
    if (extraRefs.length > 0) refs.gearExtraCostRefs = extraRefs;
    unlinkedCount += linkedGears.length;
    await targetDb.gearItems.bulkPut(nextGears);
  }

  const linkedInvoices = await targetDb.invoices.filter((inv) => inv.transactionId === txId).toArray();
  if (linkedInvoices.length > 0) {
    refs.invoiceIds = linkedInvoices.map((inv) => inv.id);
    unlinkedCount += linkedInvoices.length;
    await targetDb.invoices.bulkPut(
      linkedInvoices.map((inv) => ({ ...inv, transactionId: undefined, updatedAt: now }))
    );
  }

  const linkedWishlists = await targetDb.wishlistItems.filter((w) => w.linkedTransactionId === txId).toArray();
  if (linkedWishlists.length > 0) {
    refs.wishlistIds = linkedWishlists.map((w) => w.id);
    unlinkedCount += linkedWishlists.length;
    await targetDb.wishlistItems.bulkPut(
      linkedWishlists.map((w) => ({ ...w, linkedTransactionId: undefined, updatedAt: now }))
    );
  }

  const linkedTodos = await targetDb.todoItems.filter((td) => td.linkedTransactionId === txId).toArray();
  if (linkedTodos.length > 0) {
    refs.todoIds = linkedTodos.map((td) => td.id);
    unlinkedCount += linkedTodos.length;
    await targetDb.todoItems.bulkPut(
      linkedTodos.map((td) => ({ ...td, linkedTransactionId: undefined, updatedAt: now }))
    );
  }

  const linkedFixedPlans = await targetDb.fixedPlans.filter((p) => p.lastRecordedTxId === txId).toArray();
  if (linkedFixedPlans.length > 0) {
    refs.fixedPlanRefs = linkedFixedPlans.map((p) => ({
      planId: p.id,
      lastRecordedPeriod: p.lastRecordedPeriod,
      lastRecordedAt: p.lastRecordedAt
    }));
    unlinkedCount += linkedFixedPlans.length;
    await targetDb.fixedPlans.bulkPut(
      linkedFixedPlans.map((p) => ({
        ...p,
        lastRecordedPeriod: undefined,
        lastRecordedAt: undefined,
        lastRecordedTxId: undefined,
        updatedAt: now
      }))
    );
  }

  return {
    unlinkedRefs: unlinkedCount > 0 ? refs : undefined,
    unlinkedCount
  };
}

/**
 * 更新普通交易：禁止越权修改借贷/校准交易；
 * 已完成报销的垫付单与报销到账退款流水禁止直接改金额或类型；
 * 事务内强制全删旧 LedgerEntries 再按新内容重建，彻底杜绝切换类型残留幽灵分录。
 */
export async function updateTransaction(
  id: string,
  patch: UpdateTransactionPatch,
  targetDb: QingJiDB = db
): Promise<Transaction> {
  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const existing = await targetDb.transactions.get(id);
      if (!existing) {
        throw new Error('交易记录不存在');
      }
      if (isDebtTransaction(existing)) {
        throw new Error('借贷及还款流水请在借贷账本详情中操作，禁止直接编辑');
      }
      if (existing.type === 'adjustment') {
        throw new Error('余额校准记录不支持直接编辑，如需调整请重新校准或删除');
      }

      const nextType = patch.type ?? (existing.type as 'expense' | 'income' | 'transfer' | 'refund');
      const nextAmount = patch.amountCents ?? existing.amountCents;
      const nextDate = patch.date ?? existing.date;
      const nextAccountId = patch.accountId ?? existing.accountId;
      const nextToAccountId =
        nextType === 'transfer'
          ? (patch.toAccountId !== undefined ? patch.toAccountId : existing.toAccountId)
          : null;
      const nextCategoryId =
        nextType === 'transfer'
          ? undefined
          : (patch.categoryId !== undefined ? patch.categoryId : existing.categoryId);

      if (
        nextType !== existing.type ||
        nextAmount !== existing.amountCents ||
        nextCategoryId !== existing.categoryId
      ) {
        const isReimbursedExpense = existing.reimburseStatus === 'reimbursed';
        const linkedReimburseOwner = isReimbursedExpense
          ? null
          : await targetDb.transactions.filter((t) => t.id !== id && t.reimburseTxId === id).first();
        if (isReimbursedExpense || linkedReimburseOwner) {
          throw new Error('该流水关联了已完成的报销记录，修改金额、类型或分类前请先在报销管理中撤销到账');
        }
      }

      await validateOrdinaryTransaction(
        targetDb,
        nextType,
        nextAmount,
        nextDate,
        nextAccountId,
        nextToAccountId,
        nextCategoryId
      );

      const stillReimbursable =
        nextType === 'expense' &&
        (nextCategoryId === 'cat_s_other_reimburse' || patch.reimburseStatus === 'pending');
      const shouldClearReimburseMeta =
        (!stillReimbursable || patch.reimburseStatus === null) &&
        (existing.reimburseStage !== undefined || existing.reimburseStatus !== undefined);

      const nextReimburseStatus = shouldClearReimburseMeta
        ? undefined
        : stillReimbursable
          ? existing.reimburseStatus === 'reimbursed'
            ? 'reimbursed'
            : (patch.reimburseStatus ?? existing.reimburseStatus ?? 'pending')
          : existing.reimburseStatus;
      const nextReimburseStage = shouldClearReimburseMeta
        ? undefined
        : stillReimbursable
          ? (patch.reimburseStage ?? existing.reimburseStage ?? 'unbilled')
          : existing.reimburseStage;

      const updated: Transaction = {
        ...existing,
        type: nextType,
        amountCents: nextAmount,
        categoryId: nextCategoryId,
        accountId: nextAccountId,
        toAccountId: nextToAccountId,
        date: nextDate,
        time: patch.time !== undefined ? patch.time : existing.time,
        merchant: patch.merchant !== undefined ? normalizeTransactionMerchant(patch.merchant) : existing.merchant,
        note: patch.note !== undefined ? patch.note.trim() : existing.note,
        tags: patch.tags !== undefined ? normalizeTransactionTags(patch.tags) : existing.tags,
        reimburseStatus: nextReimburseStatus,
        reimburseStage: nextReimburseStage,
        updatedAt: now
      };

      // 全删旧分录后重建，防止 transfer -> expense 等类型切换残留分录
      await targetDb.ledgerEntries.where('transactionId').equals(id).delete();
      const newEntries = buildLedgerEntriesForTransaction(updated);
      await targetDb.transactions.put(updated);
      if (newEntries.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(newEntries);
      }
      return updated;
    }
  );
}

/**
 * 立即真实删库并返回快照供 UI 5 秒内一键原子撤销。
 * - 禁止越权删除带 debtId 的借贷流水；
 * - 禁止直接删除已报销垫付单或报销到账退款流水；
 * - 在同一原子事务内自动解绑饮品/消耗品/装备/发票/心愿单外键，并在快照中保留引用以便撤销恢复。
 */
export async function deleteTransactionWithSnapshot(
  id: string,
  targetDb: QingJiDB = db
): Promise<TransactionSnapshot> {
  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [
      targetDb.transactions,
      targetDb.ledgerEntries,
      targetDb.drinkLogs,
      targetDb.consumables,
      targetDb.gearItems,
      targetDb.invoices,
      targetDb.wishlistItems,
      targetDb.todoItems,
      targetDb.fixedPlans
    ],
    async () => {
      const existing = await targetDb.transactions.get(id);
      if (!existing) {
        throw new Error('交易记录不存在');
      }
      if (isDebtTransaction(existing)) {
        throw new Error('借贷及还款流水请在借贷账本详情中撤销或删除');
      }

      const reimburseOwner = await targetDb.transactions
        .filter((t) => t.id !== id && t.reimburseTxId === id)
        .first();
      if (existing.reimburseStatus === 'reimbursed' || reimburseOwner) {
        throw new Error('该流水关联了已完成的报销记录，请先在报销管理中撤销到账后再删除');
      }

      const { unlinkedRefs } = await unlinkTransactionReferencesInTx(id, targetDb, now);

      const entries = await targetDb.ledgerEntries.where('transactionId').equals(id).toArray();
      await targetDb.ledgerEntries.where('transactionId').equals(id).delete();
      await targetDb.transactions.delete(id);

      return {
        transaction: existing,
        ledgerEntries: entries,
        unlinkedRefs
      };
    }
  );
}

export async function restoreTransactionSnapshot(
  snapshot: TransactionSnapshot,
  targetDb: QingJiDB = db
): Promise<void> {
  const now = Date.now();
  const txId = snapshot.transaction.id;
  await targetDb.transaction(
    'rw',
    [
      targetDb.transactions,
      targetDb.ledgerEntries,
      targetDb.drinkLogs,
      targetDb.consumables,
      targetDb.gearItems,
      targetDb.invoices,
      targetDb.wishlistItems,
      targetDb.todoItems,
      targetDb.fixedPlans
    ],
    async () => {
      await targetDb.transactions.put(snapshot.transaction);
      if (snapshot.ledgerEntries.length > 0) {
        await targetDb.ledgerEntries.bulkPut(snapshot.ledgerEntries);
      }

      const refs = snapshot.unlinkedRefs;
      if (!refs) return;

      if (refs.drinkLogIds && refs.drinkLogIds.length > 0) {
        for (const drinkId of refs.drinkLogIds) {
          const item = await targetDb.drinkLogs.get(drinkId);
          if (item && !item.linkedTransactionId) {
            await targetDb.drinkLogs.put({ ...item, linkedTransactionId: txId, updatedAt: now });
          }
        }
      }

      if (refs.consumableIds && refs.consumableIds.length > 0) {
        for (const consId of refs.consumableIds) {
          const item = await targetDb.consumables.get(consId);
          if (item && !item.transactionId) {
            await targetDb.consumables.put({ ...item, transactionId: txId, updatedAt: now });
          }
        }
      }

      const gearIds = new Set<string>([
        ...(refs.gearPurchaseIds ?? []),
        ...(refs.gearResaleIds ?? []),
        ...(refs.gearExtraCostRefs ?? []).map((r) => r.gearId)
      ]);
      if (gearIds.size > 0) {
        const purchaseSet = new Set(refs.gearPurchaseIds ?? []);
        const resaleSet = new Set(refs.gearResaleIds ?? []);
        const extraMap = new Map<string, Set<string>>();
        for (const r of refs.gearExtraCostRefs ?? []) {
          const set = extraMap.get(r.gearId) ?? new Set<string>();
          set.add(r.extraCostId);
          extraMap.set(r.gearId, set);
        }
        for (const gearId of gearIds) {
          const item = await targetDb.gearItems.get(gearId);
          if (!item) continue;
          const extraSet = extraMap.get(gearId);
          await targetDb.gearItems.put({
            ...item,
            transactionId: purchaseSet.has(gearId) && !item.transactionId ? txId : item.transactionId,
            resaleTransactionId: resaleSet.has(gearId) && !item.resaleTransactionId ? txId : item.resaleTransactionId,
            extraCosts: extraSet
              ? item.extraCosts.map((ec) =>
                  extraSet.has(ec.id) && !ec.transactionId ? { ...ec, transactionId: txId } : ec
                )
              : item.extraCosts,
            updatedAt: now
          });
        }
      }

      if (refs.invoiceIds && refs.invoiceIds.length > 0) {
        for (const invId of refs.invoiceIds) {
          const item = await targetDb.invoices.get(invId);
          if (item && !item.transactionId) {
            await targetDb.invoices.put({ ...item, transactionId: txId, updatedAt: now });
          }
        }
      }

      if (refs.wishlistIds && refs.wishlistIds.length > 0) {
        for (const wishId of refs.wishlistIds) {
          const item = await targetDb.wishlistItems.get(wishId);
          if (item && !item.linkedTransactionId) {
            await targetDb.wishlistItems.put({ ...item, linkedTransactionId: txId, updatedAt: now });
          }
        }
      }

      if (refs.todoIds && refs.todoIds.length > 0) {
        for (const todoId of refs.todoIds) {
          const item = await targetDb.todoItems.get(todoId);
          if (item && !item.linkedTransactionId) {
            await targetDb.todoItems.put({ ...item, linkedTransactionId: txId, updatedAt: now });
          }
        }
      }

      if (refs.fixedPlanRefs && refs.fixedPlanRefs.length > 0) {
        for (const fpRef of refs.fixedPlanRefs) {
          const plan = await targetDb.fixedPlans.get(fpRef.planId);
          if (plan && !plan.lastRecordedTxId) {
            await targetDb.fixedPlans.put({
              ...plan,
              lastRecordedPeriod: fpRef.lastRecordedPeriod,
              lastRecordedAt: fpRef.lastRecordedAt,
              lastRecordedTxId: txId,
              updatedAt: now
            });
          }
        }
      }
    }
  );
}

export interface BatchUpdateTransactionPatch {
  categoryId?: string;
  /** undefined 表示不改动商户；空字符串 '' 表示清空商户；非空字符串经商户别名归一化后覆盖 */
  merchant?: string;
  /** 向已有 tags 追加去重，不覆盖原有标签 */
  addTags?: string[];
}

export interface BatchUpdateResult {
  updatedCount: number;
  skippedCount: number;
}

export interface BatchDeleteResult {
  deletedCount: number;
  skippedCount: number;
  unlinkedCount: number;
}

/**
 * 批量更新筛选后的交易：单次原子事务执行，自动跳过余额校准（adjustment）、借贷流水与方向不匹配的分类修改。
 */
export async function batchUpdateTransactions(
  txIds: string[],
  patch: BatchUpdateTransactionPatch,
  targetDb: QingJiDB = db
): Promise<BatchUpdateResult> {
  const uniqueIds = Array.from(new Set(txIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { updatedCount: 0, skippedCount: 0 };
  }

  const hasCategory = patch.categoryId !== undefined;
  const hasMerchant = patch.merchant !== undefined;
  const hasTags = Boolean(patch.addTags && patch.addTags.length > 0);
  if (!hasCategory && !hasMerchant && !hasTags) {
    return { updatedCount: 0, skippedCount: uniqueIds.length };
  }

  const aliasRules = hasMerchant ? await getMerchantAliasRules(targetDb) : [];
  const normalizedMerchant = hasMerchant
    ? patch.merchant!.trim() === ''
      ? undefined
      : normalizeTransactionMerchant(normalizeMerchantName(patch.merchant!, aliasRules) ?? patch.merchant!)
    : undefined;
  const now = Date.now();

  return targetDb.transaction(
    'rw',
    [targetDb.categories, targetDb.transactions],
    async () => {
      const targetCategory = hasCategory ? await targetDb.categories.get(patch.categoryId!) : undefined;
      if (hasCategory && !targetCategory) {
        throw new Error('目标分类不存在');
      }

      const reimburseRefundIdSet = new Set<string>();
      if (hasCategory) {
        const allTxs = await targetDb.transactions.toArray();
        for (const t of allTxs) {
          if (t.reimburseTxId) {
            reimburseRefundIdSet.add(t.reimburseTxId);
          }
        }
      }

      let updatedCount = 0;
      let skippedCount = 0;
      const toPut: Transaction[] = [];

      for (const id of uniqueIds) {
        const existing = await targetDb.transactions.get(id);
        if (!existing) {
          skippedCount += 1;
          continue;
        }
        if (existing.type === 'adjustment' || isDebtTransaction(existing)) {
          skippedCount += 1;
          continue;
        }
        if (hasCategory && targetCategory) {
          if (existing.reimburseStatus === 'reimbursed' || reimburseRefundIdSet.has(existing.id)) {
            skippedCount += 1;
            continue;
          }
          if (existing.type === 'transfer') {
            skippedCount += 1;
            continue;
          }
          if ((existing.type === 'expense' || existing.type === 'refund') && targetCategory.type !== 'expense') {
            skippedCount += 1;
            continue;
          }
          if (existing.type === 'income' && targetCategory.type !== 'income') {
            skippedCount += 1;
            continue;
          }
        }

        const nextCategoryId = hasCategory ? targetCategory!.id : existing.categoryId;
        const stillReimbursable = existing.type === 'expense' && nextCategoryId === 'cat_s_other_reimburse';
        const shouldClearReimburseMeta =
          hasCategory &&
          !stillReimbursable &&
          (existing.reimburseStage !== undefined || existing.reimburseStatus !== undefined);

        const nextTags = hasTags
          ? normalizeTransactionTags([...(existing.tags ?? []), ...(patch.addTags ?? [])])
          : existing.tags;

        toPut.push({
          ...existing,
          categoryId: nextCategoryId,
          merchant: hasMerchant ? normalizedMerchant : existing.merchant,
          tags: nextTags,
          ...(shouldClearReimburseMeta ? { reimburseStage: undefined, reimburseStatus: undefined } : {}),
          updatedAt: now
        });
        updatedCount += 1;
      }

      if (toPut.length > 0) {
        await targetDb.transactions.bulkPut(toPut);
      }

      return { updatedCount, skippedCount };
    }
  );
}

/**
 * 批量删除筛选后的交易：单次原子事务执行，复用外键解绑逻辑，自动跳过借贷流水与已完成报销关联流水而不中断整批操作。
 */
export async function batchDeleteTransactions(
  txIds: string[],
  targetDb: QingJiDB = db
): Promise<BatchDeleteResult> {
  const uniqueIds = Array.from(new Set(txIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { deletedCount: 0, skippedCount: 0, unlinkedCount: 0 };
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [
      targetDb.transactions,
      targetDb.ledgerEntries,
      targetDb.drinkLogs,
      targetDb.consumables,
      targetDb.gearItems,
      targetDb.invoices,
      targetDb.wishlistItems,
      targetDb.todoItems,
      targetDb.fixedPlans
    ],
    async () => {
      const allTxs = await targetDb.transactions.toArray();
      const reimburseRefundIdSet = new Set<string>();
      for (const tx of allTxs) {
        if (tx.reimburseTxId) {
          reimburseRefundIdSet.add(tx.reimburseTxId);
        }
      }

      let deletedCount = 0;
      let skippedCount = 0;
      let unlinkedCount = 0;

      for (const id of uniqueIds) {
        const existing = await targetDb.transactions.get(id);
        if (!existing) {
          skippedCount += 1;
          continue;
        }
        if (existing.type === 'adjustment' || isDebtTransaction(existing)) {
          skippedCount += 1;
          continue;
        }
        if (existing.reimburseStatus === 'reimbursed' || reimburseRefundIdSet.has(id)) {
          skippedCount += 1;
          continue;
        }

        const { unlinkedCount: curUnlinked } = await unlinkTransactionReferencesInTx(id, targetDb, now);
        unlinkedCount += curUnlinked;
        await targetDb.ledgerEntries.where('transactionId').equals(id).delete();
        await targetDb.transactions.delete(id);
        deletedCount += 1;
      }

      return { deletedCount, skippedCount, unlinkedCount };
    }
  );
}

/**
 * 核心不变量：任意账户当前余额 = initialBalanceCents + Σ(ledgerEntries.deltaCents)
 */
export function computeAccountBalances(
  accounts: Account[],
  ledgerEntries: LedgerEntry[]
): Map<string, number> {
  const map = new Map<string, number>();
  for (const acc of accounts) {
    map.set(acc.id, acc.initialBalanceCents);
  }
  for (const entry of ledgerEntries) {
    const prev = map.get(entry.accountId);
    if (prev !== undefined) {
      map.set(entry.accountId, prev + entry.deltaCents);
    }
  }
  return map;
}

export async function getAccountCurrentBalance(
  accountId: string,
  targetDb: QingJiDB = db
): Promise<number> {
  const account = await targetDb.accounts.get(accountId);
  if (!account) {
    throw new Error('账户不存在');
  }
  const entries = await targetDb.ledgerEntries.where('accountId').equals(accountId).toArray();
  return entries.reduce((sum, item) => sum + item.deltaCents, account.initialBalanceCents);
}

/**
 * 余额校准：不修改历史交易，生成正式的 adjustment 流水（amountCents 恒为非负，方向看 deltaCents）。
 * 差额为 0 时直接返回 null，不产生无意义流水。
 */
export async function calibrateAccountBalance(
  accountId: string,
  targetBalanceCents: number,
  date: string,
  note = '余额校准',
  targetDb: QingJiDB = db
): Promise<Transaction | null> {
  if (!isValidDateString(date)) {
    throw new Error(`日期格式无效: ${date}`);
  }
  if (!Number.isSafeInteger(targetBalanceCents) || Math.abs(targetBalanceCents) > MAX_AMOUNT_CENTS) {
    throw new Error('目标余额超出安全范围');
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const account = await targetDb.accounts.get(accountId);
      if (!account) {
        throw new Error('账户不存在');
      }
      const entries = await targetDb.ledgerEntries.where('accountId').equals(accountId).toArray();
      const currentBalance = entries.reduce((sum, item) => sum + item.deltaCents, account.initialBalanceCents);
      const diff = targetBalanceCents - currentBalance;

      if (diff === 0) {
        return null;
      }

      const tx: Transaction = {
        id: generateId('tx'),
        type: 'adjustment',
        amountCents: Math.abs(diff),
        accountId,
        toAccountId: null,
        date,
        note: note.trim() || '余额校准',
        source: 'system',
        createdAt: now,
        updatedAt: now
      };

      const ledger = buildLedgerEntriesForTransaction(tx, diff);
      await targetDb.transactions.add(tx);
      await targetDb.ledgerEntries.bulkAdd(ledger);
      return tx;
    }
  );
}

/** 获取指定账户最近一次余额校准的日期（用于导入/补录旧账时提示） */
export async function getLatestAdjustmentDate(
  accountId: string,
  targetDb: QingJiDB = db
): Promise<string | null> {
  const txs = await targetDb.transactions.where('accountId').equals(accountId).toArray();
  let latest: string | null = null;
  for (const tx of txs) {
    if (tx.type === 'adjustment') {
      if (!latest || tx.date > latest) {
        latest = tx.date;
      }
    }
  }
  return latest;
}
