import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  computeWishlistMetrics,
  computeWishlistOverview,
  createWishlistItem,
  deleteWishlistItem,
  dropWishlistItem,
  purchaseWishlistItem
} from './wishlistService';

describe('wishlistService 购买冷静期心愿单与拔草省钱统计', () => {
  let testDb: QingJiDB;

  beforeEach(async () => {
    testDb = new QingJiDB(`test_wishlist_${Math.random().toString(36).slice(2)}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('精准计算冷静倒计时、食堂/无糖可乐换算尺、预期日均成本及拔草省钱战绩', async () => {
    const item1 = await createWishlistItem(
      {
        name: '索尼 XM5 降噪耳机',
        estimatedPriceCents: 159900,
        targetType: 'gear',
        coolingDays: 7,
        expectedUseDays: 730,
        startDate: '2026-12-20',
        reason: '实验室降噪写论文'
      },
      testDb
    );

    const mDay2 = computeWishlistMetrics(item1, '2026-12-22');
    expect(mDay2.elapsedDays).toBe(2);
    expect(mDay2.remainingDays).toBe(5);
    expect(mDay2.isUnlocked).toBe(false);
    expect(mDay2.canteenMeals).toBe(107);
    expect(mDay2.zeroColas).toBe(457);
    expect(mDay2.projectedDailyCents).toBe(219); // 1599 / 730 ≈ 2.19

    const mDay7 = computeWishlistMetrics(item1, '2026-12-27');
    expect(mDay7.isUnlocked).toBe(true);
    expect(mDay7.remainingDays).toBe(0);

    // 成功拔草后应计入 savedByDroppingCents
    await dropWishlistItem(item1.id, '2026-12-27', testDb);
    const all = await testDb.wishlistItems.toArray();
    const overview = computeWishlistOverview(all, '2026-12-29');
    expect(overview.droppedCount).toBe(1);
    expect(overview.savedByDroppingCents).toBe(159900);
    expect(overview.coolingCount).toBe(0);
  });

  it('冷静期结束决定拿下，一键转化为装备资产并同步扣款记账', async () => {
    const wish = await createWishlistItem(
      {
        name: '机械键盘',
        estimatedPriceCents: 39900,
        targetType: 'gear',
        coolingDays: 3,
        expectedUseDays: 1095,
        startDate: '2026-12-20'
      },
      testDb
    );

    const purchased = await purchaseWishlistItem(
      wish.id,
      {
        finalPriceCents: 35900,
        purchaseDate: '2026-12-25',
        convertTo: 'gear',
        categoryLabel: '电脑办公',
        syncTransaction: true,
        accountId: 'acc_alipay'
      },
      testDb
    );

    expect(purchased.status).toBe('purchased');
    expect(purchased.linkedGearId).toBeTruthy();
    expect(purchased.linkedTransactionId).toBeTruthy();

    const gears = await testDb.gearItems.toArray();
    const txs = await testDb.transactions.toArray();
    expect(gears).toHaveLength(1);
    expect(gears[0].purchasePriceCents).toBe(35900);
    expect(txs).toHaveLength(1);
    expect(txs[0].amountCents).toBe(35900);

    await deleteWishlistItem(wish.id, testDb);
    expect(await testDb.wishlistItems.count()).toBe(0);
  });

  it('转化为消耗品并同步记账时自动兜底分类、禁止重复转化、且不污染商户名', async () => {
    const wishConsumable = await createWishlistItem(
      {
        name: '冷萃咖啡液 20颗装',
        estimatedPriceCents: 6900,
        targetType: 'consumable',
        coolingDays: 3,
        startDate: '2026-12-20'
      },
      testDb
    );

    const done = await purchaseWishlistItem(
      wishConsumable.id,
      {
        finalPriceCents: 5900,
        purchaseDate: '2026-12-24',
        convertTo: 'consumable',
        categoryLabel: '零食饮品',
        syncTransaction: true,
        accountId: 'acc_wechat'
      },
      testDb
    );
    expect(done.status).toBe('purchased');
    expect(done.linkedConsumableId).toBeTruthy();
    expect(done.linkedTransactionId).toBeTruthy();

    const tx = await testDb.transactions.get(done.linkedTransactionId!);
    expect(tx?.categoryId).toBe('cat_s_daily_goods');

    // 防重复转化
    await expect(
      purchaseWishlistItem(
        wishConsumable.id,
        {
          finalPriceCents: 5900,
          purchaseDate: '2026-12-24',
          convertTo: 'consumable',
          syncTransaction: true,
          accountId: 'acc_wechat'
        },
        testDb
      )
    ).rejects.toThrow('已拿下转化');

    // 转化为普通消费时不将商品名称写入 merchant
    const wishExp = await createWishlistItem(
      {
        name: '限定手办摆件',
        estimatedPriceCents: 19900,
        targetType: 'expense',
        coolingDays: 3,
        startDate: '2026-12-20'
      },
      testDb
    );
    const doneExp = await purchaseWishlistItem(
      wishExp.id,
      {
        finalPriceCents: 18900,
        purchaseDate: '2026-12-25',
        convertTo: 'expense',
        syncTransaction: true,
        accountId: 'acc_alipay'
      },
      testDb
    );
    const expTx = await testDb.transactions.get(doneExp.linkedTransactionId!);
    expect(expTx?.merchant).toBeUndefined();
  });
});
