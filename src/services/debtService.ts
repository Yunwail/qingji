import { db, type QingJiDB } from '../db/database';
import {
  SYSTEM_CATEGORY_IDS,
  type Debt,
  type DebtDirection,
  type DebtRepayment,
  type Transaction
} from '../types';
import { isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { buildLedgerEntriesForTransaction, generateId } from './ledgerService';

export interface CreateDebtInput {
  direction: DebtDirection;
  person: string;
  principalCents: number;
  date: string;
  dueDate?: string;
  /** true 时同步变动账户余额；false 时不生成账户资金流水（accountId = null） */
  syncAccount: boolean;
  accountId?: string | null;
  note?: string;
}

export interface AddDebtRepaymentInput {
  debtId: string;
  principalCents: number;
  interestCents?: number;
  date: string;
  syncAccount: boolean;
  accountId?: string | null;
  note?: string;
}

async function recomputeDebtTotals(debtId: string, targetDb: QingJiDB): Promise<Debt> {
  const debt = await targetDb.debts.get(debtId);
  if (!debt) {
    throw new Error('借贷记录不存在');
  }
  const repayments = await targetDb.debtRepayments.where('debtId').equals(debtId).toArray();
  const settledPrincipalCents = repayments.reduce((sum, r) => sum + r.principalCents, 0);
  const settledInterestCents = repayments.reduce((sum, r) => sum + r.interestCents, 0);
  const status = settledPrincipalCents >= debt.principalCents ? 'settled' : 'active';

  const updated: Debt = {
    ...debt,
    settledPrincipalCents,
    settledInterestCents,
    status,
    updatedAt: Date.now()
  };
  await targetDb.debts.put(updated);
  return updated;
}

export async function createDebt(
  input: CreateDebtInput,
  targetDb: QingJiDB = db
): Promise<Debt> {
  const person = input.person.trim();
  if (!person) {
    throw new Error('请填写借贷对方姓名');
  }
  if (!Number.isSafeInteger(input.principalCents) || input.principalCents <= 0 || input.principalCents > MAX_AMOUNT_CENTS) {
    throw new Error('借贷本金必须大于 0');
  }
  if (!isValidDateString(input.date)) {
    throw new Error(`发生日期格式无效: ${input.date}`);
  }
  if (input.dueDate && !isValidDateString(input.dueDate)) {
    throw new Error(`约定还款日期格式无效: ${input.dueDate}`);
  }
  if (input.dueDate && input.dueDate < input.date) {
    throw new Error('约定还款日期不能早于发生日期');
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.debts, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const accountId = input.syncAccount ? (input.accountId ?? null) : null;
      if (input.syncAccount) {
        if (!accountId) {
          throw new Error('勾选同步账户时必须选择对应账户');
        }
        const acc = await targetDb.accounts.get(accountId);
        if (!acc) {
          throw new Error('所选账户不存在');
        }
      }

      const debtId = generateId('debt');
      let transactionId: string | null = null;

      if (accountId) {
        const tx: Transaction = {
          id: generateId('tx'),
          type: input.direction, // 'lend' | 'borrow'
          amountCents: input.principalCents,
          principalCents: input.principalCents,
          interestCents: 0,
          accountId,
          toAccountId: null,
          date: input.date,
          note: `${input.direction === 'lend' ? '借出给' : '向'}${person}${input.direction === 'borrow' ? '借入' : ''}${input.note ? ` · ${input.note.trim()}` : ''}`,
          source: 'debt',
          debtId,
          createdAt: now,
          updatedAt: now
        };
        const entries = buildLedgerEntriesForTransaction(tx);
        await targetDb.transactions.add(tx);
        await targetDb.ledgerEntries.bulkAdd(entries);
        transactionId = tx.id;
      }

      const debt: Debt = {
        id: debtId,
        direction: input.direction,
        person,
        principalCents: input.principalCents,
        settledPrincipalCents: 0,
        settledInterestCents: 0,
        date: input.date,
        dueDate: input.dueDate || undefined,
        status: 'active',
        accountId,
        transactionId,
        note: (input.note ?? '').trim(),
        createdAt: now,
        updatedAt: now
      };

      await targetDb.debts.add(debt);
      return debt;
    }
  );
}

