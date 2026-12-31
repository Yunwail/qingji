import { beforeEach, describe, expect, it } from 'vitest';
import {
  ensureDatabaseInitialized,
  getCustomDrinkPresets,
  getDrinkResistLogs,
  QingJiDB
} from '../db/database';
import {
  addDrinkResistLog,
  applySugarLevelAdjustment,
  buildConsumedTimestamp,
  computeCaffeineRealtimeSnapshot,
  computeDailyCaffeineTrend,
  computeDrinkHealthStats,
  computeDrinkPeriodSummary,
  computeSingleDoseCaffeineMg,
  createDrinkLog,
  deleteCustomDrinkPreset,
  deleteDrinkLog,
  deleteDrinkResistLog,
  DRINK_PRESETS,
  getNextBedtimeTimestamp,
  inferFullSugarBaseG,
  resolveCaffeineSettings,
  resolveDrinkHealthInfo,
  saveCustomDrinkPreset,
  simulateAdditionalDrink,
  updateDrinkLog
} from './drinkService';
import { MAX_AMOUNT_CENTS } from '../utils/money';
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

  it('饮品健康红/黄/绿分级：代糖碳酸归黄灯且默认不扣红灯配额，支持开关管控、糖度换算、连胜锚点与备份恢复', async () => {
    // 1. 核验内置 54 款预设全部具备合法 healthTier 与 sugarG，且特殊饮品未一刀切误标
    expect(DRINK_PRESETS.length).toBe(54);
    for (const p of DRINK_PRESETS) {
      expect(['clean', 'moderate', 'unhealthy']).toContain(p.healthTier);
      expect(p.sugarG).toBeGreaterThanOrEqual(0);
    }
    const zeroCoke = DRINK_PRESETS.find((p) => p.id === 'preset_coke_zero_500')!;
    const genki = DRINK_PRESETS.find((p) => p.id === 'preset_genki_480')!;
    const teaPi = DRINK_PRESETS.find((p) => p.id === 'preset_tea_pi_500')!;
    const orientalLeaf = DRINK_PRESETS.find((p) => p.id === 'preset_oriental_leaf_500')!;
    expect(zeroCoke.healthTier).toBe('moderate');
    expect(zeroCoke.sugarG).toBe(0);
    expect(genki.healthTier).toBe('moderate');
    expect(teaPi.healthTier).toBe('unhealthy'); // 高糖瓶装果茶绝不误判为绿灯
    expect(orientalLeaf.healthTier).toBe('clean');

    // 2. 糖度切换换算：奶茶切三分糖降为黄灯，0g 黑咖切全糖不算出 0g
    const lowBoba = applySugarLevelAdjustment(42, 'unhealthy', 'low', 'milk_tea');
    expect(lowBoba.healthTier).toBe('moderate');
    expect(lowBoba.sugarG).toBe(Math.round(42 * 0.35));

    const sweetCoffee = applySugarLevelAdjustment(0, 'clean', 'full', 'coffee');
    expect(sweetCoffee.sugarG).toBeGreaterThan(0);

    // 3. 历史无字段旧记录自动推断
    const legacyCoke = resolveDrinkHealthInfo({ name: '无糖可乐', category: 'soda_bottled' });
    expect(legacyCoke.healthTier).toBe('moderate');
    expect(legacyCoke.sugarG).toBe(0);

    const legacyVita = resolveDrinkHealthInfo({ name: '维他柠檬茶', category: 'soda_bottled' });
    expect(legacyVita.healthTier).toBe('unhealthy');
    expect(legacyVita.sugarG).toBeGreaterThan(25);

    // 4. 冷启动空库：连胜必须为 0（绝不虚报连胜）
    const emptyStats = computeDrinkHealthStats([], [], undefined, '2026-12-30');
    expect(emptyStats.cleanStreakDays).toBe(0);

    // 5. 录入多天饮品：2026-12-28(周一) 喝红灯冰红茶，2026-12-29(周二) 喝黄灯无糖可乐 + 绿灯美式，2026-12-30(周三) 喝绿灯东方树叶
    await createDrinkLog(
      {
        name: '康师傅冰红茶 (500ml 瓶装)',
        category: 'soda_bottled',
        date: '2026-12-28',
        time: '15:00',
        caffeineMg: 40,
        volumeMl: 500,
        priceCents: 350
      },
      testDb
    );
    await createDrinkLog(
      {
        name: '无糖可口可乐 (500ml 瓶装)',
        category: 'soda_bottled',
        date: '2026-12-29',
        time: '12:00',
        caffeineMg: 50,
        volumeMl: 500,
        priceCents: 350
      },
      testDb
    );
    await createDrinkLog(
      {
        name: '瑞幸 冰美式 (大杯)',
        category: 'coffee',
        date: '2026-12-29',
        time: '14:00',
        caffeineMg: 180,
        volumeMl: 480,
        priceCents: 990
      },
      testDb
    );
    await createDrinkLog(
      {
        name: '东方树叶 茉莉/乌龙/青柑普洱 (500ml)',
        category: 'tea',
        date: '2026-12-30',
        time: '10:00',
        caffeineMg: 85,
        volumeMl: 500,
        priceCents: 500
      },
      testDb
    );

    const resist = await addDrinkResistLog(
      {
        drinkName: '喜茶 烤黑糖波波',
        savedSugarG: 42,
        savedPriceCents: 1900,
        replacedWith: '无糖可口可乐 (500ml 瓶装)',
        date: '2026-12-30'
      },
      testDb
    );

    const logs = await testDb.drinkLogs.toArray();
    const resists = await getDrinkResistLogs(testDb);

    // 默认口径：黄灯无糖可乐不消耗红灯周配额；周配额 1/2；最近红灯在 12-28，截至 12-30 控糖连胜 = 2 天
    const defaultStats = computeDrinkHealthStats(
      logs,
      resists,
      { weeklyUnhealthyDrinkLimit: 2, dailySugarLimitG: 25, countModerateAsUnhealthy: false },
      '2026-12-30'
    );
    expect(defaultStats.weekUnhealthyCount).toBe(1);
    expect(defaultStats.weekModerateCount).toBe(1);
    expect(defaultStats.weekCleanCount).toBe(2);
    expect(defaultStats.weekControlledCount).toBe(1);
    expect(defaultStats.weekRemainingQuota).toBe(1);
    expect(defaultStats.cleanStreakDays).toBe(2);
    expect(defaultStats.resistCount).toBe(1);
    expect(defaultStats.resistSavedSugarG).toBe(42);
    expect(defaultStats.resistSavedPriceCents).toBe(1900);

    // 30 天矩阵优先级验证：12-28=unhealthy, 12-29=moderate (黄>绿), 12-30=clean
    const m28 = defaultStats.matrix30d.find((c) => c.date === '2026-12-28')!;
    const m29 = defaultStats.matrix30d.find((c) => c.date === '2026-12-29')!;
    const m30 = defaultStats.matrix30d.find((c) => c.date === '2026-12-30')!;
    expect(m28.status).toBe('unhealthy');
    expect(m29.status).toBe('moderate');
    expect(m30.status).toBe('clean');

    // 开启 countModerateAsUnhealthy 后：黄灯也计入周管控（2/2），最近管控日在 12-29，连胜降为 1 天
    const strictStats = computeDrinkHealthStats(
      logs,
      resists,
      { weeklyUnhealthyDrinkLimit: 2, dailySugarLimitG: 25, countModerateAsUnhealthy: true },
      '2026-12-30'
    );
    expect(strictStats.weekControlledCount).toBe(2);
    expect(strictStats.weekRemainingQuota).toBe(0);
    expect(strictStats.cleanStreakDays).toBe(1);

    // 6. 备份导出与恢复完整保留 drinkResistLogs 与健康分级字段
    const backupJson = await exportBackupJson(testDb);
    const freshDb = new QingJiDB(`test_drink_health_restore_${Date.now()}`);
    await ensureDatabaseInitialized(freshDb);
    await restoreBackupJson(backupJson, freshDb);

    const restoredResists = await getDrinkResistLogs(freshDb);
    expect(restoredResists).toHaveLength(1);
    expect(restoredResists[0].savedSugarG).toBe(42);
    const restoredLogs = await freshDb.drinkLogs.toArray();
    expect(restoredLogs.some((l) => l.healthTier === 'unhealthy' && (l.sugarG ?? 0) >= 40)).toBe(true);

    // 7. 删除克制记录可正常撤销
    await deleteDrinkResistLog(resist.id, freshDb);
    expect(await getDrinkResistLogs(freshDb)).toHaveLength(0);
  });

  it('inferFullSugarBaseG 修正非全糖预设甜度基准，入参校验拦截非法日期/时间/金额/账户，且 deleteDrinkLog 回滚消耗品库存', async () => {
    // 1. 霸王茶姬伯牙绝弦（默认 low / 18g）反推全糖基准约 51g，切全糖显著升糖、切三分糖不被二次打折
    const boya = DRINK_PRESETS.find((p) => p.id === 'preset_chagee_boya_m')!;
    const boyaHealth = resolveDrinkHealthInfo(boya);
    const fullBase = inferFullSugarBaseG(boyaHealth.sugarG, boyaHealth.sugarLevel);
    expect(fullBase).toBe(51); // Math.round(18 / 0.35)

    const fullBoya = applySugarLevelAdjustment(fullBase, boyaHealth.healthTier, 'full', boya.category);
    expect(fullBoya.sugarG).toBe(51);
    expect(fullBoya.healthTier).toBe('unhealthy');

    const lowBoya = applySugarLevelAdjustment(fullBase, boyaHealth.healthTier, 'low', boya.category);
    expect(lowBoya.sugarG).toBe(18);
    expect(lowBoya.healthTier).toBe('moderate');

    // 2. createDrinkLog / updateDrinkLog 入参校验与无品牌不污染商户名
    await expect(
      createDrinkLog(
        {
          name: '测试饮品',
          category: 'coffee',
          date: '2026-02-31',
          time: '10:00',
          caffeineMg: 100,
          volumeMl: 300
        },
        testDb
      )
    ).rejects.toThrow('日期格式无效');

    await expect(
      createDrinkLog(
        {
          name: '测试饮品',
          category: 'coffee',
          date: '2026-12-30',
          time: '25:99',
          caffeineMg: 100,
          volumeMl: 300
        },
        testDb
      )
    ).rejects.toThrow('时间格式无效');

    await expect(
      createDrinkLog(
        {
          name: '测试饮品',
          category: 'coffee',
          date: '2026-12-30',
          time: '10:00',
          caffeineMg: 100,
          volumeMl: 300,
          priceCents: MAX_AMOUNT_CENTS + 1
        },
        testDb
      )
    ).rejects.toThrow('金额数值无效或超出安全范围');

    await expect(
      createDrinkLog(
        {
          name: '测试饮品',
          category: 'coffee',
          date: '2026-12-30',
          time: '10:00',
          caffeineMg: 100,
          volumeMl: 300,
          priceCents: 1500,
          syncToLedger: true,
          accountId: 'acc_not_exist'
        },
        testDb
      )
    ).rejects.toThrow('活跃扣款账户');

    // 无品牌自定义饮品同步记账时，不得把饮品全名写入 tx.merchant
    const unbranded = await createDrinkLog(
      {
        name: '自制冰滴耶加雪菲',
        category: 'coffee',
        date: '2026-12-30',
        time: '11:00',
        caffeineMg: 120,
        volumeMl: 300,
        priceCents: 1200,
        syncToLedger: true,
        accountId: 'acc_wechat'
      },
      testDb
    );
    const linkedTx = await testDb.transactions.get(unbranded.linkedTransactionId!);
    expect(linkedTx?.merchant).toBeUndefined();

    await expect(updateDrinkLog(unbranded.id, { time: '99:00' }, testDb)).rejects.toThrow('时间格式无效');

    // 3. 从饮品侧直接删除消耗品同步生成的 DrinkLog，应原子回滚消耗品 usedCount / usageLogs / remainingPercent
    const cons = await createConsumable(
      {
        name: '隅田川浓缩液',
        categoryLabel: '食品饮品',
        totalAmountCents: 4000,
        trackingMode: 'usage',
        startImmediately: true,
        purchaseDate: '2026-12-20',
        totalUnits: 10,
        caffeineSync: {
          enabled: true,
          caffeineMgPerUse: 85,
          volumeMlPerUse: 250,
          drinkCategory: 'coffee'
        }
      },
      testDb
    );
    await logConsumableUsage(cons.id, { date: '2026-12-30', time: '09:00', count: 2 }, testDb);
    const afterUse = (await testDb.consumables.get(cons.id))!;
    expect(afterUse.usedCount).toBe(2);
    expect(afterUse.remainingPercent).toBe(80);
    const syncedDrinkId = afterUse.usageLogs[0].linkedDrinkLogId!;
    expect(syncedDrinkId).toBeTruthy();

    await deleteDrinkLog(syncedDrinkId, testDb);
    expect(await testDb.drinkLogs.get(syncedDrinkId)).toBeUndefined();
    const afterRollback = (await testDb.consumables.get(cons.id))!;
    expect(afterRollback.usedCount).toBe(0);
    expect(afterRollback.usageLogs).toHaveLength(0);
    expect(afterRollback.remainingPercent).toBe(100);
  });
});
