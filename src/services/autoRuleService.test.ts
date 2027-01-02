import { describe, expect, it } from 'vitest';
import type { AIDraftItem, AutoBookkeepingRule } from '../types';
import { DEFAULT_CATEGORIES } from '../db/database';
import {
  applyAutoRulesToAIDrafts,
  applyAutoRuleToDraft,
  matchAutoBookkeepingRule,
  normalizeAutoRuleKeywords
} from './autoRuleService';

function makeRule(patch: Partial<AutoBookkeepingRule> & { id: string; name: string; keyword: string }): AutoBookkeepingRule {
  return {
    matchField: 'both',
    txType: 'expense',
    enabled: true,
    priority: 10,
    createdAt: 1000,
    updatedAt: 1000,
    ...patch
  };
}

describe('autoRuleService', () => {
  it('splits pipe keywords, matches case-insensitively, respects priority, enabled flag, and txType', () => {
    expect(normalizeAutoRuleKeywords(' 瑞幸 | luckin | | LUCKIN ')).toEqual(['瑞幸', 'luckin', 'LUCKIN']);

    const rules: AutoBookkeepingRule[] = [
      makeRule({
        id: 'r_disabled',
        name: '已停用高优规则',
        keyword: 'luckin',
        enabled: false,
        priority: 1,
        categoryId: 'cat_s_daily_meals'
      }),
      makeRule({
        id: 'r_low_pri',
        name: '低优规则',
        keyword: '咖啡|luckin',
        priority: 5,
        categoryId: 'cat_s_daily_goods'
      }),
      makeRule({
        id: 'r_high_pri',
        name: '高优瑞幸规则',
        keyword: '瑞幸|LUCKIN',
        matchField: 'merchant',
        priority: 2,
        canonicalMerchant: '瑞幸',
        categoryId: 'cat_s_fun_drink',
        tags: ['咖啡']
      }),
      makeRule({
        id: 'r_income_only',
        name: '津贴收入规则',
        keyword: '津贴|助学金',
        txType: 'income',
        priority: 1,
        categoryId: 'cat_s_inc_stipend'
      })
    ];

    // 大小写不敏感命中高优规则，自动跳过已停用规则
    const hit1 = matchAutoBookkeepingRule({ merchant: 'Luckin Coffee 校园店', note: '冰美式', type: 'expense' }, rules);
    expect(hit1?.id).toBe('r_high_pri');

    // matchField='merchant' 不命中仅出现在 note 的词，因此回退到 r_low_pri (matchField='both')
    const hit2 = matchAutoBookkeepingRule({ merchant: '便利店', note: '买了杯咖啡', type: 'expense' }, rules);
    expect(hit2?.id).toBe('r_low_pri');

    // txType 过滤：支出不命中 income 规则，收入命中 income 规则
    const hitExp = matchAutoBookkeepingRule({ note: '助学金', type: 'expense' }, rules);
    expect(hitExp).toBeNull();
    const hitInc = matchAutoBookkeepingRule({ note: '研究生助学金', type: 'income' }, rules);
    expect(hitInc?.id).toBe('r_income_only');
  });

  it('merges and deduplicates tags with a strict 6-tag cap and applies reimburse flag only on expenses', () => {
    const rule = makeRule({
      id: 'r_reimb',
      name: '课题组报销',
      keyword: '离心管|试剂',
      canonicalMerchant: '实验耗材店',
      tags: ['课题组', '标签3', '标签4', '标签5', '标签6', '标签7'],
      markReimburse: true,
      reimburseStage: 'waiting_invoice'
    });

    const expApplied = applyAutoRuleToDraft(
      {
        type: 'expense',
        merchant: '某商城',
        categoryId: 'cat_s_daily_goods',
        tags: ['课题组', '标签1', '标签2']
      },
      rule
    );
    expect(expApplied.merchant).toBe('实验耗材店');
    expect(expApplied.categoryId).toBe('cat_s_other_reimburse');
    expect(expApplied.reimburseStatus).toBe('pending');
    expect(expApplied.reimburseStage).toBe('waiting_invoice');
    expect(expApplied.tags).toHaveLength(6);
    expect(expApplied.tags).toEqual(['课题组', '标签1', '标签2', '标签3', '标签4', '标签5']);

    // income 类型绝不附加待报销状态
    const incApplied = applyAutoRuleToDraft(
      {
        type: 'income',
        categoryId: 'cat_s_inc_other'
      },
      rule
    );
    expect(incApplied.reimburseStatus).toBeUndefined();
    expect(incApplied.reimburseStage).toBeUndefined();
  });

  it('applies auto-bookkeeping rules onto AI expense/income drafts and attaches matchedRuleName', () => {
    const rules: AutoBookkeepingRule[] = [
      makeRule({
        id: 'r_ai_lab',
        name: '实验耗材规则',
        keyword: '离心管|试剂',
        canonicalMerchant: '实验耗材商',
        categoryId: 'cat_s_other_reimburse',
        tags: ['课题组'],
        markReimburse: true,
        reimburseStage: 'waiting_invoice',
        priority: 1
      })
    ];
    const drafts: AIDraftItem[] = [
      {
        id: 'd1',
        kind: 'expense',
        amountCents: 4500,
        date: '2027-01-02',
        accountId: 'acc_wechat',
        categoryId: 'cat_s_daily_goods',
        note: '买了一箱离心管',
        confidence: 'high'
      },
      {
        id: 'd2',
        kind: 'todo',
        amountCents: 0,
        date: '2027-01-02',
        accountId: null,
        todoInfo: { title: '整理离心管库存', category: 'lab', kind: 'todo', priority: 'normal' },
        note: '整理离心管库存',
        confidence: 'high'
      }
    ];

    const res = applyAutoRulesToAIDrafts(drafts, rules, DEFAULT_CATEGORIES);
    expect(res[0].matchedRuleName).toBe('实验耗材规则');
    expect(res[0].merchant).toBe('实验耗材商');
    expect(res[0].categoryId).toBe('cat_s_other_reimburse');
    expect(res[0].tags).toEqual(['课题组']);
    expect(res[0].reimburseStage).toBe('waiting_invoice');
    // todo 草稿不受自动记账规则影响
    expect(res[1].matchedRuleName).toBeUndefined();
  });
});
