import { db, type QingJiDB } from '../db/database';
import type {
  TodoCategory,
  TodoChecklistItem,
  TodoItem,
  TodoKind,
  TodoPriority,
  TodoStatus
} from '../types';
import { addDaysToDateString, daysBetween, getLocalDateString, isValidDateString, parseLocalDateParts } from '../utils/date';
import { generateId } from './ledgerService';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface TodoCategoryMeta {
  id: TodoCategory;
  label: string;
  dotClass: string;
  badgeClass: string;
  activeChipClass: string;
}

export const TODO_CATEGORIES: TodoCategory[] = ['lab', 'love', 'daily', 'memo'];

export const TODO_CATEGORY_META: Record<TodoCategory, TodoCategoryMeta> = {
  lab: {
    id: 'lab',
    label: '课题组',
    dotClass: 'bg-blue-500',
    badgeClass: 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
    activeChipClass: 'bg-blue-600 text-white shadow-sm'
  },
  love: {
    id: 'love',
    label: '谈恋爱',
    dotClass: 'bg-rose-500',
    badgeClass: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
    activeChipClass: 'bg-rose-500 text-white shadow-sm'
  },
  daily: {
    id: 'daily',
    label: '日常',
    dotClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
    activeChipClass: 'bg-emerald-600 text-white shadow-sm'
  },
  memo: {
    id: 'memo',
    label: '随手记',
    dotClass: 'bg-amber-500',
    badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    activeChipClass: 'bg-amber-500 text-white shadow-sm'
  }
};

export const TODO_PRIORITY_META: Record<
  TodoPriority,
  { id: TodoPriority; label: string; rank: number; badgeClass: string }
> = {
  high: {
    id: 'high',
    label: '重要',
    rank: 3,
    badgeClass: 'bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-300'
  },
  normal: {
    id: 'normal',
    label: '普通',
    rank: 2,
    badgeClass: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
  },
  low: {
    id: 'low',
    label: '轻缓',
    rank: 1,
    badgeClass: 'bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-400'
  }
};

/** 计算本周五日期（若今天已过周五，则顺延至下周五） */
export function getThisFridayDateString(todayStr: string = getLocalDateString()): string {
  const { year, month, day } = parseLocalDateParts(todayStr);
  const weekday = new Date(year, month - 1, day).getDay(); // 0=周日 .. 5=周五 .. 6=周六
  const diff = weekday <= 5 ? 5 - weekday : 6;
  return addDaysToDateString(todayStr, diff);
}

export interface CreateTodoItemInput {
  title: string;
  note?: string;
  category?: TodoCategory;
  kind?: TodoKind;
  priority?: TodoPriority;
  dueDate?: string;
  dueTime?: string;
  pinned?: boolean;
  checklist?: TodoChecklistItem[];
  linkedTransactionId?: string;
}

export async function createTodoItem(
  input: CreateTodoItemInput,
  targetDb: QingJiDB = db
): Promise<TodoItem> {
  const title = input.title.trim();
  if (!title) {
    throw new Error('请输入待办或备忘标题');
  }

  const kind: TodoKind = input.kind ?? (input.category === 'memo' ? 'memo' : 'todo');
  const category: TodoCategory = input.category ?? (kind === 'memo' ? 'memo' : 'daily');
  const priority: TodoPriority = input.priority ?? 'normal';

  let dueDate: string | undefined;
  let dueTime: string | undefined;
  if (kind === 'todo') {
    const rawDate = input.dueDate?.trim();
    if (rawDate) {
      if (!isValidDateString(rawDate)) {
        throw new Error(`截止日期格式无效: ${rawDate}`);
      }
      dueDate = rawDate;
    }
    const rawTime = input.dueTime?.trim();
    if (rawTime) {
      if (!TIME_RE.test(rawTime)) {
        throw new Error(`截止时间格式无效: ${rawTime}`);
      }
      dueTime = rawTime;
    }
  }

  const checklist = input.checklist
    ?.map((item) => ({
      id: item.id || generateId('chk'),
      text: item.text.trim(),
      done: Boolean(item.done)
    }))
    .filter((item) => item.text.length > 0);

  const now = Date.now();
  const record: TodoItem = {
    id: generateId('todo'),
    title,
    note: (input.note ?? '').trim(),
    category,
    kind,
    status: 'open',
    priority,
    dueDate,
    dueTime,
    pinned: Boolean(input.pinned),
    checklist: checklist && checklist.length > 0 ? checklist : undefined,
    linkedTransactionId: input.linkedTransactionId,
    createdAt: now,
    updatedAt: now
  };

  await targetDb.todoItems.add(record);
  return record;
}

export interface UpdateTodoItemPatch {
  title?: string;
  note?: string;
  category?: TodoCategory;
  kind?: TodoKind;
  status?: TodoStatus;
  priority?: TodoPriority;
  dueDate?: string | null;
  dueTime?: string | null;
  pinned?: boolean;
  checklist?: TodoChecklistItem[];
  linkedTransactionId?: string | null;
}

