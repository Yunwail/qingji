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

export interface SettleReimbursementsBatchInput {
  expenseTxIds: string[];
  amountCents: number;
  accountId: string;
  date: string;
  note?: string;
}

/**
 * 多笔待报销垫付单合并核销（财务处一次打款核销多笔）：
 * 原子生成 1 条合并 refund 流水，所有选中垫付单共享同一 reimburseTxId 并批量更新关联发票状态为已报销。
 */
export async function settleReimbursementsBatch(
  input: SettleReimbursementsBatchInput,
  targetDb: QingJiDB = db
): Promise<{ expenses: Transaction[]; refundTx: Transaction }> {
  const uniqueIds = Array.from(new Set(input.expenseTxIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw new Error('请至少选择一笔待报销记录');
  }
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
      const acc = await targetDb.accounts.get(input.accountId);
      if (!acc) {
        throw new Error('所选收款账户不存在');
      }

      const expenses: Transaction[] = [];
      for (const id of uniqueIds) {
        const exp = await targetDb.transactions.get(id);
        if (!exp || !isReimbursableExpense(exp)) {
          throw new Error('存在无效的待报销记录');
        }
        if (exp.reimburseStatus === 'reimbursed') {
          throw new Error('所选记录中包含已完成报销的订单，请刷新后重试');
        }
        expenses.push(exp);
      }

      const defaultNote =
        expenses.length === 1
          ? `报销到账 · ${expenses[0].note || '待报销'}`
          : `合并报销到账（${expenses.length}笔）`;

      const refundTx: Transaction = {
        id: generateId('tx'),
        type: 'refund',
        amountCents: input.amountCents,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: input.accountId,
        toAccountId: null,
        date: input.date,
        note: input.note?.trim() || defaultNote,
        source: 'manual',
        createdAt: now,
        updatedAt: now
      };

      const entries = buildLedgerEntriesForTransaction(refundTx);
      const updatedExpenses: Transaction[] = expenses.map((exp) => ({
        ...exp,
        reimburseStatus: 'reimbursed',
        reimburseTxId: refundTx.id,
        updatedAt: now
      }));

      await targetDb.transactions.add(refundTx);
      if (entries.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(entries);
      }
      await targetDb.transactions.bulkPut(updatedExpenses);

      // 批量将所有关联发票状态更新为已报销
      const linkedInvoices = await targetDb.invoices
        .where('transactionId')
        .anyOf(uniqueIds)
        .toArray();
      if (linkedInvoices.length > 0) {
        await targetDb.invoices.bulkPut(
          linkedInvoices.map((inv) => ({ ...inv, status: 'reimbursed', updatedAt: now }))
        );
      }

      return { expenses: updatedExpenses, refundTx };
    }
  );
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
  const { expenses, refundTx } = await settleReimbursementsBatch(
    {
      expenseTxIds: [input.expenseTxId],
      amountCents: input.amountCents,
      accountId: input.accountId,
      date: input.date,
      note: input.note
    },
    targetDb
  );
  return { expense: expenses[0], refundTx };
}

/** 统计指向同一笔合并报销回款流水的垫付单数量 */
export async function countLinkedReimburseBatch(
  reimburseTxId: string,
  targetDb: QingJiDB = db
): Promise<number> {
  if (!reimburseTxId) return 0;
  return targetDb.transactions.filter((t) => t.reimburseTxId === reimburseTxId).count();
}

/**
 * 撤销已报销状态：
 * - 若为多笔合并核销（共享同一 reimburseTxId），整批恢复为 pending 并删除共享到账流水；
 * - 关联发票仅在 status === 'reimbursed' 时按所属垫付单的 reimburseStage 回退为 'submitted' 或 'unused'。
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

    const sharedRefundId = expense.reimburseTxId;
    let batchExpenses: Transaction[] = [expense];

    if (sharedRefundId) {
      const linked = await targetDb.transactions
        .filter((t) => t.reimburseTxId === sharedRefundId)
        .toArray();
      if (linked.length > 0) {
        batchExpenses = linked;
      }
      await targetDb.ledgerEntries.where('transactionId').equals(sharedRefundId).delete();
      await targetDb.transactions.delete(sharedRefundId);
    }

    const revertedList: Transaction[] = batchExpenses.map((exp) => ({
      ...exp,
      reimburseStatus: 'pending',
      reimburseTxId: undefined,
      updatedAt: now
    }));
    await targetDb.transactions.bulkPut(revertedList);

    // 按每笔垫付单原有进度恢复关联发票状态（仅回退 status === 'reimbursed' 的发票）
    for (const exp of revertedList) {
      const linkedInvoices = await targetDb.invoices.where('transactionId').equals(exp.id).toArray();
      const targetInvStatus = exp.reimburseStage === 'submitted' ? 'submitted' : 'unused';
      const toUpdate = linkedInvoices
        .filter((inv) => inv.status === 'reimbursed')
        .map((inv) => ({ ...inv, status: targetInvStatus as 'submitted' | 'unused', updatedAt: now }));
      if (toUpdate.length > 0) {
        await targetDb.invoices.bulkPut(toUpdate);
      }
    }

    return revertedList.find((t) => t.id === expense.id) ?? revertedList[0];
  });
}
