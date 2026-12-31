import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  computeConsumableMetrics,
  computeConsumablesOverview,
  createConsumable,
  deleteConsumable,
  deleteConsumableUsageLog,
  finishConsumable,
  logConsumableUsage,
  openConsumable,
  reopenConsumable,
  undoLastConsumableUsage,
  updateConsumable,
  updateConsumableRemainingPercent
} from './consumableService';
import { getAccountCurrentBalance } from './ledgerService';
import { exportBackupJson, restoreBackupJson } from './importExportService';

let testDb: QingJiDB;
let seq = 0;

describe('Consumable lifecycle & per-day / per-use cost tracking', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiConsumableTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('tracks unopened -> opened -> usage check-ins -> undo -> finished -> reopen with exact daily and per-use costs', async () => {
    // 1. 买了一盒 10 片面膜 150 元（先囤货未开封，同时同步记一笔消费）
    const mask = await createConsumable(
      {
        name: '补水面膜',
        categoryLabel: '护肤美妆',
        totalAmountCents: 15000,
        trackingMode: 'usage',
        startImmediately: false,
        purchaseDate: '2026-12-01',
        totalUnits: 10,
        syncTransaction: true,
        accountId: 'acc_alipay',
        expenseCategoryId: 'cat_s_daily_goods'
      },
      testDb
    );
    expect(mask.status).toBe('unopened');
    expect(await getAccountCurrentBalance('acc_alipay', testDb)).toBe(-15000);

    let m = computeConsumableMetrics(mask, '2026-12-05');
    expect(m.usedDays).toBe(0);
    expect(m.costPerDayCents).toBeNull();
    expect(m.plannedUnitCostCents).toBe(1500); // 预计 15 元/片

    // 2. 12 月 10 日开启使用
    const opened = await openConsumable(mask.id, '2026-12-10', testDb);
    expect(opened.status).toBe('in_use');
    expect(opened.openedDate).toBe('2026-12-10');

    // 3. 打卡使用 3 次 + 再打卡 2 次（共 5 次）
    await logConsumableUsage(mask.id, { date: '2026-12-10', count: 3 }, testDb);
    const { item: after5, reachedTotalUnits } = await logConsumableUsage(
      mask.id,
      { date: '2026-12-14', count: 2 },
      testDb
    );
    expect(after5.usedCount).toBe(5);
    expect(reachedTotalUnits).toBe(false);

    // 12月10日~12月14日共 5 天（含当天），日均 30 元/天，单次 30 元/次
    m = computeConsumableMetrics(after5, '2026-12-14');
    expect(m.usedDays).toBe(5);
    expect(m.costPerDayCents).toBe(3000);
    expect(m.costPerUseCents).toBe(3000);
    expect(m.remainingUnits).toBe(5);
    expect(m.unitProgressPercent).toBe(50);

    // 撤回最近一次打卡（减 2 次 -> 剩 3 次）
    const afterUndo = await undoLastConsumableUsage(mask.id, testDb);
    expect(afterUndo.usedCount).toBe(3);

    // 4. 12月19日标记耗尽（12月10日~12月19日共 10 天 -> 最终日均 15 元/天）
    const finished = await finishConsumable(mask.id, '2026-12-19', testDb);
    expect(finished.status).toBe('finished');
    m = computeConsumableMetrics(finished, '2026-12-28');
    expect(m.usedDays).toBe(10);
    expect(m.costPerDayCents).toBe(1500);
    expect(m.costPerUseCents).toBe(5000); // 150 / 3 = 50 元/次

    // 禁止耗尽日期早于开启日期
    await expect(finishConsumable(mask.id, '2026-12-09', testDb)).rejects.toThrow();

    // 误点耗尽可恢复使用
    const reopened = await reopenConsumable(mask.id, testDb);
    expect(reopened.status).toBe('in_use');

    const overview = computeConsumablesOverview([reopened], '2026-12-19');
    expect(overview.inUseCount).toBe(1);
    expect(overview.activeDailyBurnCents).toBe(1500);

    // JSON 备份与恢复
    const backup = await exportBackupJson(testDb);
    await testDb.consumables.clear();
    await restoreBackupJson(backup, testDb);
    expect(await testDb.consumables.count()).toBe(1);
  });

  it('infers total uses, final per-use cost, remaining days, and restock alert when combining check-ins with visual remaining %', async () => {
    // 买一瓶 120 元洗发水不知道能用几次
    const shampoo = await createConsumable(
      {
        name: '氨基酸洗发水',
        categoryLabel: '洗护清洁',
        totalAmountCents: 12000,
        trackingMode: 'daily',
        startImmediately: true,
        purchaseDate: '2026-12-01',
        openedDate: '2026-12-01',
        habitUsesPerWeek: 3
      },
      testDb
    );

    // 用了 15 天（12月1日~12月15日），期间打卡了 10 次，此时肉眼看到剩 75%
    await logConsumableUsage(shampoo.id, { date: '2026-12-15', count: 10 }, testDb);
    const calibrated75 = await updateConsumableRemainingPercent(shampoo.id, 75, '2026-12-15', testDb);

    const m75 = computeConsumableMetrics(calibrated75, '2026-12-15');
    // 10 次用了 25% -> 推算整瓶 40 次、剩 30 次、预计最终每次 3 元
    expect(m75.estimatedTotalUses).toBe(40);
    expect(m75.estimatedRemainingUses).toBe(30);
    expect(m75.estimatedFinalCostPerUseCents).toBe(300);
    // 15 天用了 25% -> 推算总 60 天、剩 45 天、预计最终日均 2 元
    expect(m75.estimatedTotalDays).toBe(60);
    expect(m75.estimatedRemainingDays).toBe(45);
    expect(m75.estimatedFinalCostPerDayCents).toBe(200);
    expect(m75.needsRestock).toBe(false);

    // 校准到 25% 时自动触发快见底补货提醒
    const calibrated25 = await updateConsumableRemainingPercent(shampoo.id, 25, '2026-12-20', testDb);
    const m25 = computeConsumableMetrics(calibrated25, '2026-12-20');
    expect(m25.needsRestock).toBe(true);
  });

  it('tracks expiryDate with normal, expiring_soon (<=30d), and expired alerts for non-finished items', async () => {
    const item = await createConsumable(
      {
        name: '防晒霜',
        categoryLabel: '护肤美妆',
        totalAmountCents: 9900,
        trackingMode: 'daily',
        startImmediately: false,
        purchaseDate: '2026-06-01',
        expiryDate: '2027-01-10'
      },
      testDb
    );

    // 超过 30 天 -> normal
    expect(computeConsumableMetrics(item, '2026-11-01').expiryStatus).toBe('normal');
    // 剩余 13 天 -> expiring_soon
    const soon = computeConsumableMetrics(item, '2026-12-28');
    expect(soon.expiryStatus).toBe('expiring_soon');
    expect(soon.daysUntilExpiry).toBe(13);
    expect(computeConsumablesOverview([item], '2026-12-28').expiringOrExpiredCount).toBe(1);

    // 超过过期日 2 天 -> expired
    const exp = computeConsumableMetrics(item, '2027-01-12');
    expect(exp.expiryStatus).toBe('expired');
    expect(exp.daysUntilExpiry).toBe(-2);
  });

  it('propagates custom healthTier and sugarG from consumable caffeineSync into DrinkLog and preserves them in backup', async () => {
    const sweetLatte = await createConsumable(
      {
        name: '焦糖玛奇朵速溶',
        categoryLabel: '零食饮品',
        totalAmountCents: 4990,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-12-20',
        totalUnits: 12,
        caffeineSync: {
          enabled: true,
          caffeineMgPerUse: 65,
          volumeMlPerUse: 240,
          drinkCategory: 'coffee',
          healthTier: 'unhealthy',
          sugarG: 14.5
        }
      },
      testDb
    );

    const { syncedCaffeineMg } = await logConsumableUsage(
      sweetLatte.id,
      { date: '2026-12-21', time: '09:30', count: 2 },
      testDb
    );
    expect(syncedCaffeineMg).toBe(130);

    const logs = await testDb.drinkLogs.toArray();
    expect(logs).toHaveLength(1);
    expect(logs[0].healthTier).toBe('unhealthy');
    expect(logs[0].sugarG).toBe(29);
    expect(logs[0].linkedConsumableId).toBe(sweetLatte.id);

    const backup = await exportBackupJson(testDb);
    await testDb.consumables.clear();
    await restoreBackupJson(backup, testDb);
    const restored = await testDb.consumables.get(sweetLatte.id);
    expect(restored?.caffeineSync?.healthTier).toBe('unhealthy');
    expect(restored?.caffeineSync?.sugarG).toBe(14.5);
  });

  it('enforces finished guards, cascades linked drinkLogs on delete, recalculates remainingPercent on totalUnits/reopen, and clamps future openedDate', async () => {
    const coffee = await createConsumable(
      {
        name: '黑咖啡浓缩液',
        categoryLabel: '零食饮品',
        totalAmountCents: 6000,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-12-01',
        openedDate: '2026-12-20',
        totalUnits: 10,
        syncToHealth: true,
        healthPlan: {
          scheduleType: 'daily',
          timesPerDay: 1,
          dosePerTime: 1,
          unitName: '颗',
          timeSlots: ['morning']
        },
        caffeineSync: {
          enabled: true,
          caffeineMgPerUse: 80,
          volumeMlPerUse: 250,
          drinkCategory: 'coffee'
        },
        syncTransaction: true,
        accountId: 'acc_wechat',
        expenseCategoryId: 'cat_s_fun_drink'
      },
      testDb
    );

    // 未来开启日期应返回 usedDays = 0
    expect(computeConsumableMetrics(coffee, '2026-12-10').usedDays).toBe(0);

    // 打卡 4 次 -> 同步 1 条咖啡因记录
    const { item: after4 } = await logConsumableUsage(
      coffee.id,
      { date: '2026-12-21', time: '09:00', count: 4 },
      testDb
    );
    expect(await testDb.drinkLogs.count()).toBe(1);

    // 修改 totalUnits 10 -> 20，remainingPercent 重算为 (20-4)/20 = 80%，且关闭 syncToHealth 清空 healthPlan
    const updated = await updateConsumable(
      coffee.id,
      { totalUnits: 20, syncToHealth: false },
      testDb
    );
    expect(updated.remainingPercent).toBe(80);
    expect(updated.healthPlan).toBeUndefined();

    // 标记耗尽后禁止打卡，且删打卡日志保持 remainingPercent === 0
    await finishConsumable(coffee.id, '2026-12-25', testDb);
    await expect(logConsumableUsage(coffee.id, { count: 1 }, testDb)).rejects.toThrow('已耗尽');
    const afterDelLog = await deleteConsumableUsageLog(coffee.id, after4.usageLogs[0].id, testDb);
    expect(afterDelLog.remainingPercent).toBe(0);
    expect(await testDb.drinkLogs.count()).toBe(0);

    // 恢复使用后按 totalUnits 重算 remainingPercent（usedCount=0 -> 100%）
    const reopened = await reopenConsumable(coffee.id, testDb);
    expect(reopened.remainingPercent).toBe(100);

    // 再打卡一次后直接删除消耗品：联动清理 drinkLogs，保留历史消费账单
    await logConsumableUsage(coffee.id, { date: '2026-12-26', time: '10:00', count: 1 }, testDb);
    expect(await testDb.drinkLogs.count()).toBe(1);
    expect(await testDb.transactions.count()).toBe(1);

    await deleteConsumable(coffee.id, testDb);
    expect(await testDb.consumables.get(coffee.id)).toBeUndefined();
    expect(await testDb.drinkLogs.count()).toBe(0);
    expect(await testDb.transactions.count()).toBe(1);
  });

  it('allows zero-cost gift consumables without ledger sync, preserves in backup, and rejects zero-cost ledger sync', async () => {
    const gift = await createConsumable(
      {
        name: '赠品维生素C',
        categoryLabel: '维生素补剂',
        totalAmountCents: 0,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-12-20',
        openedDate: '2026-12-20',
        totalUnits: 30
      },
      testDb
    );
    expect(gift.totalAmountCents).toBe(0);
    const m = computeConsumableMetrics(gift, '2026-12-25');
    expect(m.costPerDayCents).toBeNull();
    expect(m.costPerUseCents).toBeNull();
    expect(m.plannedUnitCostCents).toBeNull();

    // 0 元消耗品备份导出与 Zod 恢复必须通过
    const backup = await exportBackupJson(testDb);
    await testDb.consumables.clear();
    await restoreBackupJson(backup, testDb);
    expect((await testDb.consumables.get(gift.id))?.totalAmountCents).toBe(0);

    // 勾选同步记账但总价为 0 时必须拦截
    await expect(
      createConsumable(
        {
          name: '无效同步赠品',
          categoryLabel: '维生素补剂',
          totalAmountCents: 0,
          trackingMode: 'usage',
          startImmediately: true,
          purchaseDate: '2026-12-20',
          syncTransaction: true,
          accountId: 'acc_wechat',
          expenseCategoryId: 'cat_s_other_med'
        },
        testDb
      )
    ).rejects.toThrow('同步记账时总金额必须大于 0');
  });
});
