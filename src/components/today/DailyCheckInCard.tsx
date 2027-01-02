import { useEffect, useState } from 'react';
import { BatteryCharging, Check, Edit3, Smile } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import { DAILY_STATE_QUICK_TAGS, upsertDailyCheckIn } from '../../services/dailyStateService';

interface DailyCheckInCardProps {
  todayStr: string;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const SCORE_LEVELS = [1, 2, 3, 4, 5] as const;

export function DailyCheckInCard({ todayStr, onToast }: DailyCheckInCardProps) {
  const todayRecord = useLiveQuery(() => db.dailyCheckIns.get(todayStr), [todayStr]);

  const [editing, setEditing] = useState(false);
  const [energyScore, setEnergyScore] = useState<number | null>(null);
  const [moodScore, setMoodScore] = useState<number | null>(null);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  // 当日期切换或记录加载后同步本地表单态（切日期时重置展开态，首次自动落库时保持展开态供选标签/微日志）
  useEffect(() => {
    setEditing(false);
  }, [todayStr]);

  useEffect(() => {
    if (todayRecord) {
      setEnergyScore(todayRecord.energyScore);
      setMoodScore(todayRecord.moodScore);
      setSelectedTags(todayRecord.tags ?? []);
      setNote(todayRecord.note ?? '');
    } else {
      setEnergyScore(null);
      setMoodScore(null);
      setSelectedTags([]);
      setNote('');
    }
  }, [todayStr, todayRecord]);

  const persistCheckIn = async (
    nextEnergy: number,
    nextMood: number,
    nextTags: string[],
    nextNote: string,
    options: { collapseAfter?: boolean; silent?: boolean } = {}
  ) => {
    const { collapseAfter = true, silent = false } = options;
    setSaving(true);
    try {
      await upsertDailyCheckIn({
        date: todayStr,
        energyScore: nextEnergy,
        moodScore: nextMood,
        tags: nextTags,
        note: nextNote
      });
      if (collapseAfter) {
        setEditing(false);
      }
      if (!silent) {
        onToast(`今日状态已记录（精力 ${nextEnergy}/5 · 心情 ${nextMood}/5）`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存今日状态失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSelectEnergy = (score: number) => {
    setEnergyScore(score);
    // 首次未打卡选齐两项时：立即静默落库，同时保持展开态让用户顺手点选标签或微日志
    if (!todayRecord && moodScore !== null && !saving) {
      setEditing(true);
      void persistCheckIn(score, moodScore, selectedTags, note, { collapseAfter: false, silent: true });
    }
  };

  const handleSelectMood = (score: number) => {
    setMoodScore(score);
    if (!todayRecord && energyScore !== null && !saving) {
      setEditing(true);
      void persistCheckIn(energyScore, score, selectedTags, note, { collapseAfter: false, silent: true });
    }
  };

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= 4) {
        onToast('最多选择 4 个状态标签', 'info');
        return prev;
      }
      return [...prev, tag];
    });
  };

  // 今日已打卡态且未点「修改」：自动折叠为 1 行紧凑摘要
  if (todayRecord && !editing) {
    return (
      <section className="surface-card rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-1.5 flex-wrap text-xs">
          <span className="font-bold text-slate-800 dark:text-slate-100 shrink-0">今日状态</span>
          <span className="text-slate-300 dark:text-slate-600">·</span>
          <span className="text-emerald-600 dark:text-emerald-400 font-bold tabular-nums">
            精力 {todayRecord.energyScore}/5
          </span>
          <span className="text-slate-300 dark:text-slate-600">·</span>
          <span className="text-blue-600 dark:text-blue-400 font-bold tabular-nums">
            心情 {todayRecord.moodScore}/5
          </span>
          {(todayRecord.tags ?? []).slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-semibold"
            >
              #{tag}
            </span>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-semibold flex items-center gap-1 shrink-0 active:scale-95 transition"
        >
          <Edit3 className="w-3 h-3" />
          修改
        </button>
      </section>
    );
  }

  return (
    <section className="surface-card rounded-[22px] p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h2 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">今日状态微打卡</h2>
          <span className="text-[10px] text-slate-400">
            {energyScore !== null && moodScore !== null
              ? '已自动保存，可顺手选标签/写一句'
              : '选齐两项自动保存'}
          </span>
        </div>
        {todayRecord && (
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="text-[11px] font-semibold text-slate-400 hover:text-slate-600"
          >
            收起
          </button>
        )}
      </div>

      {/* 第 1 行：精力 1–5 */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1 shrink-0 w-14">
          <BatteryCharging className="w-3.5 h-3.5 text-emerald-500" />
          精力
        </span>
        <div className="grid grid-cols-5 gap-1.5 flex-1">
          {SCORE_LEVELS.map((lv) => {
            const active = energyScore === lv;
            return (
              <button
                key={lv}
                type="button"
                disabled={saving}
                onClick={() => handleSelectEnergy(lv)}
                className={`py-1.5 rounded-xl text-xs font-extrabold tabular-nums transition active:scale-95 ${
                  active
                    ? 'bg-emerald-500 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                }`}
              >
                {lv}
              </button>
            );
          })}
        </div>
      </div>

      {/* 第 2 行：心情 1–5 */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1 shrink-0 w-14">
          <Smile className="w-3.5 h-3.5 text-blue-500" />
          心情
        </span>
        <div className="grid grid-cols-5 gap-1.5 flex-1">
          {SCORE_LEVELS.map((lv) => {
            const active = moodScore === lv;
            return (
              <button
                key={lv}
                type="button"
                disabled={saving}
                onClick={() => handleSelectMood(lv)}
                className={`py-1.5 rounded-xl text-xs font-extrabold tabular-nums transition active:scale-95 ${
                  active
                    ? 'bg-blue-500 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-blue-50 dark:hover:bg-blue-950/50'
                }`}
              >
                {lv}
              </button>
            );
          })}
        </div>
      </div>

      {/* 可选状态标签胶囊 */}
      <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
        {DAILY_STATE_QUICK_TAGS.map((tag) => {
          const active = selectedTags.includes(tag);
          return (
            <button
              key={tag}
              type="button"
              onClick={() => toggleTag(tag)}
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold transition ${
                active
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              #{tag}
            </button>
          );
        })}
      </div>

      {/* 单行微日志 + 完成收起按钮（选齐两项评分即可保存标签/微日志并折叠） */}
      <div className="flex items-center gap-2">
        <input
          type="text"
          maxLength={80}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="选填：一句话记录今日状态（限 80 字）"
          className="flex-1 min-w-0 rounded-xl bg-slate-100/80 dark:bg-slate-800/80 px-2.5 py-1.5 text-[11px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none"
        />
        {(todayRecord || (energyScore !== null && moodScore !== null)) && (
          <button
            type="button"
            disabled={saving || energyScore === null || moodScore === null}
            onClick={() => {
              if (energyScore !== null && moodScore !== null) {
                void persistCheckIn(energyScore, moodScore, selectedTags, note, { collapseAfter: true, silent: false });
              }
            }}
            className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-bold flex items-center gap-1 shrink-0 disabled:opacity-40"
          >
            <Check className="w-3 h-3" />
            完成收起
          </button>
        )}
      </div>
    </section>
  );
}
