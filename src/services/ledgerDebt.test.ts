import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  calibrateAccountBalance,
  computeAccountBalances,
  createTransaction,
  deleteTransactionWithSnapshot,
  getAccountCurrentBalance,
  restoreTransactionSnapshot,
  updateTransaction
} from './ledgerService';
import { addDebtRepayment, createDebt, deleteDebt, deleteDebtRepayment } from './debtService';
import { computeBudgetProgress, computeNetWorthSummary, computePeriodSummary } from './statsService';
import { upsertBudget } from './catalogService';
import { SYSTEM_CATEGORY_IDS, TOTAL_BUDGET_CATEGORY_ID } from '../types';

let testDb: QingJiDB;
let seq = 0;

async function sumTotalNetWorth(dbInstance: QingJiDB, includeDebts = true) {
  const [accounts, ledgerEntries, debts] = await Promise.all([
    dbInstance.accounts.toArray(),
    dbInstance.ledgerEntries.toArray(),
    dbInstance.debts.toArray()
  ]);
  return computeNetWorthSummary(accounts, ledgerEntries, debts, includeDebts);
}

describe('Ledger + Debt + Stats financial invariants (fake-indexeddb)', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('preserves total assets on transfer and leaves expense/income untouched', async () => {
    await calibrateAccountBalance('acc_alipay', 100000, '2026-12-01', '期初', testDb);
    await calibrateAccountBalance('acc_bank', 200000, '2026-12-01', '期初', testDb);

    const before = await sumTotalNetWorth(testDb);
    expect(before.netWorthCents).toBe(300000);

    const transfer = await createTransaction(
      {
        type: 'transfer',
        amountCents: 50000,
        accountId: 'acc_alipay',
        toAccountId: 'acc_bank',
        date: '2026-12-10',
        note: '提现到银行卡'
      },
      testDb
    );

    const after = await sumTotalNetWorth(testDb);
    expect(after.netWorthCents).toBe(before.netWorthCents);
    expect(after.accountBalances.get('acc_alipay')).toBe(50000);
    expect(after.accountBalances.get('acc_bank')).toBe(250000);

    const txs = await testDb.transactions.toArray();
    const cats = await testDb.categories.toArray();
    const summary = computePeriodSummary(txs, cats);
    expect(summary.netExpenseCents).toBe(0);
    expect(summary.netIncomeCents).toBe(0);

    // 切换 transfer -> expense 时不得残留转入账户的幽灵分录
    await updateTransaction(
      transfer.id,
      { type: 'expense', categoryId: 'cat_s_daily_meals', toAccountId: null },
      testDb
    );
    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(50000);
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(200000);
    const entries = await testDb.ledgerEntries.where('transactionId').equals(transfer.id).toArray();
    expect(entries).toHaveLength(1);
  });

  it('handles delete with immediate DB removal and 5s snapshot restore cleanly', async () => {
    await calibrateAccountBalance('acc_wechat', 50000, '2026-12-01', '期初', testDb);
    const tx = await createTransaction(
      {
        type: 'expense',
        amountCents: 12000,
        categoryId: 'cat_s_fun_dining',
        accountId: 'acc_wechat',
        date: '2026-12-11',
        note: '火锅'
      },
      testDb
    );
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(38000);

    const snapshot = await deleteTransactionWithSnapshot(tx.id, testDb);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(50000);
    expect(await testDb.transactions.get(tx.id)).toBeUndefined();

    await restoreTransactionSnapshot(snapshot, testDb);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(38000);
    expect(await testDb.transactions.get(tx.id)).toBeDefined();
  });

  it('offsets category net expense & budget accurately on refund, including negative net refund month', async () => {
    await upsertBudget('default', TOTAL_BUDGET_CATEGORY_ID, 100000, testDb);
    await upsertBudget('2026-12', 'cat_s_shop_clothes', 50000, testDb);
    // 给一级大类「吃喝玩乐」设置整类预算 300 元，应汇总零食+奶茶全部支出
    await upsertBudget('2026-12', 'cat_p_fun', 30000, testDb);

    // 上月买衣服 500 元
    await createTransaction(
      {
        type: 'expense',
        amountCents: 50000,
        categoryId: 'cat_s_shop_clothes',
        accountId: 'acc_alipay',
        date: '2026-11-28',
        note: '冬衣'
      },
      testDb
    );

    // 本月退货 500 元 + 本月日常三餐 200 元 + 吃喝玩乐（零食 100 + 奶茶 50）
    await createTransaction(
      {
        type: 'refund',
        amountCents: 50000,
        categoryId: 'cat_s_shop_clothes',
        accountId: 'acc_alipay',
        date: '2026-12-02',
        note: '退货退款'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 20000,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-03',
        note: '午餐'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 10000,
        categoryId: 'cat_s_fun_snack',
        accountId: 'acc_wechat',
        date: '2026-12-04',
        note: '零食'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 5000,
        categoryId: 'cat_s_fun_drink',
        accountId: 'acc_wechat',
        date: '2026-12-04',
        note: '奶茶'
      },
      testDb
    );

    const [txs, cats, budgets] = await Promise.all([
      testDb.transactions.toArray(),
      testDb.categories.toArray(),
      testDb.budgets.toArray()
    ]);

    const decTxs = txs.filter((t) => t.date.startsWith('2026-12'));
    const summary = computePeriodSummary(decTxs, cats);
    // 净支出 = 200 + 100 + 50 - 500 = -150 元，不虚增收入
    expect(summary.netExpenseCents).toBe(-15000);
    expect(summary.netIncomeCents).toBe(0);
    // 一级大类聚合：吃喝玩乐 = 150 元、日常支出 = 200 元
    const funParent = summary.expenseParentCategories.find((c) => c.categoryId === 'cat_p_fun');
    expect(funParent?.netCents).toBe(15000);
    expect(funParent?.children).toHaveLength(2);
    // 总分类列表净额之和 === 月净支出
    const sumOfCats = summary.expenseCategories.reduce((s, c) => s + c.netCents, 0);
    expect(sumOfCats).toBe(summary.netExpenseCents);

    // 预算条进度安全截断到 0~100，且一级大类「吃喝玩乐」预算自动汇总 150 元（50%）
    const prog = computeBudgetProgress('2026-12', txs, budgets, cats);
    expect(prog.total?.barPercent).toBe(0);
    const shopBudget = prog.categories.find((c) => c.categoryId === 'cat_s_shop_clothes');
    expect(shopBudget?.spentCents).toBe(-50000);
    expect(shopBudget?.barPercent).toBe(0);
    const funBudget = prog.categories.find((c) => c.categoryId === 'cat_p_fun');
    expect(funBudget?.spentCents).toBe(15000);
    expect(funBudget?.rawPercent).toBe(50);
  });

  it('maintains strict invariants for lend/borrow with principal + interest repayments and rollback', async () => {
    await calibrateAccountBalance('acc_wechat', 100000, '2026-12-01', '期初', testDb);
    await calibrateAccountBalance('acc_alipay', 0, '2026-12-01', '期初', testDb);

    // 借出 300 元（微信扣 300，应收 +300，不计消费，净资产不变）
    const lendDebt = await createDebt(
      {
        direction: 'lend',
        person: '张三',
        principalCents: 30000,
        date: '2026-12-05',
        syncAccount: true,
        accountId: 'acc_wechat',
        note: '周转'
      },
      testDb
    );

    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(70000);
    let nw = await sumTotalNetWorth(testDb, true);
    expect(nw.receivableCents).toBe(30000);
    expect(nw.netWorthCents).toBe(100000);

    // 禁止明细层越权删除借贷流水
    await expect(deleteTransactionWithSnapshot(lendDebt.transactionId!, testDb)).rejects.toThrow();

    // 对方用支付宝还本金 100 + 利息 10
    const rep1 = await addDebtRepayment(
      {
        debtId: lendDebt.id,
        principalCents: 10000,
        interestCents: 1000,
        date: '2026-12-10',
        syncAccount: true,
        accountId: 'acc_alipay',
        note: '第一次还款'
      },
      testDb
    );

    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(11000);
    expect(rep1.debt.settledPrincipalCents).toBe(10000);
    expect(rep1.debt.settledInterestCents).toBe(1000);
    expect(rep1.debt.status).toBe('active');

    let [txs, cats] = await Promise.all([testDb.transactions.toArray(), testDb.categories.toArray()]);
    let summary = computePeriodSummary(txs, cats);
    // 收回本金不计收入，利息 10 元精准归入「借出利息」收入分类
    expect(summary.netIncomeCents).toBe(1000);
    expect(summary.netExpenseCents).toBe(0);
    expect(summary.incomeCategories[0]?.categoryId).toBe(SYSTEM_CATEGORY_IDS.DEBT_INTEREST_INCOME);

    // 超额还本金必须被拦截
    await expect(
      addDebtRepayment(
        {
          debtId: lendDebt.id,
          principalCents: 25000,
          date: '2026-12-12',
          syncAccount: false
        },
        testDb
      )
    ).rejects.toThrow();

    // 结清剩余 200 本金
    const rep2 = await addDebtRepayment(
      {
        debtId: lendDebt.id,
        principalCents: 20000,
        date: '2026-12-15',
        syncAccount: true,
        accountId: 'acc_wechat'
      },
      testDb
    );
    expect(rep2.debt.status).toBe('settled');

    // 撤销第二笔还款，状态自动退回 active，微信回滚 -200
    const afterUndo = await deleteDebtRepayment(rep2.repayment.id, testDb);
    expect(afterUndo.status).toBe('active');
    expect(afterUndo.settledPrincipalCents).toBe(10000);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(70000);

    // 存在还款记录时直接删借贷应被保护拦截
    await expect(deleteDebt(lendDebt.id, {}, testDb)).rejects.toThrow();
    // 显式级联删除则完全回滚所有资金
    await deleteDebt(lendDebt.id, { cascadeRepayments: true }, testDb);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(100000);
    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(0);

    // 借入 500 -> 还本 200 + 息 15：应付 300，日常支出 15（借入利息）
    const borrowDebt = await createDebt(
      {
        direction: 'borrow',
        person: '李四',
        principalCents: 50000,
        date: '2026-12-06',
        syncAccount: true,
        accountId: 'acc_wechat'
      },
      testDb
    );
    await addDebtRepayment(
      {
        debtId: borrowDebt.id,
        principalCents: 20000,
        interestCents: 1500,
        date: '2026-12-20',
        syncAccount: true,
        accountId: 'acc_wechat'
      },
      testDb
    );

    [txs, cats] = await Promise.all([testDb.transactions.toArray(), testDb.categories.toArray()]);
    summary = computePeriodSummary(txs, cats);
    expect(summary.netExpenseCents).toBe(1500);
    expect(summary.expenseCategories[0]?.categoryId).toBe(SYSTEM_CATEGORY_IDS.DEBT_INTEREST_EXPENSE);
    expect(summary.expenseCategories.reduce((s, c) => s + c.netCents, 0)).toBe(summary.netExpenseCents);
  });

  it('keeps netWorth === totalAssets - totalLiabilities for credit card spend, repayment, and calibration', async () => {
    await calibrateAccountBalance('acc_bank', 500000, '2026-12-01', '期初', testDb);
    // 信用卡当前欠款 1000 元 -> 存为 -100000
    await calibrateAccountBalance('acc_credit', -100000, '2026-12-01', '期初欠款', testDb);

    // 刷信用卡消费 200 元
    await createTransaction(
      {
        type: 'expense',
        amountCents: 20000,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_credit',
        date: '2026-12-08'
      },
      testDb
    );
    expect(await getAccountCurrentBalance('acc_credit', testDb)).toBe(-120000);
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(500000);

    // 银行卡还信用卡 500 元（转账，不算二次消费）
    await createTransaction(
      {
        type: 'transfer',
        amountCents: 50000,
        accountId: 'acc_bank',
        toAccountId: 'acc_credit',
        date: '2026-12-10'
      },
      testDb
    );

    const nw = await sumTotalNetWorth(testDb, true);
    expect(nw.accountBalances.get('acc_bank')).toBe(450000);
    expect(nw.accountBalances.get('acc_credit')).toBe(-70000);
    expect(nw.totalAssetsCents).toBe(450000);
    expect(nw.totalLiabilitiesCents).toBe(70000);
    expect(nw.netWorthCents).toBe(nw.totalAssetsCents - nw.totalLiabilitiesCents);

    // 验证余额恒等式
    const [accounts, ledgerEntries] = await Promise.all([
      testDb.accounts.toArray(),
      testDb.ledgerEntries.toArray()
    ]);
    const recomputed = computeAccountBalances(accounts, ledgerEntries);
    expect(recomputed.get('acc_credit')).toBe(-70000);
  });

  it('migrates legacy flat categories seamlessly to 2-level hierarchy without losing transactions', async () => {
    const legacyDb = new QingJiDB(`QingJiLegacyMig_${Date.now()}_${seq}`);
    await legacyDb.accounts.put({
      id: 'acc_wechat',
      name: '微信零钱',
      type: 'asset',
      subType: 'wechat',
      initialBalanceCents: 0,
      icon: 'MessageCircle',
      color: '#07c160',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 1
    });
    await legacyDb.categories.put({
      id: 'cat_food',
      name: '餐饮',
      type: 'expense',
      icon: 'Utensils',
      color: '#f97316',
      isArchived: false,
      sortOrder: 1
    });
    await legacyDb.transactions.put({
      id: 'tx_legacy_1',
      type: 'expense',
      amountCents: 2500,
      categoryId: 'cat_food',
      accountId: 'acc_wechat',
      toAccountId: null,
      date: '2026-12-01',
      note: '旧版午饭',
      source: 'manual',
      createdAt: 1,
      updatedAt: 1
    });

    await ensureDatabaseInitialized(legacyDb);

    const migratedTx = await legacyDb.transactions.get('tx_legacy_1');
    expect(migratedTx?.categoryId).toBe('cat_s_daily_meals');
    const allCats = await legacyDb.categories.toArray();
    expect(allCats.some((c) => c.id === 'cat_p_daily')).toBe(true);
    expect(allCats.some((c) => c.id === 'cat_p_fun')).toBe(true);
    expect(allCats.some((c) => c.id === 'cat_food')).toBe(false);
  });
});
