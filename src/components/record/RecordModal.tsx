import { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, Calendar, Coffee, Hash, Plus, Sparkles, Store, Trash2, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getMerchantAliasRules, getPreferences } from '../../db/database';
import type { Transaction, TransactionSnapshot } from '../../types';
import {
  createTransaction,
  deleteTransactionWithSnapshot,
  inspectTransactionLinks,
  normalizeTransactionTags,
  updateTransaction
} from '../../services/ledgerService';
import { buildCategoryTree } from '../../services/catalogService';
import { createDrinkLog, DRINK_PRESETS, type DrinkPreset } from '../../services/drinkService';
import { buildMerchantSuggestions, normalizeMerchantName } from '../../services/merchantService';
import { getLocalDateString, getLocalTimeString } from '../../utils/date';
import { centsToYuanString, evaluateCalculatorExpression } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { DynamicIcon } from '../common/DynamicIcon';
import { CalculatorKeypad } from './CalculatorKeypad';

const DRAFT_STORAGE_KEY = 'qingji_record_draft_v1';
const DEFAULT_TAG_SUGGESTIONS = ['旅行', '大促', '聚餐', '搬家', '送礼', '工作'];

type RecordTabType = 'expense' | 'income' | 'transfer' | 'refund';

interface RecordModalProps {
  isOpen: boolean;
  editingTx: Transaction | null;
  defaultTab?: RecordTabType;
  defaultCategoryId?: string;
  defaultAccountId?: string;
  onClose: () => void;
  onOpenAI: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
  onDeletedWithUndo?: (snapshot: TransactionSnapshot) => void;
}

