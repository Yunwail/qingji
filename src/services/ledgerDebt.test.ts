import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  batchDeleteTransactions,
  batchUpdateTransactions,
  calibrateAccountBalance,
  computeAccountBalances,
  createTransaction,
  deleteTransactionWithSnapshot,
  getAccountCurrentBalance,
  inspectTransactionLinks,
  restoreTransactionSnapshot,
  updateTransaction
} from './ledgerService';
import { settleReimbursement } from './reimburseService';
import { createDrinkLog } from './drinkService';
import { createConsumable } from './consumableService';
import { createGearItem } from './gearService';
import { createWishlistItem } from './wishlistService';
import { saveMerchantAliasRules } from '../db/database';
import { addDebtRepayment, createDebt, deleteDebt, deleteDebtRepayment, updateDebt } from './debtService';
import { computeBudgetProgress, computeNetWorthSummary, computePeriodSummary } from './statsService';
import { createAccount, upsertBudget } from './catalogService';
import { MAX_AMOUNT_CENTS } from '../utils/money';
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

  it('blocks deleting/mutating reimbursed transactions and atomically unlinks + restores 5 cross-module FKs', async () => {
    // 1. 报销保护：已报销垫付单与报销到账退款流水禁止直接删除与修改金额
    const reimbExp = await createTransaction(
      {
        type: 'expense',
        amountCents: 12000,
        categoryId: 'cat_s_other_reimburse',
        accountId: 'acc_alipay',
        date: '2026-12-10',
        note: '实验室试剂垫付'
      },
      testDb
    );
    const { refundTx } = await settleReimbursement(
      { expenseTxId: reimbExp.id, accountId: 'acc_bank', amountCents: 12000, date: '2026-12-20' },
      testDb
    );

    const expInspect = await inspectTransactionLinks(reimbExp.id, testDb);
    expect(expInspect.isReimbursedExpense).toBe(true);
    const refInspect = await inspectTransactionLinks(refundTx.id, testDb);
    expect(refInspect.isReimburseRefundTx).toBe(true);

    await expect(deleteTransactionWithSnapshot(reimbExp.id, testDb)).rejects.toThrow(/报销/);
    await expect(deleteTransactionWithSnapshot(refundTx.id, testDb)).rejects.toThrow(/报销/);
    await expect(updateTransaction(reimbExp.id, { amountCents: 9900 }, testDb)).rejects.toThrow(/报销/);

    // 2. 跨模块外键原子解绑 + 5 秒撤销原子回绑
    const normalTx = await createTransaction(
      {
        type: 'expense',
        amountCents: 990,
        categoryId: 'cat_s_fun_drink',
        accountId: 'acc_wechat',
        date: '2026-12-21',
        note: '瑞幸冰美式'
      },
      testDb
    );

    const drink = await createDrinkLog(
      {
        name: '瑞幸冰美式',
        category: 'coffee',
        date: '2026-12-21',
        time: '10:00',
        caffeineMg: 150,
        volumeMl: 480,
        priceCents: 990,
        syncToLedger: false
      },
      testDb
    );
    await testDb.drinkLogs.update(drink.id, { linkedTransactionId: normalTx.id });

    const cons = await createConsumable(
      {
        name: '挂耳咖啡',
        categoryLabel: '零食饮品',
        totalAmountCents: 990,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-12-21',
        existingTransactionId: normalTx.id
      },
      testDb
    );

    const gear = await createGearItem(
      {
        name: '咖啡杯',
        categoryLabel: '生活好物',
        purchasePriceCents: 990,
        purchaseDate: '2026-12-21',
        existingTransactionId: normalTx.id
      },
      testDb
    );

    await testDb.invoices.add({
      id: 'inv_link_1',
      transactionId: normalTx.id,
      title: '饮品电子发票',
      amountCents: 990,
      issueDate: '2026-12-21',
      status: 'unused',
      fileName: 'a.png',
      mimeType: 'image/png',
      fileDataUrl: 'data:image/png;base64,AA==',
      fileSizeBytes: 2,
      note: '',
      createdAt: 1,
      updatedAt: 1
    });

    const wish = await createWishlistItem(
      { name: '手冲壶', estimatedPriceCents: 990, coolingDays: 3, startDate: '2026-12-15' },
      testDb
    );
    await testDb.wishlistItems.update(wish.id, { linkedTransactionId: normalTx.id });

    const inspection = await inspectTransactionLinks(normalTx.id, testDb);
    expect(inspection.drinkLogCount).toBe(1);
    expect(inspection.consumableCount).toBe(1);
    expect(inspection.gearCount).toBe(1);
    expect(inspection.invoiceCount).toBe(1);
    expect(inspection.wishlistCount).toBe(1);
    expect(inspection.totalCrossModuleLinks).toBe(5);

    const snapshot = await deleteTransactionWithSnapshot(normalTx.id, testDb);
    expect((await testDb.drinkLogs.get(drink.id))?.linkedTransactionId).toBeUndefined();
    expect((await testDb.consumables.get(cons.id))?.transactionId).toBeUndefined();
    expect((await testDb.gearItems.get(gear.id))?.transactionId).toBeUndefined();
    expect((await testDb.invoices.get('inv_link_1'))?.transactionId).toBeUndefined();
    expect((await testDb.wishlistItems.get(wish.id))?.linkedTransactionId).toBeUndefined();

    // 5 秒撤销原子恢复所有 5 张表外键
    await restoreTransactionSnapshot(snapshot, testDb);
    expect((await testDb.drinkLogs.get(drink.id))?.linkedTransactionId).toBe(normalTx.id);
    expect((await testDb.consumables.get(cons.id))?.transactionId).toBe(normalTx.id);
    expect((await testDb.gearItems.get(gear.id))?.transactionId).toBe(normalTx.id);
    expect((await testDb.invoices.get('inv_link_1'))?.transactionId).toBe(normalTx.id);
    expect((await testDb.wishlistItems.get(wish.id))?.linkedTransactionId).toBe(normalTx.id);
  });

  it('batchUpdateTransactions and batchDeleteTransactions normalize merchants, preserve tags, guard directions, and skip protected txs', async () => {
    await saveMerchantAliasRules([{ alias: '校内一食堂', canonical: '食堂', group: 'canteen' }], testDb);

    const exp1 = await createTransaction(
      {
        type: 'expense',
        amountCents: 1500,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-22',
        tags: ['午饭'],
        note: '午饭'
      },
      testDb
    );
    const inc1 = await createTransaction(
      {
        type: 'income',
        amountCents: 50000,
        categoryId: 'cat_s_inc_stipend',
        accountId: 'acc_bank',
        date: '2026-12-22',
        note: '助研津贴'
      },
      testDb
    );
    const adj1 = (await calibrateAccountBalance('acc_alipay', 10000, '2026-12-22', '校准', testDb))!;
    const debt = await createDebt(
      { direction: 'lend', person: '王五', principalCents: 30000, date: '2026-12-22', syncAccount: true, accountId: 'acc_bank' },
      testDb
    );
    const reimbExp = await createTransaction(
      {
        type: 'expense',
        amountCents: 8000,
        categoryId: 'cat_s_other_reimburse',
        accountId: 'acc_alipay',
        date: '2026-12-22',
        note: '待报销耗材'
      },
      testDb
    );
    const { refundTx: reimbRefund } = await settleReimbursement(
      { expenseTxId: reimbExp.id, accountId: 'acc_bank', amountCents: 8000, date: '2026-12-23' },
      testDb
    );

    // 1. 批量改支出分类：exp1 命中，inc1（收入方向不匹配）、adj1（校准）、debt（借贷）自动跳过
    const catRes = await batchUpdateTransactions(
      [exp1.id, inc1.id, adj1.id, debt.transactionId!],
      { categoryId: 'cat_s_fun_drink' },
      testDb
    );
    expect(catRes).toEqual({ updatedCount: 1, skippedCount: 3 });
    expect((await testDb.transactions.get(exp1.id))?.categoryId).toBe('cat_s_fun_drink');
    expect((await testDb.transactions.get(inc1.id))?.categoryId).toBe('cat_s_inc_stipend');

    // 2. 批量改商户 + 追加标签（去重且保留已有标签）
    const metaRes = await batchUpdateTransactions(
      [exp1.id, inc1.id, adj1.id],
      { merchant: '校内一食堂', addTags: ['午饭', '校园'] },
      testDb
    );
    expect(metaRes).toEqual({ updatedCount: 2, skippedCount: 1 });
    const updatedExp = (await testDb.transactions.get(exp1.id))!;
    expect(updatedExp.merchant).toBe('食堂');
    expect(updatedExp.tags).toEqual(['午饭', '校园']);

    // 3. 批量删除：删除普通流水并自动解绑外键，安全跳过借贷与已报销/报销退款流水
    const drink = await createDrinkLog(
      {
        name: '可乐',
        category: 'soda_bottled',
        date: '2026-12-22',
        time: '12:00',
        caffeineMg: 35,
        volumeMl: 500,
        priceCents: 350,
        syncToLedger: false
      },
      testDb
    );
    await testDb.drinkLogs.update(drink.id, { linkedTransactionId: exp1.id });

    const delRes = await batchDeleteTransactions(
      [exp1.id, inc1.id, adj1.id, debt.transactionId!, reimbExp.id, reimbRefund.id],
      testDb
    );
    expect(delRes).toEqual({ deletedCount: 2, skippedCount: 4, unlinkedCount: 1 });
    expect(await testDb.transactions.get(exp1.id)).toBeUndefined();
    expect(await testDb.transactions.get(adj1.id)).toBeDefined();
    expect(await testDb.ledgerEntries.where('transactionId').equals(adj1.id).count()).toBe(1);
    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(2000); // 10000(校准) - 8000(待报销)
    expect(await testDb.transactions.get(reimbExp.id)).toBeDefined();
    expect(await testDb.transactions.get(reimbRefund.id)).toBeDefined();
    expect(await testDb.transactions.get(debt.transactionId!)).toBeDefined();
    expect((await testDb.drinkLogs.get(drink.id))?.linkedTransactionId).toBeUndefined();
  });

  it('batchDeleteTransactions skips balance calibration and keeps account balance intact', async () => {
    const adj = (await calibrateAccountBalance('acc_wechat', 50000, '2026-12-25', '期初校准', testDb))!;
    const exp = await createTransaction(
      {
        type: 'expense',
        amountCents: 3500,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-25',
        note: '晚饭'
      },
      testDb
    );
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(46500);

    const res = await batchDeleteTransactions([exp.id, adj.id], testDb);
    expect(res).toEqual({ deletedCount: 1, skippedCount: 1, unlinkedCount: 0 });
    expect(await testDb.transactions.get(exp.id)).toBeUndefined();
    expect(await testDb.transactions.get(adj.id)).toBeDefined();
    expect(await testDb.ledgerEntries.where('transactionId').equals(adj.id).count()).toBe(1);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(50000);
  });

  it('validates debt dueDate/repayment date order, supports updateDebt, and enforces account initialBalance upper bound', async () => {
    await expect(
      createDebt(
        {
          direction: 'lend',
          person: '王五',
          principalCents: 10000,
          date: '2026-12-20',
          dueDate: '2026-12-10',
          syncAccount: false
        },
        testDb
      )
    ).rejects.toThrow('约定还款日期不能早于发生日期');

    const debt = await createDebt(
      {
        direction: 'lend',
        person: '王五',
        principalCents: 10000,
        date: '2026-12-20',
        dueDate: '2026-12-30',
        syncAccount: false,
        note: '原备注'
      },
      testDb
    );

    await expect(
      addDebtRepayment(
        {
          debtId: debt.id,
          principalCents: 5000,
          date: '2026-12-19',
          syncAccount: false
        },
        testDb
      )
    ).rejects.toThrow('还款日期不能早于借贷发生日期');

    await expect(
      updateDebt(debt.id, { dueDate: '2026-12-15' }, testDb)
    ).rejects.toThrow('约定还款日期不能早于发生日期');

    const updated = await updateDebt(
      debt.id,
      { person: '王五(同学)', dueDate: null, note: '修改后备注' },
      testDb
    );
    expect(updated.person).toBe('王五(同学)');
    expect(updated.dueDate).toBeUndefined();
    expect(updated.note).toBe('修改后备注');

    await expect(
      createAccount(
        {
          name: '超限测试账户',
          type: 'asset',
          subType: 'bank',
          initialBalanceCents: MAX_AMOUNT_CENTS + 1,
          icon: 'Landmark',
          color: '#f59e0b',
          includeInNetWorth: true
        },
        testDb
      )
    ).rejects.toThrow('期初余额超出安全范围');
  });
});
