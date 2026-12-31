import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BedDouble,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  Droplets,
  Edit3,
  Footprints,
  Plus,
  RotateCcw,
  Scissors,
  Shirt,
  Sparkles,
  Trash2,
  Waves,
  Wind,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type { CareRoutineItem, CareRoutineLog } from '../../types';
import {
  CARE_INTERVAL_PRESETS,
  CARE_ROUTINE_TEMPLATES,
  checkInCareRoutine,
  computeCareRoutinesOverview,
  computeCareRoutineStatus,
  createCareRoutine,
  deleteCareRoutine,
  deleteCareRoutineLog,
  updateCareRoutine
} from '../../services/careRoutineService';
import { getLocalDateString, getLocalTimeString } from '../../utils/date';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface CareRoutinesSectionProps {
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const ICON_OPTIONS = [
  { id: 'droplets', label: '贴身' },
  { id: 'footprints', label: '袜子' },
  { id: 'shirt', label: '衣物' },
  { id: 'bed', label: '床品' },
  { id: 'wind', label: '毛巾' },
  { id: 'waves', label: '洗衣机' },
  { id: 'scissors', label: '个护' },
  { id: 'sparkles', label: '其他' }
] as const;

function RoutineIcon({ name, className = 'w-4 h-4' }: { name: string; className?: string }) {
  switch (name) {
    case 'droplets':
      return <Droplets className={className} />;
    case 'footprints':
      return <Footprints className={className} />;
    case 'shirt':
      return <Shirt className={className} />;
    case 'bed':
      return <BedDouble className={className} />;
    case 'wind':
      return <Wind className={className} />;
    case 'waves':
      return <Waves className={className} />;
    case 'scissors':
      return <Scissors className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

export function CareRoutinesSection({ onToast }: CareRoutinesSectionProps) {
  const routines =
    useLiveQuery(
      () => db.careRoutines.orderBy('sortOrder').toArray(),
      []
    ) ?? [];

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const activeItems = useMemo(() => routines.filter((r) => !r.isArchived), [routines]);
  const overview = useMemo(() => computeCareRoutinesOverview(activeItems, nowMs), [activeItems, nowMs]);

  const sortedItems = useMemo(() => {
    const urgencyRank = { overdue: 0, due_today: 1, never: 2, ok: 3 } as const;
    return activeItems
      .map((item) => ({ item, st: computeCareRoutineStatus(item, nowMs) }))
      .sort((a, b) => {
        const diff = urgencyRank[a.st.urgency] - urgencyRank[b.st.urgency];
        if (diff !== 0) return diff;
        if (a.st.overdueDays !== b.st.overdueDays) return b.st.overdueDays - a.st.overdueDays;
        return a.item.sortOrder - b.item.sortOrder;
      });
  }, [activeItems, nowMs]);

  // 新建 / 编辑弹窗
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formIcon, setFormIcon] = useState('shirt');
  const [formIntervalDays, setFormIntervalDays] = useState(3);
  const [formNote, setFormNote] = useState('');

  // 详情 & 历史 & 补卡弹窗
  const [detailId, setDetailId] = useState<string | null>(null);
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [backfillDate, setBackfillDate] = useState(getLocalDateString());
  const [backfillTime, setBackfillTime] = useState(getLocalTimeString());
  const [backfillNote, setBackfillNote] = useState('');

  useEffect(() => {
    setShowAllLogs(false);
  }, [detailId]);

  useModalBackHandler(formOpen, () => setFormOpen(false), 'care_form_modal');
  useModalBackHandler(Boolean(detailId) && !formOpen, () => setDetailId(null), 'care_detail_modal');

  const detailItem = useMemo(
    () => (detailId ? routines.find((r) => r.id === detailId) ?? null : null),
    [routines, detailId]
  );
  const detailStatus = useMemo(
    () => (detailItem ? computeCareRoutineStatus(detailItem, nowMs) : null),
    [detailItem, nowMs]
  );

  const existingNames = useMemo(() => new Set(activeItems.map((i) => i.name)), [activeItems]);
  const availableTemplates = useMemo(
    () => CARE_ROUTINE_TEMPLATES.filter((t) => !existingNames.has(t.name)),
    [existingNames]
  );

  const handleQuickWash = async (item: CareRoutineItem) => {
    if (busyId === item.id) return;
    setBusyId(item.id);
    try {
      const now = new Date();
      await checkInCareRoutine(item.id, {
        date: getLocalDateString(now),
        time: getLocalTimeString(now)
      });
      setNowMs(Date.now());
      onToast(`已打卡「${item.name}」（${getLocalTimeString(now)}）`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '打卡失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleUndoLatest = async (item: CareRoutineItem, latest: CareRoutineLog | null) => {
    if (!latest || busyId === item.id) return;
    setBusyId(item.id);
    try {
      await deleteCareRoutineLog(item.id, latest.id);
      setNowMs(Date.now());
      onToast(`已撤销「${item.name}」最近一次打卡`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '撤销失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openNewForm = () => {
    setEditingId(null);
    setFormName('');
    setFormIcon('shirt');
    setFormIntervalDays(7);
    setFormNote('');
    setFormOpen(true);
  };

  const openEditForm = (item: CareRoutineItem) => {
    setEditingId(item.id);
    setFormName(item.name);
    setFormIcon(item.icon);
    setFormIntervalDays(item.intervalDays);
    setFormNote(item.note);
    setFormOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingId) {
        await updateCareRoutine(editingId, {
          name: formName,
          icon: formIcon,
          intervalDays: formIntervalDays,
          note: formNote
        });
        onToast('洗护提醒周期已更新', 'success');
      } else {
        await createCareRoutine({
          name: formName,
          icon: formIcon,
          intervalDays: formIntervalDays,
          note: formNote
        });
        onToast(`已新增「${formName.trim()}」（每 ${formIntervalDays} 天提醒）`, 'success');
      }
      setFormOpen(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    }
  };

  const handleQuickAddTemplate = async (tpl: (typeof CARE_ROUTINE_TEMPLATES)[number]) => {
    const key = `tpl_${tpl.name}`;
    if (busyId === key) return;
    setBusyId(key);
    try {
      await createCareRoutine({
        name: tpl.name,
        icon: tpl.icon,
        intervalDays: tpl.intervalDays,
        note: tpl.note
      });
      onToast(`已加入「${tpl.name}」（每 ${tpl.intervalDays} 天提醒）`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '添加失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleBackfill = async () => {
    if (!detailItem || busyId === detailItem.id) return;
    setBusyId(detailItem.id);
    try {
      await checkInCareRoutine(detailItem.id, {
        date: backfillDate,
        time: backfillTime,
        note: backfillNote
      });
      setBackfillNote('');
      setNowMs(Date.now());
      onToast(`已补记 ${backfillDate} ${backfillTime}「${detailItem.name}」`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '补记失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteItem = async (item: CareRoutineItem) => {
    if (!window.confirm(`确认删除洗护项目「${item.name}」及其全部历史记录？`)) return;
    await deleteCareRoutine(item.id);
    setDetailId(null);
    onToast(`已删除「${item.name}」`, 'info');
  };

  return (
    <div className="space-y-4">
      {/* Hero 洗护状态总览 & 隔太久预警卡 */}
      <div className="hero-minimal rounded-[22px] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
              <Shirt className="w-3.5 h-3.5 text-emerald-500" />
              <span>洗衣与个人洗护周期监控</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              {overview.overdueCount > 0 ? (
                <span className="text-lg font-extrabold text-rose-600 dark:text-rose-400">
                  有 {overview.overdueCount} 项隔太久该洗了！
                </span>
              ) : overview.dueTodayCount > 0 ? (
                <span className="text-lg font-extrabold text-amber-600 dark:text-amber-400">
                  今日有 {overview.dueTodayCount} 项到点该洗
                </span>
              ) : overview.totalActive > 0 && overview.neverCount === overview.totalActive ? (
                <div className="space-y-0.5">
                  <div className="text-base font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-slate-400" />
                    <span>待建立洗护基线</span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    点击下方「刚刚洗了」完成首次打卡，系统将开始周期计时
                  </div>
                </div>
              ) : (
                <div className="space-y-0.5">
                  <span className="text-lg font-extrabold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="w-5 h-5" />
                    {overview.neverCount > 0 ? '已跟踪项清爽在线' : '洗护状态清爽在线'}
                  </span>
                  {overview.neverCount > 0 && (
                    <div className="text-[11px] text-slate-400">
                      另有 {overview.neverCount} 项尚未首次打卡
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={openNewForm}
            className="px-3 py-1.5 rounded-xl bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 shrink-0 active:scale-95 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新增</span>
          </button>
        </div>

        {/* 重点超期 / 到点提示条 */}
        {overview.attentionItems.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {overview.attentionItems.map(({ item, status }) => (
              <div
                key={item.id}
                className={`px-3 py-2 rounded-xl text-[11px] font-semibold flex items-center justify-between gap-2 ${
                  status.urgency === 'overdue'
                    ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0 truncate">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    <strong>{item.name}</strong>：已隔 {status.daysSinceLast} 天
                    {status.overdueDays > 0 ? `（超期 ${status.overdueDays} 天）` : '（今天到周期）'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleQuickWash(item)}
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold shrink-0 ${
                    status.urgency === 'overdue'
                      ? 'bg-rose-500 text-white'
                      : 'bg-amber-500 text-white'
                  }`}
                >
                  马上洗了
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 主打卡卡片列表（超期自动置顶） */}
      <div className="space-y-2.5">
        {sortedItems.map(({ item, st }) => {
          const isToday = st.daysSinceLast === 0;
          const badgeStyle =
            st.urgency === 'overdue'
              ? 'bg-rose-500 text-white'
              : st.urgency === 'due_today'
                ? 'bg-amber-500 text-white'
                : st.urgency === 'ok'
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-400';

          const iconWrapStyle =
            st.urgency === 'overdue'
              ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-500'
              : st.urgency === 'due_today'
                ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-500'
                : st.urgency === 'ok'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-400';

          const barColor =
            st.urgency === 'overdue'
              ? 'bg-rose-500'
              : st.urgency === 'due_today'
                ? 'bg-amber-400'
                : 'bg-emerald-500';

          return (
            <div key={item.id} className="surface-card rounded-[22px] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setBackfillDate(getLocalDateString());
                    setBackfillTime(getLocalTimeString());
                    setDetailId(item.id);
                  }}
                  className="flex items-center gap-3 flex-1 min-w-0 text-left"
                >
                  <div className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${iconWrapStyle}`}>
                    <RoutineIcon name={item.icon} className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                        {item.name}
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500">
                        每 {item.intervalDays} 天
                      </span>
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md ${badgeStyle}`}>
                        {st.urgency === 'overdue'
                          ? `超期 ${st.overdueDays} 天`
                          : st.urgency === 'due_today'
                            ? '今日该洗'
                            : st.urgency === 'ok'
                              ? `还剩 ${st.daysRemaining} 天`
                              : '待首次打卡'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1 font-mono">
                      <Clock className="w-3 h-3 shrink-0 text-slate-400" />
                      <span className="truncate">上次：{st.elapsedLabel}</span>
                    </div>
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isToday && st.lastLog && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleUndoLatest(item, st.lastLog)}
                      className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-700 disabled:opacity-45"
                      aria-label="撤销本次打卡"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void handleQuickWash(item)}
                    className={`px-3 py-2.5 rounded-2xl text-xs font-extrabold flex items-center gap-1 active:scale-95 transition disabled:opacity-50 ${
                      isToday
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-400/60'
                        : st.urgency === 'overdue'
                          ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-sm'
                          : 'bg-emerald-500 hover:bg-emerald-600 text-white shadow-sm'
                    }`}
                  >
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    <span>{isToday ? '今日已洗' : '刚刚洗了'}</span>
                  </button>
                </div>
              </div>

              {/* 周期消耗进度条 + 近30天频次 */}
              <div className="space-y-1">
                <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${st.progressPct}%` }} />
                </div>
                <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                  <span>近 30 天已洗 {st.count30d} 次</span>
                  <span>
                    {st.avgIntervalDays !== null
                      ? `实际平均每 ${st.avgIntervalDays} 天一次`
                      : st.nextDueDate
                        ? `下次建议 ${st.nextDueDate.slice(5)}`
                        : ''}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 快捷添加常见洗护模板（床单、枕套、浴巾、洗衣机等） */}
      {availableTemplates.length > 0 && (
        <div className="surface-card rounded-[22px] p-4 space-y-2.5">
          <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
            一键添加更多常见洗护周期
          </div>
          <div className="flex flex-wrap gap-1.5">
            {availableTemplates.map((tpl) => (
              <button
                key={tpl.name}
                type="button"
                disabled={busyId === `tpl_${tpl.name}`}
                onClick={() => void handleQuickAddTemplate(tpl)}
                className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1 active:scale-95 transition disabled:opacity-50"
              >
                <Plus className="w-3 h-3 text-emerald-500" />
                <span>{tpl.name}</span>
                <span className="text-[10px] font-mono text-slate-400">{tpl.intervalDays}天</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ==================== 新建 / 编辑洗护项目弹窗 ==================== */}
      {formOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center">
          <form
            onSubmit={(e) => void handleSaveForm(e)}
            className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                {editingId ? '编辑洗护周期' : '新增洗护提醒项目'}
              </div>
              <button type="button" onClick={() => setFormOpen(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">项目名称</span>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="如：洗内裤 / 洗袜子 / 换床单"
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold outline-none"
                />
              </label>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">
                  提醒周期：超过 <strong className="text-slate-900 dark:text-white">{formIntervalDays} 天</strong> 未洗即标红提醒
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {CARE_INTERVAL_PRESETS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setFormIntervalDays(d)}
                      className={`px-2.5 py-1.5 rounded-xl font-mono font-bold transition ${
                        formIntervalDays === d
                          ? 'bg-emerald-500 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {d}天
                    </button>
                  ))}
                  <div className="flex items-center bg-slate-100 dark:bg-slate-800 rounded-xl px-2">
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={formIntervalDays}
                      onChange={(e) => setFormIntervalDays(Math.max(1, Number(e.target.value) || 1))}
                      className="w-12 py-1 bg-transparent text-center font-mono font-bold outline-none"
                    />
                    <span className="text-[10px] text-slate-400">天</span>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">图标</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {ICON_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFormIcon(opt.id)}
                      className={`py-2 rounded-xl flex items-center justify-center gap-1 font-bold transition ${
                        formIcon === opt.id
                          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <RoutineIcon name={opt.id} className="w-3.5 h-3.5" />
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">备注（选填）</span>
                <input
                  type="text"
                  value={formNote}
                  onChange={(e) => setFormNote(e.target.value)}
                  placeholder="如：温水手洗、烘干..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 outline-none"
                />
              </label>
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold"
            >
              {editingId ? '保存修改' : '确认添加'}
            </button>
          </form>
        </div>
      )}

      {/* ==================== 详情、补记与历史记录弹窗 ==================== */}
      {detailItem && detailStatus && (
        <div
          onClick={() => setDetailId(null)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[86vh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {detailItem.name}
                </div>
                <div className="text-[11px] font-mono text-slate-400">
                  设定每 {detailItem.intervalDays} 天提醒 · 上次：{detailStatus.elapsedLabel}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = detailItem;
                    setDetailId(null);
                    openEditForm(target);
                  }}
                  className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="编辑"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteItem(detailItem)}
                  className="p-2 rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  aria-label="删除"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => setDetailId(null)} className="p-2 text-slate-400">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3.5 safe-pb">
              {/* 统计三格 */}
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5">
                  <div className="text-[10px] text-slate-400">距上次</div>
                  <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono">
                    {detailStatus.daysSinceLast !== null ? `${detailStatus.daysSinceLast} 天` : '--'}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5">
                  <div className="text-[10px] text-slate-400">近30天次数</div>
                  <div className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5 font-mono">
                    {detailStatus.count30d} 次
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5">
                  <div className="text-[10px] text-slate-400">真实平均间隔</div>
                  <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono">
                    {detailStatus.avgIntervalDays !== null ? `${detailStatus.avgIntervalDays} 天` : '--'}
                  </div>
                </div>
              </div>

              {/* 补记过去一次 */}
              <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <CalendarPlus className="w-3.5 h-3.5 text-emerald-500" />
                  <span>补记一次清洗时间</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <input
                    type="date"
                    value={backfillDate}
                    onChange={(e) => setBackfillDate(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold"
                  />
                  <input
                    type="time"
                    value={backfillTime}
                    onChange={(e) => setBackfillTime(e.target.value)}
                    className="w-24 px-2 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold"
                  />
                  <button
                    type="button"
                    disabled={busyId === detailItem.id}
                    onClick={() => void handleBackfill()}
                    className="px-3 py-1.5 rounded-xl bg-emerald-500 text-white font-bold shrink-0 disabled:opacity-50"
                  >
                    补记
                  </button>
                </div>
                <input
                  type="text"
                  value={backfillNote}
                  onChange={(e) => setBackfillNote(e.target.value)}
                  placeholder="可选备注（如：加了消毒液、烘干...）"
                  className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              {/* 历史记录 */}
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  历史清洗记录（共 {detailItem.logs.length} 次）
                </div>
                {detailItem.logs.length === 0 ? (
                  <div className="text-xs text-slate-400 py-5 text-center">尚无清洗打卡记录</div>
                ) : (
                  <>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-2xl border border-slate-100 dark:border-slate-800 overflow-hidden">
                      {(showAllLogs ? detailItem.logs : detailItem.logs.slice(0, 20)).map((log) => (
                        <div key={log.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                          <div className="font-mono text-slate-700 dark:text-slate-200">
                            {log.date} {log.time}
                            {log.note && <span className="font-sans text-slate-400 ml-2">{log.note}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`确认删除 ${log.date} ${log.time} 的清洗记录？`)) return;
                              try {
                                await deleteCareRoutineLog(detailItem.id, log.id);
                                setNowMs(Date.now());
                                onToast('已删除该条记录', 'info');
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : '删除失败', 'error');
                              }
                            }}
                            className="text-slate-400 hover:text-rose-500 p-1"
                            aria-label="删除记录"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                    {detailItem.logs.length > 20 && (
                      <button
                        type="button"
                        onClick={() => setShowAllLogs((v) => !v)}
                        className="w-full py-1.5 text-[11px] font-bold text-slate-500 hover:text-slate-700 dark:text-slate-400"
                      >
                        {showAllLogs ? '收起历史记录' : `展开全部 ${detailItem.logs.length} 条记录`}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
