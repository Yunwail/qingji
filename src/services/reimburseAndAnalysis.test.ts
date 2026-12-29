import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import { createTransaction, getAccountCurrentBalance } from './ledgerService';
import {
  getReimburseStage,
  isPendingReimbursement,
  REIMBURSE_CATEGORY_ID,
  settleReimbursement,
  undoReimbursement,
  updateReimbursementStage
} from './reimburseService';
import { computePeriodSummary } from './statsService';
import { buildFinancialContextSummary, generateLocalFinancialAnalysis } from './aiAnalysisService';

let testDb: QingJiDB;
let seq = 0;

describe('Reimbursement lifecycle & AI financial analysis context', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiReimburseTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('tracks pending reimbursements, offsets expense cleanly upon settlement without inflating income, and supports undo', async () => {
    const exp = await createTransaction(
      {
        type: 'expense',
        amountCents: 6800,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_wechat',
        date: '2026-12-25',
        note: '实验室打车垫付'
      },
      testDb
    );

    expect(isPendingReimbursement(exp)).toBe(true);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(-6800);

    // 报销款打到银行卡，原子生成 refund 冲减待报销净支出，绝不虚增日常收入
    const { expense: settled, refundTx } = await settleReimbursement(
      {
        expenseTxId: exp.id,
        amountCents: 6800,
        accountId: 'acc_bank',
        date: '2026-12-28'
      },
      testDb
    );

    expect(settled.reimburseStatus).toBe('reimbursed');
    expect(settled.reimburseTxId).toBe(refundTx.id);
    expect(isPendingReimbursement(settled)).toBe(false);
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(6800);

    const [txs, cats] = await Promise.all([testDb.transactions.toArray(), testDb.categories.toArray()]);
    const summary = computePeriodSummary(txs, cats);
    expect(summary.netExpenseCents).toBe(0);
    expect(summary.netIncomeCents).toBe(0);

    // 撤销报销：银行卡回滚为 0，原单恢复 pending
    const reverted = await undoReimbursement(exp.id, testDb);
    expect(reverted.reimburseStatus).toBe('pending');
    expect(reverted.reimburseTxId).toBeUndefined();
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(0);
    expect(await testDb.transactions.get(refundTx.id)).toBeUndefined();
  });

  it('builds accurate financial summary context and local diagnosis report', async () => {
    await createTransaction(
      {
        type: 'expense',
        amountCents: 15000,
        categoryId: 'cat_s_fun_dining',
        accountId: 'acc_wechat',
        date: '2026-12-20',
        note: '和朋友火锅'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 6800,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_alipay',
        date: '2026-12-25',
        note: '会议报销垫付'
      },
      testDb
    );

    const [txs, cats, budgets, debts] = await Promise.all([
      testDb.transactions.toArray(),
      testDb.categories.toArray(),
      testDb.budgets.toArray(),
      testDb.debts.toArray()
    ]);

    const snapshot = buildFinancialContextSummary({
      scope: 'month',
      month: '2026-12',
      transactions: txs,
      categories: cats,
      budgets,
      debts
    });

    expect(snapshot.metrics.netExpenseCents).toBe(21800);
    expect(snapshot.metrics.pendingReimburseCents).toBe(6800);
    expect(snapshot.contextText).toContain('吃喝玩乐');
    expect(snapshot.contextText).toContain('未报销 1 笔');

    const localReport = generateLocalFinancialAnalysis(
      { scope: 'month', month: '2026-12', transactions: txs, categories: cats, budgets, debts },
      '帮我给下个月定预算'
    );
    expect(localReport).toContain('吃喝玩乐');
    expect(localReport).toContain('未报销垫付');
    expect(localReport).toContain('下月分类预算参考');
  });

  it('supports manual reimbursement stages (unbilled / waiting_invoice / submitted)', async () => {
    const exp = await createTransaction(
      {
        type: 'expense',
        amountCents: 12000,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_alipay',
        date: '2026-12-26',
        note: '实验耗材垫付'
      },
      testDb
    );

    expect(getReimburseStage(exp)).toBe('unbilled');

    const waiting = await updateReimbursementStage(exp.id, 'waiting_invoice', testDb);
    expect(getReimburseStage(waiting)).toBe('waiting_invoice');

    const submitted = await updateReimbursementStage(exp.id, 'submitted', testDb);
    expect(getReimburseStage(submitted)).toBe('submitted');
    expect(isPendingReimbursement(submitted)).toBe(true);
  });
});
