import { beforeEach, describe, expect, it } from 'vitest';
import {
  ensureDatabaseInitialized,
  getMerchantAliasRules,
  QingJiDB,
  saveMerchantAliasRules
} from '../db/database';
import { createTransaction } from './ledgerService';
import {
  inferMerchantFromTransaction,
  inferMerchantGroup,
  normalizeMerchantName
} from './merchantService';
import { computeMerchantSummaries } from './statsService';
import { exportBackupJson, restoreBackupJson } from './importExportService';

let testDb: QingJiDB;
let seq = 0;

describe('merchantService & merchant expense statistics', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiMerchantTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('normalizes branch suffixes, builtin brand aliases, and custom alias rules', () => {
    expect(normalizeMerchantName('瑞幸咖啡(中关村店)')).toBe('瑞幸');
    expect(normalizeMerchantName('微信支付-星巴克咖啡（五道口店）')).toBe('星巴克');
    expect(normalizeMerchantName('美团外卖-大牛牛肉面(大学城店)')).toBe('大牛牛肉面');
    expect(normalizeMerchantName('Steam游戏')).toBe('Steam');

    const customRules = [{ alias: '学二楼风味餐厅', canonical: '食堂', group: 'canteen' as const }];
    expect(normalizeMerchantName('学二楼风味餐厅(二层)', customRules)).toBe('食堂');
    expect(inferMerchantGroup('食堂', 'cat_s_daily_meals', customRules)).toBe('canteen');
    expect(inferMerchantGroup('Steam', 'cat_s_fun_ent')).toBe('software_game');
    expect(inferMerchantGroup('瑞幸', 'cat_s_fun_drink')).toBe('brand');
    expect(inferMerchantGroup('大牛牛肉面', 'cat_s_daily_meals')).toBe('restaurant');
  });

  it('infers canteen from campus card meals and computes refund-adjusted net merchant spend', async () => {
    // 新增一张校园卡账户
    await testDb.accounts.add({
      id: 'acc_campus',
      name: '校园卡',
      type: 'asset',
      subType: 'other',
      initialBalanceCents: 20000,
      icon: 'CreditCard',
      color: '#10b981',
      includeInNetWorth: true,
      isArchived: false,
      sortOrder: 99
    });

    // 1. 校园卡三餐（未显式填 merchant）→ 自动推断为「食堂」
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1500,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_campus',
        date: '2026-12-28',
        note: '午饭'
      },
      testDb
    );

    // 2. 瑞幸消费 + 部分退款 → 净支出必须扣除退款
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1990,
        categoryId: 'cat_s_fun_drink',
        accountId: 'acc_wechat',
        date: '2026-12-28',
        merchant: '瑞幸咖啡(学院路店)',
        note: '生椰拿铁'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'refund',
        amountCents: 990,
        categoryId: 'cat_s_fun_drink',
        accountId: 'acc_wechat',
        date: '2026-12-29',
        merchant: '瑞幸',
        note: '买错退款'
      },
      testDb
    );

    // 3. 本地小店（从备注推断）
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1800,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-29',
        note: '大牛牛肉面'
      },
      testDb
    );

    const [txs, categories, accounts] = await Promise.all([
      testDb.transactions.toArray(),
      testDb.categories.toArray(),
      testDb.accounts.toArray()
    ]);

    const campusTx = txs.find((t) => t.accountId === 'acc_campus')!;
    expect(inferMerchantFromTransaction(campusTx, categories, accounts)).toBe('食堂');

    const summaries = computeMerchantSummaries(txs, categories, accounts);
    expect(summaries.map((s) => s.merchant)).toEqual(['大牛牛肉面', '食堂', '瑞幸']);

    const luckin = summaries.find((s) => s.merchant === '瑞幸')!;
    expect(luckin.netExpenseCents).toBe(1000); // 1990 - 990
    expect(luckin.group).toBe('brand');

    const canteen = summaries.find((s) => s.merchant === '食堂')!;
    expect(canteen.netExpenseCents).toBe(1500);
    expect(canteen.group).toBe('canteen');
  });

  it('persists merchant and merchantAliasRules across JSON backup export & restore', async () => {
    await saveMerchantAliasRules(
      [{ alias: '北门煎饼摊', canonical: '北门煎饼', group: 'restaurant' }],
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1200,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-30',
        merchant: '北门煎饼',
        note: '早餐'
      },
      testDb
    );

    const backup = await exportBackupJson(testDb);
    const freshDb = new QingJiDB(`QingJiMerchantRestore_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(freshDb);
    await restoreBackupJson(backup, freshDb);

    const restoredTxs = await freshDb.transactions.toArray();
    const restoredRules = await getMerchantAliasRules(freshDb);
    expect(restoredTxs[0]?.merchant).toBe('北门煎饼');
    expect(restoredRules).toEqual([{ alias: '北门煎饼摊', canonical: '北门煎饼', group: 'restaurant' }]);
  });

  it('prefers longer builtin aliases and guards ASCII token boundaries and short Chinese false positives', async () => {
    // 1. 长词优先：「食堂对面瑞幸咖啡」命中「瑞幸」(len=4) 而非「食堂」(len=2)
    expect(normalizeMerchantName('食堂对面瑞幸咖啡')).toBe('瑞幸');

    const [categories, accounts] = await Promise.all([
      testDb.categories.toArray(),
      testDb.accounts.toArray()
    ]);
    const makeTx = (note: string, categoryId = 'cat_s_daily_goods') => ({
      id: 'tx_mock',
      type: 'expense' as const,
      amountCents: 1000,
      categoryId,
      accountId: 'acc_wechat',
      toAccountId: null,
      date: '2026-12-30',
      note,
      source: 'manual' as const,
      createdAt: 1,
      updatedAt: 1
    });

    // 2. ASCII 边界：数字串中的 711 不误命中 7-11；独立 711 / 7-11 正常命中
    expect(inferMerchantFromTransaction(makeTx('订单号 20260711'), categories, accounts)).not.toBe('7-11');
    expect(inferMerchantFromTransaction(makeTx('711买水'), categories, accounts)).toBe('7-11');
    expect(inferMerchantFromTransaction(makeTx('7-11便利店'), categories, accounts)).toBe('7-11');

    // 3. 短词误命中防护：「全家桶」「带全家吃饭」不误归便利店「全家」，精确「全家」与「全家便利店」正常命中
    expect(inferMerchantFromTransaction(makeTx('买了个全家桶', 'cat_s_fun_dining'), categories, accounts)).not.toBe('全家');
    expect(inferMerchantFromTransaction(makeTx('带全家吃饭', 'cat_s_fun_dining'), categories, accounts)).not.toBe('全家');
    expect(inferMerchantFromTransaction(makeTx('全家便利店买水'), categories, accounts)).toBe('全家');
    expect(normalizeMerchantName('全家')).toBe('全家');
    expect(normalizeMerchantName('全家(五道口店)')).toBe('全家');
  });
});
