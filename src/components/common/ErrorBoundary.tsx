import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Download, RefreshCw } from 'lucide-react';
import { db } from '../../db/database';

interface ErrorBoundaryProps {
  children: ReactNode;
  level?: 'root' | 'section';
  resetKey?: string | number;
  label?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  exporting: boolean;
  exportStatus: string | null;
}

export function isChunkLoadError(error: Error | null): boolean {
  if (!error) return false;
  if (error.name === 'ChunkLoadError') return true;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    error.message || ''
  );
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      exporting: false,
      exportStatus: null
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 仅在开发/控制台留存诊断栈，不阻断页面恢复
    console.error('[QingJi ErrorBoundary]', this.props.label ?? this.props.level ?? 'root', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null, exporting: false, exportStatus: null });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, error: null, exporting: false, exportStatus: null });
  };

  private handleReloadLatest = async (): Promise<void> => {
    if (!isChunkLoadError(this.state.error)) {
      window.location.reload();
      return;
    }
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((reg) => reg.unregister().catch(() => false)));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
      }
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('_r', String(Date.now()));
      window.location.replace(nextUrl.toString());
    } catch {
      window.location.reload();
    }
  };

  private handleEmergencyExport = async (): Promise<void> => {
    if (this.state.exporting) return;
    this.setState({ exporting: true, exportStatus: null });
    try {
      const { buildExportFileName, exportBackupJson, triggerFileDownload } = await import(
        '../../services/importExportService'
      );
      // 优先走无写副作用的标准备份导出（不写 lastBackupAt，避免崩溃态下二次异常）
      const json = await exportBackupJson(db, { skipMetaWrite: true });
      triggerFileDownload(
        json,
        buildExportFileName('轻记紧急备份', 'json'),
        'application/json;charset=utf-8'
      );
      this.setState({
        exporting: false,
        exportStatus: '已成功导出标准只读备份文件（可直接用于正常恢复）'
      });
    } catch {
      try {
        // 二级降级：不依赖任何外部动态分片，直接用 Promise.allSettled 读取全部本地表直出，确保断网/ChunkLoadError 也能抢救数据
        const tableList = db.tables;
        const settled = await Promise.allSettled(
          tableList.map(async (table) => {
            const rows = await table.toArray();
            if (table.name === 'settings') {
              return rows.filter(
                (r: { key?: string }) => r?.key !== 'aiConfig' && r?.key !== 'cloudSyncConfig'
              );
            }
            return rows;
          })
        );
        const tables: Record<string, unknown> = {};
        const errors: Record<string, string> = {};
        settled.forEach((result, idx) => {
          const name = tableList[idx].name;
          if (result.status === 'fulfilled') {
            tables[name] = result.value;
          } else {
            tables[name] = [];
            errors[name] = result.reason instanceof Error ? result.reason.message : String(result.reason);
          }
        });
        const rawDump = JSON.stringify(
          { emergencyDump: true, exportedAt: new Date().toISOString(), tables, errors },
          null,
          2
        );
        const blob = new Blob([rawDump], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'qingji-emergency-dump.json';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, 10_000);
        this.setState({
          exporting: false,
          exportStatus: '已通过离线直出模式抢救导出 qingji-emergency-dump.json'
        });
      } catch (dumpErr) {
        this.setState({
          exporting: false,
          exportStatus: `导出失败：${dumpErr instanceof Error ? dumpErr.message : '未知错误'}`
        });
      }
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const chunkError = isChunkLoadError(this.state.error);
    const isRoot = (this.props.level ?? 'root') === 'root';

    return (
      <div
        className={`${
          isRoot ? 'min-h-[100dvh] bg-slate-50 dark:bg-[#0D0D10]' : 'min-h-[60vh]'
        } flex items-center justify-center p-5`}
      >
        <div className="w-full max-w-md rounded-3xl bg-white dark:bg-[#151518] border border-slate-200/80 dark:border-slate-800 p-6 shadow-sm space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                {chunkError ? '检测到新版本资源，需刷新加载' : '当前页面渲染遇到异常'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {chunkError
                  ? '应用刚刚更新了新版本，当前标签页引用的旧资源模块已失效。点击下方按钮刷新即可恢复，你的本地账本数据完好无损。'
                  : '请放心，你的本地 IndexedDB 账本与健康数据均安全保存在本机，并未丢失。你可以先重试恢复，或一键导出本地数据备份。'}
              </p>
            </div>
          </div>

          {!chunkError && this.state.error?.message && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/80 px-3 py-2 text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all max-h-24 overflow-y-auto">
              {this.state.error.message}
            </div>
          )}

          <div className="space-y-2">
            {chunkError ? (
              <button
                type="button"
                onClick={this.handleReloadLatest}
                className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-4 h-4" />
                刷新加载最新版本
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={this.handleRetry}
                  className="py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  重试当前页面
                </button>
                <button
                  type="button"
                  onClick={this.handleReloadLatest}
                  className="py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
                >
                  重新加载应用
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={this.state.exporting}
              onClick={() => void this.handleEmergencyExport()}
              className="w-full py-2.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {this.state.exporting ? '正在导出本地备份...' : '紧急导出本地数据备份 (只读)'}
            </button>
          </div>

          {this.state.exportStatus && (
            <div className="text-[11px] px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 leading-relaxed">
              {this.state.exportStatus}
            </div>
          )}
        </div>
      </div>
    );
  }
}
