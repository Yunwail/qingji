import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  HeartPulse,
  LayoutDashboard,
  Plus,
  RefreshCw,
  RotateCcw,
  Wallet
} from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import {
  ensureDatabaseInitialized,
  getCloudSyncConfig,
  getPreferences,
  savePreferences,
  subscribeDataRevision
} from './db/database';
import type { ThemeMode, Transaction, TransactionSnapshot, WorkbenchQuickActionId, WorkbenchWidgetId } from './types';
import { restoreTransactionSnapshot } from './services/ledgerService';
import { CloudSyncConflictError, pushBackupToGitHubGist } from './services/cloudSyncService';
import { getLocalMonthString } from './utils/date';
import { TodayPage, type TodaySubTab } from './pages/TodayPage';
import type { LedgerSubTab } from './pages/LedgerPage';
import type { HealthSubTab } from './pages/HealthPage';
import type { SupplementsSubView } from './components/health/SupplementsTab';
import type { AssetsSubTab } from './pages/AssetsPage';
import type { TodayReminderCategory } from './services/todayReminderService';
import { REIMBURSE_CATEGORY_ID } from './services/reimburseService';
import { useModalBackHandler } from './hooks/useModalBackHandler';
import { ErrorBoundary } from './components/common/ErrorBoundary';

