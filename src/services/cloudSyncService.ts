import { db, getCloudSyncConfig, saveCloudSyncConfig, type QingJiDB } from '../db/database';
import type { CloudSyncConfig } from '../types';
import { exportBackupJson, restoreBackupJson } from './importExportService';

export const CLOUD_GIST_FILENAME = 'qingji-ledger-backup.json';
export const CLOUD_GIST_DESCRIPTION = '轻记 QingJi 个人账本私有云备份（自动管理，请勿公开）';
export const GITHUB_CREATE_TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=gist&description=QingJi-Ledger-Backup';

const GITHUB_API_BASE = 'https://api.github.com';

interface GitHubGistFile {
  filename?: string;
  content?: string;
  truncated?: boolean;
  raw_url?: string;
}

interface GitHubGistResponse {
  id: string;
  public: boolean;
  updated_at?: string;
  description?: string;
  files?: Record<string, GitHubGistFile>;
}

function buildHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json'
  };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 20_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('GitHub 请求超时（20秒），请检查网络连接');
    }
    throw new Error('无法连接 GitHub API，请检查网络环境');
  } finally {
    clearTimeout(timer);
  }
}

async function parseGitHubError(res: Response): Promise<string> {
  if (res.status === 401) return 'GitHub Token 无效或已过期，请重新生成并粘贴';
  if (res.status === 403) return 'GitHub Token 权限不足（请确保勾选了 gist 权限）或触发速率限制';
  if (res.status === 404) return '未找到对应的云端备份 Gist（可能已被删除）';
  const text = await res.text().catch(() => '');
  return `GitHub 返回错误 (${res.status}): ${text.slice(0, 120) || res.statusText}`;
}

/**
 * 扫描当前用户 Gists，自动寻找已有的私有备份 Gist（换新手机无需手动记录 gistId）。
 */
export async function findExistingBackupGist(token: string): Promise<GitHubGistResponse | null> {
  const res = await fetchWithTimeout(`${GITHUB_API_BASE}/gists?per_page=100`, {
    method: 'GET',
    headers: buildHeaders(token)
  });
  if (!res.ok) {
    throw new Error(await parseGitHubError(res));
  }
  const list = (await res.json()) as GitHubGistResponse[];
  const matched = list.find((g) => g.files && Boolean(g.files[CLOUD_GIST_FILENAME]));
  return matched ?? null;
}

/**
 * 验证 Token 有效性，并顺便探测是否已有云端备份。
 */
export async function testAndDiscoverCloudBackup(
  token: string,
  targetDb: QingJiDB = db
): Promise<{ foundGistId: string | null; updatedAt: string | null }> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error('请先输入 GitHub Token');
  }
  const existing = await findExistingBackupGist(trimmed);
  if (existing) {
    await saveCloudSyncConfig(
      {
        token: trimmed,
        gistId: existing.id,
        enabled: true
      },
      targetDb
    );
    return {
      foundGistId: existing.id,
      updatedAt: existing.updated_at ?? null
    };
  }
  return { foundGistId: null, updatedAt: null };
}

export interface CloudBackupResult {
  gistId: string;
  syncedAt: number;
  createdNew: boolean;
  skippedEmpty?: boolean;
}

/**
 * 将当前账本备份至 GitHub 私有 Gist（public: false）。
 * - 自动备份模式（isAuto = true）下，若本地无任何流水和借贷，安全跳过以防新手机空库覆盖云端历史数据！
 * - 自动先复用配置中的 gistId，若为空则先查云端是否已有备份避免重复创建垃圾 Gist。
 */
