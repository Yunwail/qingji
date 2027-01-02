import {
  db,
  getCloudSyncConfig,
  getDrinkResistLogs,
  saveCloudSyncConfig,
  type QingJiDB
} from '../db/database';
import type { CloudSyncConfig } from '../types';

export const CLOUD_GIST_FILENAME = 'qingji-ledger-backup.json';
export const CLOUD_GIST_DESCRIPTION = '轻记 QingJi 个人账本私有云备份（自动管理，请勿公开）';
export const GITHUB_CREATE_TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=gist&description=QingJi-Ledger-Backup';

const GITHUB_API_BASE = 'https://api.github.com';

export const CLOUD_BACKUP_SOFT_WARN_BYTES = 5 * 1024 * 1024;
export const CLOUD_BACKUP_HARD_WARN_BYTES = 8 * 1024 * 1024;

const DEFAULT_SEEDED_CARE_IDS = new Set(['care_underwear', 'care_socks', 'care_clothes']);

export class CloudSyncConflictError extends Error {
  public readonly remoteUpdatedAt?: string;
  public readonly remoteEtag?: string;

  constructor(message: string, remoteUpdatedAt?: string, remoteEtag?: string) {
    super(message);
    this.name = 'CloudSyncConflictError';
    this.remoteUpdatedAt = remoteUpdatedAt;
    this.remoteEtag = remoteEtag;
  }
}

