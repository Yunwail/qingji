import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { QingJiDB, ensureDatabaseInitialized } from '../db/database';
import {
  buildSleepTimestamps,
  computeBedtimeCaffeineForSleep,
  computeObjectiveSleepScore,
  computePersonalHrBaseline,
  parseHuaweiVisionJson,
  reclassifyAllStoredSleepRecords,
  upsertSleepRecord
} from './sleepService';
import { classifyHRCurveType, classifyHRCurveWithReason } from '../utils/huaweiSleepDigitizer';
import { createDrinkLog } from './drinkService';
import { exportBackupJson, restoreBackupJson } from './importExportService';

describe('sleepService & Huawei Image 2 calibration logic', () => {
  it('handles midnight-crossing and post-midnight sleep timestamps accurately', () => {
    // 23:40 入睡 -> 次日 07:30 醒来（归属 10-28）
    const cross = buildSleepTimestamps('2026-10-28', '23:40', '07:30');
    expect((cross.wakeUpAt - cross.fallAsleepAt) / 60_000).toBe(470);
    expect(new Date(cross.fallAsleepAt).getDate()).toBe(27);
    expect(new Date(cross.wakeUpAt).getDate()).toBe(28);

    // 00:34 入睡 -> 同日 08:25 醒来（归属 10-28）
    const post = buildSleepTimestamps('2026-10-28', '00:34', '08:25');
    expect((post.wakeUpAt - post.fallAsleepAt) / 60_000).toBe(471);
    expect(new Date(post.fallAsleepAt).getDate()).toBe(28);
  });

  it('parses Huawei Image 2 vision JSON robustly including exact-hour format and null fields', () => {
    const oct27 = parseHuaweiVisionJson(
      '```json\n{"date":"10月27日 周二","hours":6,"minutes":0,"xAxisTicks":["00:00","02:00","04:00","06:00"],"minHr":52,"maxHr":73,"minSpo2":93,"maxSpo2":99,"deepPct":null,"awakeCount":null}\n```',
      '2026-11-01'
    );
    expect(oct27.date).toBe('2026-10-27');
    expect(oct27.totalSleepMinutes).toBe(360);
    expect(oct27.xAxisTicks).toEqual(['00:00', '02:00', '04:00', '06:00']);
    expect(oct27.minHr).toBe(52);
    expect(oct27.maxHr).toBe(73);
    expect(oct27.minSpo2).toBe(93);
    expect(oct27.deepPct).toBeUndefined();

    const oct28 = parseHuaweiVisionJson(
      '{"date":"2026-10-28","durationText":"7小时28分钟","xAxisTicks":["23:00","01:00","03:00","05:00","07:00"],"minHr":"49","maxHr":"79","minSpo2":97,"maxSpo2":99}',
      '2026-11-01'
    );
    expect(oct28.date).toBe('2026-10-28');
    expect(oct28.totalSleepMinutes).toBe(448);
    expect(oct28.minHr).toBe(49);
    expect(oct28.maxHr).toBe(79);
  });

  it('classifies all 4 overnight HR recovery curve types accurately', () => {
    expect(
      classifyHRCurveType({
        minHr: 49,
        maxHr: 79,
        avgHr: 57.5,
        first2hAvgHr: 57.4,
        nadirFraction: 0.4,
        awakeCount: 2,
        spikeCount: 2,
        personalMinHrBaseline: 50
      })
    ).toBe('hammock');

    expect(
      classifyHRCurveType({
        minHr: 52,
        maxHr: 73,
        avgHr: 59,
        first2hAvgHr: 60.5,
        nadirFraction: 0.35,
        awakeCount: 0,
        spikeCount: 1,
        personalMinHrBaseline: 50
      })
    ).toBe('downward_slope');

    expect(
      classifyHRCurveType({
        minHr: 56,
        maxHr: 80,
        avgHr: 63,
        first2hAvgHr: 64,
        nadirFraction: 0.5,
        awakeCount: 1,
        spikeCount: 1,
        personalMinHrBaseline: 50
      })
    ).toBe('elevated');

    expect(
      classifyHRCurveType({
        minHr: 50,
        maxHr: 84,
        avgHr: 60,
        first2hAvgHr: 60,
        nadirFraction: 0.45,
        awakeCount: 3,
        spikeCount: 5,
        personalMinHrBaseline: 50
      })
    ).toBe('fragmented');
  });

  it('classifies Dec 30 real-world mid-night spike curve as fragmented (never hammock) and detects classic early_dip', async () => {
    // 1. 模拟 12 月 30 日实测曲线：01:00 入睡，03:00 早谷 48 bpm -> 04:00 剧烈骤升至 69 bpm -> 后半夜 55~64 bpm 锯齿波动，仅清醒 1 次
    const dec30Bpms = [
      58, 56, 54, 53, 52, 51, 50, 49, 48, 49, 50, 51, // 01:00~03:00 早谷探底
      50, 49, 53, 69, 64, 56, 62, 57, 63, 55, 64, 58, // 03:00~06:00 中段 04:00 骤升 +20 bpm + 锯齿波动
      62, 57, 61, 59, 63, 60, 65, 68                  // 06:00~08:00 后半夜高位与醒来
    ];
    const dec30Series = dec30Bpms.map((bpm, idx) => ({
      offsetMin: Math.round((idx / (dec30Bpms.length - 1)) * 420),
      bpm
    }));
    const dec30Res = classifyHRCurveWithReason({
      minHr: 48,
      maxHr: 69,
      avgHr: 57.2,
      first2hAvgHr: 53.0,
      nadirFraction: 0.25,
      awakeCount: 1,
      spikeCount: 2,
      personalMinHrBaseline: 49,
      hrSeries: dec30Series,
      fallAsleepTime: '01:00'
    });
    expect(dec30Res.curveType).not.toBe('hammock');
    expect(dec30Res.curveType).toBe('fragmented');
    expect(dec30Res.reason).toContain('骤升');

    // 2. 经典早谷反弹（early_dip）：前半夜 02:30 平滑探底 49 bpm，后半夜平滑抬头至 57~59 bpm，无剧烈骤升、0 次清醒
    const earlyDipBpms = [
      55, 53, 52, 51, 50, 49, 49, 50, 51, 52, 53, 54,
      55, 56, 56, 57, 57, 58, 58, 57, 58, 59, 58, 59,
      58, 59, 60, 62
    ];
    const earlyDipSeries = earlyDipBpms.map((bpm, idx) => ({
      offsetMin: Math.round((idx / (earlyDipBpms.length - 1)) * 420),
      bpm
    }));
    const earlyDipRes = classifyHRCurveWithReason({
      minHr: 49,
      maxHr: 62,
      avgHr: 55.0,
      first2hAvgHr: 51.8,
      nadirFraction: 0.22,
      awakeCount: 0,
      spikeCount: 0,
      personalMinHrBaseline: 49,
      hrSeries: earlyDipSeries,
      fallAsleepTime: '00:30'
    });
    expect(earlyDipRes.curveType).toBe('early_dip');
    expect(earlyDipRes.reason).toContain('反弹');

    // 3. 验证历史记录一键重算分型能把旧误判的 hammock 纠正为 fragmented
    const testDb = new QingJiDB(`test_reclassify_${Date.now()}_${Math.random()}`);
    await ensureDatabaseInitialized(testDb);
    await upsertSleepRecord(
      {
        date: '2026-12-30',
        fallAsleepTime: '01:00',
        wakeUpTime: '08:00',
        totalSleepMinutes: 420,
        deepPct: 21,
        lightPct: 61,
        remPct: 18,
        awakeCount: 1,
        minHr: 48,
        maxHr: 69,
        avgHr: 57.2,
        first2hAvgHr: 53.0,
        hrCurveType: 'hammock',
        hrSeries: dec30Series,
        source: 'huawei_img2'
      },
      testDb
    );
    const reclass = await reclassifyAllStoredSleepRecords(testDb);
    expect(reclass.checked).toBe(1);
    expect(reclass.updated).toBe(1);
    const updatedRec = await testDb.sleepRecords.where('date').equals('2026-12-30').first();
    expect(updatedRec?.hrCurveType).toBe('fragmented');
    expect(updatedRec?.hrCurveReason).toBeTruthy();
  });

  it('computes objective sleep score, personal HR baseline, bedtime caffeine, and backup roundtrip', async () => {
    const testDb = new QingJiDB(`test_sleep_${Date.now()}_${Math.random()}`);
    await ensureDatabaseInitialized(testDb);

    // 下午 18:00 喝一杯 180mg 瑞幸冰美式，次日 01:00 入睡（约 7 小时后）
    await createDrinkLog(
      {
        name: '瑞幸冰美式',
        category: 'coffee',
        date: '2026-10-27',
        time: '18:00',
        caffeineMg: 180,
        volumeMl: 480,
        priceCents: 990,
        syncToLedger: false
      },
      testDb
    );

    const rec = await upsertSleepRecord(
      {
        date: '2026-10-28',
        fallAsleepTime: '01:00',
        wakeUpTime: '08:28',
        totalSleepMinutes: 448,
        deepPct: 21,
        lightPct: 61,
        remPct: 18,
        awakeCount: 2,
        deepContinuity: 68,
        minHr: 49,
        maxHr: 79,
        deepSleepAvgHr: 54.8,
        hrCurveType: 'hammock',
        minSpo2: 97,
        maxSpo2: 99,
        source: 'huawei_img2'
      },
      testDb
    );

    expect(rec.deepMinutes).toBe(94);
    expect(rec.sleepScore).toBeGreaterThanOrEqual(80);

    // 同日期再次保存应原地更新而非产生重复行
    await upsertSleepRecord(
      {
        date: '2026-10-28',
        fallAsleepTime: '00:34',
        wakeUpTime: '08:25',
        totalSleepMinutes: 448,
        deepPct: 21,
        lightPct: 61,
        remPct: 18,
        awakeCount: 2,
        minHr: 49,
        maxHr: 79
      },
      testDb
    );
    const allSleep = await testDb.sleepRecords.toArray();
    expect(allSleep.length).toBe(1);
    expect(allSleep[0].fallAsleepTime).toBe('00:34');

    const drinks = await testDb.drinkLogs.toArray();
    const bedtimeMg = computeBedtimeCaffeineForSleep(allSleep[0], drinks, 5.0);
    // 18:00 -> 00:34 约 6.57h，180 * 0.5^(6.57/5) ≈ 72mg
    expect(bedtimeMg).toBeGreaterThan(60);
    expect(bedtimeMg).toBeLessThan(85);

    // 补录多晚测试基线计算
    await upsertSleepRecord(
      {
        date: '2026-10-27',
        fallAsleepTime: '01:11',
        wakeUpTime: '07:11',
        totalSleepMinutes: 360,
        deepPct: 26,
        lightPct: 64,
        remPct: 10,
        awakeCount: 0,
        minHr: 52,
        maxHr: 73
      },
      testDb
    );
    await upsertSleepRecord(
      {
        date: '2026-10-26',
        fallAsleepTime: '00:50',
        wakeUpTime: '07:50',
        totalSleepMinutes: 420,
        deepPct: 24,
        lightPct: 58,
        remPct: 18,
        awakeCount: 0,
        minHr: 50,
        maxHr: 74
      },
      testDb
    );

    const baseline = computePersonalHrBaseline(await testDb.sleepRecords.toArray());
    expect(baseline.baselineMinHr).toBe(50);

    // 客观评分边界检查
    const lowScore = computeObjectiveSleepScore({
      totalSleepMinutes: 270,
      deepPct: 10,
      remPct: 8,
      awakeCount: 4,
      deepContinuity: 50
    });
    expect(lowScore).toBeLessThan(65);

    // 备份 & 恢复完整保留 sleepRecords
    const backup = await exportBackupJson(testDb);
    await testDb.sleepRecords.clear();
    expect(await testDb.sleepRecords.count()).toBe(0);
    await restoreBackupJson(backup, testDb);
    expect(await testDb.sleepRecords.count()).toBe(3);

    await testDb.delete();
  });

  it('enforces single-record-per-day on date change, validates time/HR/SpO2, and resolves cross-year leap day', async () => {
    // 1. 跨年闰日解析（2025-01-05 解析「2月29日」应回落至 2024-02-29）
    const leap = parseHuaweiVisionJson('{"date":"2月29日","hours":7,"minutes":15}', '2025-01-05');
    expect(leap.date).toBe('2024-02-29');

    // 2. 编辑已有记录改到冲突日期必须抛错
    const testDb = new QingJiDB(`test_sleep_guard_${Date.now()}_${Math.random()}`);
    await ensureDatabaseInitialized(testDb);
    const r1 = await upsertSleepRecord(
      {
        date: '2026-12-28',
        fallAsleepTime: '00:30',
        wakeUpTime: '07:30',
        totalSleepMinutes: 420,
        deepPct: 24,
        lightPct: 58,
        remPct: 18,
        awakeCount: 0
      },
      testDb
    );
    await upsertSleepRecord(
      {
        date: '2026-12-29',
        fallAsleepTime: '01:00',
        wakeUpTime: '08:00',
        totalSleepMinutes: 420,
        deepPct: 22,
        lightPct: 60,
        remPct: 18,
        awakeCount: 1
      },
      testDb
    );

    await expect(
      upsertSleepRecord(
        {
          id: r1.id,
          date: '2026-12-29',
          fallAsleepTime: '00:30',
          wakeUpTime: '07:30',
          totalSleepMinutes: 420,
          deepPct: 24,
          lightPct: 58,
          remPct: 18,
          awakeCount: 0
        },
        testDb
      )
    ).rejects.toThrow('已有睡眠记录');

    // 3. 非法时间与心率/血氧倒挂拦截
    await expect(
      upsertSleepRecord(
        {
          date: '2026-12-30',
          fallAsleepTime: '25:00',
          wakeUpTime: '08:00',
          totalSleepMinutes: 420,
          deepPct: 22,
          lightPct: 60,
          remPct: 18,
          awakeCount: 0
        },
        testDb
      )
    ).rejects.toThrow('时间格式无效');

    await expect(
      upsertSleepRecord(
        {
          date: '2026-12-30',
          fallAsleepTime: '00:30',
          wakeUpTime: '08:00',
          totalSleepMinutes: 420,
          deepPct: 22,
          lightPct: 60,
          remPct: 18,
          awakeCount: 0,
          minHr: 80,
          maxHr: 60
        },
        testDb
      )
    ).rejects.toThrow('最低心率不能高于最高心率');

    await expect(
      upsertSleepRecord(
        {
          date: '2026-12-30',
          fallAsleepTime: '00:30',
          wakeUpTime: '08:00',
          totalSleepMinutes: 420,
          deepPct: 22,
          lightPct: 60,
          remPct: 18,
          awakeCount: 0,
          minSpo2: 99,
          maxSpo2: 95
        },
        testDb
      )
    ).rejects.toThrow('最低血氧不能高于最高血氧');

    await testDb.delete();
  });
});
