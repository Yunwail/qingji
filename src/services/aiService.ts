import { z } from 'zod';
import type {
  Account,
  AIConfig,
  AIDraftItem,
  AIDraftLinkAction,
  CareRoutineItem,
  Category,
  ConsumableItem,
  Debt,
  DrinkCategory,
  DrinkHealthTier,
  DrinkSugarLevel,
  ReimburseStage,
  TodoCategory,
  TodoKind,
  TodoPriority,
  WishlistTargetType
} from '../types';
import {
  addDaysToDateString,
  getLocalDateString,
  getLocalTimeString,
  getWeekdayLabel,
  isValidDateString,
  parseLocalDateParts
} from '../utils/date';
import { parseAmountToCents } from '../utils/money';
import { generateId, normalizeTransactionTags } from './ledgerService';
import { matchCategoryByText } from './importExportService';
import { REIMBURSE_CATEGORY_ID } from './reimburseService';
import {
  applySugarLevelAdjustment,
  DRINK_PRESETS,
  resolveDrinkHealthInfo,
  supportsSugarLevelToggle
} from './drinkService';
import { inferMerchantFromTransaction, normalizeMerchantName } from './merchantService';
import { getThisFridayDateString } from './todoService';

export interface AIPreset {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
  supportsVision: boolean;
  note: string;
}

export const AI_PRESETS: AIPreset[] = [
  {
    id: 'deepseek_vision',
    name: 'DeepSeek 视觉识图（deepseek-flash）',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
    supportsVision: true,
    note: 'DeepSeek 官方多模态视觉模型，支持支付截图 / 小票 / 睡眠截图识图 + 文本快记'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 文本推理（deepseek-chat）',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    supportsVision: false,
    note: '纯文本快记与深度财务分析性价比高（如需识图请切换上方 deepseek-flash）'
  },
  {
    id: 'dashscope',
    name: '阿里云百炼（通义千问）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-vl-plus',
    supportsVision: true,
    note: '支持文本 + 支付截图/小票识图，国内直连稳定'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    supportsVision: true,
    note: '支持多模态模型，浏览器跨域直连友好'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    supportsVision: true,
    note: '支持文本与图片识图'
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容端点',
    baseUrl: '',
    defaultModel: '',
    supportsVision: true,
    note: '填入任何兼容 /chat/completions 的服务商地址'
  }
];

function cleanOptString(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t || t.toLowerCase() === 'null' || t.toLowerCase() === 'none' || t.toLowerCase() === 'undefined') {
    return undefined;
  }
  return t;
}

function cleanOptNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[^\d.-]/g, '').trim();
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function cleanEnum<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  const s = cleanOptString(v);
  if (!s) return undefined;
  return (allowed as readonly string[]).includes(s) ? (s as T) : undefined;
}

const VALID_KINDS = [
  'expense',
  'income',
  'transfer',
  'refund',
  'lend',
  'borrow',
  'repay_in',
  'repay_out',
  'drink',
  'wishlist',
  'todo',
  'memo',
  'health_checkin'
] as const;
const VALID_STAGES = ['unbilled', 'waiting_invoice', 'submitted'] as const;
const VALID_LINK_ACTIONS = ['none', 'drink', 'gear', 'consumable'] as const;
const VALID_CONFIDENCE = ['high', 'medium', 'low'] as const;
const VALID_DRINK_CATS = ['soda_bottled', 'coffee', 'milk_tea', 'tea', 'energy', 'caffeine_free'] as const;
const VALID_DRINK_TIERS = ['clean', 'moderate', 'unhealthy'] as const;
const VALID_SUGAR_LEVELS = ['none', 'low', 'half', 'full'] as const;
const VALID_WISH_TARGETS = ['gear', 'consumable', 'expense'] as const;
const VALID_TODO_CATS = ['lab', 'love', 'daily', 'memo'] as const;
const VALID_TODO_KINDS = ['todo', 'memo'] as const;
const VALID_TODO_PRIORITIES = ['high', 'normal', 'low'] as const;
const VALID_CHECKIN_TARGETS = ['supplement', 'care'] as const;

const RawAIItemSchema = z
  .object({
    kind: z.unknown().optional(),
    amount: z.unknown().optional(),
    date: z.unknown().optional(),
    time: z.unknown().optional(),
    categoryId: z.unknown().optional(),
    categoryName: z.unknown().optional(),
    accountId: z.unknown().optional(),
    accountName: z.unknown().optional(),
    toAccountId: z.unknown().optional(),
    toAccountName: z.unknown().optional(),
    person: z.unknown().optional(),
    debtId: z.unknown().optional(),
    interest: z.unknown().optional(),
    dueDate: z.unknown().optional(),
    reimburseStage: z.unknown().optional(),
    merchant: z.unknown().optional(),
    tags: z.unknown().optional(),
    linkAction: z.unknown().optional(),
    drinkInfo: z.record(z.string(), z.unknown()).optional().nullable(),
    gearInfo: z.record(z.string(), z.unknown()).optional().nullable(),
    consumableInfo: z.record(z.string(), z.unknown()).optional().nullable(),
    wishlistInfo: z.record(z.string(), z.unknown()).optional().nullable(),
    todoInfo: z.record(z.string(), z.unknown()).optional().nullable(),
    checkinInfo: z.record(z.string(), z.unknown()).optional().nullable(),
    note: z.unknown().optional(),
    confidence: z.unknown().optional()
  })
  .passthrough();

const RawAIResponseSchema = z.union([
  z.object({ items: z.array(RawAIItemSchema) }).passthrough(),
  z.object({ data: z.array(RawAIItemSchema) }).passthrough(),
  z.array(RawAIItemSchema),
  RawAIItemSchema
]);

function resolveAccountId(
  idOrNull: string | null | undefined,
  nameOrNull: string | null | undefined,
  accounts: Account[],
  fallbackId: string | null
): string | null {
  const active = accounts.filter((a) => !a.isArchived);
  if (idOrNull && active.some((a) => a.id === idOrNull)) {
    return idOrNull;
  }
  const name = (nameOrNull ?? '').trim();
  if (name) {
    const exact = active.find((a) => a.name === name);
    if (exact) return exact.id;
    const partial = active.find((a) => name.includes(a.name) || a.name.includes(name));
    if (partial) return partial.id;
    if (/微信|零钱/.test(name)) return active.find((a) => a.subType === 'wechat')?.id ?? fallbackId;
    if (/支付宝|余额宝/.test(name)) return active.find((a) => a.subType === 'alipay')?.id ?? fallbackId;
    if (/花呗|信用/.test(name)) return active.find((a) => a.subType === 'credit')?.id ?? fallbackId;
    if (/银行|储蓄卡|卡/.test(name)) return active.find((a) => a.subType === 'bank')?.id ?? fallbackId;
    if (/现金/.test(name)) return active.find((a) => a.subType === 'cash')?.id ?? fallbackId;
  }
  return fallbackId;
}

function resolveCategoryId(
  kind: AIDraftItem['kind'],
  idOrNull: string | null | undefined,
  nameOrNull: string | null | undefined,
  note: string,
  categories: Category[]
): string | undefined {
  if (
    kind === 'transfer' ||
    kind === 'lend' ||
    kind === 'borrow' ||
    kind === 'repay_in' ||
    kind === 'repay_out' ||
    kind === 'drink' ||
    kind === 'wishlist' ||
    kind === 'todo' ||
    kind === 'memo' ||
    kind === 'health_checkin'
  ) {
    return undefined;
  }
  const targetType = kind === 'income' ? 'income' : 'expense';
  const active = categories.filter((c) => !c.isArchived && !c.isSystem && c.type === targetType);

  if (idOrNull && active.some((c) => c.id === idOrNull)) {
    return idOrNull;
  }
  const name = (nameOrNull ?? '').trim();
  if (name) {
    const exact = active.find((c) => c.name === name);
    if (exact) return exact.id;
    const partial = active.find((c) => name.includes(c.name) || c.name.includes(name));
    if (partial) return partial.id;
  }
  return matchCategoryByText(`${name} ${note}`, targetType, categories);
}

/**
 * 从中文短句中智能匹配饮品预设（支持无糖可乐、瑞幸、霸王茶姬、星巴克、东方树叶、红牛等 50+ 饮品）。
 */
