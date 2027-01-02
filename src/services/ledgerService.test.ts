import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  createSplitTransactions,
  createTransaction,
  getAccountCurrentBalance,
  splitExistingTransaction
} from './ledgerService';
import { createDebt } from './debtService';
import { settleReimbursement } from './reimburseService';

let testDb: QingJiDB;
let seq = 0;

describe('Split Transaction (createSplitTransactions & splitExistingTransaction)', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiSplitTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('creates split transactions atomically sharing splitGroupId with ledgerEntries summing to total', async () => {
    const txs = await createSplitTransactions(
      {
        type: 'expense',
        totalAmountCents: 10000,
        accountId: 'acc_wechat',
        date: '2027-01-02',
        time: '12:30',
        merchant: '山姆会员店',
        note: '超市采购',
        items: [
          { amountCents: 6500, categoryId: 'cat_s_daily_meals', note: '生鲜食材', tags: ['采购'] },
          {
            amountCents: 3500,
            categoryId: 'cat_s_other_reimburse',
            note: '实验室纸巾',
            tags: ['课题组'],
            reimburseStatus: 'pending',
            reimburseStage: 'waiting_invoice'
          }
        ]
      },
      testDb
    );

    expect(txs).toHaveLength(2);
    expect(txs[0].splitGroupId).toBeTruthy();
    expect(txs[0].splitGroupId).toBe(txs[1].splitGroupId);
    expect(txs[0].merchant).toBe('山姆会员店');
    expect(txs[1].reimburseStatus).toBe('pending');
    expect(txs[1].reimburseStage).toBe('waiting_invoice');

    const entries = await testDb.ledgerEntries.toArray();
    expect(entries).toHaveLength(2);
    const deltaSum = entries.reduce((s, e) => s + e.deltaCents, 0);
    expect(deltaSum).toBe(-10000);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(-10000);
  });

  it('rejects invalid split totals, fewer than 2 items, or non-positive amounts with zero dirty writes', async () => {
    // 1. 之和不等于总额
    await expect(
      createSplitTransactions(
        {
          type: 'expense',
          totalAmountCents: 10000,
          accountId: 'acc_wechat',
          date: '2027-01-02',
          items: [
            { amountCents: 4000, categoryId: 'cat_s_daily_meals' },
            { amountCents: 5000, categoryId: 'cat_s_daily_goods' }
          ]
        },
        testDb
      )
    ).rejects.toThrow(/未分配/);

    // 2. 少于 2 项
    await expect(
      createSplitTransactions(
        {
          type: 'expense',
          totalAmountCents: 10000,
          accountId: 'acc_wechat',
          date: '2027-01-02',
          items: [{ amountCents: 10000, categoryId: 'cat_s_daily_meals' }]
        },
        testDb
      )
    ).rejects.toThrow(/2 到 8/);

    // 3. 含非正数金额
    await expect(
      createSplitTransactions(
        {
          type: 'expense',
          totalAmountCents: 10000,
          accountId: 'acc_wechat',
          date: '2027-01-02',
          items: [
            { amountCents: 10000, categoryId: 'cat_s_daily_meals' },
            { amountCents: 0, categoryId: 'cat_s_daily_goods' }
          ]
        },
        testDb
      )
    ).rejects.toThrow(/大于 0/);

    // 确认零脏写入
    expect(await testDb.transactions.count()).toBe(0);
    expect(await testDb.ledgerEntries.count()).toBe(0);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(0);
  });

  it('splits an existing ordinary expense in place and rejects debt or already-reimbursed transactions', async () => {
    const orig = await createTransaction(
      {
        type: 'expense',
        amountCents: 8800,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_alipay',
        date: '2027-01-02',
        merchant: '盒马',
        note: '盒马大单'
      },
      testDb
    );

    const children = await splitExistingTransaction(
      orig.id,
      [
        { amountCents: 5000, categoryId: 'cat_s_daily_meals', note: '晚饭' },
        { amountCents: 3800, categoryId: 'cat_s_fun_snack', note: '零食' }
      ],
      testDb
    );

    expect(children).toHaveLength(2);
    expect(children[0].splitGroupId).toBeTruthy();
    expect(children[0].splitGroupId).toBe(children[1].splitGroupId);
    expect(children[0].merchant).toBe('盒马');
    expect(await testDb.transactions.get(orig.id)).toBeUndefined();
    expect(await testDb.transactions.count()).toBe(2);
    expect(await testDb.ledgerEntries.count()).toBe(2);
    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(-8800);

    // 借贷交易禁止拆账
    const debt = await createDebt(
      {
        direction: 'lend',
        person: '张三',
        principalCents: 20000,
        date: '2027-01-02',
        syncAccount: true,
        accountId: 'acc_wechat'
      },
      testDb
    );
    await expect(
      splitExistingTransaction(
        debt.transactionId!,
        [
          { amountCents: 10000, categoryId: 'cat_s_daily_meals' },
          { amountCents: 10000, categoryId: 'cat_s_daily_goods' }
        ],
        testDb
      )
    ).rejects.toThrow(/借贷/);

    // 已报销完成的垫付单禁止拆账
    const reimb = await createTransaction(
      {
        type: 'expense',
        amountCents: 12000,
        categoryId: 'cat_s_other_reimburse',
        accountId: 'acc_wechat',
        date: '2027-01-01',
        note: '试剂垫付'
      },
      testDb
    );
    await settleReimbursement(
      {
        expenseTxId: reimb.id,
        amountCents: 12000,
        accountId: 'acc_bank',
        date: '2027-01-02'
      },
      testDb
    );
    await expect(
      splitExistingTransaction(
        reimb.id,
        [
          { amountCents: 6000, categoryId: 'cat_s_other_reimburse' },
          { amountCents: 6000, categoryId: 'cat_s_daily_goods' }
        ],
        testDb
      )
    ).rejects.toThrow(/已报销/);
  });

  it('applies overrides (date, accountId, merchant, note) in splitExistingTransaction and preserves account balances', async () => {
    const orig = await createTransaction(
      {
        type: 'expense',
        amountCents: 10000,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2027-01-01',
        merchant: '旧商户',
        note: '旧备注'
      },
      testDb
    );
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(-10000);
    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(0);

    const children = await splitExistingTransaction(
      orig.id,
      [
        { amountCents: 6000, categoryId: 'cat_s_daily_meals' },
        { amountCents: 4000, categoryId: 'cat_s_fun_drink', note: '咖啡' }
      ],
      {
        accountId: 'acc_alipay',
        date: '2027-01-02',
        merchant: '新商户',
        note: '更新后公共备注'
      },
      testDb
    );

    expect(children).toHaveLength(2);
    expect(children.every((c) => c.accountId === 'acc_alipay')).toBe(true);
    expect(children.every((c) => c.date === '2027-01-02')).toBe(true);
    expect(children.every((c) => c.merchant === '新商户')).toBe(true);
    expect(children[0].note).toBe('更新后公共备注');
    expect(children[1].note).toBe('咖啡');

    // 旧账户余额自动归零，新账户精确扣减 10000 分
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(0);
    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(-10000);
  });
});
