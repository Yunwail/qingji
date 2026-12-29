import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import { createTransaction, normalizeTransactionTags } from './ledgerService';
import { sortDailyTransactionsByCategory } from './catalogService';
import {
  computeMonthlyCalendarStats,
  computeMultiMonthComparison,
  computeNetWorthTrend,
  computeTagSummaries
} from './statsService';
import { computeDescriptiveStats } from '../utils/sciChartTheme';

describe('statsService 进阶分析（标签汇总、消费日历、多月收支与净资产趋势）', () => {
  let testDb: QingJiDB;

  beforeEach(async () => {
    testDb = new QingJiDB(`test_analytics_${Math.random().toString(36).slice(2)}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('交易 #标签 规范化与跨分类专项事件汇总准确（含退款冲减）', async () => {
    expect(normalizeTransactionTags([' #云南旅行 ', '云南旅行', '#618', ''])).toEqual(['云南旅行', '618']);

    await createTransaction(
      {
        type: 'expense',
        amountCents: 120000,
        categoryId: 'cat_s_fun_travel',
        accountId: 'acc_alipay',
        date: '2026-10-01',
        note: '机票',
        tags: ['#云南旅行']
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 35000,
        categoryId: 'cat_s_fun_dining',
        accountId: 'acc_wechat',
        date: '2026-10-03',
        note: '菌子火锅',
        tags: ['云南旅行', '聚餐']
      },
      testDb
    );
    await createTransaction(
      {
        type: 'refund',
        amountCents: 15000,
        categoryId: 'cat_s_fun_travel',
        accountId: 'acc_alipay',
        date: '2026-10-04',
        note: '退改签差价',
        tags: ['云南旅行']
      },
      testDb
    );

    const txs = await testDb.transactions.toArray();
    const summaries = computeTagSummaries(txs);
    const trip = summaries.find((s) => s.tag === '云南旅行')!;
    expect(trip).toBeTruthy();
    expect(trip.netExpenseCents).toBe(140000); // 1200 + 350 - 150
    expect(trip.count).toBe(3);
    expect(trip.firstDate).toBe('2026-10-01');
    expect(trip.lastDate).toBe('2026-10-04');
  });

  it('月度消费日历与零消费日打卡不误把未来日期算作零消费', async () => {
    await createTransaction(
      {
        type: 'expense',
        amountCents: 5000,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-01',
        note: '午饭'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 30000,
        categoryId: 'cat_s_shop_online',
        accountId: 'acc_alipay',
        date: '2026-12-03',
        note: '耳机'
      },
      testDb
    );

    const txs = await testDb.transactions.toArray();
    // 假设今天是 2026-12-05：已过 5 天，其中 1日、3日有消费，2日、4日、5日共 3 天零消费
    const cal = computeMonthlyCalendarStats('2026-12', txs, '2026-12-05');
    expect(cal.elapsedDays).toBe(5);
    expect(cal.zeroSpendDays).toBe(3);
    expect(cal.totalExpenseCents).toBe(35000);
    expect(cal.dailyAvgExpenseCents).toBe(7000);
    expect(cal.maxExpenseDay).toEqual({ date: '2026-12-03', day: 3, amountCents: 30000 });
    expect(cal.days[5].isFuture).toBe(true); // 12-06 是未来
    expect(cal.days[5].isZeroSpend).toBe(false);
  });

  it('多月收支对比、储蓄率与净资产曲线与账户流水严格一致', async () => {
    await createTransaction(
      {
        type: 'income',
        amountCents: 1000000,
        categoryId: 'cat_s_inc_salary',
        accountId: 'acc_bank',
        date: '2026-10-10',
        note: '10月工资'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 400000,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_bank',
        date: '2026-10-15',
        note: '10月开销'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'income',
        amountCents: 1000000,
        categoryId: 'cat_s_inc_salary',
        accountId: 'acc_bank',
        date: '2026-11-10',
        note: '11月工资'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 200000,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_bank',
        date: '2026-11-20',
        note: '11月开销'
      },
      testDb
    );

    const [txs, accs, entries] = await Promise.all([
      testDb.transactions.toArray(),
      testDb.accounts.toArray(),
      testDb.ledgerEntries.toArray()
    ]);

    const cmp = computeMultiMonthComparison('2026-12', 3, txs);
    expect(cmp.points.map((p) => p.month)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(cmp.points[0].savingsRatePercent).toBe(60); // (10000-4000)/10000
    expect(cmp.points[1].savingsRatePercent).toBe(80); // (10000-2000)/10000
    expect(cmp.points[2].savingsRatePercent).toBeNull();
    expect(cmp.overallSavingsRatePercent).toBe(70); // (20000-6000)/20000

    const nw = computeNetWorthTrend('2026-12', 3, accs, entries);
    expect(nw.points.map((p) => p.netWorthCents)).toEqual([600000, 1400000, 1400000]);
    expect(nw.deltaCents).toBe(800000);
  });

  it('每日明细卡片内严格按「大分类 → 小分类」聚集排序', async () => {
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1800,
        categoryId: 'cat_s_fun_drink', // 吃喝玩乐 · 奶茶咖啡
        accountId: 'acc_wechat',
        date: '2026-12-28',
        time: '09:00',
        note: '美式咖啡'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 2500,
        categoryId: 'cat_s_daily_meals', // 日常支出 · 三餐
        accountId: 'acc_wechat',
        date: '2026-12-28',
        time: '12:00',
        note: '午饭'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 3200,
        categoryId: 'cat_s_fun_snack', // 吃喝玩乐 · 零食甜品
        accountId: 'acc_alipay',
        date: '2026-12-28',
        time: '15:00',
        note: '蛋糕'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1500,
        categoryId: 'cat_s_daily_meals', // 日常支出 · 三餐
        accountId: 'acc_wechat',
        date: '2026-12-28',
        time: '18:30',
        note: '晚饭'
      },
      testDb
    );
    await createTransaction(
      {
        type: 'expense',
        amountCents: 500,
        categoryId: 'cat_s_daily_transit', // 日常支出 · 公共交通
        accountId: 'acc_wechat',
        date: '2026-12-28',
        time: '19:30',
        note: '地铁'
      },
      testDb
    );

    const [txs, cats] = await Promise.all([testDb.transactions.toArray(), testDb.categories.toArray()]);
    const catMap = new Map(cats.map((c) => [c.id, c]));
    const sorted = sortDailyTransactionsByCategory(txs, catMap, 'desc');

    // 日常支出(三餐两笔聚在一起 → 公共交通) -> 吃喝玩乐(零食甜品 → 奶茶咖啡)
    expect(sorted.map((t) => t.note)).toEqual(['晚饭', '午饭', '地铁', '蛋糕', '美式咖啡']);
  });

  it('SCI 描述性统计（Mean ± SD 与 Median / IQR）计算准确', () => {
    const empty = computeDescriptiveStats([]);
    expect(empty.n).toBe(0);
    expect(empty.mean).toBe(0);

    const stats = computeDescriptiveStats([10, 20, 30, 40, 50]);
    expect(stats.n).toBe(5);
    expect(stats.mean).toBe(30);
    expect(Number(stats.sd.toFixed(2))).toBe(15.81);
    expect(stats.median).toBe(30);
    expect(stats.q1).toBe(20);
    expect(stats.q3).toBe(40);
    expect(stats.iqr).toBe(20);
  });
});
