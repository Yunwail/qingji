import type {
  CareRoutineItem,
  ConsumableItem,
  Debt,
  FixedExpensePlan,
  TodoItem,
  WishlistItem
} from '../types';
import { daysBetween, getLocalDateString, isValidDateString } from '../utils/date';
import { isPlanDueSoonOrOverdue } from './fixedPlanService';

export type TodayReminderCategory =
  | 'todos'
  | 'supplements'
  | 'careRoutines'
  | 'fixedPlans'
  | 'wishlist'
  | 'debts';

export interface TodayReminderItem {
  category: TodayReminderCategory;
  label: string;
  count: number;
  detail: string;
  tone: 'emerald' | 'blue' | 'violet' | 'amber' | 'rose';
}

export interface TodayRemindersSummary {
  totalCount: number;
  items: TodayReminderItem[];
  counts: Record<TodayReminderCategory, number>;
}

export interface TodayRemindersInput {
  consumables: ConsumableItem[];
  careRoutines: CareRoutineItem[];
  fixedPlans: FixedExpensePlan[];
  wishlistItems: WishlistItem[];
  debts: Debt[];
  todoItems?: TodoItem[];
  todayStr?: string;
  nowMs?: number;
  fixedPlanWindowDays?: number;
  debtWindowDays?: number;
}

const PRN_MEDICINE_RE = /布洛芬|止痛|退烧|感冒|消炎|过敏|氯雷他定|创可贴|喷雾|肠胃|蒙脱石|褪黑素/;

export function getTodayReminderCollapseKey(todayStr: string = getLocalDateString()): string {
  return `qingji_reminder_collapsed_${todayStr}`;
}

/**
 * 聚合首页「今日提醒条」的 5 类轻量到期/待办项（纯函数、零重型跨模块静态依赖，不拖大首屏主包）：
 * 1. 补剂：已同步健康、使用中、每日计划且今日未完成打卡；
 * 2. 洗护：未归档、已有打卡基线且距上次完成天数 >= 设定周期；
 * 3. 固定支出：启用中、本期未记且进入账单日提醒窗口（默认提前 5 天内或已逾期）；
 * 4. 冷静心愿：冷静期已结束但仍处于 cooling 等待决策状态；
 * 5. 借贷：未结清且 dueDate 在 3 天内到期或已逾期。
 */
export function computeTodayReminders(input: TodayRemindersInput): TodayRemindersSummary {
  const todayStr = input.todayStr ?? getLocalDateString(input.nowMs ? new Date(input.nowMs) : new Date());
  const fixedPlanWindowDays = input.fixedPlanWindowDays ?? 5;
  const debtWindowDays = input.debtWindowDays ?? 3;

  // 1. 今日未打卡每日补剂（与 supplementService.resolveHealthPlan / getDailyDoseProgress 口径保持一致）
  const pendingSupplements = input.consumables.filter((item) => {
    if (!item.syncToHealth || item.status !== 'in_use') return false;
    const scheduleType = item.healthPlan
      ? item.healthPlan.scheduleType === 'prn'
        ? 'prn'
        : 'daily'
      : PRN_MEDICINE_RE.test(item.name)
        ? 'prn'
        : 'daily';
    if (scheduleType !== 'daily') return false;
    const targetTimes = Math.max(1, Math.min(6, Math.round(item.healthPlan?.timesPerDay || 1)));
    const takenTimes = item.usageLogs.filter((l) => l.date === todayStr).length;
    return takenTimes < targetTimes;
  });

  // 2. 到期或超期的洗护打卡（不含从未建立基线的 never 项）
  const dueCareRoutines = input.careRoutines.filter((item) => {
    if (item.isArchived || item.logs.length === 0) return false;
    let latestLog = item.logs[0];
    for (let i = 1; i < item.logs.length; i += 1) {
      if (item.logs[i].doneAt > latestLog.doneAt) {
        latestLog = item.logs[i];
      }
    }
    const daysSinceLast = Math.max(0, daysBetween(latestLog.date, todayStr));
    return daysSinceLast >= item.intervalDays;
  });

  // 3. 临近账单日或已过账单日且本期未记的固定支出
  const dueFixedPlans = input.fixedPlans.filter((plan) =>
    isPlanDueSoonOrOverdue(plan, todayStr, fixedPlanWindowDays)
  );

  // 4. 冷静期结束待决策的心愿单
  const unlockedWishlist = input.wishlistItems.filter(
    (item) =>
      item.status === 'cooling' &&
      isValidDateString(item.unlockDate) &&
      daysBetween(todayStr, item.unlockDate) <= 0
  );

  // 5. 3 天内到期或已逾期的未结清借贷
  const dueDebts = input.debts.filter((debt) => {
    if (debt.status === 'settled' || !debt.dueDate || !isValidDateString(debt.dueDate)) {
      return false;
    }
    return daysBetween(todayStr, debt.dueDate) <= debtWindowDays;
  });

  // 6. 今日到期或已逾期的未完成待办（忽略备忘 memo 与已完成项）
  const dueTodos = (input.todoItems ?? []).filter(
    (item) =>
      item.kind === 'todo' &&
      item.status === 'open' &&
      Boolean(item.dueDate) &&
      isValidDateString(item.dueDate!) &&
      daysBetween(todayStr, item.dueDate!) <= 0
  );
  const overdueTodoCount = dueTodos.filter((item) => daysBetween(todayStr, item.dueDate!) < 0).length;

  const counts: Record<TodayReminderCategory, number> = {
    todos: dueTodos.length,
    supplements: pendingSupplements.length,
    careRoutines: dueCareRoutines.length,
    fixedPlans: dueFixedPlans.length,
    wishlist: unlockedWishlist.length,
    debts: dueDebts.length
  };

  const items: TodayReminderItem[] = [];
  if (counts.todos > 0) {
    items.push({
      category: 'todos',
      label: `待办到期 ${counts.todos} 项`,
      count: counts.todos,
      detail: overdueTodoCount > 0 ? `含 ${overdueTodoCount} 项已逾期` : '今日到期待完成',
      tone: overdueTodoCount > 0 ? 'rose' : 'amber'
    });
  }
  if (counts.fixedPlans > 0) {
    items.push({
      category: 'fixedPlans',
      label: `固定支出 ${counts.fixedPlans} 项`,
      count: counts.fixedPlans,
      detail: '临近/已过账单日待入账',
      tone: 'violet'
    });
  }
  if (counts.debts > 0) {
    items.push({
      category: 'debts',
      label: `借贷到期 ${counts.debts} 笔`,
      count: counts.debts,
      detail: '3天内到期或已逾期',
      tone: 'rose'
    });
  }
  if (counts.supplements > 0) {
    items.push({
      category: 'supplements',
      label: `补剂待打卡 ${counts.supplements} 项`,
      count: counts.supplements,
      detail: '今日每日计划尚未完成',
      tone: 'emerald'
    });
  }
  if (counts.careRoutines > 0) {
    items.push({
      category: 'careRoutines',
      label: `洗护到期 ${counts.careRoutines} 项`,
      count: counts.careRoutines,
      detail: '已达或超出清洗周期',
      tone: 'blue'
    });
  }
  if (counts.wishlist > 0) {
    items.push({
      category: 'wishlist',
      label: `心愿解禁 ${counts.wishlist} 项`,
      count: counts.wishlist,
      detail: '冷静期已满待决策',
      tone: 'amber'
    });
  }

  const totalCount =
    counts.todos + counts.supplements + counts.careRoutines + counts.fixedPlans + counts.wishlist + counts.debts;

  return {
    totalCount,
    items,
    counts
  };
}
