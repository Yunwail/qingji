import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Coffee,
  Download,
  Edit3,
  HeartPulse,
  ImagePlus,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getAIConfig, getPreferences } from '../../db/database';
import type { SleepConfounder, SleepRecord } from '../../types';
import {
  computeBedtimeCaffeineForSleep,
  computeObjectiveSleepScore,
  computePersonalHrBaseline,
  deleteSleepRecord,
  formatSleepDuration,
  HR_CURVE_META,
  HR_CURVE_ORDER,
  parseHuaweiImage2DualEngine,
  reclassifyAllStoredSleepRecords,
  SLEEP_CONFOUNDER_META,
  SLEEP_CONFOUNDER_ORDER,
  upsertSleepRecord,
  type SleepDraft
} from '../../services/sleepService';
import { resolveCaffeineSettings } from '../../services/drinkService';
import { getLocalDateString } from '../../utils/date';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import {
  buildSciAxisBase,
  buildSciTooltipBase,
  computeDescriptiveStats,
  getSciSemanticColors,
  SCI_FONT_FAMILY
} from '../../utils/sciChartTheme';
import { exportEChartPng, type ExportableEChart } from '../../utils/sciExport';
import { EChartBox } from '../common/EChartBox';

interface SleepTabProps {
  isDark: boolean;
  onOpenAISettings: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const STAGE_COLORS = {
  deep: '#3C5488',
  light: '#4DBBD5',
  rem: '#F39B7F',
  awake: '#EAB308'
};

function MiniReconstructionPreview({ draft }: { draft: SleepDraft }) {
  const segs = draft.stageSegments ?? [];
  const hrPts = draft.hrSeries ?? [];
  if (segs.length === 0 && hrPts.length === 0) return null;

  const maxSegMin = Math.max(
    draft.totalSleepMinutes,
    segs.reduce((m, s) => Math.max(m, s.endMin), 0),
    1
  );
  const minBpm = draft.minHr ?? Math.min(...hrPts.map((p) => p.bpm), 48);
  const maxBpm = draft.maxHr ?? Math.max(...hrPts.map((p) => p.bpm), 78);
  const bpmSpan = Math.max(1, maxBpm - minBpm);

  const stageY = { awake: 8, rem: 20, light: 34, deep: 48 };
  const hrPath = hrPts
    .map((pt, idx) => {
      const x = (pt.offsetMin / maxSegMin) * 300;
      const y = 60 + (1 - (pt.bpm - minBpm) / bpmSpan) * 34;
      return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-2.5 space-y-1">
      <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
        <span>本地像素双轴重建预览（Hypnogram × HR）</span>
        <span>
          {draft.fallAsleepTime} → {draft.wakeUpTime}
        </span>
      </div>
      <svg viewBox="0 0 300 100" className="w-full h-24 overflow-visible">
        {/* 分期色块 */}
        {segs.map((s, idx) => {
          const x = (s.startMin / maxSegMin) * 300;
          const w = Math.max(1.2, ((s.endMin - s.startMin) / maxSegMin) * 300);
          return (
            <rect
              key={idx}
              x={x}
              y={stageY[s.stage] - 4}
              width={w}
              height={8}
              rx={2}
              fill={STAGE_COLORS[s.stage]}
              opacity={0.92}
            />
          );
        })}
        {/* 中间分隔虚线 */}
        <line x1="0" y1="56" x2="300" y2="56" stroke="#94a3b8" strokeOpacity="0.25" strokeDasharray="3 3" />
        {/* 心率重建折线 */}
        {hrPath && <path d={hrPath} fill="none" stroke="#E64B35" strokeWidth="1.8" strokeLinecap="round" />}
      </svg>
    </div>
  );
}

export function SleepTab({ isDark, onOpenAISettings, onToast }: SleepTabProps) {
  const sleepRecords = useLiveQuery(() => db.sleepRecords.orderBy('date').reverse().toArray(), []) ?? [];
  const drinkLogs = useLiveQuery(() => db.drinkLogs.toArray(), []) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);

  const caffeineSettings = useMemo(() => resolveCaffeineSettings(prefs), [prefs]);
  const hrBaseline = useMemo(() => computePersonalHrBaseline(sleepRecords), [sleepRecords]);
  const latestRecord = sleepRecords[0] ?? null;

  const [trendDays, setTrendDays] = useState<14 | 30>(14);
  const [parsingStatus, setParsingStatus] = useState<{ active: boolean; current: number; total: number }>({
    active: false,
    current: 0,
    total: 0
  });
  const [drafts, setDrafts] = useState<SleepDraft[]>([]);
  const [activeDraftIdx, setActiveDraftIdx] = useState(0);
  const [savingDraft, setSavingDraft] = useState(false);
  const [reclassifying, setReclassifying] = useState(false);
  const [showAllRecords, setShowAllRecords] = useState(false);

  // 详情 / 编辑弹窗
  const [detailRecord, setDetailRecord] = useState<SleepRecord | null>(null);
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const trendChartInstRef = useRef<ExportableEChart | null>(null);
  const detailChartInstRef = useRef<ExportableEChart | null>(null);

  const draftSheetOpen = drafts.length > 0;
  const activeDraft = drafts[activeDraftIdx] ?? null;

  useModalBackHandler(
    draftSheetOpen,
    () => {
      setDrafts([]);
      setEditingRecordId(null);
    },
    'sleep_draft_sheet'
  );
  useModalBackHandler(Boolean(detailRecord) && !draftSheetOpen, () => setDetailRecord(null), 'sleep_detail_sheet');

  // 最新一晚关键衍生指标
  const latestMeta = useMemo(() => {
    if (!latestRecord) return null;
    const bedtimeMg = computeBedtimeCaffeineForSleep(latestRecord, drinkLogs, caffeineSettings.halfLifeHours);
    const hrDelta =
      hrBaseline.baselineMinHr !== null && typeof latestRecord.minHr === 'number'
        ? Math.round((latestRecord.minHr - hrBaseline.baselineMinHr) * 10) / 10
        : null;
    return { bedtimeMg, hrDelta };
  }, [latestRecord, drinkLogs, caffeineSettings.halfLifeHours, hrBaseline.baselineMinHr]);

  // 近 N 晚统计（用于 SCI 趋势图与描述统计）
  const recentRecordsAsc = useMemo(() => {
    return [...sleepRecords].slice(0, trendDays).reverse();
  }, [sleepRecords, trendDays]);

  const sleepSummaryStats = useMemo(() => {
    const durHours = recentRecordsAsc.map((r) => Math.round((r.totalSleepMinutes / 60) * 100) / 100);
    const deepPcts = recentRecordsAsc.map((r) => r.deepPct);
    const minHrs = recentRecordsAsc.filter((r) => typeof r.minHr === 'number').map((r) => r.minHr!);
    return {
      dur: computeDescriptiveStats(durHours),
      deep: computeDescriptiveStats(deepPcts),
      minHr: computeDescriptiveStats(minHrs)
    };
  }, [recentRecordsAsc]);

  // 14/30 天 SCI 睡眠结构堆叠柱 + 最低心率双轴图配置
  const trendChartOption = useMemo(() => {
    if (recentRecordsAsc.length === 0) return null;
    const sciColors = getSciSemanticColors(isDark);
    const sciAxis = buildSciAxisBase(isDark);
    const sciTooltip = buildSciTooltipBase(isDark);

    const xLabels = recentRecordsAsc.map((r) => r.date.slice(5));
    const deepHrs = recentRecordsAsc.map((r) => Math.round((r.deepMinutes / 60) * 100) / 100);
    const lightHrs = recentRecordsAsc.map((r) => Math.round((r.lightMinutes / 60) * 100) / 100);
    const remHrs = recentRecordsAsc.map((r) => Math.round((r.remMinutes / 60) * 100) / 100);
    const minHrs = recentRecordsAsc.map((r) => r.minHr ?? null);
    const deepAvgHrs = recentRecordsAsc.map((r) => r.deepSleepAvgHr ?? null);

    const validHrs = [...minHrs, ...deepAvgHrs].filter((v): v is number => v !== null);
    const hrYMin = validHrs.length > 0 ? Math.max(35, Math.floor((Math.min(...validHrs) - 5) / 5) * 5) : 40;
    const hrYMax = validHrs.length > 0 ? Math.ceil((Math.max(...validHrs) + 6) / 5) * 5 : 80;

    return {
      backgroundColor: 'transparent',
      animationDuration: 360,
      tooltip: {
        ...sciTooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' }
      },
      legend: {
        top: 0,
        left: 'center',
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { fontSize: 10, color: sciColors.axisLabel, fontFamily: SCI_FONT_FAMILY }
      },
      grid: { left: 36, right: 36, top: 32, bottom: 26 },
      xAxis: {
        ...sciAxis,
        type: 'category',
        data: xLabels
      },
      yAxis: [
        {
          ...sciAxis,
          type: 'value',
          name: '小时',
          nameTextStyle: { color: sciColors.axisLabel, fontSize: 9, fontFamily: SCI_FONT_FAMILY },
          min: 0,
          max: (val: { max: number }) => Math.max(8, Math.ceil(val.max + 1))
        },
        {
          ...sciAxis,
          type: 'value',
          name: 'bpm',
          nameTextStyle: { color: '#E64B35', fontSize: 9, fontFamily: SCI_FONT_FAMILY },
          min: hrYMin,
          max: hrYMax,
          splitLine: { show: false }
        }
      ],
      series: [
        {
          name: '深睡',
          type: 'bar',
          stack: 'sleep',
          barMaxWidth: 16,
          itemStyle: { color: STAGE_COLORS.deep },
          data: deepHrs
        },
        {
          name: '浅睡',
          type: 'bar',
          stack: 'sleep',
          barMaxWidth: 16,
          itemStyle: { color: STAGE_COLORS.light },
          data: lightHrs
        },
        {
          name: 'REM',
          type: 'bar',
          stack: 'sleep',
          barMaxWidth: 16,
          itemStyle: { color: STAGE_COLORS.rem, borderRadius: [3, 3, 0, 0] },
          data: remHrs
        },
        {
          name: '最低心率',
          type: 'line',
          yAxisIndex: 1,
          smooth: 0.25,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { color: '#E64B35', width: 2 },
          itemStyle: { color: '#E64B35' },
          markLine:
            hrBaseline.baselineMinHr !== null
              ? {
                  silent: true,
                  symbol: 'none',
                  data: [
                    {
                      yAxis: hrBaseline.baselineMinHr,
                      lineStyle: { color: '#E64B35', type: 'dashed', width: 1, opacity: 0.65 },
                      label: {
                        show: true,
                        position: 'insideEndTop',
                        formatter: `基线 ${hrBaseline.baselineMinHr}`,
                        fontSize: 9,
                        color: '#E64B35',
                        fontFamily: SCI_FONT_FAMILY
                      }
                    }
                  ]
                }
              : undefined,
          data: minHrs
        }
      ]
    };
  }, [recentRecordsAsc, isDark, hrBaseline.baselineMinHr]);

  // 单晚详情弹窗的双轴耦合图配置（Hypnogram × Overnight HR）
  const detailChartOption = useMemo(() => {
    if (!detailRecord || !detailRecord.hrSeries || detailRecord.hrSeries.length === 0) return null;
    const sciAxis = buildSciAxisBase(isDark);
    const sciTooltip = buildSciTooltipBase(isDark);
    const pts = detailRecord.hrSeries;
    const labels = pts.map((p) => {
      const dt = new Date(detailRecord.fallAsleepAt + p.offsetMin * 60_000);
      return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
    });
    const values = pts.map((p) => p.bpm);
    const yMin = Math.max(35, Math.floor((Math.min(...values) - 4) / 5) * 5);
    const yMax = Math.ceil((Math.max(...values) + 5) / 5) * 5;

    return {
      backgroundColor: 'transparent',
      animationDuration: 320,
      tooltip: {
        ...sciTooltip,
        trigger: 'axis',
        formatter: (params: Array<{ name: string; value: number }>) => {
          const p = params[0];
          return p ? `${p.name} · <b>${p.value} bpm</b>` : '';
        }
      },
      grid: { left: 36, right: 16, top: 22, bottom: 26 },
      xAxis: {
        ...sciAxis,
        type: 'category',
        data: labels,
        axisLabel: {
          ...sciAxis.axisLabel,
          interval: Math.max(4, Math.floor(labels.length / 5))
        }
      },
      yAxis: {
        ...sciAxis,
        type: 'value',
        min: yMin,
        max: yMax,
        name: 'bpm',
        nameTextStyle: { color: '#E64B35', fontSize: 9, fontFamily: SCI_FONT_FAMILY }
      },
      series: [
        {
          name: '夜间心率',
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          lineStyle: { color: '#E64B35', width: 2 },
          areaStyle: { color: 'rgba(230, 75, 53, 0.10)' },
          data: values,
          markPoint: {
            symbolSize: 34,
            label: { fontSize: 9, fontFamily: SCI_FONT_FAMILY },
            data: [{ type: 'min', name: '谷底', itemStyle: { color: '#00A087' } }]
          },
          markLine:
            typeof detailRecord.deepSleepAvgHr === 'number'
              ? {
                  silent: true,
                  symbol: 'none',
                  data: [
                    {
                      yAxis: detailRecord.deepSleepAvgHr,
                      lineStyle: { color: '#3C5488', type: 'dashed', width: 1.2 },
                      label: {
                        show: true,
                        position: 'insideEndTop',
                        formatter: `深睡均 ${detailRecord.deepSleepAvgHr} bpm`,
                        fontSize: 9,
                        color: '#3C5488',
                        fontFamily: SCI_FONT_FAMILY
                      }
                    }
                  ]
                }
              : undefined
        }
      ]
    };
  }, [detailRecord, isDark]);

  // 批量 / 单张上传华为睡眠图 2（单张异常隔离，避免一张失败阻断整批）
  const handleSelectImages = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setParsingStatus({ active: true, current: 0, total: files.length });

    try {
      const aiConfig = await getAIConfig();
      const parsedDrafts: SleepDraft[] = [];
      const failedNames: string[] = [];

      for (let i = 0; i < files.length; i += 1) {
        setParsingStatus({ active: true, current: i + 1, total: files.length });
        try {
          const draft = await parseHuaweiImage2DualEngine({
            file: files[i],
            aiConfig,
            personalMinHrBaseline: hrBaseline.baselineMinHr ?? undefined
          });
          parsedDrafts.push(draft);
        } catch {
          failedNames.push(files[i].name || `第${i + 1}张`);
        }
      }

      if (parsedDrafts.length > 0) {
        setEditingRecordId(null);
        setDrafts(parsedDrafts);
        setActiveDraftIdx(0);
      }
      if (failedNames.length > 0) {
        const namePreview = failedNames.slice(0, 2).join('、') + (failedNames.length > 2 ? ' 等' : '');
        onToast(
          parsedDrafts.length > 0
            ? `有 ${failedNames.length} 张截图解析失败（${namePreview}），其余已载入`
            : `${failedNames.length} 张截图均解析失败（${namePreview}），请检查图片清晰度`,
          'error'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '睡眠截图解析失败', 'error');
    } finally {
      setParsingStatus({ active: false, current: 0, total: 0 });
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const openManualNew = () => {
    const today = getLocalDateString();
    setEditingRecordId(null);
    setDrafts([
      {
        id: `manual_${Date.now()}`,
        date: today,
        fallAsleepTime: '01:00',
        wakeUpTime: '08:00',
        totalSleepMinutes: 420,
        deepPct: 24,
        lightPct: 58,
        remPct: 18,
        awakeCount: 0,
        deepContinuity: 78,
        sleepScore: 85,
        minHr: 50,
        maxHr: 75,
        minSpo2: 96,
        maxSpo2: 99,
        confounders: [],
        source: 'manual',
        note: '',
        engineStatus: {
          aiOk: false,
          aiMessage: '手动录入模式',
          pixelOk: false,
          pixelConfidence: 'medium',
          pixelNotes: []
        }
      }
    ]);
    setActiveDraftIdx(0);
  };

  const openEditRecord = (rec: SleepRecord) => {
    setDetailRecord(null);
    setEditingRecordId(rec.id);
    setDrafts([
      {
        id: rec.id,
        date: rec.date,
        fallAsleepTime: rec.fallAsleepTime,
        wakeUpTime: rec.wakeUpTime,
        totalSleepMinutes: rec.totalSleepMinutes,
        deepPct: rec.deepPct,
        lightPct: rec.lightPct,
        remPct: rec.remPct,
        awakeCount: rec.awakeCount,
        deepContinuity: rec.deepContinuity,
        sleepScore: rec.sleepScore,
        minHr: rec.minHr,
        maxHr: rec.maxHr,
        avgHr: rec.avgHr,
        first2hAvgHr: rec.first2hAvgHr,
        deepSleepAvgHr: rec.deepSleepAvgHr,
        remAvgHr: rec.remAvgHr,
        hrNadirOffsetMin: rec.hrNadirOffsetMin,
        hrNadirTime: rec.hrNadirTime,
        hrDipLatencyMin: rec.hrDipLatencyMin,
        hrCurveType: rec.hrCurveType,
        hrCurveReason: rec.hrCurveReason,
        minSpo2: rec.minSpo2,
        maxSpo2: rec.maxSpo2,
        breathingQuality: rec.breathingQuality,
        hrSeries: rec.hrSeries,
        stageSegments: rec.stageSegments,
        confounders: rec.confounders ?? [],
        subjectiveFeeling: rec.subjectiveFeeling,
        source: rec.source,
        note: rec.note,
        engineStatus: {
          aiOk: rec.source === 'huawei_img2',
          aiMessage: '编辑已有记录',
          pixelOk: Boolean(rec.hrSeries?.length),
          pixelConfidence: 'high',
          pixelNotes: []
        }
      }
    ]);
    setActiveDraftIdx(0);
  };

  const updateActiveDraft = (patch: Partial<SleepDraft>) => {
    setDrafts((prev) =>
      prev.map((d, idx) => {
        if (idx !== activeDraftIdx) return d;
        const next = { ...d, ...patch };
        // 保持 深睡 + 浅睡 + REM = 100%
        if (patch.deepPct !== undefined || patch.remPct !== undefined) {
          const dp = Math.min(100, Math.max(0, Math.round(next.deepPct)));
          const rp = Math.min(100 - dp, Math.max(0, Math.round(next.remPct)));
          next.deepPct = dp;
          next.remPct = rp;
          next.lightPct = Math.max(0, 100 - dp - rp);
        }
        return next;
      })
    );
  };

  const toggleDraftConfounder = (c: SleepConfounder) => {
    if (!activeDraft) return;
    const exists = activeDraft.confounders.includes(c);
    updateActiveDraft({
      confounders: exists ? activeDraft.confounders.filter((x) => x !== c) : [...activeDraft.confounders, c]
    });
  };

  const saveDraftItem = async (draft: SleepDraft, idOverride?: string) => {
    await upsertSleepRecord({
      id: idOverride,
      date: draft.date,
      fallAsleepTime: draft.fallAsleepTime,
      wakeUpTime: draft.wakeUpTime,
      totalSleepMinutes: draft.totalSleepMinutes,
      deepPct: draft.deepPct,
      lightPct: draft.lightPct,
      remPct: draft.remPct,
      awakeCount: draft.awakeCount,
      deepContinuity: draft.deepContinuity,
      sleepScore:
        draft.sleepScore ??
        computeObjectiveSleepScore({
          totalSleepMinutes: draft.totalSleepMinutes,
          deepPct: draft.deepPct,
          remPct: draft.remPct,
          awakeCount: draft.awakeCount,
          deepContinuity: draft.deepContinuity
        }),
      minHr: draft.minHr,
      maxHr: draft.maxHr,
      avgHr: draft.avgHr,
      first2hAvgHr: draft.first2hAvgHr,
      deepSleepAvgHr: draft.deepSleepAvgHr,
      remAvgHr: draft.remAvgHr,
      hrNadirOffsetMin: draft.hrNadirOffsetMin,
      hrNadirTime: draft.hrNadirTime,
      hrDipLatencyMin: draft.hrDipLatencyMin,
      hrCurveType: draft.hrCurveType,
      hrCurveReason: draft.hrCurveReason,
      minSpo2: draft.minSpo2,
      maxSpo2: draft.maxSpo2,
      breathingQuality: draft.breathingQuality,
      hrSeries: draft.hrSeries,
      stageSegments: draft.stageSegments,
      confounders: draft.confounders,
      subjectiveFeeling: draft.subjectiveFeeling,
      source: draft.source,
      note: draft.note
    });
  };

  const handleConfirmCurrentDraft = async () => {
    if (!activeDraft) return;
    setSavingDraft(true);
    try {
      await saveDraftItem(activeDraft, editingRecordId ?? undefined);
      if (drafts.length <= 1) {
        setDrafts([]);
        setEditingRecordId(null);
        onToast(`${activeDraft.date} 睡眠记录已保存`, 'success');
      } else {
        const remaining = drafts.filter((_, idx) => idx !== activeDraftIdx);
        setDrafts(remaining);
        setActiveDraftIdx(Math.min(activeDraftIdx, remaining.length - 1));
        onToast(`已保存 ${activeDraft.date}，剩余 ${remaining.length} 条待确认`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleConfirmAllDrafts = async () => {
    setSavingDraft(true);
    try {
      for (const d of drafts) {
        await saveDraftItem(d);
      }
      const count = drafts.length;
      setDrafts([]);
      setEditingRecordId(null);
      onToast(`已批量保存 ${count} 晚睡眠记录`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '批量保存失败', 'error');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleDeleteRecord = async (rec: SleepRecord) => {
    if (!window.confirm(`确认删除 ${rec.date} 的睡眠记录？`)) return;
    await deleteSleepRecord(rec.id);
    setDetailRecord(null);
    onToast('睡眠记录已删除', 'info');
  };

  return (
    <div className="px-4 pt-2 pb-28 space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => void handleSelectImages(e.target.files)}
      />

      {/* 顶部核心操作区：上传华为图2 + 手动补录 */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          disabled={parsingStatus.active}
          onClick={() => fileInputRef.current?.click()}
          className="col-span-2 py-3 px-4 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-2 active:scale-[0.98] transition disabled:opacity-60"
        >
          {parsingStatus.active ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>
                双引擎解析中 ({parsingStatus.current}/{parsingStatus.total})
              </span>
            </>
          ) : (
            <>
              <ImagePlus className="w-4 h-4" />
              <span>上传华为睡眠图 2（支持多选）</span>
            </>
          )}
        </button>
        <button
          type="button"
          onClick={openManualNew}
          className="py-3 px-3 rounded-2xl surface-card text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center justify-center gap-1 active:scale-[0.98] transition"
        >
          <Plus className="w-4 h-4 text-emerald-500" />
          <span>手动录入</span>
        </button>
      </div>

      {/* 最新一晚睡眠 & 心率恢复总览卡 */}
      {latestRecord ? (
        <div className="hero-minimal rounded-[22px] p-4 space-y-3.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                <Moon className="w-3.5 h-3.5 text-[#3C5488] dark:text-[#6E88C4]" />
                <span>最近记录 · {latestRecord.date}</span>
                <span className="font-mono">
                  ({latestRecord.fallAsleepTime} → {latestRecord.wakeUpTime})
                </span>
              </div>
              <div className="flex items-baseline gap-2.5 mt-1">
                <span className="text-[30px] leading-tight font-extrabold text-slate-900 dark:text-white tabular-nums">
                  {formatSleepDuration(latestRecord.totalSleepMinutes)}
                </span>
                {typeof latestRecord.sleepScore === 'number' && (
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold tabular-nums">
                    {latestRecord.sleepScore} 分
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDetailRecord(latestRecord)}
              className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40"
            >
              详情与曲线
            </button>
          </div>

          {/* 深睡 / 浅睡 / REM 比例堆叠条 */}
          <div className="space-y-1.5">
            <div className="h-2.5 rounded-full overflow-hidden flex bg-slate-100 dark:bg-slate-800">
              <div style={{ width: `${latestRecord.deepPct}%`, backgroundColor: STAGE_COLORS.deep }} />
              <div style={{ width: `${latestRecord.lightPct}%`, backgroundColor: STAGE_COLORS.light }} />
              <div style={{ width: `${latestRecord.remPct}%`, backgroundColor: STAGE_COLORS.rem }} />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              <span className="flex items-center gap-1">
                <i className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: STAGE_COLORS.deep }} />
                深睡 {latestRecord.deepPct}%
              </span>
              <span className="flex items-center gap-1">
                <i className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: STAGE_COLORS.light }} />
                浅睡 {latestRecord.lightPct}%
              </span>
              <span className="flex items-center gap-1">
                <i className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: STAGE_COLORS.rem }} />
                REM {latestRecord.remPct}%
              </span>
              <span>清醒 {latestRecord.awakeCount} 次</span>
            </div>
          </div>

          {/* 夜间心率恢复 & 血氧 & 睡前咖啡因三格快览 */}
          <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5">
              <div className="text-[10px] text-slate-400 flex items-center gap-1">
                <HeartPulse className="w-3 h-3 text-[#E64B35]" />
                最低 / 深睡 HR
              </div>
              <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                {latestRecord.minHr ?? '--'}
                <span className="text-[10px] font-normal text-slate-400">
                  {latestRecord.deepSleepAvgHr ? ` / ${latestRecord.deepSleepAvgHr}` : ' bpm'}
                </span>
              </div>
              {latestMeta?.hrDelta !== null && latestMeta?.hrDelta !== undefined && (
                <div
                  className={`text-[10px] font-mono mt-0.5 ${
                    latestMeta.hrDelta >= 4 ? 'text-[#E64B35] font-bold' : 'text-slate-400'
                  }`}
                >
                  较基线 {latestMeta.hrDelta > 0 ? `+${latestMeta.hrDelta}` : latestMeta.hrDelta}
                </div>
              )}
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5">
              <div className="text-[10px] text-slate-400 flex items-center gap-1">
                <Activity className="w-3 h-3 text-[#00A087]" />
                夜间血氧
              </div>
              <div
                className={`text-sm font-extrabold mt-0.5 tabular-nums ${
                  latestRecord.minSpo2 && latestRecord.minSpo2 < 95
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-900 dark:text-white'
                }`}
              >
                {latestRecord.minSpo2 && latestRecord.maxSpo2
                  ? `${latestRecord.minSpo2}-${latestRecord.maxSpo2}%`
                  : '--'}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                {latestRecord.minSpo2 && latestRecord.minSpo2 < 95 ? '最低 <95% 留意' : '血氧平稳'}
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2.5">
              <div className="text-[10px] text-slate-400 flex items-center gap-1">
                <Coffee className="w-3 h-3 text-[#7E6148]" />
                入睡残余咖啡因
              </div>
              <div
                className={`text-sm font-extrabold mt-0.5 tabular-nums ${
                  (latestMeta?.bedtimeMg ?? 0) > caffeineSettings.sleepThresholdMg
                    ? 'text-[#E64B35]'
                    : 'text-[#00A087] dark:text-[#19B89D]'
                }`}
              >
                {latestMeta ? `${Math.round(latestMeta.bedtimeMg)} mg` : '--'}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">按实际入睡时刻算</div>
            </div>
          </div>

          {/* 夜间心率恢复曲线生理分型条 */}
          {latestRecord.hrCurveType && (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2 flex items-start gap-2">
              <span
                className="w-2 h-2 rounded-full mt-1.5 shrink-0"
                style={{ backgroundColor: HR_CURVE_META[latestRecord.hrCurveType].color }}
              />
              <div className="text-[11px] leading-relaxed">
                <span className="font-bold text-slate-800 dark:text-slate-100">
                  {HR_CURVE_META[latestRecord.hrCurveType].label}
                </span>
                {latestRecord.hrNadirTime && (
                  <span className="text-slate-400 font-mono ml-1.5">
                    (谷底 {latestRecord.hrNadirTime}
                    {latestRecord.hrDipLatencyMin !== undefined ? ` · 降温 ${latestRecord.hrDipLatencyMin}m` : ''})
                  </span>
                )}
                <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                  {HR_CURVE_META[latestRecord.hrCurveType].summary}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="hero-minimal rounded-[22px] p-5 space-y-3 text-center">
          <div className="w-11 h-11 rounded-2xl bg-[#3C5488]/10 text-[#3C5488] dark:text-[#6E88C4] mx-auto flex items-center justify-center">
            <Moon className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-extrabold text-slate-900 dark:text-white">单张华为睡眠图 2 · 双引擎自动解析</div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              打开华为运动健康 → 睡眠 → 点击「查看睡眠期间健康数据」截图上传。轻记将并行调用{' '}
              <strong className="text-slate-700 dark:text-slate-200">AI 识字 + 本地像素扫描</strong>，自动还原深睡/浅睡/REM 比例、清醒次数与整晚心率恢复曲线。
            </p>
          </div>
          <div className="text-[11px] text-slate-400 flex items-center justify-center gap-2 pt-1">
            <span>支持一次多选历史截图批量建档</span>
            <span>·</span>
            <button type="button" onClick={onOpenAISettings} className="text-emerald-600 dark:text-emerald-400 font-bold">
              检查视觉 AI 配置
            </button>
          </div>
        </div>
      )}

      {/* SCI 双轴睡眠趋势图（14 / 30 天） */}
      {recentRecordsAsc.length > 0 && (
        <div className="surface-card rounded-[22px] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                Figure S1 · 睡眠结构与夜间最低心率趋势
              </div>
              <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                时长 {sleepSummaryStats.dur.mean.toFixed(1)}±{sleepSummaryStats.dur.sd.toFixed(1)}h · 深睡{' '}
                {sleepSummaryStats.deep.mean.toFixed(0)}±{sleepSummaryStats.deep.sd.toFixed(0)}%
                {hrBaseline.baselineMinHr !== null ? ` · 静息基线 ${hrBaseline.baselineMinHr} bpm` : ''}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 text-[10px] font-bold">
                {([14, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setTrendDays(d)}
                    className={`px-2 py-0.5 rounded-md transition ${
                      trendDays === d
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-400'
                    }`}
                  >
                    {d}天
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (trendChartInstRef.current) {
                    exportEChartPng(trendChartInstRef.current, `轻记_睡眠与心率趋势_${trendDays}d.png`);
                    onToast('已导出 3x 高清白底科研图', 'success');
                  }
                }}
                className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-800"
                aria-label="导出高清PNG"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <EChartBox
            option={trendChartOption}
            isDark={isDark}
            className="w-full h-56"
            onChartReady={(inst) => {
              trendChartInstRef.current = inst;
            }}
          />
        </div>
      )}

      {/* SCI Booktabs 三线表：历史睡眠档案 */}
      {sleepRecords.length > 0 && (
        <div className="surface-card rounded-[22px] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-extrabold text-slate-900 dark:text-white">
              Table S1 · 睡眠与夜间心率档案（共 {sleepRecords.length} 晚）
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {sleepRecords.some((r) => (r.hrSeries?.length ?? 0) >= 8) && (
                <button
                  type="button"
                  disabled={reclassifying}
                  onClick={async () => {
                    if (reclassifying) return;
                    setReclassifying(true);
                    try {
                      const res = await reclassifyAllStoredSleepRecords();
                      onToast(
                        res.updated > 0
                          ? `已重算 ${res.checked} 晚心率曲线，更新 ${res.updated} 晚分型`
                          : `已核验 ${res.checked} 晚心率曲线，分型均为最新`,
                        'success'
                      );
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : '重算心率分型失败', 'error');
                    } finally {
                      setReclassifying(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300 active:scale-95 transition disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${reclassifying ? 'animate-spin' : ''}`} />
                  {reclassifying ? '重算中...' : '重算分型'}
                </button>
              )}
              <span className="text-[10px] text-slate-400">点行看曲线</span>
            </div>
          </div>
          <div className="overflow-x-auto -mx-1 px-1">
            <table className="sci-table w-full text-[11px] font-mono tabular-nums">
              <thead>
                <tr className="text-[10px] text-slate-500 dark:text-slate-400">
                  <th className="py-2 text-left font-bold">日期</th>
                  <th className="py-2 text-right font-bold">时长</th>
                  <th className="py-2 text-right font-bold">深睡</th>
                  <th className="py-2 text-right font-bold">醒</th>
                  <th className="py-2 text-right font-bold">最低HR</th>
                  <th className="py-2 text-right font-bold">心率型</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {(showAllRecords ? sleepRecords : sleepRecords.slice(0, 30)).map((rec) => {
                  const curveInfo = rec.hrCurveType ? HR_CURVE_META[rec.hrCurveType] : null;
                  const shortCurve = curveInfo?.shortLabel ?? '--';
                  return (
                    <tr
                      key={rec.id}
                      onClick={() => setDetailRecord(rec)}
                      className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 transition"
                    >
                      <td className="py-2 text-left font-semibold text-slate-800 dark:text-slate-100">
                        {rec.date.slice(5)}
                        {rec.confounders && rec.confounders.length > 0 && (
                          <span className="ml-1 text-[9px] text-amber-500" title="含干扰因子">
                            ●
                          </span>
                        )}
                      </td>
                      <td className="py-2 text-right">{formatSleepDuration(rec.totalSleepMinutes)}</td>
                      <td className="py-2 text-right">{rec.deepPct}%</td>
                      <td className="py-2 text-right">{rec.awakeCount}</td>
                      <td className="py-2 text-right font-semibold">{rec.minHr ?? '--'}</td>
                      <td className="py-2 text-right">
                        <span
                          className="font-sans font-bold text-[10px]"
                          style={{ color: curveInfo?.color ?? '#94a3b8' }}
                        >
                          {shortCurve}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {sleepRecords.length > 30 && (
            <button
              type="button"
              onClick={() => setShowAllRecords((v) => !v)}
              className="w-full py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-[11px] font-bold text-slate-500 hover:text-slate-700 dark:text-slate-400"
            >
              {showAllRecords ? '收起历史档案（仅展示最近 30 晚）' : `展开全部 ${sleepRecords.length} 晚睡眠档案`}
            </button>
          )}
        </div>
      )}

      {/* ==================== 双引擎解析确认 / 编辑弹窗 ==================== */}
      {draftSheetOpen && activeDraft && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center">
          <div className="w-full max-w-lg max-h-[92vh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden shadow-2xl">
            {/* 头部 */}
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div>
                <div className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-emerald-500" />
                  <span>
                    {editingRecordId
                      ? '编辑睡眠记录'
                      : drafts.length > 1
                        ? `确认解析结果 (${activeDraftIdx + 1}/${drafts.length})`
                        : '确认华为图 2 解析结果'}
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">{activeDraft.engineStatus.aiMessage}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDrafts([]);
                  setEditingRecordId(null);
                }}
                className="p-1.5 rounded-xl text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 多图切换标签栏 */}
            {drafts.length > 1 && (
              <div className="px-4 py-2 bg-slate-50 dark:bg-slate-800/60 flex items-center gap-1.5 overflow-x-auto">
                {drafts.map((d, idx) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setActiveDraftIdx(idx)}
                    className={`px-2.5 py-1 rounded-xl text-xs font-bold shrink-0 transition ${
                      idx === activeDraftIdx
                        ? 'bg-emerald-500 text-white'
                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {d.date.slice(5)} · {formatSleepDuration(d.totalSleepMinutes)}
                  </button>
                ))}
              </div>
            )}

            {/* 主体表单 */}
            <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3.5">
              {/* 引擎状态与原图缩略图 */}
              {activeDraft.previewDataUrl && (
                <div className="flex items-start gap-3">
                  <img
                    src={activeDraft.previewDataUrl}
                    alt="华为睡眠图2预览"
                    className="w-16 h-28 object-cover rounded-xl border border-slate-200 dark:border-slate-700 shrink-0"
                  />
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold flex items-center gap-1 ${
                          activeDraft.engineStatus.aiOk
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {activeDraft.engineStatus.aiOk ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <AlertTriangle className="w-3 h-3" />
                        )}
                        {activeDraft.engineStatus.aiOk ? 'AI 读字成功' : 'AI 未命中（可手动微调）'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold flex items-center gap-1 ${
                          activeDraft.engineStatus.pixelOk
                            ? 'bg-[#3C5488]/10 text-[#3C5488] dark:text-[#6E88C4]'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                        }`}
                      >
                        像素引擎：{activeDraft.engineStatus.pixelOk ? activeDraft.engineStatus.pixelConfidence : '未命中'}
                      </span>
                    </div>
                    {activeDraft.hrCurveType && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-300">
                        心率曲线判型：
                        <strong style={{ color: HR_CURVE_META[activeDraft.hrCurveType].color }}>
                          {HR_CURVE_META[activeDraft.hrCurveType].label}
                        </strong>
                      </div>
                    )}
                    {activeDraft.deepSleepAvgHr && (
                      <div className="text-[10px] font-mono text-slate-400">
                        深睡均HR {activeDraft.deepSleepAvgHr} · 前2h均HR {activeDraft.first2hAvgHr ?? '--'} · 谷底{' '}
                        {activeDraft.hrNadirTime ?? '--'}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 本地像素双轴重建预览 */}
              <MiniReconstructionPreview draft={activeDraft} />

              {/* 日期 + 入睡/醒来 + 总时长 */}
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 font-medium">醒来所属日期</span>
                  <input
                    type="date"
                    value={activeDraft.date}
                    onChange={(e) => updateActiveDraft({ date: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                  />
                </label>
                <div className="space-y-1">
                  <span className="text-[11px] text-slate-400 font-medium">夜间睡眠时长</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="flex items-center bg-slate-50 dark:bg-slate-800 rounded-xl px-2">
                      <input
                        type="number"
                        min={0}
                        max={20}
                        value={Math.floor(activeDraft.totalSleepMinutes / 60)}
                        onChange={(e) => {
                          const h = Math.max(0, Math.min(20, Number(e.target.value) || 0));
                          const m = activeDraft.totalSleepMinutes % 60;
                          updateActiveDraft({ totalSleepMinutes: h * 60 + m });
                        }}
                        className="w-full py-2 bg-transparent font-bold text-slate-900 dark:text-white outline-none"
                      />
                      <span className="text-[10px] text-slate-400 shrink-0">时</span>
                    </div>
                    <div className="flex items-center bg-slate-50 dark:bg-slate-800 rounded-xl px-2">
                      <input
                        type="number"
                        min={0}
                        max={59}
                        value={activeDraft.totalSleepMinutes % 60}
                        onChange={(e) => {
                          const h = Math.floor(activeDraft.totalSleepMinutes / 60);
                          const m = Math.max(0, Math.min(59, Number(e.target.value) || 0));
                          updateActiveDraft({ totalSleepMinutes: h * 60 + m });
                        }}
                        className="w-full py-2 bg-transparent font-bold text-slate-900 dark:text-white outline-none"
                      />
                      <span className="text-[10px] text-slate-400 shrink-0">分</span>
                    </div>
                  </div>
                </div>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 font-medium">入睡时刻</span>
                  <input
                    type="time"
                    value={activeDraft.fallAsleepTime}
                    onChange={(e) => updateActiveDraft({ fallAsleepTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 font-medium">醒来时刻</span>
                  <input
                    type="time"
                    value={activeDraft.wakeUpTime}
                    onChange={(e) => updateActiveDraft({ wakeUpTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                  />
                </label>
              </div>

              {/* 睡眠分期比例 + 清醒次数 + 深睡连续性 */}
              <div className="grid grid-cols-4 gap-2 text-xs">
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">深睡 %</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={activeDraft.deepPct}
                    onChange={(e) => updateActiveDraft({ deepPct: Number(e.target.value) || 0 })}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">REM %</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={activeDraft.remPct}
                    onChange={(e) => updateActiveDraft({ remPct: Number(e.target.value) || 0 })}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
                <div className="space-y-1">
                  <span className="text-[10px] text-slate-400">浅睡 %</span>
                  <div className="px-2.5 py-2 rounded-xl bg-slate-100/70 dark:bg-slate-800/50 font-bold text-slate-500">
                    {activeDraft.lightPct}
                  </div>
                </div>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">清醒次数</span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={activeDraft.awakeCount}
                    onChange={(e) => updateActiveDraft({ awakeCount: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
              </div>

              {/* 心率 + 血氧 + 连续性/评分 */}
              <div className="grid grid-cols-4 gap-2 text-xs">
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">最低 HR</span>
                  <input
                    type="number"
                    value={activeDraft.minHr ?? ''}
                    placeholder="49"
                    onChange={(e) =>
                      updateActiveDraft({ minHr: e.target.value ? Number(e.target.value) : undefined })
                    }
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">最高 HR</span>
                  <input
                    type="number"
                    value={activeDraft.maxHr ?? ''}
                    placeholder="79"
                    onChange={(e) =>
                      updateActiveDraft({ maxHr: e.target.value ? Number(e.target.value) : undefined })
                    }
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">最低血氧%</span>
                  <input
                    type="number"
                    value={activeDraft.minSpo2 ?? ''}
                    placeholder="96"
                    onChange={(e) =>
                      updateActiveDraft({ minSpo2: e.target.value ? Number(e.target.value) : undefined })
                    }
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">最高血氧%</span>
                  <input
                    type="number"
                    value={activeDraft.maxSpo2 ?? ''}
                    placeholder="99"
                    onChange={(e) =>
                      updateActiveDraft({ maxSpo2: e.target.value ? Number(e.target.value) : undefined })
                    }
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">深睡连续性</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={activeDraft.deepContinuity ?? ''}
                    onChange={(e) =>
                      updateActiveDraft({ deepContinuity: e.target.value ? Number(e.target.value) : undefined })
                    }
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">睡眠评分</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={activeDraft.sleepScore ?? ''}
                    onChange={(e) =>
                      updateActiveDraft({ sleepScore: e.target.value ? Number(e.target.value) : undefined })
                    }
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 font-bold text-slate-900 dark:text-white"
                  />
                </label>
              </div>

              {/* 夜间心率恢复曲线 5 型判定依据 + 快捷切换胶囊 */}
              <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                    夜间心率恢复曲线（5 型）
                  </span>
                  {activeDraft.hrCurveType && (
                    <span
                      className="text-[10px] font-extrabold"
                      style={{ color: HR_CURVE_META[activeDraft.hrCurveType].color }}
                    >
                      {HR_CURVE_META[activeDraft.hrCurveType].label}
                    </span>
                  )}
                </div>
                {activeDraft.hrCurveReason && (
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    判定依据：{activeDraft.hrCurveReason}
                  </div>
                )}
                {activeDraft.hrCurveMismatchHint && (
                  <div className="text-[10px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200/70 dark:border-amber-800/60 px-2.5 py-1.5 rounded-xl leading-relaxed">
                    {activeDraft.hrCurveMismatchHint}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {HR_CURVE_ORDER.map((curveKey) => {
                    const meta = HR_CURVE_META[curveKey];
                    const active = (activeDraft.hrCurveType ?? 'hammock') === curveKey;
                    return (
                      <button
                        key={curveKey}
                        type="button"
                        onClick={() =>
                          updateActiveDraft({
                            hrCurveType: curveKey,
                            hrCurveReason: '用户手动确认心率恢复曲线分型',
                            hrCurveMismatchHint: undefined
                          })
                        }
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border transition ${
                          active
                            ? 'text-white border-transparent shadow-sm'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                        style={active ? { backgroundColor: meta.color } : undefined}
                      >
                        {meta.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 干扰因子勾选（供二期咖啡因耐受实验剔除混杂样本） */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  当晚干扰因子（可选，用于咖啡因耐受研究控制变量）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SLEEP_CONFOUNDER_ORDER.map((c) => {
                    const active = activeDraft.confounders.includes(c);
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => toggleDraftConfounder(c)}
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-semibold transition ${
                          active
                            ? 'bg-amber-500 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {SLEEP_CONFOUNDER_META[c].label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-[11px] text-slate-400">备注（选填）</span>
                <input
                  type="text"
                  value={activeDraft.note}
                  placeholder="例如：下午4点喝了冰美式、睡前看论文..."
                  onChange={(e) => updateActiveDraft({ note: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </label>
            </div>

            {/* 底部提交栏 */}
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 safe-pb">
              {drafts.length > 1 && (
                <button
                  type="button"
                  disabled={savingDraft}
                  onClick={() => void handleConfirmAllDrafts()}
                  className="px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold shrink-0"
                >
                  全部保存 ({drafts.length})
                </button>
              )}
              <button
                type="button"
                disabled={savingDraft}
                onClick={() => void handleConfirmCurrentDraft()}
                className="flex-1 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                <span>{savingDraft ? '保存中...' : '确认入库'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== 单晚睡眠 & 心率曲线详情弹窗 ==================== */}
      {detailRecord && (
        <div
          onClick={() => setDetailRecord(null)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[88vh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {detailRecord.date} · {formatSleepDuration(detailRecord.totalSleepMinutes, false)}
                </div>
                <div className="text-[11px] font-mono text-slate-400">
                  {detailRecord.fallAsleepTime} → {detailRecord.wakeUpTime} · 评分 {detailRecord.sleepScore ?? '--'}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => openEditRecord(detailRecord)}
                  className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="编辑"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteRecord(detailRecord)}
                  className="p-2 rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  aria-label="删除"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setDetailRecord(null)}
                  className="p-2 rounded-xl text-slate-400"
                  aria-label="关闭"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3.5 safe-pb">
              {/* 指标卡片 */}
              <div className="grid grid-cols-4 gap-2 text-center">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                  <div className="text-[10px] text-slate-400">深睡</div>
                  <div className="text-xs font-extrabold text-[#3C5488] dark:text-[#6E88C4] mt-0.5">
                    {detailRecord.deepPct}%
                  </div>
                  <div className="text-[10px] font-mono text-slate-400">{detailRecord.deepMinutes}m</div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                  <div className="text-[10px] text-slate-400">浅睡</div>
                  <div className="text-xs font-extrabold text-[#00A087] mt-0.5">{detailRecord.lightPct}%</div>
                  <div className="text-[10px] font-mono text-slate-400">{detailRecord.lightMinutes}m</div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                  <div className="text-[10px] text-slate-400">REM</div>
                  <div className="text-xs font-extrabold text-[#E64B35] mt-0.5">{detailRecord.remPct}%</div>
                  <div className="text-[10px] font-mono text-slate-400">{detailRecord.remMinutes}m</div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 p-2">
                  <div className="text-[10px] text-slate-400">清醒 / 连续</div>
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white mt-0.5">
                    {detailRecord.awakeCount} 次
                  </div>
                  <div className="text-[10px] font-mono text-slate-400">
                    连续 {detailRecord.deepContinuity ?? '--'}
                  </div>
                </div>
              </div>

              {/* 重建的整晚心率恢复曲线 */}
              {detailRecord.hrSeries && detailRecord.hrSeries.length > 0 && (
                <div className="surface-card rounded-2xl p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-800 dark:text-slate-100">夜间心率恢复曲线（像素重建）</span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {detailRecord.minHr}–{detailRecord.maxHr} bpm · 均 {detailRecord.avgHr ?? '--'}
                    </span>
                  </div>
                  <EChartBox
                    option={detailChartOption}
                    isDark={isDark}
                    className="w-full h-44"
                    onChartReady={(inst) => {
                      detailChartInstRef.current = inst;
                    }}
                  />
                  <div className="grid grid-cols-3 gap-2 text-center text-[10px] font-mono pt-1 border-t border-slate-100 dark:border-slate-800">
                    <div>
                      <div className="text-slate-400">前 2h 均 HR</div>
                      <div className="font-bold text-slate-800 dark:text-slate-100">
                        {detailRecord.first2hAvgHr ?? '--'} bpm
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">深睡均 HR</div>
                      <div className="font-bold text-[#3C5488] dark:text-[#6E88C4]">
                        {detailRecord.deepSleepAvgHr ?? '--'} bpm
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400">谷底时刻</div>
                      <div className="font-bold text-[#00A087]">{detailRecord.hrNadirTime ?? '--'}</div>
                    </div>
                  </div>
                </div>
              )}

              {/* 生理分型解读 + 干扰因子 + 备注 */}
              {detailRecord.hrCurveType && (
                <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 p-3 text-xs space-y-1">
                  <div className="font-extrabold" style={{ color: HR_CURVE_META[detailRecord.hrCurveType].color }}>
                    {HR_CURVE_META[detailRecord.hrCurveType].label}
                  </div>
                  {detailRecord.hrCurveReason && (
                    <div className="text-[11px] font-medium text-slate-700 dark:text-slate-200">
                      形态依据：{detailRecord.hrCurveReason}
                    </div>
                  )}
                  <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                    {HR_CURVE_META[detailRecord.hrCurveType].summary}
                  </p>
                </div>
              )}

              {detailRecord.confounders && detailRecord.confounders.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {detailRecord.confounders.map((c) => (
                    <span
                      key={c}
                      className="px-2.5 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-[11px] font-semibold"
                    >
                      干扰因子：{SLEEP_CONFOUNDER_META[c].label}
                    </span>
                  ))}
                </div>
              )}

              {detailRecord.note && (
                <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3">
                  备注：{detailRecord.note}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