export function RecordModal({
  isOpen,
  editingTx,
  defaultTab = 'expense',
  defaultCategoryId,
  defaultAccountId,
  onClose,
  onOpenAI,
  onToast,
  onDeletedWithUndo
}: RecordModalProps) {
  useModalBackHandler(isOpen, onClose, 'record');

  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const allTxs = useLiveQuery(() => db.transactions.toArray(), []) ?? [];
  const merchantAliasRules = useLiveQuery(() => getMerchantAliasRules(), []) ?? [];
  const prefs = useLiveQuery(() => getPreferences(), []);
  const scholarMode = prefs?.scholarMode ?? true;

  const [tab, setTab] = useState<RecordTabType>(defaultTab);
  const [expression, setExpression] = useState('');
  const [selectedParentId, setSelectedParentId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [date, setDate] = useState(getLocalDateString());
  const [merchant, setMerchant] = useState('');
  const [note, setNote] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [attachedDrinkPresetId, setAttachedDrinkPresetId] = useState<string | null>(null);
  const [showKeypad, setShowKeypad] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const quickDrinkPresets = useMemo<DrinkPreset[]>(
    () => DRINK_PRESETS.filter((p) => p.featured).slice(0, 4),
    []
  );

  // 1 秒高频常用记账模板（自动从最近支出提取最常记的 3 项 + 常用兜底，点一下自动填分类/账户/金额/备注）
  const quickExpenseTemplates = useMemo(() => {
    interface QuickTemplate {
      key: string;
      label: string;
      categoryId: string;
      accountId?: string;
      amountCents: number;
      merchant?: string;
      note: string;
      drinkPresetId?: string;
    }
    const freq = new Map<string, { count: number; latest: number; tpl: QuickTemplate }>();
    for (const tx of allTxs) {
      if (tx.type !== 'expense' || !tx.categoryId) continue;
      const cleanNote = tx.note.trim();
      if (!cleanNote || cleanNote.length > 14) continue;
      const k = `${tx.categoryId}::${cleanNote}`;
      const cur = freq.get(k);
      if (!cur) {
        freq.set(k, {
          count: 1,
          latest: tx.createdAt,
          tpl: {
            key: k,
            label: cleanNote,
            categoryId: tx.categoryId,
            accountId: tx.accountId ?? undefined,
            amountCents: tx.amountCents,
            merchant: tx.merchant,
            note: cleanNote
          }
        });
      } else {
        cur.count += 1;
        if (tx.createdAt > cur.latest) {
          cur.latest = tx.createdAt;
          cur.tpl.amountCents = tx.amountCents;
          cur.tpl.accountId = tx.accountId ?? cur.tpl.accountId;
        }
      }
    }
    const topFromHistory = Array.from(freq.values())
      .filter((x) => x.count >= 2)
      .sort((a, b) => b.count - a.count || b.latest - a.latest)
      .slice(0, 3)
      .map((x) => x.tpl);

    const defaults: QuickTemplate[] = [
      {
        key: 'tpl_coke_zero',
        label: '无糖可乐',
        categoryId: 'cat_s_fun_drink',
        amountCents: 350,
        merchant: '可口可乐',
        note: '无糖可口可乐 (500ml)',
        drinkPresetId: 'preset_coke_zero_500'
      },
      {
        key: 'tpl_lunch',
        label: '食堂三餐',
        categoryId: 'cat_s_daily_meals',
        amountCents: 1500,
        merchant: '食堂',
        note: '食堂'
      },
      {
        key: 'tpl_metro',
        label: '公共交通',
        categoryId: 'cat_s_daily_transit',
        amountCents: 400,
        note: '地铁公交'
      }
    ];

    const usedLabels = new Set(topFromHistory.map((t) => t.label));
    return [...topFromHistory, ...defaults.filter((d) => !usedLabels.has(d.label))].slice(0, 5);
  }, [allTxs]);

  const suggestedTags = useMemo(() => {
    const freq = new Map<string, number>();
    for (const tx of allTxs) {
      for (const t of tx.tags ?? []) {
        freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    const recent = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t);
    const merged: string[] = [];
    for (const t of [...recent, ...DEFAULT_TAG_SUGGESTIONS]) {
      if (!merged.includes(t)) merged.push(t);
      if (merged.length >= 10) break;
    }
    return merged;
  }, [allTxs]);

  const suggestedMerchants = useMemo(
    () => buildMerchantSuggestions(allTxs, categoryId || undefined, merchantAliasRules, 8),
    [allTxs, categoryId, merchantAliasRules]
  );

  const visibleAccounts = useMemo(() => {
    return accounts.filter(
      (a) =>
        !a.isArchived ||
        a.id === editingTx?.accountId ||
        a.id === editingTx?.toAccountId
    );
  }, [accounts, editingTx]);

  const categoryTree = useMemo(() => {
    const targetType = tab === 'income' ? 'income' : 'expense';
    return buildCategoryTree(categories, targetType, {
      keepCategoryId: editingTx?.categoryId
    });
  }, [categories, tab, editingTx]);

  const activeGroup = useMemo(() => {
    return categoryTree.find((g) => g.parent.id === selectedParentId) ?? categoryTree[0] ?? null;
  }, [categoryTree, selectedParentId]);

  const visibleSubCategories = useMemo(() => {
    if (!activeGroup) return [];
    return activeGroup.children.length > 0 ? activeGroup.children : [activeGroup.parent];
  }, [activeGroup]);

  // 初始化表单或恢复草稿
  useEffect(() => {
    if (!isOpen) return;
    setShowKeypad(true);
    setAttachedDrinkPresetId(null);

    if (editingTx) {
      const editTab: RecordTabType =
        editingTx.type === 'income' || editingTx.type === 'transfer' || editingTx.type === 'refund'
          ? editingTx.type
          : 'expense';
      setTab(editTab);
      setExpression(centsToYuanString(editingTx.amountCents, 2).replace(/\.00$/, ''));
      setCategoryId(editingTx.categoryId ?? '');
      setAccountId(editingTx.accountId ?? '');
      setToAccountId(editingTx.toAccountId ?? '');
      setDate(editingTx.date);
      setMerchant(editingTx.merchant ?? '');
      setNote(editingTx.note);
      setTags(editingTx.tags ?? []);
      setTagInput('');
      return;
    }

    // 若指定了快捷分类（例如「+ 记待报销」）或预设账户（例如账户操作抽屉「账户间转账」），直接定位
    if (defaultCategoryId || defaultAccountId) {
      setTab(defaultTab);
      setExpression('');
      setSelectedParentId('');
      setCategoryId(defaultCategoryId ?? '');
      setAccountId(defaultAccountId ?? '');
      setToAccountId('');
      setDate(getLocalDateString());
      setMerchant('');
      setNote('');
      setTags([]);
      setTagInput('');
      return;
    }

    // 新建模式：尝试恢复未提交草稿
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (raw) {
        const draft = JSON.parse(raw) as Partial<{
          tab: RecordTabType;
          expression: string;
          categoryId: string;
          accountId: string;
          toAccountId: string;
          date: string;
          merchant: string;
          note: string;
          tags: string[];
        }>;
        setTab(draft.tab ?? defaultTab);
        setExpression(draft.expression ?? '');
        setCategoryId(draft.categoryId ?? '');
        setAccountId(draft.accountId ?? '');
        setToAccountId(draft.toAccountId ?? '');
        setDate(draft.date ?? getLocalDateString());
        setMerchant(draft.merchant ?? '');
        setNote(draft.note ?? '');
        setTags(draft.tags ?? []);
        setTagInput('');
        return;
      }
    } catch {
      // ignore
    }

    setTab(defaultTab);
    setExpression('');
    setSelectedParentId('');
    setCategoryId('');
    setAccountId('');
    setToAccountId('');
    setDate(getLocalDateString());
    setMerchant('');
    setNote('');
    setTags([]);
    setTagInput('');
  }, [isOpen, editingTx, defaultTab, defaultCategoryId, defaultAccountId]);

  // 切换交易类型或离开奶茶咖啡分类时自动清理关联饮品，避免切回后误同步咖啡因
  useEffect(() => {
    if (tab !== 'expense' || categoryId !== 'cat_s_fun_drink') {
      setAttachedDrinkPresetId(null);
    }
  }, [tab, categoryId]);

  // 自动补全默认账户与默认分类
  useEffect(() => {
    if (!isOpen) return;
    if (!accountId && visibleAccounts.length > 0) {
      setAccountId(visibleAccounts[0].id);
    }
    if (tab === 'transfer' && (!toAccountId || toAccountId === accountId) && visibleAccounts.length > 1) {
      const alt = visibleAccounts.find((a) => a.id !== (accountId || visibleAccounts[0].id));
      if (alt) setToAccountId(alt.id);
    }
  }, [isOpen, visibleAccounts, accountId, toAccountId, tab]);

  useEffect(() => {
    if (!isOpen || tab === 'transfer' || categoryTree.length === 0) return;
    // 若当前已有合法 categoryId，自动同步其对应的一级大类
    const ownerGroup = categoryTree.find(
      (g) => g.parent.id === categoryId || g.children.some((ch) => ch.id === categoryId)
    );
    if (ownerGroup) {
      if (selectedParentId !== ownerGroup.parent.id) {
        setSelectedParentId(ownerGroup.parent.id);
      }
      return;
    }
    // 否则回退到当前选中的大类（或第一个大类）的第一个二级分类
    const targetGroup = categoryTree.find((g) => g.parent.id === selectedParentId) ?? categoryTree[0];
    setSelectedParentId(targetGroup.parent.id);
    const firstLeaf = targetGroup.children[0] ?? targetGroup.parent;
    setCategoryId(firstLeaf.id);
  }, [isOpen, tab, categoryTree, categoryId, selectedParentId]);

  // 新建模式下暂存未提交草稿，防刷新丢数据
  useEffect(() => {
    if (!isOpen || editingTx) return;
    try {
      if (expression || note || merchant || tags.length > 0) {
        localStorage.setItem(
          DRAFT_STORAGE_KEY,
          JSON.stringify({ tab, expression, categoryId, accountId, toAccountId, date, merchant, note, tags })
        );
      } else {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }, [isOpen, editingTx, tab, expression, categoryId, accountId, toAccountId, date, merchant, note, tags]);

  if (!isOpen) return null;

  const toggleTag = (raw: string) => {
    const cleaned = raw.trim().replace(/^#+/, '').trim().slice(0, 16);
    if (!cleaned) return;
    setTags((prev) => {
      if (prev.includes(cleaned)) return prev.filter((t) => t !== cleaned);
      if (prev.length >= 6) {
        onToast('单笔账单最多添加 6 个标签', 'info');
        return prev;
      }
      return [...prev, cleaned];
    });
  };

  const commitTagInput = () => {
    const cleaned = tagInput.trim().replace(/^#+/, '').trim().slice(0, 16);
    if (!cleaned) return;
    if (!tags.includes(cleaned)) {
      if (tags.length >= 6) {
        onToast('单笔账单最多添加 6 个标签', 'info');
        return;
      }
      setTags((prev) => [...prev, cleaned]);
    }
    setTagInput('');
  };

  const handleEvaluateOnly = () => {
    const res = evaluateCalculatorExpression(expression);
    if (!res.ok) {
      onToast(res.error, 'error');
      return;
    }
    setExpression(centsToYuanString(res.cents, 2).replace(/\.00$/, ''));
  };

  const handleSubmit = async (keepOpen: boolean) => {
    const evalRes = evaluateCalculatorExpression(expression);
    if (!evalRes.ok) {
      onToast(evalRes.error, 'error');
      return;
    }
    if (!accountId) {
      onToast('请先选择账户', 'error');
      return;
    }
    if (tab === 'transfer' && (!toAccountId || toAccountId === accountId)) {
      onToast('请选择不同的转入账户', 'error');
      return;
    }
    if (tab !== 'transfer' && !categoryId) {
      onToast('请选择分类', 'error');
      return;
    }

    setSubmitting(true);
    const finalTags = normalizeTransactionTags(tagInput.trim() ? [...tags, tagInput] : tags);
    const finalMerchant =
      tab === 'expense' || tab === 'refund'
        ? normalizeMerchantName(merchant, merchantAliasRules)
        : undefined;
    try {
      if (editingTx) {
        await updateTransaction(editingTx.id, {
          type: tab,
          amountCents: evalRes.cents,
          categoryId: tab === 'transfer' ? undefined : categoryId,
          accountId,
          toAccountId: tab === 'transfer' ? toAccountId : null,
          date,
          merchant: finalMerchant ?? '',
          note,
          tags: finalTags ?? []
        });
        onToast('修改已保存', 'success');
        onClose();
      } else {
        const nowTime = getLocalTimeString();
        const createdTx = await createTransaction({
          type: tab,
          amountCents: evalRes.cents,
          categoryId: tab === 'transfer' ? undefined : categoryId,
          accountId,
          toAccountId: tab === 'transfer' ? toAccountId : null,
          date,
          time: nowTime,
          merchant: finalMerchant,
          note,
          tags: finalTags,
          source: 'manual'
        });

        // 若记录「奶茶咖啡」时勾选了快捷饮品预设，同步写入咖啡因代谢曲线（绝不重复记账）
        let syncedDrinkName: string | null = null;
        if (tab === 'expense' && categoryId === 'cat_s_fun_drink' && attachedDrinkPresetId) {
          const preset = quickDrinkPresets.find((p) => p.id === attachedDrinkPresetId);
          if (preset) {
            await createDrinkLog({
              name: note.trim() || preset.name,
              brand: preset.brand,
              category: preset.category,
              date,
              time: nowTime,
              caffeineMg: preset.caffeineMg,
              volumeMl: preset.volumeMl,
              priceCents: evalRes.cents,
              healthTier: preset.healthTier,
              sugarG: preset.sugarG,
              sugarLevel: preset.sugarLevel,
              linkedTransactionId: createdTx.id,
              syncToLedger: false
            });
            syncedDrinkName = `${preset.caffeineMg}mg`;
          }
        }
        try {
          localStorage.removeItem(DRAFT_STORAGE_KEY);
        } catch {
          // ignore
        }
        let successToast = keepOpen ? '已记一笔，请继续' : '记账成功';
        if (syncedDrinkName) {
          successToast = `记账成功，已同步 +${syncedDrinkName} 咖啡因代谢 ☕`;
        } else if (scholarMode && !keepOpen) {
          if (tab === 'expense' && categoryId === 'cat_s_fun_drink') {
            successToast = '续命燃料 +1，愿今天实验一次跑通 ☕';
          } else if (tab === 'expense' && categoryId === 'cat_s_other_reimburse') {
            successToast = '已记入待报销清单，祝财务处早日打款 🧾';
          } else if (tab === 'expense' && categoryId === 'cat_s_fixed_software') {
            successToast = '科研基建 +1，生产力拉满 ⚡';
          } else if (tab === 'income' && (categoryId === 'cat_s_inc_stipend' || categoryId === 'cat_s_inc_bonus')) {
            successToast = '经费到账！科研动力 +100% 🎓';
          }
        }
        onToast(successToast, 'success');
        if (keepOpen) {
          setExpression('');
          setMerchant('');
          setNote('');
          setTags([]);
          setTagInput('');
          setAttachedDrinkPresetId(null);
        } else {
          onClose();
        }
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingTx) return;
    setSubmitting(true);
    try {
      const inspection = await inspectTransactionLinks(editingTx.id);
      if (inspection.isReimbursedExpense || inspection.isReimburseRefundTx) {
        onToast('该流水关联了已完成的报销记录，请先在报销管理中撤销到账后再删除', 'error');
        return;
      }
      if (inspection.totalCrossModuleLinks > 0) {
        const parts: string[] = [];
        if (inspection.drinkLogCount > 0) parts.push(`${inspection.drinkLogCount} 条饮品记录`);
        if (inspection.consumableCount > 0) parts.push(`${inspection.consumableCount} 件消耗品`);
        if (inspection.gearCount > 0) parts.push(`${inspection.gearCount} 件装备资产`);
        if (inspection.invoiceCount > 0) parts.push(`${inspection.invoiceCount} 张发票`);
        if (inspection.wishlistCount > 0) parts.push(`${inspection.wishlistCount} 条冷静心愿`);
        const ok = window.confirm(
          `该流水关联了 ${parts.join('、')}，删除后将自动解除关联（不会删除原记录），是否继续？`
        );
        if (!ok) return;
      }
      const snapshot = await deleteTransactionWithSnapshot(editingTx.id);
      onClose();
      onDeletedWithUndo?.(snapshot);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const tabItems: Array<{ id: RecordTabType; label: string; activeColor: string }> = [
    { id: 'expense', label: '支出', activeColor: 'bg-rose-500 text-white' },
    { id: 'income', label: '收入', activeColor: 'bg-emerald-500 text-white' },
    { id: 'transfer', label: '转账', activeColor: 'bg-blue-500 text-white' },
    { id: 'refund', label: '退款', activeColor: 'bg-amber-500 text-white' }
  ];

  const amountColor =
    tab === 'expense'
      ? 'text-rose-500'
      : tab === 'income'
        ? 'text-emerald-500'
        : tab === 'refund'
          ? 'text-amber-500'
          : 'text-blue-500';

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-50 dark:bg-slate-950 app-viewport">
      {/* 顶部栏 */}
      <div className="safe-pt bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-1.5">
        <button
          type="button"
          onClick={onClose}
          className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          aria-label="关闭"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl gap-0.5 shrink-0">
          {tabItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition ${
                tab === item.id
                  ? item.activeColor
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {editingTx ? (
          <button
            type="button"
            disabled={submitting}
            onClick={handleDelete}
            className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50"
            aria-label="删除"
          >
            <Trash2 className="w-5 h-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenAI();
            }}
            className="shrink-0 whitespace-nowrap px-2.5 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-300 text-xs font-semibold flex items-center gap-1"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            AI快记
          </button>
        )}
      </div>

      {/* 金额显示区（禁用 input，点击自动展开自研键盘并失焦系统键盘） */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          (document.activeElement as HTMLElement | null)?.blur();
          setShowKeypad(true);
        }}
        className="bg-white dark:bg-slate-900 px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 cursor-pointer"
      >
        <div className="min-w-0">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-200 truncate">
            {tab === 'transfer'
              ? '账户划转（不计日常收支）'
              : activeGroup
                ? `${activeGroup.parent.name} · ${visibleSubCategories.find((c) => c.id === categoryId)?.name ?? ''}`
                : '请选择分类'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {tab === 'refund'
              ? '退款将冲减该支出分类净支出'
              : editingTx && editingTx.source !== 'manual'
                ? `来源：${
                    editingTx.source === 'ai'
                      ? 'AI 快记'
                      : editingTx.source === 'wechat'
                        ? '微信账单导入'
                        : editingTx.source === 'alipay'
                          ? '支付宝账单导入'
                          : editingTx.source === 'jinsha'
                            ? '鲸鲨账单导入'
                            : editingTx.source === 'csv'
                              ? 'CSV 导入'
                              : editingTx.source
                  }`
                : '支持在底部键盘直接加减计算'}
          </div>
        </div>
        <div className={`text-3xl font-extrabold tracking-tight tabular-nums shrink-0 ${amountColor}`}>
          <span className="text-lg mr-0.5 font-bold">¥</span>
          {expression || '0.00'}
        </div>
      </div>

      {/* 中间滚动区：规整卡片式布局（彻底消除横向隐藏和留白割裂感） */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3">
        {/* 1 秒常用记账模板（仅新建支出时显示，不打扰修改或转账） */}
        {!editingTx && tab === 'expense' && quickExpenseTemplates.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <span className="text-[10px] font-bold text-slate-400 shrink-0">常用:</span>
            {quickExpenseTemplates.map((tpl) => (
              <button
                key={tpl.key}
                type="button"
                onClick={() => {
                  setCategoryId(tpl.categoryId);
                  if (tpl.accountId && visibleAccounts.some((a) => a.id === tpl.accountId)) {
                    setAccountId(tpl.accountId);
                  }
                  setExpression(centsToYuanString(tpl.amountCents, 2).replace(/\.00$/, ''));
                  setMerchant(tpl.merchant ?? '');
                  setNote(tpl.note);
                  setAttachedDrinkPresetId(tpl.drinkPresetId ?? null);
                  setShowKeypad(true);
                }}
                className="shrink-0 px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 active:scale-95 transition"
              >
                {tpl.label}{' '}
                <span className="text-slate-400 font-mono">
                  ¥{centsToYuanString(tpl.amountCents, 2).replace(/\.00$/, '')}
                </span>
              </button>
            ))}
          </div>
        )}

        {tab === 'transfer' ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 shadow-sm border border-slate-100 dark:border-slate-800 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-2">转出账户</label>
              <div className="flex flex-wrap gap-2">
                {visibleAccounts.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => setAccountId(acc.id)}
                    className={`px-3 py-2 rounded-xl text-sm font-medium border transition flex items-center gap-1.5 ${
                      accountId === acc.id
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <DynamicIcon name={acc.icon} className="w-4 h-4" style={{ color: acc.color }} />
                    {acc.name}
                    {acc.isArchived && <span className="text-[10px] text-slate-400">(已归档)</span>}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => {
                  const tmp = accountId;
                  setAccountId(toAccountId);
                  setToAccountId(tmp);
                }}
                className="p-2 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 active:scale-95"
                title="交换转入转出账户"
              >
                <ArrowRightLeft className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500 mb-2">转入账户（还信用卡请选信用卡账户）</label>
              <div className="flex flex-wrap gap-2">
                {visibleAccounts.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    disabled={acc.id === accountId}
                    onClick={() => setToAccountId(acc.id)}
                    className={`px-3 py-2 rounded-xl text-sm font-medium border transition flex items-center gap-1.5 disabled:opacity-40 ${
                      toAccountId === acc.id
                        ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <DynamicIcon name={acc.icon} className="w-4 h-4" style={{ color: acc.color }} />
                    {acc.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-3 border border-slate-200/70 dark:border-slate-800 shadow-sm space-y-3">
            {/* 一级大类规整全显网格（支出 3×2、收入 4×1，永不把选中项藏在滚动条外） */}
            <div className={`grid gap-1.5 ${categoryTree.length <= 4 ? 'grid-cols-4' : 'grid-cols-3'}`}>
              {categoryTree.map((group) => {
                const isParentActive = activeGroup?.parent.id === group.parent.id;
                return (
                  <button
                    key={group.parent.id}
                    type="button"
                    onClick={() => {
                      setSelectedParentId(group.parent.id);
                      const firstSub = group.children[0] ?? group.parent;
                      setCategoryId(firstSub.id);
                      (document.activeElement as HTMLElement | null)?.blur();
                      setShowKeypad(true);
                    }}
                    className={`py-2 px-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition border ${
                      isParentActive
                        ? 'text-white border-transparent shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200/60 dark:border-slate-700/70 text-slate-600 dark:text-slate-300'
                    }`}
                    style={isParentActive ? { backgroundColor: group.parent.color } : undefined}
                  >
                    <DynamicIcon
                      name={group.parent.icon}
                      className="w-3.5 h-3.5 shrink-0"
                      style={isParentActive ? { color: '#fff' } : { color: group.parent.color }}
                    />
                    <span className="truncate">{group.parent.name}</span>
                  </button>
                );
              })}
            </div>

            {/* 分隔细线 + 二级分类对称 4 列网格 */}
            <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-4 gap-2">
              {visibleSubCategories.map((cat) => {
                const active = categoryId === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setCategoryId(cat.id);
                      (document.activeElement as HTMLElement | null)?.blur();
                      setShowKeypad(true);
                    }}
                    className={`flex flex-col items-center gap-1.5 py-2 px-1 rounded-xl active:scale-95 transition ${
                      active ? 'bg-slate-50 dark:bg-slate-800/80' : ''
                    }`}
                  >
                    <div
                      className={`w-10 h-10 rounded-2xl flex items-center justify-center transition ${
                        active
                          ? 'ring-2 ring-offset-2 ring-emerald-500 dark:ring-offset-slate-900 shadow-sm'
                          : 'bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700/60'
                      }`}
                      style={active ? { backgroundColor: cat.color, color: '#fff' } : { color: cat.color }}
                    >
                      <DynamicIcon name={cat.icon} className="w-5 h-5" />
                    </div>
                    <span
                      className={`text-[11px] truncate max-w-full ${
                        active ? 'font-bold text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {cat.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 仅在新建「奶茶咖啡」支出时出现：可选 1 秒同步计入咖啡因代谢曲线 */}
        {!editingTx && tab === 'expense' && categoryId === 'cat_s_fun_drink' && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl px-3 py-2.5 border border-slate-200/70 dark:border-slate-800 shadow-sm space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                <Coffee className="w-3.5 h-3.5 text-[#3C5488] dark:text-[#6E88C4]" />
                顺便计入咖啡因曲线？（可选）
              </span>
              {attachedDrinkPresetId && (
                <button
                  type="button"
                  onClick={() => setAttachedDrinkPresetId(null)}
                  className="text-slate-400"
                >
                  取消同步
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {quickDrinkPresets.map((p) => {
                const active = attachedDrinkPresetId === p.id;
                const shortTitle = p.name
                  .replace(/\s*\([^)]*\)/g, '')
                  .replace(/^无糖可口可乐$/, '无糖可乐')
                  .replace(/^瑞幸\s+生椰拿铁$/, '生椰拿铁')
                  .replace(/^霸王茶姬\s+伯牙绝弦$/, '伯牙绝弦')
                  .replace(/\s+/g, '');
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setAttachedDrinkPresetId(active ? null : p.id)}
                    className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${
                      active
                        ? 'border-[#3C5488] bg-[#3C5488]/10 text-[#3C5488] dark:border-[#6E88C4] dark:text-[#9AB2E6]'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {shortTitle} {p.caffeineMg}mg
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 账户、日期与备注统一收口卡片 */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-3 border border-slate-200/70 dark:border-slate-800 shadow-sm space-y-2.5">
          {tab !== 'transfer' && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-400 px-0.5">
                {tab === 'income' || tab === 'refund' ? '收款账户' : '付款账户'}
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {visibleAccounts.map((acc) => {
                  const active = accountId === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => setAccountId(acc.id)}
                      className={`shrink-0 px-2.5 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition ${
                        active
                          ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200/80 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <DynamicIcon name={acc.icon} className="w-3.5 h-3.5" style={{ color: acc.color }} />
                      {acc.name}
                      {acc.isArchived ? ' (归档)' : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 日期与备注行（备注聚焦自动收起自研键盘防双键盘打架） */}
          <div className={`flex items-center gap-2 ${tab !== 'transfer' ? 'pt-2 border-t border-slate-100 dark:border-slate-800' : ''}`}>
            <label className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200">
              <Calendar className="w-3.5 h-3.5 text-emerald-500" />
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="bg-transparent outline-none text-xs w-[106px]"
              />
            </label>
            <input
              type="text"
              value={note}
              onFocus={() => setShowKeypad(false)}
              onChange={(e) => setNote(e.target.value)}
              placeholder="写点备注（商户、事由）..."
              className="flex-1 min-w-0 bg-slate-50 dark:bg-slate-800/70 px-3 py-1.5 rounded-xl text-xs outline-none text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
            />
            {!showKeypad && (
              <button
                type="button"
                onClick={() => {
                  (document.activeElement as HTMLElement | null)?.blur();
                  setShowKeypad(true);
                }}
                className="shrink-0 px-2.5 py-1.5 rounded-xl bg-emerald-500 text-white text-xs font-semibold"
              >
                键盘
              </button>
            )}
          </div>

          {/* 商户 / 品牌 / 小店 / 软件游戏（仅支出/退款展示，选填且带历史高频快捷芯片） */}
          {(tab === 'expense' || tab === 'refund') && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <span className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400">
                  <Store className="w-3 h-3 text-emerald-500" />
                  商户
                </span>
                <input
                  type="text"
                  value={merchant}
                  onFocus={() => setShowKeypad(false)}
                  onChange={(e) => setMerchant(e.target.value)}
                  placeholder="选填：如 食堂 / 瑞幸 / 大牛牛肉面 / Steam"
                  className="flex-1 min-w-0 bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1 rounded-lg text-[11px] outline-none text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
                />
                {merchant.trim() && (
                  <button
                    type="button"
                    onClick={() => setMerchant('')}
                    className="shrink-0 p-1 text-slate-400 hover:text-slate-600"
                    aria-label="清空商户"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {suggestedMerchants.map((m) => {
                  const active = merchant.trim() === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMerchant(active ? '' : m)}
                      className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium transition ${
                        active
                          ? 'bg-emerald-500 text-white font-bold'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-emerald-50 dark:hover:bg-emerald-950 hover:text-emerald-600'
                      }`}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 专项事件 #标签（旅行、618、搬家等跨分类汇总） */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-slate-400">
                <Hash className="w-3 h-3 text-indigo-500" />
                标签
              </span>
              {tags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => toggleTag(t)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500 text-white text-[11px] font-bold"
                >
                  #{t}
                  <X className="w-3 h-3" />
                </button>
              ))}
              <div className="flex items-center gap-1 flex-1 min-w-[110px]">
                <input
                  type="text"
                  value={tagInput}
                  onFocus={() => setShowKeypad(false)}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitTagInput();
                    }
                  }}
                  placeholder="输新标签如 云南旅行"
                  className="flex-1 min-w-0 bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1 rounded-lg text-[11px] outline-none text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
                />
                {tagInput.trim() && (
                  <button
                    type="button"
                    onClick={commitTagInput}
                    className="shrink-0 p-1 rounded-lg bg-indigo-500 text-white"
                    aria-label="添加标签"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {suggestedTags
                .filter((s) => !tags.includes(s))
                .map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => toggleTag(s)}
                    className="shrink-0 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-medium hover:bg-indigo-50 dark:hover:bg-indigo-950 hover:text-indigo-600 transition"
                  >
                    + #{s}
                  </button>
                ))}
            </div>
          </div>
        </div>
      </div>

      {/* 底部自研计算器键盘 */}
      {showKeypad && (
        <CalculatorKeypad
          expression={expression}
          onChange={setExpression}
          onEvaluate={handleEvaluateOnly}
          onSubmit={handleSubmit}
          isEditing={Boolean(editingTx)}
          disabled={submitting}
        />
      )}
    </div>
  );
}