function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 2;
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extractBackupChecksum(rawJson: string | undefined): string | undefined {
  if (!rawJson || !rawJson.trim()) return undefined;
  try {
    const parsed = JSON.parse(rawJson) as { checksum?: unknown };
    return typeof parsed?.checksum === 'string' && parsed.checksum.trim() ? parsed.checksum.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function resolveRemoteBackupChecksum(remote: GitHubGistResponse): Promise<string | undefined> {
  const fileObj = remote.files?.[CLOUD_GIST_FILENAME];
  if (!fileObj) return undefined;

  if (!fileObj.truncated && fileObj.content) {
    return extractBackupChecksum(fileObj.content);
  }

  // 超大备份（>1MB）时 GitHub 返回 truncated: true，从 raw_url 拉取完整文件再核验 checksum
  if (fileObj.truncated && fileObj.raw_url) {
    try {
      const rawRes = await fetchWithTimeout(
        fileObj.raw_url,
        {
          method: 'GET',
          cache: 'no-store'
        },
        45_000
      );
      if (rawRes.ok) {
        const fullText = await rawRes.text();
        return extractBackupChecksum(fullText);
      }
    } catch {
      return undefined;
    }
  }

  return extractBackupChecksum(fileObj.content);
}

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
      throw new Error(`GitHub 请求超时（${Math.round(timeoutMs / 1000)}秒），请检查网络连接`);
    }
    const detail = err instanceof Error && err.message ? `（${err.message.slice(0, 80)}）` : '';
    throw new Error(`无法连接 GitHub API，请检查网络环境${detail}`);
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
 * 扫描当前用户 Gists（支持分页遍历 page=1..10），自动寻找已有的私有备份 Gist（换新手机无需手动记录 gistId）。
 */
export async function findExistingBackupGist(token: string): Promise<GitHubGistResponse | null> {
  for (let page = 1; page <= 10; page += 1) {
    const res = await fetchWithTimeout(`${GITHUB_API_BASE}/gists?per_page=100&page=${page}`, {
      method: 'GET',
      headers: buildHeaders(token),
      cache: 'no-store'
    });
    if (!res.ok) {
      throw new Error(await parseGitHubError(res));
    }
    const list = (await res.json()) as GitHubGistResponse[];
    const matched = list.find((g) => g.files && Boolean(g.files[CLOUD_GIST_FILENAME]));
    if (matched) return matched;

    const linkHeader = res.headers.get('link') ?? '';
    const hasNext = linkHeader ? /rel="next"/i.test(linkHeader) : list.length >= 100;
    if (list.length < 100 || !hasNext) {
      break;
    }
  }
  return null;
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
  payloadBytes?: number;
  sizeWarning?: 'none' | 'soft' | 'hard';
}

/**
 * 将当前账本备份至 GitHub 私有 Gist（public: false）。
 * - 自动备份模式（isAuto = true）下，若本地 11 张业务表全为空，安全跳过以防新手机空库覆盖云端历史数据！
 * - 存在已有 gistId 且非强制覆盖（force !== true）时，通过 If-None-Match (ETag) + updated_at 双校验防止多设备静默覆盖！
 */
export async function pushBackupToGitHubGist(
  options: {
    isAuto?: boolean;
    force?: boolean;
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

  // 防空白覆盖保护：自动静默备份绝不拿空账本去覆盖云端（覆盖全部 11 张业务表；默认预置且无打卡的洗护项不计为有效数据）
  if (options.isAuto) {
    const [
      txCount,
      debtCount,
      gearCount,
      consCount,
      invCount,
      drinkCount,
      wishCount,
      sleepCount,
      fixedPlanCount,
      budgetCount,
      todoCount,
      dailyCheckInCount,
      careItems,
      resistLogs
    ] = await Promise.all([
      targetDb.transactions.count(),
      targetDb.debts.count(),
      targetDb.gearItems.count(),
      targetDb.consumables.count(),
      targetDb.invoices.count(),
      targetDb.drinkLogs.count(),
      targetDb.wishlistItems.count(),
      targetDb.sleepRecords.count(),
      targetDb.fixedPlans.count(),
      targetDb.budgets.count(),
      targetDb.todoItems.count(),
      targetDb.dailyCheckIns.count(),
      targetDb.careRoutines.toArray(),
      getDrinkResistLogs(targetDb)
    ]);
    const hasCareData = careItems.some(
      (item) => item.logs.length > 0 || !DEFAULT_SEEDED_CARE_IDS.has(item.id)
    );
    if (
      txCount === 0 &&
      debtCount === 0 &&
      gearCount === 0 &&
      consCount === 0 &&
      invCount === 0 &&
      drinkCount === 0 &&
      wishCount === 0 &&
      sleepCount === 0 &&
      fixedPlanCount === 0 &&
      budgetCount === 0 &&
      todoCount === 0 &&
      dailyCheckInCount === 0 &&
      resistLogs.length === 0 &&
      !hasCareData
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
    const { exportBackupJson } = await import('./importExportService');
    const jsonContent = await exportBackupJson(targetDb);
    const payloadChecksum = extractBackupChecksum(jsonContent);
    const payloadBytes = getUtf8ByteLength(jsonContent);
    const sizeWarning: 'none' | 'soft' | 'hard' =
      payloadBytes >= CLOUD_BACKUP_HARD_WARN_BYTES
        ? 'hard'
        : payloadBytes >= CLOUD_BACKUP_SOFT_WARN_BYTES
          ? 'soft'
          : 'none';

    let gistId = config.gistId.trim();

    if (!gistId) {
      const existing = await findExistingBackupGist(token);
      if (existing) {
        gistId = existing.id;
      }
    }

    // 乐观锁冲突预检：只要目标 Gist 已存在且非强制覆盖，一律执行 preflight（彻底杜绝新设备/缺失基线覆盖云端备份）
    const shouldPreflight = Boolean(gistId) && !options.force;

    if (shouldPreflight) {
      const checkHeaders = buildHeaders(token);
      if (config.lastRemoteEtag && config.lastSyncStatus !== 'conflict') {
        checkHeaders['If-None-Match'] = config.lastRemoteEtag;
      }
      const checkRes = await fetchWithTimeout(`${GITHUB_API_BASE}/gists/${encodeURIComponent(gistId)}`, {
        method: 'GET',
        headers: checkHeaders,
        cache: 'no-store'
      });

      // Fetch API 中 304 的 res.ok 为 false，必须先判 304 放行！
      if (checkRes.status === 304) {
        // 远端未变化，零流量通过预检
      } else if (checkRes.status === 404) {
        gistId = '';
      } else if (!checkRes.ok) {
        throw new Error(await parseGitHubError(checkRes));
      } else {
        const remote = (await checkRes.json()) as GitHubGistResponse;
        const remoteEtag = checkRes.headers.get('etag') ?? undefined;
        const hasBaseline = Boolean(config.lastRemoteUpdatedAt || config.lastRemoteEtag);
        const remoteChanged = !hasBaseline
          ? true
          : config.lastRemoteUpdatedAt
            ? Boolean(remote.updated_at && remote.updated_at !== config.lastRemoteUpdatedAt)
            : Boolean(remoteEtag && remoteEtag !== config.lastRemoteEtag);

        if (remoteChanged) {
          // 内容级防误报核验：比对远端备份 checksum 与本机已知校验和 / 本次待推送校验和
          const hasFilesObj = remote.files !== undefined;
          const remoteFileObj = remote.files?.[CLOUD_GIST_FILENAME];
          const isRemoteFileEmpty =
            hasFilesObj &&
            (!remoteFileObj || (!remoteFileObj.truncated && !(remoteFileObj.content ?? '').trim()));
          const remoteChecksum = isRemoteFileEmpty ? undefined : await resolveRemoteBackupChecksum(remote);
          const knownSelfChecksums = new Set(
            [config.lastPushedChecksum, config.inFlightPushChecksum, payloadChecksum].filter(
              (v): v is string => typeof v === 'string' && v.length > 0
            )
          );
          const isSelfWritten = Boolean(remoteChecksum && knownSelfChecksums.has(remoteChecksum));

          if (isRemoteFileEmpty || isSelfWritten) {
            // 远端文件为空或确认为本机一致内容：静默对齐远端元数据并放行本次 PATCH，不报冲突
            await saveCloudSyncConfig(
              {
                lastRemoteEtag: remoteEtag,
                lastRemoteUpdatedAt: remote.updated_at,
                lastPushedChecksum: remoteChecksum ?? config.lastPushedChecksum,
                inFlightPushChecksum: undefined,
                conflictRemoteUpdatedAt: undefined,
                conflictVerified: undefined
              },
              targetDb
            );
          } else {
            const msg = '检测到云端备份已被其他设备更新，已中止覆盖。请在「设置 → 云同步」选择拉取恢复或强制覆盖。';
            await saveCloudSyncConfig(
              {
                lastSyncStatus: 'conflict',
                lastSyncMessage: msg,
                conflictRemoteUpdatedAt: remote.updated_at,
                conflictVerified: true,
                lastBackupBytes: payloadBytes
              },
              targetDb
            );
            throw new CloudSyncConflictError(msg, remote.updated_at, remoteEtag);
          }
        }
      }
    }

    // 在发送 PATCH / POST 之前记录在途校验和，防止弱网/切后台导致远端已落盘但响应丢失后的自冲突
    if (payloadChecksum) {
      await saveCloudSyncConfig({ inFlightPushChecksum: payloadChecksum }, targetDb);
    }

    let createdNew = false;
    let res: Response | null = null;
    let nextRemoteEtag: string | undefined;
    let nextRemoteUpdatedAt: string | undefined;

    if (gistId) {
      res = await fetchWithTimeout(
        `${GITHUB_API_BASE}/gists/${encodeURIComponent(gistId)}`,
        {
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
        },
        45_000
      );

      // 若旧 gistId 已被用户在 GitHub 删除（404），重新创建一个私有 Gist
      if (res.status === 404) {
        gistId = '';
        res = null;
      } else if (!res.ok) {
        throw new Error(await parseGitHubError(res));
      } else {
        nextRemoteEtag = res.headers.get('etag') ?? undefined;
        const patched = (await res.json().catch(() => ({}))) as Partial<GitHubGistResponse>;
        nextRemoteUpdatedAt = patched.updated_at ?? undefined;
      }
    }

    if (!gistId) {
      createdNew = true;
      res = await fetchWithTimeout(
        `${GITHUB_API_BASE}/gists`,
        {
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
        },
        45_000
      );
      if (!res.ok) {
        throw new Error(await parseGitHubError(res));
      }
      nextRemoteEtag = res.headers.get('etag') ?? undefined;
      const created = (await res.json()) as GitHubGistResponse;
      gistId = created.id;
      nextRemoteUpdatedAt = created.updated_at ?? undefined;
    }

    const baseMsg = options.force
      ? '已以本机为准强制覆盖 GitHub 私有云'
      : options.isAuto
        ? '已自动备份至 GitHub 私有云'
        : '已手动备份至 GitHub 私有云';
    const sizeNote =
      sizeWarning === 'hard'
        ? `（备份达 ${formatMegabytes(payloadBytes)}，建议清理旧 PDF 附件或导出本地保存）`
        : sizeWarning === 'soft'
          ? `（当前 ${formatMegabytes(payloadBytes)}）`
          : '';

    const now = Date.now();
    // 严禁在 PATCH 未解析出 updated_at 时回退保留旧时间戳，改为 undefined 并依赖 lastPushedChecksum 兜底
    await saveCloudSyncConfig(
      {
        enabled: true,
        token,
        gistId,
        lastSyncAt: now,
        lastSyncStatus: 'success',
        lastSyncMessage: `${baseMsg}${sizeNote}`,
        lastRemoteEtag: nextRemoteEtag,
        lastRemoteUpdatedAt: nextRemoteUpdatedAt,
        lastPushedChecksum: payloadChecksum,
        inFlightPushChecksum: undefined,
        lastBackupBytes: payloadBytes,
        conflictRemoteUpdatedAt: undefined,
        conflictVerified: undefined
      },
      targetDb
    );

    return { gistId, syncedAt: now, createdNew, payloadBytes, sizeWarning };
  } catch (err) {
    if (err instanceof CloudSyncConflictError) {
      throw err;
    }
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
    headers: buildHeaders(token),
    cache: 'no-store'
  });
  if (!res.ok) {
    throw new Error(await parseGitHubError(res));
  }

  const remoteEtag = res.headers.get('etag') ?? undefined;
  const gist = (await res.json()) as GitHubGistResponse;
  const fileObj = gist.files?.[CLOUD_GIST_FILENAME];
  if (!fileObj) {
    throw new Error(`云端 Gist 中不包含备份文件 ${CLOUD_GIST_FILENAME}`);
  }

  let rawJson = fileObj.content ?? '';
  // 超大备份（>1MB）时 GitHub 会标记 truncated: true，需要从 raw_url 拉完整文件
  if (fileObj.truncated && fileObj.raw_url) {
    const rawRes = await fetchWithTimeout(
      fileObj.raw_url,
      {
        method: 'GET',
        cache: 'no-store'
      },
      45_000
    );
    if (!rawRes.ok) {
      throw new Error('下载完整云端备份文件失败');
    }
    rawJson = await rawRes.text();
  }

  if (!rawJson.trim()) {
    throw new Error('云端备份文件内容为空');
  }

  const pulledChecksum = extractBackupChecksum(rawJson);

  // 两阶段安全校验与原子恢复（自动保留 settings 中的 aiConfig 与 cloudSyncConfig）
  const { restoreBackupJson } = await import('./importExportService');
  const stats = await restoreBackupJson(rawJson, targetDb);
  const now = Date.now();
  await saveCloudSyncConfig(
    {
      enabled: true,
      token,
      gistId,
      lastSyncAt: now,
      lastSyncStatus: 'success',
      lastSyncMessage: `已从云端恢复 ${stats.transactions} 条流水`,
      lastRemoteEtag: remoteEtag,
      lastRemoteUpdatedAt: gist.updated_at,
      lastPushedChecksum: pulledChecksum,
      inFlightPushChecksum: undefined,
      lastBackupBytes: getUtf8ByteLength(rawJson),
      conflictRemoteUpdatedAt: undefined,
      conflictVerified: undefined
    },
    targetDb
  );

  return { ...stats, gistId };
}
