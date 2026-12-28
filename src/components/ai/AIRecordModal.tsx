import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Camera, Check, Image as ImageIcon, Loader2, Sparkles, Trash2, WifiOff, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getAIConfig } from '../../db/database';
import type { AIConfig, AIDraftItem } from '../../types';
import { compressImageForAI, parseChineseTextLocally, parseWithOnlineAI } from '../../services/aiService';
import { createTransaction } from '../../services/ledgerService';
import { buildCategoryTree } from '../../services/catalogService';
import { createDebt } from '../../services/debtService';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface AIRecordModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAISettings: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const SAMPLE_PROMPTS = [
  '今天早饭包子豆浆12元微信，中午打车28.5支付宝',
  '昨天和老王吃火锅花了238微信，借给张三500银行卡',
  '收到本月工资12000银行卡，退货优衣库退款199花呗'
];

export function AIRecordModal({ isOpen, onClose, onOpenAISettings, onToast }: AIRecordModalProps) {
  useModalBackHandler(isOpen, onClose, 'ai_record');

  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const activeAccounts = accounts.filter((a) => !a.isArchived);

  const [aiConfig, setAiConfig] = useState<AIConfig | null>(null);
  const [text, setText] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseNotice, setParseNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<AIDraftItem[]>([]);
  const [committing, setCommitting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    getAIConfig().then(setAiConfig).catch(() => setAiConfig(null));
  }, [isOpen]);

  if (!isOpen) return null;

  const hasApiKey = Boolean(aiConfig?.apiKey?.trim());
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  const handleSelectImage = async (file: File | undefined) => {
    if (!file) return;
    if (!hasApiKey) {
      onToast('图片识别需先配置支持视觉的 AI 模型与 API Key', 'info');
    } else if (aiConfig && !aiConfig.supportsVision) {
      onToast(`当前模型 ${aiConfig.model} 不支持图片识图，请在 AI 设置中切换视觉模型`, 'error');
    }
    try {
      const compressed = await compressImageForAI(file);
      setImageDataUrl(compressed);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '图片读取失败', 'error');
    }
  };

  const handleParse = async (forceLocal = false) => {
    if (!text.trim() && !imageDataUrl) {
      onToast('请输入记账文字或选择支付截图/小票照片', 'error');
      return;
    }

    if (forceLocal || !hasApiKey || !isOnline) {
      if (imageDataUrl && !text.trim()) {
        onToast('离线或未配置视觉 AI 模型时暂不支持识图，请联网并配置支持视觉的 API', 'error');
        return;
      }
      const localItems = parseChineseTextLocally(text, accounts, categories);
      if (localItems.length === 0) {
        onToast('离线规则未能提取出金额，请包含数字如“午饭25元微信”', 'error');
        return;
      }
      setDrafts(localItems);
      setParseNotice(
        !isOnline
          ? '当前离线，已使用本地中文规则解析，请核对草稿后入账'
          : !hasApiKey
            ? '未配置 AI API Key，已使用本地中文规则解析（配置 AI 后支持识图与复杂语义）'
            : '已使用本地中文规则解析'
      );
      return;
    }

    if (!aiConfig) return;
    setParsing(true);
    setParseNotice(null);
    try {
      const items = await parseWithOnlineAI({
        config: aiConfig,
        text,
        imageDataUrl,
        accounts,
        categories
      });
      setDrafts(items);
      setParseNotice(`AI（${aiConfig.model}）已识别 ${items.length} 条记录，请核对后一键入账`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 解析失败';
      onToast(msg, 'error');
      setParseNotice(`在线 AI 请求失败：${msg}${text.trim() ? '（可点击下方“用本地规则解析”继续）' : ''}`);
    } finally {
      setParsing(false);
    }
  };

  const updateDraft = (id: string, patch: Partial<AIDraftItem>) => {
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };

  const removeDraft = (id: string) => {
    setDrafts((prev) => prev.filter((d) => d.id !== id));
  };

  const handleCommitAll = async () => {
    if (drafts.length === 0) return;

    // 先做全量预检
    for (const d of drafts) {
      if (d.amountCents <= 0) {
        onToast(`草稿「${d.note}」金额必须大于 0`, 'error');
        return;
      }
      if ((d.kind === 'lend' || d.kind === 'borrow') && !d.person?.trim()) {
        onToast('借出/借入记录请先补充对方姓名', 'error');
        return;
      }
      if (d.kind === 'transfer' && (!d.accountId || !d.toAccountId || d.accountId === d.toAccountId)) {
        onToast(`转账「${d.note}」请选择不同的转出和转入账户`, 'error');
        return;
      }
      if ((d.kind === 'expense' || d.kind === 'income' || d.kind === 'refund') && (!d.accountId || !d.categoryId)) {
        onToast(`记录「${d.note}」请选择账户和分类`, 'error');
        return;
      }
    }

    setCommitting(true);
    try {
      for (const d of drafts) {
        if (d.kind === 'lend' || d.kind === 'borrow') {
          await createDebt({
            direction: d.kind,
            person: d.person!.trim(),
            principalCents: d.amountCents,
            date: d.date,
            dueDate: d.dueDate,
            syncAccount: Boolean(d.accountId),
            accountId: d.accountId,
            note: d.note
          });
        } else {
          await createTransaction({
            type: d.kind,
            amountCents: d.amountCents,
            categoryId: d.kind === 'transfer' ? undefined : d.categoryId,
            accountId: d.accountId!,
            toAccountId: d.kind === 'transfer' ? d.toAccountId : null,
            date: d.date,
            time: d.time,
            note: d.note,
            source: 'ai'
          });
        }
      }
      onToast(`成功入账 ${drafts.length} 条记录`, 'success');
      setText('');
      setImageDataUrl(null);
      setDrafts([]);
      setParseNotice(null);
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '入账失败', 'error');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50 dark:bg-slate-950 app-viewport">
      {/* 顶部 */}
      <div className="safe-pt bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between">
        <button
          type="button"
          onClick={onClose}
          className="w-10 h-10 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300"
          aria-label="关闭"
        >
          <X className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
          <Sparkles className="w-4 h-4 text-emerald-500" />
          AI 识别快速记账
        </div>
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenAISettings();
          }}
          className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950"
        >
          {hasApiKey ? 'AI配置' : '配置Key'}
        </button>
      </div>

      {/* 主体 */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* 状态提示 */}
        <div className="flex items-center justify-between text-xs px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
          <span className="flex items-center gap-1.5">
            {!isOnline ? (
              <>
                <WifiOff className="w-3.5 h-3.5 text-amber-500" />
                离线模式（支持本地中文文本快记）
              </>
            ) : hasApiKey ? (
              <>
                <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                在线 AI：{aiConfig?.model} {aiConfig?.supportsVision ? '· 支持识图' : '· 仅文本'}
              </>
            ) : (
              <>未配置 API Key（文本可使用离线规则，识图需配置模型）</>
            )}
          </span>
        </div>

        {/* 输入框 + 图片区 */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800 space-y-3">
          <textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="例如：昨天和老王吃火锅花了238微信，今天打车35支付宝，借给张三500银行卡..."
            className="w-full resize-none bg-transparent text-sm text-slate-900 dark:text-slate-100 outline-none placeholder:text-slate-400"
          />

          {imageDataUrl && (
            <div className="relative inline-block">
              <img
                src={imageDataUrl}
                alt="待识别小票或截图"
                className="max-h-40 rounded-xl border border-slate-200 dark:border-slate-700 object-contain"
              />
              <button
                type="button"
                onClick={() => setImageDataUrl(null)}
                className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-slate-900/80 text-white flex items-center justify-center"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void handleSelectImage(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
              >
                <ImageIcon className="w-4 h-4 text-emerald-500" />
                相册/截图
              </button>
              <label className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer">
                <Camera className="w-4 h-4 text-blue-500" />
                拍照识小票
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    void handleSelectImage(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            <div className="flex items-center gap-2">
              {hasApiKey && isOnline && text.trim() && (
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => void handleParse(true)}
                  className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300"
                >
                  本地规则
                </button>
              )}
              <button
                type="button"
                disabled={parsing}
                onClick={() => void handleParse(false)}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
              >
                {parsing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {parsing ? '识别中...' : '智能解析'}
              </button>
            </div>
          </div>
        </div>

        {/* 示例短句 */}
        {drafts.length === 0 && (
          <div className="space-y-1.5">
            <div className="text-xs text-slate-400 px-1">试试点一句示例：</div>
            <div className="flex flex-col gap-1.5">
              {SAMPLE_PROMPTS.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setText(sample)}
                  className="text-left text-xs px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-slate-600 dark:text-slate-300 active:scale-[0.99]"
                >
                  “{sample}”
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 解析提示 */}
        {parseNotice && (
          <div className="text-xs px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-900">
            {parseNotice}
          </div>
        )}

        {/* 待确认草稿审核列表 */}
        {drafts.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between px-1">
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
                待确认草稿（{drafts.length} 条）
              </h3>
              <span className="text-xs text-slate-400">所有草稿需核对后才会入账</span>
            </div>

            {drafts.map((d) => {
              const catTree = buildCategoryTree(categories, d.kind === 'income' ? 'income' : 'expense');
              const isDebtKind = d.kind === 'lend' || d.kind === 'borrow';
              return (
                <div
                  key={d.id}
                  className={`bg-white dark:bg-slate-900 rounded-2xl p-3.5 border space-y-2.5 shadow-sm ${
                    d.confidence === 'low' || d.warning
                      ? 'border-amber-300 dark:border-amber-700'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={d.kind}
                      onChange={(e) => {
                        const nextKind = e.target.value as AIDraftItem['kind'];
                        const nextTree = buildCategoryTree(
                          categories,
                          nextKind === 'income' ? 'income' : 'expense'
                        );
                        const firstLeaf = nextTree[0]?.children[0] ?? nextTree[0]?.parent;
                        updateDraft(d.id, {
                          kind: nextKind,
                          categoryId:
                            nextKind === 'transfer' || nextKind === 'lend' || nextKind === 'borrow'
                              ? undefined
                              : firstLeaf?.id
                        });
                      }}
                      className="text-xs font-bold px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 outline-none"
                    >
                      <option value="expense">支出</option>
                      <option value="income">收入</option>
                      <option value="refund">退款</option>
                      <option value="transfer">转账</option>
                      <option value="lend">借出（应收）</option>
                      <option value="borrow">借入（应付）</option>
                    </select>

                    <div className="flex items-center gap-1.5">
                      <span className="text-xs text-slate-400">¥</span>
                      <input
                        type="number"
                        step="0.01"
                        defaultValue={centsToYuanString(d.amountCents)}
                        onBlur={(e) => {
                          try {
                            const cents = parseAmountToCents(e.target.value);
                            if (cents > 0) updateDraft(d.id, { amountCents: cents });
                          } catch {
                            // keep previous
                          }
                        }}
                        className="w-24 text-right font-bold text-base bg-slate-50 dark:bg-slate-800 px-2 py-1 rounded-lg outline-none text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => removeDraft(d.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-500"
                        aria-label="删除草稿"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {d.warning && (
                    <div className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50 px-2.5 py-1.5 rounded-lg">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      {d.warning}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="date"
                      value={d.date}
                      onChange={(e) => updateDraft(d.id, { date: e.target.value })}
                      className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                    />

                    {!isDebtKind && d.kind !== 'transfer' ? (
                      <select
                        value={d.categoryId ?? ''}
                        onChange={(e) => updateDraft(d.id, { categoryId: e.target.value })}
                        className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                      >
                        {catTree.map((g) => (
                          <optgroup key={g.parent.id} label={g.parent.name}>
                            {(g.children.length > 0 ? g.children : [g.parent]).map((c) => (
                              <option key={c.id} value={c.id}>
                                {g.parent.name} · {c.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    ) : isDebtKind ? (
                      <input
                        type="text"
                        value={d.person ?? ''}
                        onChange={(e) => updateDraft(d.id, { person: e.target.value, warning: undefined })}
                        placeholder="对方姓名（必填）"
                        className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 outline-none"
                      />
                    ) : (
                      <select
                        value={d.toAccountId ?? ''}
                        onChange={(e) => updateDraft(d.id, { toAccountId: e.target.value, warning: undefined })}
                        className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                      >
                        <option value="">选择转入账户</option>
                        {activeAccounts.map((a) => (
                          <option key={a.id} value={a.id}>转入: {a.name}</option>
                        ))}
                      </select>
                    )}

                    <select
                      value={d.accountId ?? ''}
                      onChange={(e) => updateDraft(d.id, { accountId: e.target.value || null })}
                      className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                    >
                      {isDebtKind && <option value="">不联动账户余额</option>}
                      {activeAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {d.kind === 'transfer' ? `转出: ${a.name}` : a.name}
                        </option>
                      ))}
                    </select>

                    <input
                      type="text"
                      value={d.note}
                      onChange={(e) => updateDraft(d.id, { note: e.target.value })}
                      placeholder="备注"
                      className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 底部确认入账栏 */}
      {drafts.length > 0 && (
        <div className="safe-pb bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            共 <span className="font-bold text-slate-900 dark:text-white">{drafts.length}</span> 笔 · 合计{' '}
            <span className="font-bold text-emerald-600">
              {formatMoney(drafts.reduce((s, d) => s + d.amountCents, 0))}
            </span>
          </div>
          <button
            type="button"
            disabled={committing}
            onClick={() => void handleCommitAll()}
            className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Check className="w-4 h-4" />
            {committing ? '写入中...' : '确认入账'}
          </button>
        </div>
      )}
    </div>
  );
}
