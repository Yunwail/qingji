import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES } from '../db/database';
import { parseChineseTextLocally, sanitizeAndValidateAIJson } from './aiService';

describe('AI JSON validator & local Chinese fallback parser', () => {
  it('parses multi-item Chinese natural language with relative dates, accounts, and lend/borrow', () => {
    const drafts = parseChineseTextLocally(
      '昨天中午吃火锅花了238微信，今天早上地铁5块支付宝，借给老王500银行卡',
      DEFAULT_ACCOUNTS,
      DEFAULT_CATEGORIES,
      '2026-12-28'
    );

    expect(drafts).toHaveLength(3);

    expect(drafts[0].kind).toBe('expense');
    expect(drafts[0].amountCents).toBe(23800);
    expect(drafts[0].date).toBe('2026-12-27');
    expect(drafts[0].accountId).toBe('acc_wechat');
    expect(drafts[0].categoryId).toBe('cat_s_fun_dining');

    expect(drafts[1].kind).toBe('expense');
    expect(drafts[1].amountCents).toBe(500);
    expect(drafts[1].date).toBe('2026-12-28');
    expect(drafts[1].accountId).toBe('acc_alipay');
    expect(drafts[1].categoryId).toBe('cat_s_daily_transit');

    expect(drafts[2].kind).toBe('lend');
    expect(drafts[2].amountCents).toBe(50000);
    expect(drafts[2].person).toBe('老王');
    expect(drafts[2].accountId).toBe('acc_bank');
  });

  it('strips markdown fences and validates untrusted AI JSON via Zod', () => {
    const dirtyModelOutput = `好的，为您识别结果如下：
\`\`\`json
{
  "items": [
    {
      "kind": "expense",
      "amount": "42.80",
      "date": "2026-12-28",
      "categoryId": "cat_s_fun_drink",
      "accountName": "微信",
      "note": "瑞幸咖啡",
      "confidence": "high"
    },
    {
      "kind": "transfer",
      "amount": 1000,
      "date": "invalid-date",
      "accountId": "acc_bank",
      "toAccountId": "acc_bank",
      "note": "同账户转账测试"
    }
  ]
}
\`\`\``;

    const drafts = sanitizeAndValidateAIJson(dirtyModelOutput, DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, '2026-12-28');
    expect(drafts).toHaveLength(2);
    expect(drafts[0].amountCents).toBe(4280);
    expect(drafts[0].accountId).toBe('acc_wechat');
    expect(drafts[0].confidence).toBe('high');

    // 第二条非法日期被回退为今天，同账户转账被自动纠偏并降级为 low 置信度 + warning
    expect(drafts[1].date).toBe('2026-12-28');
    expect(drafts[1].toAccountId).not.toBe(drafts[1].accountId);
    expect(drafts[1].confidence).toBe('low');
    expect(drafts[1].warning).toBeTruthy();
  });

  it('throws clear error on non-JSON AI output', () => {
    expect(() =>
      sanitizeAndValidateAIJson('抱歉，我看不清这张图片', DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES)
    ).toThrow();
  });
});