export async function updateTodoItem(
  id: string,
  patch: UpdateTodoItemPatch,
  targetDb: QingJiDB = db
): Promise<TodoItem> {
  const existing = await targetDb.todoItems.get(id);
  if (!existing) {
    throw new Error('该待办/备忘记录不存在');
  }

  const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
  if (!nextTitle) {
    throw new Error('标题不能为空');
  }

  const nextKind: TodoKind = patch.kind ?? existing.kind;
  const nextCategory: TodoCategory = patch.category ?? existing.category;
  const nextPriority: TodoPriority = patch.priority ?? existing.priority;

  let nextDueDate: string | undefined = existing.dueDate;
  let nextDueTime: string | undefined = existing.dueTime;
  let nextStatus: TodoStatus = patch.status ?? existing.status;
  let nextCompletedAt: number | undefined = existing.completedAt;

  if (nextKind === 'memo') {
    // 转为备忘录时强制清空截止日/时刻并保持 open，避免备忘标红逾期
    nextDueDate = undefined;
    nextDueTime = undefined;
    nextStatus = 'open';
    nextCompletedAt = undefined;
  } else {
    if (patch.dueDate !== undefined) {
      const rawDate = patch.dueDate?.trim();
      if (!rawDate) {
        nextDueDate = undefined;
      } else {
        if (!isValidDateString(rawDate)) {
          throw new Error(`截止日期格式无效: ${rawDate}`);
        }
        nextDueDate = rawDate;
      }
    }
    if (patch.dueTime !== undefined) {
      const rawTime = patch.dueTime?.trim();
      if (!rawTime) {
        nextDueTime = undefined;
      } else {
        if (!TIME_RE.test(rawTime)) {
          throw new Error(`截止时间格式无效: ${rawTime}`);
        }
        nextDueTime = rawTime;
      }
    }
    if (patch.status !== undefined && patch.status !== existing.status) {
      nextCompletedAt = patch.status === 'done' ? Date.now() : undefined;
    }
  }

  let nextChecklist = existing.checklist;
  if (patch.checklist !== undefined) {
    const cleaned = patch.checklist
      .map((item) => ({
        id: item.id || generateId('chk'),
        text: item.text.trim(),
        done: Boolean(item.done)
      }))
      .filter((item) => item.text.length > 0);
    nextChecklist = cleaned.length > 0 ? cleaned : undefined;
  }

  const nextLinkedTxId =
    patch.linkedTransactionId === null
      ? undefined
      : patch.linkedTransactionId !== undefined
        ? patch.linkedTransactionId
        : existing.linkedTransactionId;

  const updated: TodoItem = {
    ...existing,
    title: nextTitle,
    note: patch.note !== undefined ? patch.note.trim() : existing.note,
    category: nextCategory,
    kind: nextKind,
    status: nextStatus,
    priority: nextPriority,
    dueDate: nextDueDate,
    dueTime: nextDueTime,
    pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : existing.pinned,
    checklist: nextChecklist,
    linkedTransactionId: nextLinkedTxId,
    completedAt: nextCompletedAt,
    updatedAt: Date.now()
  };

  await targetDb.todoItems.put(updated);
  return updated;
}

export async function toggleTodoDone(id: string, targetDb: QingJiDB = db): Promise<TodoItem> {
  const existing = await targetDb.todoItems.get(id);
  if (!existing) {
    throw new Error('该待办记录不存在');
  }
  if (existing.kind === 'memo') {
    return existing;
  }
  const now = Date.now();
  const nextStatus: TodoStatus = existing.status === 'done' ? 'open' : 'done';
  const updated: TodoItem = {
    ...existing,
    status: nextStatus,
    completedAt: nextStatus === 'done' ? now : undefined,
    updatedAt: now
  };
  await targetDb.todoItems.put(updated);
  return updated;
}

export async function toggleChecklistItem(
  todoId: string,
  checkId: string,
  targetDb: QingJiDB = db
): Promise<TodoItem> {
  const existing = await targetDb.todoItems.get(todoId);
  if (!existing) {
    throw new Error('该待办记录不存在');
  }
  const list = existing.checklist ?? [];
  const nextList = list.map((item) => (item.id === checkId ? { ...item, done: !item.done } : item));
  const updated: TodoItem = {
    ...existing,
    checklist: nextList.length > 0 ? nextList : undefined,
    updatedAt: Date.now()
  };
  await targetDb.todoItems.put(updated);
  return updated;
}

export async function deleteTodoItem(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.todoItems.delete(id);
}

