import { lazy, Suspense } from 'react';
import { BarChart3, ListOrdered, Settings } from 'lucide-react';
import type { Transaction, TransactionSnapshot } from '../types';
import { TransactionsPage } from './TransactionsPage';

const StatsPage = lazy(() => import('./StatsPage').then((m) => ({ default: m.StatsPage })));

export type LedgerSubTab = 'transactions' | 'stats';

interface LedgerPageProps {
  activeSubTab: LedgerSubTab;
  onChangeSubTab: (tab: LedgerSubTab) => void;
  month: string;
  onChangeMonth: (next: string) => void;
  isDark: boolean;
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onEditTransaction: (tx: Transaction) => void;
  onOpenDebtDetail: (debtId: string) => void;
  onOpenReimburseTab: () => void;
  onOpenAI: () => void;
  onOpenAIAnalysis: (scope: 'month' | 'year', month: string) => void;
  onOpenFixedPlans: () => void;
  onOpenBudgetSettings: () => void;
  onOpenSettings: () => void;
  onDeletedWithUndo?: (snapshot: TransactionSnapshot) => void;
  onToast?: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

function StatsFallback() {
  return (
    <div className="px-4 pt-3 pb-24 space-y-3 animate-pulse">
      <div className="h-36 rounded-[22px] bg-white dark:bg-[#151518] border border-slate-100 dark:border-slate-800" />
      <div className="h-52 rounded-[22px] bg-white dark:bg-[#151518] border border-slate-100 dark:border-slate-800" />
    </div>
  );
}

export function LedgerPage({
  activeSubTab,
  onChangeSubTab,
  month,
  onChangeMonth,
  isDark,
  hideAmounts,
  onToggleHideAmounts,
  onEditTransaction,
  onOpenDebtDetail,
  onOpenReimburseTab,
  onOpenAI,
  onOpenAIAnalysis,
  onOpenFixedPlans,
  onOpenBudgetSettings,
  onOpenSettings,
  onDeletedWithUndo,
  onToast
}: LedgerPageProps) {
  return (
    <div>
      {/* 账本顶栏：明细 | 统计 简洁胶囊切换 + 统一设置入口（避免子页重复堆叠顶栏） */}
      <div className="px-4 pt-3 flex items-center justify-between gap-2">
        <div className="grid grid-cols-2 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-2xl text-xs font-bold gap-1 flex-1 max-w-[200px]">
          <button
            type="button"
            onClick={() => onChangeSubTab('transactions')}
            className={`py-1.5 px-3 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'transactions'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <ListOrdered className="w-3.5 h-3.5" />
            <span>明细</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('stats')}
            className={`py-1.5 px-3 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'stats'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>统计</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2 rounded-2xl surface-card text-slate-600 dark:text-slate-300 active:scale-95 transition shrink-0"
          aria-label="打开设置与数据"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {activeSubTab === 'transactions' ? (
        <TransactionsPage
          month={month}
          onChangeMonth={onChangeMonth}
          hideAmounts={hideAmounts}
          onToggleHideAmounts={onToggleHideAmounts}
          onEditTransaction={onEditTransaction}
          onOpenDebtDetail={onOpenDebtDetail}
          onOpenReimburseTab={onOpenReimburseTab}
          onOpenAI={onOpenAI}
          onOpenBudgetSettings={onOpenBudgetSettings}
          onOpenSettings={onOpenSettings}
          onDeletedWithUndo={onDeletedWithUndo}
          onToast={onToast}
          embeddedInLedger
        />
      ) : (
        <Suspense fallback={<StatsFallback />}>
          <StatsPage
            month={month}
            onChangeMonth={onChangeMonth}
            isDark={isDark}
            hideAmounts={hideAmounts}
            onToggleHideAmounts={onToggleHideAmounts}
            onEditTransaction={onEditTransaction}
            onOpenDebtDetail={onOpenDebtDetail}
            onOpenAIAnalysis={onOpenAIAnalysis}
            onOpenFixedPlans={onOpenFixedPlans}
            onOpenSettings={onOpenSettings}
            embeddedInLedger
          />
        </Suspense>
      )}
    </div>
  );
}