/**
 * 登记部分还款或结清（支持纯还息 principalCents = 0）：
 * - 本金冲减应收/应付，不计日常收支与预算
 * - 利息自动绑定系统分类「借出利息 / 借入利息」，使统计报表与分类下钻 100% 闭合
 * - 每次还款独立决定是否同步账户余额以及入账/出账账户
 */
export async function addDebtRepayment(
  input: AddDebtRepaymentInput,
  targetDb: QingJiDB = db
): Promise<{ debt: Debt; repayment: DebtRepayment; transaction: Transaction }> {
  const principalCents = input.principalCents;
  const interestCents = input.interestCents ?? 0;

  if (!Number.isSafeInteger(principalCents) || principalCents < 0) {
    throw new Error('归还本金不能为负数');
  }
  if (!Number.isSafeInteger(interestCents) || interestCents < 0) {
    throw new Error('利息金额不能为负数');
  }
  const totalCents = principalCents + interestCents;
  if (totalCents <= 0 || totalCents > MAX_AMOUNT_CENTS) {
    throw new Error('本金与利息之和必须大于 0');
  }
  if (!isValidDateString(input.date)) {
    throw new Error(`还款日期格式无效: ${input.date}`);
  }

  const now = Date.now();
  return targetDb.transaction(
    'rw',
    [targetDb.accounts, targetDb.debts, targetDb.debtRepayments, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const debt = await targetDb.debts.get(input.debtId);
      if (!debt) {
        throw new Error('借贷记录不存在');
      }
      if (input.date < debt.date) {
        throw new Error('还款日期不能早于借贷发生日期');
      }

      const existingRepayments = await targetDb.debtRepayments.where('debtId').equals(debt.id).toArray();
      const alreadySettledPrincipal = existingRepayments.reduce((sum, r) => sum + r.principalCents, 0);
      const remainingPrincipal = debt.principalCents - alreadySettledPrincipal;

      if (principalCents > remainingPrincipal) {
        throw new Error('本次归还本金超过剩余未结清本金');
      }

      const accountId = input.syncAccount ? (input.accountId ?? null) : null;
      if (input.syncAccount) {
        if (!accountId) {
          throw new Error('勾选同步账户时必须选择账户');
        }
        const acc = await targetDb.accounts.get(accountId);
        if (!acc) {
          throw new Error('所选账户不存在');
        }
      }

      const txType = debt.direction === 'lend' ? 'repay_in' : 'repay_out';
      const interestCategoryId =
        interestCents > 0
          ? debt.direction === 'lend'
            ? SYSTEM_CATEGORY_IDS.DEBT_INTEREST_INCOME
            : SYSTEM_CATEGORY_IDS.DEBT_INTEREST_EXPENSE
          : undefined;

      const label = debt.direction === 'lend' ? `收回 ${debt.person} 借款` : `归还 ${debt.person} 借款`;
      const txNote = input.note?.trim() ? `${label} · ${input.note.trim()}` : label;

      const tx: Transaction = {
        id: generateId('tx'),
        type: txType,
        amountCents: totalCents,
        principalCents,
        interestCents,
        categoryId: interestCategoryId,
        accountId,
        toAccountId: null,
        date: input.date,
        note: txNote,
        source: 'debt',
        debtId: debt.id,
        createdAt: now,
        updatedAt: now
      };

      const entries = buildLedgerEntriesForTransaction(tx);
      await targetDb.transactions.add(tx);
      if (entries.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(entries);
      }

      const repayment: DebtRepayment = {
        id: generateId('rep'),
        debtId: debt.id,
        principalCents,
        interestCents,
        date: input.date,
        accountId,
        transactionId: tx.id,
        note: (input.note ?? '').trim(),
        createdAt: now
      };

      await targetDb.debtRepayments.add(repayment);
      const updatedDebt = await recomputeDebtTotals(debt.id, targetDb);

      return { debt: updatedDebt, repayment, transaction: tx };
    }
  );
}

