import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { QingJiDB, ensureDatabaseInitialized } from '../db/database';
import {
  buildDoneAtTimestamp,
  checkInCareRoutine,
  computeCareRoutinesOverview,
  computeCareRoutineStatus,
  createCareRoutine,
  deleteCareRoutineLog
} from './careRoutineService';
import { exportBackupJson, restoreBackupJson } from './importExportService';

describe('careRoutineService (laundry / underwear / socks interval tracker)', () => {
  it('seeds default laundry routines, tracks elapsed time, detects overdue items, and preserves in backup', async () => {
    const testDb = new QingJiDB(`test_care_${Date.now()}_${Math.random()}`);
    await ensureDatabaseInitialized(testDb);

    // 默认自动预置：洗内裤(1天)、洗袜子(2天)、洗衣服(4天)
    const seeded = await testDb.careRoutines.orderBy('sortOrder').toArray();
    expect(seeded.map((s) => s.name)).toEqual(['洗内裤', '洗袜子', '洗衣服']);

    // 1. 模拟 洗内裤 10-01 洗过 -> 10-04 已隔 3 天（超期 2 天）
    await checkInCareRoutine('care_underwear', { date: '2026-10-01', time: '22:00' }, testDb);
    // 2. 模拟 洗袜子 10-02 洗过 -> 10-04 已隔 2 天（今日该洗）
    await checkInCareRoutine('care_socks', { date: '2026-10-02', time: '21:30' }, testDb);
    // 3. 模拟 洗衣服 10-03 和 10-04 各洗过 -> 10-04 正常
    await checkInCareRoutine('care_clothes', { date: '2026-09-30', time: '18:00' }, testDb);
    const clothesNow = await checkInCareRoutine('care_clothes', { date: '2026-10-04', time: '10:00' }, testDb);

    const nowMs = buildDoneAtTimestamp('2026-10-04', '12:30');
    const all = await testDb.careRoutines.toArray();
    const overview = computeCareRoutinesOverview(all, nowMs);

    expect(overview.overdueCount).toBe(1);
    expect(overview.dueTodayCount).toBe(1);
    expect(overview.okCount).toBe(1);
    expect(overview.attentionItems[0].item.id).toBe('care_underwear');
    expect(overview.attentionItems[0].status.overdueDays).toBe(2);

    const clothesSt = computeCareRoutineStatus(clothesNow, nowMs);
    expect(clothesSt.urgency).toBe('ok');
    expect(clothesSt.elapsedLabel).toContain('2 小时前');
    expect(clothesSt.avgIntervalDays).toBe(4);

    // 撤销最新一次洗衣服记录 -> lastDoneAt 回退到 09-30（10-04 距今 4 天 -> due_today）
    const afterUndo = await deleteCareRoutineLog('care_clothes', clothesNow.logs[0].id, testDb);
    const clothesAfterUndoSt = computeCareRoutineStatus(afterUndo, nowMs);
    expect(clothesAfterUndoSt.urgency).toBe('due_today');
    expect(clothesAfterUndoSt.daysSinceLast).toBe(4);

    // 自定义新增：换洗床单被套(14天) + 备份/恢复完整保留
    await createCareRoutine({ name: '换洗床单被套', icon: 'bed', intervalDays: 14 }, testDb);
    const json = await exportBackupJson(testDb);
    await testDb.careRoutines.clear();
    await restoreBackupJson(json, testDb);
    expect(await testDb.careRoutines.count()).toBe(4);

    // 未来日期文案、NaN 周期与非法时间校验
    const futureItem = await checkInCareRoutine('care_underwear', { date: '2026-10-10', time: '09:00' }, testDb);
    const futureSt = computeCareRoutineStatus(futureItem, nowMs);
    expect(futureSt.elapsedLabel).toBe('计划于 10-10 09:00');

    await expect(createCareRoutine({ name: '非法周期', intervalDays: Number.NaN }, testDb)).rejects.toThrow();
    await expect(checkInCareRoutine('care_underwear', { date: '2026-10-04', time: '25:00' }, testDb)).rejects.toThrow('时间格式无效');

    await testDb.delete();
  });
});
