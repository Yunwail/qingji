import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import { batchUpdateTransactions, createTransaction, getAccountCurrentBalance, updateTransaction } from './ledgerService';
import { createInvoice } from './invoiceService';
import {
  countLinkedReimburseBatch,
  getReimburseStage,
  isPendingReimbursement,
  REIMBURSE_CATEGORY_ID,
  settleReimbursement,
  settleReimbursementsBatch,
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

  it('supports batch reimbursement settlement and full batch undo with stage-aware invoice status rollback', async () => {
    const exp1 = await createTransaction(
      {
        type: 'expense',
        amountCents: 4600,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_alipay',
        date: '2026-12-20',
        reimburseStage: 'submitted',
        note: '容量瓶'
      },
      testDb
    );
    const exp2 = await createTransaction(
      {
        type: 'expense',
        amountCents: 5400,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_wechat',
        date: '2026-12-21',
        reimburseStage: 'unbilled',
        note: '离心管'
      },
      testDb
    );

    const inv1 = await createInvoice(
      {
        transactionId: exp1.id,
        title: '容量瓶发票',
        amountCents: 4600,
        issueDate: '2026-12-20',
        status: 'submitted',
        fileName: 'inv1.pdf',
        mimeType: 'application/pdf',
        fileDataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
        fileSizeBytes: 512
      },
      testDb
    );
    const inv2 = await createInvoice(
      {
        transactionId: exp2.id,
        title: '离心管发票',
        amountCents: 5400,
        issueDate: '2026-12-21',
        status: 'unused',
        fileName: 'inv2.pdf',
        mimeType: 'application/pdf',
        fileDataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
        fileSizeBytes: 512
      },
      testDb
    );

    // 合并核销 2 笔垫付单 -> 仅生成 1 条合并 refund 流水，发票全变 reimbursed
    const { expenses, refundTx } = await settleReimbursementsBatch(
      {
        expenseTxIds: [exp1.id, exp2.id],
        amountCents: 10000,
        accountId: 'acc_bank',
        date: '2026-12-29'
      },
      testDb
    );

    expect(expenses).toHaveLength(2);
    expect(expenses.every((e) => e.reimburseStatus === 'reimbursed' && e.reimburseTxId === refundTx.id)).toBe(true);
    expect(await countLinkedReimburseBatch(refundTx.id, testDb)).toBe(2);
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(10000);
    expect((await testDb.invoices.get(inv1.id))?.status).toBe('reimbursed');
    expect((await testDb.invoices.get(inv2.id))?.status).toBe('reimbursed');

    // 对其中任意一笔执行撤销 -> 共享合并回款流水删除，两笔均恢复 pending，发票按原阶段恢复
    await undoReimbursement(exp2.id, testDb);
    expect(await testDb.transactions.get(refundTx.id)).toBeUndefined();
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(0);
    expect((await testDb.transactions.get(exp1.id))?.reimburseStatus).toBe('pending');
    expect((await testDb.transactions.get(exp1.id))?.reimburseTxId).toBeUndefined();
    expect((await testDb.transactions.get(exp2.id))?.reimburseStatus).toBe('pending');
    expect((await testDb.transactions.get(exp2.id))?.reimburseTxId).toBeUndefined();
    expect((await testDb.invoices.get(inv1.id))?.status).toBe('submitted');
    expect((await testDb.invoices.get(inv2.id))?.status).toBe('unused');
  });

  it('prevents reimbursement status islands on single & batch category changes', async () => {
    const settledExp = await createTransaction(
      {
        type: 'expense',
        amountCents: 5000,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_alipay',
        date: '2026-12-22',
        note: '已报销试剂'
      },
      testDb
    );
    const { refundTx } = await settleReimbursement(
      {
        expenseTxId: settledExp.id,
        amountCents: 5000,
        accountId: 'acc_bank',
        date: '2026-12-24'
      },
      testDb
    );

    const pendingExp = await createTransaction(
      {
        type: 'expense',
        amountCents: 3000,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_wechat',
        date: '2026-12-25',
        reimburseStage: 'submitted',
        note: '误标待报销的午饭'
      },
      testDb
    );

    // 1. 单笔编辑：已报销垫付单与报销退款流水禁止改分类
    await expect(
      updateTransaction(settledExp.id, { categoryId: 'cat_s_daily_meals' }, testDb)
    ).rejects.toThrow(/报销/);
    await expect(
      updateTransaction(refundTx.id, { categoryId: 'cat_s_daily_meals' }, testDb)
    ).rejects.toThrow(/报销/);

    // 2. 单笔编辑：未报销待报销单改到普通分类后自动清空 reimburseStage / reimburseStatus
    const movedSingle = await updateTransaction(
      pendingExp.id,
      { categoryId: 'cat_s_daily_meals' },
      testDb
    );
    expect(movedSingle.categoryId).toBe('cat_s_daily_meals');
    expect(movedSingle.reimburseStage).toBeUndefined();
    expect(movedSingle.reimburseStatus).toBeUndefined();

    // 3. 批量编辑：改分类自动跳过已报销垫付单和报销退款流水，未报销待报销单改离后清空 stage
    const pendingExp2 = await createTransaction(
      {
        type: 'expense',
        amountCents: 2000,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_wechat',
        date: '2026-12-26',
        reimburseStage: 'submitted',
        note: '另一笔误标待报销'
      },
      testDb
    );
    const batchRes = await batchUpdateTransactions(
      [settledExp.id, refundTx.id, pendingExp2.id],
      { categoryId: 'cat_s_daily_meals' },
      testDb
    );
    expect(batchRes).toEqual({ updatedCount: 1, skippedCount: 2 });
    expect((await testDb.transactions.get(settledExp.id))?.categoryId).toBe(REIMBURSE_CATEGORY_ID);
    expect((await testDb.transactions.get(refundTx.id))?.categoryId).toBe(REIMBURSE_CATEGORY_ID);
    const movedBatch = (await testDb.transactions.get(pendingExp2.id))!;
    expect(movedBatch.categoryId).toBe('cat_s_daily_meals');
    expect(movedBatch.reimburseStage).toBeUndefined();
  });
});
