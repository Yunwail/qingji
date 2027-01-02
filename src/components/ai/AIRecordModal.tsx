import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Coffee,
  Image as ImageIcon,
  Laptop,
  ListTodo,
  Loader2,
  Package,
  Pill,
  Receipt,
  Sparkles,
  StickyNote,
  Trash2,
  WashingMachine,
  WifiOff,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getAIConfig, getAutoBookkeepingRules } from '../../db/database';
import type { AIConfig, AIDraftItem, AIDraftLinkAction, ReimburseStage, TodoCategory, TodoKind } from '../../types';
import { compressImageForAI, parseChineseTextLocally, parseWithOnlineAI } from '../../services/aiService';
import { applyAutoRulesToAIDrafts } from '../../services/autoRuleService';
import { createTransaction } from '../../services/ledgerService';
import { buildCategoryTree } from '../../services/catalogService';
import { addDebtRepayment, createDebt } from '../../services/debtService';
import { createDrinkLog } from '../../services/drinkService';
import { createGearItem } from '../../services/gearService';
import { createConsumable } from '../../services/consumableService';
import { createWishlistItem } from '../../services/wishlistService';
import { createTodoItem, TODO_CATEGORIES, TODO_CATEGORY_META } from '../../services/todoService';
import { checkInSupplement } from '../../services/supplementService';
import { checkInCareRoutine } from '../../services/careRoutineService';
import { REIMBURSE_CATEGORY_ID, REIMBURSE_STAGE_LABELS, REIMBURSE_STAGES } from '../../services/reimburseService';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface AIRecordModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAISettings: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const SAMPLE_PROMPTS = [
  '中午二食堂15微信，瑞幸冰美式9.9支付宝，刚吃了鱼油，周五前把RVA整理好发导师，备忘：对象周末想吃寿喜烧',
  '帮实验室买耗材280支付宝待报销等开票 #课题组，买了罗技键盘399支付宝记入装备',
  '刚喝了一瓶无糖可乐3.5微信，借给张三500银行卡，明天记得交水电费'
];

