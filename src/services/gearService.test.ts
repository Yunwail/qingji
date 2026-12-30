import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import {
  addGearExtraCost,
  computeGearMetrics,
  computeGearOverview,
  createGearItem,
  formatDurationLabel,
  logGearUsage,
  SECONDHAND_INCOME_CATEGORY_ID,
  undoLastGearUsage,
  updateGearStatus
} from './gearService';

describe('gearService（装备资产全生命周期与日均成本）', () => {
  let testDb: QingJiDB;

  beforeEach(async () => {
    testDb = new QingJiDB(`test_gear_${Math.random().toString(36).slice(2)}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('总投入（含配件保养）、服役天数、日均成本与回本目标计算准确', async () => {
    const bike = await createGearItem(
      {
        name: '捷安特公路车',
        categoryLabel: '自行车/骑行',
        purchasePriceCents: 350000, // ¥3,500
        purchaseDate: '2026-01-01',
        warrantyEndDate: '2027-01-10',
        targetDailyCents: 1000 // 目标降到 ¥10/天
      },
      testDb
    );

    // 追加配件头盔 ¥300 + 保养换胎 ¥200 => 总投入 ¥4,000
    await addGearExtraCost(bike.id, { title: '头盔与水壶架', amountCents: 30000, date: '2026-01-05' }, testDb);
    const updated = await addGearExtraCost(
      bike.id,
      { title: '换外胎保养', amountCents: 20000, date: '2026-06-01' },
      testDb
    );

    // 2026-01-01 到 2026-12-28 共 362 天
    const m = computeGearMetrics(updated, '2026-12-28');
    expect(m.extraCostCents).toBe(50000);
    expect(m.totalInvestedCents).toBe(400000);
    expect(m.netCostCents).toBe(400000);
    expect(m.usedDays).toBe(362);
    expect(m.costPerDayCents).toBe(Math.round(400000 / 362)); // ~1105 分 = ¥11.05/天
    expect(m.warrantyStatus).toBe('expiring_soon'); // 距离 2027-01-10 仅 13 天
    expect(m.daysUntilWarrantyEnd).toBe(13);
    expect(m.targetRequiredDays).toBe(400); // ¥4000 / ¥10 = 400 天
    expect(m.targetRemainingDays).toBe(38);
    expect(m.targetReached).toBe(false);
    expect(formatDurationLabel(428)).toBe('1年2个月');
  });

  it('出二手回血定格持有天数与真实净日均成本，并可同步记入闲置变现收入', async () => {
    const laptop = await createGearItem(
      {
        name: 'MacBook Pro 14',
        categoryLabel: '电脑办公',
        purchasePriceCents: 1200000, // ¥12,000
        purchaseDate: '2025-01-01',
        syncTransaction: true,
        accountId: 'acc_alipay'
      },
      testDb
    );

    expect(laptop.transactionId).toBeTruthy();

    // 2025-01-01 到 2026-01-01 共 366 天，出二手回血 ¥7,000 => 净成本 ¥5,000
    const sold = await updateGearStatus(
      laptop.id,
      {
        status: 'sold',
        retiredDate: '2026-01-01',
        resalePriceCents: 700000,
        syncResaleIncome: true,
        accountId: 'acc_alipay'
      },
      testDb
    );

    // 就算之后过了很久（2026-12-28），已出二手的持有天数和日均依然定格在 2026-01-01
    const m = computeGearMetrics(sold, '2026-12-28');
    expect(m.usedDays).toBe(366);
    expect(m.resaleCents).toBe(700000);
    expect(m.netCostCents).toBe(500000);
    expect(m.costPerDayCents).toBe(Math.round(500000 / 366));

    // 验证同步生成了「闲置变现」收入账单
    const incomeTx = await testDb.transactions.get(sold.resaleTransactionId!);
    expect(incomeTx?.type).toBe('income');
    expect(incomeTx?.categoryId).toBe(SECONDHAND_INCOME_CATEGORY_ID);
    expect(incomeTx?.amountCents).toBe(700000);

    // 总览统计验证
    const overview = computeGearOverview([sold], '2026-12-28');
    expect(overview.soldCount).toBe(1);
    expect(overview.activeCount).toBe(0);
    expect(overview.totalResaleRecoveredCents).toBe(700000);
  });

  it('按次打卡与撤回正常计算单次成本', async () => {
    const cam = await createGearItem(
      {
        name: '富士微单相机',
        categoryLabel: '摄影器材',
        purchasePriceCents: 800000,
        purchaseDate: '2026-12-01'
      },
      testDb
    );

    await logGearUsage(cam.id, { count: 1, date: '2026-12-10' }, testDb);
    const logged = await logGearUsage(cam.id, { count: 3, date: '2026-12-20' }, testDb);
    expect(logged.usedCount).toBe(4);
    expect(computeGearMetrics(logged, '2026-12-28').costPerUseCents).toBe(200000);

    const undone = await undoLastGearUsage(cam.id, testDb);
    expect(undone.usedCount).toBe(1);
    expect(computeGearMetrics(undone, '2026-12-28').costPerUseCents).toBe(800000);
  });

  it('出二手后恢复服役支持原子回滚变现收入并清理残余引用，且拦截超上限金额', async () => {
    const pad = await createGearItem(
      {
        name: 'iPad Air',
        categoryLabel: '数码电子',
        purchasePriceCents: 450000,
        purchaseDate: '2026-01-01'
      },
      testDb
    );

    const sold = await updateGearStatus(
      pad.id,
      {
        status: 'sold',
        retiredDate: '2026-06-01',
        resalePriceCents: 300000,
        syncResaleIncome: true,
        accountId: 'acc_alipay'
      },
      testDb
    );
    const resaleTxId = sold.resaleTransactionId!;
    expect(resaleTxId).toBeTruthy();
    expect(await testDb.transactions.get(resaleTxId)).toBeDefined();

    // 恢复服役并勾选撤销原变现收入
    const restored = await updateGearStatus(
      pad.id,
      { status: 'active', rollbackResaleTx: true },
      testDb
    );
    expect(restored.status).toBe('active');
    expect(restored.resalePriceCents).toBeUndefined();
    expect(restored.resaleTransactionId).toBeUndefined();
    expect(await testDb.transactions.get(resaleTxId)).toBeUndefined();
    expect(await testDb.ledgerEntries.where('transactionId').equals(resaleTxId).count()).toBe(0);

    // 金额超上限拦截
    await expect(
      createGearItem(
        {
          name: '天价装备',
          categoryLabel: '数码电子',
          purchasePriceCents: MAX_AMOUNT_CENTS + 1,
          purchaseDate: '2026-01-01'
        },
        testDb
      )
    ).rejects.toThrow();
    await expect(
      addGearExtraCost(
        pad.id,
        { title: '天价配件', amountCents: MAX_AMOUNT_CENTS + 1, date: '2026-07-01' },
        testDb
      )
    ).rejects.toThrow();
  });
});