export interface UpdateDebtPatch {
  person?: string;
  dueDate?: string | null;
  note?: string;
}

/** 更新借贷元信息（对方姓名、约定还款日期、备注），不改动已有本金与流水 */
export async function updateDebt(
  debtId: string,
  patch: UpdateDebtPatch,
  targetDb: QingJiDB = db
): Promise<Debt> {
  const existing = await targetDb.debts.get(debtId);
  if (!existing) {
    throw new Error('借贷记录不存在');
  }

  const nextPerson = patch.person !== undefined ? patch.person.trim() : existing.person;
  if (!nextPerson) {
    throw new Error('请填写借贷对方姓名');
  }

  let nextDueDate = existing.dueDate;
  if (patch.dueDate !== undefined) {
    const cleaned = patch.dueDate ? patch.dueDate.trim() : '';
    if (!cleaned) {
      nextDueDate = undefined;
    } else {
      if (!isValidDateString(cleaned)) {
        throw new Error(`约定还款日期格式无效: ${cleaned}`);
      }
      if (cleaned < existing.date) {
        throw new Error('约定还款日期不能早于发生日期');
      }
      nextDueDate = cleaned;
    }
  }

  const updated: Debt = {
    ...existing,
    person: nextPerson,
    dueDate: nextDueDate,
    note: patch.note !== undefined ? patch.note.trim() : existing.note,
    updatedAt: Date.now()
  };
  await targetDb.debts.put(updated);
  return updated;
}

/** 撤销单笔还款：原子回滚关联 Transaction 与 LedgerEntry，重算本息并在未结清时退回 active */
export async function deleteDebtRepayment(
  repaymentId: string,
  targetDb: QingJiDB = db
): Promise<Debt> {
  return targetDb.transaction(
    'rw',
    [targetDb.debts, targetDb.debtRepayments, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const rep = await targetDb.debtRepayments.get(repaymentId);
      if (!rep) {
        throw new Error('还款记录不存在');
      }

      await targetDb.ledgerEntries.where('transactionId').equals(rep.transactionId).delete();
      await targetDb.transactions.delete(rep.transactionId);
      await targetDb.debtRepayments.delete(repaymentId);

      return recomputeDebtTotals(rep.debtId, targetDb);
    }
  );
}

/**
 * 删除借贷记录：
 * - 若已有还款记录且 cascadeRepayments 未显式开启，拒绝删除防止误操作
 * - 若开启 cascadeRepayments，原子回滚建账流水及全部还款流水
 */
export async function deleteDebt(
  debtId: string,
  options: { cascadeRepayments?: boolean } = {},
  targetDb: QingJiDB = db
): Promise<void> {
  await targetDb.transaction(
    'rw',
    [targetDb.debts, targetDb.debtRepayments, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const debt = await targetDb.debts.get(debtId);
      if (!debt) {
        throw new Error('借贷记录不存在');
      }

      const repayments = await targetDb.debtRepayments.where('debtId').equals(debtId).toArray();
      if (repayments.length > 0 && !options.cascadeRepayments) {
        throw new Error('该借贷已有还款记录，请先撤销还款或确认连同所有还款流水一并回滚删除');
      }

      const txIds = new Set<string>();
      if (debt.transactionId) {
        txIds.add(debt.transactionId);
      }
      for (const rep of repayments) {
        txIds.add(rep.transactionId);
      }

      // 补充清理所有带 debtId 的关联交易
      const relatedTxs = await targetDb.transactions.where('debtId').equals(debtId).toArray();
      for (const tx of relatedTxs) {
        txIds.add(tx.id);
      }

      for (const txId of txIds) {
        await targetDb.ledgerEntries.where('transactionId').equals(txId).delete();
        await targetDb.transactions.delete(txId);
      }

      await targetDb.debtRepayments.where('debtId').equals(debtId).delete();
      await targetDb.debts.delete(debtId);
    }
  );
}