/** 计算待办相对截止倒计时文案与色系 */
export function getTodoDueBadge(
  item: TodoItem,
  todayStr: string = getLocalDateString()
): { label: string; tone: 'rose' | 'amber' | 'slate'; isOverdue: boolean; isDueToday: boolean } | null {
  if (item.kind !== 'todo' || !item.dueDate || !isValidDateString(item.dueDate)) {
    return null;
  }
  const diff = daysBetween(todayStr, item.dueDate);
  const timeSuffix = item.dueTime ? ` ${item.dueTime}` : '';
  if (diff < 0) {
    return {
      label: `已逾期 ${Math.abs(diff)} 天`,
      tone: 'rose',
      isOverdue: true,
      isDueToday: false
    };
  }
  if (diff === 0) {
    return {
      label: `今天${timeSuffix}`,
      tone: 'rose',
      isOverdue: false,
      isDueToday: true
    };
  }
  if (diff === 1) {
    return {
      label: `明天${timeSuffix}`,
      tone: 'amber',
      isOverdue: false,
      isDueToday: false
    };
  }
  if (diff <= 3) {
    return {
      label: `还剩 ${diff} 天`,
      tone: 'amber',
      isOverdue: false,
      isDueToday: false
    };
  }
  return {
    label: `${item.dueDate.slice(5)}${timeSuffix}`,
    tone: 'slate',
    isOverdue: false,
    isDueToday: false
  };
}

function getDueUrgencyBucket(item: TodoItem, todayStr: string): number {
  if (item.kind !== 'todo' || !item.dueDate || !isValidDateString(item.dueDate)) {
    return 3; // 无截止日 / 备忘
  }
  const diff = daysBetween(todayStr, item.dueDate);
  if (diff < 0) return 0; // 已逾期
  if (diff === 0) return 1; // 今日到期
  return 2; // 未来截止日
}

/**
 * 纯函数排序：
 * - 未完成优先于已完成；
 * - 未完成内部：pinned 优先 -> 已逾期 -> 今日到期 -> 有截止日按 dueDate 升序 -> 优先级 (high > normal > low) -> updatedAt 降序；
 * - 已完成内部：completedAt / updatedAt 降序。
 */
export function sortTodoItems(items: TodoItem[], todayStr: string = getLocalDateString()): TodoItem[] {
  return [...items].sort((a, b) => {
    const aDone = a.kind === 'todo' && a.status === 'done' ? 1 : 0;
    const bDone = b.kind === 'todo' && b.status === 'done' ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;

    if (aDone === 1) {
      return (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt);
    }

    const aPin = a.pinned ? 1 : 0;
    const bPin = b.pinned ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;

    const aBucket = getDueUrgencyBucket(a, todayStr);
    const bBucket = getDueUrgencyBucket(b, todayStr);
    if (aBucket !== bBucket) return aBucket - bBucket;

    if (aBucket <= 2 && a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
      return a.dueDate.localeCompare(b.dueDate);
    }

    const aPri = TODO_PRIORITY_META[a.priority]?.rank ?? 2;
    const bPri = TODO_PRIORITY_META[b.priority]?.rank ?? 2;
    if (aPri !== bPri) return bPri - aPri;

    return b.updatedAt - a.updatedAt;
  });
}

export interface WorkbenchTodoSummary {
  openCount: number;
  memoCount: number;
  overdueCount: number;
  dueTodayCount: number;
  completedTodayCount: number;
  nearestDdl: TodoItem | null;
  /** 仅包含逾期 / 今日到期 / 置顶的未完成 todo 及置顶 memo，最多返回 5 条 */
  focusItems: TodoItem[];
}

export function computeWorkbenchTodoSummary(
  items: TodoItem[],
  todayStr: string = getLocalDateString()
): WorkbenchTodoSummary {
  const openTodos = items.filter((item) => item.kind === 'todo' && item.status === 'open');
  const memos = items.filter((item) => item.kind === 'memo');

  let overdueCount = 0;
  let dueTodayCount = 0;
  let completedTodayCount = 0;

  for (const item of items) {
    if (item.kind === 'todo' && item.status === 'done' && item.completedAt) {
      if (getLocalDateString(new Date(item.completedAt)) === todayStr) {
        completedTodayCount += 1;
      }
      continue;
    }
    if (item.kind === 'todo' && item.status === 'open' && item.dueDate && isValidDateString(item.dueDate)) {
      const diff = daysBetween(todayStr, item.dueDate);
      if (diff < 0) overdueCount += 1;
      else if (diff === 0) dueTodayCount += 1;
    }
  }

  const withDueDate = openTodos
    .filter((item) => Boolean(item.dueDate && isValidDateString(item.dueDate)))
    .sort((a, b) => {
      const cmp = (a.dueDate ?? '').localeCompare(b.dueDate ?? '');
      if (cmp !== 0) return cmp;
      return (a.dueTime ?? '99:99').localeCompare(b.dueTime ?? '99:99');
    });
  const nearestDdl = withDueDate[0] ?? null;

  const focusCandidates = items.filter((item) => {
    if (item.kind === 'memo') {
      return Boolean(item.pinned);
    }
    if (item.status !== 'open') return false;
    if (item.pinned) return true;
    if (item.dueDate && isValidDateString(item.dueDate)) {
      return daysBetween(todayStr, item.dueDate) <= 0;
    }
    return false;
  });

  const focusItems = sortTodoItems(focusCandidates, todayStr).slice(0, 5);

  return {
    openCount: openTodos.length,
    memoCount: memos.length,
    overdueCount,
    dueTodayCount,
    completedTodayCount,
    nearestDdl,
    focusItems
  };
}