export function AIRecordModal({ isOpen, onClose, onOpenAISettings, onToast }: AIRecordModalProps) {
  useModalBackHandler(isOpen, onClose, 'ai_record');

  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const debts = useLiveQuery(() => db.debts.toArray(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const careRoutines = useLiveQuery(() => db.careRoutines.toArray(), []) ?? [];
  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const activeDebts = debts.filter((d) => d.status === 'active');
  const activeHealthSupplements = consumables.filter((c) => c.syncToHealth && c.status === 'in_use');
  const activeCareRoutines = careRoutines.filter((c) => !c.isArchived);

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
      const localItems = parseChineseTextLocally(text, accounts, categories, undefined, debts, {
        healthConsumables: activeHealthSupplements,
        careRoutines: activeCareRoutines
      });
      if (localItems.length === 0) {
        onToast('离线规则未能识别出有效记录，请包含金额、饮品、待办/备忘或打卡项', 'error');
        return;
      }
      const autoRules = await getAutoBookkeepingRules();
      const ruledItems = applyAutoRulesToAIDrafts(localItems, autoRules, categories);
      setDrafts(ruledItems);
      setParseNotice(
        !isOnline
          ? '当前离线，已用本地全模块规则解析（支持账单/饮品/打卡/待办备忘）'
          : !hasApiKey
            ? '未配置 AI API Key，已用本地全模块规则解析（配置 AI 后支持识图与复杂语义拆单）'
            : '已使用本地全模块规则解析'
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
        categories,
        debts,
        healthConsumables: activeHealthSupplements,
        careRoutines: activeCareRoutines
      });
      const autoRules = await getAutoBookkeepingRules();
      const ruledItems = applyAutoRulesToAIDrafts(items, autoRules, categories);
      setDrafts(ruledItems);
      setParseNotice(`AI（${aiConfig.model}）已智能拆出 ${ruledItems.length} 条全模块记录，请核对后一键入库`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 解析失败';
      onToast(msg, 'error');
      setParseNotice(`在线 AI 请求失败：${msg}${text.trim() ? '（可点击下方“本地规则”继续）' : ''}`);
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

  const setDraftLinkAction = (d: AIDraftItem, nextAction: AIDraftLinkAction) => {
    const patch: Partial<AIDraftItem> = { linkAction: nextAction };
    if (nextAction === 'drink' && !d.drinkInfo) {
      patch.drinkInfo = {
        name: d.note || '饮品',
        category: 'coffee',
        caffeineMg: 120,
        volumeMl: 450
      };
    } else if (nextAction === 'gear' && !d.gearInfo) {
      patch.gearInfo = {
        name: d.note || '新装备',
        categoryLabel: '数码手机'
      };
    } else if (nextAction === 'consumable' && !d.consumableInfo) {
      patch.consumableInfo = {
        name: d.note || '新消耗品',
        categoryLabel: '生活日用',
        trackingMode: 'daily'
      };
    }
    updateDraft(d.id, patch);
  };

  const handleCommitAll = async () => {
    if (drafts.length === 0) return;

    // 先做全量预检
    for (const d of drafts) {
      const isNonMonetary =
        d.kind === 'drink' || d.kind === 'todo' || d.kind === 'memo' || d.kind === 'health_checkin';
      if (!isNonMonetary && d.amountCents <= 0) {
        onToast(`草稿「${d.note}」金额必须大于 0`, 'error');
        return;
      }
      if (d.kind === 'todo' || d.kind === 'memo') {
        const title = (d.todoInfo?.title ?? d.note).trim();
        if (!title) {
          onToast('待办或备忘标题不能为空', 'error');
          return;
        }
        continue;
      }
      if (d.kind === 'health_checkin') {
        if (!d.checkinInfo?.targetId) {
          onToast(`健康打卡「${d.checkinInfo?.targetName || d.note}」尚未匹配具体补剂或洗护项，请先选择`, 'error');
          return;
        }
        continue;
      }
      if ((d.kind === 'lend' || d.kind === 'borrow') && !d.person?.trim()) {
        onToast('借出/借入记录请先补充对方姓名', 'error');
        return;
      }
      if ((d.kind === 'repay_in' || d.kind === 'repay_out') && !d.debtId) {
        onToast(`还款「${d.note}」请先选择关联的借贷记录`, 'error');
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
    let txCount = 0;
    let debtCount = 0;
    let drinkCount = 0;
    let gearCount = 0;
    let consCount = 0;
    let wishCount = 0;
    let todoCount = 0;
    let memoCount = 0;
    let checkinCount = 0;

    try {
      for (const d of drafts) {
        if (d.kind === 'todo' || d.kind === 'memo') {
          const info = d.todoInfo;
          const todoKind: TodoKind = d.kind === 'memo' ? 'memo' : (info?.kind ?? 'todo');
          await createTodoItem({
            title: (info?.title ?? d.note).trim(),
            note: d.note !== info?.title ? d.note : '',
            category: info?.category ?? (todoKind === 'memo' ? 'memo' : 'daily'),
            kind: todoKind,
            priority: info?.priority ?? 'normal',
            dueDate: todoKind === 'todo' ? info?.dueDate : undefined,
            dueTime: todoKind === 'todo' ? info?.dueTime : undefined,
            pinned: info?.pinned
          });
          if (todoKind === 'memo') memoCount += 1;
          else todoCount += 1;
          continue;
        }

        if (d.kind === 'health_checkin') {
          if (d.checkinInfo?.targetId) {
            const repeat = Math.max(1, Math.min(10, Math.round(d.checkinInfo.count ?? 1)));
            if (d.checkinInfo.targetType === 'care') {
              for (let i = 0; i < repeat; i += 1) {
                await checkInCareRoutine(d.checkinInfo.targetId, {
                  date: d.date,
                  time: d.time
                });
              }
            } else {
              for (let i = 0; i < repeat; i += 1) {
                await checkInSupplement(d.checkinInfo.targetId, {
                  date: d.date,
                  time: d.time
                });
              }
            }
            checkinCount += 1;
          }
          continue;
        }

        if (d.kind === 'wishlist') {
          const info = d.wishlistInfo ?? {
            name: d.note || '心愿物品',
            coolingDays: 7,
            targetType: 'gear' as const
          };
          await createWishlistItem({
            name: info.name,
            estimatedPriceCents: d.amountCents,
            targetType: info.targetType,
            coolingDays: info.coolingDays,
            expectedUseDays: info.expectedUseDays,
            startDate: d.date,
            reason: d.note
          });
          wishCount += 1;
          continue;
        }

        if (d.kind === 'drink') {
          const info = d.drinkInfo ?? {
            name: d.note || '饮品',
            category: 'coffee' as const,
            caffeineMg: 100,
            volumeMl: 450
          };
          await createDrinkLog({
            name: info.name,
            brand: info.brand,
            category: info.category,
            date: d.date,
            time: d.time,
            caffeineMg: info.caffeineMg,
            volumeMl: info.volumeMl,
            priceCents: d.amountCents,
            healthTier: info.healthTier,
            sugarG: info.sugarG,
            sugarLevel: info.sugarLevel,
            note: d.note,
            syncToLedger: false
          });
          drinkCount += 1;
          continue;
        }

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
          debtCount += 1;
          continue;
        }

        if (d.kind === 'repay_in' || d.kind === 'repay_out') {
          await addDebtRepayment({
            debtId: d.debtId!,
            principalCents: d.amountCents,
            interestCents: d.interestCents ?? 0,
            date: d.date,
            syncAccount: Boolean(d.accountId),
            accountId: d.accountId,
            note: d.note
          });
          debtCount += 1;
          continue;
        }

        // 普通交易（支出 / 收入 / 退款 / 转账），同步写入 merchant、tags 与待报销进度
        const createdTx = await createTransaction({
          type: d.kind,
          amountCents: d.amountCents,
          categoryId: d.kind === 'transfer' ? undefined : d.categoryId,
          accountId: d.accountId!,
          toAccountId: d.kind === 'transfer' ? d.toAccountId : null,
          date: d.date,
          time: d.time,
          merchant: d.kind !== 'transfer' ? d.merchant : undefined,
          note: d.note,
          tags: d.tags,
          reimburseStatus: d.kind === 'expense' && d.categoryId === REIMBURSE_CATEGORY_ID ? 'pending' : undefined,
          reimburseStage: d.categoryId === REIMBURSE_CATEGORY_ID ? (d.reimburseStage ?? 'unbilled') : undefined,
          source: 'ai'
        });
        txCount += 1;

        // 同步扩展模块（饮品咖啡因 / 装备资产 / 消耗品），全部复用 createdTx.id 绝不重复扣款！
        if (d.kind === 'expense' && d.linkAction === 'drink' && d.drinkInfo) {
          await createDrinkLog({
            name: d.drinkInfo.name || d.note,
            brand: d.drinkInfo.brand,
            category: d.drinkInfo.category,
            date: d.date,
            time: d.time,
            caffeineMg: d.drinkInfo.caffeineMg,
            volumeMl: d.drinkInfo.volumeMl,
            priceCents: d.amountCents,
            healthTier: d.drinkInfo.healthTier,
            sugarG: d.drinkInfo.sugarG,
            sugarLevel: d.drinkInfo.sugarLevel,
            linkedTransactionId: createdTx.id,
            note: d.note,
            syncToLedger: false
          });
          drinkCount += 1;
        } else if (d.kind === 'expense' && d.linkAction === 'gear' && d.gearInfo) {
          await createGearItem({
            name: d.gearInfo.name || d.note,
            categoryLabel: d.gearInfo.categoryLabel || '数码手机',
            purchasePriceCents: d.amountCents,
            purchaseDate: d.date,
            note: d.note,
            existingTransactionId: createdTx.id,
            syncTransaction: false
          });
          gearCount += 1;
        } else if (d.kind === 'expense' && d.linkAction === 'consumable' && d.consumableInfo) {
          await createConsumable({
            name: d.consumableInfo.name || d.note,
            categoryLabel: d.consumableInfo.categoryLabel || '生活日用',
            totalAmountCents: d.amountCents,
            trackingMode: d.consumableInfo.trackingMode,
            startImmediately: true,
            purchaseDate: d.date,
            openedDate: d.date,
            totalUnits: d.consumableInfo.totalUnits,
            note: d.note,
            existingTransactionId: createdTx.id,
            syncTransaction: false
          });
          consCount += 1;
        }
      }

      const summaryParts: string[] = [];
      if (txCount > 0) summaryParts.push(`${txCount} 笔账单`);
      if (debtCount > 0) summaryParts.push(`${debtCount} 笔借贷`);
      if (drinkCount > 0) summaryParts.push(`${drinkCount} 杯饮品`);
      if (gearCount > 0) summaryParts.push(`${gearCount} 件装备`);
      if (consCount > 0) summaryParts.push(`${consCount} 件消耗品`);
      if (wishCount > 0) summaryParts.push(`${wishCount} 件心愿`);
      if (checkinCount > 0) summaryParts.push(`${checkinCount} 条打卡`);
      if (todoCount > 0) summaryParts.push(`${todoCount} 条待办`);
      if (memoCount > 0) summaryParts.push(`${memoCount} 条备忘`);

      onToast(`已入库：${summaryParts.join(' · ')}`, 'success');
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
          AI 全模块快记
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
                离线全模块规则（支持账户/借贷/报销/物品/咖啡因）
              </>
            ) : hasApiKey ? (
              <>
                <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                在线 AI：{aiConfig?.model} · 已联动全模块
              </>
            ) : (
              <>未配置 API Key（文本已支持全模块离线解析）</>
            )}
          </span>
        </div>

        {/* 输入框 + 图片区 */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800 space-y-3">
          <textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="一句话联动全站：如“喝了一瓶无糖可乐3.5微信，帮课题组买耗材280待报销未开票 #实验，买键盘399记入装备，张三还我200”..."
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
            <div className="text-xs text-slate-400 px-1">试试全模块联动示例：</div>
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

        {/* 待确认草稿审核列表（跨模块时自动分组展示，仅账单时保持紧凑单列） */}
        {drafts.length > 0 && (() => {
          const todoDrafts = drafts.filter((d) => d.kind === 'todo' || d.kind === 'memo');
          const checkinDrafts = drafts.filter((d) => d.kind === 'health_checkin');
          const financeDrafts = drafts.filter(
            (d) => d.kind !== 'todo' && d.kind !== 'memo' && d.kind !== 'health_checkin'
          );
          const hasMultipleGroups =
            [financeDrafts.length > 0, checkinDrafts.length > 0, todoDrafts.length > 0].filter(Boolean).length > 1;

          return (
            <div className="space-y-3">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
                  待确认草稿（{drafts.length} 条）
                </h3>
                <span className="text-xs text-slate-400">核对联动后一键写入对应模块</span>
              </div>

              {/* 1. 待办 / 备忘草稿组 */}
              {todoDrafts.length > 0 && (
                <div className="space-y-2">
                  {hasMultipleGroups && (
                    <div className="text-[11px] font-bold text-blue-600 dark:text-blue-400 flex items-center gap-1 px-1">
                      <ListTodo className="w-3.5 h-3.5" />
                      <span>待办 / 备忘（{todoDrafts.length}）</span>
                    </div>
                  )}
                  {todoDrafts.map((d) => {
                    const info = d.todoInfo ?? {
                      title: d.note,
                      category: (d.kind === 'memo' ? 'memo' : 'daily') as TodoCategory,
                      kind: (d.kind === 'memo' ? 'memo' : 'todo') as TodoKind,
                      priority: 'normal' as const
                    };
                    const isMemo = d.kind === 'memo';
                    return (
                      <div
                        key={d.id}
                        className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-blue-200/80 dark:border-blue-900 space-y-2.5 shadow-sm"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {isMemo ? (
                              <StickyNote className="w-4 h-4 text-amber-500" />
                            ) : (
                              <ListTodo className="w-4 h-4 text-blue-500" />
                            )}
                            <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-bold">
                              <button
                                type="button"
                                onClick={() =>
                                  updateDraft(d.id, {
                                    kind: 'todo',
                                    todoInfo: { ...info, kind: 'todo' }
                                  })
                                }
                                className={`px-2 py-0.5 rounded-md ${
                                  !isMemo ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-400'
                                }`}
                              >
                                待办
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateDraft(d.id, {
                                    kind: 'memo',
                                    todoInfo: { ...info, kind: 'memo', dueDate: undefined }
                                  })
                                }
                                className={`px-2 py-0.5 rounded-md ${
                                  isMemo ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-400'
                                }`}
                              >
                                备忘
                              </button>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeDraft(d.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-500"
                            aria-label="删除草稿"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        <input
                          type="text"
                          value={info.title}
                          onChange={(e) =>
                            updateDraft(d.id, {
                              note: e.target.value,
                              todoInfo: { ...info, title: e.target.value }
                            })
                          }
                          placeholder="输入待办或备忘标题"
                          className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold text-slate-900 dark:text-white outline-none"
                        />

                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1 flex-wrap">
                            {TODO_CATEGORIES.map((catId) => {
                              const meta = TODO_CATEGORY_META[catId];
                              const active = info.category === catId;
                              return (
                                <button
                                  key={catId}
                                  type="button"
                                  onClick={() =>
                                    updateDraft(d.id, {
                                      todoInfo: { ...info, category: catId }
                                    })
                                  }
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition ${
                                    active
                                      ? meta.activeChipClass
                                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
                                  }`}
                                >
                                  {meta.label}
                                </button>
                              );
                            })}
                          </div>

                          {!isMemo && (
                            <input
                              type="date"
                              value={info.dueDate ?? ''}
                              onChange={(e) =>
                                updateDraft(d.id, {
                                  todoInfo: { ...info, dueDate: e.target.value || undefined }
                                })
                              }
                              aria-label="截止日期"
                              className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-700 dark:text-slate-200 outline-none"
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 2. 健康打卡草稿组（补剂 / 洗护） */}
              {checkinDrafts.length > 0 && (
                <div className="space-y-2">
                  {hasMultipleGroups && (
                    <div className="text-[11px] font-bold text-teal-600 dark:text-teal-400 flex items-center gap-1 px-1">
                      <Pill className="w-3.5 h-3.5" />
                      <span>健康打卡（{checkinDrafts.length}）</span>
                    </div>
                  )}
                  {checkinDrafts.map((d) => {
                    const info = d.checkinInfo ?? {
                      targetType: 'supplement' as const,
                      targetName: d.note,
                      count: 1
                    };
                    const isCare = info.targetType === 'care';
                    const targetOptions = isCare ? activeCareRoutines : activeHealthSupplements;
                    const missingTarget = !info.targetId;
                    return (
                      <div
                        key={d.id}
                        className={`bg-white dark:bg-slate-900 rounded-2xl p-3.5 border space-y-2.5 shadow-sm ${
                          missingTarget
                            ? 'border-amber-300 dark:border-amber-700'
                            : 'border-teal-200/80 dark:border-teal-900'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {isCare ? (
                              <WashingMachine className="w-4 h-4 text-sky-500" />
                            ) : (
                              <Pill className="w-4 h-4 text-teal-500" />
                            )}
                            <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-bold">
                              <button
                                type="button"
                                onClick={() => {
                                  const first = activeHealthSupplements[0];
                                  updateDraft(d.id, {
                                    warning: first ? undefined : '暂无在用补剂项，请先在健康页添加',
                                    checkinInfo: {
                                      ...info,
                                      targetType: 'supplement',
                                      targetId: first?.id,
                                      targetName: first?.name ?? info.targetName
                                    }
                                  });
                                }}
                                className={`px-2 py-0.5 rounded-md ${
                                  !isCare ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-400'
                                }`}
                              >
                                补剂打卡
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const first = activeCareRoutines[0];
                                  updateDraft(d.id, {
                                    warning: first ? undefined : '暂无洗护项目',
                                    checkinInfo: {
                                      ...info,
                                      targetType: 'care',
                                      targetId: first?.id,
                                      targetName: first?.name ?? info.targetName
                                    }
                                  });
                                }}
                                className={`px-2 py-0.5 rounded-md ${
                                  isCare ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm' : 'text-slate-400'
                                }`}
                              >
                                洗护打卡
                              </button>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeDraft(d.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-500"
                            aria-label="删除草稿"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        {missingTarget && (
                          <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-2.5 py-1.5 rounded-xl flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>未自动匹配「{info.targetName}」，请手动选择对应项目后再入库</span>
                          </div>
                        )}

                        <div className="flex items-center gap-2">
                          <select
                            value={info.targetId ?? ''}
                            onChange={(e) => {
                              const picked = targetOptions.find((x) => x.id === e.target.value);
                              updateDraft(d.id, {
                                warning: picked ? undefined : '未匹配到已有补剂/洗护项，请手动选择',
                                checkinInfo: {
                                  ...info,
                                  targetId: picked?.id,
                                  targetName: picked?.name ?? info.targetName
                                }
                              });
                            }}
                            className="flex-1 text-xs font-bold px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white outline-none"
                          >
                            <option value="">-- 请选择{isCare ? '洗护' : '补剂'}项目 --</option>
                            {targetOptions.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.name}
                              </option>
                            ))}
                          </select>
                          <input
                            type="date"
                            value={d.date}
                            onChange={(e) => updateDraft(d.id, { date: e.target.value })}
                            className="px-2 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-[11px] text-slate-700 dark:text-slate-200 outline-none"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 3. 账单 / 饮品 / 心愿草稿组 */}
              {financeDrafts.length > 0 && (
                <div className="space-y-3">
                  {hasMultipleGroups && (
                    <div className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 px-1">
                      <Receipt className="w-3.5 h-3.5" />
                      <span>账单 / 饮品 / 心愿（{financeDrafts.length}）</span>
                    </div>
                  )}
                  {financeDrafts.map((d) => {
              const catTree = buildCategoryTree(categories, d.kind === 'income' ? 'income' : 'expense');
              const isDebtKind = d.kind === 'lend' || d.kind === 'borrow';
              const isRepayKind = d.kind === 'repay_in' || d.kind === 'repay_out';
              const isPureDrink = d.kind === 'drink';
              const isWishlist = d.kind === 'wishlist';
              const isReimburse = d.kind === 'expense' && d.categoryId === REIMBURSE_CATEGORY_ID;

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
                            nextKind === 'expense' || nextKind === 'income' || nextKind === 'refund'
                              ? firstLeaf?.id
                              : undefined,
                          linkAction: nextKind === 'drink' ? 'drink' : d.linkAction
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
                      <option value="repay_in">收回借款</option>
                      <option value="repay_out">归还借款</option>
                      <option value="drink">仅记饮品/咖啡因 (0元)</option>
                      <option value="wishlist">加入冷静心愿单</option>
                    </select>

                    <div className="flex items-center gap-1.5">
                      {!isPureDrink && (
                        <>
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
                        </>
                      )}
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

                  {d.matchedRuleName && (
                    <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                      规则: {d.matchedRuleName}
                    </div>
                  )}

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

                    {isWishlist ? (
                      <div className="flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs">
                        <span className="text-slate-400 shrink-0">冷静</span>
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={d.wishlistInfo?.coolingDays ?? 7}
                          onChange={(e) =>
                            updateDraft(d.id, {
                              wishlistInfo: {
                                name: d.wishlistInfo?.name ?? d.note,
                                targetType: d.wishlistInfo?.targetType ?? 'gear',
                                coolingDays: Math.max(1, Number(e.target.value) || 7)
                              }
                            })
                          }
                          className="w-12 font-mono font-bold bg-transparent outline-none text-center"
                        />
                        <span className="text-slate-400">天</span>
                      </div>
                    ) : isPureDrink ? (
                      <input
                        type="time"
                        value={d.time ?? '12:00'}
                        onChange={(e) => updateDraft(d.id, { time: e.target.value })}
                        className="text-xs font-mono px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                      />
                    ) : isRepayKind ? (
                      <select
                        value={d.debtId ?? ''}
                        onChange={(e) => {
                          const target = activeDebts.find((x) => x.id === e.target.value);
                          updateDraft(d.id, {
                            debtId: e.target.value || undefined,
                            person: target?.person ?? d.person,
                            warning: undefined
                          });
                        }}
                        className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                      >
                        <option value="">选择关联借贷</option>
                        {activeDebts.map((debt) => (
                          <option key={debt.id} value={debt.id}>
                            {debt.direction === 'lend' ? '应收' : '应付'}·{debt.person} (剩
                            {formatMoney(debt.principalCents - debt.settledPrincipalCents, { compact: true })})
                          </option>
                        ))}
                      </select>
                    ) : !isDebtKind && d.kind !== 'transfer' ? (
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
                          <option key={a.id} value={a.id}>
                            转入: {a.name}
                          </option>
                        ))}
                      </select>
                    )}

                    {!isPureDrink && !isWishlist && (
                      <select
                        value={d.accountId ?? ''}
                        onChange={(e) => updateDraft(d.id, { accountId: e.target.value || null })}
                        className="text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none"
                      >
                        {(isDebtKind || isRepayKind) && <option value="">不联动账户余额</option>}
                        {activeAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {d.kind === 'transfer' ? `转出: ${a.name}` : a.name}
                          </option>
                        ))}
                      </select>
                    )}

                    <input
                      type="text"
                      value={d.note}
                      onChange={(e) => updateDraft(d.id, { note: e.target.value })}
                      placeholder="备注"
                      className={`text-xs px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 outline-none ${
                        isPureDrink || isWishlist ? 'col-span-2' : ''
                      }`}
                    />
                  </div>

                  {(d.kind === 'expense' || d.kind === 'refund') && (
                    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/70">
                      <span className="text-[11px] font-semibold text-slate-400 shrink-0">商户/品牌</span>
                      <input
                        type="text"
                        value={d.merchant ?? ''}
                        onChange={(e) => updateDraft(d.id, { merchant: e.target.value || undefined })}
                        placeholder="选填：如 食堂 / 瑞幸 / Steam"
                        className="flex-1 min-w-0 bg-transparent text-xs text-slate-800 dark:text-slate-100 outline-none placeholder:text-slate-400"
                      />
                    </div>
                  )}

                  {/* 待报销三段进度联动 */}
                  {isReimburse && (
                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                        <Receipt className="w-3.5 h-3.5" />
                        报销进度
                      </span>
                      <div className="flex gap-1">
                        {REIMBURSE_STAGES.map((st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={() => updateDraft(d.id, { reimburseStage: st as ReimburseStage })}
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition ${
                              (d.reimburseStage ?? 'unbilled') === st
                                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                            }`}
                          >
                            {REIMBURSE_STAGE_LABELS[st]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 扩展模块联动条（咖啡因饮品 / 装备资产 / 消耗品） */}
                  {(d.kind === 'expense' || isPureDrink) && (
                    <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-2">
                      {!isPureDrink && (
                        <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                          <span className="text-slate-400">模块联动:</span>
                          {(
                            [
                              { id: 'none', label: '仅记账', icon: null },
                              { id: 'drink', label: '咖啡因', icon: Coffee },
                              { id: 'gear', label: '装备资产', icon: Laptop },
                              { id: 'consumable', label: '消耗品', icon: Package }
                            ] as const
                          ).map((opt) => {
                            const active = (d.linkAction ?? 'none') === opt.id;
                            const IconComp = opt.icon;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setDraftLinkAction(d, opt.id)}
                                className={`px-2 py-0.5 rounded-md font-bold inline-flex items-center gap-1 transition ${
                                  active
                                    ? 'bg-[#3C5488] text-white dark:bg-[#6E88C4] dark:text-slate-950'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                                }`}
                              >
                                {IconComp && <IconComp className="w-3 h-3" />}
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {(d.linkAction === 'drink' || isPureDrink) && d.drinkInfo && (
                        <div className="grid grid-cols-3 gap-1.5 bg-slate-50 dark:bg-slate-800/70 rounded-xl p-2 text-[11px]">
                          <input
                            type="text"
                            value={d.drinkInfo.name}
                            onChange={(e) =>
                              updateDraft(d.id, {
                                drinkInfo: { ...d.drinkInfo!, name: e.target.value }
                              })
                            }
                            placeholder="饮品名"
                            className="col-span-3 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 font-semibold outline-none"
                          />
                          <label className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900">
                            <input
                              type="number"
                              min={0}
                              value={d.drinkInfo.caffeineMg}
                              onChange={(e) =>
                                updateDraft(d.id, {
                                  drinkInfo: { ...d.drinkInfo!, caffeineMg: Math.max(0, Number(e.target.value) || 0) }
                                })
                              }
                              className="w-full font-mono font-bold bg-transparent outline-none"
                            />
                            <span className="text-slate-400">mg</span>
                          </label>
                          <label className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900">
                            <input
                              type="number"
                              min={0}
                              value={d.drinkInfo.volumeMl}
                              onChange={(e) =>
                                updateDraft(d.id, {
                                  drinkInfo: { ...d.drinkInfo!, volumeMl: Math.max(0, Number(e.target.value) || 0) }
                                })
                              }
                              className="w-full font-mono font-bold bg-transparent outline-none"
                            />
                            <span className="text-slate-400">ml</span>
                          </label>
                          <input
                            type="time"
                            value={d.time ?? '12:00'}
                            onChange={(e) => updateDraft(d.id, { time: e.target.value })}
                            className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 font-mono outline-none"
                          />
                        </div>
                      )}

                      {d.linkAction === 'gear' && d.gearInfo && (
                        <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/70 rounded-xl p-2 text-[11px]">
                          <input
                            type="text"
                            value={d.gearInfo.name}
                            onChange={(e) =>
                              updateDraft(d.id, { gearInfo: { ...d.gearInfo!, name: e.target.value } })
                            }
                            placeholder="装备名称"
                            className="flex-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 font-semibold outline-none"
                          />
                          <input
                            type="text"
                            value={d.gearInfo.categoryLabel}
                            onChange={(e) =>
                              updateDraft(d.id, { gearInfo: { ...d.gearInfo!, categoryLabel: e.target.value } })
                            }
                            placeholder="装备分类"
                            className="w-24 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 outline-none"
                          />
                        </div>
                      )}

                      {d.linkAction === 'consumable' && d.consumableInfo && (
                        <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/70 rounded-xl p-2 text-[11px]">
                          <input
                            type="text"
                            value={d.consumableInfo.name}
                            onChange={(e) =>
                              updateDraft(d.id, {
                                consumableInfo: { ...d.consumableInfo!, name: e.target.value }
                              })
                            }
                            placeholder="消耗品名称"
                            className="flex-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 font-semibold outline-none"
                          />
                          <select
                            value={d.consumableInfo.trackingMode}
                            onChange={(e) =>
                              updateDraft(d.id, {
                                consumableInfo: {
                                  ...d.consumableInfo!,
                                  trackingMode: e.target.value as 'daily' | 'usage'
                                }
                              })
                            }
                            className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 outline-none"
                          >
                            <option value="daily">按天折算</option>
                            <option value="usage">按次打卡</option>
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 自动识别出的 #标签 */}
                  {d.tags && d.tags.length > 0 && (
                    <div className="flex items-center gap-1 flex-wrap pt-0.5">
                      {d.tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[#3C5488] dark:text-[#6E88C4] text-[10px] font-bold"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* 底部确认入库栏 */}
      {drafts.length > 0 && (
        <div className="safe-pb bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            共 <span className="font-bold text-slate-900 dark:text-white">{drafts.length}</span> 条
            {drafts.some((d) => d.amountCents > 0) && (
              <>
                {' '}· 金额{' '}
                <span className="font-bold text-emerald-600">
                  {formatMoney(drafts.reduce((s, d) => s + d.amountCents, 0))}
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            disabled={committing}
            onClick={() => void handleCommitAll()}
            className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Check className="w-4 h-4" />
            {committing ? '写入中...' : '一键入库'}
          </button>
        </div>
      )}
    </div>
  );
}
