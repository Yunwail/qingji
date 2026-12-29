import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, getCustomDrinkPresets, QingJiDB } from '../db/database';
import {
  buildConsumedTimestamp,
  computeCaffeineRealtimeSnapshot,
  computeDailyCaffeineTrend,
  computeDrinkPeriodSummary,
  computeSingleDoseCaffeineMg,
  createDrinkLog,
  deleteCustomDrinkPreset,
  deleteDrinkLog,
  DRINK_PRESETS,
  getNextBedtimeTimestamp,
  resolveCaffeineSettings,
  saveCustomDrinkPreset,
  simulateAdditionalDrink
} from './drinkService';
import { createConsumable, logConsumableUsage, undoLastConsumableUsage } from './consumableService';
import { exportBackupJson, restoreBackupJson } from './importExportService';

describe('drinkService 饮料摄入与咖啡因药代动力学引擎', () => {
  let testDb: QingJiDB;

  beforeEach(async () => {
    testDb = new QingJiDB(`test_drink_${Math.random().toString(36).slice(2)}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('Bateman 药代动力学模型：约 45 分钟达峰，随后严格按 5h 半衰期衰减', () => {
    const t0 = computeSingleDoseCaffeineMg(150, 0, 5.0);
    const t15m = computeSingleDoseCaffeineMg(150, 0.25, 5.0);
    const t45m = computeSingleDoseCaffeineMg(150, 0.76, 5.0);
    const t5h45m = computeSingleDoseCaffeineMg(150, 5.76, 5.0);
    const t10h45m = computeSingleDoseCaffeineMg(150, 10.76, 5.0);

    expect(t0).toBe(0);
    expect(t15m).toBeGreaterThan(80);
    expect(t45m).toBeGreaterThan(t15m);
    expect(t45m).toBeGreaterThan(130);
    expect(t45m).toBeLessThanOrEqual(150);
    // 过一个半衰期（5h）后约减半，过两个半衰期（10h）后约为 1/4
    expect(t5h45m / t45m).toBeCloseTo(0.5, 1);
    expect(t10h45m / t45m).toBeCloseTo(0.25, 1);
  });

  it('跨午夜入睡时间（默认 01:00）与防失眠模拟预测精准', () => {
    // 场景 1：白天 14:00 -> 目标入睡应是次日 01:00
    const afternoon = buildConsumedTimestamp('2026-12-29', '14:00');
    const bed1 = getNextBedtimeTimestamp(afternoon, '01:00');
    expect(bed1).toBe(buildConsumedTimestamp('2026-12-30', '01:00'));

    // 场景 2：凌晨 00:25 -> 目标入睡应是当日 01:00（35 分钟后）
    const afterMidnight = buildConsumedTimestamp('2026-12-30', '00:25');
    const bed2 = getNextBedtimeTimestamp(afterMidnight, '01:00');
    expect(bed2).toBe(buildConsumedTimestamp('2026-12-30', '01:00'));

    // 场景 3：晚上 21:00 模拟再喝一杯 180mg 瑞幸冰美式，到凌晨 01:00（4 小时后）必然高于 50mg 阈值
    const night21 = buildConsumedTimestamp('2026-12-29', '21:00');
    const settings = resolveCaffeineSettings({ caffeineBedtime: '01:00', caffeineSleepThresholdMg: 50 });
    const sim = simulateAdditionalDrink([], 180, night21, night21, settings);
    expect(sim.exceedsSleepThreshold).toBe(true);
    expect(sim.projectedBedtimeMg).toBeGreaterThan(90);
    expect(sim.projectedSafeSleepAtMs).not.toBeNull();
  });

  it('支持联动记账、无糖可乐预设、跨杯叠加曲线与 SCI 周期三线表统计', async () => {
    // 确认内置预设包含无糖可乐 500ml 瓶装
    const zeroCoke = DRINK_PRESETS.find((p) => p.id === 'preset_coke_zero_500');
    expect(zeroCoke).toBeTruthy();
    expect(zeroCoke!.caffeineMg).toBe(50);

    const log1 = await createDrinkLog(
      {
        name: '无糖可口可乐 (500ml 瓶装)',
        brand: '可口可乐',
        category: 'soda_bottled',
        date: '2026-12-29',
        time: '12:00',
        caffeineMg: 50,
        volumeMl: 500,
        priceCents: 350,
        syncToLedger: true,
        accountId: 'acc_wechat'
      },
      testDb
    );

    const log2 = await createDrinkLog(
      {
        name: '瑞幸 冰美式 (大杯)',
        brand: '瑞幸',
        category: 'coffee',
        date: '2026-12-29',
        time: '14:00',
        caffeineMg: 180,
        volumeMl: 480,
        priceCents: 990,
        syncToLedger: false
      },
      testDb
    );

    expect(log1.linkedTransactionId).toBeTruthy();
    expect(log2.linkedTransactionId).toBeUndefined();

    // 验证同步写入了消费账单（分类为奶茶咖啡 cat_s_fun_drink）
    const txs = await testDb.transactions.toArray();
    expect(txs).toHaveLength(1);
    expect(txs[0].categoryId).toBe('cat_s_fun_drink');
    expect(txs[0].amountCents).toBe(350);

    const logs = await testDb.drinkLogs.toArray();
    const now15 = buildConsumedTimestamp('2026-12-29', '15:00');
    const snap = computeCaffeineRealtimeSnapshot(logs, now15, resolveCaffeineSettings());
    expect(snap.todayIntakeMg).toBe(230);
    expect(snap.todayVolumeMl).toBe(980);
    expect(snap.todayCount).toBe(2);
    expect(snap.currentMg).toBeGreaterThan(180);
    expect(snap.curve.length).toBeGreaterThan(90);

    const stats = computeDrinkPeriodSummary(logs, 7, '2026-12-29');
    expect(stats.totalCount).toBe(2);
    expect(stats.totalCaffeineMg).toBe(230);
    expect(stats.totalSpendCents).toBe(1340);
    expect(stats.centsPer100MgCaffeine).toBe(Math.round((1340 / 230) * 100));

    const daily14 = computeDailyCaffeineTrend(logs, 14, '2026-12-29');
    expect(daily14).toHaveLength(14);
    expect(daily14[13].date).toBe('2026-12-29');
    expect(daily14[13].caffeineMg).toBe(230);
    expect(daily14[13].count).toBe(2);

    await deleteDrinkLog(log2.id, testDb);
    expect(await testDb.drinkLogs.count()).toBe(1);
  });

  it('支持自定义饮品预设库持久化，以及速溶/浓缩咖啡消耗品打卡双向联动咖啡因与撤回', async () => {
    // 1. 自定义饮品预设 CRUD + 备份恢复
    const custom = await saveCustomDrinkPreset(
      {
        name: '三顿半 4号冷萃 (1颗)',
        brand: '三顿半',
        category: 'coffee',
        caffeineMg: 90,
        volumeMl: 300,
        defaultPriceCents: 600
      },
      testDb
    );
    expect((await getCustomDrinkPresets(testDb)).length).toBe(1);

    // 2. 新建带咖啡因同步的浓缩咖啡液消耗品
    const cons = await createConsumable(
      {
        name: '永璞闪萃黑咖啡液',
        categoryLabel: '食品饮品',
        totalAmountCents: 7900,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-12-20',
        totalUnits: 20,
        caffeineSync: {
          enabled: true,
          caffeineMgPerUse: 110,
          volumeMlPerUse: 250,
          drinkCategory: 'coffee'
        }
      },
      testDb
    );

    // 打卡使用 1 颗 -> 自动同步生成 110mg、0元（不重复记账）的 DrinkLog
    const res1 = await logConsumableUsage(cons.id, { date: '2026-12-29', time: '09:30', count: 1 }, testDb);
    expect(res1.syncedCaffeineMg).toBe(110);
    expect(res1.item.usedCount).toBe(1);
    const drinksAfter = await testDb.drinkLogs.toArray();
    expect(drinksAfter).toHaveLength(1);
    expect(drinksAfter[0].caffeineMg).toBe(110);
    expect(drinksAfter[0].priceCents).toBe(0);
    expect(drinksAfter[0].linkedConsumableId).toBe(cons.id);

    // 备份恢复保留 customDrinkPresets 与 caffeineSync
    const backup = await exportBackupJson(testDb);
    await testDb.consumables.clear();
    await testDb.drinkLogs.clear();
    await deleteCustomDrinkPreset(custom.id, testDb);
    expect((await getCustomDrinkPresets(testDb)).length).toBe(0);

    await restoreBackupJson(backup, testDb);
    expect((await getCustomDrinkPresets(testDb)).length).toBe(1);
    const restoredCons = await testDb.consumables.get(cons.id);
    expect(restoredCons?.caffeineSync?.caffeineMgPerUse).toBe(110);

    // 撤回最近一次消耗品使用 -> 联动删除对应 DrinkLog
    await undoLastConsumableUsage(cons.id, testDb);
    expect(await testDb.drinkLogs.count()).toBe(0);
    expect((await testDb.consumables.get(cons.id))?.usedCount).toBe(0);
  });
});
