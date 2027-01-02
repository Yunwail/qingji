import { describe, expect, it } from 'vitest';
import type { ConsumableItem, DailyCheckIn, DrinkLog, SleepRecord } from '../types';
import { buildSleepTimestamps } from './sleepService';
import { buildConsumedTimestamp } from './drinkService';
import { buildHealthContextSummary, generateLocalHealthAnalysis } from './aiHealthAnalysisService';

describe('aiHealthAnalysisService', () => {
  it('builds pure health context covering caffeine, sleep/HR, tolerance & supplements without finance leakage', () => {
    const { fallAsleepAt, wakeUpAt } = buildSleepTimestamps('2026-10-28', '00:34', '08:25');
    const sleep: SleepRecord = {
      id: 's1',
      date: '2026-10-28',
      fallAsleepTime: '00:34',
      wakeUpTime: '08:25',
      fallAsleepAt,
      wakeUpAt,
      totalSleepMinutes: 448,
      deepPct: 21,
      lightPct: 61,
      remPct: 18,
      deepMinutes: 94,
      lightMinutes: 273,
      remMinutes: 81,
      awakeCount: 2,
      minHr: 49,
      maxHr: 79,
      deepSleepAvgHr: 54.8,
      first2hAvgHr: 57.4,
      hrCurveType: 'hammock',
      minSpo2: 97,
      maxSpo2: 99,
      source: 'huawei_img2',
      note: '',
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    const drink: DrinkLog = {
      id: 'd1',
      name: '无糖可口可乐 (500ml 瓶装)',
      category: 'soda_bottled',
      date: '2026-10-27',
      time: '19:30',
      consumedAt: buildConsumedTimestamp('2026-10-27', '19:30'),
      caffeineMg: 50,
      volumeMl: 500,
      priceCents: 350,
      note: '',
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    const supp: ConsumableItem = {
      id: 'c1',
      name: '维生素 D3',
      categoryLabel: '维生素补剂',
      totalAmountCents: 8900,
      trackingMode: 'usage',
      status: 'in_use',
      purchaseDate: '2026-10-20',
      openedDate: '2026-10-20',
      totalUnits: 60,
      usedCount: 5,
      usageLogs: [{ id: 'u1', date: '2026-10-28', time: '08:30', count: 1, createdAt: Date.now() }],
      syncToHealth: true,
      healthPlan: {
        scheduleType: 'daily',
        timesPerDay: 1,
        dosePerTime: 1,
        unitName: '粒',
        timeSlots: ['morning']
      },
      note: '',
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    const summary = buildHealthContextSummary({
      drinkLogs: [drink],
      sleepRecords: [sleep],
      consumables: [supp],
      nowMs: buildConsumedTimestamp('2026-10-28', '10:00')
    });

    expect(summary.metrics.sleepCount).toBe(1);
    expect(summary.metrics.dailySupplementsCount).toBe(1);
    expect(summary.contextText).toContain('维生素 D3');
    expect(summary.contextText).toContain('无糖可口可乐');
    expect(summary.contextText).toContain('00:34→08:25');
    expect(summary.contextText).not.toContain('净支出');

    const localReply = generateLocalHealthAnalysis(
      {
        drinkLogs: [drink],
        sleepRecords: [sleep],
        consumables: [supp],
        nowMs: buildConsumedTimestamp('2026-10-28', '10:00')
      },
      '全面分析我的健康数据'
    );
    expect(localReply).toContain('咖啡因代谢与耐受概况');
    expect(localReply).toContain('睡眠与夜间心率');
    expect(localReply).toContain('补剂与家庭药箱');
  });

  it('filters recent 30-day caffeinated drinks accurately without pollution from older records', () => {
    const oldDrink: DrinkLog = {
      id: 'd_old',
      name: '超期45天前浓美式',
      category: 'coffee',
      date: '2026-09-01',
      time: '20:30',
      consumedAt: buildConsumedTimestamp('2026-09-01', '20:30'),
      caffeineMg: 220,
      volumeMl: 480,
      priceCents: 1500,
      note: '',
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    const recentDrink: DrinkLog = {
      id: 'd_recent',
      name: '瑞幸冰美式',
      category: 'coffee',
      date: '2026-10-25',
      time: '10:00',
      consumedAt: buildConsumedTimestamp('2026-10-25', '10:00'),
      caffeineMg: 180,
      volumeMl: 480,
      priceCents: 990,
      note: '',
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    const summary = buildHealthContextSummary({
      drinkLogs: [oldDrink, recentDrink],
      sleepRecords: [],
      consumables: [],
      nowMs: buildConsumedTimestamp('2026-10-28', '12:00')
    });

    const recentLine = summary.contextText
      .split('\n')
      .find((line) => line.startsWith('【实时与近30天咖啡因代谢】'))!;
    expect(recentLine).toContain('瑞幸冰美式');
    expect(recentLine).not.toContain('超期45天前浓美式');
    expect(recentLine).toContain('16:00 后饮用 0 次');
  });

  it('incorporates dailyCheckIns into buildHealthContextSummary and generateLocalHealthAnalysis', () => {
    const checkIns: DailyCheckIn[] = [
      {
        date: '2026-10-27',
        energyScore: 4,
        moodScore: 5,
        tags: ['实验顺', '运动'],
        note: '早睡后精力恢复明显',
        updatedAt: 1
      },
      {
        date: '2026-10-28',
        energyScore: 2,
        moodScore: 3,
        tags: ['熬夜'],
        note: '昨晚赶稿略疲惫',
        updatedAt: 2
      }
    ];

    const summary = buildHealthContextSummary({
      drinkLogs: [],
      sleepRecords: [],
      consumables: [],
      dailyCheckIns: checkIns,
      nowMs: buildConsumedTimestamp('2026-10-28', '12:00')
    });

    expect(summary.metrics.checkInCount30d).toBe(2);
    expect(summary.metrics.avgEnergy14d).toBe(3);
    expect(summary.metrics.avgMood14d).toBe(4);
    expect(summary.contextText).toContain('【主观精力与心情微打卡】');
    expect(summary.contextText).toContain('均精力 3/5');
    expect(summary.contextText).toContain('均心情 4/5');
    expect(summary.contextText).toContain('#实验顺(1次)');
    expect(summary.contextText).toContain('早睡后精力恢复明显');

    const localReport = generateLocalHealthAnalysis(
      {
        drinkLogs: [],
        sleepRecords: [],
        consumables: [],
        dailyCheckIns: checkIns,
        nowMs: buildConsumedTimestamp('2026-10-28', '12:00')
      },
      '最近我的精力与心情状态怎么样？'
    );
    expect(localReport).toContain('主观精力与心情微打卡');
    expect(localReport).toContain('3/5');
    expect(localReport).toContain('4/5');
  });
});
