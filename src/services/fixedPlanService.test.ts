import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  computeFixedPlanSummary,
  recordTransactionFromFixedPlan,
  saveFixedPlan,
  toggleFixedPlanActive
} from './fixedPlanService';
import { getAccountCurrentBalance } from './ledgerService';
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
  });
});
