import { Coffee, FlaskConical, Moon, Settings } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/database';
import { DrinkCaffeineModal } from '../components/drink/DrinkCaffeineModal';
import { SleepTab } from '../components/health/SleepTab';

export type HealthSubTab = 'caffeine' | 'sleep' | 'tolerance';

interface HealthPageProps {
  activeSubTab: HealthSubTab;
  onChangeSubTab: (tab: HealthSubTab) => void;
  isDark: boolean;
  hideAmounts: boolean;
  onOpenSettings: () => void;
  onOpenAISettings: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function HealthPage({
  activeSubTab,
  onChangeSubTab,
  isDark,
  hideAmounts,
  onOpenSettings,
  onOpenAISettings,
  onToast
}: HealthPageProps) {
  const sleepRecords = useLiveQuery(() => db.sleepRecords.toArray(), []) ?? [];
  const drinkLogs = useLiveQuery(() => db.drinkLogs.toArray(), []) ?? [];

  const cleanSleepCount = sleepRecords.filter((r) => !r.confounders || r.confounders.length === 0).length;
  const targetSampleN = 7;
  const progressPct = Math.min(100, Math.round((cleanSleepCount / targetSampleN) * 100));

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
          <p className="text-[11px] text-slate-400">咖啡因药代动力学 × 华为睡眠与夜间心率档案</p>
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

      {/* 三段式胶囊导航：咖啡因 | 睡眠 | 耐受研究 */}
      <div className="px-4 mb-2">
        <div className="grid grid-cols-3 bg-slate-200/65 dark:bg-slate-800 p-1 rounded-2xl text-xs font-bold gap-1">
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
            onClick={() => onChangeSubTab('tolerance')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'tolerance'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>耐受研究</span>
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

      {/* Tab 3: 二期「耐受研究」数据蓄水池预览 */}
      {activeSubTab === 'tolerance' && (
        <div className="px-4 pt-2 pb-28 space-y-4">
          <div className="hero-minimal rounded-[22px] p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="text-xs font-mono font-bold text-[#3C5488] dark:text-[#6E88C4]">
                  Phase 2 · N-of-1 Pharmacodynamic Lab
                </div>
                <div className="text-base font-extrabold text-slate-900 dark:text-white">
                  个人咖啡因耐受与安睡安全线反推
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500 shrink-0">
                二期上线
              </span>
            </div>

            <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/70 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-700 dark:text-slate-200">有效样本蓄水进度（无干扰晚数）</span>
                <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                  {cleanSleepCount} / {targetSampleN} 晚
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${progressPct}%` }} />
              </div>
              <div className="text-[11px] text-slate-400">
                当前已有 {sleepRecords.length} 晚睡眠记录 · {drinkLogs.length} 条饮品摄入记录。先通过一期积累 7 晚以上华为图 2 样本，二期将自动启用统计学反推。
              </div>
            </div>

            <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
              <div className="font-bold text-slate-800 dark:text-slate-100">二期将自动解锁 4 项科研分析：</div>
              <ul className="space-y-1.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                <li>• <strong>GraphPad Prism 散点回归图</strong>：实际入睡残余量 C_bed vs 深睡% / 清醒次数 / 最低心率 / 心率降温潜伏期（附 Pearson r 与双尾 p 值）。</li>
                <li>• <strong>个人咖啡因安全线 C_tol 反推</strong>：自动找到你的深睡/心率明显拐点，一键更新为专属安睡警戒线。</li>
                <li>• <strong>个人最晚饮用时刻表</strong>：按你的个人安全线，反算无糖可乐、瑞幸冰美式、奶茶各自的最晚饮用时间。</li>
                <li>• <strong>低 / 中 / 高剂量分组三线表</strong>（Mean ± SD）与 AI 跨模块深度解读。</li>
              </ul>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => onChangeSubTab('sleep')}
                className="py-2.5 rounded-xl bg-emerald-500 text-white text-xs font-bold"
              >
                去上传华为图 2
              </button>
              <button
                type="button"
                onClick={() => onChangeSubTab('caffeine')}
                className="py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
              >
                去记录今日饮品
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
