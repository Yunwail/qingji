import { db, type QingJiDB } from '../db/database';
import type {
  Account,
  LedgerEntry,
  ReimburseStage,
  Transaction,
  TransactionSnapshot,
  TransactionSource,
  TransactionType
} from '../types';
import { isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';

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
  reimburseStage?: ReimburseStage;
  source?: TransactionSource;
  importBatchId?: string;
  externalTradeNo?: string;
  importHash?: string;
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
        reimburseStage: input.reimburseStage,
        source: input.source ?? 'manual',
        importBatchId: input.importBatchId,
        externalTradeNo: input.externalTradeNo || undefined,
        importHash: input.importHash,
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
 * 更新普通交易：禁止越权修改借贷/校准交易；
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
      if (existing.debtId || existing.type === 'lend' || existing.type === 'borrow' || existing.type === 'repay_in' || existing.type === 'repay_out') {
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

      await validateOrdinaryTransaction(
        targetDb,
        nextType,
        nextAmount,
        nextDate,
        nextAccountId,
        nextToAccountId,
        nextCategoryId
      );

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
 * 禁止越权删除带 debtId 的借贷流水。
 */
export async function deleteTransactionWithSnapshot(
  id: string,
  targetDb: QingJiDB = db
): Promise<TransactionSnapshot> {
  return targetDb.transaction('rw', [targetDb.transactions, targetDb.ledgerEntries], async () => {
    const existing = await targetDb.transactions.get(id);
    if (!existing) {
      throw new Error('交易记录不存在');
    }
    if (existing.debtId || existing.type === 'lend' || existing.type === 'borrow' || existing.type === 'repay_in' || existing.type === 'repay_out') {
      throw new Error('借贷及还款流水请在借贷账本详情中撤销或删除');
    }

    const entries = await targetDb.ledgerEntries.where('transactionId').equals(id).toArray();
    await targetDb.ledgerEntries.where('transactionId').equals(id).delete();
    await targetDb.transactions.delete(id);

    return {
      transaction: existing,
      ledgerEntries: entries
    };
  });
}

export async function restoreTransactionSnapshot(
  snapshot: TransactionSnapshot,
  targetDb: QingJiDB = db
): Promise<void> {
  await targetDb.transaction('rw', [targetDb.transactions, targetDb.ledgerEntries], async () => {
    await targetDb.transactions.put(snapshot.transaction);
    if (snapshot.ledgerEntries.length > 0) {
      await targetDb.ledgerEntries.bulkPut(snapshot.ledgerEntries);
    }
  });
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
