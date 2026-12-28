import { z } from 'zod';
import type { Account, AIConfig, AIDraftItem, Category } from '../types';
import {
  addDaysToDateString,
  getLocalDateString,
  getWeekdayLabel,
  isValidDateString
} from '../utils/date';
import { parseAmountToCents } from '../utils/money';
import { generateId } from './ledgerService';
import { matchCategoryByText } from './importExportService';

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
    id: 'dashscope',
    name: '阿里云百炼（通义千问）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-vl-plus',
    supportsVision: true,
    note: '支持文本 + 支付截图/小票识图，国内直连稳定'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    supportsVision: false,
    note: '纯文本快记性价比高（当前官方模型不支持图片识图）'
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

const RawAIItemSchema = z.object({
  kind: z.enum(['expense', 'income', 'transfer', 'refund', 'lend', 'borrow']).default('expense'),
  amount: z.union([z.number(), z.string()]),
  date: z.string().optional(),
  time: z.string().optional(),
  categoryId: z.string().optional().nullable(),
  categoryName: z.string().optional().nullable(),
  accountId: z.string().optional().nullable(),
  accountName: z.string().optional().nullable(),
  toAccountId: z.string().optional().nullable(),
  toAccountName: z.string().optional().nullable(),
  person: z.string().optional().nullable(),
  dueDate: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
  confidence: z.enum(['high', 'medium', 'low']).optional()
});

