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

  it('links full modules offline: caffeine drinks (paid & free), reimburse stage, gear, consumable, debt repayment & #tags', () => {
    const mockDebts = [
      {
        id: 'debt_zs',
        direction: 'lend' as const,
        person: '张三',
        principalCents: 50000,
        settledPrincipalCents: 0,
        settledInterestCents: 0,
        date: '2026-12-01',
        status: 'active' as const,
        accountId: 'acc_wechat',
        transactionId: 'tx_1',
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const drafts = parseChineseTextLocally(
      '刚喝了一瓶无糖可乐3.5微信，免费喝了一杯挂耳咖啡，帮实验室买耗材280支付宝待报销等开票 #实验，买了罗技键盘399支付宝记入装备，买了瓶洗面奶89微信记入消耗品，张三还我200微信',
      DEFAULT_ACCOUNTS,
      DEFAULT_CATEGORIES,
      '2026-12-29',
      mockDebts
    );

    expect(drafts).toHaveLength(6);

    // 1. 无糖可乐 -> 支出 + 同步咖啡因 50mg
    expect(drafts[0].kind).toBe('expense');
    expect(drafts[0].amountCents).toBe(350);
    expect(drafts[0].linkAction).toBe('drink');
    expect(drafts[0].drinkInfo?.caffeineMg).toBe(50);

    // 2. 免费挂耳咖啡 -> 0 元纯饮品记录 + 130mg
    expect(drafts[1].kind).toBe('drink');
    expect(drafts[1].amountCents).toBe(0);
    expect(drafts[1].drinkInfo?.caffeineMg).toBe(130);

    // 3. 待报销 + 等待开票进度 + #实验 标签
    expect(drafts[2].categoryId).toBe('cat_s_other_reimburse');
    expect(drafts[2].reimburseStage).toBe('waiting_invoice');
    expect(drafts[2].tags).toEqual(['实验']);

    // 4. 键盘 -> 同步装备资产
    expect(drafts[3].linkAction).toBe('gear');
    expect(drafts[3].gearInfo?.categoryLabel).toBe('电脑办公');

    // 5. 洗面奶 -> 同步消耗品
    expect(drafts[4].linkAction).toBe('consumable');
    expect(drafts[4].consumableInfo?.categoryLabel).toBe('护肤洗护');

    // 6. 张三还我200 -> repay_in 自动匹配已有借贷 debt_zs
    expect(drafts[5].kind).toBe('repay_in');
    expect(drafts[5].debtId).toBe('debt_zs');
    expect(drafts[5].amountCents).toBe(20000);

    // 7. 冷静心愿单自然语言识别（冷静14天不被误识别为金额 14 元）
    const wishDrafts = parseChineseTextLocally(
      '想买索尼降噪耳机1299冷静14天',
      DEFAULT_ACCOUNTS,
      DEFAULT_CATEGORIES,
      '2026-12-29'
    );
    expect(wishDrafts).toHaveLength(1);
    expect(wishDrafts[0].kind).toBe('wishlist');
    expect(wishDrafts[0].amountCents).toBe(129900);
    expect(wishDrafts[0].wishlistInfo?.coolingDays).toBe(14);
    expect(wishDrafts[0].wishlistInfo?.targetType).toBe('gear');
  });

  it('tolerates messy LLM vision JSON with nulls, empty strings, empty sub-objects, and bare single object', () => {
    const deepseekFlashMessyOutput = `{
      "items": [
        {
          "kind": "expense",
          "amount": "-16.00",
          "date": "2026-12-29",
          "time": null,
          "categoryId": "cat_s_fun_drink",
          "accountName": "工商银行",
          "toAccountId": "",
          "person": null,
          "reimburseStage": "",
          "tags": [],
          "linkAction": "",
          "drinkInfo": { "name": "", "category": "", "caffeineMg": null, "volumeMl": null },
          "gearInfo": null,
          "consumableInfo": {},
          "note": "校园餐饮 -16.00",
          "confidence": null
        }
      ]
    }`;

    const drafts = sanitizeAndValidateAIJson(
      deepseekFlashMessyOutput,
      DEFAULT_ACCOUNTS,
      DEFAULT_CATEGORIES,
      '2026-12-29'
    );
    expect(drafts).toHaveLength(1);
    expect(drafts[0].amountCents).toBe(1600);
    expect(drafts[0].accountId).toBe('acc_bank');
    expect(drafts[0].linkAction).toBe('none');
    expect(drafts[0].drinkInfo).toBeUndefined();
    expect(drafts[0].confidence).toBe('high');
  });

  it('parses mixed online AI multi-module JSON (expense+drink, todo, memo, health_checkin) with fuzzy targetId fallback', () => {
    const mockSupplements = [
      {
        id: 'cons_fishoil',
        name: '高纯度鱼油 Omega-3',
        categoryLabel: '营养补剂',
        totalAmountCents: 12000,
        trackingMode: 'usage' as const,
        status: 'in_use' as const,
        purchaseDate: '2026-12-01',
        usedCount: 5,
        usageLogs: [],
        syncToHealth: true,
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];
    const mockCares = [
      {
        id: 'care_underwear',
        name: '洗内裤',
        icon: 'droplets',
        intervalDays: 1,
        logs: [],
        isArchived: false,
        sortOrder: 1,
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const aiJson = JSON.stringify({
      items: [
        {
          kind: 'expense',
          amount: 9.9,
          date: '2027-01-02',
          accountName: '支付宝',
          categoryId: 'cat_s_fun_drink',
          merchant: '瑞幸',
          linkAction: 'drink',
          drinkInfo: {
            name: '瑞幸冰美式',
            brand: '瑞幸',
            category: 'coffee',
            caffeineMg: 150,
            volumeMl: 450,
            healthTier: 'clean',
            sugarG: 0
          },
          note: '瑞幸冰美式'
        },
        {
          kind: 'todo',
          todoInfo: {
            title: '把 RVA 整理好发导师',
            category: 'lab',
            kind: 'todo',
            priority: 'high',
            dueDate: '2027-01-08'
          },
          note: '周五前把RVA整理好发导师'
        },
        {
          kind: 'memo',
          todoInfo: {
            title: '对象周末想吃寿喜烧',
            category: 'love',
            kind: 'memo',
            priority: 'normal'
          },
          note: '对象周末想吃寿喜烧'
        },
        {
          kind: 'health_checkin',
          checkinInfo: {
            targetType: 'supplement',
            targetName: '鱼油'
          },
          note: '刚吃了鱼油'
        },
        {
          kind: 'health_checkin',
          checkinInfo: {
            targetType: 'supplement',
            targetName: '不存在的补剂'
          },
          note: '吃了不存在的补剂'
        }
      ]
    });

    const drafts = sanitizeAndValidateAIJson(aiJson, DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, '2027-01-02', [], {
      healthConsumables: mockSupplements,
      careRoutines: mockCares
    });

    expect(drafts).toHaveLength(5);

    expect(drafts[0].kind).toBe('expense');
    expect(drafts[0].linkAction).toBe('drink');
    expect(drafts[0].amountCents).toBe(990);

    expect(drafts[1].kind).toBe('todo');
    expect(drafts[1].todoInfo?.category).toBe('lab');
    expect(drafts[1].todoInfo?.dueDate).toBe('2027-01-08');

    expect(drafts[2].kind).toBe('memo');
    expect(drafts[2].todoInfo?.category).toBe('love');
    expect(drafts[2].todoInfo?.dueDate).toBeUndefined();

    // 鱼油虽然漏了 targetId，但通过名称模糊匹配自动命中 cons_fishoil
    expect(drafts[3].kind).toBe('health_checkin');
    expect(drafts[3].checkinInfo?.targetId).toBe('cons_fishoil');
    expect(drafts[3].warning).toBeUndefined();

    // 未命中的健康打卡给出明确 warning 并降级为 low
    expect(drafts[4].kind).toBe('health_checkin');
    expect(drafts[4].checkinInfo?.targetId).toBeUndefined();
    expect(drafts[4].warning).toContain('未匹配到已有补剂/洗护项');
    expect(drafts[4].confidence).toBe('low');
  });

  it('extracts todo, memo, and health_checkin alongside expenses in local offline mode', () => {
    const mockSupplements = [
      {
        id: 'cons_vd3',
        name: '维生素D3',
        categoryLabel: '营养补剂',
        totalAmountCents: 2259,
        trackingMode: 'usage' as const,
        status: 'in_use' as const,
        purchaseDate: '2026-12-20',
        usedCount: 2,
        usageLogs: [],
        syncToHealth: true,
        note: '',
        createdAt: 1,
        updatedAt: 1
      }
    ];

    const drafts = parseChineseTextLocally(
      '中午食堂15微信，刚吃了维生素D3，提醒我明天提交课题组周报，备忘：对象周末想吃寿喜烧',
      DEFAULT_ACCOUNTS,
      DEFAULT_CATEGORIES,
      '2027-01-02',
      [],
      { healthConsumables: mockSupplements }
    );

    expect(drafts).toHaveLength(4);
    expect(drafts[0].kind).toBe('expense');
    expect(drafts[0].amountCents).toBe(1500);

    expect(drafts[1].kind).toBe('health_checkin');
    expect(drafts[1].checkinInfo?.targetId).toBe('cons_vd3');

    expect(drafts[2].kind).toBe('todo');
    expect(drafts[2].todoInfo?.dueDate).toBe('2027-01-03');
    expect(drafts[2].todoInfo?.category).toBe('lab');

    expect(drafts[3].kind).toBe('memo');
    expect(drafts[3].todoInfo?.category).toBe('love');
    expect(drafts[3].todoInfo?.title).toBe('对象周末想吃寿喜烧');
  });
});
