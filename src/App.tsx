import { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, HeartPulse, ListOrdered, Plus, RefreshCw, RotateCcw, Wallet } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { db, ensureDatabaseInitialized, getCloudSyncConfig, getCustomDrinkPresets, getPreferences, savePreferences } from './db/database';
import type { ThemeMode, Transaction, TransactionSnapshot } from './types';
import { restoreTransactionSnapshot } from './services/ledgerService';
import { pushBackupToGitHubGist } from './services/cloudSyncService';
import { getLocalMonthString } from './utils/date';
import { TransactionsPage } from './pages/TransactionsPage';
import { StatsPage } from './pages/StatsPage';
import { HealthPage, type HealthSubTab } from './pages/HealthPage';
import { AssetsPage, type AssetsSubTab } from './pages/AssetsPage';
import { SettingsPage } from './pages/SettingsPage';
import { RecordModal } from './components/record/RecordModal';
import { AIRecordModal } from './components/ai/AIRecordModal';
import { AIAnalysisModal } from './components/ai/AIAnalysisModal';
import { AIHealthAnalysisModal } from './components/health/AIHealthAnalysisModal';
import { InvoiceCenterModal } from './components/invoice/InvoiceCenterModal';
import { FixedExpensePlanModal } from './components/plan/FixedExpensePlanModal';
import { REIMBURSE_CATEGORY_ID } from './services/reimburseService';
import { useModalBackHandler } from './hooks/useModalBackHandler';

type NavTab = 'transactions' | 'stats' | 'health' | 'assets';

