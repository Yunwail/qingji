import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { QingJiDB, ensureDatabaseInitialized } from '../db/database';
import { createConsumable } from './consumableService';
import {
  batchSyncConsumablesToHealth,
  buildSupplementHeatmap,
  checkInAllRemainingToday,
  checkInSupplement,
  computeHealthSupplementsOverview,
  computeSupplementItemStats,
  getDailyDoseProgress,
  undoSupplementCheckInForDate,
  unsyncConsumableFromHealth
} from './supplementService';
import { exportBackupJson, restoreBackupJson } from './importExportService';

describe('supplementService & Consumables-Health bidirectional sync', () => {
  it('supports daily single/multi-dose check-ins, PRN meds, undo, streak/adherence, batch sync and backup roundtrip', async () => {
    const testDb = new QingJiDB(`test_supp_${Date.now()}_${Math.random()}`);
    await ensureDatabaseInitialized(testDb);

    // 1. 新建维生素 D3（每日1次×1粒，自动同步健康）
    const vd3 = await createConsumable(
      {
        name: '维生素 D3',
        categoryLabel: '维生素补剂',
        totalAmountCents: 6000,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-10-01',
        openedDate: '2026-10-01',
        totalUnits: 60,
        healthPlan: {
          scheduleType: 'daily',
          timesPerDay: 1,
          dosePerTime: 1,
          unitName: '粒',
          timeSlots: ['morning']
        }
      },
      testDb
    );
    expect(vd3.syncToHealth).toBe(true);

    // 2. 新建鱼油（每日2次×2粒）
    const fishOil = await createConsumable(
      {
        name: '深海鱼油',
        categoryLabel: '维生素补剂',
        totalAmountCents: 12000,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-10-01',
        openedDate: '2026-10-01',
        totalUnits: 120,
        healthPlan: {
          scheduleType: 'daily',
          timesPerDay: 2,
          dosePerTime: 2,
          unitName: '粒',
          timeSlots: ['morning', 'evening']
        }
      },
      testDb
    );

    // 3. 新建普通消耗品（未同步）并用「一键勾选批量同步」导入为按需用药（布洛芬）
    const ibuprofen = await createConsumable(
      {
        name: '布洛芬缓释胶囊',
        categoryLabel: '生活日用',
        totalAmountCents: 2400,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-10-01',
        openedDate: '2026-10-01',
        expiryDate: '2026-10-15',
        totalUnits: 24
      },
      testDb
    );
    expect(ibuprofen.syncToHealth).toBeFalsy();

    const syncedCount = await batchSyncConsumablesToHealth(
      [
        {
          id: ibuprofen.id,
          scheduleType: 'prn',
          timesPerDay: 1,
          dosePerTime: 1,
          unitName: '粒',
          timeSlots: ['any']
        }
      ],
      testDb
    );
    expect(syncedCount).toBe(1);

    // 4. 连续 3 天打卡（10-01, 10-02, 10-03）
    await checkInSupplement(vd3.id, { date: '2026-10-01', time: '08:30' }, testDb);
    await checkInSupplement(vd3.id, { date: '2026-10-02', time: '08:40' }, testDb);
    await checkInSupplement(vd3.id, { date: '2026-10-03', time: '09:00' }, testDb);

    // 鱼油 10-01/10-02 每日 2 次每次 2 粒（每天扣 4 粒），10-03 先打 1 次
    await checkInSupplement(fishOil.id, { date: '2026-10-01', time: '08:30' }, testDb);
    await checkInSupplement(fishOil.id, { date: '2026-10-01', time: '19:30' }, testDb);
    await checkInSupplement(fishOil.id, { date: '2026-10-02', time: '08:30' }, testDb);
    await checkInSupplement(fishOil.id, { date: '2026-10-02', time: '19:30' }, testDb);
    const fishAfterOne = await checkInSupplement(fishOil.id, { date: '2026-10-03', time: '08:30' }, testDb);

    expect(fishAfterOne.usedCount).toBe(10); // 5次 × 2粒 = 10粒
    const fishProgToday = getDailyDoseProgress(fishAfterOne, '2026-10-03');
    expect(fishProgToday.takenTimes).toBe(1);
    expect(fishProgToday.targetTimes).toBe(2);
    expect(fishProgToday.isDone).toBe(false);

    // 一键全打今日剩余：应仅补打鱼油第 2 次（不重复打 VD3，不碰 PRN 布洛芬）
    const batchChecked = await checkInAllRemainingToday('2026-10-03', testDb);
    expect(batchChecked).toBe(1);

    // PRN 布洛芬临时吃 1 粒，不影响每日全勤率
    await checkInSupplement(ibuprofen.id, { date: '2026-10-03', time: '16:20' }, testDb);

    const allAfter = (await testDb.consumables.toArray()).filter((i) => i.syncToHealth);
    const overview = computeHealthSupplementsOverview(allAfter, '2026-10-03');
    expect(overview.dailyTotalCount).toBe(2);
    expect(overview.dailyCompletedToday).toBe(2);
    expect(overview.dailyRemainingToday).toBe(0);
    expect(overview.prnCount).toBe(1);
    expect(overview.prnTakenTodayCount).toBe(1);
    expect(overview.overallStreakDays).toBe(3);
    expect(overview.overallAdherence30d).toBe(100);
    // 布洛芬 2026-10-15 到期，距 10-03 仅 12 天应触发临期预警
    expect(overview.alerts.some((a) => a.itemId === ibuprofen.id && a.kind === 'expiring_soon')).toBe(true);

    // 验证单品统计 & 撤销打卡准确回退粒数
    const fishNow = (await testDb.consumables.get(fishOil.id))!;
    expect(fishNow.usedCount).toBe(12); // 6次 × 2粒 = 12粒
    const fishStats = computeSupplementItemStats(fishNow, '2026-10-03', 30);
    expect(fishStats.adherencePct).toBe(100);
    expect(fishStats.currentStreak).toBe(3);
    expect(fishStats.remainingUnits).toBe(108);
    expect(fishStats.remainingDaysByPlan).toBe(27); // 108 / 4 = 27天

    const fishUndone = await undoSupplementCheckInForDate(fishOil.id, '2026-10-03', testDb);
    expect(fishUndone.usedCount).toBe(10);

    // 热力图验证
    const heat = buildSupplementHeatmap(allAfter, 'all', '2026-10-03', 7);
    expect(heat).toHaveLength(7);
    expect(heat[heat.length - 1].level).toBe(2);

    // 备份 & 恢复完整保留 syncToHealth、healthPlan 与打卡时间戳
    const json = await exportBackupJson(testDb);
    await testDb.consumables.clear();
    await restoreBackupJson(json, testDb);
    const restoredFish = await testDb.consumables.get(fishOil.id);
    expect(restoredFish?.syncToHealth).toBe(true);
    expect(restoredFish?.healthPlan?.timesPerDay).toBe(2);
    expect(restoredFish?.healthPlan?.dosePerTime).toBe(2);

    // 移出健康同步不删除原消耗品
    await unsyncConsumableFromHealth(ibuprofen.id, testDb);
    const ibuAfterUnsync = await testDb.consumables.get(ibuprofen.id);
    expect(ibuAfterUnsync).toBeDefined();
    expect(ibuAfterUnsync?.syncToHealth).toBe(false);

    await testDb.delete();
  });
});
