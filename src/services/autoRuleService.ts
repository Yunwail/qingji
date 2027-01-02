import type {
  AIDraftItem,
  AutoBookkeepingRule,
  AutoRuleMatchField,
  AutoRuleTxType,
  Category,
  ReimburseStage
} from '../types';
import { normalizeTransactionTags } from './ledgerService';

export interface AutoRuleSampleTemplate {
  name: string;
  keyword: string;
  matchField: AutoRuleMatchField;
  txType: AutoRuleTxType;
  canonicalMerchant?: string;
  categoryId?: string;
  tags?: string[];
  markReimburse?: boolean;
  reimburseStage?: ReimburseStage;
}

export const AUTO_BOOKKEEPING_RULE_TEMPLATES: AutoRuleSampleTemplate[] = [
  {
    name: '瑞幸咖啡自动归类',
    keyword: '瑞幸|luckin',
    matchField: 'both',
    txType: 'expense',
    canonicalMerchant: '瑞幸',
    categoryId: 'cat_s_fun_drink',
    tags: ['咖啡']
  },
  {
    name: '课题组实验耗材待报销',
    keyword: '试剂|离心管|容量瓶|烧杯|耗材|课题组',
    matchField: 'both',
    txType: 'expense',
    categoryId: 'cat_s_other_reimburse',
    tags: ['课题组'],
    markReimburse: true,
    reimburseStage: 'unbilled'
  },
  {
    name: '地铁公交自动归类',
    keyword: '地铁|乘车码|公交|通卡',
    matchField: 'both',
    txType: 'expense',
    categoryId: 'cat_s_daily_transit'
  },
  {
    name: '课题组津贴收入',
    keyword: '津贴|助学金|劳务费|奖学金',
    matchField: 'both',
    txType: 'income',
    categoryId: 'cat_s_inc_stipend'
  }
];

/** 将用 "|" 分隔的关键词规范化为去空字符串列表 */
export function normalizeAutoRuleKeywords(keyword: string): string[] {
  return keyword
    .split('|')
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
}

/**
 * 按 priority 升序（同优先级按 createdAt 升序）匹配第一条启用的自动记账规则。
 * 大小写不敏感子串匹配。
 */
export function matchAutoBookkeepingRule(
  input: {
    merchant?: string;
    note?: string;
    type: 'expense' | 'income';
  },
  rules: AutoBookkeepingRule[]
): AutoBookkeepingRule | null {
  if (!rules || rules.length === 0) return null;

  const merchantText = (input.merchant ?? '').trim().toLowerCase();
  const noteText = (input.note ?? '').trim().toLowerCase();
  if (!merchantText && !noteText) return null;

  const enabledRules = rules
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);

  for (const rule of enabledRules) {
    if (rule.txType !== 'all' && rule.txType !== input.type) {
      continue;
    }
    const keywords = normalizeAutoRuleKeywords(rule.keyword);
    if (keywords.length === 0) continue;

    const haystacks: string[] = [];
    if (rule.matchField === 'merchant' || rule.matchField === 'both') {
      if (merchantText) haystacks.push(merchantText);
    }
    if (rule.matchField === 'note' || rule.matchField === 'both') {
      if (noteText) haystacks.push(noteText);
    }
    if (haystacks.length === 0) continue;

    const hit = keywords.some((kw) => {
      const kwLower = kw.toLowerCase();
      return haystacks.some((h) => h.includes(kwLower));
    });
    if (hit) return rule;
  }

  return null;
}

export interface AutoRuleDraftInput {
  type: 'expense' | 'income';
  merchant?: string;
  categoryId?: string;
  tags?: string[];
  reimburseStatus?: 'pending' | 'reimbursed';
  reimburseStage?: ReimburseStage;
}

export interface AutoRuleAppliedDraft {
  merchant?: string;
  categoryId?: string;
  tags?: string[];
  reimburseStatus?: 'pending' | 'reimbursed';
  reimburseStage?: ReimburseStage;
}

/**
 * 将命中规则应用到草稿，返回合并后的字段：
 * - canonicalMerchant 覆盖 merchant；
 * - categoryId 覆盖原分类；
 * - tags 去重合并并通过 normalizeTransactionTags 截断至最多 6 个；
 * - 仅 expense 且 rule.markReimburse === true 时设置待报销（若规则未指定分类，自动切到 cat_s_other_reimburse）。
 */
export function applyAutoRuleToDraft(
  draft: AutoRuleDraftInput,
  rule: AutoBookkeepingRule
): AutoRuleAppliedDraft {
  const nextMerchant = rule.canonicalMerchant?.trim() || draft.merchant;
  let nextCategoryId = rule.categoryId?.trim() || draft.categoryId;

  const mergedRawTags = [...(draft.tags ?? []), ...(rule.tags ?? [])];
  const nextTags = normalizeTransactionTags(mergedRawTags);

  let nextReimburseStatus = draft.reimburseStatus;
  let nextReimburseStage = draft.reimburseStage;
  if (draft.type === 'expense' && rule.markReimburse) {
    nextCategoryId = rule.categoryId?.trim() || 'cat_s_other_reimburse';
    nextReimburseStatus = 'pending';
    nextReimburseStage = rule.reimburseStage ?? draft.reimburseStage ?? 'unbilled';
  }

  return {
    merchant: nextMerchant,
    categoryId: nextCategoryId,
    tags: nextTags,
    reimburseStatus: nextReimburseStatus,
    reimburseStage: nextReimburseStage
  };
}

/**
 * 对 AI 一句话/离线解析得到的草稿列表套用自动记账规则（仅针对 expense / income 普通交易草稿）：
 * 自动归一化商户、覆盖有效分类、合并去重标签、保留待报销阶段，并写入 matchedRuleName 供预览徽标展示。
 */
export function applyAutoRulesToAIDrafts(
  drafts: AIDraftItem[],
  rules: AutoBookkeepingRule[],
  categories: Category[]
): AIDraftItem[] {
  if (!drafts.length || !rules.length) return drafts;
  const catMap = new Map(categories.map((c) => [c.id, c]));

  return drafts.map((d) => {
    if (d.kind !== 'expense' && d.kind !== 'income') return d;
    const matched = matchAutoBookkeepingRule(
      {
        merchant: d.merchant,
        note: d.note,
        type: d.kind
      },
      rules
    );
    if (!matched) return d;

    const applied = applyAutoRuleToDraft(
      {
        type: d.kind,
        merchant: d.merchant,
        categoryId: d.categoryId,
        tags: d.tags,
        reimburseStage: d.reimburseStage
      },
      matched
    );

    let nextCategoryId = d.categoryId;
    if (applied.categoryId) {
      const cat = catMap.get(applied.categoryId);
      if (cat && !cat.isArchived && !cat.isSystem && cat.type === d.kind) {
        nextCategoryId = cat.id;
      }
    }

    return {
      ...d,
      merchant: applied.merchant,
      categoryId: nextCategoryId,
      tags: applied.tags,
      reimburseStage: d.kind === 'expense' ? (applied.reimburseStage ?? d.reimburseStage) : d.reimburseStage,
      matchedRuleName: matched.name
    };
  });
}
