import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Bell,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Clock,
  Coffee,
  ListTodo,
  Moon,
  Pill,
  Pin,
  Plus,
  Receipt,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  WashingMachine,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  db,
  DEFAULT_WORKBENCH_QUICK_ACTIONS,
  getDrinkResistLogs,
  getPreferences,
  savePreferences
} from '../db/database';
import type { TodoCategory, TodoItem, TodoKind, WorkbenchQuickActionId, WorkbenchWidgetId } from '../types';
import {
  computeWorkbenchTodoSummary,
  createTodoItem,
  getThisFridayDateString,
  getTodoDueBadge,
  TODO_CATEGORIES,
  TODO_CATEGORY_META,
  toggleTodoDone
} from '../services/todoService';
import {
  computeTodayReminders,
  getTodayReminderCollapseKey,
  type TodayReminderCategory
} from '../services/todayReminderService';
import {
  computeDrinkHealthStats,
  computeTotalCaffeineAt,
  getNextBedtimeTimestamp
} from '../services/drinkService';
import { computeBudgetProgress, getEffectiveExpenseCents } from '../services/statsService';
import { isPendingReimbursement, REIMBURSE_CATEGORY_ID } from '../services/reimburseService';
import { addDaysToDateString, getLocalDateString, getLocalMonthString } from '../utils/date';
import { formatMoney } from '../utils/money';
import { maskAmount, PrivacyEyeButton } from '../components/common/PrivacyEyeButton';
import { DailyCheckInCard } from '../components/today/DailyCheckInCard';
import { TodoMemoView } from '../components/today/TodoMemoView';
import { useModalBackHandler } from '../hooks/useModalBackHandler';

export type TodaySubTab = 'workbench' | 'todos';

interface QuickActionDef {
  id: WorkbenchQuickActionId;
  label: string;
  desc: string;
  iconBg: string;
  iconColor: string;
}

const ALL_QUICK_ACTIONS: QuickActionDef[] = [
  {
    id: 'record_expense',
    label: '记一笔',
    desc: '手动支出/收入',
    iconBg: 'bg-emerald-50 dark:bg-emerald-950/60',
    iconColor: 'text-emerald-600 dark:text-emerald-400'
  },
  {
    id: 'ai_quick',
    label: 'AI 拆单',
    desc: '一句话/截图入库',
    iconBg: 'bg-slate-900 dark:bg-slate-100',
    iconColor: 'text-emerald-400 dark:text-emerald-600'
  },
  {
    id: 'add_drink',
    label: '记饮品',
    desc: '咖啡因与控糖',
    iconBg: 'bg-amber-50 dark:bg-amber-950/60',
    iconColor: 'text-amber-600 dark:text-amber-400'
  },
  {
    id: 'add_todo',
    label: '记待办',
    desc: '速记任务/备忘',
    iconBg: 'bg-blue-50 dark:bg-blue-950/60',
    iconColor: 'text-blue-600 dark:text-blue-400'
  },
  {
    id: 'supplement_checkin',
    label: '补剂打卡',
    desc: '每日药箱与补剂',
    iconBg: 'bg-teal-50 dark:bg-teal-950/60',
    iconColor: 'text-teal-600 dark:text-teal-400'
  },
  {
    id: 'sleep_import',
    label: '录睡眠',
    desc: '华为图2识图',
    iconBg: 'bg-indigo-50 dark:bg-indigo-950/60',
    iconColor: 'text-indigo-600 dark:text-indigo-400'
  },
  {
    id: 'care_checkin',
    label: '洗护打卡',
    desc: '洗衣换洗周期',
    iconBg: 'bg-sky-50 dark:bg-sky-950/60',
    iconColor: 'text-sky-600 dark:text-sky-400'
  },
  {
    id: 'reimburse_center',
    label: '报销中心',
    desc: '垫付进度与核销',
    iconBg: 'bg-rose-50 dark:bg-rose-950/60',
    iconColor: 'text-rose-600 dark:text-rose-400'
  },
  {
    id: 'fixed_plans',
    label: '固定规划',
    desc: '周期账单预留',
    iconBg: 'bg-violet-50 dark:bg-violet-950/60',
    iconColor: 'text-violet-600 dark:text-violet-400'
  },
  {
    id: 'ledger_stats',
    label: '收支统计',
    desc: '科研风月度分析',
    iconBg: 'bg-cyan-50 dark:bg-cyan-950/60',
    iconColor: 'text-cyan-600 dark:text-cyan-400'
  }
];

