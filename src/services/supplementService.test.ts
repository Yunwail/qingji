import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { QingJiDB, ensureDatabaseInitialized } from '../db/database';
import { createConsumable, updateConsumable } from './consumableService';
import {
  batchSyncConsumablesToHealth,
  buildSupplementHeatmap,
  checkInAllRemainingToday,
  checkInSupplement,
  computeHealthSupplementsOverview,
  computeSupplementItemStats,
  createDefaultPlanForCategory,
  deleteSupplementCheckInLog,
  getDailyDoseProgress,
  getSupplementVerbMeta,
  isExternalCareItem,
  isLikelyCountOnlyMedicine,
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
    const { item: fishAfterOne } = await checkInSupplement(fishOil.id, { date: '2026-10-03', time: '08:30' }, testDb);

    expect(fishAfterOne.usedCount).toBe(10); // 5次 × 2粒 = 10粒
    const fishProgToday = getDailyDoseProgress(fishAfterOne, '2026-10-03');
    expect(fishProgToday.takenTimes).toBe(1);
    expect(fishProgToday.targetTimes).toBe(2);
    expect(fishProgToday.isDone).toBe(false);

    // 一键全打今日剩余：应仅补打鱼油第 2 次（不重复打 VD3，不碰 PRN 布洛芬）
    const batchRes = await checkInAllRemainingToday('2026-10-03', testDb);
    expect(batchRes.checkedCount).toBe(1);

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

  it('supports deleting any single check-in log (including historical & caffeine-linked) and count-only medicines', async () => {
    const testDb = new QingJiDB(`test_supp_countonly_${Date.now()}_${Math.random()}`);
    await ensureDatabaseInitialized(testDb);

    expect(isLikelyCountOnlyMedicine('玻璃酸钠滴眼液')).toBe(true);
    expect(isLikelyCountOnlyMedicine('糠酸莫米松鼻喷雾剂')).toBe(true);
    expect(isLikelyCountOnlyMedicine('莫匹罗星软膏')).toBe(true);
    expect(isLikelyCountOnlyMedicine('维生素 D3')).toBe(false);

    // 验证外用 vs 口服动词判定（严禁仅凭 ml 或 次 误判口服液/咖啡液）
    expect(isExternalCareItem({ name: '酮康唑洗剂', categoryLabel: '药品医疗' }, { unitName: 'ml' })).toBe(true);
    expect(getSupplementVerbMeta({ name: '酮康唑洗剂', categoryLabel: '药品医疗' }, { unitName: 'ml' }).actionVerb).toBe('使用');
    expect(getSupplementVerbMeta({ name: '酮康唑洗剂', categoryLabel: '药品医疗' }, { unitName: 'ml' }).supplyVerb).toBe('够用');
    expect(isExternalCareItem({ name: '双黄连口服液', categoryLabel: '药品医疗' }, { unitName: 'ml' })).toBe(false);
    expect(isExternalCareItem({ name: 'costa咖啡液', categoryLabel: '饮品咖啡' }, { unitName: 'ml' })).toBe(false);
    expect(getSupplementVerbMeta({ name: '维生素 D3', categoryLabel: '维生素补剂' }, { unitName: '粒' }).actionVerb).toBe('服用');

    expect(createDefaultPlanForCategory('药品医疗', '玻璃酸钠滴眼液').unitName).toBe('滴');
    expect(createDefaultPlanForCategory('药品医疗', '莫匹罗星软膏').unitName).toBe('次');

    // 1. 未知总数 · 只记次数药品（如滴眼液）
    const eyeDrops = await createConsumable(
      {
        name: '海露滴眼液',
        categoryLabel: '药品医疗',
        totalAmountCents: 6000,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-10-01',
        openedDate: '2026-10-01',
        totalUnits: undefined,
        healthPlan: {
          scheduleType: 'prn',
          timesPerDay: 1,
          dosePerTime: 1,
          unitName: '次',
          timeSlots: ['any']
        }
      },
      testDb
    );

    await checkInSupplement(eyeDrops.id, { date: '2026-10-01', time: '09:00' }, testDb);
    await checkInSupplement(eyeDrops.id, { date: '2026-10-02', time: '14:30' }, testDb);
    const { item: after3 } = await checkInSupplement(eyeDrops.id, { date: '2026-10-03', time: '21:15' }, testDb);

    const stats3 = computeSupplementItemStats(after3, '2026-10-03', 30);
    expect(stats3.isCountOnly).toBe(true);
    expect(stats3.totalCheckInTimes).toBe(3);
    expect(stats3.remainingUnits).toBeNull();
    expect(stats3.remainingDaysByPlan).toBeNull();
    expect(stats3.costPerUseCents).toBe(2000); // 60元 / 3次 = 20元/次

    // 不会为无总数药品误报低库存预警
    const overview = computeHealthSupplementsOverview([after3], '2026-10-03');
    expect(overview.alerts.some((a) => a.kind === 'low_stock')).toBe(false);

    // 2. 精准删除中间那条历史打卡（10-02）
    const oct2Log = after3.usageLogs.find((l) => l.date === '2026-10-02')!;
    expect(oct2Log).toBeDefined();
    const afterDeleteMiddle = await deleteSupplementCheckInLog(eyeDrops.id, oct2Log.id, testDb);
    expect(afterDeleteMiddle.usageLogs).toHaveLength(2);
    expect(afterDeleteMiddle.usedCount).toBe(2);
    expect(afterDeleteMiddle.usageLogs.some((l) => l.date === '2026-10-02')).toBe(false);

    const stats2 = computeSupplementItemStats(afterDeleteMiddle, '2026-10-03', 30);
    expect(stats2.totalCheckInTimes).toBe(2);
    expect(stats2.costPerUseCents).toBe(3000); // 60元 / 2次 = 30元/次

    // 3. 验证联动咖啡因的单条删除会同步删除 drinkLogs，且把固定总数切换回未知总数可清空 totalUnits
    const coffeeSupp = await createConsumable(
      {
        name: '咖啡因片',
        categoryLabel: '维生素补剂',
        totalAmountCents: 3000,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-10-01',
        totalUnits: 30,
        caffeineSync: {
          enabled: true,
          caffeineMgPerUse: 100,
          volumeMlPerUse: 0,
          drinkCategory: 'coffee'
        }
      },
      testDb
    );
    const { item: logged } = await checkInSupplement(coffeeSupp.id, { date: '2026-10-03', time: '10:00' }, testDb);
    expect(logged.usageLogs[0].linkedDrinkLogId).toBeTruthy();
    expect(await testDb.drinkLogs.count()).toBe(1);

    await deleteSupplementCheckInLog(coffeeSupp.id, logged.usageLogs[0].id, testDb);
    expect(await testDb.drinkLogs.count()).toBe(0);
    const afterDelCoffee = (await testDb.consumables.get(coffeeSupp.id))!;
    expect(afterDelCoffee.usedCount).toBe(0);
    expect(afterDelCoffee.remainingPercent).toBe(100);

    // 固定总数切换为「未知总数·只记次数」
    const switched = await updateConsumable(coffeeSupp.id, { totalUnits: undefined }, testDb);
    expect(switched.totalUnits).toBeUndefined();

    await testDb.delete();
  });

  it('tracks 45-day streak without 30-day truncation and assigns distinct slots on checkInAllRemainingToday', async () => {
    const testDb = new QingJiDB(`test_supp_streak45_${Date.now()}_${Math.random()}`);
    await ensureDatabaseInitialized(testDb);

    // 1. 构造连续 45 天打卡记录（2026-10-01 ~ 2026-11-14）
    const startDate = '2026-10-01';
    const logs45 = Array.from({ length: 45 }, (_, idx) => {
      const d = new Date(2026, 9, 1 + idx);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return {
        id: `u_${idx}`,
        date: `${yyyy}-${mm}-${dd}`,
        time: '08:30',
        slot: 'morning' as const,
        count: 1,
        createdAt: d.getTime()
      };
    });
    const endDate = logs45[44].date; // 2026-11-14

    const longSupp = await createConsumable(
      {
        name: '综合维生素',
        categoryLabel: '维生素补剂',
        totalAmountCents: 0, // 同时验证 0 元赠品
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: startDate,
        openedDate: startDate,
        totalUnits: 100,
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
    await testDb.consumables.update(longSupp.id, { usedCount: 45, usageLogs: logs45 });
    const loaded = (await testDb.consumables.get(longSupp.id))!;

    const st = computeSupplementItemStats(loaded, endDate, 30);
    expect(st.currentStreak).toBe(45);
    expect(st.costPerDayByPlanCents).toBeNull();
    expect(st.costPerUseCents).toBeNull();

    const overview = computeHealthSupplementsOverview([loaded], endDate);
    expect(overview.overallStreakDays).toBe(45);

    // 2. 一键全打对每日 2 次（早 + 晚）分配不同时段，并在达总粒数时报告 reachedItems
    const dualSlot = await createConsumable(
      {
        name: '钙片',
        categoryLabel: '维生素补剂',
        totalAmountCents: 5000,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-12-01',
        openedDate: '2026-12-01',
        totalUnits: 2,
        healthPlan: {
          scheduleType: 'daily',
          timesPerDay: 2,
          dosePerTime: 1,
          unitName: '片',
          timeSlots: ['morning', 'evening']
        }
      },
      testDb
    );
    const batch = await checkInAllRemainingToday('2026-12-01', testDb);
    expect(batch.checkedCount).toBeGreaterThanOrEqual(2);
    expect(batch.reachedItems.some((r) => r.id === dualSlot.id)).toBe(true);

    const dualAfter = (await testDb.consumables.get(dualSlot.id))!;
    const slotsRecorded = dualAfter.usageLogs.map((l) => l.slot);
    expect(slotsRecorded).toContain('morning');
    expect(slotsRecorded).toContain('evening');

    await testDb.delete();
  });
});
