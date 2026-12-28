import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ensureDatabaseInitialized,
  getCloudSyncConfig,
  QingJiDB,
  saveAIConfig,
  saveCloudSyncConfig
} from '../db/database';
import { createTransaction, getAccountCurrentBalance } from './ledgerService';
import {
  CLOUD_GIST_FILENAME,
  pullBackupFromGitHubGist,
  pushBackupToGitHubGist
} from './cloudSyncService';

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
});