export function matchDrinkFromText(text: string): NonNullable<AIDraftItem['drinkInfo']> | null {
  const s = text.trim();
  if (!s) return null;

  const customRules: Array<{
    re: RegExp;
    presetId?: string;
    fallback?: NonNullable<AIDraftItem['drinkInfo']>;
  }> = [
    { re: /百事.*无糖|无糖.*百事/, presetId: 'preset_pepsi_zero_500' },
    { re: /无糖可乐|零度可乐|无糖可口可乐|可口可乐无糖/, presetId: 'preset_coke_zero_500' },
    { re: /罐装.*可乐|可乐.*罐|330.*可乐/, presetId: 'preset_coke_zero_330' },
    { re: /可口可乐|百事可乐|可乐/, presetId: 'preset_coke_classic_500' },
    { re: /无糖雪碧|雪碧|芬达/, presetId: 'preset_sprite_zero_500' },
    { re: /元气森林/, presetId: 'preset_genki_480' },
    { re: /维他柠檬茶/, presetId: 'preset_vita_lemon_500' },
    { re: /冰红茶/, presetId: 'preset_iced_black_tea_500' },
    { re: /外星人电解质|电解质水/, presetId: 'preset_alien_electrolyte_500' },
    { re: /脉动|宝矿力/, presetId: 'preset_mizone_500' },
    { re: /橙\s*c\s*美式|橙C/i, presetId: 'preset_luckin_orange_c' },
    { re: /生椰拿铁/, presetId: 'preset_luckin_coconut_latte' },
    { re: /瑞幸.*美式|冰美式|热美式|美式咖啡|美式/, presetId: 'preset_luckin_americano' },
    { re: /星巴克.*冷萃|冷萃/, presetId: 'preset_sbux_coldbrew' },
    { re: /星巴克.*拿铁/, presetId: 'preset_sbux_latte_grande' },
    { re: /星巴克.*美式/, presetId: 'preset_sbux_americano_grande' },
    { re: /库迪.*美式/, presetId: 'preset_cotti_americano' },
    { re: /库迪/, presetId: 'preset_cotti_latte' },
    { re: /manner.*美式/i, presetId: 'preset_manner_americano' },
    { re: /manner/i, presetId: 'preset_manner_latte' },
    { re: /幸运咖/, presetId: 'preset_luckycup_americano' },
    { re: /挂耳|手冲/, presetId: 'preset_pourover_drip' },
    { re: /冻干|速溶/, presetId: 'preset_instant_coffee' },
    { re: /浓缩|espresso/i, presetId: 'preset_espresso_double' },
    { re: /拿铁|卡布奇诺|澳白|摩卡|咖啡/, presetId: 'preset_luckin_coconut_latte' },
    { re: /伯牙绝弦|霸王茶姬/, presetId: 'preset_chagee_boya_m' },
    { re: /茉莉奶白/, presetId: 'preset_molly_tea' },
    { re: /轻轻茉莉/, presetId: 'preset_luckin_jasmine_tea' },
    { re: /喜茶/, presetId: 'preset_heytea_boba' },
    { re: /蜜雪.*柠檬水|冰鲜柠檬水/, presetId: 'preset_mixue_lemon' },
    { re: /蜜雪/, presetId: 'preset_mixue_milktea' },
    { re: /茶百道/, presetId: 'preset_chapanda_taro' },
    { re: /古茗/, presetId: 'preset_goodme_light' },
    { re: /奈雪/, presetId: 'preset_nayuki_lemon' },
    { re: /柠檬茶|鸭屎香/, presetId: 'preset_linlee_lemon' },
    { re: /轻乳茶|奶茶|波波茶|芝士茶/, presetId: 'preset_chagee_boya_m' },
    { re: /东方树叶.*900|大瓶东方树叶/, presetId: 'preset_oriental_leaf_900' },
    { re: /东方树叶/, presetId: 'preset_oriental_leaf_500' },
    { re: /三得利.*乌龙|乌龙茶/, presetId: 'preset_suntory_oolong_500' },
    { re: /茶π|茉莉蜜茶/, presetId: 'preset_tea_pi_500' },
    { re: /红牛/, presetId: 'preset_redbull_250' },
    { re: /东鹏/, presetId: 'preset_dongpeng_500' },
    { re: /魔爪|monster/i, presetId: 'preset_monster_330' },
    { re: /战马|乐虎/, presetId: 'preset_warhorse_310' },
    { re: /椰子水/, presetId: 'preset_coconut_water' }
  ];

function detectSugarLevelFromText(text: string): DrinkSugarLevel | undefined {
  if (/不另外加糖|无糖|0糖|零糖|去糖/.test(text)) return 'none';
  if (/三分糖|3分糖|微糖|少少糖|少糖/.test(text)) return 'low';
  if (/半糖|五分糖|5分糖/.test(text)) return 'half';
  if (/全糖|标准糖|正常糖|多糖/.test(text)) return 'full';
  return undefined;
}

  for (const rule of customRules) {
    if (rule.re.test(s)) {
      if (rule.presetId) {
        const preset = DRINK_PRESETS.find((p) => p.id === rule.presetId);
        if (preset) {
          const explicitLevel = detectSugarLevelFromText(s);
          const adjusted =
            explicitLevel && supportsSugarLevelToggle(preset.category)
              ? applySugarLevelAdjustment(preset.sugarG, preset.healthTier, explicitLevel, preset.category)
              : { healthTier: preset.healthTier, sugarG: preset.sugarG, sugarLevel: preset.sugarLevel };
          return {
            name: preset.name,
            brand: preset.brand,
            category: preset.category,
            caffeineMg: preset.caffeineMg,
            volumeMl: preset.volumeMl,
            healthTier: adjusted.healthTier,
            sugarG: adjusted.sugarG,
            sugarLevel: adjusted.sugarLevel
          };
        }
      }
      if (rule.fallback) return rule.fallback;
    }
  }
  return null;
}

function detectReimburseStage(text: string): ReimburseStage {
  if (/已提交|交财务|已交报销|等打款/.test(text)) return 'submitted';
  if (/等开票|等待开票|已申请开票|开票中/.test(text)) return 'waiting_invoice';
  return 'unbilled';
}

