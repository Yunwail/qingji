import { db, type QingJiDB } from '../db/database';
import type { ReimburseStage, Transaction } from '../types';
import { isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { buildLedgerEntriesForTransaction, generateId } from './ledgerService';

export const REIMBURSE_CATEGORY_ID = 'cat_s_other_reimburse';

export const REIMBURSE_STAGE_LABELS: Record<ReimburseStage, string> = {
  unbilled: '未开票',
  waiting_invoice: '等待开票',
  submitted: '已提交报销'
};

export const REIMBURSE_STAGES: ReimburseStage[] = ['unbilled', 'waiting_invoice', 'submitted'];

export function getReimburseStage(tx: Transaction): ReimburseStage {
  return tx.reimburseStage ?? 'unbilled';
}

export function isReimbursableExpense(tx: Transaction): boolean {
  return tx.type === 'expense' && tx.categoryId === REIMBURSE_CATEGORY_ID;
}

export function isPendingReimbursement(tx: Transaction): boolean {
  return isReimbursableExpense(tx) && tx.reimburseStatus !== 'reimbursed';
}

/**
 * 手动切换未报销垫付单的开票/报销进度（未开票 / 等待开票 / 已提交报销），
 * 并同步更新关联发票的提交状态。
 */
export async function updateReimbursementStage(
  expenseTxId: string,
  stage: ReimburseStage,
  targetDb: QingJiDB = db
): Promise<Transaction> {
  const now = Date.now();
  return targetDb.transaction('rw', [targetDb.transactions, targetDb.invoices], async () => {
    const expense = await targetDb.transactions.get(expenseTxId);
    if (!expense || !isReimbursableExpense(expense)) {
      throw new Error('待报销记录不存在');
    }
    if (expense.reimburseStatus === 'reimbursed') {
      throw new Error('该笔记录已报销到账，如需改进度请先撤销到账');
    }

    const updated: Transaction = {
      ...expense,
      reimburseStage: stage,
      updatedAt: now
    };
    await targetDb.transactions.put(updated);

    // 同步关联发票状态：已提交报销 -> submitted；未开票/等待开票 -> 若原为 submitted 则退回 unused
    const linkedInvoices = await targetDb.invoices.where('transactionId').equals(expense.id).toArray();
    for (const inv of linkedInvoices) {
      if (stage === 'submitted' && inv.status === 'unused') {
        await targetDb.invoices.put({ ...inv, status: 'submitted', updatedAt: now });
      } else if (stage !== 'submitted' && inv.status === 'submitted') {
        await targetDb.invoices.put({ ...inv, status: 'unused', updatedAt: now });
      }
    }

    return updated;
  });
}

export interface SettleReimbursementInput {
  expenseTxId: string;
  amountCents: number;
  accountId: string;
  date: string;
  note?: string;
}

/**
 * 标记单笔待报销垫付单为「已报销到账」：
 * 原子生成一条 type='refund' 且 categoryId=REIMBURSE_CATEGORY_ID 的到账流水，
 * 自动增加收款账户余额、冲减「待报销」净支出，绝不虚增日常收入。
 */
export async function settleReimbursement(
  input: SettleReimbursementInput,
  targetDb: QingJiDB = db
): Promise<{ expense: Transaction; refundTx: Transaction }> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > MAX_AMOUNT_CENTS) {
    throw new Error('报销到账金额必须大于 0');
  }
  if (!isValidDateString(input.date)) {
    throw new Error(`到账日期格式无效: ${input.date}`);
  }
  if (!input.accountId) {
    throw new Error('请选择报销收款账户');
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.transactions, targetDb.ledgerEntries, targetDb.invoices],
    async () => {
      const expense = await targetDb.transactions.get(input.expenseTxId);
      if (!expense || !isReimbursableExpense(expense)) {
        throw new Error('待报销记录不存在');
      }
      if (expense.reimburseStatus === 'reimbursed') {
        throw new Error('该笔记录已经完成报销');
      }
      const acc = await targetDb.accounts.get(input.accountId);
      if (!acc) {
        throw new Error('所选收款账户不存在');
      }

      const refundTx: Transaction = {
        id: generateId('tx'),
        type: 'refund',
        amountCents: input.amountCents,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: input.accountId,
        toAccountId: null,
        date: input.date,
        note: input.note?.trim() || `报销到账 · ${expense.note || '待报销'}`,
        source: 'manual',
        createdAt: now,
        updatedAt: now
      };

      const entries = buildLedgerEntriesForTransaction(refundTx);
      const updatedExpense: Transaction = {
        ...expense,
        reimburseStatus: 'reimbursed',
        reimburseTxId: refundTx.id,
        updatedAt: now
      };

      await targetDb.transactions.add(refundTx);
      if (entries.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(entries);
      }
      await targetDb.transactions.put(updatedExpense);

      // 同步将关联发票状态更新为已报销
      const linkedInvoices = await targetDb.invoices.where('transactionId').equals(expense.id).toArray();
      for (const inv of linkedInvoices) {
        await targetDb.invoices.put({ ...inv, status: 'reimbursed', updatedAt: now });
      }

      return { expense: updatedExpense, refundTx };
    }
  );
}

/**
 * 撤销已报销状态：原子删除关联的报销到账退款流水与资金分录，恢复原垫付单为 pending。
 */
export async function undoReimbursement(
  expenseTxId: string,
  targetDb: QingJiDB = db
): Promise<Transaction> {
  const now = Date.now();
  return targetDb.transaction('rw', [targetDb.transactions, targetDb.ledgerEntries, targetDb.invoices], async () => {
    const expense = await targetDb.transactions.get(expenseTxId);
    if (!expense || !isReimbursableExpense(expense)) {
      throw new Error('待报销记录不存在');
    }

    if (expense.reimburseTxId) {
      await targetDb.ledgerEntries.where('transactionId').equals(expense.reimburseTxId).delete();
      await targetDb.transactions.delete(expense.reimburseTxId);
    }

    const reverted: Transaction = {
      ...expense,
      reimburseStatus: 'pending',
      reimburseTxId: undefined,
      updatedAt: now
    };
    await targetDb.transactions.put(reverted);

    // 同步恢复关联发票为未报销
    const linkedInvoices = await targetDb.invoices.where('transactionId').equals(expense.id).toArray();
    for (const inv of linkedInvoices) {
      await targetDb.invoices.put({ ...inv, status: 'unused', updatedAt: now });
    }

    return reverted;
  });
}