const QUICK_ACTION_MAP = new Map<WorkbenchQuickActionId, QuickActionDef>(
  ALL_QUICK_ACTIONS.map((a) => [a.id, a])
);

const ALL_WIDGET_DEFS: Array<{ id: WorkbenchWidgetId; label: string; desc: string }> = [
  { id: 'budget', label: '今日支出与月预算', desc: '展示今日消费额与当月总预算进度' },
  { id: 'caffeine', label: '咖啡因与本周控糖', desc: '展示实时残留、入睡预计与红灯配额' },
  { id: 'todo', label: '待办与最近 DDL', desc: '展示今日完成数、逾期数与最近截止日' },
  { id: 'reimburse', label: '待报销汇总', desc: '展示跨月待报销垫付笔数与总金额' }
];

function renderQuickActionIcon(id: WorkbenchQuickActionId, className: string) {
  switch (id) {
    case 'record_expense':
      return <Plus className={className} />;
    case 'ai_quick':
      return <Sparkles className={className} />;
    case 'add_drink':
      return <Coffee className={className} />;
    case 'add_todo':
      return <ListTodo className={className} />;
    case 'supplement_checkin':
      return <Pill className={className} />;
    case 'sleep_import':
      return <Moon className={className} />;
    case 'care_checkin':
      return <WashingMachine className={className} />;
    case 'reimburse_center':
      return <Receipt className={className} />;
    case 'fixed_plans':
      return <CalendarClock className={className} />;
    case 'ledger_stats':
      return <BarChart3 className={className} />;
  }
}