// 非首屏 4 大页面（含合并后的账本页）与 6 个重型弹窗按需懒加载，显著压缩首屏主包体积
const LedgerPage = lazy(() => import('./pages/LedgerPage').then((m) => ({ default: m.LedgerPage })));
const HealthPage = lazy(() => import('./pages/HealthPage').then((m) => ({ default: m.HealthPage })));
const AssetsPage = lazy(() => import('./pages/AssetsPage').then((m) => ({ default: m.AssetsPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const RecordModal = lazy(() => import('./components/record/RecordModal').then((m) => ({ default: m.RecordModal })));
const AIRecordModal = lazy(() => import('./components/ai/AIRecordModal').then((m) => ({ default: m.AIRecordModal })));
const AIAnalysisModal = lazy(() =>
  import('./components/ai/AIAnalysisModal').then((m) => ({ default: m.AIAnalysisModal }))
);
const AIHealthAnalysisModal = lazy(() =>
  import('./components/health/AIHealthAnalysisModal').then((m) => ({ default: m.AIHealthAnalysisModal }))
);
const InvoiceCenterModal = lazy(() =>
  import('./components/invoice/InvoiceCenterModal').then((m) => ({ default: m.InvoiceCenterModal }))
);
const FixedExpensePlanModal = lazy(() =>
  import('./components/plan/FixedExpensePlanModal').then((m) => ({ default: m.FixedExpensePlanModal }))
);

function LazyPageFallback() {
  return (
    <div className="px-4 pt-6 pb-24 space-y-3 animate-pulse">
      <div className="h-9 w-40 rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
      <div className="h-36 rounded-[22px] bg-white dark:bg-[#151518] border border-slate-100 dark:border-slate-800" />
      <div className="h-48 rounded-[22px] bg-white dark:bg-[#151518] border border-slate-100 dark:border-slate-800" />
    </div>
  );
}

type NavTab = 'today' | 'ledger' | 'health' | 'assets';

interface ToastState {
  message: string;
  variant: 'success' | 'error' | 'info';
  undoSnapshot?: TransactionSnapshot;
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('today');
  const [todaySubTab, setTodaySubTab] = useState<TodaySubTab>('workbench');
  const [ledgerSubTab, setLedgerSubTab] = useState<LedgerSubTab>('transactions');
  const [healthSubTab, setHealthSubTab] = useState<HealthSubTab>('caffeine');
  const [externalSupplementsSubView, setExternalSupplementsSubView] = useState<SupplementsSubView | null>(null);
  const [assetsSubTab, setAssetsSubTab] = useState<AssetsSubTab>('accounts');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedDebtIdExternal, setSelectedDebtIdExternal] = useState<string | null>(null);
  const [settingsExternalDrawer, setSettingsExternalDrawer] = useState<'budget' | 'ai' | 'cloud' | null>(null);
  const [cloudConflict, setCloudConflict] = useState(false);
  const [month, setMonth] = useState(getLocalMonthString());

  const [recordOpen, setRecordOpen] = useState(false);
  const [recordDefaultTab, setRecordDefaultTab] = useState<'expense' | 'income' | 'transfer' | 'refund'>('expense');
  const [recordDefaultCategoryId, setRecordDefaultCategoryId] = useState<string | undefined>(undefined);
  const [recordDefaultAccountId, setRecordDefaultAccountId] = useState<string | undefined>(undefined);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAnalysisState, setAiAnalysisState] = useState<{ open: boolean; scope: 'month' | 'year'; month: string }>({
    open: false,
    scope: 'month',
    month: getLocalMonthString()
  });
  const [aiHealthOpen, setAiHealthOpen] = useState(false);
  const [highlightedReimburseTxId, setHighlightedReimburseTxId] = useState<string | null>(null);
  const [externalItemsSubView, setExternalItemsSubView] = useState<'gear' | 'consumables' | 'wishlist' | null>(null);
  const [fixedPlansOpen, setFixedPlansOpen] = useState(false);

  const openSettings = useCallback((drawer: 'budget' | 'ai' | 'cloud' | null = null) => {
    setSettingsExternalDrawer(drawer);
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsExternalDrawer(null);
    void getCloudSyncConfig().then((conf) => {
      setCloudConflict(conf.lastSyncStatus === 'conflict');
    });
  }, []);

  useModalBackHandler(settingsOpen, closeSettings, 'app_settings_overlay');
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

  // O(1) 纯内存 dataRevision 订阅 + 递增版本号防漏传（上传期间新记账绝不被吞）
  const autoBackupTimerRef = useRef<number | null>(null);
  const latestRevisionRef = useRef(0);
  const lastSyncedRevisionRef = useRef(0);
  const cloudSyncRunningRef = useRef(false);

  const flushAutoCloudBackup = useCallback(async () => {
    if (latestRevisionRef.current <= lastSyncedRevisionRef.current || cloudSyncRunningRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const conf = await getCloudSyncConfig();
    if (!conf.enabled || !conf.autoBackup || !conf.token.trim()) {
      lastSyncedRevisionRef.current = latestRevisionRef.current;
      return;
    }
    if (conf.lastSyncStatus === 'conflict' && conf.conflictVerified === true) {
      lastSyncedRevisionRef.current = latestRevisionRef.current;
      setCloudConflict(true);
      return;
    }
    const targetRev = latestRevisionRef.current;
    cloudSyncRunningRef.current = true;
    let pushSucceeded = false;
    try {
      await pushBackupToGitHubGist({ isAuto: true });
      lastSyncedRevisionRef.current = Math.max(lastSyncedRevisionRef.current, targetRev);
      pushSucceeded = true;
      setCloudConflict(false);
    } catch (err) {
      if (err instanceof CloudSyncConflictError) {
        // 检测到云端冲突时对齐版本号，防止每次切后台/联网反复静默重试
        lastSyncedRevisionRef.current = latestRevisionRef.current;
        setCloudConflict(true);
      }
      // 鉴权/限流/网络失败时不立即循环重试，待下次 online、切后台或新记账时触发
    } finally {
      cloudSyncRunningRef.current = false;
      if (
        pushSucceeded &&
        latestRevisionRef.current > lastSyncedRevisionRef.current &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        if (autoBackupTimerRef.current) {
          window.clearTimeout(autoBackupTimerRef.current);
        }
        autoBackupTimerRef.current = window.setTimeout(() => {
          void flushAutoCloudBackup();
        }, 1500);
      }
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    const unsubscribe = subscribeDataRevision(() => {
      latestRevisionRef.current += 1;
      if (autoBackupTimerRef.current) {
        window.clearTimeout(autoBackupTimerRef.current);
      }
      autoBackupTimerRef.current = window.setTimeout(() => {
        void flushAutoCloudBackup();
      }, 6000);
    });

    return () => {
      unsubscribe();
      if (autoBackupTimerRef.current) {
        window.clearTimeout(autoBackupTimerRef.current);
      }
    };
  }, [ready, flushAutoCloudBackup]);

  // 切后台或恢复联网时，自动补传待同步的云备份（避免刚记完账锁屏或断网漏传）
  useEffect(() => {
    if (!ready) return;
    const handleOnline = () => {
      void flushAutoCloudBackup();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && latestRevisionRef.current > lastSyncedRevisionRef.current) {
        if (autoBackupTimerRef.current) {
          window.clearTimeout(autoBackupTimerRef.current);
          autoBackupTimerRef.current = null;
        }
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

  const handleDataRestored = useCallback(async () => {
    const prefs = await getPreferences();
    setThemeMode(prefs.theme);
    setHideAmounts(Boolean(prefs.hideAmounts));
  }, []);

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
      const [prefs, cloudConf] = await Promise.all([getPreferences(), getCloudSyncConfig()]);
      if (mounted) {
        setThemeMode(prefs.theme);
        setHideAmounts(Boolean(prefs.hideAmounts));
        setCloudConflict(cloudConf.lastSyncStatus === 'conflict');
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
    defaultCategoryId?: string,
    defaultAccountId?: string
  ) => {
    setEditingTx(null);
    setRecordDefaultTab(defaultTab);
    setRecordDefaultCategoryId(defaultCategoryId);
    setRecordDefaultAccountId(defaultAccountId);
    setRecordOpen(true);
  };

  const handleEditTransaction = (tx: Transaction) => {
    setRecordDefaultCategoryId(undefined);
    setRecordDefaultAccountId(undefined);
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

  const handleOpenReminderCategory = useCallback((category: TodayReminderCategory) => {
    if (category === 'todos') {
      setActiveTab('today');
      setTodaySubTab('todos');
    } else if (category === 'fixedPlans') {
      setFixedPlansOpen(true);
    } else if (category === 'debts') {
      setActiveTab('assets');
      setAssetsSubTab('debts');
    } else if (category === 'wishlist') {
      setExternalItemsSubView('wishlist');
      setActiveTab('assets');
      setAssetsSubTab('items');
    } else if (category === 'careRoutines') {
      setExternalSupplementsSubView('laundry');
      setActiveTab('health');
      setHealthSubTab('supplements');
    } else {
      setExternalSupplementsSubView('checkin');
      setActiveTab('health');
      setHealthSubTab('supplements');
    }
  }, []);

  const handleTriggerQuickAction = useCallback(
    (action: WorkbenchQuickActionId) => {
      switch (action) {
        case 'record_expense':
          setEditingTx(null);
          setRecordDefaultTab('expense');
          setRecordDefaultCategoryId(undefined);
          setRecordDefaultAccountId(undefined);
          setRecordOpen(true);
          break;
        case 'ai_quick':
          setAiOpen(true);
          break;
        case 'add_drink':
          setActiveTab('health');
          setHealthSubTab('caffeine');
          break;
        case 'add_todo':
          setActiveTab('today');
          setTodaySubTab('todos');
          break;
        case 'supplement_checkin':
          setExternalSupplementsSubView('checkin');
          setActiveTab('health');
          setHealthSubTab('supplements');
          break;
        case 'sleep_import':
          setActiveTab('health');
          setHealthSubTab('sleep');
          break;
        case 'care_checkin':
          setExternalSupplementsSubView('laundry');
          setActiveTab('health');
          setHealthSubTab('supplements');
          break;
        case 'reimburse_center':
          setActiveTab('assets');
          setAssetsSubTab('reimburse');
          break;
        case 'fixed_plans':
          setFixedPlansOpen(true);
          break;
        case 'ledger_stats':
          setActiveTab('ledger');
          setLedgerSubTab('stats');
          break;
      }
    },
    []
  );

  const handleOpenWidgetTarget = useCallback((widget: WorkbenchWidgetId) => {
    if (widget === 'budget') {
      setActiveTab('ledger');
      setLedgerSubTab('transactions');
    } else if (widget === 'caffeine') {
      setActiveTab('health');
      setHealthSubTab('caffeine');
    } else if (widget === 'todo') {
      setActiveTab('today');
      setTodaySubTab('todos');
    } else if (widget === 'reimburse') {
      setActiveTab('assets');
      setAssetsSubTab('reimburse');
    }
  }, []);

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

        {/* 云同步冲突横幅：检测到远端被其他设备修改，已中止自动覆盖 */}
        {cloudConflict && (
          <div className="sticky top-2 z-50 mx-4 mt-2 px-3.5 py-2.5 rounded-2xl bg-amber-500 text-white text-xs flex items-center justify-between gap-2 shadow-lg">
            <span className="flex items-center gap-1.5 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="truncate font-semibold">云端备份已被其他设备更新，已暂停自动覆盖</span>
            </span>
            <button
              type="button"
              onClick={() => openSettings('cloud')}
              className="px-2.5 py-1 rounded-lg bg-white text-amber-700 font-bold shrink-0"
            >
              去处理
            </button>
          </div>
        )}

        {/* 主内容区（按 Tab 隔离 ErrorBoundary + 按需 Suspense） */}
        <main>
          <ErrorBoundary level="section" resetKey={activeTab} label={`tab_${activeTab}`}>
            <Suspense fallback={<LazyPageFallback />}>
              {activeTab === 'today' && (
                <TodayPage
                  activeSubTab={todaySubTab}
                  onChangeSubTab={setTodaySubTab}
                  hideAmounts={hideAmounts}
                  onToggleHideAmounts={handleToggleHideAmounts}
                  cloudConflict={cloudConflict}
                  onOpenAI={() => setAiOpen(true)}
                  onOpenSettings={(drawer = null) => openSettings(drawer)}
                  onTriggerQuickAction={handleTriggerQuickAction}
                  onOpenWidgetTarget={handleOpenWidgetTarget}
                  onOpenReminderCategory={handleOpenReminderCategory}
                  onToast={(m, v) => showToast(m, v)}
                />
              )}

              {activeTab === 'ledger' && (
                <LedgerPage
                  activeSubTab={ledgerSubTab}
                  onChangeSubTab={setLedgerSubTab}
                  month={month}
                  onChangeMonth={setMonth}
                  isDark={isDark}
                  hideAmounts={hideAmounts}
                  onToggleHideAmounts={handleToggleHideAmounts}
                  onEditTransaction={handleEditTransaction}
                  onOpenDebtDetail={handleOpenDebtFromTx}
                  onOpenReimburseTab={() => {
                    setActiveTab('assets');
                    setAssetsSubTab('reimburse');
                  }}
                  onOpenAI={() => setAiOpen(true)}
                  onOpenAIAnalysis={(scope, m) => setAiAnalysisState({ open: true, scope, month: m })}
                  onOpenFixedPlans={() => setFixedPlansOpen(true)}
                  onOpenBudgetSettings={() => openSettings('budget')}
                  onOpenSettings={() => openSettings(null)}
                  onDeletedWithUndo={handleDeletedWithUndo}
                  onToast={(m, v) => showToast(m, v)}
                />
              )}

              {activeTab === 'health' && (
                <HealthPage
                  activeSubTab={healthSubTab}
                  onChangeSubTab={setHealthSubTab}
                  externalSupplementsSubView={externalSupplementsSubView}
                  onClearExternalSupplementsSubView={() => setExternalSupplementsSubView(null)}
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
                  externalItemsSubView={externalItemsSubView}
                  onClearExternalItemsSubView={() => setExternalItemsSubView(null)}
                  onOpenTransfer={(fromAccountId) => handleOpenNewRecord('transfer', undefined, fromAccountId)}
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
            </Suspense>
          </ErrorBoundary>
        </main>

        {/* 设置与数据全屏视图（顶部右上角齿轮唤起，支持鸿蒙侧滑返回） */}
        {settingsOpen && (
          <div className="fixed inset-0 z-40 bg-slate-50 dark:bg-slate-950 overflow-y-auto">
            <div className="max-w-lg mx-auto min-h-screen safe-pt">
              <ErrorBoundary level="section" resetKey={settingsExternalDrawer ?? 'settings'} label="settings">
                <Suspense fallback={<LazyPageFallback />}>
                  <SettingsPage
                    month={month}
                    hideAmounts={hideAmounts}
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
                    onDataRestored={handleDataRestored}
                    onCloudConflictChange={setCloudConflict}
                    onCheckAppUpdate={handleForceCheckUpdate}
                    onToast={(m, v) => showToast(m, v)}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
          </div>
        )}

        {/* 底部 5-Tab 毛玻璃导航栏：今日 | 账本 | [+] | 健康 | 资产 */}
        <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white/90 dark:bg-slate-900/90 backdrop-blur-xl border-t border-black/[0.06] dark:border-white/[0.07] safe-pb">
          <div className="max-w-lg mx-auto grid grid-cols-5 items-center h-16 px-2">
            <button
              type="button"
              onClick={() => {
                closeSettings();
                setActiveTab('today');
              }}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition ${
                !settingsOpen && activeTab === 'today'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              <LayoutDashboard className={`w-5 h-5 ${!settingsOpen && activeTab === 'today' ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
              <span className={`text-[10px] ${!settingsOpen && activeTab === 'today' ? 'font-bold' : 'font-medium'}`}>今日</span>
            </button>

            <button
              type="button"
              onClick={() => {
                closeSettings();
                setActiveTab('ledger');
              }}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 transition ${
                !settingsOpen && activeTab === 'ledger'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
              }`}
            >
              <BookOpen className={`w-5 h-5 ${!settingsOpen && activeTab === 'ledger' ? 'stroke-[2.2]' : 'stroke-[1.75]'}`} />
              <span className={`text-[10px] ${!settingsOpen && activeTab === 'ledger' ? 'font-bold' : 'font-medium'}`}>账本</span>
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

        {/* 6 个重型全屏弹窗：仅打开时挂载并按需懒加载 */}
        <ErrorBoundary level="section" resetKey={`${recordOpen}_${aiOpen}_${aiAnalysisState.open}_${aiHealthOpen}_${invoiceCenterState.open}_${fixedPlansOpen}`} label="modals">
          <Suspense fallback={null}>
            {recordOpen && (
              <RecordModal
                isOpen={recordOpen}
                editingTx={editingTx}
                defaultTab={recordDefaultTab}
                defaultCategoryId={recordDefaultCategoryId}
                defaultAccountId={recordDefaultAccountId}
                hideAmounts={hideAmounts}
                onClose={() => setRecordOpen(false)}
                onOpenAI={() => setAiOpen(true)}
                onToast={(m, v) => showToast(m, v)}
                onDeletedWithUndo={handleDeletedWithUndo}
              />
            )}

            {aiOpen && (
              <AIRecordModal
                isOpen={aiOpen}
                onClose={() => setAiOpen(false)}
                onOpenAISettings={() => openSettings('ai')}
                onToast={(m, v) => showToast(m, v)}
              />
            )}

            {aiAnalysisState.open && (
              <AIAnalysisModal
                isOpen={aiAnalysisState.open}
                scope={aiAnalysisState.scope}
                month={aiAnalysisState.month}
                onClose={() => setAiAnalysisState((prev) => ({ ...prev, open: false }))}
                onOpenAISettings={() => openSettings('ai')}
                onToast={(m, v) => showToast(m, v)}
              />
            )}

            {aiHealthOpen && (
              <AIHealthAnalysisModal
                isOpen={aiHealthOpen}
                onClose={() => setAiHealthOpen(false)}
                onOpenAISettings={() => openSettings('ai')}
                onToast={(m, v) => showToast(m, v)}
              />
            )}

            {invoiceCenterState.open && (
              <InvoiceCenterModal
                isOpen={invoiceCenterState.open}
                initialTab={invoiceCenterState.tab}
                prefillTx={invoiceCenterState.prefillTx}
                filterTxId={invoiceCenterState.filterTxId}
                hideAmounts={hideAmounts}
                onToggleHideAmounts={handleToggleHideAmounts}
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
            )}

            {fixedPlansOpen && (
              <FixedExpensePlanModal
                isOpen={fixedPlansOpen}
                hideAmounts={hideAmounts}
                onToggleHideAmounts={handleToggleHideAmounts}
                onClose={() => setFixedPlansOpen(false)}
                onToast={(m, v) => showToast(m, v)}
              />
            )}
          </Suspense>
        </ErrorBoundary>
      </div>
    </div>
  );
}