function detectGearInfo(text: string, amountCents: number): NonNullable<AIDraftItem['gearInfo']> | null {
  const explicit = /装备|耐用品|记入装备|入装备/.test(text);
  const rules: Array<{ re: RegExp; categoryLabel: string }> = [
    { re: /手机|mate|iphone|ipad|平板|手表|watch|耳机|airpods|充电宝/i, categoryLabel: '数码手机' },
    { re: /笔记本|电脑|显示器|键盘|鼠标|显卡|硬盘|固态|路由器|拓展坞|macbook/i, categoryLabel: '电脑办公' },
    { re: /自行车|公路车|山地车|头盔|码表|骑行/, categoryLabel: '自行车/骑行' },
    { re: /相机|镜头|云台|三脚架|无人机|gopro/i, categoryLabel: '摄影器材' },
    { re: /switch|ps5|xbox|手柄|音响|音箱|投影仪/i, categoryLabel: '影音游戏' },
    { re: /制冰机|咖啡机|吹风机|剃须刀|电动牙刷|风扇|除湿机|加湿器|台灯/, categoryLabel: '家电家具' }
  ];

  for (const r of rules) {
    if (r.re.test(text) && (explicit || amountCents >= 10_000)) {
      const cleaned = text
        .replace(/(今天|昨天|前天|买了?|购入|花了?|支付宝|微信|银行卡|校园卡|记入装备|入装备|装备|#\S+)/g, '')
        .replace(/\d+(?:\.\d{1,2})?\s*(?:元|块|块钱)?/g, '')
        .trim();
      return {
        name: cleaned.slice(0, 24) || text.slice(0, 24),
        categoryLabel: r.categoryLabel
      };
    }
  }
  if (explicit) {
    return { name: text.slice(0, 24), categoryLabel: '数码手机' };
  }
  return null;
}

function detectConsumableInfo(text: string): NonNullable<AIDraftItem['consumableInfo']> | null {
  const explicit = /消耗品|记入消耗品|入消耗品/.test(text);
  const rules: Array<{ re: RegExp; categoryLabel: string; trackingMode: 'daily' | 'usage' }> = [
    { re: /洗面奶|洁面|面霜|防晒|水乳|精华|护肤|唇膏|护手霜|洗发水|沐浴露|发膜/, categoryLabel: '护肤洗护', trackingMode: 'daily' },
    { re: /隐形眼镜|日抛|月抛|护理液|牙刷头|刷头|滤芯|剃须刀头/, categoryLabel: '日用替芯', trackingMode: 'usage' },
    { re: /洗衣液|洗衣凝珠|牙膏|卫生纸|抽纸|卷纸|湿巾|垃圾袋|洗洁精/, categoryLabel: '生活日用', trackingMode: 'daily' },
    { re: /蛋白粉|鱼油|维生素|叶黄素|补剂|保健品/, categoryLabel: '营养补剂', trackingMode: 'usage' },
    { re: /猫砂|猫粮|狗粮|罐头/, categoryLabel: '宠物消耗', trackingMode: 'daily' }
  ];

  for (const r of rules) {
    if (r.re.test(text)) {
      const cleaned = text
        .replace(/(今天|昨天|前天|买了?|一瓶|一盒|一箱|花了?|支付宝|微信|银行卡|校园卡|记入消耗品|入消耗品|消耗品|#\S+)/g, '')
        .replace(/\d+(?:\.\d{1,2})?\s*(?:元|块|块钱)?/g, '')
        .trim();
      return {
        name: cleaned.slice(0, 24) || text.slice(0, 24),
        categoryLabel: r.categoryLabel,
        trackingMode: r.trackingMode
      };
    }
  }
  if (explicit) {
    return { name: text.slice(0, 24), categoryLabel: '生活日用', trackingMode: 'daily' };
  }
  return null;
}

function matchActiveDebt(
  debts: Debt[],
  kind: 'repay_in' | 'repay_out',
  debtId?: string | null,
  person?: string | null
): Debt | undefined {
  const active = debts.filter((d) => d.status === 'active');
  if (debtId) {
    const exact = active.find((d) => d.id === debtId);
    if (exact) return exact;
  }
  const desiredDir = kind === 'repay_in' ? 'lend' : 'borrow';
  const dirPool = active.filter((d) => d.direction === desiredDir);
  const p = (person ?? '').trim();
  if (p) {
    const exactPerson = dirPool.find((d) => d.person === p || d.person.includes(p) || p.includes(d.person));
    if (exactPerson) return exactPerson;
    const anyPerson = active.find((d) => d.person === p || d.person.includes(p) || p.includes(d.person));
    if (anyPerson) return anyPerson;
  }
  return dirPool.length === 1 ? dirPool[0] : undefined;
}

/**
 * 清洗模型返回的脏文本（剥离 Markdown code fence / 前后解释性文字），并通过 Zod 严格校验为合法全模块草稿。
 */
export interface AIParseContextOptions {
  healthConsumables?: ConsumableItem[];
  careRoutines?: CareRoutineItem[];
}

function inferTodoCategoryFromText(text: string, fallback: TodoCategory = 'daily'): TodoCategory {
  if (/课题组|导师|老师|实验|论文|组会|汇报|开题|答辩|RVA|数据|样品|试剂|报销/.test(text)) {
    return 'lab';
  }
  if (/对象|女朋友|男朋友|女友|男友|约会|纪念日|礼物|逛街|寿喜烧|见面/.test(text)) {
    return 'love';
  }
  if (/备忘|随手记|灵感|想法|记录一下/.test(text)) {
    return 'memo';
  }
  return fallback;
}

function resolveRelativeDueDateFromText(text: string, todayStr: string): string | undefined {
  if (/今天|今日|今晚/.test(text)) return todayStr;
  if (/大后天/.test(text)) return addDaysToDateString(todayStr, 3);
  if (/后天/.test(text)) return addDaysToDateString(todayStr, 2);
  if (/明天|明日/.test(text)) return addDaysToDateString(todayStr, 1);

  const weekdayMap: Record<string, number> = {
    日: 0,
    天: 0,
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6
  };
  const wkMatch = /(本周|这周|下周)?(?:周|星期)([一二三四五六日天])/.exec(text);
  if (wkMatch) {
    const prefix = wkMatch[1] ?? '';
    const targetDay = weekdayMap[wkMatch[2]];
    if (targetDay !== undefined) {
      if (prefix !== '下周' && targetDay === 5) {
        return getThisFridayDateString(todayStr);
      }
      const { year, month, day } = parseLocalDateParts(todayStr);
      const curDay = new Date(year, month - 1, day).getDay();
      const curMonOffset = curDay === 0 ? 6 : curDay - 1;
      const targetMonOffset = targetDay === 0 ? 6 : targetDay - 1;
      let delta = targetMonOffset - curMonOffset;
      if (prefix === '下周') {
        delta += 7;
      } else if (delta < 0) {
        delta += 7;
      }
      return addDaysToDateString(todayStr, delta);
    }
  }

  const fullDate = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/.exec(text);
  if (fullDate) {
    const cand = `${fullDate[1]}-${fullDate[2].padStart(2, '0')}-${fullDate[3].padStart(2, '0')}`;
    if (isValidDateString(cand)) return cand;
  }
  const md = /(\d{1,2})月(\d{1,2})[日号]?/.exec(text);
  if (md) {
    const cand = `${todayStr.slice(0, 4)}-${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`;
    if (isValidDateString(cand)) return cand;
  }
  return undefined;
}

function matchHealthCheckinTarget(
  rawTargetType: 'supplement' | 'care' | undefined,
  rawTargetId: string | undefined,
  rawTargetName: string,
  healthConsumables: ConsumableItem[],
  careRoutines: CareRoutineItem[]
): { targetType: 'supplement' | 'care'; targetId?: string; targetName: string } {
  const activeSupps = healthConsumables.filter((c) => c.syncToHealth && c.status === 'in_use');
  const activeCares = careRoutines.filter((c) => !c.isArchived);
  const query = rawTargetName.trim();
  const queryLower = query.toLowerCase();

  // 1. 精确 ID 命中
  if (rawTargetId) {
    const exactSupp = activeSupps.find((c) => c.id === rawTargetId);
    if (exactSupp) {
      return { targetType: 'supplement', targetId: exactSupp.id, targetName: exactSupp.name };
    }
    const exactCare = activeCares.find((c) => c.id === rawTargetId);
    if (exactCare) {
      return { targetType: 'care', targetId: exactCare.id, targetName: exactCare.name };
    }
  }

  const matchInList = <T extends { id: string; name: string }>(list: T[]): T | undefined => {
    if (!queryLower) return undefined;
    const exact = list.find((item) => item.name.trim().toLowerCase() === queryLower);
    if (exact) return exact;
    return list.find((item) => {
      const lower = item.name.trim().toLowerCase();
      return lower.includes(queryLower) || queryLower.includes(lower);
    });
  };

  // 2. 按名称模糊兜底匹配（优先匹配指定类型，再跨类型兜底）
  if (rawTargetType === 'care') {
    const mCare = matchInList(activeCares);
    if (mCare) return { targetType: 'care', targetId: mCare.id, targetName: mCare.name };
    const mSupp = matchInList(activeSupps);
    if (mSupp) return { targetType: 'supplement', targetId: mSupp.id, targetName: mSupp.name };
    return { targetType: 'care', targetId: undefined, targetName: query || '未命名洗护项' };
  }

  const mSupp = matchInList(activeSupps);
  if (mSupp) return { targetType: 'supplement', targetId: mSupp.id, targetName: mSupp.name };
  const mCare = matchInList(activeCares);
  if (mCare) return { targetType: 'care', targetId: mCare.id, targetName: mCare.name };

  const guessedType: 'supplement' | 'care' =
    rawTargetType ?? (/洗|床单|枕套|袜|内裤|毛巾|指甲|衣服/.test(query) ? 'care' : 'supplement');
  return {
    targetType: guessedType,
    targetId: undefined,
    targetName: query || (guessedType === 'care' ? '未命名洗护项' : '未命名补剂')
  };
}

export function sanitizeAndValidateAIJson(
  rawText: string,
  accounts: Account[],
  categories: Category[],
  todayStr: string = getLocalDateString(),
  debts: Debt[] = [],
  options: AIParseContextOptions = {}
): AIDraftItem[] {
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let jsonCandidate = stripped;
  const objStart = stripped.indexOf('{');
  const arrStart = stripped.indexOf('[');
  if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) {
    const objEnd = stripped.lastIndexOf('}');
    if (objEnd > objStart) jsonCandidate = stripped.slice(objStart, objEnd + 1);
  } else if (arrStart >= 0) {
    const arrEnd = stripped.lastIndexOf(']');
    if (arrEnd > arrStart) jsonCandidate = stripped.slice(arrStart, arrEnd + 1);
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(jsonCandidate);
  } catch {
    throw new Error('AI 返回内容不是有效 JSON，请重试或精简输入');
  }

  const validated = RawAIResponseSchema.safeParse(parsedRaw);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    const pathStr = issue?.path?.length ? ` [${issue.path.join('.')}]` : '';
    throw new Error(`AI 返回字段校验失败${pathStr}: ${issue?.message ?? '格式不符'}`);
  }

  const vData = validated.data;
  const rawItems = Array.isArray(vData)
    ? vData
    : 'items' in vData && Array.isArray(vData.items)
      ? vData.items
      : 'data' in vData && Array.isArray(vData.data)
        ? vData.data
        : [vData as z.infer<typeof RawAIItemSchema>];
  const defaultAccountId = accounts.find((a) => !a.isArchived)?.id ?? null;

  const drafts: AIDraftItem[] = [];
  for (const item of rawItems) {
    const kind = cleanEnum(item.kind, VALID_KINDS) ?? 'expense';
    const rawAmount = item.amount;
    let amountCents = 0;
    try {
      if (typeof rawAmount === 'number' && Number.isFinite(rawAmount)) {
        amountCents = Math.abs(parseAmountToCents(rawAmount));
      } else if (typeof rawAmount === 'string') {
        const cleanedAmt = rawAmount.replace(/[¥￥,\s元块]/g, '').trim();
        if (cleanedAmt) {
          amountCents = Math.abs(parseAmountToCents(cleanedAmt));
        }
      }
    } catch {
      amountCents = 0;
    }

    // 除纯饮品(drink)、待办(todo)、备忘(memo)、健康打卡(health_checkin)外，其余财务类型必须金额 > 0
    const isNonMonetaryKind =
      kind === 'drink' || kind === 'todo' || kind === 'memo' || kind === 'health_checkin';
    if (!isNonMonetaryKind && amountCents <= 0) continue;

    const warnings: string[] = [];
    const rawDate = cleanOptString(item.date);
    let date = todayStr;
    if (rawDate && isValidDateString(rawDate)) {
      date = rawDate;
    } else if (rawDate) {
      warnings.push('日期格式已自动回退为今天，请核对');
    }

    const rawTime = cleanOptString(item.time);
    const validTime = rawTime && /^\d{1,2}:\d{2}/.test(rawTime) ? rawTime.slice(0, 5) : undefined;

    // 独立处理 todo / memo 两条非账务草稿
    if (kind === 'todo' || kind === 'memo') {
      const rawTodoTitle = cleanOptString(item.todoInfo?.title) || cleanOptString(item.note);
      if (!rawTodoTitle) continue;
      const todoKind: TodoKind =
        kind === 'memo'
          ? 'memo'
          : ((cleanEnum(item.todoInfo?.kind, VALID_TODO_KINDS) ?? 'todo') as TodoKind);
      const rawTodoCat = cleanEnum(item.todoInfo?.category, VALID_TODO_CATS) as TodoCategory | undefined;
      const todoCategory: TodoCategory =
        rawTodoCat ?? inferTodoCategoryFromText(rawTodoTitle, todoKind === 'memo' ? 'memo' : 'daily');
      const todoPriority: TodoPriority =
        (cleanEnum(item.todoInfo?.priority, VALID_TODO_PRIORITIES) ?? 'normal') as TodoPriority;
      const rawTodoDue = cleanOptString(item.todoInfo?.dueDate) ?? cleanOptString(item.dueDate);
      const todoDueDate = todoKind === 'todo' && rawTodoDue && isValidDateString(rawTodoDue) ? rawTodoDue : undefined;
      const rawTodoTime = cleanOptString(item.todoInfo?.dueTime) ?? validTime;
      const todoDueTime =
        todoKind === 'todo' && rawTodoTime && /^\d{1,2}:\d{2}/.test(rawTodoTime) ? rawTodoTime.slice(0, 5) : undefined;
      const pinned = Boolean(item.todoInfo?.pinned);
      const rawConf = cleanEnum(item.confidence, VALID_CONFIDENCE);

      drafts.push({
        id: generateId('draft'),
        kind: todoKind,
        amountCents: 0,
        date,
        accountId: null,
        todoInfo: {
          title: rawTodoTitle.slice(0, 80),
          category: todoCategory,
          kind: todoKind,
          priority: todoPriority,
          dueDate: todoDueDate,
          dueTime: todoDueTime,
          pinned
        },
        note: cleanOptString(item.note) && cleanOptString(item.note) !== rawTodoTitle ? cleanOptString(item.note)! : rawTodoTitle,
        confidence: rawConf ?? 'high',
        warning: warnings.length > 0 ? warnings.join('；') : undefined
      });
      continue;
    }

    // 独立处理 health_checkin（补剂/洗护打卡）
    if (kind === 'health_checkin') {
      const rawType = cleanEnum(item.checkinInfo?.targetType, VALID_CHECKIN_TARGETS) as
        | 'supplement'
        | 'care'
        | undefined;
      const rawTargetId = cleanOptString(item.checkinInfo?.targetId);
      const rawTargetName = cleanOptString(item.checkinInfo?.targetName) || cleanOptString(item.note) || '';
      const rawCount = cleanOptNumber(item.checkinInfo?.count);
      const count = rawCount && rawCount > 0 ? Math.max(1, Math.min(10, Math.round(rawCount))) : 1;

      const matched = matchHealthCheckinTarget(
        rawType,
        rawTargetId,
        rawTargetName,
        options.healthConsumables ?? [],
        options.careRoutines ?? []
      );
      if (!matched.targetId) {
        warnings.push('未匹配到已有补剂/洗护项，请手动选择');
      }
      const rawConf = cleanEnum(item.confidence, VALID_CONFIDENCE);

      drafts.push({
        id: generateId('draft'),
        kind: 'health_checkin',
        amountCents: 0,
        date,
        time: validTime || getLocalTimeString(),
        accountId: null,
        checkinInfo: {
          targetType: matched.targetType,
          targetId: matched.targetId,
          targetName: matched.targetName,
          count
        },
        note: cleanOptString(item.note) || matched.targetName,
        confidence: warnings.length > 0 ? 'low' : (rawConf ?? 'high'),
        warning: warnings.length > 0 ? warnings.join('；') : undefined
      });
      continue;
    }

    const rawWishName = cleanOptString(item.wishlistInfo?.name);
    const rawDrinkName = cleanOptString(item.drinkInfo?.name);
    const note = cleanOptString(item.note) || rawWishName || rawDrinkName || 'AI 识别记账';

    const rawAccId = cleanOptString(item.accountId);
    const rawAccName = cleanOptString(item.accountName);
    const accountId =
      kind === 'drink' || kind === 'wishlist'
        ? null
        : resolveAccountId(rawAccId, rawAccName, accounts, defaultAccountId);
    let toAccountId: string | null | undefined = undefined;

    if (kind === 'transfer') {
      toAccountId = resolveAccountId(
        cleanOptString(item.toAccountId),
        cleanOptString(item.toAccountName),
        accounts,
        null
      );
      if (!toAccountId || toAccountId === accountId) {
        toAccountId = accounts.find((a) => !a.isArchived && a.id !== accountId)?.id ?? null;
        warnings.push('请确认转入账户');
      }
    }

    let categoryId = resolveCategoryId(
      kind,
      cleanOptString(item.categoryId),
      cleanOptString(item.categoryName),
      note,
      categories
    );
    let reimburseStage: ReimburseStage | undefined = cleanEnum(item.reimburseStage, VALID_STAGES);
    if (kind === 'expense' && (categoryId === REIMBURSE_CATEGORY_ID || /待报销|垫付|报销/.test(note))) {
      categoryId = REIMBURSE_CATEGORY_ID;
      reimburseStage = reimburseStage ?? detectReimburseStage(note);
    }

    let person = cleanOptString(item.person);
    let debtId: string | undefined;
    let interestCents: number | undefined;
    if (kind === 'lend' || kind === 'borrow') {
      if (!person) warnings.push('借贷缺少对方姓名，请补充');
    } else if (kind === 'repay_in' || kind === 'repay_out') {
      const matched = matchActiveDebt(debts, kind, cleanOptString(item.debtId), person);
      if (matched) {
        debtId = matched.id;
        person = matched.person;
      } else {
        warnings.push('未匹配到进行中的借贷，请手动选择对应借贷');
      }
      const interestNum = cleanOptNumber(item.interest);
      if (interestNum !== undefined && interestNum > 0) {
        try {
          interestCents = Math.max(0, parseAmountToCents(interestNum));
        } catch {
          interestCents = undefined;
        }
      }
    }

    const rawDueDate = cleanOptString(item.dueDate);
    const dueDate = rawDueDate && isValidDateString(rawDueDate) ? rawDueDate : undefined;

    let rawTagList: string[] | undefined;
    if (Array.isArray(item.tags)) {
      rawTagList = item.tags
        .map((x: unknown) => cleanOptString(x))
        .filter((t: string | undefined): t is string => Boolean(t));
    } else if (typeof item.tags === 'string' && item.tags.trim()) {
      rawTagList = item.tags
        .split(/[,，\s]+/)
        .map((x: string) => cleanOptString(x))
        .filter((t: string | undefined): t is string => Boolean(t));
    }
    const tags = normalizeTransactionTags(rawTagList);

    // 解析扩展联动（咖啡因饮品 / 装备资产 / 消耗品），自动忽略空壳子对象
    let drinkInfo: AIDraftItem['drinkInfo'] = rawDrinkName
      ? (() => {
          const cat = (cleanEnum(item.drinkInfo?.category, VALID_DRINK_CATS) ?? 'coffee') as DrinkCategory;
          const rawTier = cleanEnum(item.drinkInfo?.healthTier, VALID_DRINK_TIERS) as DrinkHealthTier | undefined;
          const rawSugar = cleanOptNumber(item.drinkInfo?.sugarG);
          const rawLevel = cleanEnum(item.drinkInfo?.sugarLevel, VALID_SUGAR_LEVELS) as DrinkSugarLevel | undefined;
          const resolved = resolveDrinkHealthInfo({
            name: rawDrinkName,
            brand: cleanOptString(item.drinkInfo?.brand),
            category: cat,
            healthTier: rawTier,
            sugarG: rawSugar,
            sugarLevel: rawLevel
          });
          return {
            name: rawDrinkName,
            brand: cleanOptString(item.drinkInfo?.brand),
            category: cat,
            caffeineMg: Math.max(0, Math.round(cleanOptNumber(item.drinkInfo?.caffeineMg) ?? 0)),
            volumeMl: Math.max(0, Math.round(cleanOptNumber(item.drinkInfo?.volumeMl) ?? 450)),
            healthTier: resolved.healthTier,
            sugarG: resolved.sugarG,
            sugarLevel: resolved.sugarLevel
          };
        })()
      : undefined;

    const rawGearName = cleanOptString(item.gearInfo?.name);
    let gearInfo: AIDraftItem['gearInfo'] = rawGearName
      ? {
          name: rawGearName,
          categoryLabel: cleanOptString(item.gearInfo?.categoryLabel) || '数码手机'
        }
      : undefined;

    const rawConsName = cleanOptString(item.consumableInfo?.name);
    const rawConsUnits = cleanOptNumber(item.consumableInfo?.totalUnits);
    let consumableInfo: AIDraftItem['consumableInfo'] = rawConsName
      ? {
          name: rawConsName,
          categoryLabel: cleanOptString(item.consumableInfo?.categoryLabel) || '生活日用',
          trackingMode: cleanOptString(item.consumableInfo?.trackingMode) === 'usage' ? 'usage' : 'daily',
          totalUnits: rawConsUnits && rawConsUnits > 0 ? Math.round(rawConsUnits) : undefined
        }
      : undefined;

    let linkAction: AIDraftLinkAction = cleanEnum(item.linkAction, VALID_LINK_ACTIONS) ?? 'none';
    if (linkAction === 'none') {
      if (kind === 'drink' || drinkInfo) linkAction = 'drink';
      else if (gearInfo) linkAction = 'gear';
      else if (consumableInfo) linkAction = 'consumable';
    }

    if (kind === 'drink' && !drinkInfo) {
      drinkInfo = matchDrinkFromText(note) ?? {
        name: note,
        category: 'coffee',
        caffeineMg: 100,
        volumeMl: 450
      };
      linkAction = 'drink';
    } else if (kind === 'expense' && linkAction === 'none') {
      const autoDrink = matchDrinkFromText(note);
      if (autoDrink) {
        drinkInfo = autoDrink;
        linkAction = 'drink';
        if (!cleanOptString(item.categoryId)) categoryId = 'cat_s_fun_drink';
      }
    }

    const rawCoolDays = cleanOptNumber(item.wishlistInfo?.coolingDays);
    const rawExpUseDays = cleanOptNumber(item.wishlistInfo?.expectedUseDays);
    const wishlistInfo: AIDraftItem['wishlistInfo'] =
      kind === 'wishlist'
        ? {
            name: rawWishName ?? note,
            coolingDays: Math.max(1, Math.min(365, Math.round(rawCoolDays ?? 7))),
            targetType: (cleanEnum(item.wishlistInfo?.targetType, VALID_WISH_TARGETS) ?? 'gear') as WishlistTargetType,
            expectedUseDays: rawExpUseDays && rawExpUseDays > 0 ? Math.round(rawExpUseDays) : undefined
          }
        : undefined;

    const rawConf = cleanEnum(item.confidence, VALID_CONFIDENCE);
    const rawMerchant = cleanOptString(item.merchant) ?? drinkInfo?.brand;
    const resolvedMerchant =
      kind === 'expense' || kind === 'refund'
        ? (normalizeMerchantName(rawMerchant) ??
          inferMerchantFromTransaction(
            {
              id: '',
              type: kind,
              amountCents,
              categoryId,
              accountId,
              date,
              note,
              source: 'ai',
              createdAt: 0,
              updatedAt: 0
            },
            categories,
            accounts
          ))
        : undefined;

    drafts.push({
      id: generateId('draft'),
      kind,
      amountCents,
      date,
      time: validTime || (linkAction === 'drink' ? getLocalTimeString() : undefined),
      categoryId,
      accountId,
      toAccountId,
      person,
      debtId,
      interestCents,
      dueDate,
      reimburseStage,
      merchant: resolvedMerchant,
      tags,
      linkAction,
      drinkInfo,
      gearInfo,
      consumableInfo,
      wishlistInfo,
      note,
      confidence: warnings.length > 0 ? 'low' : (rawConf ?? 'high'),
      warning: warnings.length > 0 ? warnings.join('；') : undefined
    });
  }

  return drafts;
}

/**
 * 离线中文自然语言全模块解析器：
 * 支持账户、收支、退款、转账、借出/借入、借贷还款、待报销+三段进度、装备资产、消耗品、50+ 饮品咖啡因（含 0 元免费饮品）与 #标签。
 */
export function parseChineseTextLocally(
  inputText: string,
  accounts: Account[],
  categories: Category[],
  todayStr: string = getLocalDateString(),
  debts: Debt[] = [],
  options: AIParseContextOptions = {}
): AIDraftItem[] {
  const segments = inputText
    .split(/[\n;；。，]+|(?<=[^\d]),(?=[^\d])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const defaultAccountId = activeAccounts[0]?.id ?? null;
  const drafts: AIDraftItem[] = [];

  for (const seg of segments) {
    // 优先拦截明确的「待办 / 提醒 / 记得 / 别忘了 / 备忘」分句（避免把“提醒我交100元班费”误记成已消费账单）
    const memoPrefixMatch = /^(?:备忘录?|随手记)\s*[:：]?\s*(.+)$/.exec(seg);
    if (memoPrefixMatch) {
      const title = memoPrefixMatch[1].trim().slice(0, 80);
      if (title) {
        drafts.push({
          id: generateId('draft'),
          kind: 'memo',
          amountCents: 0,
          date: todayStr,
          accountId: null,
          todoInfo: {
            title,
            category: inferTodoCategoryFromText(title, 'memo'),
            kind: 'memo',
            priority: 'normal'
          },
          note: title,
          confidence: 'high'
        });
      }
      continue;
    }

    const todoPrefixMatch =
      /^(?:待办|提醒我?|记得|别忘了|不要忘记|别忘)\s*[:：]?\s*(.+)$/.exec(seg) ??
      /^(?:(?:今天|明天|后天|本周|这周|下周)?(?:周|星期)?[一二三四五六日天]?(?:前|之前)?)\s*(?:记得|别忘了|要|需要)\s*(.+)$/.exec(
        seg
      );
    if (todoPrefixMatch) {
      const title = todoPrefixMatch[1].trim().slice(0, 80);
      if (title) {
        const dueDate = resolveRelativeDueDateFromText(seg, todayStr);
        const priority: TodoPriority = /紧急|重要|务必|一定|ddl|DDL/.test(seg) ? 'high' : 'normal';
        drafts.push({
          id: generateId('draft'),
          kind: 'todo',
          amountCents: 0,
          date: todayStr,
          accountId: null,
          todoInfo: {
            title,
            category: inferTodoCategoryFromText(seg, 'daily'),
            kind: 'todo',
            priority,
            dueDate
          },
          note: title,
          confidence: 'high'
        });
      }
      continue;
    }

    // 优先识别明确的健康打卡（如“刚吃了维生素D3”“洗完内裤了”），防止维生素D3/B12/Omega-3 中的数字被误当成金额
    const hasMoneyCue = /(?:[¥￥]|元|块|rmb|RMB|微信|支付宝|花呗|信用卡|银行卡|储蓄卡|现金|花了|付了|支付)/.test(seg);
    if (!hasMoneyCue) {
      const earlyCheckinMatch =
        /^(?:刚|刚刚|刚才|今天|已|已经)?(?:吃了|服用了|涂了|用了|滴了|喷了|打卡了?|洗了|洗完|换洗了?)\s*(.+)$/.exec(
          seg
        );
      if (earlyCheckinMatch) {
        const targetRaw = earlyCheckinMatch[1].replace(/[了啦吧啊，。,；;！!]+$/g, '').trim();
        const isCareVerb = /洗了|洗完|换洗/.test(seg);
        const matched = matchHealthCheckinTarget(
          isCareVerb ? 'care' : 'supplement',
          undefined,
          targetRaw,
          options.healthConsumables ?? [],
          options.careRoutines ?? []
        );
        if (matched.targetId) {
          const timeMatchEarly = /(\d{1,2}:\d{2})/.exec(seg);
          const timeEarly = timeMatchEarly
            ? timeMatchEarly[1]
                .split(':')
                .map((p) => p.padStart(2, '0'))
                .join(':')
            : getLocalTimeString();
          drafts.push({
            id: generateId('draft'),
            kind: 'health_checkin',
            amountCents: 0,
            date: todayStr,
            time: timeEarly,
            accountId: null,
            checkinInfo: {
              targetType: matched.targetType,
              targetId: matched.targetId,
              targetName: matched.targetName,
              count: 1
            },
            note: matched.targetName,
            confidence: 'high'
          });
          continue;
        }
      }
    }

    // 提取 #标签
    const tagMatches = Array.from(seg.matchAll(/#([^\s#，。,；;]+)/g)).map((m) => m[1]);
    const tags = normalizeTransactionTags(tagMatches);

    // 提取日期
    let date = todayStr;
    if (seg.includes('大前天')) {
      date = addDaysToDateString(todayStr, -3);
    } else if (seg.includes('前天')) {
      date = addDaysToDateString(todayStr, -2);
    } else if (seg.includes('昨天') || seg.includes('昨日')) {
      date = addDaysToDateString(todayStr, -1);
    } else {
      const fullDate = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/.exec(seg);
      if (fullDate) {
        const cand = `${fullDate[1]}-${fullDate[2].padStart(2, '0')}-${fullDate[3].padStart(2, '0')}`;
        if (isValidDateString(cand)) date = cand;
      } else {
        const md = /(\d{1,2})月(\d{1,2})[日号]?/.exec(seg);
        if (md) {
          const cand = `${todayStr.slice(0, 4)}-${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`;
          if (isValidDateString(cand)) date = cand;
        }
      }
    }

    const timeMatch = /(\d{1,2}:\d{2})/.exec(seg);
    const extractedTime = timeMatch
      ? timeMatch[1]
          .split(':')
          .map((p) => p.padStart(2, '0'))
          .join(':')
      : undefined;

    // 去除日期、时间、容量(500ml/330ml)、咖啡因(150mg)及 #标签 数字后再提取金额
    const segWithoutDate = seg
      .replace(/#[^\s#，。,；;]+/g, ' ')
      .replace(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g, ' ')
      .replace(/\d{1,2}月\d{1,2}[日号]?/g, ' ')
      .replace(/\d{1,2}:\d{2}/g, ' ')
      .replace(/\d+(?:\.\d+)?\s*(?:ml|ML|毫升|mg|MG|毫克|杯|瓶|罐|份|天)/g, ' ');

    const amountMatch =
      /(?:[¥￥]|花了?|消费|付了?|支付|收入|赚了?|发了?|借给[^\d]{0,6}|借出[^\d]{0,6}|借入[^\d]{0,6}|还我|还给[^\d]{0,6}|还了[^\d]{0,6}|收回[^\d]{0,6}|退款|退了?|转账|转了?)\s*(\d+(?:\.\d{1,2})?)/.exec(
        segWithoutDate
      ) ??
      /(\d+(?:\.\d{1,2})?)\s*(?:元|块|rmb|RMB|块钱)/.exec(segWithoutDate) ??
      /(\d+(?:\.\d{1,2})?)/.exec(segWithoutDate);

    const matchedDrink = matchDrinkFromText(seg);

    let amountCents = 0;
    if (amountMatch) {
      try {
        amountCents = parseAmountToCents(amountMatch[1]);
      } catch {
        amountCents = 0;
      }
    }

    // 如果没有金额：依次尝试识别纯饮品(0元) -> 补剂/洗护健康打卡 -> 含截止日特征的待办
    if (amountCents <= 0) {
      if (matchedDrink) {
        drafts.push({
          id: generateId('draft'),
          kind: 'drink',
          amountCents: 0,
          date,
          time: extractedTime ?? getLocalTimeString(),
          accountId: null,
          tags,
          linkAction: 'drink',
          drinkInfo: matchedDrink,
          note: matchedDrink.name,
          confidence: 'high'
        });
        continue;
      }

      const checkinVerbMatch =
        /^(?:刚|刚刚|刚才|今天|已|已经)?(?:吃了|服用了|喝了|涂了|用了|滴了|喷了|打卡了?|洗了|换洗了?)\s*(.+)$/.exec(
          seg
        );
      if (checkinVerbMatch) {
        const targetRaw = checkinVerbMatch[1].replace(/[，。,；;！!]/g, '').trim();
        const isCareVerb = /洗了|换洗/.test(seg);
        const matched = matchHealthCheckinTarget(
          isCareVerb ? 'care' : 'supplement',
          undefined,
          targetRaw,
          options.healthConsumables ?? [],
          options.careRoutines ?? []
        );
        if (matched.targetId) {
          drafts.push({
            id: generateId('draft'),
            kind: 'health_checkin',
            amountCents: 0,
            date,
            time: extractedTime ?? getLocalTimeString(),
            accountId: null,
            checkinInfo: {
              targetType: matched.targetType,
              targetId: matched.targetId,
              targetName: matched.targetName,
              count: 1
            },
            note: matched.targetName,
            confidence: 'high'
          });
          continue;
        }
      }

      const inferredDue = resolveRelativeDueDateFromText(seg, todayStr);
      if (inferredDue && /(前|之前|发|交|提交|整理|汇报|开会|约|买|拿|寄)/.test(seg)) {
        const title = seg.trim().slice(0, 80);
        drafts.push({
          id: generateId('draft'),
          kind: 'todo',
          amountCents: 0,
          date: todayStr,
          accountId: null,
          todoInfo: {
            title,
            category: inferTodoCategoryFromText(seg, 'daily'),
            kind: 'todo',
            priority: /紧急|重要|ddl|DDL/.test(seg) ? 'high' : 'normal',
            dueDate: inferredDue
          },
          note: title,
          confidence: 'medium'
        });
      }
      continue;
    }

    // 识别交易类型
    let kind: AIDraftItem['kind'] = 'expense';
    let person: string | undefined;
    let debtId: string | undefined;
    let warning: string | undefined;
    let reimburseStage: ReimburseStage | undefined;

    const repayInMatch =
      /([\u4e00-\u9fa5A-Za-z]{1,6})还(?:给)?我|收回([\u4e00-\u9fa5A-Za-z]{1,6})(?:的)?(?:借款|欠款|钱)?/.exec(seg);
    const repayOutMatch =
      /(?:我)?还(?:给|了)([\u4e00-\u9fa5A-Za-z]{1,6})(?!信用卡|花呗)/.exec(seg);
    const lendMatch = /借(?:给|出给?)([\u4e00-\u9fa5A-Za-z]{1,6})/.exec(seg);
    const borrowMatch = /(?:向|找|跟)([\u4e00-\u9fa5A-Za-z]{1,6})借/.exec(seg);

    const isPendingReimburse = /待报销|帮导师|给导师|课题组|垫付|报销(?:未开票|等开票|等待开票|已提交)/.test(seg);
    const isReimburseArrived = !isPendingReimburse && /报销到账|收到报销|报销打款|报销入账/.test(seg);
    const isWishlistIntent = /想买|心愿单|冷静期|冷静\d+天|草单|打算买/.test(seg);

    if (isWishlistIntent) {
      const coolMatch = /冷静\s*(\d{1,3})\s*天/.exec(seg);
      const coolingDays = coolMatch ? Math.max(1, Math.min(365, Number(coolMatch[1]))) : 7;
      const cleanedWishName = seg
        .replace(/(想买|打算买|放进|加入|记入|心愿单|冷静期|草单|冷静\d+天|#\S+)/g, '')
        .replace(/\d+(?:\.\d{1,2})?\s*(?:元|块|块钱)?/g, '')
        .trim();
      const targetType: WishlistTargetType = detectConsumableInfo(seg)
        ? 'consumable'
        : detectGearInfo(seg, amountCents)
          ? 'gear'
          : 'expense';

      drafts.push({
        id: generateId('draft'),
        kind: 'wishlist',
        amountCents,
        date,
        accountId: null,
        tags,
        wishlistInfo: {
          name: cleanedWishName.slice(0, 28) || seg.slice(0, 28),
          coolingDays,
          targetType
        },
        note: cleanedWishName.slice(0, 60) || seg.slice(0, 60),
        confidence: 'high'
      });
      continue;
    }

    if (repayInMatch) {
      kind = 'repay_in';
      person = (repayInMatch[1] || repayInMatch[2])?.replace(/(昨天|今天|前天|刚刚|刚才)/g, '');
      const matched = matchActiveDebt(debts, 'repay_in', undefined, person);
      if (matched) {
        debtId = matched.id;
        person = matched.person;
      } else {
        warning = '未匹配到对应的借出记录，请手动选择借贷';
      }
    } else if (repayOutMatch && !/信用卡|花呗/.test(seg)) {
      kind = 'repay_out';
      person = repayOutMatch[1]?.replace(/(钱|借款|欠款).*$/, '');
      const matched = matchActiveDebt(debts, 'repay_out', undefined, person);
      if (matched) {
        debtId = matched.id;
        person = matched.person;
      } else {
        warning = '未匹配到对应的借入记录，请手动选择借贷';
      }
    } else if (lendMatch || /借出/.test(seg)) {
      kind = 'lend';
      person = lendMatch?.[1]?.replace(/(花|了|走|钱|微信|支付宝|银行卡|现金).*$/, '');
      if (!person) warning = '请补充借出对象姓名';
    } else if (borrowMatch || /借入/.test(seg)) {
      kind = 'borrow';
      person = borrowMatch?.[1];
      if (!person) warning = '请补充借入对象姓名';
    } else if (/退款|退货|退钱/.test(seg)) {
      kind = 'refund';
    } else if (/转到|转入|转账|还信用卡|还花呗/.test(seg)) {
      kind = 'transfer';
      warning = '请核对转出和转入账户';
    } else if (isReimburseArrived || (!isPendingReimburse && /工资|发薪|奖金|兼职|理财收益|收红包|收入|入账|赚了|津贴|助学金|奖学金/.test(seg))) {
      kind = 'income';
    }

    // 匹配账户
    let accountId = defaultAccountId;
    let toAccountId: string | null | undefined = undefined;
    const matchedAccounts = activeAccounts.filter((a) => {
      if (seg.includes(a.name)) return true;
      if (a.subType === 'wechat' && /微信|零钱/.test(seg)) return true;
      if (a.subType === 'alipay' && /支付宝|余额宝/.test(seg)) return true;
      if (a.subType === 'credit' && /花呗|信用卡/.test(seg)) return true;
      if (a.subType === 'bank' && /银行卡|储蓄卡|卡付/.test(seg)) return true;
      if (a.subType === 'cash' && /现金/.test(seg)) return true;
      return false;
    });

    if (kind === 'transfer') {
      accountId = matchedAccounts[0]?.id ?? defaultAccountId;
      toAccountId = matchedAccounts[1]?.id ?? activeAccounts.find((a) => a.id !== accountId)?.id ?? null;
    } else if (matchedAccounts.length > 0) {
      accountId = matchedAccounts[0].id;
    }

    let categoryId =
      kind === 'transfer' || kind === 'lend' || kind === 'borrow' || kind === 'repay_in' || kind === 'repay_out'
        ? undefined
        : isPendingReimburse
          ? REIMBURSE_CATEGORY_ID
          : matchCategoryByText(seg, kind === 'income' ? 'income' : 'expense', categories);

    if (kind === 'expense' && (categoryId === REIMBURSE_CATEGORY_ID || isPendingReimburse)) {
      categoryId = REIMBURSE_CATEGORY_ID;
      reimburseStage = detectReimburseStage(seg);
    }

    // 智能检测扩展联动（饮品咖啡因 / 装备资产 / 消耗品）
    let linkAction: AIDraftLinkAction = 'none';
    let drinkInfo: AIDraftItem['drinkInfo'];
    let gearInfo: AIDraftItem['gearInfo'];
    let consumableInfo: AIDraftItem['consumableInfo'];

    if (kind === 'expense') {
      if (matchedDrink) {
        linkAction = 'drink';
        drinkInfo = matchedDrink;
        if (!isPendingReimburse) categoryId = 'cat_s_fun_drink';
      } else {
        const gear = detectGearInfo(seg, amountCents);
        const cons = detectConsumableInfo(seg);
        if (cons && /消耗品/.test(seg)) {
          linkAction = 'consumable';
          consumableInfo = cons;
        } else if (gear) {
          linkAction = 'gear';
          gearInfo = gear;
        } else if (cons) {
          linkAction = 'consumable';
          consumableInfo = cons;
        }
      }
    }

    const cleanNote = seg.replace(/#[^\s#，。,；;]+/g, '').trim().slice(0, 80) || seg.slice(0, 80);
    const inferredMerchant =
      kind === 'expense' || kind === 'refund'
        ? (normalizeMerchantName(drinkInfo?.brand) ??
          inferMerchantFromTransaction(
            {
              id: '',
              type: kind,
              amountCents,
              categoryId,
              accountId,
              date,
              note: cleanNote,
              source: 'ai',
              createdAt: 0,
              updatedAt: 0
            },
            categories,
            accounts
          ))
        : undefined;

    drafts.push({
      id: generateId('draft'),
      kind,
      amountCents,
      date,
      time: extractedTime ?? (linkAction === 'drink' ? getLocalTimeString() : undefined),
      categoryId,
      accountId,
      toAccountId,
      person,
      debtId,
      reimburseStage,
      merchant: inferredMerchant,
      tags,
      linkAction,
      drinkInfo,
      gearInfo,
      consumableInfo,
      note: cleanNote,
      confidence:
        kind === 'lend' || kind === 'borrow' || kind === 'repay_in' || kind === 'repay_out' || kind === 'transfer'
          ? 'low'
          : 'medium',
      warning:
        warning ??
        (kind === 'lend' || kind === 'borrow' ? '离线规则识别借贷，请核对对方与账户' : undefined)
    });
  }

  return drafts;
}

/**
 * 浏览器端 Canvas 压缩图片并自动移除 EXIF：
 * - 普通图片限长边 1600px
 * - 长截图（高宽比 > 2.5）限短边宽度 1080px，最大高度 4096px，避免糊成马赛克
 */
export async function compressImageForAI(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取所选图片'));
      el.src = objectUrl;
    });

    const { naturalWidth: w, naturalHeight: h } = img;
    let targetW = w;
    let targetH = h;

    if (h / Math.max(w, 1) > 2.5) {
      if (targetW > 1080) {
        const ratio = 1080 / targetW;
        targetW = 1080;
        targetH = Math.round(targetH * ratio);
      }
      if (targetH > 4096) {
        const ratio = 4096 / targetH;
        targetH = 4096;
        targetW = Math.round(targetW * ratio);
      }
    } else {
      const maxDim = Math.max(w, h);
      if (maxDim > 1600) {
        const ratio = 1600 / maxDim;
        targetW = Math.round(w * ratio);
        targetH = Math.round(h * ratio);
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, targetW);
    canvas.height = Math.max(1, targetH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('当前浏览器不支持 Canvas 图片压缩');
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function buildSystemPrompt(
  accounts: Account[],
  categories: Category[],
  todayStr: string,
  debts: Debt[] = [],
  healthConsumables: ConsumableItem[] = [],
  careRoutines: CareRoutineItem[] = []
): string {
  const weekday = getWeekdayLabel(todayStr);
  const accList = accounts
    .filter((a) => !a.isArchived)
    .map((a) => `${a.id}:${a.name}`)
    .join(', ');
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const parentIds = new Set(categories.filter((c) => c.parentId && !c.isArchived).map((c) => c.parentId!));
  const formatLeaf = (c: Category) => {
    const p = c.parentId ? catMap.get(c.parentId) : undefined;
    return `${c.id}:${p ? `${p.name}/${c.name}` : c.name}`;
  };
  const expCats = categories
    .filter((c) => !c.isArchived && !c.isSystem && c.type === 'expense' && !parentIds.has(c.id))
    .map(formatLeaf)
    .join(', ');
  const incCats = categories
    .filter((c) => !c.isArchived && !c.isSystem && c.type === 'income' && !parentIds.has(c.id))
    .map(formatLeaf)
    .join(', ');
  const activeDebtsText = debts
    .filter((d) => d.status === 'active')
    .map(
      (d) =>
        `${d.id}:${d.direction === 'lend' ? '借出' : '借入'}:${d.person}:未结¥${((d.principalCents - d.settledPrincipalCents) / 100).toFixed(2)}`
    )
    .join(', ');
  const activeSuppsText = healthConsumables
    .filter((c) => c.syncToHealth && c.status === 'in_use')
    .map((c) => `${c.id}:${c.name}`)
    .join(', ');
  const activeCaresText = careRoutines
    .filter((c) => !c.isArchived)
    .map((c) => `${c.id}:${c.name}`)
    .join(', ');

  return [
    `你是个人全功能记账、健康打卡与待办备忘提取助手。当前本地日期是 ${todayStr}（${weekday}），当前时间 ${getLocalTimeString()}。`,
    `可用账户(id:名称): ${accList}`,
    `可用支出二级分类(id:一级/二级): ${expCats}`,
    `可用收入二级分类(id:一级/二级): ${incCats}`,
    `进行中的借贷(id:方向:对方:未结金额): ${activeDebtsText || '无'}`,
    `在用补剂/药箱项目(id:名称): ${activeSuppsText || '无'}`,
    `活跃洗护打卡项目(id:名称): ${activeCaresText || '无'}`,
    '请从用户输入（一句话混合输入或账单/小票图片）中同时拆出所有不同类型的条目，支持：账单(含饮品/装备/消耗品联动)、独立饮品、心愿单、待办(todo)、备忘(memo)、健康打卡(health_checkin)。只输出严格 JSON：',
    '{"items":[{"kind":"expense|income|transfer|refund|lend|borrow|repay_in|repay_out|drink|wishlist|todo|memo|health_checkin","amount":12.50,"date":"YYYY-MM-DD","time":"HH:mm","categoryId":"匹配id","accountId":"匹配id","toAccountId":"转账目标id","person":"对方姓名","debtId":"匹配借贷id","interest":0,"dueDate":"YYYY-MM-DD","reimburseStage":"unbilled|waiting_invoice|submitted","merchant":"商户/品牌/食堂/软件游戏名","tags":["标签"],"linkAction":"none|drink|gear|consumable","drinkInfo":{"name":"无糖可口可乐 (500ml)","category":"soda_bottled|coffee|milk_tea|tea|energy|caffeine_free","caffeineMg":50,"volumeMl":500,"healthTier":"clean|moderate|unhealthy","sugarG":0,"sugarLevel":"none|low|half|full"},"gearInfo":{"name":"装备名","categoryLabel":"数码手机|电脑办公|自行车/骑行|摄影器材|影音游戏|家电家具|运动户外|其他装备"},"consumableInfo":{"name":"消耗品名","categoryLabel":"护肤洗护|日用替芯|生活日用|营养补剂|宠物消耗","trackingMode":"daily|usage"},"wishlistInfo":{"name":"心愿物品名","coolingDays":7,"targetType":"gear|consumable|expense"},"todoInfo":{"title":"待办或备忘标题","category":"lab|love|daily|memo","kind":"todo|memo","priority":"high|normal|low","dueDate":"YYYY-MM-DD","dueTime":"HH:mm","pinned":false},"checkinInfo":{"targetType":"supplement|care","targetId":"匹配id","targetName":"补剂或洗护名称","count":1},"note":"简短备注","confidence":"high|medium|low"}]}',
    '核心规则：',
    '1) 涉及待报销/帮课题组或导师垫付，categoryId 填 cat_s_other_reimburse，并设置 reimburseStage（未开票 unbilled / 等待开票 waiting_invoice / 已提交报销 submitted）；',
    '2) 别人还我钱用 repay_in、我还别人钱用 repay_out，并尽可能匹配上述进行中的借贷 debtId；',
    '3) 涉及咖啡、奶茶、可乐、瓶装饮料、茶饮、功能饮料：若有花费则 kind="expense" 且 linkAction="drink" 并填 drinkInfo（不要再拆出重复的独立 drink 条目！同时识别糖度 sugarLevel、估算游离糖 sugarG 与健康分级 healthTier：纯茶/黑咖=clean，无糖可乐/元气森林等代糖碳酸或轻乳茶/少糖拿铁=moderate，含糖可乐/冰红茶/维他柠檬茶/半全糖奶茶/功能饮料=unhealthy）；若免费/自冲无花费则 kind="drink"、amount=0、linkAction="drink"；',
    '4) 购买耐用数码/电脑/外设/自行车/相机/家电等可长期折旧的装备时，设置 linkAction="gear" 并填 gearInfo；购买护肤洗护/日抛/刷头/纸巾/洗衣液/补剂等消耗品时，设置 linkAction="consumable" 并填 consumableInfo；',
    '5) 涉及待办任务（如“周五前发导师”、“明天记得拿快递”）用 kind="todo" 并填 todoInfo，将“明天/本周五/下周三”基于今天(${todayStr} ${weekday})准确换算为 YYYY-MM-DD，category 按场景选 lab(课题组)/love(谈恋爱)/daily(日常)；纯随手记录/想法/喜好（如“备忘：对象周末想吃寿喜烧”）用 kind="memo"，不填 dueDate；',
    '6) 涉及服药/吃补剂/洗衣服/洗内裤/洗袜子等打卡（如“刚吃了鱼油”、“洗完内裤了”）用 kind="health_checkin" 并填 checkinInfo，尽量从上方列表中匹配对应的 targetId 与 targetType("supplement"|"care")；',
    '7) 若输入或截图中出现明确商户/品牌/餐饮小店/食堂/软件或游戏名（如瑞幸、二食堂、大牛牛肉面、Steam），提取简短名称填入 merchant 字段；文本中的 #标签 去掉#号放入 tags 数组；未涉及的字段直接省略（不要填 null 或空字符串）；不要输出任何多余解释。'
  ].join('\n');
}

export async function parseWithOnlineAI(params: {
  config: AIConfig;
  text: string;
  imageDataUrl?: string | null;
  accounts: Account[];
  categories: Category[];
  debts?: Debt[];
  healthConsumables?: ConsumableItem[];
  careRoutines?: CareRoutineItem[];
  todayStr?: string;
}): Promise<AIDraftItem[]> {
  const {
    config,
    text,
    imageDataUrl,
    accounts,
    categories,
    debts = [],
    healthConsumables = [],
    careRoutines = []
  } = params;
  const todayStr = params.todayStr ?? getLocalDateString();

  if (!config.apiKey.trim()) {
    throw new Error('尚未配置 AI API Key');
  }
  if (!config.baseUrl.trim() || !config.model.trim()) {
    throw new Error('请先完善 AI 接口地址与模型名称');
  }
  if (imageDataUrl && !config.supportsVision) {
    throw new Error(`当前模型（${config.model}）未开启多模态识图，请在设置中切换支持视觉的模型（如百炼 qwen-vl-plus / OpenRouter / OpenAI）`);
  }

  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const userContent: unknown = imageDataUrl
    ? [
        {
          type: 'text',
          text: text.trim() || '请识别这张图片中的消费、收入、退款、报销、饮品咖啡因、装备/消耗品或借贷信息并提取为 JSON。'
        },
        {
          type: 'image_url',
          image_url: { url: imageDataUrl }
        }
      ]
    : text.trim();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 28_000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: config.model.trim(),
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content: buildSystemPrompt(accounts, categories, todayStr, debts, healthConsumables, careRoutines)
          },
          { role: 'user', content: userContent }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`AI 服务返回错误 (${res.status}): ${errBody.slice(0, 140) || res.statusText}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('AI 未返回有效内容');
    }

    const drafts = sanitizeAndValidateAIJson(content, accounts, categories, todayStr, debts, {
      healthConsumables,
      careRoutines
    });
    if (drafts.length === 0) {
      throw new Error('未从输入中识别出有效记录，请补充说明后重试');
    }
    return drafts;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('AI 请求超时（28秒），请检查网络或服务商状态');
    }
    if (err instanceof TypeError) {
      throw new Error('网络请求失败（可能是断网或该接口不支持浏览器 CORS 跨域直连）');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function testAIConnection(config: AIConfig): Promise<string> {
  if (!config.apiKey.trim() || !config.baseUrl.trim() || !config.model.trim()) {
    throw new Error('请先填写完整的接口地址、模型名称和 API Key');
  }
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: config.model.trim(),
        max_tokens: 16,
        messages: [{ role: 'user', content: '回复 OK 两个字母即可' }]
      }),
      signal: controller.signal
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 120)}`);
    }
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content?.trim() || '连接成功';
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('连接超时（15秒）');
    }
    if (err instanceof TypeError) {
      throw new Error('连接失败：可能存在网络异常或目标接口未允许浏览器 CORS 跨域访问');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