interface ToastState {
  message: string;
  variant: 'success' | 'error' | 'info';
  undoSnapshot?: TransactionSnapshot;
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('transactions');
  const [healthSubTab, setHealthSubTab] = useState<HealthSubTab>('caffeine');
  const [assetsSubTab, setAssetsSubTab] = useState<AssetsSubTab>('accounts');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedDebtIdExternal, setSelectedDebtIdExternal] = useState<string | null>(null);
  const [settingsExternalDrawer, setSettingsExternalDrawer] = useState<'budget' | 'ai' | null>(null);
  const [month, setMonth] = useState(getLocalMonthString());

  const [recordOpen, setRecordOpen] = useState(false);
  const [recordDefaultTab, setRecordDefaultTab] = useState<'expense' | 'income' | 'transfer' | 'refund'>('expense');
  const [recordDefaultCategoryId, setRecordDefaultCategoryId] = useState<string | undefined>(undefined);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAnalysisState, setAiAnalysisState] = useState<{ open: boolean; scope: 'month' | 'year'; month: string }>({
    open: false,
    scope: 'month',
    month: getLocalMonthString()
  });
  const [aiHealthOpen, setAiHealthOpen] = useState(false);
  const [highlightedReimburseTxId, setHighlightedReimburseTxId] = useState<string | null>(null);
  const [fixedPlansOpen, setFixedPlansOpen] = useState(false);

  const openSettings = useCallback((drawer: 'budget' | 'ai' | null = null) => {
    setSettingsExternalDrawer(drawer);
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsExternalDrawer(null);
  }, []);

  useModalBackHandler(settingsOpen && !settingsExternalDrawer, closeSettings, 'app_settings_overlay');
  const [invoiceCenterState, setInvoiceCenterState] = useState<{
    open: boolean;
    tab: 'invoices' | 'headers';
    prefillTx: Transaction | null;
    filterTxId: string | null;
  }>({
    open: false,
    tab: 'invoices',
    prefillTx: null,
    filterTxId: null
  });

  const [themeMode, setThemeMode] = useState<ThemeMode>('system');
  const [hideAmounts, setHideAmounts] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // 监听全量账本与健康数据变更指纹（含睡眠、饮品、自定义饮品、洗护、发票、心愿单），用于防抖自动静默云备份
  const dataFingerprint = useLiveQuery(async () => {
    const [txs, debts, reps, accs, budgets, plans, consumables, gearItems, invoices, invoiceHeaders, drinkLogs, wishlistItems, sleepRecords, careRoutines, customDrinks] =
      await Promise.all([
        db.transactions.toArray(),
        db.debts.toArray(),
        db.debtRepayments.toArray(),
        db.accounts.toArray(),
        db.budgets.toArray(),
        db.fixedPlans.toArray(),
        db.consumables.toArray(),
        db.gearItems.toArray(),
        db.invoices.toArray(),
        db.invoiceHeaders.toArray(),
        db.drinkLogs.toArray(),
        db.wishlistItems.toArray(),
        db.sleepRecords.toArray(),
        db.careRoutines.toArray(),
        getCustomDrinkPresets()
      ]);
    const maxTxUpdated = txs.reduce((m, t) => Math.max(m, t.updatedAt), 0);
    const maxDebtUpdated = debts.reduce((m, d) => Math.max(m, d.updatedAt), 0);
    const maxPlanUpdated = plans.reduce((m, p) => Math.max(m, p.updatedAt), 0);
    const maxConsUpdated = consumables.reduce((m, c) => Math.max(m, c.updatedAt), 0);
    const maxGearUpdated = gearItems.reduce((m, g) => Math.max(m, g.updatedAt), 0);
    const maxInvUpdated = invoices.reduce((m, i) => Math.max(m, i.updatedAt), 0);
    const maxHdrUpdated = invoiceHeaders.reduce((m, h) => Math.max(m, h.updatedAt), 0);
    const maxDrinkUpdated = drinkLogs.reduce((m, d) => Math.max(m, d.updatedAt), 0);
    const maxWishUpdated = wishlistItems.reduce((m, w) => Math.max(m, w.updatedAt), 0);
    const maxSleepUpdated = sleepRecords.reduce((m, s) => Math.max(m, s.updatedAt), 0);
    const maxCareUpdated = careRoutines.reduce((m, c) => Math.max(m, c.updatedAt), 0);
    return `${txs.length}:${maxTxUpdated}|${debts.length}:${maxDebtUpdated}|${reps.length}|${accs.length}|${budgets.length}|${plans.length}:${maxPlanUpdated}|${consumables.length}:${maxConsUpdated}|${gearItems.length}:${maxGearUpdated}|${invoices.length}:${maxInvUpdated}|${invoiceHeaders.length}:${maxHdrUpdated}|${drinkLogs.length}:${maxDrinkUpdated}|${wishlistItems.length}:${maxWishUpdated}|${sleepRecords.length}:${maxSleepUpdated}|${careRoutines.length}:${maxCareUpdated}|${customDrinks.length}`;
  }, []);

  const prevFingerprintRef = useRef<string | null>(null);
  const autoBackupTimerRef = useRef<number | null>(null);
  const pendingCloudSyncRef = useRef(false);
  const cloudSyncRunningRef = useRef(false);

  const flushAutoCloudBackup = useCallback(async () => {
    if (!pendingCloudSyncRef.current || cloudSyncRunningRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const conf = await getCloudSyncConfig();
    if (!conf.enabled || !conf.autoBackup || !conf.token.trim()) {
      pendingCloudSyncRef.current = false;
      return;
    }
    cloudSyncRunningRef.current = true;
    try {
      await pushBackupToGitHubGist({ isAuto: true });
      pendingCloudSyncRef.current = false;
    } catch {
      // 自动静默备份失败保留待同步标记，待下次恢复网络或变更时自动重试；详情已记入 cloudSyncConfig
    } finally {
      cloudSyncRunningRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!ready || !dataFingerprint) return;
    if (prevFingerprintRef.current === null) {
      prevFingerprintRef.current = dataFingerprint;
      return;
    }
    if (prevFingerprintRef.current === dataFingerprint) return;
    prevFingerprintRef.current = dataFingerprint;
    pendingCloudSyncRef.current = true;

    if (autoBackupTimerRef.current) {
      window.clearTimeout(autoBackupTimerRef.current);
    }

    autoBackupTimerRef.current = window.setTimeout(() => {
      void flushAutoCloudBackup();
    }, 6000);

    return () => {
      if (autoBackupTimerRef.current) {
        window.clearTimeout(autoBackupTimerRef.current);
      }
    };
  }, [ready, dataFingerprint, flushAutoCloudBackup]);

  // 切后台或恢复联网时，自动补传待同步的云备份（避免刚记完账锁屏或断网漏传）
  useEffect(() => {
    if (!ready) return;
    const handleOnline = () => {
      void flushAutoCloudBackup();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && pendingCloudSyncRef.current) {
        void flushAutoCloudBackup();
      }
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [ready, flushAutoCloudBackup]);

  // PWA prompt 模式：发现新版本时柔和提示，绝不在记账途中静默刷新；并在切回前台/联网时主动检查新版本
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      swRegRef.current = registration ?? null;
      if (registration) {
        void registration.update().catch(() => {});
      }
    }
  });

  useEffect(() => {
    const checkSwUpdate = () => {
      if (document.visibilityState === 'visible' && swRegRef.current) {
        void swRegRef.current.update().catch(() => {});
      }
    };
    const handleFocus = () => {
      if (swRegRef.current) {
        void swRegRef.current.update().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', checkSwUpdate);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleFocus);
    return () => {
      document.removeEventListener('visibilitychange', checkSwUpdate);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleFocus);
    };
  }, []);

  /** 安全强制拉取最新前端页面（仅清理静态资源缓存与旧 Service Worker，绝不动 IndexedDB 本地数据） */
  const handleForceCheckUpdate = useCallback(async () => {
    try {
      if (needRefresh) {
        await updateServiceWorker(true);
        return;
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          await reg.update().catch(() => {});
          if (reg.waiting) {
            await updateServiceWorker(true);
            return;
          }
        }
        // 若受 GitHub Pages 10 分钟 HTTP 缓存影响尚未触发 waiting，注销旧 SW + 清静态缓存后强制重载（IndexedDB 100% 保留）
        for (const reg of regs) {
          await reg.unregister();
        }
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('_r', String(Date.now()));
      window.location.replace(nextUrl.toString());
    } catch {
      window.location.reload();
    }
  }, [needRefresh, updateServiceWorker]);

  const showToast = useCallback(
    (message: string, variant: 'success' | 'error' | 'info' = 'info', undoSnapshot?: TransactionSnapshot) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setToast({ message, variant, undoSnapshot });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, undoSnapshot ? 5200 : 2800);
    },
    []
  );

  // 初始化数据库与偏好
  useEffect(() => {
    let mounted = true;
    (async () => {
      await ensureDatabaseInitialized();
      const prefs = await getPreferences();
      if (mounted) {
        setThemeMode(prefs.theme);
        setHideAmounts(Boolean(prefs.hideAmounts));
        setReady(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const handleToggleHideAmounts = useCallback(() => {
    setHideAmounts((prev) => {
      const next = !prev;
      void savePreferences({ hideAmounts: next });
      return next;
    });
  }, []);

  // 应用深色/浅色主题并更新浏览器状态栏 theme-color
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = themeMode === 'dark' || (themeMode === 'system' && media.matches);
      setIsDark(dark);
      document.documentElement.classList.toggle('dark', dark);
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute('content', dark ? '#0A0A0C' : '#F5F5F7');
      }
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [themeMode]);

  const handleOpenNewRecord = (
    defaultTab: 'expense' | 'income' | 'transfer' | 'refund' = 'expense',
    defaultCategoryId?: string
  ) => {
    setEditingTx(null);
    setRecordDefaultTab(defaultTab);
    setRecordDefaultCategoryId(defaultCategoryId);
    setRecordOpen(true);
  };

  const handleEditTransaction = (tx: Transaction) => {
    setRecordDefaultCategoryId(undefined);
    setEditingTx(tx);
    setRecordOpen(true);
  };

  const handleDeletedWithUndo = (snapshot: TransactionSnapshot) => {
    showToast('已删除该笔记录', 'info', snapshot);
  };

  const handleUndoDelete = async () => {
    if (!toast?.undoSnapshot) return;
    try {
      await restoreTransactionSnapshot(toast.undoSnapshot);
      showToast('已恢复删除的记录', 'success');
    } catch {
      showToast('恢复失败', 'error');
    }
  };

  const handleOpenDebtFromTx = (debtId: string) => {
    setActiveTab('assets');
    setAssetsSubTab('debts');
    setSelectedDebtIdExternal(debtId);
  };

  if (!ready) {
    return (
      <div className="app-viewport flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 gap-3">
        <div className="w-12 h-12 rounded-2xl bg-emerald-500 text-white font-extrabold text-xl flex items-center justify-center shadow-lg">
          轻
        </div>
        <div className="text-xs text-slate-400">正在加载本地账本...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <div className="max-w-lg mx-auto min-h-screen relative">
        {/* 顶部安全区占位 */}
        <div className="safe-pt" />

        {/* PWA 新版本手动更新提示条（固定悬浮顶栏，绝不漏看） */}
        {needRefresh && (
          <div className="sticky top-2 z-50 mx-4 mt-2 px-3.5 py-2.5 rounded-2xl bg-slate-900 dark:bg-emerald-600 text-white text-xs flex items-center justify-between gap-2 shadow-lg">
            <span className="flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" />
              发现新版本，建议刷新以获得最新体验
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setNeedRefresh(false)}
                className="text-slate-300 dark:text-emerald-100"
              >
                稍后
              </button>
              <button
                type="button"
                onClick={() => void updateServiceWorker(true)}
                className="px-2.5 py-1 rounded-lg bg-emerald-500 dark:bg-white text-white dark:text-emerald-700 font-bold"
              >
                立即更新
              </button>
            </div>
          </div>
        )}

        {/* 主内容区 */}
        <main>
          {activeTab === 'transactions' && (
            <TransactionsPage
              month={month}
              onChangeMonth={setMonth}
              hideAmounts={hideAmounts}
              onToggleHideAmounts={handleToggleHideAmounts}
              onEditTransaction={handleEditTransaction}
              onOpenDebtDetail={handleOpenDebtFromTx}
              onOpenReimburseTab={() => {
                setActiveTab('assets');
                setAssetsSubTab('reimburse');
              }}
              onOpenAI={() => setAiOpen(true)}
              onOpenBudgetSettings={() => openSettings('budget')}
              onOpenSettings={() => openSettings(null)}
            />
          )}

          {activeTab === 'stats' && (
            <StatsPage
              month={month}
              onChangeMonth={setMonth}
              isDark={isDark}
              hideAmounts={hideAmounts}
              onToggleHideAmounts={handleToggleHideAmounts}
              onEditTransaction={handleEditTransaction}
              onOpenDebtDetail={handleOpenDebtFromTx}
              onOpenAIAnalysis={(scope, m) => setAiAnalysisState({ open: true, scope, month: m })}
              onOpenFixedPlans={() => setFixedPlansOpen(true)}
              onOpenSettings={() => openSettings(null)}
            />
          )}

          {activeTab === 'health' && (
            <HealthPage
              activeSubTab={healthSubTab}
              onChangeSubTab={setHealthSubTab}
              isDark={isDark}
              hideAmounts={hideAmounts}
              onOpenSettings={() => openSettings(null)}
              onOpenAISettings={() => openSettings('ai')}
              onOpenHealthAI={() => setAiHealthOpen(true)}
              onToast={(m, v) => showToast(m, v)}
            />
          )}

          {activeTab === 'assets' && (
            <AssetsPage
              activeSubTab={assetsSubTab}
              onChangeSubTab={setAssetsSubTab}
              hideAmounts={hideAmounts}
              onToggleHideAmounts={handleToggleHideAmounts}
              selectedDebtIdExternal={selectedDebtIdExternal}
              onClearExternalDebt={() => setSelectedDebtIdExternal(null)}
              highlightedReimburseTxId={highlightedReimburseTxId}
              onClearHighlightedReimburseTx={() => setHighlightedReimburseTxId(null)}
              onOpenTransfer={() => handleOpenNewRecord('transfer')}
              onQuickAddReimburse={() => handleOpenNewRecord('expense', REIMBURSE_CATEGORY_ID)}
              onOpenInvoiceCenter={(opts) =>
                setInvoiceCenterState({
                  open: true,
                  tab: opts?.tab ?? 'invoices',
                  prefillTx: opts?.prefillTx ?? null,
                  filterTxId: opts?.filterTxId ?? null
                })
              }
              onEditTransaction={handleEditTransaction}
              onOpenSettings={() => openSettings(null)}
              onToast={(m, v) => showToast(m, v)}
            />
          )}
        </main>

        {/* 设置与数据全屏视图（顶部右上角齿轮唤起，支持鸿蒙侧滑返回） */}
        {settingsOpen && (
          <div className="fixed inset-0 z-40 bg-slate-50 dark:bg-slate-950 overflow-y-auto">
            <div className="max-w-lg mx-auto min-h-screen safe-pt">
              <SettingsPage
                month={month}
                externalDrawer={settingsExternalDrawer}
                onClearExternalDrawer={() => setSettingsExternalDrawer(null)}
                onClose={closeSettings}
                onOpenInvoiceCenter={(tab = 'invoices') => {
                  closeSettings();
                  setInvoiceCenterState({ open: true, tab, prefillTx: null, filterTxId: null });
                }}
                onOpenFixedPlans={() => {
                  closeSettings();
                  setFixedPlansOpen(true);
                }}
                onOpenConsumables={() => {
                  closeSettings();
                  setActiveTab('assets');
                  setAssetsSubTab('items');
                }}
                onThemeChange={setThemeMode}
                onCheckAppUpdate={handleForceCheckUpdate}
                onToast={(m, v) => showToast(m, v)}
              />
            </div>
          </div>
        )}

        {/* 底部 5-Tab 毛玻璃导航栏（方案 A2：明细 | 统计 | [+] | 健康 | 资产） */}
        <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white/90 dark:bg-slate-900/90 backdrop-blur-xl border-t border-black/[0.06] dark:border-white/[0.07] safe-pb">
          <div className="max-w-lg mx-auto grid grid-cols-5 items-center h-16 px-2">
            <button
              type="button"
              onClick={() => {
                closeSettings();
                setActiveTab('transactions');
              }}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition ${
                !settingsOpen && activeTab === 'transactions'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              <ListOrdered className={`w-5 h-5 ${!settingsOpen && activeTab === 'transactions' ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
              <span className={`text-[10px] ${!settingsOpen && activeTab === 'transactions' ? 'font-bold' : 'font-medium'}`}>明细</span>
            </button>

            <button
              type="button"
              onClick={() => {
                closeSettings();
                setActiveTab('stats');
              }}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition ${
                !settingsOpen && activeTab === 'stats'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              <BarChart3 className={`w-5 h-5 ${!settingsOpen && activeTab === 'stats' ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
              <span className={`text-[10px] ${!settingsOpen && activeTab === 'stats' ? 'font-bold' : 'font-medium'}`}>统计</span>
            </button>

            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => handleOpenNewRecord('expense')}
                aria-label="记一笔"
                className="w-12 h-11 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white shadow-md shadow-emerald-500/25 flex items-center justify-center active:scale-95 transition"
              >
                <Plus className="w-6 h-6 stroke-[2.4]" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                closeSettings();
                setActiveTab('health');
              }}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition ${
                !settingsOpen && activeTab === 'health'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              <HeartPulse className={`w-5 h-5 ${!settingsOpen && activeTab === 'health' ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
              <span className={`text-[10px] ${!settingsOpen && activeTab === 'health' ? 'font-bold' : 'font-medium'}`}>健康</span>
            </button>

            <button
              type="button"
              onClick={() => {
                closeSettings();
                setActiveTab('assets');
              }}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition ${
                !settingsOpen && activeTab === 'assets'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              <Wallet className={`w-5 h-5 ${!settingsOpen && activeTab === 'assets' ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
              <span className={`text-[10px] ${!settingsOpen && activeTab === 'assets' ? 'font-bold' : 'font-medium'}`}>资产</span>
            </button>
          </div>
        </nav>

        {/* 全局 Toast + 5 秒撤销删除恢复条 */}
        {toast && (
          <div className="fixed left-4 right-4 bottom-24 z-50 max-w-md mx-auto pointer-events-none flex justify-center">
            <div
              className={`pointer-events-auto px-4 py-2.5 rounded-2xl shadow-lg text-xs font-semibold flex items-center gap-3 ${
                toast.variant === 'error'
                  ? 'bg-rose-600 text-white'
                  : toast.variant === 'success'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-900 dark:bg-slate-800 text-white'
              }`}
            >
              <span>{toast.message}</span>
              {toast.undoSnapshot && (
                <button
                  type="button"
                  onClick={() => void handleUndoDelete()}
                  className="px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-white font-bold flex items-center gap-1 shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  撤销
                </button>
              )}
            </div>
          </div>
        )}

        {/* 记一笔全屏弹窗 */}
        <RecordModal
          isOpen={recordOpen}
          editingTx={editingTx}
          defaultTab={recordDefaultTab}
          defaultCategoryId={recordDefaultCategoryId}
          onClose={() => setRecordOpen(false)}
          onOpenAI={() => setAiOpen(true)}
          onToast={(m, v) => showToast(m, v)}
          onDeletedWithUndo={handleDeletedWithUndo}
        />

        {/* AI 识别快记全屏弹窗 */}
        <AIRecordModal
          isOpen={aiOpen}
          onClose={() => setAiOpen(false)}
          onOpenAISettings={() => openSettings('ai')}
          onToast={(m, v) => showToast(m, v)}
        />

        {/* AI 财务分析多轮对话全屏弹窗 */}
        <AIAnalysisModal
          isOpen={aiAnalysisState.open}
          scope={aiAnalysisState.scope}
          month={aiAnalysisState.month}
          onClose={() => setAiAnalysisState((prev) => ({ ...prev, open: false }))}
          onOpenAISettings={() => openSettings('ai')}
          onToast={(m, v) => showToast(m, v)}
        />

        {/* AI 健康分析独立全屏弹窗（仅传健康数据，与财务分析彻底分开） */}
        <AIHealthAnalysisModal
          isOpen={aiHealthOpen}
          onClose={() => setAiHealthOpen(false)}
          onOpenAISettings={() => openSettings('ai')}
          onToast={(m, v) => showToast(m, v)}
        />

        {/* 发票管理与发票抬头全屏弹窗 */}
        <InvoiceCenterModal
          isOpen={invoiceCenterState.open}
          initialTab={invoiceCenterState.tab}
          prefillTx={invoiceCenterState.prefillTx}
          filterTxId={invoiceCenterState.filterTxId}
          onClose={() =>
            setInvoiceCenterState({ open: false, tab: 'invoices', prefillTx: null, filterTxId: null })
          }
          onLocateReimburseTx={(txId) => {
            setActiveTab('assets');
            setAssetsSubTab('reimburse');
            setHighlightedReimburseTxId(txId);
          }}
          onToast={(m, v) => showToast(m, v)}
        />

        {/* 固定支出前置规划全屏弹窗 */}
        <FixedExpensePlanModal
          isOpen={fixedPlansOpen}
          hideAmounts={hideAmounts}
          onToggleHideAmounts={handleToggleHideAmounts}
          onClose={() => setFixedPlansOpen(false)}
          onToast={(m, v) => showToast(m, v)}
        />
      </div>
    </div>
  );
}
