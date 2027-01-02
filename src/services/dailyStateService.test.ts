import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import type { CareRoutineItem, DailyCheckIn, DrinkLog, SleepRecord, Transaction } from '../types';
import {
  computeCrossDomainComparisons,
  computeGuiltFreeHabitSummary,
  deleteDailyCheckIn,
  MIN_GROUP_SAMPLE,
  upsertDailyCheckIn
} from './dailyStateService';

let testDb: QingJiDB;
let seq = 0;

function makeSleep(date: string, fallAsleepTime: string, totalSleepMinutes: number): SleepRecord {
  return {
    id: `sl_${date}`,
    date,
    fallAsleepTime,
    wakeUpTime: '07:30',
    fallAsleepAt: 1,
    wakeUpAt: 2,
    totalSleepMinutes,
    deepPct: 22,
    lightPct: 58,
    remPct: 20,
    deepMinutes: Math.round(totalSleepMinutes * 0.22),
    lightMinutes: Math.round(totalSleepMinutes * 0.58),
    remMinutes: Math.round(totalSleepMinutes * 0.2),
    awakeCount: 0,
    source: 'manual',
    note: '',
    createdAt: 1,
    updatedAt: 1
  };
}

function makeDrink(date: string, time: string, caffeineMg: number, healthTier: 'clean' | 'moderate' | 'unhealthy'): DrinkLog {
  return {
    id: `dr_${date}_${time}`,
    name: healthTier === 'unhealthy' ? '经典可乐' : '冰美式',
    category: healthTier === 'unhealthy' ? 'soda_bottled' : 'coffee',
    date,
    time,
    consumedAt: 1,
    caffeineMg,
    volumeMl: 500,
    priceCents: 1000,
    healthTier,
    sugarG: healthTier === 'unhealthy' ? 35 : 0,
    note: '',
    createdAt: 1,
    updatedAt: 1
  };
}