interface TodayPageProps {
  activeSubTab: TodaySubTab;
  onChangeSubTab: (tab: TodaySubTab) => void;
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  cloudConflict: boolean;
  onOpenAI: () => void;
  onOpenSettings: (drawer?: 'budget' | 'ai' | 'cloud' | null) => void;
  onTriggerQuickAction: (action: WorkbenchQuickActionId) => void;
  onOpenWidgetTarget: (widget: WorkbenchWidgetId) => void;
  onOpenReminderCategory: (category: TodayReminderCategory) => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function TodayPage({
  activeSubTab,
  onChangeSubTab,
  hideAmounts,
  onToggleHideAmounts,
  cloudConflict,
  onOpenAI,
  onOpenSettings,
  onTriggerQuickAction,
  onOpenWidgetTarget,
  onOpenReminderCategory,
  onToast
}: TodayPageProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const syncClock = () => setNowMs(Date.now());
    const timer = window.setInterval(syncClock, 60_000);
    const onVis = () => {
      if (document.visibilityState === 'visible') syncClock();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const todayStr = getLocalDateString(new Date(nowMs));
  const currentMonth = getLocalMonthString(new Date(nowMs));
  const monthStart = `${currentMonth}-01`;
  const monthEnd = `${currentMonth}-31`;
  const weekLookbackStart = addDaysToDateString(todayStr, -7);

  // 性能优先查询：交易仅订阅当月区间 + 独立索引查询报销分类，饮品仅订阅近 7 天，避免全表扫描
  const prefs = useLiveQuery(() => getPreferences(), []);
  const monthTxs =
    useLiveQuery(() => db.transactions.where('date').between(monthStart, monthEnd, true, true).toArray(), [
      monthStart,
      monthEnd
    ]) ?? [];
  const reimburseTxs =
    useLiveQuery(() => db.transactions.where('categoryId').equals(REIMBURSE_CATEGORY_ID).toArray(), []) ?? [];
  const monthBudgets =
    useLiveQuery(() => db.budgets.where('month').anyOf([currentMonth, 'default']).toArray(), [currentMonth]) ?? [];
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? [];
  const recentDrinkLogs =
    useLiveQuery(() => db.drinkLogs.where('date').between(weekLookbackStart, todayStr, true, true).toArray(), [
      weekLookbackStart,
      todayStr
    ]) ?? [];
  const drinkResistLogs = useLiveQuery(() => getDrinkResistLogs(), []) ?? [];
  const todoItems = useLiveQuery(() => db.todoItems.toArray(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const careRoutines = useLiveQuery(() => db.careRoutines.toArray(), []) ?? [];
  const fixedPlans = useLiveQuery(() => db.fixedPlans.toArray(), []) ?? [];
  const wishlistItems = useLiveQuery(() => db.wishlistItems.toArray(), []) ?? [];
  const debts = useLiveQuery(() => db.debts.toArray(), []) ?? [];

  // 可折叠今日提醒条状态（按天记忆）
  const reminderCollapseKey = getTodayReminderCollapseKey(todayStr);
  const [reminderCollapsed, setReminderCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(getTodayReminderCollapseKey()) === '1';
    } catch {
      return false;
    }
  });

  const toggleReminderCollapsed = () => {
    setReminderCollapsed((prev) => {
      const next = !prev;
      try {
        if (next) localStorage.setItem(reminderCollapseKey, '1');
        else localStorage.removeItem(reminderCollapseKey);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // 自定义工作台配置抽屉
  const [configOpen, setConfigOpen] = useState(false);
  const [draftActions, setDraftActions] = useState<WorkbenchQuickActionId[]>(DEFAULT_WORKBENCH_QUICK_ACTIONS);
  const [draftHiddenWidgets, setDraftHiddenWidgets] = useState<WorkbenchWidgetId[]>([]);
  const [savingConfig, setSavingConfig] = useState(false);
  useModalBackHandler(configOpen, () => setConfigOpen(false), 'workbench_config');

  // 轻量「+ 速记待办」抽屉
  const [quickTodoOpen, setQuickTodoOpen] = useState(false);
  const [quickTodoTitle, setQuickTodoTitle] = useState('');
  const [quickTodoCategory, setQuickTodoCategory] = useState<TodoCategory>('lab');
  const [quickTodoKind, setQuickTodoKind] = useState<TodoKind>('todo');
  const [quickTodoDue, setQuickTodoDue] = useState('');
  const [quickTodoPinned, setQuickTodoPinned] = useState(true);
  const [savingQuickTodo, setSavingQuickTodo] = useState(false);
  useModalBackHandler(quickTodoOpen, () => setQuickTodoOpen(false), 'workbench_quick_todo');

  const activeQuickActions = useMemo<WorkbenchQuickActionId[]>(() => {
    const raw = prefs?.workbenchQuickActions;
    if (Array.isArray(raw) && raw.length >= 4) {
      const valid = raw.filter((id): id is WorkbenchQuickActionId => QUICK_ACTION_MAP.has(id));
      if (valid.length >= 4) return valid.slice(0, 6);
    }
    return DEFAULT_WORKBENCH_QUICK_ACTIONS;
  }, [prefs?.workbenchQuickActions]);

  const hiddenWidgetSet = useMemo(
    () => new Set<WorkbenchWidgetId>(prefs?.workbenchHiddenWidgets ?? []),
    [prefs?.workbenchHiddenWidgets]
  );

  // 1. 预算与今日支出聚合
  const financeMetrics = useMemo(() => {
    let todayExpenseCents = 0;
    for (const tx of monthTxs) {
      if (tx.date === todayStr) {
        todayExpenseCents += getEffectiveExpenseCents(tx);
      }
    }
    const budgetProg = computeBudgetProgress(currentMonth, monthTxs, monthBudgets, categories);
    return {
      todayExpenseCents,
      totalBudget: budgetProg.total
    };
  }, [monthTxs, monthBudgets, categories, currentMonth, todayStr]);

  // 2. 咖啡因与本周控糖聚合
  const caffeineMetrics = useMemo(() => {
    const halfLife = prefs?.caffeineHalfLifeHours ?? 5.0;
    const bedtime = prefs?.caffeineBedtime ?? '01:00';
    const sleepThreshold = prefs?.caffeineSleepThresholdMg ?? 50;
    const currentMg = Math.round(computeTotalCaffeineAt(recentDrinkLogs, nowMs, halfLife));
    const bedtimeMs = getNextBedtimeTimestamp(nowMs, bedtime);
    const bedtimeMg = Math.round(computeTotalCaffeineAt(recentDrinkLogs, bedtimeMs, halfLife));
    const healthStats = computeDrinkHealthStats(recentDrinkLogs, drinkResistLogs, prefs, todayStr);
    return {
      currentMg,
      bedtimeMg,
      sleepThreshold,
      bedtime,
      weekControlledCount: healthStats.weekControlledCount,
      weeklyLimit: healthStats.weeklyLimit
    };
  }, [recentDrinkLogs, drinkResistLogs, prefs, nowMs, todayStr]);

  // 3. 待办与今日聚焦聚合
  const todoSummary = useMemo(() => computeWorkbenchTodoSummary(todoItems, todayStr), [todoItems, todayStr]);

  // 4. 跨月待报销汇总
  const reimburseMetrics = useMemo(() => {
    let pendingCount = 0;
    let pendingAmountCents = 0;
    for (const tx of reimburseTxs) {
      if (isPendingReimbursement(tx)) {
        pendingCount += 1;
        pendingAmountCents += tx.amountCents;
      }
    }
    return { pendingCount, pendingAmountCents };
  }, [reimburseTxs]);

  // 5. 今日到期提醒条
  const todayReminders = useMemo(
    () =>
      computeTodayReminders({
        consumables,
        careRoutines,
        fixedPlans,
        wishlistItems,
        debts,
        todoItems,
        todayStr,
        nowMs
      }),
    [consumables, careRoutines, fixedPlans, wishlistItems, debts, todoItems, todayStr, nowMs]
  );

  const openConfigDrawer = () => {
    setDraftActions([...activeQuickActions]);
    setDraftHiddenWidgets(Array.from(hiddenWidgetSet));
    setConfigOpen(true);
  };

  const toggleDraftAction = (id: WorkbenchQuickActionId) => {
    setDraftActions((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 4) {
          onToast('至少保留 4 个常用动作', 'info');
          return prev;
        }
        return prev.filter((item) => item !== id);
      }
      if (prev.length >= 6) {
        onToast('最多选择 6 个常用动作，请先取消一个', 'info');
        return prev;
      }
      return [...prev, id];
    });
  };

  const moveDraftAction = (index: number, delta: -1 | 1) => {
    setDraftActions((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const handleSaveConfig = async () => {
    if (draftActions.length < 4 || draftActions.length > 6) {
      onToast('请选择 4 至 6 个常用动作', 'error');
      return;
    }
    setSavingConfig(true);
    try {
      await savePreferences({
        workbenchQuickActions: draftActions,
        workbenchHiddenWidgets: draftHiddenWidgets
      });
      onToast('工作台配置已保存', 'success');
      setConfigOpen(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleQuickActionClick = (id: WorkbenchQuickActionId) => {
    if (id === 'add_todo') {
      setQuickTodoTitle('');
      setQuickTodoKind('todo');
      setQuickTodoDue('');
      setQuickTodoPinned(true);
      setQuickTodoOpen(true);
      return;
    }
    onTriggerQuickAction(id);
  };

  const handleCreateQuickTodo = async () => {
    if (!quickTodoTitle.trim() || savingQuickTodo) return;
    setSavingQuickTodo(true);
    try {
      await createTodoItem({
        title: quickTodoTitle,
        category: quickTodoCategory,
        kind: quickTodoKind,
        dueDate: quickTodoKind === 'todo' && quickTodoDue ? quickTodoDue : undefined,
        pinned: quickTodoPinned
      });
      setQuickTodoTitle('');
      setQuickTodoDue('');
      setQuickTodoOpen(false);
      onToast(quickTodoKind === 'memo' ? '已记入随手备忘' : '已添加至今日待办', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '添加失败', 'error');
    } finally {
      setSavingQuickTodo(false);
    }
  };

  const handleToggleFocusTodo = async (item: TodoItem) => {
    try {
      const next = await toggleTodoDone(item.id);
      if (next.status === 'done') {
        onToast(`已完成「${next.title}」`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  };

  const visibleWidgets = ALL_WIDGET_DEFS.filter((w) => !hiddenWidgetSet.has(w.id));

  return (
    <div className="px-4 pt-3 pb-28 space-y-3.5">
      {/* 顶栏：工作台 | 待办备忘 子 Tab 胶囊 + 隐私眼睛 + 云同步状态点 + 设置 */}
      <div className="flex items-center justify-between gap-2">
        <div className="grid grid-cols-2 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-2xl text-xs font-bold gap-1 flex-1 max-w-[210px]">
          <button
            type="button"
            onClick={() => onChangeSubTab('workbench')}
            className={`py-1.5 px-3 rounded-xl transition whitespace-nowrap ${
              activeSubTab === 'workbench'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            工作台
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('todos')}
            className={`py-1.5 px-2.5 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'todos'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            <span>待办备忘</span>
            {todoSummary.openCount > 0 && (
              <span
                className={`text-[10px] font-mono px-1 rounded-md ${
                  todoSummary.overdueCount > 0
                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                    : 'bg-slate-200/80 dark:bg-slate-600 text-slate-600 dark:text-slate-200'
                }`}
              >
                {todoSummary.openCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="surface-card rounded-2xl p-1 flex items-center">
            <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
          </div>
          {cloudConflict && (
            <button
              type="button"
              onClick={() => onOpenSettings('cloud')}
              className="p-2 rounded-2xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400 relative active:scale-95 transition"
              aria-label="云同步存在冲突，点击处理"
              title="云同步存在冲突"
            >
              <span className="w-2 h-2 rounded-full bg-amber-500 block" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenSettings(null)}
            className="p-2 rounded-2xl surface-card text-slate-600 dark:text-slate-300 active:scale-95 transition"
            aria-label="打开设置与数据"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {activeSubTab === 'todos' ? (
        <TodoMemoView onToast={onToast} />
      ) : (
        <>
          {/* 1. AI 万能速记条 */}
          <button
            type="button"
            onClick={onOpenAI}
            className="w-full rounded-[22px] p-3.5 bg-slate-900 dark:bg-emerald-600 text-white shadow-md flex items-center justify-between gap-3 active:scale-[0.99] transition text-left"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/20 dark:bg-white/20 flex items-center justify-center shrink-0">
                <Sparkles className="w-4.5 h-4.5 text-emerald-300 dark:text-white" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-extrabold tracking-tight truncate">
                  AI 一句话速记：记账 · 饮品 · 打卡 · 待办
                </div>
                <div className="text-[10px] text-slate-300 dark:text-emerald-100 truncate mt-0.5">
                  支持口语多模块拆单或上传支付截图，核对后一键入库
                </div>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 dark:text-emerald-100 shrink-0" />
          </button>

          {/* 2. 常用动作区（固定 4~6 个可自定义按钮，3 列紧凑网格） */}
          <section className="surface-card rounded-[22px] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">常用动作</h2>
              <button
                type="button"
                onClick={openConfigDrawer}
                className="text-[11px] font-semibold text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 flex items-center gap-1"
              >
                <SlidersHorizontal className="w-3 h-3" />
                自定义
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {activeQuickActions.map((actionId) => {
                const def = QUICK_ACTION_MAP.get(actionId);
                if (!def) return null;
                return (
                  <button
                    key={actionId}
                    type="button"
                    onClick={() => handleQuickActionClick(actionId)}
                    className="rounded-2xl bg-slate-50/90 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 px-2.5 py-2.5 flex flex-col items-center justify-center gap-1.5 active:scale-95 transition"
                  >
                    <span className={`w-8 h-8 rounded-xl flex items-center justify-center ${def.iconBg}`}>
                      {renderQuickActionIcon(actionId, `w-4 h-4 ${def.iconColor}`)}
                    </span>
                    <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                      {def.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2.5 今日状态微打卡（未打卡展开2行点选自动保存，已打卡自动折叠为1行摘要） */}
          <DailyCheckInCard todayStr={todayStr} onToast={onToast} />

          {/* 3. 核心信息 2×2 速览卡 */}
          {visibleWidgets.length > 0 && (
            <section className="grid grid-cols-2 gap-2.5">
              {!hiddenWidgetSet.has('budget') && (
                <button
                  type="button"
                  onClick={() => onOpenWidgetTarget('budget')}
                  className="surface-card rounded-[20px] p-3.5 text-left space-y-2 active:scale-[0.98] transition"
                >
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    <span>今日支出</span>
                    <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                  </div>
                  <div className="text-lg font-extrabold text-slate-900 dark:text-white tabular-nums truncate">
                    {maskAmount(formatMoney(financeMetrics.todayExpenseCents), hideAmounts)}
                  </div>
                  {financeMetrics.totalBudget ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] tabular-nums">
                        <span className="text-slate-400">月预算</span>
                        <span
                          className={`font-bold ${
                            financeMetrics.totalBudget.status === 'exceeded'
                              ? 'text-rose-500'
                              : financeMetrics.totalBudget.status === 'warning'
                                ? 'text-amber-500'
                                : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          已用 {financeMetrics.totalBudget.rawPercent}%
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-200/80 dark:bg-slate-700 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            financeMetrics.totalBudget.status === 'exceeded'
                              ? 'bg-rose-500'
                              : financeMetrics.totalBudget.status === 'warning'
                                ? 'bg-amber-400'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${financeMetrics.totalBudget.barPercent}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="text-[10px] text-slate-400 truncate">未设月总预算 · 点击查看明细</div>
                  )}
                </button>
              )}

              {!hiddenWidgetSet.has('caffeine') && (
                <button
                  type="button"
                  onClick={() => onOpenWidgetTarget('caffeine')}
                  className="surface-card rounded-[20px] p-3.5 text-left space-y-2 active:scale-[0.98] transition"
                >
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    <span>咖啡因残留</span>
                    <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                  </div>
                  <div className="flex items-baseline gap-1">
                    <span className="text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
                      {caffeineMetrics.currentMg}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-400">mg</span>
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 space-y-0.5 tabular-nums">
                    <div className="flex items-center justify-between">
                      <span>{caffeineMetrics.bedtime} 入睡预计</span>
                      <span
                        className={`font-bold ${
                          caffeineMetrics.bedtimeMg > caffeineMetrics.sleepThreshold
                            ? 'text-rose-500'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {caffeineMetrics.bedtimeMg}mg
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>本周红灯</span>
                      <span
                        className={`font-bold ${
                          caffeineMetrics.weekControlledCount > caffeineMetrics.weeklyLimit
                            ? 'text-rose-500'
                            : 'text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {caffeineMetrics.weekControlledCount}/{caffeineMetrics.weeklyLimit} 杯
                      </span>
                    </div>
                  </div>
                </button>
              )}

              {!hiddenWidgetSet.has('todo') && (
                <button
                  type="button"
                  onClick={() => onOpenWidgetTarget('todo')}
                  className="surface-card rounded-[20px] p-3.5 text-left space-y-2 active:scale-[0.98] transition"
                >
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    <span>待办进度</span>
                    <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                  </div>
                  <div className="flex items-baseline gap-2 tabular-nums">
                    <span className="text-lg font-extrabold text-slate-900 dark:text-white">
                      {todoSummary.openCount}
                      <span className="text-[11px] font-semibold text-slate-400 ml-0.5">项待办</span>
                    </span>
                    {todoSummary.overdueCount > 0 && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-300">
                        逾期 {todoSummary.overdueCount}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                    {todoSummary.nearestDdl ? (
                      <>
                        最近：{todoSummary.nearestDdl.title}（
                        {getTodoDueBadge(todoSummary.nearestDdl, todayStr)?.label ?? todoSummary.nearestDdl.dueDate}）
                      </>
                    ) : (
                      `今日已完成 ${todoSummary.completedTodayCount} 项 · 无紧迫 DDL`
                    )}
                  </div>
                </button>
              )}

              {!hiddenWidgetSet.has('reimburse') && (
                <button
                  type="button"
                  onClick={() => onOpenWidgetTarget('reimburse')}
                  className="surface-card rounded-[20px] p-3.5 text-left space-y-2 active:scale-[0.98] transition"
                >
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    <span>待报销垫付</span>
                    <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                  </div>
                  <div className="text-lg font-extrabold text-slate-900 dark:text-white tabular-nums truncate">
                    {maskAmount(formatMoney(reimburseMetrics.pendingAmountCents), hideAmounts)}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    {reimburseMetrics.pendingCount > 0
                      ? `共 ${reimburseMetrics.pendingCount} 笔未核销 · 点击跟进`
                      : '暂无待报销垫付单'}
                  </div>
                </button>
              )}
            </section>
          )}

          {/* 4. 今日到期提醒条（复用 computeTodayReminders，含待办到期，可折叠） */}
          {todayReminders.totalCount > 0 && (
            <section className="surface-card rounded-2xl px-3.5 py-2.5 space-y-2">
              <button
                type="button"
                onClick={toggleReminderCollapsed}
                className="w-full flex items-center justify-between gap-2 text-left"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Bell className="w-4 h-4 text-amber-500 shrink-0" />
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                    今日提醒 · {todayReminders.totalCount} 项待处理
                  </span>
                </div>
                <span className="text-[11px] font-semibold text-slate-400 flex items-center gap-0.5 shrink-0">
                  {reminderCollapsed ? '展开' : '收起'}
                  {reminderCollapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
                </span>
              </button>

              {!reminderCollapsed && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {todayReminders.items.map((item) => {
                    const toneClass =
                      item.tone === 'violet'
                        ? 'bg-violet-50 text-violet-700 border-violet-200/80 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800'
                        : item.tone === 'rose'
                          ? 'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                          : item.tone === 'blue'
                            ? 'bg-blue-50 text-blue-700 border-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800'
                            : item.tone === 'amber'
                              ? 'bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                              : 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800';
                    return (
                      <button
                        key={item.category}
                        type="button"
                        onClick={() => onOpenReminderCategory(item.category)}
                        title={item.detail}
                        className={`px-2.5 py-1 rounded-full border text-[11px] font-bold flex items-center gap-1 active:scale-95 transition ${toneClass}`}
                      >
                        <span>{item.label}</span>
                        <ChevronRight className="w-3 h-3 opacity-70" />
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 5. 今日聚焦待办区（最多 5 条：逾期 / 今日到期 / 置顶） */}
          <section className="surface-card rounded-[22px] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <h2 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">今日聚焦</h2>
                {todoSummary.completedTodayCount > 0 && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-300">
                    今日已完成 {todoSummary.completedTodayCount}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleQuickActionClick('add_todo')}
                  className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold flex items-center gap-0.5 active:scale-95 transition"
                >
                  <Plus className="w-3 h-3" />
                  速记
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSubTab('todos')}
                  className="text-[11px] font-semibold text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 flex items-center gap-0.5"
                >
                  全部
                  <ChevronRight className="w-3 h-3" />
                </button>
              </div>
            </div>

            {todoSummary.focusItems.length === 0 ? (
              <div className="rounded-2xl bg-slate-50/80 dark:bg-slate-800/50 py-5 px-3 text-center space-y-1">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  今天没有逾期、到期或置顶的聚焦项
                </div>
                <div className="text-[11px] text-slate-400">点右上角「+ 速记」或切到「待办备忘」管理清单</div>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {todoSummary.focusItems.map((item) => {
                  const catMeta = TODO_CATEGORY_META[item.category] ?? TODO_CATEGORY_META.daily;
                  const dueBadge = getTodoDueBadge(item, todayStr);
                  return (
                    <div key={item.id} className="py-2.5 first:pt-1 last:pb-0.5 flex items-center gap-2.5">
                      {item.kind === 'todo' ? (
                        <button
                          type="button"
                          onClick={() => void handleToggleFocusTodo(item)}
                          aria-label="标记完成"
                          className="shrink-0 text-slate-400 hover:text-emerald-500 active:scale-90 transition"
                        >
                          {item.status === 'done' ? (
                            <CheckCircle2 className="w-4.5 h-4.5 text-emerald-500" />
                          ) : (
                            <Circle className="w-4.5 h-4.5" />
                          )}
                        </button>
                      ) : (
                        <span className={`w-2 h-2 rounded-full ml-1 mr-1 shrink-0 ${catMeta.dotClass}`} />
                      )}

                      <button
                        type="button"
                        onClick={() => onChangeSubTab('todos')}
                        className="flex-1 min-w-0 text-left flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1 min-w-0">
                            {item.pinned && <Pin className="w-3 h-3 text-amber-500 shrink-0" />}
                            <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                              {item.title}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className={`text-[10px] font-semibold px-1.5 py-0.2 rounded ${catMeta.badgeClass}`}>
                              {catMeta.label}
                            </span>
                            {item.kind === 'memo' && <span className="text-[10px] text-slate-400">置顶备忘</span>}
                          </div>
                        </div>

                        {dueBadge && (
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md shrink-0 flex items-center gap-0.5 tabular-nums ${
                              dueBadge.tone === 'rose'
                                ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-300'
                                : dueBadge.tone === 'amber'
                                  ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                  : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                            }`}
                          >
                            <Clock className="w-2.5 h-2.5" />
                            {dueBadge.label}
                          </span>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* 轻量新建待办抽屉 */}
      {quickTodoOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-end justify-center"
          onClick={() => setQuickTodoOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-[#151518] rounded-t-3xl p-4 space-y-3.5 shadow-2xl pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-extrabold text-slate-900 dark:text-white">速记待办 / 备忘</span>
              <button
                type="button"
                onClick={() => setQuickTodoOpen(false)}
                className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <input
              type="text"
              autoFocus
              value={quickTodoTitle}
              onChange={(e) => setQuickTodoTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleCreateQuickTodo();
                }
              }}
              placeholder={quickTodoKind === 'memo' ? '输入随手备忘内容…' : '输入要做的事…'}
              className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2.5 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500/40"
            />

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                {TODO_CATEGORIES.map((catId) => {
                  const meta = TODO_CATEGORY_META[catId];
                  const active = quickTodoCategory === catId;
                  return (
                    <button
                      key={catId}
                      type="button"
                      onClick={() => {
                        setQuickTodoCategory(catId);
                        if (catId === 'memo') {
                          setQuickTodoKind('memo');
                          setQuickTodoDue('');
                        }
                      }}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition ${
                        active ? meta.activeChipClass : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setQuickTodoKind('todo')}
                  className={`px-2 py-1 rounded-lg ${
                    quickTodoKind === 'todo' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-400'
                  }`}
                >
                  待办
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setQuickTodoKind('memo');
                    setQuickTodoDue('');
                  }}
                  className={`px-2 py-1 rounded-lg ${
                    quickTodoKind === 'memo' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-400'
                  }`}
                >
                  备忘
                </button>
              </div>
            </div>

            {quickTodoKind === 'todo' && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {[
                  { label: '今天', value: todayStr },
                  { label: '明天', value: addDaysToDateString(todayStr, 1) },
                  { label: '本周五', value: getThisFridayDateString(todayStr) }
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setQuickTodoDue(quickTodoDue === preset.value ? '' : preset.value)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                      quickTodoDue === preset.value
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
                <input
                  type="date"
                  value={quickTodoDue}
                  onChange={(e) => setQuickTodoDue(e.target.value)}
                  className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 outline-none"
                />
              </div>
            )}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => setQuickTodoPinned((v) => !v)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 ${
                  quickTodoPinned ? 'bg-amber-500 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
                {quickTodoPinned ? '置顶到今日聚焦' : '不置顶'}
              </button>
              <button
                type="button"
                disabled={!quickTodoTitle.trim() || savingQuickTodo}
                onClick={() => void handleCreateQuickTodo()}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold"
              >
                {savingQuickTodo ? '保存中…' : '确认添加'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 自定义工作台配置抽屉 */}
      {configOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-end justify-center"
          onClick={() => setConfigOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-[#151518] rounded-t-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">自定义工作台</h3>
                <p className="text-[11px] text-slate-400">选择 4–6 个常用动作并排序，可按需隐藏速览卡</p>
              </div>
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-5">
              {/* 已选动作排序 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                    已选动作排序（{draftActions.length}/6）
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftActions([...DEFAULT_WORKBENCH_QUICK_ACTIONS]);
                      setDraftHiddenWidgets([]);
                    }}
                    className="text-[11px] font-semibold text-slate-400 hover:text-emerald-600 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    恢复默认
                  </button>
                </div>
                <div className="space-y-1.5">
                  {draftActions.map((id, idx) => {
                    const def = QUICK_ACTION_MAP.get(id);
                    if (!def) return null;
                    return (
                      <div
                        key={id}
                        className="rounded-xl bg-slate-50 dark:bg-slate-800/80 px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-6 h-6 rounded-lg flex items-center justify-center ${def.iconBg}`}>
                            {renderQuickActionIcon(id, `w-3.5 h-3.5 ${def.iconColor}`)}
                          </span>
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-100">{def.label}</span>
                          <span className="text-[10px] text-slate-400 truncate">{def.desc}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveDraftAction(idx, -1)}
                            className="p-1 rounded-lg bg-white dark:bg-slate-700 text-slate-600 dark:text-slate-200 disabled:opacity-30"
                            aria-label="上移"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === draftActions.length - 1}
                            onClick={() => moveDraftAction(idx, 1)}
                            className="p-1 rounded-lg bg-white dark:bg-slate-700 text-slate-600 dark:text-slate-200 disabled:opacity-30"
                            aria-label="下移"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 全部动作勾选 */}
              <div className="space-y-2">
                <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 block">
                  可选快捷动作池（勾选 4–6 项）
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {ALL_QUICK_ACTIONS.map((def) => {
                    const checked = draftActions.includes(def.id);
                    return (
                      <button
                        key={def.id}
                        type="button"
                        onClick={() => toggleDraftAction(def.id)}
                        className={`rounded-xl px-2.5 py-2 border text-left flex items-center justify-between gap-1.5 transition ${
                          checked
                            ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/40'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{def.label}</div>
                          <div className="text-[10px] text-slate-400 truncate">{def.desc}</div>
                        </div>
                        <span
                          className={`w-4 h-4 rounded-md flex items-center justify-center shrink-0 ${
                            checked ? 'bg-emerald-500 text-white' : 'border border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2×2 速览卡显示开关 */}
              <div className="space-y-2">
                <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 block">
                  核心信息速览卡显示
                </span>
                <div className="space-y-1.5">
                  {ALL_WIDGET_DEFS.map((w) => {
                    const visible = !draftHiddenWidgets.includes(w.id);
                    return (
                      <button
                        key={w.id}
                        type="button"
                        onClick={() =>
                          setDraftHiddenWidgets((prev) =>
                            prev.includes(w.id) ? prev.filter((item) => item !== w.id) : [...prev, w.id]
                          )
                        }
                        className="w-full rounded-xl bg-slate-50 dark:bg-slate-800/80 px-3 py-2 flex items-center justify-between gap-2 text-left"
                      >
                        <div>
                          <div className="text-xs font-bold text-slate-800 dark:text-slate-100">{w.label}</div>
                          <div className="text-[10px] text-slate-400">{w.desc}</div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                            visible
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                              : 'bg-slate-200 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
                          }`}
                        >
                          {visible ? '显示' : '已隐藏'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 pb-safe">
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void handleSaveConfig()}
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold"
              >
                {savingConfig ? '保存中…' : '保存工作台设置'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
