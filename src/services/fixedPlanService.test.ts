import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  computeFixedPlanSummary,
  getDueDateForPlanInCurrentPeriod,
  getPeriodKeyForPlan,
  isPlanDueSoonOrOverdue,
  isPlanRecordedInCurrentPeriod,
  recordTransactionFromFixedPlan,
  saveFixedPlan,
  toggleFixedPlanActive
} from './fixedPlanService';
import {
  deleteTransactionWithSnapshot,
  getAccountCurrentBalance,
  restoreTransactionSnapshot
} from './ledgerService';
import { exportBackupJson, restoreBackupJson } from './importExportService';

let testDb: QingJiDB;
let seq = 0;

describe('Fixed expense advance planning service', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiFixedPlanTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('computes monthly reserve and yearly total accurately across monthly, quarterly, and yearly plans', async () => {
    const tuition = await saveFixedPlan(
      {
        name: '研究生学费',
        amountCents: 1200000, // 12,000 元/年 -> 月摊 1,000 元
        cycle: 'yearly',
        categoryId: 'cat_s_other_study',
        accountId: 'acc_bank',
        dueMonth: 9
      },
      testDb
    );
    await saveFixedPlan(
      {
        name: '手机话费',
        amountCents: 5000, // 50 元/月 -> 年 600 元
        cycle: 'monthly',
        categoryId: 'cat_s_fixed_telecom',
        accountId: 'acc_wechat',
        dueDay: 1
      },
      testDb
    );
    const gym = await saveFixedPlan(
      {
        name: '健身房季卡',
        amountCents: 60000, // 600 元/季 -> 月摊 200 元, 年 2,400 元
        cycle: 'quarterly',
        categoryId: 'cat_s_fixed_fitness',
        accountId: 'acc_alipay'
      },
      testDb
    );

    let all = await testDb.fixedPlans.toArray();
    let summary = computeFixedPlanSummary(all);
    expect(summary.activeCount).toBe(3);
    expect(summary.monthlyReserveCents).toBe(100000 + 5000 + 20000); // 1,250 元/月
    expect(summary.yearlyTotalCents).toBe(1200000 + 60000 + 240000); // 15,000 元/年

    // 暂停健身房季卡后不计入月摊销与年总额
    await toggleFixedPlanActive(gym.id, testDb);
    all = await testDb.fixedPlans.toArray();
    summary = computeFixedPlanSummary(all);
    expect(summary.activeCount).toBe(2);
    expect(summary.yearlyTotalCents).toBe(1260000);

    // 一键记一笔真实消费
    await recordTransactionFromFixedPlan(tuition, 'acc_bank', '2026-09-01', testDb);
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(-1200000);

    // 纳入 JSON 备份与恢复
    const backup = await exportBackupJson(testDb);
    await testDb.fixedPlans.clear();
    await restoreBackupJson(backup, testDb);
    expect(await testDb.fixedPlans.count()).toBe(3);
    const restoredTuition = await testDb.fixedPlans.get(tuition.id);
    expect(restoredTuition?.lastRecordedPeriod).toBe('2026');
  });

  it('tracks current-period recording status, clamps month-end dueDay, and preserves recorded metadata on edit', async () => {
    expect(getPeriodKeyForPlan('monthly', '2026-02-15')).toBe('2026-02');
    expect(getPeriodKeyForPlan('quarterly', '2026-10-05')).toBe('2026-Q4');
    expect(getPeriodKeyForPlan('yearly', '2026-12-30')).toBe('2026');

    const rent = await saveFixedPlan(
      {
        name: '房租',
        amountCents: 150000,
        cycle: 'monthly',
        categoryId: 'cat_s_fixed_housing',
        accountId: 'acc_bank',
        dueDay: 31
      },
      testDb
    );

    // 2026年2月只有 28 天，dueDay=31 自动钳制到 2026-02-28
    expect(getDueDateForPlanInCurrentPeriod(rent, '2026-02-24')).toBe('2026-02-28');
    expect(isPlanDueSoonOrOverdue(rent, '2026-02-24', 5)).toBe(true);
    expect(isPlanDueSoonOrOverdue(rent, '2026-02-10', 5)).toBe(false);
    expect(isPlanRecordedInCurrentPeriod(rent, '2026-02-24')).toBe(false);

    // 一键记账后自动标记本期已记，并移出到期提醒窗口
    await recordTransactionFromFixedPlan(rent, 'acc_bank', '2026-02-24', testDb);
    const afterRecord = (await testDb.fixedPlans.get(rent.id))!;
    expect(afterRecord.lastRecordedPeriod).toBe('2026-02');
    expect(afterRecord.lastRecordedAt).toBeGreaterThan(0);
    expect(isPlanRecordedInCurrentPeriod(afterRecord, '2026-02-25')).toBe(true);
    expect(isPlanDueSoonOrOverdue(afterRecord, '2026-02-25', 5)).toBe(false);
    // 跨月后重新进入未记状态
    expect(isPlanRecordedInCurrentPeriod(afterRecord, '2026-03-01')).toBe(false);

    // 编辑该固定支出名称/金额时不得抹掉 lastRecordedPeriod
    const edited = await saveFixedPlan(
      {
        id: rent.id,
        name: '房租（含物业）',
        amountCents: 160000,
        cycle: 'monthly',
        categoryId: 'cat_s_fixed_housing',
        accountId: 'acc_bank',
        dueDay: 31
      },
      testDb
    );
    expect(edited.lastRecordedPeriod).toBe('2026-02');
  });

  it('supports override + merchant propagation, reverts recorded state on tx delete + restores on undo, and resets on cycle change', async () => {
    const plan = await saveFixedPlan(
      {
        name: 'AI API 订阅',
        amountCents: 14000,
        cycle: 'monthly',
        categoryId: 'cat_s_fixed_software',
        accountId: 'acc_alipay',
        merchant: 'DeepSeek'
      },
      testDb
    );

    const tx = await recordTransactionFromFixedPlan(
      plan,
      'acc_alipay',
      {
        amountCents: 15500,
        date: '2026-12-28',
        merchant: 'DeepSeek',
        note: '12月账单微调'
      },
      testDb
    );

    expect(tx.amountCents).toBe(15500);
    expect(tx.merchant).toBe('DeepSeek');
    const afterRecord = (await testDb.fixedPlans.get(plan.id))!;
    expect(afterRecord.lastRecordedPeriod).toBe('2026-12');
    expect(afterRecord.lastRecordedTxId).toBe(tx.id);

    // 删除该笔流水后，固定支出自动回退「本期已记」状态
    const snapshot = await deleteTransactionWithSnapshot(tx.id, testDb);
    const afterDelete = (await testDb.fixedPlans.get(plan.id))!;
    expect(afterDelete.lastRecordedPeriod).toBeUndefined();
    expect(afterDelete.lastRecordedTxId).toBeUndefined();
    expect(isPlanRecordedInCurrentPeriod(afterDelete, '2026-12-28')).toBe(false);

    // 5 秒撤销删除后，自动恢复「本期已记」与关联流水 ID
    await restoreTransactionSnapshot(snapshot, testDb);
    const afterUndo = (await testDb.fixedPlans.get(plan.id))!;
    expect(afterUndo.lastRecordedPeriod).toBe('2026-12');
    expect(afterUndo.lastRecordedTxId).toBe(tx.id);
    expect(isPlanRecordedInCurrentPeriod(afterUndo, '2026-12-28')).toBe(true);

    // 切换周期（monthly -> yearly）时自动清空旧周期的已记标记
    const switched = await saveFixedPlan(
      {
        id: plan.id,
        name: plan.name,
        amountCents: 160000,
        cycle: 'yearly',
        categoryId: plan.categoryId,
        accountId: plan.accountId,
        merchant: 'DeepSeek'
      },
      testDb
    );
    expect(switched.lastRecordedPeriod).toBeUndefined();
    expect(switched.lastRecordedAt).toBeUndefined();
    expect(switched.lastRecordedTxId).toBeUndefined();
  });
});
