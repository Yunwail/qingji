import { describe, expect, it } from 'vitest';
import type { CareRoutineItem, ConsumableItem, Debt, FixedExpensePlan, WishlistItem } from '../types';
import { computeTodayReminders, getTodayReminderCollapseKey } from './todayReminderService';

describe('Today reminder aggregation service', () => {
  it('returns totalCount === 0 when no pending/due items exist', () => {
    const res = computeTodayReminders({
      consumables: [],
      careRoutines: [],
      fixedPlans: [],
      wishlistItems: [],
      debts: [],
      todayStr: '2026-12-30'
    });
    expect(res.totalCount).toBe(0);
    expect(res.items).toHaveLength(0);
    expect(getTodayReminderCollapseKey('2026-12-30')).toBe('qingji_reminder_collapsed_2026-12-30');
  });

  it('aggregates all 5 pending/due categories accurately and ignores completed or non-due items', () => {
    const todayStr = '2026-12-30';
    const nowMs = new Date(2026, 11, 30, 12, 0, 0).getTime();

    const consumables: ConsumableItem[] = [
      {
        id: 'c_pending',
        name: 'VD3',
        categoryLabel: '维生素补剂',
        totalAmountCents: 2259,
        trackingMode: 'usage',
        status: 'in_use',
        purchaseDate: '2026-12-01',
        openedDate: '2026-12-01',
        usedCount: 1,
        usageLogs: [],
        syncToHealth: true,
        healthPlan: { scheduleType: 'daily', timesPerDay: 1, dosePerTime: 1, unitName: '粒', timeSlots: ['morning'] },
        note: '',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'c_done_today',
        name: '鱼油',
        categoryLabel: '维生素补剂',
        totalAmountCents: 8900,
        trackingMode: 'usage',
        status: 'in_use',
        purchaseDate: '2026-12-01',
        openedDate: '2026-12-01',
        usedCount: 1,
        usageLogs: [{ id: 'u1', date: todayStr, count: 1, createdAt: nowMs }],
        syncToHealth: true,
        healthPlan: { scheduleType: 'daily', timesPerDay: 1, dosePerTime: 1, unitName: '粒', timeSlots: ['morning'] },
        note: '',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'c_prn',
        name: '布洛芬',
        categoryLabel: '药品医疗',
        totalAmountCents: 1800,
        trackingMode: 'usage',
        status: 'in_use',
        purchaseDate: '2026-12-01',
        usedCount: 0,
        usageLogs: [],
        syncToHealth: true,
        healthPlan: { scheduleType: 'prn', timesPerDay: 1, dosePerTime: 1, unitName: '粒', timeSlots: ['any'] },
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const careRoutines: CareRoutineItem[] = [
      {
        id: 'care_overdue',
        name: '洗衣服',
        icon: 'shirt',
        intervalDays: 4,
        lastDoneAt: new Date(2026, 11, 24, 10, 0).getTime(),
        logs: [{ id: 'cl1', date: '2026-12-24', time: '10:00', doneAt: new Date(2026, 11, 24, 10, 0).getTime() }],
        isArchived: false,
        sortOrder: 1,
        note: '',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'care_never',
        name: '洗床单',
        icon: 'bed',
        intervalDays: 14,
        logs: [],
        isArchived: false,
        sortOrder: 2,
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const fixedPlans: FixedExpensePlan[] = [
      {
        id: 'fp_due',
        name: '话费',
        amountCents: 3900,
        cycle: 'monthly',
        categoryId: 'cat_s_fixed_telecom',
        dueDay: 31,
        isActive: true,
        note: '',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'fp_recorded',
        name: 'AI会员',
        amountCents: 14000,
        cycle: 'monthly',
        categoryId: 'cat_s_fixed_software',
        dueDay: 28,
        lastRecordedPeriod: '2026-12',
        isActive: true,
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const wishlistItems: WishlistItem[] = [
      {
        id: 'w_unlocked',
        name: '机械键盘',
        estimatedPriceCents: 39900,
        targetType: 'gear',
        coolingDays: 7,
        startDate: '2026-12-20',
        unlockDate: '2026-12-27',
        status: 'cooling',
        reason: '',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'w_still_cooling',
        name: '降噪耳机',
        estimatedPriceCents: 129900,
        targetType: 'gear',
        coolingDays: 14,
        startDate: '2026-12-25',
        unlockDate: '2027-01-08',
        status: 'cooling',
        reason: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const debts: Debt[] = [
      {
        id: 'd_due',
        direction: 'lend',
        person: '张三',
        principalCents: 50000,
        settledPrincipalCents: 0,
        settledInterestCents: 0,
        date: '2026-12-01',
        dueDate: '2027-01-01', // 2 天后到期
        status: 'active',
        accountId: 'acc_wechat',
        transactionId: 'tx_1',
        note: '',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'd_settled',
        direction: 'lend',
        person: '李四',
        principalCents: 20000,
        settledPrincipalCents: 20000,
        settledInterestCents: 0,
        date: '2026-11-01',
        dueDate: '2026-12-20',
        status: 'settled',
        accountId: 'acc_wechat',
        transactionId: 'tx_2',
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const res = computeTodayReminders({
      consumables,
      careRoutines,
      fixedPlans,
      wishlistItems,
      debts,
      todayStr,
      nowMs
    });

    expect(res.counts).toEqual({
      todos: 0,
      supplements: 1,
      careRoutines: 1,
      fixedPlans: 1,
      wishlist: 1,
      debts: 1
    });
    expect(res.totalCount).toBe(5);
    expect(res.items).toHaveLength(5);
  });
});
