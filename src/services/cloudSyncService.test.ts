import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ensureDatabaseInitialized,
  getCloudSyncConfig,
  getDataRevision,
  QingJiDB,
  saveAIConfig,
  saveCloudSyncConfig,
  subscribeDataRevision
} from '../db/database';
import { createCategory, upsertBudget } from './catalogService';
import { checkInCareRoutine } from './careRoutineService';
import { createTransaction, generateId, getAccountCurrentBalance } from './ledgerService';
import { upsertSleepRecord } from './sleepService';
import { createTodoItem } from './todoService';
import { upsertDailyCheckIn } from './dailyStateService';
import { emergencyDumpAllTablesJson, exportBackupJson, restoreBackupJson } from './importExportService';
import {
  CLOUD_GIST_FILENAME,
  CloudSyncConflictError,
  findExistingBackupGist,
  pullBackupFromGitHubGist,
  pushBackupToGitHubGist,
  testAndDiscoverCloudBackup
} from './cloudSyncService';

const flushTicks = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

let testDb: QingJiDB;
let seq = 0;

describe('GitHub private Gist cloud backup & restore', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiCloudTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a private Gist without leaking tokens/keys, patches on second push, and auto-discovers on fresh device restore', async () => {
    await saveAIConfig(
      {
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        supportsVision: false,
        keyStorageMode: 'local',
        apiKey: 'sk-ai-secret-key'
      },
      testDb
    );
    await saveCloudSyncConfig(
      {
        enabled: true,
        autoBackup: true,
        token: 'ghp_test_secret_token'
      },
      testDb
    );

    await createTransaction(
      {
        type: 'expense',
        amountCents: 6600,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-28',
        note: '云备份测试午饭'
      },
      testDb
    );

    let storedGistContent = '';
    let createdPayloadPublic: boolean | undefined;
    let patchCalled = 0;

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.includes('/gists?per_page=100') && method === 'GET') {
        const list = storedGistContent
          ? [{ id: 'gist_abc123', public: false, files: { [CLOUD_GIST_FILENAME]: { filename: CLOUD_GIST_FILENAME } } }]
          : [];
        return new Response(JSON.stringify(list), { status: 200 });
      }
      if (url.endsWith('/gists') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as {
          public: boolean;
          files: Record<string, { content: string }>;
        };
        createdPayloadPublic = body.public;
        storedGistContent = body.files[CLOUD_GIST_FILENAME].content;
        return new Response(JSON.stringify({ id: 'gist_abc123', public: false }), { status: 201 });
      }
      if (url.endsWith('/gists/gist_abc123') && method === 'PATCH') {
        patchCalled += 1;
        const body = JSON.parse(String(init?.body)) as {
          files: Record<string, { content: string }>;
        };
        storedGistContent = body.files[CLOUD_GIST_FILENAME].content;
        return new Response(JSON.stringify({ id: 'gist_abc123', public: false }), { status: 200 });
      }
      if (url.endsWith('/gists/gist_abc123') && method === 'GET') {
        return new Response(
          JSON.stringify({
            id: 'gist_abc123',
            public: false,
            files: {
              [CLOUD_GIST_FILENAME]: {
                filename: CLOUD_GIST_FILENAME,
                content: storedGistContent,
                truncated: false
              }
            }
          }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);

    // 1. 首次推送：自动创建私有 Gist 且绝不泄露 AI Key / GitHub Token
    const push1 = await pushBackupToGitHubGist({}, testDb);
    expect(push1.createdNew).toBe(true);
    expect(push1.gistId).toBe('gist_abc123');
    expect(createdPayloadPublic).toBe(false);
    expect(storedGistContent).not.toContain('sk-ai-secret-key');
    expect(storedGistContent).not.toContain('ghp_test_secret_token');

    // 2. 二次推送：走 PATCH 原地更新，不再创建新 Gist
    const push2 = await pushBackupToGitHubGist({}, testDb);
    expect(push2.createdNew).toBe(false);
    expect(patchCalled).toBe(1);

    // 3. 模拟换新手机（空数据库、仅填 Token、无 gistId）：自动发现 Gist 并拉取恢复
    const freshDb = new QingJiDB(`QingJiFreshDevice_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(freshDb);
    const pulled = await pullBackupFromGitHubGist({ token: 'ghp_test_secret_token', gistId: '' }, freshDb);
    expect(pulled.gistId).toBe('gist_abc123');
    expect(pulled.transactions).toBe(1);
    expect(await getAccountCurrentBalance('acc_wechat', freshDb)).toBe(-6600);
    const savedConf = await getCloudSyncConfig(freshDb);
    expect(savedConf.gistId).toBe('gist_abc123');
    expect(savedConf.token).toBe('ghp_test_secret_token');
  });

  it('skips auto-backup when local database is empty to prevent overwriting cloud history on a new device', async () => {
    await saveCloudSyncConfig({ enabled: true, autoBackup: true, token: 'ghp_test_secret_token', gistId: 'gist_old' }, testDb);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(res.skippedEmpty).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tracks dataRevision in pure memory for account/budget/category changes while ignoring cloudSyncConfig, export lastBackupAt and restore', async () => {
    const events: number[] = [];
    const unsub = subscribeDataRevision((rev) => events.push(rev), testDb);
    const startRev = getDataRevision(testDb);

    // 1. 修改账户初始余额触发递增
    await testDb.accounts.update('acc_wechat', { initialBalanceCents: 10000 });
    await flushTicks();
    expect(getDataRevision(testDb)).toBe(startRev + 1);

    // 2. 修改预算触发递增
    await upsertBudget('2026-12', 'cat_s_daily_meals', 150000, testDb);
    await flushTicks();
    expect(getDataRevision(testDb)).toBe(startRev + 2);

    // 3. 新增分类触发递增
    await createCategory(
      { name: '测试分类', type: 'expense', parentId: 'cat_p_daily', icon: 'Utensils', color: '#10b981' },
      testDb
    );
    await flushTicks();
    expect(getDataRevision(testDb)).toBe(startRev + 3);

    // 4. 复式记账单事务写 transactions + ledgerEntries，按事务去重仅递增 1 次
    const revBeforeTx = getDataRevision(testDb);
    await createTransaction(
      {
        type: 'expense',
        amountCents: 2500,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-29',
        note: '事务去重测试'
      },
      testDb
    );
    await flushTicks();
    expect(getDataRevision(testDb)).toBe(revBeforeTx + 1);

    // 5. 写入 cloudSyncConfig、aiConfig、导出备份（含写 lastBackupAt）、整库恢复均不触发递增（防自动备份死循环）
    const revBeforeIgnored = getDataRevision(testDb);
    await saveCloudSyncConfig({ enabled: true, token: 'ghp_xxx', lastSyncStatus: 'success' }, testDb);
    await saveAIConfig(
      {
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        supportsVision: false,
        keyStorageMode: 'local',
        apiKey: 'sk-ignored'
      },
      testDb
    );
    const exported = await exportBackupJson(testDb);
    const readOnlyExported = await exportBackupJson(testDb, { skipMetaWrite: true });
    expect(readOnlyExported).toContain('"schemaVersion": 1');
    await restoreBackupJson(exported, testDb);
    await flushTicks();
    expect(getDataRevision(testDb)).toBe(revBeforeIgnored);
    expect(events.length).toBeGreaterThanOrEqual(4);

    // 6. 验证紧急只读直出导出不泄露密钥且包含账户/流水
    const dumpRaw = await emergencyDumpAllTablesJson(testDb);
    expect(dumpRaw).not.toContain('ghp_xxx');
    expect(dumpRaw).not.toContain('sk-ignored');
    const dumpObj = JSON.parse(dumpRaw) as { emergencyDump: boolean; tables: { transactions: unknown[] } };
    expect(dumpObj.emergencyDump).toBe(true);
    expect(dumpObj.tables.transactions).toHaveLength(1);

    // 7. 验证 generateId 格式有效
    expect(generateId('tx')).toMatch(/^tx_[a-z0-9_]+$/i);

    unsub();
  });

  it('does not falsely treat sleepRecords-only or careRoutines-logged DB as empty during auto-backup', async () => {
    await saveCloudSyncConfig({ enabled: true, autoBackup: true, token: 'ghp_test_token', gistId: '' }, testDb);

    // 仅录入一条睡眠记录（其余财务表均为空）
    await upsertSleepRecord(
      {
        date: '2026-12-29',
        fallAsleepTime: '01:00',
        wakeUpTime: '08:30',
        totalSleepMinutes: 450,
        deepPct: 22,
        lightPct: 58,
        remPct: 20,
        awakeCount: 0,
        source: 'manual',
        note: ''
      },
      testDb
    );

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.includes('/gists?per_page=100') && method === 'GET') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.endsWith('/gists') && method === 'POST') {
        return new Response(JSON.stringify({ id: 'gist_sleep', public: false, updated_at: '2026-12-29T10:00:00Z' }), {
          status: 201,
          headers: { etag: 'W/"etag-sleep-1"' }
        });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res1 = await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(res1.skippedEmpty).toBeFalsy();
    expect(res1.gistId).toBe('gist_sleep');

    // 另一空库仅打卡一条洗护记录（洗内裤）
    const careDb = new QingJiDB(`QingJiCareOnly_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(careDb);
    await saveCloudSyncConfig({ enabled: true, autoBackup: true, token: 'ghp_test_token', gistId: '' }, careDb);
    await checkInCareRoutine('care_underwear', {}, careDb);

    const res2 = await pushBackupToGitHubGist({ isAuto: true }, careDb);
    expect(res2.skippedEmpty).toBeFalsy();
  });

  it('uses ETag If-None-Match (304 fast-path) and aborts overwrite on remote conflict while preventing weak-ETag false positives', async () => {
    await saveCloudSyncConfig({ enabled: true, autoBackup: true, token: 'ghp_test_token', gistId: '' }, testDb);
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1800,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-29',
        note: 'ETag 测试'
      },
      testDb
    );

    let remoteEtag = 'W/"etag-v1"';
    let remoteUpdatedAt = '2026-12-29T10:00:00Z';
    let patchCount = 0;
    let lastIfNoneMatch: string | null = null;
    let simulateWeakEtagRotation = false;

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;

      if (url.includes('/gists?per_page=100') && method === 'GET') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.endsWith('/gists') && method === 'POST') {
        return new Response(
          JSON.stringify({ id: 'gist_etag', public: false, updated_at: remoteUpdatedAt }),
          { status: 201, headers: { etag: remoteEtag } }
        );
      }
      if (url.endsWith('/gists/gist_etag') && method === 'GET') {
        lastIfNoneMatch = headers['If-None-Match'] ?? null;
        if (!simulateWeakEtagRotation && lastIfNoneMatch === remoteEtag) {
          return new Response(null, { status: 304, headers: { etag: remoteEtag } });
        }
        return new Response(
          JSON.stringify({ id: 'gist_etag', public: false, updated_at: remoteUpdatedAt }),
          { status: 200, headers: { etag: simulateWeakEtagRotation ? 'W/"etag-rotated"' : remoteEtag } }
        );
      }
      if (url.endsWith('/gists/gist_etag') && method === 'PATCH') {
        patchCount += 1;
        remoteEtag = `W/"etag-v${patchCount + 1}"`;
        remoteUpdatedAt = `2026-12-29T10:0${patchCount}:00Z`;
        return new Response(
          JSON.stringify({ id: 'gist_etag', public: false, updated_at: remoteUpdatedAt }),
          { status: 200, headers: { etag: remoteEtag } }
        );
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. 首次创建：记录 ETag 和 updated_at
    await pushBackupToGitHubGist({}, testDb);
    const conf1 = await getCloudSyncConfig(testDb);
    expect(conf1.lastRemoteEtag).toBe('W/"etag-v1"');
    expect(conf1.lastRemoteUpdatedAt).toBe('2026-12-29T10:00:00Z');

    // 2. 远端未变更：带 If-None-Match 收到 304（res.ok === false）正常放行 PATCH
    await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(lastIfNoneMatch).toBe('W/"etag-v1"');
    expect(patchCount).toBe(1);

    // 3. 模拟 GitHub 弱 ETag 轮换（返回 200 但 updated_at 相同）→ 不误报冲突，正常放行 PATCH
    simulateWeakEtagRotation = true;
    await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(patchCount).toBe(2);
    simulateWeakEtagRotation = false;

    // 4. 模拟另一台设备更新了云端（ETag 和 updated_at 均变化）→ 中止覆盖，抛 CloudSyncConflictError
    remoteEtag = 'W/"etag-other-device"';
    remoteUpdatedAt = '2026-12-29T11:30:00Z';
    await expect(pushBackupToGitHubGist({ isAuto: true }, testDb)).rejects.toBeInstanceOf(CloudSyncConflictError);
    expect(patchCount).toBe(2); // 绝未执行 PATCH！

    const confConflict = await getCloudSyncConfig(testDb);
    expect(confConflict.lastSyncStatus).toBe('conflict');
    expect(confConflict.conflictRemoteUpdatedAt).toBe('2026-12-29T11:30:00Z');

    // 5. 用户明确选择「强制覆盖云端」（force: true）→ 放行 PATCH 并清除冲突态
    await pushBackupToGitHubGist({ isAuto: false, force: true }, testDb);
    expect(patchCount).toBe(3);
    const confResolved = await getCloudSyncConfig(testDb);
    expect(confResolved.lastSyncStatus).toBe('success');
    expect(confResolved.conflictRemoteUpdatedAt).toBeUndefined();
    expect(confResolved.conflictVerified).toBeUndefined();
  });

  it('self-heals false conflicts when remote updated_at drifts or weak-network PATCH dropped response, via checksum & inFlightPushChecksum', async () => {
    await saveCloudSyncConfig({ enabled: true, autoBackup: true, token: 'ghp_test_token', gistId: '' }, testDb);
    await createTransaction(
      {
        type: 'expense',
        amountCents: 3200,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-30',
        note: 'checksum 自愈测试'
      },
      testDb
    );

    let remoteContent = '';
    let remoteEtag = 'W/"etag-c1"';
    let remoteUpdatedAt = '2026-12-30T08:00:00Z';
    let patchCount = 0;
    let simulateDropAfterServerSave = false;
    let simulateMissingUpdatedAtOnPatch = false;
    let lastGetCache: RequestCache | undefined;

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.includes('/gists?per_page=100') && method === 'GET') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.endsWith('/gists') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { files: Record<string, { content: string }> };
        remoteContent = body.files[CLOUD_GIST_FILENAME].content;
        return new Response(
          JSON.stringify({ id: 'gist_chk', public: false, updated_at: remoteUpdatedAt }),
          { status: 201, headers: { etag: remoteEtag } }
        );
      }
      if (url.endsWith('/gists/gist_chk') && method === 'GET') {
        lastGetCache = init?.cache;
        return new Response(
          JSON.stringify({
            id: 'gist_chk',
            public: false,
            updated_at: remoteUpdatedAt,
            files: {
              [CLOUD_GIST_FILENAME]: {
                filename: CLOUD_GIST_FILENAME,
                content: remoteContent,
                truncated: false
              }
            }
          }),
          { status: 200, headers: { etag: remoteEtag } }
        );
      }
      if (url.endsWith('/gists/gist_chk') && method === 'PATCH') {
        patchCount += 1;
        const body = JSON.parse(String(init?.body)) as { files: Record<string, { content: string }> };
        remoteContent = body.files[CLOUD_GIST_FILENAME].content;
        remoteEtag = `W/"etag-c${patchCount + 1}"`;
        remoteUpdatedAt = `2026-12-30T08:0${patchCount}:00Z`;
        if (simulateDropAfterServerSave) {
          throw new TypeError('network connection lost after server commit');
        }
        return new Response(
          JSON.stringify(
            simulateMissingUpdatedAtOnPatch
              ? { id: 'gist_chk', public: false }
              : { id: 'gist_chk', public: false, updated_at: remoteUpdatedAt }
          ),
          { status: 200, headers: { etag: remoteEtag } }
        );
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. 首次创建并写入 lastPushedChecksum
    await pushBackupToGitHubGist({}, testDb);
    const conf1 = await getCloudSyncConfig(testDb);
    expect(conf1.lastPushedChecksum).toBeTruthy();
    expect(conf1.inFlightPushChecksum).toBeUndefined();

    // 2. 模拟远端 updated_at 变化，但内容 checksum 与 lastPushedChecksum 相同 → 静默放行，不报冲突
    remoteEtag = 'W/"etag-drifted"';
    remoteUpdatedAt = '2026-12-30T08:00:05Z';
    await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(lastGetCache).toBe('no-store');
    expect(patchCount).toBe(1);

    // 3. 模拟弱网断连：PATCH 已到达服务端改写了远端，但客户端抛出网络错误，留下 inFlightPushChecksum
    simulateDropAfterServerSave = true;
    await expect(pushBackupToGitHubGist({ isAuto: true }, testDb)).rejects.toThrow();
    const confMid = await getCloudSyncConfig(testDb);
    expect(confMid.inFlightPushChecksum).toBeTruthy();

    // 4. 恢复网络后再次自动备份：通过 inFlightPushChecksum 识别为本机已落盘数据，自愈放行
    simulateDropAfterServerSave = false;
    await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(patchCount).toBe(3);
    const confRecovered = await getCloudSyncConfig(testDb);
    expect(confRecovered.lastSyncStatus).toBe('success');
    expect(confRecovered.inFlightPushChecksum).toBeUndefined();

    // 5. 模拟 PATCH 返回 200 但未带 updated_at：不保留旧时间戳，下一次仍能顺利通过 checksum 核验
    simulateMissingUpdatedAtOnPatch = true;
    await pushBackupToGitHubGist({ isAuto: true }, testDb);
    const confNoTs = await getCloudSyncConfig(testDb);
    expect(confNoTs.lastRemoteUpdatedAt).toBeUndefined();
    simulateMissingUpdatedAtOnPatch = false;
    await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(patchCount).toBe(5);
  });

  it('blocks a fresh device without baseline from overwriting an existing remote Gist until force=true', async () => {
    await createTransaction(
      {
        type: 'expense',
        amountCents: 1500,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-30',
        note: '新设备本地记一笔'
      },
      testDb
    );

    const remoteBackupJson = JSON.stringify({
      schemaVersion: 1,
      appVersion: '1.0.0',
      exportedAt: '2026-12-29T12:00:00Z',
      data: { transactions: [] },
      checksum: 'other_device_remote_checksum_abcdef123456'
    });

    let patchCount = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.includes('/gists?per_page=100') && method === 'GET') {
        return new Response(
          JSON.stringify([
            {
              id: 'gist_existing_years',
              public: false,
              updated_at: '2026-12-29T12:00:00Z',
              files: { [CLOUD_GIST_FILENAME]: { filename: CLOUD_GIST_FILENAME } }
            }
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith('/gists/gist_existing_years') && method === 'GET') {
        return new Response(
          JSON.stringify({
            id: 'gist_existing_years',
            public: false,
            updated_at: '2026-12-29T12:00:00Z',
            files: {
              [CLOUD_GIST_FILENAME]: {
                filename: CLOUD_GIST_FILENAME,
                content: remoteBackupJson,
                truncated: false
              }
            }
          }),
          { status: 200, headers: { etag: 'W/"etag-old-device"' } }
        );
      }
      if (url.endsWith('/gists/gist_existing_years') && method === 'PATCH') {
        patchCount += 1;
        return new Response(
          JSON.stringify({ id: 'gist_existing_years', public: false, updated_at: '2026-12-30T10:00:00Z' }),
          { status: 200, headers: { etag: 'W/"etag-forced"' } }
        );
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 新设备仅输入 Token 探测到了已有 Gist（未写入任何基线）
    const discovered = await testAndDiscoverCloudBackup('ghp_new_device', testDb);
    expect(discovered.foundGistId).toBe('gist_existing_years');
    const confBefore = await getCloudSyncConfig(testDb);
    expect(confBefore.lastRemoteEtag).toBeUndefined();
    expect(confBefore.lastRemoteUpdatedAt).toBeUndefined();
    expect(confBefore.lastPushedChecksum).toBeUndefined();

    // 直接推送必须被 preflight 拦下，绝不能覆盖旧设备数据
    await expect(pushBackupToGitHubGist({ isAuto: false }, testDb)).rejects.toBeInstanceOf(CloudSyncConflictError);
    expect(patchCount).toBe(0);
    const confAfterConflict = await getCloudSyncConfig(testDb);
    expect(confAfterConflict.lastSyncStatus).toBe('conflict');
    expect(confAfterConflict.conflictVerified).toBe(true);
    expect(confAfterConflict.conflictRemoteUpdatedAt).toBe('2026-12-29T12:00:00Z');

    // 显式 force: true 后允许覆盖并清除冲突标记
    await pushBackupToGitHubGist({ isAuto: false, force: true }, testDb);
    expect(patchCount).toBe(1);
    const confResolved = await getCloudSyncConfig(testDb);
    expect(confResolved.lastSyncStatus).toBe('success');
    expect(confResolved.conflictVerified).toBeUndefined();
  });

  it('paginates through GitHub Gist list to discover backup gist on page 2', async () => {
    const requestedPages: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.includes('/gists?per_page=100') && method === 'GET') {
        requestedPages.push(url);
        if (url.includes('&page=1')) {
          const page1 = Array.from({ length: 100 }, (_, i) => ({
            id: `gist_other_${i}`,
            public: false,
            files: { [`note_${i}.md`]: { filename: `note_${i}.md` } }
          }));
          return new Response(JSON.stringify(page1), {
            status: 200,
            headers: {
              link: '<https://api.github.com/gists?per_page=100&page=2>; rel="next"'
            }
          });
        }
        if (url.includes('&page=2')) {
          return new Response(
            JSON.stringify([
              {
                id: 'gist_page2_backup',
                public: false,
                updated_at: '2026-12-30T09:00:00Z',
                files: { [CLOUD_GIST_FILENAME]: { filename: CLOUD_GIST_FILENAME } }
              }
            ]),
            { status: 200 }
          );
        }
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const found = await findExistingBackupGist('ghp_many_gists_token');
    expect(found?.id).toBe('gist_page2_backup');
    expect(requestedPages).toHaveLength(2);
    expect(requestedPages[0]).toContain('page=1');
    expect(requestedPages[1]).toContain('page=2');
  });

  it('does not treat todoItems-only DB as empty during auto-backup', async () => {
    await saveCloudSyncConfig({ enabled: true, autoBackup: true, token: 'ghp_todo_only', gistId: '' }, testDb);
    await createTodoItem(
      {
        title: '只记录了一条课题组待办',
        category: 'lab',
        dueDate: '2027-01-05'
      },
      testDb
    );

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.includes('/gists?per_page=100') && method === 'GET') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.endsWith('/gists') && method === 'POST') {
        return new Response(JSON.stringify({ id: 'gist_todo_only', public: false, updated_at: '2027-01-02T10:00:00Z' }), {
          status: 201,
          headers: { etag: 'W/"etag-todo-1"' }
        });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(res.skippedEmpty).toBeFalsy();
    expect(res.gistId).toBe('gist_todo_only');
  });

  it('does not treat dailyCheckIns-only DB as empty during auto-backup', async () => {
    await saveCloudSyncConfig({ enabled: true, autoBackup: true, token: 'ghp_checkin_only', gistId: '' }, testDb);
    await upsertDailyCheckIn({ date: '2027-01-02', energyScore: 4, moodScore: 4, tags: ['实验顺'] }, testDb);

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url.includes('/gists?per_page=100') && method === 'GET') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.endsWith('/gists') && method === 'POST') {
        return new Response(
          JSON.stringify({ id: 'gist_checkin_only', public: false, updated_at: '2027-01-02T11:00:00Z' }),
          { status: 201, headers: { etag: 'W/"etag-ci-1"' } }
        );
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await pushBackupToGitHubGist({ isAuto: true }, testDb);
    expect(res.skippedEmpty).toBeFalsy();
    expect(res.gistId).toBe('gist_checkin_only');
  });
});