export async function pushBackupToGitHubGist(
  options: {
    isAuto?: boolean;
    overrideConfig?: Partial<CloudSyncConfig>;
  } = {},
  targetDb: QingJiDB = db
): Promise<CloudBackupResult> {
  const stored = await getCloudSyncConfig(targetDb);
  const config: CloudSyncConfig = { ...stored, ...(options.overrideConfig ?? {}) };
  const token = config.token.trim();

  if (!token) {
    throw new Error('尚未配置 GitHub Token');
  }

  // 防空白覆盖保护：自动静默备份绝不拿空账本去覆盖云端
  if (options.isAuto) {
    const [txCount, debtCount, gearCount, consCount, invCount, drinkCount, wishCount] = await Promise.all([
      targetDb.transactions.count(),
      targetDb.debts.count(),
      targetDb.gearItems.count(),
      targetDb.consumables.count(),
      targetDb.invoices.count(),
      targetDb.drinkLogs.count(),
      targetDb.wishlistItems.count()
    ]);
    if (
      txCount === 0 &&
      debtCount === 0 &&
      gearCount === 0 &&
      consCount === 0 &&
      invCount === 0 &&
      drinkCount === 0 &&
      wishCount === 0
    ) {
      return {
        gistId: config.gistId,
        syncedAt: Date.now(),
        createdNew: false,
        skippedEmpty: true
      };
    }
  }

  try {
    const jsonContent = await exportBackupJson(targetDb);
    let gistId = config.gistId.trim();

    if (!gistId) {
      const existing = await findExistingBackupGist(token);
      if (existing) {
        gistId = existing.id;
      }
    }

    let createdNew = false;
    let res: Response;

    if (gistId) {
      res = await fetchWithTimeout(`${GITHUB_API_BASE}/gists/${encodeURIComponent(gistId)}`, {
        method: 'PATCH',
        headers: buildHeaders(token),
        body: JSON.stringify({
          description: CLOUD_GIST_DESCRIPTION,
          files: {
            [CLOUD_GIST_FILENAME]: {
              content: jsonContent
            }
          }
        })
      });

      // 若旧 gistId 已被用户在 GitHub 删除（404），重新创建一个私有 Gist
      if (res.status === 404) {
        gistId = '';
      } else if (!res.ok) {
        throw new Error(await parseGitHubError(res));
      }
    }

    if (!gistId) {
      createdNew = true;
      res = await fetchWithTimeout(`${GITHUB_API_BASE}/gists`, {
        method: 'POST',
        headers: buildHeaders(token),
        body: JSON.stringify({
          description: CLOUD_GIST_DESCRIPTION,
          public: false,
          files: {
            [CLOUD_GIST_FILENAME]: {
              content: jsonContent
            }
          }
        })
      });
      if (!res.ok) {
        throw new Error(await parseGitHubError(res));
      }
      const created = (await res.json()) as GitHubGistResponse;
      gistId = created.id;
    }

    const now = Date.now();
    await saveCloudSyncConfig(
      {
        enabled: true,
        token,
        gistId,
        lastSyncAt: now,
        lastSyncStatus: 'success',
        lastSyncMessage: options.isAuto ? '已自动备份至 GitHub 私有云' : '已手动备份至 GitHub 私有云'
      },
      targetDb
    );

    return { gistId, syncedAt: now, createdNew };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '云端备份失败';
    await saveCloudSyncConfig(
      {
        lastSyncStatus: 'error',
        lastSyncMessage: msg
      },
      targetDb
    );
    throw err;
  }
}

/**
 * 从 GitHub 私有 Gist 拉取备份并通过两阶段安全校验恢复到本地 IndexedDB。
 * 恢复时完整保留本机 AI 配置与 GitHub 同步配置。
 */
export async function pullBackupFromGitHubGist(
  overrideConfig?: Partial<CloudSyncConfig>,
  targetDb: QingJiDB = db
): Promise<{ accounts: number; transactions: number; debts: number; gistId: string }> {
  const stored = await getCloudSyncConfig(targetDb);
  const config: CloudSyncConfig = { ...stored, ...(overrideConfig ?? {}) };
  const token = config.token.trim();

  if (!token) {
    throw new Error('请先填写 GitHub Token');
  }

  let gistId = config.gistId.trim();
  if (!gistId) {
    const existing = await findExistingBackupGist(token);
    if (!existing) {
      throw new Error('在你的 GitHub 账号下未找到轻记云备份（请确认是否已备份过）');
    }
    gistId = existing.id;
  }

  const res = await fetchWithTimeout(`${GITHUB_API_BASE}/gists/${encodeURIComponent(gistId)}`, {
    method: 'GET',
    headers: buildHeaders(token)
  });
  if (!res.ok) {
    throw new Error(await parseGitHubError(res));
  }

  const gist = (await res.json()) as GitHubGistResponse;
  const fileObj = gist.files?.[CLOUD_GIST_FILENAME];
  if (!fileObj) {
    throw new Error(`云端 Gist 中不包含备份文件 ${CLOUD_GIST_FILENAME}`);
  }

  let rawJson = fileObj.content ?? '';
  // 超大备份（>1MB）时 GitHub 会标记 truncated: true，需要从 raw_url 拉完整文件
  if (fileObj.truncated && fileObj.raw_url) {
    const rawRes = await fetchWithTimeout(fileObj.raw_url, { method: 'GET' });
    if (!rawRes.ok) {
      throw new Error('下载完整云端备份文件失败');
    }
    rawJson = await rawRes.text();
  }

  if (!rawJson.trim()) {
    throw new Error('云端备份文件内容为空');
  }

  // 两阶段安全校验与原子恢复（自动保留 settings 中的 aiConfig 与 cloudSyncConfig）
  const stats = await restoreBackupJson(rawJson, targetDb);
  const now = Date.now();
  await saveCloudSyncConfig(
    {
      enabled: true,
      token,
      gistId,
      lastSyncAt: now,
      lastSyncStatus: 'success',
      lastSyncMessage: `已从云端恢复 ${stats.transactions} 条流水`
    },
    targetDb
  );

  return { ...stats, gistId };
}
