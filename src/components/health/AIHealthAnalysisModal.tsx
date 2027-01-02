import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, HeartPulse, Loader2, Send, Sparkles, Trash2, User, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getAIConfig, getDrinkResistLogs, getPreferences } from '../../db/database';
import type { AIConfig } from '../../types';
import type { AnalysisChatMessage } from '../../services/aiAnalysisService';
import {
  askOnlineAIHealthAnalyst,
  buildHealthContextSummary,
  generateLocalHealthAnalysis
} from '../../services/aiHealthAnalysisService';
import { generateId } from '../../services/ledgerService';
import { formatSleepDuration } from '../../services/sleepService';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface AIHealthAnalysisModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAISettings: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const HEALTH_QUICK_QUESTIONS = [
  '☕ 结合我的睡眠与夜间心率，分析咖啡因耐受度与最晚饮用时间',
  '🌙 诊断我最近的睡眠结构与夜间心率恢复曲线，有什么隐性问题？',
  '💊 评估我目前的维生素/补剂依从率、余量与服用时段是否合理',
  '🧪 帮我设计一个下周的 N-of-1 咖啡因与作息优化对照实验'
];

/** 安全渲染含 **加粗** 的回复文本 */
function renderFormattedContent(text: string) {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-bold text-slate-900 dark:text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function AIHealthAnalysisModal({
  isOpen,
  onClose,
  onOpenAISettings,
  onToast
}: AIHealthAnalysisModalProps) {
  useModalBackHandler(isOpen, onClose, 'ai_health_analysis');

  const drinkLogs = useLiveQuery(() => db.drinkLogs.toArray(), []) ?? [];
  const drinkResistLogs = useLiveQuery(() => getDrinkResistLogs(), []) ?? [];
  const sleepRecords = useLiveQuery(() => db.sleepRecords.toArray(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const dailyCheckIns = useLiveQuery(() => db.dailyCheckIns.orderBy('date').toArray(), []) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);

  const [aiConfig, setAiConfig] = useState<AIConfig | null>(null);
  const [messages, setMessages] = useState<AnalysisChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sessionGenRef = useRef(0);

  const abortOngoingRequest = () => {
    sessionGenRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setLoading(false);
  };

  useEffect(() => {
    if (!isOpen) {
      abortOngoingRequest();
      return;
    }
    void getAIConfig().then(setAiConfig);
  }, [isOpen]);

  useEffect(() => {
    return () => {
      abortOngoingRequest();
    };
  }, []);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const snapshotInput = useMemo(
    () => ({
      drinkLogs,
      drinkResistLogs,
      sleepRecords,
      consumables,
      dailyCheckIns,
      prefs
    }),
    [drinkLogs, drinkResistLogs, sleepRecords, consumables, dailyCheckIns, prefs]
  );

  const snapshot = useMemo(() => buildHealthContextSummary(snapshotInput), [snapshotInput]);

  if (!isOpen) return null;

  const hasApiKey = Boolean(aiConfig?.apiKey?.trim());
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  const handleSend = async (questionText?: string) => {
    const q = (questionText ?? input).trim();
    if (!q || loading) return;

    const userMsg: AnalysisChatMessage = {
      id: generateId('hmsg'),
      role: 'user',
      content: q,
      createdAt: Date.now()
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!questionText) setInput('');

    if (!hasApiKey || !isOnline || !aiConfig) {
      const localReply = generateLocalHealthAnalysis(snapshotInput, q);
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('hmsg'),
          role: 'assistant',
          content: localReply,
          createdAt: Date.now()
        }
      ]);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const myGen = sessionGenRef.current;
    setLoading(true);
    try {
      const reply = await askOnlineAIHealthAnalyst({
        config: aiConfig,
        contextText: snapshot.contextText,
        history: messages,
        question: q,
        signal: controller.signal
      });
      if (myGen !== sessionGenRef.current || controller.signal.aborted) return;
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('hmsg'),
          role: 'assistant',
          content: reply,
          createdAt: Date.now()
        }
      ]);
    } catch (err) {
      if (myGen !== sessionGenRef.current || controller.signal.aborted) return;
      const errMsg = err instanceof Error ? err.message : 'AI 健康分析请求失败';
      onToast(errMsg, 'error');
      const fallback = generateLocalHealthAnalysis(snapshotInput, q);
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('hmsg'),
          role: 'assistant',
          content: `⚠️ 在线 AI 暂时不可用（${errMsg}），已自动切换本地健康数据诊断：\n\n${fallback}`,
          createdAt: Date.now()
        }
      ]);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (myGen === sessionGenRef.current) {
        setLoading(false);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col">
      {/* 顶部栏（独立于 AI 财务分析的健康科研视觉） */}
      <header className="px-4 py-3 safe-pt bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button type="button" onClick={onClose} className="p-2 -ml-2 text-slate-500">
            <X className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <div className="font-extrabold text-base flex items-center gap-1.5 text-slate-900 dark:text-white">
              <HeartPulse className="w-4 h-4 text-[#00A087]" />
              <span>AI 健康分析</span>
              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md bg-[#00A087]/10 text-[#00A087] dark:text-[#19B89D]">
                N-of-1
              </span>
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {hasApiKey && isOnline
                ? `${aiConfig?.model} · 仅传入健康数据（不含财务账单）`
                : '本地离线诊断模式 · 仅基于健康数据'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (!window.confirm('确认清空当前健康分析对话？')) return;
                abortOngoingRequest();
                setMessages([]);
              }}
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500"
              aria-label="清空对话"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenAISettings();
            }}
            className="text-xs font-bold text-[#00A087] dark:text-[#19B89D] px-2.5 py-1.5 rounded-xl bg-[#00A087]/10"
          >
            AI配置
          </button>
        </div>
      </header>

      {/* 当前健康上下文速览条 */}
      <div className="px-4 py-2 bg-white/80 dark:bg-slate-900/80 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] font-mono overflow-x-auto no-scrollbar">
        <span className="shrink-0 text-slate-500">
          睡眠 <strong className="text-slate-800 dark:text-slate-100">{snapshot.metrics.sleepCount}晚</strong>
          {snapshot.metrics.avgSleepMinutes14d !== null
            ? ` (均${formatSleepDuration(snapshot.metrics.avgSleepMinutes14d)})`
            : ''}
        </span>
        <span className="shrink-0 text-slate-500">
          咖啡因 <strong className="text-[#3C5488] dark:text-[#6E88C4]">均{snapshot.metrics.dailyAvgCaffeineMg30d}mg</strong>
          {' · '}C_tol {snapshot.metrics.estimatedToleranceMg}mg
        </span>
        <span className="shrink-0 text-slate-500">
          补剂{' '}
          <strong className="text-[#00A087] dark:text-[#19B89D]">
            {snapshot.metrics.adherence30d !== null ? `${snapshot.metrics.adherence30d}%` : `${snapshot.metrics.dailySupplementsCount}项`}
          </strong>
        </span>
      </div>

      {/* 对话消息流 */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 ? (
          <div className="space-y-4 pt-2">
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-100 dark:border-slate-800 space-y-2">
              <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900 dark:text-white">
                <Sparkles className="w-4 h-4 text-[#00A087]" />
                你好，我是你的专属 N-of-1 健康量化顾问
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                我会综合你的<strong>咖啡因药代曲线</strong>、<strong>华为睡眠分期与夜间心率恢复曲线</strong>、<strong>个人耐受反推</strong>以及<strong>维生素/家庭药箱打卡数据</strong>为你提供独立于账本的健康洞察（完全不混入财务数据）。
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-400 px-1">快捷健康提问</div>
              <div className="space-y-2">
                {HEALTH_QUICK_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void handleSend(q)}
                    className="w-full text-left px-3.5 py-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 active:scale-[0.99] transition hover:border-[#00A087]"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div key={msg.id} className={`flex items-start gap-2.5 ${isUser ? 'flex-row-reverse' : ''}`}>
                <div
                  className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 ${
                    isUser
                      ? 'bg-[#00A087] text-white'
                      : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                </div>
                <div
                  className={`max-w-[84%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                    isUser
                      ? 'bg-[#00A087] text-white font-medium'
                      : 'bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {isUser ? msg.content : renderFormattedContent(msg.content)}
                </div>
              </div>
            );
          })
        )}

        {loading && (
          <div className="flex items-start gap-2.5">
            <div className="w-7 h-7 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-600 flex items-center justify-center">
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl px-3.5 py-2.5 text-xs text-slate-400">
              正在交叉分析咖啡因代谢、睡眠心率与补剂打卡数据...
            </div>
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {/* 底部输入栏 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        className="px-4 py-3 safe-pb bg-white dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="问我任何关于睡眠、心率、咖啡因或补剂的问题..."
          className="flex-1 px-3.5 py-2.5 rounded-2xl bg-slate-100 dark:bg-slate-800 text-xs text-slate-900 dark:text-white outline-none"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="p-2.5 rounded-2xl bg-[#00A087] hover:bg-[#008972] text-white disabled:opacity-40 active:scale-95 transition"
          aria-label="发送"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}
