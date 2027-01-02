import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import {
  computeWorkbenchTodoSummary,
  createTodoItem,
  deleteTodoItem,
  sortTodoItems,
  toggleChecklistItem,
  toggleTodoDone,
  updateTodoItem
} from './todoService';
import { computeTodayReminders } from './todayReminderService';

let testDb: QingJiDB;
let seq = 0;

describe('todoService & todayReminderService integration', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiTodoTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('creates, updates, toggles checklist/done, converts todo <-> memo cleanly, and deletes items', async () => {
    const todo = await createTodoItem(
      {
        title: '把 RVA 数据发给导师',
        note: '附上原始图表',
        category: 'lab',
        kind: 'todo',
        priority: 'high',
        dueDate: '2026-12-31',
        dueTime: '18:00',
        pinned: true,
        checklist: [
          { id: 'c1', text: '核对均值与标准差', done: false },
          { id: 'c2', text: '导出三线表', done: false }
        ]
      },
      testDb
    );
    expect(todo.kind).toBe('todo');
    expect(todo.status).toBe('open');
    expect(todo.dueDate).toBe('2026-12-31');

    const toggledCheck = await toggleChecklistItem(todo.id, 'c1', testDb);
    expect(toggledCheck.checklist?.[0].done).toBe(true);

    const doneTodo = await toggleTodoDone(todo.id, testDb);
    expect(doneTodo.status).toBe('done');
    expect(doneTodo.completedAt).toBeTruthy();

    // todo -> memo 自动清空截止日/时刻并重置为 open
    const asMemo = await updateTodoItem(todo.id, { kind: 'memo', category: 'memo' }, testDb);
    expect(asMemo.kind).toBe('memo');
    expect(asMemo.status).toBe('open');
    expect(asMemo.dueDate).toBeUndefined();
    expect(asMemo.dueTime).toBeUndefined();
    expect(asMemo.completedAt).toBeUndefined();

    // toggleTodoDone 对 memo 无效
    const stillMemo = await toggleTodoDone(asMemo.id, testDb);
    expect(stillMemo.status).toBe('open');

    // memo -> todo 可重新设置截止日
    const backToTodo = await updateTodoItem(asMemo.id, { kind: 'todo', dueDate: '2027-01-05' }, testDb);
    expect(backToTodo.kind).toBe('todo');
    expect(backToTodo.dueDate).toBe('2027-01-05');

    await deleteTodoItem(todo.id, testDb);
    expect(await testDb.todoItems.count()).toBe(0);
  });

  it('sorts todo items by pinned > overdue > due today > upcoming dueDate > normal', async () => {
    const todayStr = '2026-12-31';
    const normal = await createTodoItem({ title: '普通无截止', category: 'daily', priority: 'normal' }, testDb);
    const future = await createTodoItem({ title: '未来截止', category: 'daily', dueDate: '2027-01-05' }, testDb);
    const dueToday = await createTodoItem({ title: '今日到期', category: 'lab', dueDate: '2026-12-31' }, testDb);
    const overdue = await createTodoItem({ title: '已逾期', category: 'lab', dueDate: '2026-12-28' }, testDb);
    const pinned = await createTodoItem({ title: '置顶事项', category: 'love', pinned: true }, testDb);

    const sorted = sortTodoItems([normal, future, dueToday, overdue, pinned], todayStr);
    expect(sorted.map((x) => x.title)).toEqual(['置顶事项', '已逾期', '今日到期', '未来截止', '普通无截止']);
  });

  it('computes workbench summary counts, nearest DDL, focus truncation (max 5), and today reminders ignoring memos/done', async () => {
    const todayStr = '2026-12-31';
    // 2 条逾期 + 2 条今日到期 + 2 条置顶（共 6 条候选聚焦项，应截断为 5 条）
    await createTodoItem({ title: '逾期1', dueDate: '2026-12-29', category: 'lab' }, testDb);
    await createTodoItem({ title: '逾期2', dueDate: '2026-12-30', category: 'lab' }, testDb);
    await createTodoItem({ title: '今日1', dueDate: '2026-12-31', category: 'daily' }, testDb);
    await createTodoItem({ title: '今日2', dueDate: '2026-12-31', category: 'love' }, testDb);
    await createTodoItem({ title: '置顶待办', pinned: true, category: 'daily' }, testDb);
    await createTodoItem({ title: '置顶备忘', kind: 'memo', pinned: true, category: 'memo' }, testDb);
    // 普通备忘（不应计入提醒）
    await createTodoItem({ title: '对象想吃寿喜烧', kind: 'memo', category: 'love' }, testDb);
    // 已完成逾期项（不应计入提醒）
    const completed = await createTodoItem({ title: '已完成的逾期', dueDate: '2026-12-28', category: 'lab' }, testDb);
    await toggleTodoDone(completed.id, testDb);

    const all = await testDb.todoItems.toArray();
    const summary = computeWorkbenchTodoSummary(all, todayStr);
    expect(summary.openCount).toBe(5);
    expect(summary.memoCount).toBe(2);
    expect(summary.overdueCount).toBe(2);
    expect(summary.dueTodayCount).toBe(2);
    expect(summary.nearestDdl?.title).toBe('逾期1');
    expect(summary.focusItems).toHaveLength(5);

    const reminders = computeTodayReminders({
      consumables: [],
      careRoutines: [],
      fixedPlans: [],
      wishlistItems: [],
      debts: [],
      todoItems: all,
      todayStr
    });
    expect(reminders.counts.todos).toBe(4); // 2 逾期 + 2 今日到期，忽略 memo 与已完成
    const todoReminder = reminders.items.find((i) => i.category === 'todos');
    expect(todoReminder?.label).toBe('待办到期 4 项');
    expect(todoReminder?.tone).toBe('rose');
  });
});
