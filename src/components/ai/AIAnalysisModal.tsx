import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Loader2, Send, Sparkles, Trash2, User, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getAIConfig, getMerchantAliasRules, getPreferences } from '../../db/database';
import type { AIConfig } from '../../types';
import {
  askOnlineAIFinancialAnalyst,
  buildFinancialContextSummary,
  generateLocalFinancialAnalysis,
  type AnalysisChatMessage
} from '../../services/aiAnalysisService';
import { generateId } from '../../services/ledgerService';
import { formatMoney } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface AIAnalysisModalProps {
  isOpen: boolean;
  scope: 'month' | 'year';
  month: string;
  onClose: () => void;
  onOpenAISettings: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const QUICK_QUESTIONS = [
  '🎓 请以 Reviewer #2 顶会审稿人身份锐评我这个周期的账单',
  '分析我这个周期的消费结构，哪些地方花多了？',
  '对比上个周期，消费有哪些明显变化？',
  '帮我给下个月定一份合理的分类预算'
];

/** 安全渲染含 **加粗** 的回复文本（不使用 dangerouslySetInnerHTML） */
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

export function AIAnalysisModal({
  isOpen,
  scope,
  month,
  onClose,
  onOpenAISettings,
  onToast
}: AIAnalysisModalProps) {
  useModalBackHandler(isOpen, onClose, 'ai_analysis');

  const transactions = useLiveQuery(() => db.transactions.toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.toArray(), []) ?? [];
  const merchantAliasRules = useLiveQuery(() => getMerchantAliasRules(), []) ?? [];
  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? [];
  const debts = useLiveQuery(() => db.debts.toArray(), []) ?? [];
  const fixedPlans = useLiveQuery(() => db.fixedPlans.toArray(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const gearItems = useLiveQuery(() => db.gearItems.toArray(), []) ?? [];
  const drinkLogs = useLiveQuery(() => db.drinkLogs.toArray(), []) ?? [];
  const wishlistItems = useLiveQuery(() => db.wishlistItems.toArray(), []) ?? [];
  const sleepRecords = useLiveQuery(() => db.sleepRecords.toArray(), []) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);

  const [aiConfig, setAiConfig] = useState<AIConfig | null>(null);
  const [messages, setMessages] = useState<AnalysisChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);

  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    void getAIConfig().then(setAiConfig);
  }, [isOpen]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const snapshotInput = useMemo(
    () => ({
      scope,
      month,
      transactions,
      categories,
      accounts,
      merchantAliasRules,
      budgets,
      debts,
      fixedPlans,
      consumables,
      gearItems,
      drinkLogs,
      wishlistItems,
      sleepRecords,
      caffeineHalfLifeHours: prefs?.caffeineHalfLifeHours ?? 5.0,
      caffeineSleepThresholdMg: prefs?.caffeineSleepThresholdMg ?? 50
    }),
    [scope, month, transactions, categories, accounts, merchantAliasRules, budgets, debts, fixedPlans, consumables, gearItems, drinkLogs, wishlistItems, sleepRecords, prefs]
  );

  const snapshot = useMemo(() => buildFinancialContextSummary(snapshotInput), [snapshotInput]);

  if (!isOpen) return null;

  const hasApiKey = Boolean(aiConfig?.apiKey?.trim());
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  const handleSend = async (questionText?: string) => {
    const q = (questionText ?? input).trim();
    if (!q || loading) return;

    const userMsg: AnalysisChatMessage = {
      id: generateId('msg'),
      role: 'user',
      content: q,
      createdAt: Date.now()
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!questionText) setInput('');

    // 无 API Key 或离线时，立即返回基于真实账本数据的本地财务诊断
    if (!hasApiKey || !isOnline || !aiConfig) {
      const localReply = generateLocalFinancialAnalysis(snapshotInput, q);
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('msg'),
          role: 'assistant',
          content: localReply,
          createdAt: Date.now()
        }
      ]);
      return;
    }

    setLoading(true);
    try {
      const reply = await askOnlineAIFinancialAnalyst({
        config: aiConfig,
        contextText: snapshot.contextText,
        history: messages,
        question: q
      });
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('msg'),
          role: 'assistant',
          content: reply,
          createdAt: Date.now()
        }
      ]);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'AI 分析请求失败';
      onToast(errMsg, 'error');
      // 报错后提供本地真实数据诊断作为兜底，不让用户白等
      const fallback = generateLocalFinancialAnalysis(snapshotInput, q);
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('msg'),
          role: 'assistant',
          content: `⚠️ 在线 AI 调用失败（${errMsg}），以下先为你提供本地数据诊断：\n\n${fallback}`,
          createdAt: Date.now()
        }
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50 dark:bg-slate-950 app-viewport">
      {/* 顶部栏 */}
      <div className="safe-pt bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onClose}
          className="w-9 h-9 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300"
          aria-label="关闭"
        >
          <X className="w-5 h-5" />
        </button>
        <div className="text-center min-w-0">
          <div className="font-bold text-sm text-slate-900 dark:text-white flex items-center justify-center gap-1.5">
            <Sparkles className="w-4 h-4 text-emerald-500" />
            AI 财务分析对话
          </div>
          <div className="text-[11px] text-slate-400 truncate">
            当前数据：{snapshot.periodLabel} · 净支出 {formatMoney(snapshot.metrics.netExpenseCents)}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setMessages([])}
              className="p-2 text-slate-400 hover:text-rose-500"
              title="清空对话"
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
            className="text-[11px] font-semibold px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-300 whitespace-nowrap"
          >
            {hasApiKey ? '模型' : '配Key'}
          </button>
        </div>
      </div>

      {/* 对话滚动区 */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        {/* 欢迎引导 + 一键提问 */}
        {messages.length === 0 && (
          <div className="space-y-4">
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Bot className="w-5 h-5 text-emerald-500" />
                你好，我是你的个人账本分析助手
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                我已自动读取你 <strong>{snapshot.periodLabel}</strong> 的真实收支、一级/二级分类汇总、大额账单、预算进度、待报销与借贷概况。
                {hasApiKey
                  ? `当前使用模型：${aiConfig?.model}，可以直接向我自由追问！`
                  : '尚未配置 AI API Key，目前可直接使用本地真实数据诊断，配置 Key 后支持大模型自由深聊。'}
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-400 px-1">点一个问题直接开始：</div>
              {QUICK_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void handleSend(q)}
                  className="w-full text-left text-xs px-3.5 py-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 font-medium active:scale-[0.99] transition shadow-sm"
                >
                  ✨ {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 聊天消息气泡 */}
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex items-start gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            {msg.role === 'assistant' && (
              <div className="w-7 h-7 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 mt-0.5">
                <Bot className="w-4 h-4" />
              </div>
            )}
            <div
              className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                msg.role === 'user'
                  ? 'bg-emerald-500 text-white rounded-tr-sm font-medium'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100 rounded-tl-sm shadow-sm'
              }`}
            >
              {msg.role === 'assistant' ? renderFormattedContent(msg.content) : msg.content}
            </div>
            {msg.role === 'user' && (
              <div className="w-7 h-7 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0 mt-0.5">
                <User className="w-4 h-4" />
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="flex items-center gap-2 text-xs text-slate-400 pl-9">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
            正在结合你的账本数据分析中...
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
        className="safe-pb bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-3 py-2.5 flex items-center gap-2"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="问我关于你账单的任何问题..."
          className="flex-1 min-w-0 px-3.5 py-2.5 rounded-2xl bg-slate-100 dark:bg-slate-800 text-xs outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="w-10 h-10 shrink-0 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white flex items-center justify-center disabled:opacity-40 active:scale-95 transition"
          aria-label="发送"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}
