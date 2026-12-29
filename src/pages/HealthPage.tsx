import { Coffee, FlaskConical, Moon, Pill, Settings } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/database';
import { DrinkCaffeineModal } from '../components/drink/DrinkCaffeineModal';
import { SleepTab } from '../components/health/SleepTab';
import { SupplementsTab } from '../components/health/SupplementsTab';
import { ToleranceTab } from '../components/health/ToleranceTab';

export type HealthSubTab = 'caffeine' | 'sleep' | 'supplements' | 'tolerance';

interface HealthPageProps {
  activeSubTab: HealthSubTab;
  onChangeSubTab: (tab: HealthSubTab) => void;
  isDark: boolean;
  hideAmounts: boolean;
  onOpenSettings: () => void;
  onOpenAISettings: () => void;
  onOpenAIAnalysis: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function HealthPage({
  activeSubTab,
  onChangeSubTab,
  isDark,
  hideAmounts,
  onOpenSettings,
  onOpenAISettings,
  onOpenAIAnalysis,
  onToast
}: HealthPageProps) {
  const sleepRecords = useLiveQuery(() => db.sleepRecords.toArray(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const syncedSupplementsCount = consumables.filter((c) => c.syncToHealth && c.status === 'in_use').length;

  return (
    <div className="pt-3">
      {/* 顶部标题栏 + 设置齿轮 */}
      <div className="px-4 flex items-center justify-between gap-2 mb-3">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
            <span>健康监测</span>
            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-lg bg-[#3C5488]/10 text-[#3C5488] dark:text-[#6E88C4]">
              N-of-1
            </span>
          </h1>
          <p className="text-[11px] text-slate-400">咖啡因代谢 × 华为睡眠心率 × 补剂药箱打卡</p>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2.5 rounded-2xl surface-card text-slate-600 dark:text-slate-300 active:scale-95 transition"
          aria-label="打开设置与数据"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {/* 四段式等宽胶囊导航：咖啡因 | 睡眠 | 补剂 | 耐受 */}
      <div className="px-4 mb-2">
        <div className="grid grid-cols-4 bg-slate-200/65 dark:bg-slate-800 p-1 rounded-2xl text-xs font-bold gap-1">
          <button
            type="button"
            onClick={() => onChangeSubTab('caffeine')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'caffeine'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <Coffee className="w-3.5 h-3.5" />
            <span>咖啡因</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('sleep')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'sleep'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <Moon className="w-3.5 h-3.5" />
            <span>睡眠</span>
            {sleepRecords.length > 0 && (
              <span className="text-[10px] font-mono opacity-60">{sleepRecords.length}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('supplements')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'supplements'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <Pill className="w-3.5 h-3.5" />
            <span>补剂</span>
            {syncedSupplementsCount > 0 && (
              <span className="text-[10px] font-mono opacity-60">{syncedSupplementsCount}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('tolerance')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'tolerance'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>耐受</span>
          </button>
        </div>
      </div>

      {/* Tab 1: 咖啡因原生完整页 */}
      {activeSubTab === 'caffeine' && (
        <DrinkCaffeineModal
          isOpen
          embedded
          isDark={isDark}
          hideAmounts={hideAmounts}
          onClose={() => {}}
          onToast={onToast}
        />
      )}

      {/* Tab 2: 华为睡眠图2双引擎档案 */}
      {activeSubTab === 'sleep' && (
        <SleepTab isDark={isDark} onOpenAISettings={onOpenAISettings} onToast={onToast} />
      )}

      {/* Tab 3: 维生素补剂 & 家庭药箱每日打卡 */}
      {activeSubTab === 'supplements' && (
        <SupplementsTab hideAmounts={hideAmounts} onToast={onToast} />
      )}

      {/* Tab 3: N-of-1 咖啡因耐受与个人安睡安全线研究台 */}
      {activeSubTab === 'tolerance' && (
        <ToleranceTab
          isDark={isDark}
          onGoSleepTab={() => onChangeSubTab('sleep')}
          onGoCaffeineTab={() => onChangeSubTab('caffeine')}
          onOpenAIAnalysis={onOpenAIAnalysis}
          onToast={onToast}
        />
      )}
    </div>
  );
}