describe('dailyStateService', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiDailyStateTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('upserts daily check-in idempotently for the same date, enforces bounds, and deletes cleanly', async () => {
    const first = await upsertDailyCheckIn(
      {
        date: '2027-01-02',
        energyScore: 4,
        moodScore: 5,
        tags: ['实验顺', '实验顺', '约会', '运动', '熬夜', '多余标签'],
        note: '  今天论文图表一次出图  '
      },
      testDb
    );
    expect(first.tags).toEqual(['实验顺', '约会', '运动', '熬夜']); // 去重且限 4 个
    expect(first.note).toBe('今天论文图表一次出图');

    // 同一天覆盖更新
    const updated = await upsertDailyCheckIn(
      {
        date: '2027-01-02',
        energyScore: 3,
        moodScore: 4,
        tags: ['疲惫']
      },
      testDb
    );
    expect(await testDb.dailyCheckIns.count()).toBe(1);
    expect(updated.energyScore).toBe(3);
    expect(updated.moodScore).toBe(4);

    // 越界评分与非法日期应抛错
    await expect(
      upsertDailyCheckIn({ date: '2027-01-02', energyScore: 6, moodScore: 3 }, testDb)
    ).rejects.toThrow(/1 到 5/);
    await expect(
      upsertDailyCheckIn({ date: '2027-02-30', energyScore: 3, moodScore: 3 }, testDb)
    ).rejects.toThrow(/日期格式无效/);

    await deleteDailyCheckIn('2027-01-02', testDb);
    expect(await testDb.dailyCheckIns.count()).toBe(0);
  });

  it('computes guilt-free 30-day habit attainment rates without streak penalties', () => {
    const todayStr = '2027-01-30';
    const sleepRecords: SleepRecord[] = [
      makeSleep('2027-01-27', '23:10', 480), // 达标
      makeSleep('2027-01-28', '23:30', 450), // 达标
      makeSleep('2027-01-29', '00:45', 390), // 晚睡
      makeSleep('2027-01-30', '23:20', 460)  // 达标 -> 3/4 = 75%
    ];
    const drinkLogs: DrinkLog[] = [
      makeDrink('2027-01-20', '15:00', 50, 'unhealthy'),
      makeDrink('2027-01-25', '16:00', 50, 'unhealthy'),
      makeDrink('2027-01-26', '10:00', 120, 'clean')
    ];
    const careRoutines: CareRoutineItem[] = [
      {
        id: 'care_1',
        name: '洗衣服',
        icon: 'shirt',
        intervalDays: 3,
        logs: [{ id: 'l1', date: '2027-01-28', time: '20:00', doneAt: 1 }],
        isArchived: false,
        sortOrder: 1,
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const summary = computeGuiltFreeHabitSummary({
      sleepRecords,
      drinkLogs,
      careRoutines,
      todayStr,
      targetBedtime: '23:30',
      windowDays: 30
    });

    const earlySleep = summary.habits.find((h) => h.id === 'early_sleep')!;
    expect(earlySleep.metDays).toBe(3);
    expect(earlySleep.validDays).toBe(4);
    expect(earlySleep.ratePercent).toBe(75);
    expect(earlySleep.dailyDots).toHaveLength(30);

    const sugar = summary.habits.find((h) => h.id === 'sugar_control')!;
    // earliestDrinkDate = 2027-01-20 -> 2027-01-20..2027-01-30 共 11 天有效，其中 2 天红灯 -> 9/11 = 82%
    expect(sugar.metDays).toBe(9);
    expect(sugar.validDays).toBe(11);
    expect(sugar.ratePercent).toBe(82);

    const care = summary.habits.find((h) => h.id === 'care_on_schedule')!;
    expect(care.metDays).toBe(3); // 28, 29, 30 三天均未超出 3 天周期
    expect(care.validDays).toBe(3);
    expect(care.ratePercent).toBe(100);
  });

  it('returns insufficientSample when either arm < MIN_GROUP_SAMPLE and exact deltas when sufficient', () => {
    const todayStr = '2027-01-20';

    // 样本不足（仅 2 天 vs 1 天）
    const lowRes = computeCrossDomainComparisons({
      dailyCheckIns: [
        { date: '2027-01-18', energyScore: 4, moodScore: 4, updatedAt: 1 },
        { date: '2027-01-19', energyScore: 2, moodScore: 3, updatedAt: 1 }
      ],
      sleepRecords: [
        makeSleep('2027-01-18', '23:00', 480),
        makeSleep('2027-01-19', '01:00', 360)
      ],
      drinkLogs: [makeDrink('2027-01-18', '16:00', 120, 'clean')],
      transactions: [],
      todayStr
    });
    expect(lowRes.minGroupSample).toBe(MIN_GROUP_SAMPLE);
    for (const grp of lowRes.groups) {
      for (const m of grp.metrics) {
        expect(m.sufficient).toBe(false);
        expect(m.insufficientSample).toBe(true);
        expect(m.meanWith).toBeNull();
        expect(m.delta).toBeNull();
      }
    }

    // 构造两侧各 3 天完整对照样本（1月10~15日）
    // 前 3 天 (10,11,12)：14点后无咖啡因、控糖日 -> 当晚醒来日(11,12,13)睡眠 8h (480min)，当日精力=5、心情=5，零食消费 0
    // 后 3 天 (13,14,15)：14点后有咖啡因+红灯 -> 当晚醒来日(14,15,16)睡眠 6h (360min)，当日精力=3、心情=2，零食消费 2000 分
    const checkIns: DailyCheckIn[] = [
      { date: '2027-01-11', energyScore: 5, moodScore: 5, updatedAt: 1 },
      { date: '2027-01-12', energyScore: 5, moodScore: 5, updatedAt: 1 },
      { date: '2027-01-13', energyScore: 5, moodScore: 2, updatedAt: 1 },
      { date: '2027-01-14', energyScore: 3, moodScore: 2, updatedAt: 1 },
      { date: '2027-01-15', energyScore: 3, moodScore: 2, updatedAt: 1 },
      { date: '2027-01-16', energyScore: 3, moodScore: 5, updatedAt: 1 }
    ];
    const sleeps: SleepRecord[] = [
      makeSleep('2027-01-11', '23:00', 480), // 8h (>=7h), prevDay=10 (无晚咖/控糖)
      makeSleep('2027-01-12', '23:00', 480), // 8h (>=7h), prevDay=11 (无晚咖/控糖)
      makeSleep('2027-01-13', '23:00', 480), // 8h (>=7h), prevDay=12 (无晚咖/控糖)
      makeSleep('2027-01-14', '01:00', 360), // 6h (<7h),  prevDay=13 (有晚咖/红灯)
      makeSleep('2027-01-15', '01:00', 360), // 6h (<7h),  prevDay=14 (有晚咖/红灯)
      makeSleep('2027-01-16', '01:00', 360)  // 6h (<7h),  prevDay=15 (有晚咖/红灯)
    ];
    const drinks: DrinkLog[] = [
      makeDrink('2027-01-13', '15:30', 150, 'unhealthy'),
      makeDrink('2027-01-14', '16:00', 150, 'unhealthy'),
      makeDrink('2027-01-15', '17:00', 150, 'unhealthy')
    ];
    const txs: Transaction[] = [
      {
        id: 't1',
        type: 'expense',
        amountCents: 2000,
        categoryId: 'cat_s_fun_drink',
        accountId: 'acc_wechat',
        date: '2027-01-14',
        note: '奶茶',
        source: 'manual',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 't2',
        type: 'expense',
        amountCents: 1000,
        categoryId: 'cat_s_fun_snack',
        accountId: 'acc_wechat',
        date: '2027-01-15',
        note: '零食',
        source: 'manual',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 't3',
        type: 'expense',
        amountCents: 3000,
        categoryId: 'cat_s_fun_drink',
        accountId: 'acc_wechat',
        date: '2027-01-16',
        note: '咖啡',
        source: 'manual',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const res = computeCrossDomainComparisons({
      dailyCheckIns: checkIns,
      sleepRecords: sleeps,
      drinkLogs: drinks,
      transactions: txs,
      todayStr
    });

    // 对照组 1：14点后咖啡因 -> 睡眠 6h vs 8h (delta = -2), 次日精力 3 vs 5 (delta = -2)
    const caffGroup = res.groups.find((g) => g.id === 'late_caffeine')!;
    const caffSleep = caffGroup.metrics.find((m) => m.key === 'sleep_hours')!;
    expect(caffSleep.sufficient).toBe(true);
    expect(caffSleep.meanWith).toBe(6);
    expect(caffSleep.meanWithout).toBe(8);
    expect(caffSleep.delta).toBe(-2);

    const caffEnergy = caffGroup.metrics.find((m) => m.key === 'next_energy')!;
    expect(caffEnergy.sufficient).toBe(true);
    expect(caffEnergy.meanWith).toBe(3);
    expect(caffEnergy.meanWithout).toBe(5);
    expect(caffEnergy.delta).toBe(-2);

    // 对照组 2：睡眠 >=7h 零食奶茶均额 0 vs <7h 均额 2000 分 (delta = -2000)
    const sleepGroup = res.groups.find((g) => g.id === 'sleep_7h')!;
    const spendMetric = sleepGroup.metrics.find((m) => m.key === 'snack_drink_spend')!;
    expect(spendMetric.sufficient).toBe(true);
    expect(spendMetric.meanWith).toBe(0);
    expect(spendMetric.meanWithout).toBe(2000);
    expect(spendMetric.delta).toBe(-2000);

    // 对照组 3：红灯饮品日当日心情 2 vs 控糖日 5 (delta = -3)
    const redGroup = res.groups.find((g) => g.id === 'red_drink')!;
    const redMood = redGroup.metrics.find((m) => m.key === 'same_day_mood')!;
    expect(redMood.sufficient).toBe(true);
    expect(redMood.meanWith).toBe(2);
    expect(redMood.meanWithout).toBe(5);
    expect(redMood.delta).toBe(-3);
  });

  it('starts sugar_control denominator from earliestDrinkDate when user only logged drinks in the last 3 days', () => {
    const todayStr = '2027-01-30';
    const summary = computeGuiltFreeHabitSummary({
      sleepRecords: [],
      drinkLogs: [
        makeDrink('2027-01-28', '10:00', 120, 'clean'),
        makeDrink('2027-01-29', '15:00', 50, 'unhealthy')
      ],
      careRoutines: [],
      todayStr,
      windowDays: 30
    });

    const sugar = summary.habits.find((h) => h.id === 'sugar_control')!;
    // 28日(hit)、29日(miss)、30日(hit) -> 分母仅 3 天，而非虚高 30 天！
    expect(sugar.validDays).toBe(3);
    expect(sugar.metDays).toBe(2);
    expect(sugar.ratePercent).toBe(67);
    expect(sugar.dailyDots.filter((d) => d.status === 'empty')).toHaveLength(27);
  });
});
