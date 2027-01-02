import { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  ListChecks,
  Pin,
  Plus,
  Search,
  StickyNote,
  Trash2,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type { TodoCategory, TodoChecklistItem, TodoItem, TodoKind, TodoPriority } from '../../types';
import {
  createTodoItem,
  deleteTodoItem,
  getThisFridayDateString,
  getTodoDueBadge,
  sortTodoItems,
  TODO_CATEGORIES,
  TODO_CATEGORY_META,
  TODO_PRIORITY_META,
  toggleChecklistItem,
  toggleTodoDone,
  updateTodoItem
} from '../../services/todoService';
import { generateId } from '../../services/ledgerService';
import { addDaysToDateString, getLocalDateString } from '../../utils/date';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface TodoMemoViewProps {
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

type ViewFilter = 'active' | 'memo' | 'done';

export function TodoMemoView({ onToast }: TodoMemoViewProps) {
  const allItems = useLiveQuery(() => db.todoItems.toArray(), []) ?? [];
  const todayStr = getLocalDateString();
  const tomorrowStr = addDaysToDateString(todayStr, 1);
  const fridayStr = getThisFridayDateString(todayStr);

  // 顶部极速录入状态
  const [quickTitle, setQuickTitle] = useState('');
  const [quickCategory, setQuickCategory] = useState<TodoCategory>('lab');
  const [quickKind, setQuickKind] = useState<TodoKind>('todo');
  const [quickDueDate, setQuickDueDate] = useState<string>('');
  const [submittingQuick, setSubmittingQuick] = useState(false);

  // 筛选与搜索状态
  const [filterCategory, setFilterCategory] = useState<'all' | TodoCategory>('all');
  const [viewFilter, setViewFilter] = useState<ViewFilter>('active');
  const [keyword, setKeyword] = useState('');

  // 详情编辑抽屉状态
  const [editingItem, setEditingItem] = useState<TodoItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editCategory, setEditCategory] = useState<TodoCategory>('daily');
  const [editKind, setEditKind] = useState<TodoKind>('todo');
  const [editPriority, setEditPriority] = useState<TodoPriority>('normal');
  const [editPinned, setEditPinned] = useState(false);
  const [editDueDate, setEditDueDate] = useState('');
  const [editDueTime, setEditDueTime] = useState('');
  const [editChecklist, setEditChecklist] = useState<TodoChecklistItem[]>([]);
  const [newCheckText, setNewCheckText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const closeDetail = () => {
    setEditingItem(null);
    setNewCheckText('');
  };

  useModalBackHandler(Boolean(editingItem), closeDetail, 'todo_memo_detail');

  const openDetail = (item: TodoItem) => {
    setEditingItem(item);
    setEditTitle(item.title);
    setEditNote(item.note);
    setEditCategory(item.category);
    setEditKind(item.kind);
    setEditPriority(item.priority);
    setEditPinned(Boolean(item.pinned));
    setEditDueDate(item.dueDate ?? '');
    setEditDueTime(item.dueTime ?? '');
    setEditChecklist(item.checklist ? item.checklist.map((c) => ({ ...c })) : []);
    setNewCheckText('');
  };

  const handleQuickAdd = async () => {
    if (!quickTitle.trim() || submittingQuick) return;
    setSubmittingQuick(true);
    try {
      await createTodoItem({
        title: quickTitle,
        category: quickCategory,
        kind: quickKind,
        dueDate: quickKind === 'todo' && quickDueDate ? quickDueDate : undefined
      });
      setQuickTitle('');
      setQuickDueDate('');
      onToast(quickKind === 'memo' ? '已保存随手备忘' : '已添加待办', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '添加失败', 'error');
    } finally {
      setSubmittingQuick(false);
    }
  };

  const handleToggleDone = async (item: TodoItem) => {
    try {
      const next = await toggleTodoDone(item.id);
      if (next.status === 'done') {
        onToast(`已完成「${next.title}」`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  };

  const handleQuickCheckItem = async (todoId: string, checkId: string) => {
    try {
      await toggleChecklistItem(todoId, checkId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新检查项失败', 'error');
    }
  };

  const handleSaveEdit = async () => {
    if (!editingItem || savingEdit) return;
    setSavingEdit(true);
    try {
      await updateTodoItem(editingItem.id, {
        title: editTitle,
        note: editNote,
        category: editCategory,
        kind: editKind,
        priority: editPriority,
        pinned: editPinned,
        dueDate: editKind === 'todo' ? editDueDate || null : null,
        dueTime: editKind === 'todo' ? editDueTime || null : null,
        checklist: editChecklist
      });
      onToast('已保存修改', 'success');
      closeDetail();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteEdit = async () => {
    if (!editingItem) return;
    if (!window.confirm(`确定删除「${editingItem.title}」吗？此操作不可撤销。`)) return;
    try {
      await deleteTodoItem(editingItem.id);
      onToast('已删除', 'info');
      closeDetail();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  const handleAddChecklistLine = () => {
    const trimmed = newCheckText.trim();
    if (!trimmed) return;
    setEditChecklist((prev) => [...prev, { id: generateId('chk'), text: trimmed, done: false }]);
    setNewCheckText('');
  };

  const counts = useMemo(() => {
    let active = 0;
    let memo = 0;
    let done = 0;
    for (const item of allItems) {
      if (item.kind === 'memo') {
        memo += 1;
        active += 1;
      } else if (item.status === 'done') {
        done += 1;
      } else {
        active += 1;
      }
    }
    return { active, memo, done };
  }, [allItems]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    const list = allItems.filter((item) => {
      if (viewFilter === 'active') {
        if (item.kind === 'todo' && item.status === 'done') return false;
      } else if (viewFilter === 'memo') {
        if (item.kind !== 'memo') return false;
      } else if (viewFilter === 'done') {
        if (item.kind !== 'todo' || item.status !== 'done') return false;
      }

      if (filterCategory !== 'all' && item.category !== filterCategory) {
        return false;
      }

      if (q) {
        const inTitle = item.title.toLowerCase().includes(q);
        const inNote = item.note.toLowerCase().includes(q);
        const inCheck = (item.checklist ?? []).some((c) => c.text.toLowerCase().includes(q));
        if (!inTitle && !inNote && !inCheck) return false;
      }
      return true;
    });
    return sortTodoItems(list, todayStr);
  }, [allItems, viewFilter, filterCategory, keyword, todayStr]);

  return (
    <div className="space-y-3 pb-6">
      {/* 顶部常驻极速录入栏 */}
      <div className="surface-card rounded-[22px] p-3.5 space-y-2.5">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleQuickAdd();
              }
            }}
            placeholder={quickKind === 'memo' ? '记一条随手备忘（永不标红逾期）…' : '记一条待办，回车直接入库…'}
            className="flex-1 min-w-0 bg-slate-100/80 dark:bg-slate-800/80 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-emerald-500/40"
          />
          <button
            type="button"
            disabled={!quickTitle.trim() || submittingQuick}
            onClick={() => void handleQuickAdd()}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold shrink-0 flex items-center gap-1 active:scale-95 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加</span>
          </button>
        </div>

        {/* 分组胶囊 + 待办/备忘形态切换 */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            {TODO_CATEGORIES.map((catId) => {
              const meta = TODO_CATEGORY_META[catId];
              const active = quickCategory === catId;
              return (
                <button
                  key={catId}
                  type="button"
                  onClick={() => {
                    setQuickCategory(catId);
                    if (catId === 'memo') {
                      setQuickKind('memo');
                      setQuickDueDate('');
                    }
                  }}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                    active ? meta.activeChipClass : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl text-[11px] font-bold shrink-0">
            <button
              type="button"
              onClick={() => setQuickKind('todo')}
              className={`px-2 py-1 rounded-lg transition ${
                quickKind === 'todo'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-400'
              }`}
            >
              待办
            </button>
            <button
              type="button"
              onClick={() => {
                setQuickKind('memo');
                setQuickDueDate('');
              }}
              className={`px-2 py-1 rounded-lg transition ${
                quickKind === 'memo'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-400'
              }`}
            >
              备忘
            </button>
          </div>
        </div>

        {/* 快捷截止日胶囊（仅待办显示） */}
        {quickKind === 'todo' && (
          <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
            <span className="text-[10px] text-slate-400 flex items-center gap-1">
              <Calendar className="w-3 h-3" />
              截止：
            </span>
            {[
              { label: '今天', value: todayStr },
              { label: '明天', value: tomorrowStr },
              { label: '本周五', value: fridayStr }
            ].map((preset) => {
              const active = quickDueDate === preset.value;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setQuickDueDate(active ? '' : preset.value)}
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-semibold transition ${
                    active
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                      : 'bg-slate-100/80 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            <input
              type="date"
              value={quickDueDate}
              onChange={(e) => setQuickDueDate(e.target.value)}
              aria-label="自定义截止日期"
              className="px-2 py-0.5 rounded-lg bg-slate-100/80 dark:bg-slate-800 text-[10px] text-slate-600 dark:text-slate-300 outline-none"
            />
            {quickDueDate && (
              <button
                type="button"
                onClick={() => setQuickDueDate('')}
                className="text-[10px] text-slate-400 hover:text-slate-600 px-1"
              >
                清除
              </button>
            )}
          </div>
        )}
      </div>

      {/* 筛选条：视图切换 + 分组胶囊 + 关键词搜索 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center bg-slate-200/65 dark:bg-slate-800 p-1 rounded-xl text-[11px] font-bold gap-0.5">
            {(
              [
                { id: 'active', label: `进行中 ${counts.active}` },
                { id: 'memo', label: `仅备忘 ${counts.memo}` },
                { id: 'done', label: `已完成 ${counts.done}` }
              ] as Array<{ id: ViewFilter; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewFilter(tab.id)}
                className={`px-2.5 py-1 rounded-lg transition whitespace-nowrap ${
                  viewFilter === tab.id
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[110px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索标题/备注"
              className="w-full surface-card rounded-xl pl-7 pr-7 py-1.5 text-[11px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => setKeyword('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400"
                aria-label="清空搜索"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <button
            type="button"
            onClick={() => setFilterCategory('all')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 transition ${
              filterCategory === 'all'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'surface-card text-slate-600 dark:text-slate-300'
            }`}
          >
            全部分组
          </button>
          {TODO_CATEGORIES.map((catId) => {
            const meta = TODO_CATEGORY_META[catId];
            const active = filterCategory === catId;
            return (
              <button
                key={catId}
                type="button"
                onClick={() => setFilterCategory(catId)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 flex items-center gap-1.5 transition ${
                  active ? meta.activeChipClass : 'surface-card text-slate-600 dark:text-slate-300'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-white' : meta.dotClass}`} />
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 列表卡片 */}
      {filteredItems.length === 0 ? (
        <div className="surface-card rounded-[22px] py-10 px-4 text-center space-y-1.5">
          <StickyNote className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
          <div className="text-xs font-bold text-slate-500 dark:text-slate-400">
            {keyword ? '未搜到匹配的待办或备忘' : viewFilter === 'done' ? '还没有已完成的待办' : '当前列表很清爽'}
          </div>
          <div className="text-[11px] text-slate-400">上方直接输入回车即可速记，或用 AI 一句话拆单</div>
        </div>
      ) : (
        <div className="space-y-2">
          {filteredItems.map((item) => {
            const catMeta = TODO_CATEGORY_META[item.category] ?? TODO_CATEGORY_META.daily;
            const dueBadge = getTodoDueBadge(item, todayStr);
            const checklist = item.checklist ?? [];
            const checkDoneCount = checklist.filter((c) => c.done).length;
            const isDone = item.kind === 'todo' && item.status === 'done';

            return (
              <div
                key={item.id}
                className={`surface-card rounded-2xl px-3.5 py-3 transition ${isDone ? 'opacity-65' : ''}`}
              >
                <div className="flex items-start gap-2.5">
                  {item.kind === 'todo' ? (
                    <button
                      type="button"
                      onClick={() => void handleToggleDone(item)}
                      aria-label={isDone ? '标记未完成' : '标记已完成'}
                      className="mt-0.5 shrink-0 text-slate-400 hover:text-emerald-500 active:scale-90 transition"
                    >
                      {isDone ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-500" />
                      ) : (
                        <Circle className="w-5 h-5" />
                      )}
                    </button>
                  ) : (
                    <span
                      className={`w-2.5 h-2.5 rounded-full mt-1.5 ml-1 mr-1 shrink-0 ${catMeta.dotClass}`}
                      title="备忘录"
                    />
                  )}

                  <button
                    type="button"
                    onClick={() => openDetail(item)}
                    className="flex-1 min-w-0 text-left space-y-1.5"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {item.pinned && <Pin className="w-3 h-3 text-amber-500 shrink-0" />}
                      <span
                        className={`text-xs font-bold leading-snug break-words ${
                          isDone
                            ? 'line-through text-slate-400 dark:text-slate-500'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {item.title}
                      </span>
                    </div>

                    {item.note && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 whitespace-pre-wrap">
                        {item.note}
                      </p>
                    )}

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md ${catMeta.badgeClass}`}>
                        {catMeta.label}
                      </span>
                      {item.kind === 'memo' && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                          备忘
                        </span>
                      )}
                      {item.priority === 'high' && !isDone && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-300">
                          重要
                        </span>
                      )}
                      {dueBadge && !isDone && (
                        <span
                          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md flex items-center gap-0.5 tabular-nums ${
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
                      {checklist.length > 0 && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center gap-0.5 tabular-nums">
                          <ListChecks className="w-2.5 h-2.5" />
                          {checkDoneCount}/{checklist.length}
                        </span>
                      )}
                    </div>
                  </button>
                </div>

                {/* 展开中的未完成子检查项支持直接勾选（最多预览 3 条） */}
                {!isDone && checklist.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800/80 pl-7 space-y-1">
                    {checklist.slice(0, 3).map((chk) => (
                      <button
                        key={chk.id}
                        type="button"
                        onClick={() => void handleQuickCheckItem(item.id, chk.id)}
                        className="w-full flex items-center gap-2 text-left text-[11px] py-0.5"
                      >
                        <span
                          className={`w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 ${
                            chk.done
                              ? 'bg-emerald-500 border-emerald-500 text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {chk.done && <Check className="w-2.5 h-2.5" />}
                        </span>
                        <span
                          className={
                            chk.done ? 'line-through text-slate-400' : 'text-slate-700 dark:text-slate-200 truncate'
                          }
                        >
                          {chk.text}
                        </span>
                      </button>
                    ))}
                    {checklist.length > 3 && (
                      <button
                        type="button"
                        onClick={() => openDetail(item)}
                        className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold"
                      >
                        查看全部 {checklist.length} 条子项…
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 详情编辑抽屉 */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-end justify-center"
          onClick={closeDetail}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-[#151518] rounded-t-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {editKind === 'memo' ? '编辑备忘' : '编辑待办'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const nextKind: TodoKind = editKind === 'todo' ? 'memo' : 'todo';
                    setEditKind(nextKind);
                    if (nextKind === 'memo') {
                      setEditDueDate('');
                      setEditDueTime('');
                    }
                  }}
                  className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1"
                >
                  <ArrowLeftRight className="w-3 h-3" />
                  {editKind === 'todo' ? '转为备忘' : '转为待办'}
                </button>
              </div>
              <button
                type="button"
                onClick={closeDetail}
                className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
                aria-label="关闭"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-4">
              <div>
                <label className="text-[11px] font-semibold text-slate-500 block mb-1">标题</label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-slate-500 block mb-1">详细备注</label>
                <textarea
                  rows={3}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="补充细节、链接、地址或想法…"
                  className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-emerald-500/40 resize-none"
                />
              </div>

              {/* 分组 */}
              <div>
                <label className="text-[11px] font-semibold text-slate-500 block mb-1.5">分组</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {TODO_CATEGORIES.map((catId) => {
                    const meta = TODO_CATEGORY_META[catId];
                    const active = editCategory === catId;
                    return (
                      <button
                        key={catId}
                        type="button"
                        onClick={() => setEditCategory(catId)}
                        className={`py-1.5 rounded-xl text-[11px] font-bold transition ${
                          active
                            ? meta.activeChipClass
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {meta.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 优先级 + 置顶 */}
              <div className="flex items-center justify-between gap-3">
                <div className="flex-1">
                  <label className="text-[11px] font-semibold text-slate-500 block mb-1.5">优先级</label>
                  <div className="flex items-center gap-1.5">
                    {(['high', 'normal', 'low'] as TodoPriority[]).map((pri) => (
                      <button
                        key={pri}
                        type="button"
                        onClick={() => setEditPriority(pri)}
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-bold transition ${
                          editPriority === pri
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                        }`}
                      >
                        {TODO_PRIORITY_META[pri].label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-slate-500 block mb-1.5">今日聚焦</label>
                  <button
                    type="button"
                    onClick={() => setEditPinned((v) => !v)}
                    className={`px-3 py-1 rounded-xl text-[11px] font-bold flex items-center gap-1 transition ${
                      editPinned
                        ? 'bg-amber-500 text-white shadow-sm'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    <Pin className="w-3 h-3" />
                    {editPinned ? '已置顶' : '置顶'}
                  </button>
                </div>
              </div>

              {/* 截止日期与时刻（仅待办） */}
              {editKind === 'todo' && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500 block mb-1">截止日期</label>
                    <input
                      type="date"
                      value={editDueDate}
                      onChange={(e) => setEditDueDate(e.target.value)}
                      className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-500 block mb-1">时刻（选填）</label>
                    <input
                      type="time"
                      value={editDueTime}
                      onChange={(e) => setEditDueTime(e.target.value)}
                      className="w-full rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 outline-none"
                    />
                  </div>
                </div>
              )}

              {/* 轻量单层子检查项 */}
              <div className="space-y-2">
                <label className="text-[11px] font-semibold text-slate-500 block">子检查项（单层清单）</label>
                {editChecklist.length > 0 && (
                  <div className="space-y-1.5">
                    {editChecklist.map((chk) => (
                      <div key={chk.id} className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setEditChecklist((prev) =>
                              prev.map((c) => (c.id === chk.id ? { ...c, done: !c.done } : c))
                            )
                          }
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                            chk.done
                              ? 'bg-emerald-500 border-emerald-500 text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {chk.done && <Check className="w-3 h-3" />}
                        </button>
                        <input
                          type="text"
                          value={chk.text}
                          onChange={(e) =>
                            setEditChecklist((prev) =>
                              prev.map((c) => (c.id === chk.id ? { ...c, text: e.target.value } : c))
                            )
                          }
                          className={`flex-1 bg-slate-100/70 dark:bg-slate-800/70 rounded-lg px-2.5 py-1 text-xs outline-none ${
                            chk.done ? 'line-through text-slate-400' : 'text-slate-800 dark:text-slate-100'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => setEditChecklist((prev) => prev.filter((c) => c.id !== chk.id))}
                          className="p-1 text-slate-400 hover:text-rose-500"
                          aria-label="删除检查项"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newCheckText}
                    onChange={(e) => setNewCheckText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        handleAddChecklistLine();
                      }
                    }}
                    placeholder="添加一条子检查项…"
                    className="flex-1 rounded-xl bg-slate-100 dark:bg-slate-800 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-100 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddChecklistLine}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold"
                  >
                    添加
                  </button>
                </div>
              </div>
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 pb-safe">
              <button
                type="button"
                onClick={() => void handleDeleteEdit()}
                className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 text-xs font-bold flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除
              </button>
              <button
                type="button"
                disabled={!editTitle.trim() || savingEdit}
                onClick={() => void handleSaveEdit()}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold"
              >
                {savingEdit ? '保存中…' : '保存修改'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
