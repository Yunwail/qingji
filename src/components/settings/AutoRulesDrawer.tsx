import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Edit3, Plus, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import type {
  AutoBookkeepingRule,
  AutoRuleMatchField,
  AutoRuleTxType,
  Category,
  ReimburseStage
} from '../../types';
import { saveAutoBookkeepingRules } from '../../db/database';
import { AUTO_BOOKKEEPING_RULE_TEMPLATES, normalizeAutoRuleKeywords } from '../../services/autoRuleService';
import { buildCategoryTree, formatCategoryDisplayName } from '../../services/catalogService';
import { generateId, normalizeTransactionTags } from '../../services/ledgerService';
import { REIMBURSE_STAGE_LABELS, REIMBURSE_STAGES } from '../../services/reimburseService';

interface AutoRulesDrawerProps {
  rules: AutoBookkeepingRule[];
  categories: Category[];
  onClose: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function AutoRulesDrawer({ rules, categories, onClose, onToast }: AutoRulesDrawerProps) {
  const sortedRules = useMemo(
    () => [...rules].sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt),
    [rules]
  );
  const expenseTree = useMemo(() => buildCategoryTree(categories, 'expense'), [categories]);
  const incomeTree = useMemo(() => buildCategoryTree(categories, 'income'), [categories]);
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [keyword, setKeyword] = useState('');
  const [matchField, setMatchField] = useState<AutoRuleMatchField>('both');
  const [txType, setTxType] = useState<AutoRuleTxType>('expense');
  const [canonicalMerchant, setCanonicalMerchant] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [markReimburse, setMarkReimburse] = useState(false);
  const [reimburseStage, setReimburseStage] = useState<ReimburseStage>('unbilled');
  const [saving, setSaving] = useState(false);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setKeyword('');
    setMatchField('both');
    setTxType('expense');
    setCanonicalMerchant('');
    setCategoryId('');
    setTagsText('');
    setMarkReimburse(false);
    setReimburseStage('unbilled');
  };

  const startEdit = (r: AutoBookkeepingRule) => {
    setEditingId(r.id);
    setName(r.name);
    setKeyword(r.keyword);
    setMatchField(r.matchField);
    setTxType(r.txType);
    setCanonicalMerchant(r.canonicalMerchant ?? '');
    setCategoryId(r.categoryId ?? '');
    setTagsText((r.tags ?? []).join(' '));
    setMarkReimburse(Boolean(r.markReimburse));
    setReimburseStage(r.reimburseStage ?? 'unbilled');
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = name.trim();
    const cleanedKw = keyword.trim();
    if (!cleanedName) {
      onToast('请填写规则名称', 'error');
      return;
    }
    if (normalizeAutoRuleKeywords(cleanedKw).length === 0) {
      onToast('请填写至少一个有效关键词（多个用 | 分隔）', 'error');
      return;
    }

    const parsedTags = normalizeTransactionTags(
      tagsText
        .split(/[\s,，#]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    );

    if (!canonicalMerchant.trim() && !categoryId && !parsedTags?.length && !markReimburse) {
      onToast('请至少配置一项规则动作（商户、分类、标签或待报销）', 'error');
      return;
    }

    setSaving(true);
    try {
      const now = Date.now();
      let nextList: AutoBookkeepingRule[];
      if (editingId) {
        nextList = sortedRules.map((r) =>
          r.id === editingId
            ? {
                ...r,
                name: cleanedName,
                keyword: cleanedKw,
                matchField,
                txType,
                canonicalMerchant: canonicalMerchant.trim() || undefined,
                categoryId: categoryId || undefined,
                tags: parsedTags,
                markReimburse: txType === 'income' ? false : markReimburse,
                reimburseStage: txType !== 'income' && markReimburse ? reimburseStage : undefined,
                updatedAt: now
              }
            : r
        );
      } else {
        const nextPriority = sortedRules.length > 0 ? Math.max(...sortedRules.map((r) => r.priority)) + 1 : 1;
        const newRule: AutoBookkeepingRule = {
          id: generateId('rule'),
          name: cleanedName,
          keyword: cleanedKw,
          matchField,
          txType,
          canonicalMerchant: canonicalMerchant.trim() || undefined,
          categoryId: categoryId || undefined,
          tags: parsedTags,
          markReimburse: txType === 'income' ? false : markReimburse,
          reimburseStage: txType !== 'income' && markReimburse ? reimburseStage : undefined,
          enabled: true,
          priority: nextPriority,
          createdAt: now,
          updatedAt: now
        };
        nextList = [...sortedRules, newRule];
      }
      await saveAutoBookkeepingRules(nextList);
      onToast(editingId ? '规则已更新' : '已添加自动记账规则', 'success');
      resetForm();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (id: string) => {
    const now = Date.now();
    const next = sortedRules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled, updatedAt: now } : r));
    await saveAutoBookkeepingRules(next);
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sortedRules.length) return;
    const reordered = [...sortedRules];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    const now = Date.now();
    const normalized = reordered.map((r, idx) => ({ ...r, priority: idx + 1, updatedAt: now }));
    await saveAutoBookkeepingRules(normalized);
  };

  const handleDelete = async (id: string) => {
    const next = sortedRules.filter((r) => r.id !== id).map((r, idx) => ({ ...r, priority: idx + 1 }));
    await saveAutoBookkeepingRules(next);
    if (editingId === id) resetForm();
    onToast('已删除规则', 'info');
  };

  const handleAddTemplate = async (tplIndex: number) => {
    const tpl = AUTO_BOOKKEEPING_RULE_TEMPLATES[tplIndex];
    if (!tpl) return;
    if (sortedRules.some((r) => r.name === tpl.name)) {
      onToast(`规则「${tpl.name}」已存在`, 'info');
      return;
    }
    const now = Date.now();
    const nextPriority = sortedRules.length > 0 ? Math.max(...sortedRules.map((r) => r.priority)) + 1 : 1;
    const newRule: AutoBookkeepingRule = {
      id: generateId('rule'),
      name: tpl.name,
      keyword: tpl.keyword,
      matchField: tpl.matchField,
      txType: tpl.txType,
      canonicalMerchant: tpl.canonicalMerchant,
      categoryId: tpl.categoryId,
      tags: tpl.tags,
      markReimburse: tpl.markReimburse,
      reimburseStage: tpl.reimburseStage,
      enabled: true,
      priority: nextPriority,
      createdAt: now,
      updatedAt: now
    };
    await saveAutoBookkeepingRules([...sortedRules, newRule]);
    onToast(`已导入示例规则「${tpl.name}」`, 'success');
  };

  const renderCategoryOptions = () => {
    const groups =
      txType === 'income'
        ? incomeTree
        : txType === 'expense'
          ? expenseTree
          : [...expenseTree, ...incomeTree];
    return groups.map((g) => (
      <optgroup key={g.parent.id} label={`${g.parent.type === 'income' ? '[收入] ' : ''}${g.parent.name}`}>
        {(g.children.length > 0 ? g.children : [g.parent]).map((cat) => (
          <option key={cat.id} value={cat.id}>
            {g.parent.name} / {cat.name}
          </option>
        ))}
      </optgroup>
    ));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[88vh] flex flex-col space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Wand2 className="w-4 h-4 text-emerald-500" />
            <h3 className="font-bold text-base">自动记账规则</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-400" aria-label="关闭">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          按优先级从上到下匹配第一条启用规则：导入微信/支付宝账单时自动归类；手动记账时弹出建议条供一键应用（绝不静默覆盖）。
        </div>

        <div className="flex-1 overflow-y-auto space-y-3 pr-0.5">
          {/* 新增 / 编辑表单 */}
          <form
            onSubmit={(e) => void handleSaveRule(e)}
            className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                {editingId ? '编辑规则' : '新建规则'}
              </span>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-[11px] text-slate-400 hover:text-slate-600"
                >
                  取消编辑
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="规则名（如 瑞幸自动归类）"
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
              <input
                type="text"
                required
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="关键词，多个用 | 分隔"
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={matchField}
                onChange={(e) => setMatchField(e.target.value as AutoRuleMatchField)}
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              >
                <option value="both">匹配：商户 + 备注</option>
                <option value="merchant">仅匹配商户名</option>
                <option value="note">仅匹配备注</option>
              </select>
              <select
                value={txType}
                onChange={(e) => {
                  const next = e.target.value as AutoRuleTxType;
                  setTxType(next);
                  if (next === 'income') setMarkReimburse(false);
                }}
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              >
                <option value="expense">适用：仅支出</option>
                <option value="income">适用：仅收入</option>
                <option value="all">适用：收支通用</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={canonicalMerchant}
                onChange={(e) => setCanonicalMerchant(e.target.value)}
                placeholder="归并商户名（选填）"
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              >
                <option value="">不改分类（选填）</option>
                {renderCategoryOptions()}
              </select>
            </div>

            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="附加标签（空格或逗号分隔，选填，如 课题组 咖啡）"
              className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
            />

            {txType !== 'income' && (
              <div className="flex items-center justify-between gap-2 px-1">
                <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={markReimburse}
                    onChange={(e) => setMarkReimburse(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  自动标为待报销
                </label>
                {markReimburse && (
                  <select
                    value={reimburseStage}
                    onChange={(e) => setReimburseStage(e.target.value as ReimburseStage)}
                    className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] outline-none"
                  >
                    {REIMBURSE_STAGES.map((st) => (
                      <option key={st} value={st}>
                        {REIMBURSE_STAGE_LABELS[st]}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={saving}
              className="w-full py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              {editingId ? '保存修改' : '添加自动规则'}
            </button>
          </form>

          {/* 可选示例模板 */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-400 flex items-center gap-1 px-0.5">
              <Sparkles className="w-3 h-3 text-amber-500" />
              快速添加示例规则（点击即用）：
            </div>
            <div className="flex flex-wrap gap-1.5">
              {AUTO_BOOKKEEPING_RULE_TEMPLATES.map((tpl, idx) => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => void handleAddTemplate(idx)}
                  className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 hover:text-emerald-600 transition"
                >
                  + {tpl.name}
                </button>
              ))}
            </div>
          </div>

          {/* 已有规则列表 */}
          <div className="space-y-2">
            {sortedRules.length === 0 ? (
              <div className="text-center text-xs text-slate-400 py-6">
                暂无自动记账规则，可在上方新建或从示例一键导入
              </div>
            ) : (
              sortedRules.map((rule, idx) => (
                <div
                  key={rule.id}
                  className={`p-3 rounded-2xl border text-xs space-y-1.5 transition ${
                    rule.enabled
                      ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                      : 'bg-slate-50 dark:bg-slate-800/40 border-slate-100 dark:border-slate-800/60 opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                        #{idx + 1}
                      </span>
                      <span className="font-bold text-slate-900 dark:text-white truncate">{rule.name}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleToggleEnabled(rule.id)}
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                          rule.enabled
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                            : 'bg-slate-200 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
                        }`}
                      >
                        {rule.enabled ? '启用' : '停用'}
                      </button>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void handleMove(idx, -1)}
                        className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                        aria-label="上移优先级"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === sortedRules.length - 1}
                        onClick={() => void handleMove(idx, 1)}
                        className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                        aria-label="下移优先级"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(rule)}
                        className="p-1 text-slate-400 hover:text-emerald-600"
                        aria-label="编辑规则"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(rule.id)}
                        className="p-1 text-slate-400 hover:text-rose-500"
                        aria-label="删除规则"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-1.5 items-center">
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">
                      {rule.keyword}
                    </span>
                    <span>→</span>
                    {rule.canonicalMerchant && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                        商户:{rule.canonicalMerchant}
                      </span>
                    )}
                    {rule.categoryId && (
                      <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[10px] font-semibold">
                        {formatCategoryDisplayName(rule.categoryId, categoryMap)}
                      </span>
                    )}
                    {(rule.tags ?? []).map((t) => (
                      <span
                        key={t}
                        className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 text-[10px] font-semibold"
                      >
                        #{t}
                      </span>
                    ))}
                    {rule.markReimburse && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                        待报销
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