const RawAIResponseSchema = z.union([
  z.object({ items: z.array(RawAIItemSchema) }),
  z.array(RawAIItemSchema)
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
  if (kind === 'transfer' || kind === 'lend' || kind === 'borrow') return undefined;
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
 * 清洗模型返回的脏文本（剥离 Markdown code fence / 前后解释性文字），并通过 Zod 严格校验为合法草稿。
 */
export function sanitizeAndValidateAIJson(
  rawText: string,
  accounts: Account[],
  categories: Category[],
  todayStr: string = getLocalDateString()
): AIDraftItem[] {
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // 尝试截取最外层 JSON 对象或数组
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
    throw new Error(`AI 返回字段校验失败: ${validated.error.issues[0]?.message ?? '格式不符'}`);
  }

  const rawItems = Array.isArray(validated.data) ? validated.data : validated.data.items;
  const defaultAccountId = accounts.find((a) => !a.isArchived)?.id ?? null;

  const drafts: AIDraftItem[] = [];
  for (const item of rawItems) {
    let amountCents = 0;
    try {
      amountCents = Math.abs(parseAmountToCents(item.amount));
    } catch {
      continue;
    }
    if (amountCents <= 0) continue;

    const warnings: string[] = [];
    let date = todayStr;
    if (item.date && isValidDateString(item.date)) {
      date = item.date;
    } else if (item.date) {
      warnings.push('日期格式已自动回退为今天，请核对');
    }

    const note = (item.note ?? '').trim() || 'AI 识别记账';
    const accountId = resolveAccountId(item.accountId, item.accountName, accounts, defaultAccountId);
    let toAccountId: string | null | undefined = undefined;

    if (item.kind === 'transfer') {
      toAccountId = resolveAccountId(item.toAccountId, item.toAccountName, accounts, null);
      if (!toAccountId || toAccountId === accountId) {
        toAccountId = accounts.find((a) => !a.isArchived && a.id !== accountId)?.id ?? null;
        warnings.push('请确认转入账户');
      }
    }

    const categoryId = resolveCategoryId(item.kind, item.categoryId, item.categoryName, note, categories);
    const person = item.person?.trim() || undefined;
    if ((item.kind === 'lend' || item.kind === 'borrow') && !person) {
      warnings.push('借贷缺少对方姓名，请补充');
    }

    const dueDate = item.dueDate && isValidDateString(item.dueDate) ? item.dueDate : undefined;

    drafts.push({
      id: generateId('draft'),
      kind: item.kind,
      amountCents,
      date,
      time: item.time,
      categoryId,
      accountId,
      toAccountId,
      person,
      dueDate,
      note,
      confidence: warnings.length > 0 ? 'low' : (item.confidence ?? 'high'),
      warning: warnings.length > 0 ? warnings.join('；') : undefined
    });
  }

  return drafts;
}

/**
 * 离线中文自然语言规则解析器（用于断网或未配置 AI Key 时对文本输入兜底）。
 * 支持：多笔分句、相对日期（今天/昨天/前天/M月D日）、支出/收入/退款/转账/借出/借入与常见账户分类匹配。
 */
export function parseChineseTextLocally(
  inputText: string,
  accounts: Account[],
  categories: Category[],
  todayStr: string = getLocalDateString()
): AIDraftItem[] {
  const segments = inputText
    .split(/[\n;；。]+|(?<=[^\d])[,，](?=[^\d])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const defaultAccountId = activeAccounts[0]?.id ?? null;
  const drafts: AIDraftItem[] = [];

  for (const seg of segments) {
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

    // 去除日期数字后再提取金额，避免把 "12月5日" 当成金额
    const segWithoutDate = seg
      .replace(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g, ' ')
      .replace(/\d{1,2}月\d{1,2}[日号]?/g, ' ')
      .replace(/\d{1,2}:\d{2}/g, ' ');

    const amountMatch =
      /(?:[¥￥]|花了?|消费|付了?|支付|收入|赚了?|发了?|借给[^\d]{0,6}|借出[^\d]{0,6}|借入[^\d]{0,6}|借了?|退款|退了?|转账|转了?)\s*(\d+(?:\.\d{1,2})?)/.exec(
        segWithoutDate
      ) ?? /(\d+(?:\.\d{1,2})?)\s*(?:元|块|rmb|RMB|块钱)/.exec(segWithoutDate) ?? /(\d+(?:\.\d{1,2})?)/.exec(segWithoutDate);

    if (!amountMatch) continue;

    let amountCents = 0;
    try {
      amountCents = parseAmountToCents(amountMatch[1]);
    } catch {
      continue;
    }
    if (amountCents <= 0) continue;

    // 识别交易类型
    let kind: AIDraftItem['kind'] = 'expense';
    let person: string | undefined;
    let warning: string | undefined;

    const lendMatch = /借(?:给|出给?)([\u4e00-\u9fa5A-Za-z]{1,6})/.exec(seg);
    const borrowMatch = /(?:向|找|跟)([\u4e00-\u9fa5A-Za-z]{1,6})借/.exec(seg);

    if (lendMatch || /借出/.test(seg)) {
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
    } else if (/工资|发薪|奖金|兼职|理财收益|收红包|收入|入账|赚了|报销/.test(seg)) {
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

    const categoryId =
      kind === 'transfer' || kind === 'lend' || kind === 'borrow'
        ? undefined
        : matchCategoryByText(seg, kind === 'income' ? 'income' : 'expense', categories);

    drafts.push({
      id: generateId('draft'),
      kind,
      amountCents,
      date,
      categoryId,
      accountId,
      toAccountId,
      person,
      note: seg.slice(0, 80),
      confidence: kind === 'lend' || kind === 'borrow' || kind === 'transfer' ? 'low' : 'medium',
      warning: warning ?? (kind === 'lend' || kind === 'borrow' ? '离线规则识别借贷，请核对对方与账户' : undefined)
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
      // 鸿蒙/手机长截图策略：优先保证文字宽度清晰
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

function buildSystemPrompt(accounts: Account[], categories: Category[], todayStr: string): string {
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

  return [
    `你是个人记账结构化提取助手。当前本地日期是 ${todayStr}（${weekday}）。`,
    `可用账户(id:名称): ${accList}`,
    `可用支出二级分类(id:一级/二级): ${expCats}`,
    `可用收入二级分类(id:一级/二级): ${incCats}`,
    '请从用户输入（文本或账单/小票图片）中提取所有记账条目，只输出严格 JSON，格式为：',
    '{"items":[{"kind":"expense|income|transfer|refund|lend|borrow","amount":12.50,"date":"YYYY-MM-DD","time":"HH:mm","categoryId":"匹配id","accountId":"匹配id","toAccountId":"转账目标id","person":"借贷对方姓名","dueDate":"YYYY-MM-DD","note":"简短备注","confidence":"high|medium|low"}]}',
    '规则：1) amount 为正数（单位元）；2) 借钱给别人用 lend，向别人借钱用 borrow；3) 退款用 refund 并匹配原支出分类；4) 未提及日期则填今天；5) 不要输出任何解释或多余文字。'
  ].join('\n');
}

export async function parseWithOnlineAI(params: {
  config: AIConfig;
  text: string;
  imageDataUrl?: string | null;
  accounts: Account[];
  categories: Category[];
  todayStr?: string;
}): Promise<AIDraftItem[]> {
  const { config, text, imageDataUrl, accounts, categories } = params;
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
          text: text.trim() || '请识别这张图片中的消费、收入、退款或借贷信息并提取为 JSON。'
        },
        {
          type: 'image_url',
          image_url: { url: imageDataUrl }
        }
      ]
    : text.trim();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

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
          { role: 'system', content: buildSystemPrompt(accounts, categories, todayStr) },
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

    const drafts = sanitizeAndValidateAIJson(content, accounts, categories, todayStr);
    if (drafts.length === 0) {
      throw new Error('未从输入中识别出有效金额记录，请补充说明后重试');
    }
    return drafts;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('AI 请求超时（25秒），请检查网络或服务商状态');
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
