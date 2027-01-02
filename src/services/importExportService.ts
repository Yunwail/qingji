import Papa from 'papaparse';
import { z } from 'zod';
import {
  db,
  getAutoBookkeepingRules,
  getCustomDrinkPresets,
  getDrinkResistLogs,
  getMerchantAliasRules,
  getPreferences,
  savePreferences,
  withRevisionSuppressed,
  type QingJiDB
} from '../db/database';
import type {
  Account,
  AppPreferences,
  Category,
  ImportBatch,
  LedgerEntry,
  ReimburseStage,
  Transaction
} from '../types';
import { sha256Hex } from '../utils/checksum';
import { getLocalDateString, isValidDateString } from '../utils/date';
import { centsToYuanString, MAX_AMOUNT_CENTS, parseAmountToCents } from '../utils/money';
import {
  buildLedgerEntriesForTransaction,
  generateId,
  getLatestAdjustmentDate,
  normalizeTransactionTags
} from './ledgerService';
import { normalizeMerchantName } from './merchantService';
import { applyAutoRuleToDraft, matchAutoBookkeepingRule } from './autoRuleService';

export type BillPlatform = 'wechat' | 'alipay' | 'jinsha' | 'csv';

export interface ImportPreviewRow {
  rowId: string;
  platform: BillPlatform;
  date: string;
  time?: string;
  type: 'expense' | 'income' | 'refund' | 'transfer';
  amountCents: number;
  paymentMethod: string;
  counterparty: string;
  product: string;
  statusText: string;
  note: string;
  merchant?: string;
  tags?: string[];
  reimburseStatus?: 'pending';
  reimburseStage?: ReimburseStage;
  matchedRuleName?: string;
  categoryId?: string;
  toAccountId?: string | null;
  externalTradeNo?: string;
  importHash: string;
  selected: boolean;
  isDuplicate: boolean;
  duplicateReason?: string;
  possibleManualDuplicate: boolean;
  skipReason?: string;
}

export interface ParsedBillPreview {
  platform: BillPlatform;
  fileName: string;
  rows: ImportPreviewRow[];
  paymentMethods: string[];
  suggestedAccountMap: Record<string, string>;
  totalRawRows: number;
  ignoredStatusCount: number;
}

export interface CommitImportResult {
  batch: ImportBatch;
  calibrationWarnings: string[];
}

const MERCHANT_CATEGORY_RULES: Array<{ keywords: string[]; categoryId: string; type: 'expense' | 'income' }> = [
  // ---- 日常支出 ----
  { keywords: ['公共交通', '地铁', '公交', '共享单车', '单车', '哈啰', '青桔'], categoryId: 'cat_s_daily_transit', type: 'expense' },
  { keywords: ['打车', '滴滴', '出租车', '高德'], categoryId: 'cat_s_daily_taxi', type: 'expense' },
  { keywords: ['洗衣服', '洗澡', '理发', '洗护'], categoryId: 'cat_s_daily_laundry', type: 'expense' },
  { keywords: ['生活用品', '清洁用品', '超市', '盒马', '永辉', '沃尔玛', '山姆', '大润发', '屈臣氏', '日用', '百货', '菜市场'], categoryId: 'cat_s_daily_goods', type: 'expense' },
  // ---- 吃喝玩乐 ----
  { keywords: ['咖饮奶茶', '奶茶', '咖啡', '饮料', '星巴克', '瑞幸', '霸王茶姬', '喜茶', '蜜雪'], categoryId: 'cat_s_fun_drink', type: 'expense' },
  { keywords: ['零食', '苹果干', '苹果糖', '面包', '甜品', '水果'], categoryId: 'cat_s_fun_snack', type: 'expense' },
  { keywords: ['下馆子', '火锅', '烧烤', '聚餐', '餐厅', '饭店'], categoryId: 'cat_s_fun_dining', type: 'expense' },
  { keywords: ['旅行', '车票', '铁路', '12306', '火车', '航空', '机票', '酒店', '民宿', '景区', '门票'], categoryId: 'cat_s_fun_travel', type: 'expense' },
  { keywords: ['电影', '影城', '猫眼', '淘票票', '游戏', 'Steam', '盲盒', 'KTV', '吃喝玩乐'], categoryId: 'cat_s_fun_ent', type: 'expense' },
  // ---- 日常三餐（放在火锅/奶茶/零食之后避免抢占） ----
  { keywords: ['三餐', '午饭', '晚饭', '早饭', '早餐', '食堂', '豆浆', '外卖', '美团', '饿了么', '面馆', '麦当劳', '肯德基', '小吃', '便利店', '餐饮'], categoryId: 'cat_s_daily_meals', type: 'expense' },
  // ---- 基本固定 ----
  { keywords: ['房租', '物业', '水费', '电费', '燃气', '供暖', '自如', '贝壳'], categoryId: 'cat_s_fixed_housing', type: 'expense' },
  { keywords: ['话费', '流量', '宽带', '手机充值', '中国移动', '中国联通', '中国电信'], categoryId: 'cat_s_fixed_telecom', type: 'expense' },
  { keywords: ['软件消费', '软件会员', '加速器', 'token', '腾讯视频', '爱奇艺', '网易云', 'QQ音乐', 'B站', '哔哩哔哩', '云服务'], categoryId: 'cat_s_fixed_software', type: 'expense' },
  { keywords: ['健身房', '健身', '运动'], categoryId: 'cat_s_fixed_fitness', type: 'expense' },
  // ---- 购物消费 ----
  { keywords: ['鞋服', '服饰', '优衣库', '鞋', '衣服'], categoryId: 'cat_s_shop_clothes', type: 'expense' },
  { keywords: ['数码产品', '数码电器', '数码', '苹果', '华为商城', '电脑', '手机'], categoryId: 'cat_s_shop_digital', type: 'expense' },
  { keywords: ['网购', '购物', '淘宝', '天猫', '京东', '拼多多', '抖音电商', '得物', '唯品会', '烟酒', '苏宁'], categoryId: 'cat_s_shop_online', type: 'expense' },
  // ---- 人情往来 ----
  { keywords: ['红包', '随礼', '礼金', '转账给', '人情/转账'], categoryId: 'cat_s_social_redpacket', type: 'expense' },
  { keywords: ['礼品', '礼物', '师兄礼物', '鲜花', '请客', '人情'], categoryId: 'cat_s_social_gift', type: 'expense' },
  // ---- 其他刚需 ----
  { keywords: ['药品', '医疗', '医院', '药房', '药店', '诊所', '体检', '挂号', '医保', '口腔', '牙科'], categoryId: 'cat_s_other_med', type: 'expense' },
  { keywords: ['书店', '图书', '课程', '学费', '培训', '考试', '报名', '得到', '极客时间', '文具'], categoryId: 'cat_s_other_study', type: 'expense' },
  { keywords: ['待报销'], categoryId: 'cat_s_other_reimburse', type: 'expense' },
  { keywords: ['日常开销', '固定开销'], categoryId: 'cat_s_daily_goods', type: 'expense' },
  // ---- 收入 ----
  { keywords: ['津贴补助', '研究生补助', '补助', '补贴'], categoryId: 'cat_s_inc_stipend', type: 'income' },
  { keywords: ['奖学金', '奖金', '绩效', '年终'], categoryId: 'cat_s_inc_bonus', type: 'income' },
  { keywords: ['基本工资', '职业收入', '工资', '薪资', '代发'], categoryId: 'cat_s_inc_salary', type: 'income' },
  { keywords: ['兼职'], categoryId: 'cat_s_inc_parttime', type: 'income' },
  { keywords: ['生活费', '零花钱'], categoryId: 'cat_s_inc_allowance', type: 'income' },
  { keywords: ['红包'], categoryId: 'cat_s_inc_redpacket', type: 'income' },
  { keywords: ['他人转账'], categoryId: 'cat_s_inc_transfer', type: 'income' },
  { keywords: ['理财', '基金', '股票', '利息', '分红', '余额宝收益', '零钱通收益'], categoryId: 'cat_s_inc_invest', type: 'income' },
  { keywords: ['闲置', '二手', '返现'], categoryId: 'cat_s_inc_secondhand', type: 'income' }
];

export function matchCategoryByText(
  text: string,
  targetType: 'expense' | 'income',
  categories: Category[]
): string {
  const activeIds = new Set(categories.filter((c) => !c.isArchived && c.type === targetType).map((c) => c.id));
  const lower = text.toLowerCase();

  for (const rule of MERCHANT_CATEGORY_RULES) {
    if (rule.type !== targetType) continue;
    if (!activeIds.has(rule.categoryId)) continue;
    if (rule.keywords.some((kw) => lower.includes(kw.toLowerCase()))) {
      return rule.categoryId;
    }
  }

  // 优先匹配二级分类名，再匹配无子类的自定义分类名
  const leafCats = categories.filter((c) => !c.isArchived && !c.isSystem && c.type === targetType && Boolean(c.parentId));
  for (const cat of leafCats) {
    if (cat.name && lower.includes(cat.name.toLowerCase())) {
      return cat.id;
    }
  }
  for (const cat of categories) {
    if (cat.isArchived || cat.isSystem || cat.type !== targetType) continue;
    if (cat.name && lower.includes(cat.name.toLowerCase())) {
      return cat.id;
    }
  }

  const fallbackId = targetType === 'expense' ? 'cat_s_other_misc' : 'cat_s_inc_other';
  if (activeIds.has(fallbackId)) return fallbackId;
  const firstLeaf = leafCats[0];
  if (firstLeaf) return firstLeaf.id;
  const first = categories.find((c) => !c.isArchived && !c.isSystem && c.type === targetType);
  return first?.id ?? fallbackId;
}

export function suggestAccountForPaymentMethod(
  paymentMethod: string,
  platform: BillPlatform,
  accounts: Account[]
): string {
  const active = accounts.filter((a) => !a.isArchived);
  const text = paymentMethod.trim();

  // 先尝试按账户名精准包含
  for (const acc of active) {
    if (text && (text.includes(acc.name) || acc.name.includes(text))) {
      return acc.id;
    }
  }

  if (/花呗|信用|白条|分期/.test(text)) {
    const credit = active.find((a) => a.subType === 'credit' || a.type === 'liability');
    if (credit) return credit.id;
  }
  if (/银行|储蓄卡|借记卡|招商|工商|建设|农业|中国银行|交通银行|邮储|中信|平安|浦发|民生|广发|兴业/.test(text)) {
    const bank = active.find((a) => a.subType === 'bank');
    if (bank) return bank.id;
  }
  if (/零钱|微信/.test(text)) {
    const wx = active.find((a) => a.subType === 'wechat');
    if (wx) return wx.id;
  }
  if (/余额宝|支付宝|账户余额/.test(text)) {
    const ali = active.find((a) => a.subType === 'alipay');
    if (ali) return ali.id;
  }
  if (/现金/.test(text)) {
    const cash = active.find((a) => a.subType === 'cash');
    if (cash) return cash.id;
  }

  const defaultByPlatform = active.find((a) => a.subType === platform);
  if (defaultByPlatform) return defaultByPlatform.id;
  const wechatAcc = active.find((a) => a.subType === 'wechat');
  return wechatAcc?.id ?? active[0]?.id ?? '';
}

/**
 * 自动检测 UTF-8（含 BOM）与 GB18030/GBK 编码，彻底解决支付宝 CSV 中文乱码。
 */
export function decodeBufferAuto(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // 检测 UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

function normalizeDateTime(raw: unknown): { date: string; time?: string } | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 25569) {
    // Excel 序列日期转本地 YYYY-MM-DD HH:mm
    const utcMs = Math.round((raw - 25569) * 86_400_000);
    const d = new Date(utcMs);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return { date: `${y}-${m}-${day}`, time: `${hh}:${mm}` };
  }

  const str = String(raw ?? '').trim();
  if (!str) return null;
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\sT]+(\d{1,2}):(\d{2}))?/.exec(str);
  if (!match) return null;

  const date = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  if (!isValidDateString(date)) return null;
  const time = match[4] && match[5] ? `${match[4].padStart(2, '0')}:${match[5]}` : undefined;
  return { date, time };
}

function cleanTradeNo(raw: unknown): string | undefined {
  const str = String(raw ?? '').trim().replace(/^['"\t]+|['"\t]+$/g, '');
  if (!str || str === '/' || str === '-') return undefined;
  return str;
}

function findHeaderRowIndex(matrix: unknown[][]): { headerIndex: number; detectedPlatform: BillPlatform | null } {
  for (let i = 0; i < Math.min(matrix.length, 40); i += 1) {
    const cells = matrix[i].map((c) => String(c ?? '').trim());
    const joined = cells.join('|');

    // 1. 微信 / 支付宝原始账单
    const hasWechatAlipayTime = cells.some((c) => c.includes('交易时间') || c.includes('付款时间'));
    const hasAmount = cells.some((c) => c.includes('金额'));
    const hasWechatAlipayDir = cells.some((c) => c.includes('收/支') || c.includes('收支'));
    if (hasWechatAlipayTime && hasAmount && hasWechatAlipayDir) {
      let detectedPlatform: BillPlatform | null = null;
      if (joined.includes('交易订单号') || joined.includes('收/付款方式') || joined.includes('交易分类')) {
        detectedPlatform = 'alipay';
      } else if (joined.includes('支付方式') || joined.includes('交易单号') || joined.includes('当前状态')) {
        detectedPlatform = 'wechat';
      }
      return { headerIndex: i, detectedPlatform };
    }

    // 2. 鲸鲨记账 CSV（收支类型,账单类型,金额,分类,子分类,记账日期,备注,记账用户）
    const hasJinshaType = cells.some((c) => c === '收支类型');
    const hasJinshaDate = cells.some((c) => c === '记账日期');
    if (hasJinshaType && hasJinshaDate && hasAmount) {
      return { headerIndex: i, detectedPlatform: 'jinsha' };
    }

    // 3. 轻记导出 CSV 或通用记账 CSV（日期,类型,金额...）
    const hasGenericDate = cells.some((c) => c === '日期' || c === '记账日期' || c === '时间');
    const hasGenericType = cells.some((c) => c === '类型' || c === '收支类型' || c === '收/支');
    if (hasGenericDate && hasGenericType && hasAmount) {
      return { headerIndex: i, detectedPlatform: 'csv' };
    }
  }
  return { headerIndex: -1, detectedPlatform: null };
}

function getField(rowObj: Record<string, unknown>, candidates: string[]): string {
  for (const key of Object.keys(rowObj)) {
    const cleanKey = key.trim();
    if (candidates.some((cand) => cleanKey === cand || cleanKey.includes(cand))) {
      return String(rowObj[key] ?? '').trim();
    }
  }
  return '';
}

function getRawField(rowObj: Record<string, unknown>, candidates: string[]): unknown {
  for (const key of Object.keys(rowObj)) {
    const cleanKey = key.trim();
    if (candidates.some((cand) => cleanKey === cand || cleanKey.includes(cand))) {
      return rowObj[key];
    }
  }
  return '';
}

export async function parseBillFile(
  fileName: string,
  buffer: ArrayBuffer,
  preferredPlatform?: BillPlatform,
  targetDb: QingJiDB = db
): Promise<ParsedBillPreview> {
  const lowerName = fileName.toLowerCase();
  let matrix: unknown[][] = [];

  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    const XLSX = await import('xlsx');
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheet = workbook.SheetNames[0];
    if (!firstSheet) {
      throw new Error('Excel 文件中没有可读取的工作表');
    }
    const sheet = workbook.Sheets[firstSheet];
    matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '' });
  } else {
    const text = decodeBufferAuto(buffer);
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
    matrix = parsed.data;
  }

  const { headerIndex, detectedPlatform } = findHeaderRowIndex(matrix);
  if (headerIndex < 0) {
    throw new Error('未能识别账单表头，目前支持微信、支付宝、鲸鲨记账及含「日期/类型/金额」的通用 CSV/XLSX 账单');
  }

  const platform: BillPlatform =
    preferredPlatform ??
    detectedPlatform ??
    (lowerName.includes('鲸鲨')
      ? 'jinsha'
      : lowerName.includes('alipay') || lowerName.includes('支付宝')
        ? 'alipay'
        : lowerName.includes('微信') || lowerName.includes('wechat')
          ? 'wechat'
          : 'csv');

  const headers = matrix[headerIndex].map((h) => String(h ?? '').trim());

  const [accounts, categories, existingTxs, autoRules, merchantAliasRules] = await Promise.all([
    targetDb.accounts.toArray(),
    targetDb.categories.toArray(),
    targetDb.transactions.toArray(),
    getAutoBookkeepingRules(targetDb),
    getMerchantAliasRules(targetDb)
  ]);

  const existingTradeNos = new Set<string>();
  const existingHashes = new Set<string>();
  const manualDateAmountSet = new Set<string>();

  for (const tx of existingTxs) {
    if (tx.externalTradeNo) existingTradeNos.add(tx.externalTradeNo);
    if (tx.importHash) existingHashes.add(tx.importHash);
    if (!tx.externalTradeNo && (tx.type === 'expense' || tx.type === 'income' || tx.type === 'refund')) {
      manualDateAmountSet.add(`${tx.date}|${tx.amountCents}`);
    }
  }

  const rows: ImportPreviewRow[] = [];
  const paymentMethodSet = new Set<string>();
  const occurrenceCounter = new Map<string, number>();
  let totalRawRows = 0;
  let ignoredStatusCount = 0;

  const isGenericFormat = platform === 'jinsha' || platform === 'csv';

  for (let i = headerIndex + 1; i < matrix.length; i += 1) {
    const rawRow = matrix[i];
    if (!rawRow || rawRow.every((c) => String(c ?? '').trim() === '')) continue;

    const rowObj: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      if (h) rowObj[h] = rawRow[idx];
    });

    const rawTime = isGenericFormat
      ? getRawField(rowObj, ['记账日期', '日期', '交易时间'])
      : getRawField(rowObj, ['交易时间', '付款时间']);
    const dt = normalizeDateTime(rawTime);
    if (!dt) continue; // 跳过尾部汇总行
    if (isGenericFormat && !dt.time) {
      const timeCol = getField(rowObj, ['时间']);
      if (/^\d{1,2}:\d{2}/.test(timeCol)) {
        dt.time = timeCol.slice(0, 5);
      }
    }

    totalRawRows += 1;

    const rawAmount = getField(rowObj, ['金额(元)', '金额（元）', '金额']);
    let amountCents = 0;
    try {
      amountCents = Math.abs(parseAmountToCents(rawAmount));
    } catch {
      ignoredStatusCount += 1;
      continue;
    }
    if (amountCents <= 0) {
      ignoredStatusCount += 1;
      continue;
    }

    const directionText = isGenericFormat
      ? getField(rowObj, ['收支类型', '类型', '收/支'])
      : getField(rowObj, ['收/支', '收支']);
    const statusText = isGenericFormat
      ? getField(rowObj, ['账单类型', '状态']) || (platform === 'jinsha' ? '鲸鲨记账' : 'CSV导入')
      : getField(rowObj, ['当前状态', '交易状态']);
    const mainCatText = getField(rowObj, ['分类', '交易类型', '交易分类']);
    const subCatText = getField(rowObj, ['子分类']);
    const txTypeText = [mainCatText, subCatText].filter(Boolean).join(' ');
    const counterparty = getField(rowObj, ['交易对方']);
    const product = getField(rowObj, ['商品说明', '商品']);
    const remark = getField(rowObj, ['备注']);
    const defaultPmLabel =
      platform === 'wechat'
        ? '微信零钱'
        : platform === 'alipay'
          ? '支付宝'
          : platform === 'jinsha'
            ? '鲸鲨记账（未指定账户）'
            : 'CSV 默认账户';
    const paymentMethodRaw =
      getField(rowObj, ['支付方式', '收/付款方式', '账户']) || defaultPmLabel;
    const paymentMethod =
      paymentMethodRaw === '/' || paymentMethodRaw === '不联动账户' ? defaultPmLabel : paymentMethodRaw;
    const rawTradeNo = cleanTradeNo(getField(rowObj, ['交易单号', '交易订单号', '外部单号']));
    const externalTradeNo = rawTradeNo ? `${platform}:${rawTradeNo}` : undefined;

    // 过滤明确未成功且非退款的关闭交易
    const isRefund =
      directionText === '退款' ||
      /退款成功|已存入零钱|对方已退还/.test(statusText) ||
      (/退款/.test(txTypeText) && !/交易关闭|支付失败/.test(statusText)) ||
      (directionText === '不计收支' && /退款/.test(statusText + product));

    if (!isGenericFormat && !isRefund && /交易关闭|支付失败|未付款|已关闭|等待付款/.test(statusText)) {
      ignoredStatusCount += 1;
      continue;
    }

    let mappedType: ImportPreviewRow['type'] = 'expense';
    let selected = true;
    let skipReason: string | undefined;

    if (isRefund) {
      mappedType = 'refund';
    } else if (directionText.includes('支出')) {
      mappedType = 'expense';
    } else if (directionText.includes('收入')) {
      mappedType = 'income';
    } else if (directionText.includes('转账')) {
      mappedType = 'transfer';
      selected = false;
      skipReason = '转账记录（默认跳过，可勾选并选目标账户）';
    } else if (isGenericFormat && /借出|借入|收回|归还|校准/.test(directionText)) {
      mappedType = 'transfer';
      selected = false;
      skipReason = `特殊流水「${directionText}」（默认跳过，避免重复影响账目）`;
    } else {
      // 中性资金流动（提现、余额宝转入转出、零钱通、还信用卡等）
      mappedType = 'transfer';
      selected = false;
      skipReason = '中性资金流动（默认跳过，可勾选并选目标账户转为转账）';
    }

    const noteParts = isGenericFormat
      ? [remark, subCatText && subCatText !== remark ? subCatText : '', mainCatText && !remark ? mainCatText : '']
          .map((s) => s.trim())
          .filter(Boolean)
      : [counterparty, product !== '/' ? product : '', remark !== '/' ? remark : '']
          .map((s) => s.trim())
          .filter(Boolean);
    const note = Array.from(new Set(noteParts)).join(' · ').slice(0, 120) || txTypeText || '账单导入';

    // 子分类 + 备注优先匹配，未命中（返回兜底分类）再结合大分类匹配；若命中用户自动记账规则则优先按规则覆盖
    let categoryId: string | undefined = undefined;
    let resolvedMerchant: string | undefined =
      mappedType === 'expense' || mappedType === 'refund'
        ? normalizeMerchantName(counterparty, merchantAliasRules)
        : undefined;
    let resolvedTags: string[] | undefined = undefined;
    let resolvedReimburseStatus: 'pending' | undefined = undefined;
    let resolvedReimburseStage: ReimburseStage | undefined = undefined;
    let matchedRuleName: string | undefined = undefined;

    if (mappedType !== 'transfer') {
      const catTargetType = mappedType === 'income' ? 'income' : 'expense';
      const fallbackCat = catTargetType === 'expense' ? 'cat_s_other_misc' : 'cat_s_inc_other';
      if (subCatText) {
        const subMatched = matchCategoryByText(`${subCatText} ${remark}`, catTargetType, categories);
        categoryId =
          subMatched !== fallbackCat
            ? subMatched
            : matchCategoryByText(`${mainCatText} ${counterparty} ${product}`, catTargetType, categories);
      } else {
        categoryId = matchCategoryByText(`${txTypeText} ${counterparty} ${product} ${remark}`, catTargetType, categories);
      }

      if (mappedType === 'expense' || mappedType === 'income') {
        const matchedRule = matchAutoBookkeepingRule(
          {
            merchant: resolvedMerchant || counterparty,
            note,
            type: mappedType
          },
          autoRules
        );
        if (matchedRule) {
          const applied = applyAutoRuleToDraft(
            {
              type: mappedType,
              merchant: resolvedMerchant,
              categoryId,
              tags: resolvedTags
            },
            matchedRule
          );
          resolvedMerchant = applied.merchant;
          if (applied.categoryId && categories.some((c) => c.id === applied.categoryId)) {
            categoryId = applied.categoryId;
          }
          resolvedTags = applied.tags;
          if (mappedType === 'expense' && applied.reimburseStatus === 'pending') {
            resolvedReimburseStatus = 'pending';
            resolvedReimburseStage = applied.reimburseStage ?? 'unbilled';
          }
          matchedRuleName = matchedRule.name;
        }
      }
    }

    // 同文件内完全相同特征的行（例如早晚两笔同金额地铁）加出现序号防误去重，重复导同一文件时仍可 100% 去重
    const baseSeed = `${platform}|${dt.date}|${dt.time ?? ''}|${amountCents}|${directionText}|${counterparty}|${product}|${subCatText}|${remark}`;
    const occ = (occurrenceCounter.get(baseSeed) ?? 0) + 1;
    occurrenceCounter.set(baseSeed, occ);
    const importHash = sha256Hex(`${baseSeed}#${occ}`).slice(0, 24);

    // 严格去重优先级：有外部单号只按单号去重，绝不用 hash 误杀同日同金额不同单号！
    let isDuplicate = false;
    let duplicateReason: string | undefined;
    if (externalTradeNo) {
      if (existingTradeNos.has(externalTradeNo)) {
        isDuplicate = true;
        duplicateReason = '交易单号已存在';
      }
    } else if (existingHashes.has(importHash)) {
      isDuplicate = true;
      duplicateReason = '该条账单已导入过';
    }

    if (isDuplicate) {
      selected = false;
    }

    const possibleManualDuplicate =
      !isDuplicate && mappedType !== 'transfer' && manualDateAmountSet.has(`${dt.date}|${amountCents}`);

    paymentMethodSet.add(paymentMethod);
    rows.push({
      rowId: `row_${i}`,
      platform,
      date: dt.date,
      time: dt.time,
      type: mappedType,
      amountCents,
      paymentMethod,
      counterparty,
      product,
      statusText,
      note,
      merchant: resolvedMerchant,
      tags: resolvedTags,
      reimburseStatus: resolvedReimburseStatus,
      reimburseStage: resolvedReimburseStage,
      matchedRuleName,
      categoryId,
      toAccountId: null,
      externalTradeNo,
      importHash,
      selected,
      isDuplicate,
      duplicateReason,
      possibleManualDuplicate,
      skipReason
    });
  }

  const paymentMethods = Array.from(paymentMethodSet);
  const suggestedAccountMap: Record<string, string> = {};
  for (const pm of paymentMethods) {
    suggestedAccountMap[pm] = suggestAccountForPaymentMethod(pm, platform, accounts);
  }

  return {
    platform,
    fileName,
    rows,
    paymentMethods,
    suggestedAccountMap,
    totalRawRows,
    ignoredStatusCount
  };
}

export async function commitImportPreview(
  platform: BillPlatform,
  fileName: string,
  rows: ImportPreviewRow[],
  paymentAccountMap: Record<string, string>,
  targetDb: QingJiDB = db
): Promise<CommitImportResult> {
  const selectedRows = rows.filter((r) => r.selected);
  if (selectedRows.length === 0) {
    throw new Error('没有勾选任何待导入的记录');
  }

  const now = Date.now();
  const batchId = generateId('batch');

  const allAccounts = await targetDb.accounts.toArray();
  const accountIdSet = new Set(allAccounts.map((a) => a.id));

  // 事务外先完成全量合法性校验（日期、金额范围、账户外键）并检查是否早于最近校准日期
  const usedAccountIds = new Set<string>();
  const earliestDateByAcc = new Map<string, string>();
  for (const row of selectedRows) {
    const label = row.note?.trim() || row.date || '未知记录';
    if (!isValidDateString(row.date)) {
      throw new Error(`导入记录「${label}」日期格式无效（${row.date}）`);
    }
    if (!Number.isInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents > MAX_AMOUNT_CENTS) {
      throw new Error(`导入记录「${label}」（${row.date}）金额无效或超出安全范围`);
    }
    const accId = paymentAccountMap[row.paymentMethod];
    if (!accId) {
      throw new Error(`支付方式「${row.paymentMethod}」尚未映射本地账户`);
    }
    if (!accountIdSet.has(accId)) {
      throw new Error(`导入记录「${label}」（${row.date}）映射的本地账户不存在，请重新选择`);
    }
    if (row.type === 'transfer') {
      if (!row.toAccountId) {
        throw new Error(`转账记录「${label}」（${row.date}）未选择转入账户`);
      }
      if (!accountIdSet.has(row.toAccountId)) {
        throw new Error(`转账记录「${label}」（${row.date}）的转入账户不存在，请重新选择`);
      }
      if (row.toAccountId === accId) {
        throw new Error(`转账记录「${label}」（${row.date}）转出与转入账户不能相同`);
      }
    }
    usedAccountIds.add(accId);
    const prev = earliestDateByAcc.get(accId);
    if (!prev || row.date < prev) {
      earliestDateByAcc.set(accId, row.date);
    }
  }

  const calibrationWarnings: string[] = [];
  for (const accId of usedAccountIds) {
    const latestAdj = await getLatestAdjustmentDate(accId, targetDb);
    const earliest = earliestDateByAcc.get(accId);
    if (latestAdj && earliest && earliest < latestAdj) {
      const acc = await targetDb.accounts.get(accId);
      calibrationWarnings.push(
        `账户「${acc?.name ?? accId}」曾于 ${latestAdj} 做过余额校准，本次导入包含更早的记录（${earliest}），导入后请核对当前余额。`
      );
    }
  }

  const merchantAliasRules = await getMerchantAliasRules(targetDb);
  const transactionsToAdd: Transaction[] = [];
  const ledgerToAdd: LedgerEntry[] = [];
  let totalAmountCents = 0;

  for (const row of selectedRows) {
    const accountId = paymentAccountMap[row.paymentMethod];
    const normalizedMerchant =
      row.merchant?.trim() ||
      (row.type === 'expense' || row.type === 'refund'
        ? normalizeMerchantName(row.counterparty, merchantAliasRules)
        : undefined);
    const isReimburseRow =
      row.type === 'expense' &&
      (row.reimburseStatus === 'pending' || row.categoryId === 'cat_s_other_reimburse');
    const tx: Transaction = {
      id: generateId('tx'),
      type: row.type,
      amountCents: row.amountCents,
      categoryId: row.type === 'transfer' ? undefined : row.categoryId,
      accountId,
      toAccountId: row.type === 'transfer' ? (row.toAccountId ?? null) : null,
      date: row.date,
      time: row.time,
      merchant: normalizedMerchant,
      note: row.note,
      tags: normalizeTransactionTags(row.tags),
      reimburseStatus: isReimburseRow ? 'pending' : undefined,
      reimburseStage: isReimburseRow ? (row.reimburseStage ?? 'unbilled') : undefined,
      source: platform,
      importBatchId: batchId,
      externalTradeNo: row.externalTradeNo,
      importHash: row.importHash,
      createdAt: now,
      updatedAt: now
    };
    const entries = buildLedgerEntriesForTransaction(tx);
    transactionsToAdd.push(tx);
    ledgerToAdd.push(...entries);
    totalAmountCents += row.amountCents;
  }

  const batch: ImportBatch = {
    id: batchId,
    platform,
    fileName,
    importedCount: transactionsToAdd.length,
    skippedCount: rows.length - transactionsToAdd.length,
    totalAmountCents,
    createdAt: now
  };

  await targetDb.transaction(
    'rw',
    [targetDb.importBatches, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      await targetDb.importBatches.add(batch);
      await targetDb.transactions.bulkAdd(transactionsToAdd);
      if (ledgerToAdd.length > 0) {
        await targetDb.ledgerEntries.bulkAdd(ledgerToAdd);
      }
    }
  );

  return { batch, calibrationWarnings };
}

export async function rollbackImportBatch(batchId: string, targetDb: QingJiDB = db): Promise<number> {
  return targetDb.transaction(
    'rw',
    [targetDb.importBatches, targetDb.transactions, targetDb.ledgerEntries],
    async () => {
      const txs = await targetDb.transactions.where('importBatchId').equals(batchId).toArray();
      for (const tx of txs) {
        await targetDb.ledgerEntries.where('transactionId').equals(tx.id).delete();
      }
      await targetDb.transactions.where('importBatchId').equals(batchId).delete();
      await targetDb.importBatches.delete(batchId);
      return txs.length;
    }
  );
}

/** 仅用于文本列防 Excel CSV 公式注入，不作用于纯数值金额列 */
export function escapeCsvFormulaText(value: string): string {
  const s = value ?? '';
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

const TX_TYPE_LABELS: Record<Transaction['type'], string> = {
  expense: '支出',
  income: '收入',
  transfer: '转账',
  refund: '退款',
  lend: '借出',
  borrow: '借入',
  repay_in: '收回借款',
  repay_out: '归还借款',
  adjustment: '余额校准'
};

export async function exportTransactionsCsv(
  options?: { month?: string },
  targetDb: QingJiDB = db
): Promise<string> {
  const [txs, accounts, categories] = await Promise.all([
    targetDb.transactions.toArray(),
    targetDb.accounts.toArray(),
    targetDb.categories.toArray()
  ]);
  const accMap = new Map(accounts.map((a) => [a.id, a.name]));
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const formatCat = (cid?: string) => {
    if (!cid) return '';
    const c = catMap.get(cid);
    if (!c) return '';
    const p = c.parentId ? catMap.get(c.parentId) : undefined;
    return p && p.name !== c.name ? `${p.name}/${c.name}` : c.name;
  };

  const filtered = options?.month
    ? txs.filter((t) => t.date.startsWith(options.month!))
    : txs;

  filtered.sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : b.date.localeCompare(a.date)));

  const rows = filtered.map((tx) => [
    tx.date,
    tx.time ?? '',
    TX_TYPE_LABELS[tx.type] ?? tx.type,
    // 数值列保持纯数字不加引号前缀，便于 Excel SUM 求和
    Number(centsToYuanString(tx.amountCents)),
    escapeCsvFormulaText(formatCat(tx.categoryId)),
    escapeCsvFormulaText(tx.accountId ? (accMap.get(tx.accountId) ?? '') : '不联动账户'),
    escapeCsvFormulaText(tx.toAccountId ? (accMap.get(tx.toAccountId) ?? '') : ''),
    escapeCsvFormulaText(tx.merchant ?? ''),
    escapeCsvFormulaText(tx.note),
    escapeCsvFormulaText(tx.source),
    escapeCsvFormulaText(tx.externalTradeNo ?? '')
  ]);

  const csvBody = Papa.unparse({
    fields: ['日期', '时间', '类型', '金额(元)', '分类', '账户', '转入账户', '商户/品牌', '备注', '来源', '外部单号'],
    data: rows
  });

  // 首字节加 UTF-8 BOM，避免 Windows/WPS Excel 打开中文乱码
  return `\uFEFF${csvBody}`;
}

export async function exportTransactionsXlsxBlob(
  options?: { month?: string },
  targetDb: QingJiDB = db
): Promise<Blob> {
  const XLSX = await import('xlsx');
  const [txs, accounts, categories] = await Promise.all([
    targetDb.transactions.toArray(),
    targetDb.accounts.toArray(),
    targetDb.categories.toArray()
  ]);
  const accMap = new Map(accounts.map((a) => [a.id, a.name]));
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const formatCat = (cid?: string) => {
    if (!cid) return '';
    const c = catMap.get(cid);
    if (!c) return '';
    const p = c.parentId ? catMap.get(c.parentId) : undefined;
    return p && p.name !== c.name ? `${p.name}/${c.name}` : c.name;
  };

  const filtered = options?.month
    ? txs.filter((t) => t.date.startsWith(options.month!))
    : txs;
  filtered.sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : b.date.localeCompare(a.date)));

  const sheetData = filtered.map((tx) => ({
    日期: tx.date,
    时间: tx.time ?? '',
    类型: TX_TYPE_LABELS[tx.type] ?? tx.type,
    '金额(元)': Number(centsToYuanString(tx.amountCents)),
    分类: formatCat(tx.categoryId),
    账户: tx.accountId ? (accMap.get(tx.accountId) ?? '') : '不联动账户',
    转入账户: tx.toAccountId ? (accMap.get(tx.toAccountId) ?? '') : '',
    '商户/品牌': tx.merchant ?? '',
    备注: tx.note,
    来源: tx.source,
    外部单号: tx.externalTradeNo ?? ''
  }));

  const ws = XLSX.utils.json_to_sheet(sheetData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '轻记账单');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return new Blob([out], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
}

// ---------- 两阶段版本化 JSON 备份与恢复 ----------

const BackupDataSchema = z.object({
  accounts: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      type: z.enum(['asset', 'liability']),
      subType: z.enum(['cash', 'wechat', 'alipay', 'bank', 'credit', 'other']),
      initialBalanceCents: z.number().int(),
      icon: z.string(),
      color: z.string(),
      includeInNetWorth: z.boolean(),
      isArchived: z.boolean(),
      sortOrder: z.number()
    })
  ),
  categories: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      type: z.enum(['expense', 'income']),
      parentId: z.string().optional(),
      icon: z.string(),
      color: z.string(),
      isSystem: z.boolean().optional(),
      isArchived: z.boolean(),
      sortOrder: z.number()
    })
  ),
  transactions: z.array(
    z.object({
      id: z.string().min(1),
      type: z.enum(['expense', 'income', 'transfer', 'refund', 'lend', 'borrow', 'repay_in', 'repay_out', 'adjustment']),
      amountCents: z.number().int().nonnegative(),
      principalCents: z.number().int().nonnegative().optional(),
      interestCents: z.number().int().nonnegative().optional(),
      categoryId: z.string().optional(),
      accountId: z.string().nullable(),
      toAccountId: z.string().nullable().optional(),
      date: z.string().refine(isValidDateString, '无效日期'),
      time: z.string().optional(),
      merchant: z.string().optional(),
      note: z.string(),
      tags: z.array(z.string()).optional(),
      source: z.enum(['manual', 'ai', 'wechat', 'alipay', 'jinsha', 'csv', 'debt', 'system']),
      debtId: z.string().optional(),
      importBatchId: z.string().optional(),
      reimburseStatus: z.enum(['pending', 'reimbursed']).optional(),
      reimburseStage: z.enum(['unbilled', 'waiting_invoice', 'submitted']).optional(),
      reimburseTxId: z.string().optional(),
      externalTradeNo: z.string().optional(),
      importHash: z.string().optional(),
      splitGroupId: z.string().optional(),
      createdAt: z.number(),
      updatedAt: z.number()
    })
  ),
  ledgerEntries: z.array(
    z.object({
      id: z.string().min(1),
      transactionId: z.string().min(1),
      accountId: z.string().min(1),
      deltaCents: z.number().int(),
      date: z.string().refine(isValidDateString, '无效日期')
    })
  ),
  debts: z.array(
    z.object({
      id: z.string().min(1),
      direction: z.enum(['lend', 'borrow']),
      person: z.string().min(1),
      principalCents: z.number().int().positive(),
      settledPrincipalCents: z.number().int().nonnegative(),
      settledInterestCents: z.number().int().nonnegative(),
      date: z.string().refine(isValidDateString, '无效日期'),
      dueDate: z.string().optional(),
      status: z.enum(['active', 'settled']),
      accountId: z.string().nullable(),
      transactionId: z.string().nullable(),
      note: z.string(),
      createdAt: z.number(),
      updatedAt: z.number()
    })
  ),
  debtRepayments: z.array(
    z.object({
      id: z.string().min(1),
      debtId: z.string().min(1),
      principalCents: z.number().int().nonnegative(),
      interestCents: z.number().int().nonnegative(),
      date: z.string().refine(isValidDateString, '无效日期'),
      accountId: z.string().nullable(),
      transactionId: z.string().min(1),
      note: z.string(),
      createdAt: z.number()
    })
  ),
  budgets: z.array(
    z.object({
      id: z.string().min(1),
      month: z.string().min(1),
      categoryId: z.string().min(1),
      amountCents: z.number().int().nonnegative()
    })
  ),
  importBatches: z.array(
    z.object({
      id: z.string().min(1),
      platform: z.enum(['wechat', 'alipay', 'jinsha', 'csv']),
      fileName: z.string(),
      importedCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
      totalAmountCents: z.number().int().nonnegative(),
      createdAt: z.number()
    })
  ),
  invoices: z
    .array(
      z.object({
        id: z.string().min(1),
        transactionId: z.string().optional(),
        title: z.string().min(1),
        invoiceNo: z.string().optional(),
        amountCents: z.number().int().positive(),
        issueDate: z.string().refine(isValidDateString, '无效日期'),
        sellerName: z.string().optional(),
        headerId: z.string().optional(),
        status: z.enum(['unused', 'submitted', 'reimbursed']),
        fileName: z.string(),
        mimeType: z.string(),
        fileDataUrl: z.string(),
        fileSizeBytes: z.number().int().nonnegative(),
        note: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  invoiceHeaders: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        type: z.enum(['company', 'personal']),
        taxId: z.string().optional(),
        bankName: z.string().optional(),
        bankAccount: z.string().optional(),
        address: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        isDefault: z.boolean(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  fixedPlans: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        amountCents: z.number().int().positive(),
        cycle: z.enum(['monthly', 'quarterly', 'yearly']),
        categoryId: z.string().min(1),
        accountId: z.string().optional(),
        dueMonth: z.number().int().optional(),
        dueDay: z.number().int().optional(),
        merchant: z.string().optional(),
        lastRecordedPeriod: z.string().optional(),
        lastRecordedAt: z.number().optional(),
        lastRecordedTxId: z.string().optional(),
        isActive: z.boolean(),
        note: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  consumables: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        categoryLabel: z.string(),
        totalAmountCents: z.number().int().nonnegative(),
        trackingMode: z.enum(['daily', 'usage']),
        status: z.enum(['unopened', 'in_use', 'finished']),
        purchaseDate: z.string().refine(isValidDateString, '无效日期'),
        openedDate: z.string().optional(),
        finishedDate: z.string().optional(),
        expiryDate: z.string().optional(),
        totalUnits: z.number().int().positive().optional(),
        remainingPercent: z.number().int().min(0).max(100).optional(),
        remainingUpdatedDate: z.string().optional(),
        habitUsesPerWeek: z.number().positive().optional(),
        usedCount: z.number().int().nonnegative(),
        usageLogs: z.array(
          z.object({
            id: z.string().min(1),
            date: z.string().refine(isValidDateString, '无效日期'),
            time: z.string().optional(),
            slot: z.enum(['morning', 'noon', 'evening', 'bedtime', 'any']).optional(),
            count: z.number().int().positive(),
            linkedDrinkLogId: z.string().optional(),
            note: z.string().optional(),
            createdAt: z.number()
          })
        ),
        syncToHealth: z.boolean().optional(),
        healthPlan: z
          .object({
            scheduleType: z.enum(['daily', 'prn']),
            timesPerDay: z.number().int().positive(),
            dosePerTime: z.number().int().positive(),
            unitName: z.string().min(1),
            timeSlots: z.array(z.enum(['morning', 'noon', 'evening', 'bedtime', 'any']))
          })
          .optional(),
        caffeineSync: z
          .object({
            enabled: z.boolean(),
            caffeineMgPerUse: z.number().nonnegative(),
            volumeMlPerUse: z.number().int().nonnegative(),
            drinkCategory: z.enum(['soda_bottled', 'coffee', 'milk_tea', 'tea', 'energy', 'caffeine_free']),
            healthTier: z.enum(['clean', 'moderate', 'unhealthy']).optional(),
            sugarG: z.number().nonnegative().optional()
          })
          .optional(),
        transactionId: z.string().optional(),
        note: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  gearItems: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        categoryLabel: z.string(),
        purchasePriceCents: z.number().int().positive(),
        purchaseDate: z.string().refine(isValidDateString, '无效日期'),
        status: z.enum(['active', 'idle', 'sold', 'retired']),
        retiredDate: z.string().optional(),
        resalePriceCents: z.number().int().nonnegative().optional(),
        resaleTransactionId: z.string().optional(),
        warrantyEndDate: z.string().optional(),
        targetDailyCents: z.number().int().positive().optional(),
        targetDays: z.number().int().positive().optional(),
        extraCosts: z.array(
          z.object({
            id: z.string().min(1),
            title: z.string().min(1),
            amountCents: z.number().int().positive(),
            date: z.string().refine(isValidDateString, '无效日期'),
            transactionId: z.string().optional(),
            createdAt: z.number()
          })
        ),
        usedCount: z.number().int().nonnegative(),
        usageLogs: z.array(
          z.object({
            id: z.string().min(1),
            date: z.string().refine(isValidDateString, '无效日期'),
            time: z.string().optional(),
            slot: z.enum(['morning', 'noon', 'evening', 'bedtime', 'any']).optional(),
            count: z.number().int().positive(),
            linkedDrinkLogId: z.string().optional(),
            note: z.string().optional(),
            createdAt: z.number()
          })
        ),
        syncToHealth: z.boolean().optional(),
        healthPlan: z
          .object({
            scheduleType: z.enum(['daily', 'prn']),
            timesPerDay: z.number().int().positive(),
            dosePerTime: z.number().int().positive(),
            unitName: z.string().min(1),
            timeSlots: z.array(z.enum(['morning', 'noon', 'evening', 'bedtime', 'any']))
          })
          .optional(),
        caffeineSync: z
          .object({
            enabled: z.boolean(),
            caffeineMgPerUse: z.number().nonnegative(),
            volumeMlPerUse: z.number().int().nonnegative(),
            drinkCategory: z.enum(['soda_bottled', 'coffee', 'milk_tea', 'tea', 'energy', 'caffeine_free']),
            healthTier: z.enum(['clean', 'moderate', 'unhealthy']).optional(),
            sugarG: z.number().nonnegative().optional()
          })
          .optional(),
        transactionId: z.string().optional(),
        note: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  drinkLogs: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        brand: z.string().optional(),
        category: z.enum(['soda_bottled', 'coffee', 'milk_tea', 'tea', 'energy', 'caffeine_free']),
        date: z.string().refine(isValidDateString, '无效日期'),
        time: z.string(),
        consumedAt: z.number(),
        caffeineMg: z.number().nonnegative(),
        volumeMl: z.number().int().nonnegative(),
        priceCents: z.number().int().nonnegative(),
        healthTier: z.enum(['clean', 'moderate', 'unhealthy']).optional(),
        sugarG: z.number().nonnegative().optional(),
        sugarLevel: z.enum(['none', 'low', 'half', 'full']).optional(),
        linkedTransactionId: z.string().optional(),
        linkedConsumableId: z.string().optional(),
        note: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  wishlistItems: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        estimatedPriceCents: z.number().int().positive(),
        targetType: z.enum(['gear', 'consumable', 'expense']),
        categoryLabel: z.string().optional(),
        coolingDays: z.number().int().positive(),
        expectedUseDays: z.number().int().positive().optional(),
        startDate: z.string().refine(isValidDateString, '无效日期'),
        unlockDate: z.string().refine(isValidDateString, '无效日期'),
        status: z.enum(['cooling', 'purchased', 'dropped']),
        decidedDate: z.string().optional(),
        linkedGearId: z.string().optional(),
        linkedConsumableId: z.string().optional(),
        linkedTransactionId: z.string().optional(),
        reason: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  sleepRecords: z
    .array(
      z.object({
        id: z.string().min(1),
        date: z.string().refine(isValidDateString, '无效日期'),
        fallAsleepTime: z.string(),
        wakeUpTime: z.string(),
        fallAsleepAt: z.number(),
        wakeUpAt: z.number(),
        totalSleepMinutes: z.number().int().positive(),
        deepPct: z.number().min(0).max(100),
        lightPct: z.number().min(0).max(100),
        remPct: z.number().min(0).max(100),
        deepMinutes: z.number().int().nonnegative(),
        lightMinutes: z.number().int().nonnegative(),
        remMinutes: z.number().int().nonnegative(),
        awakeCount: z.number().int().nonnegative(),
        deepContinuity: z.number().min(0).max(100).optional(),
        sleepScore: z.number().min(0).max(100).optional(),
        minHr: z.number().positive().optional(),
        maxHr: z.number().positive().optional(),
        avgHr: z.number().positive().optional(),
        first2hAvgHr: z.number().positive().optional(),
        deepSleepAvgHr: z.number().positive().optional(),
        remAvgHr: z.number().positive().optional(),
        hrNadirOffsetMin: z.number().nonnegative().optional(),
        hrNadirTime: z.string().optional(),
        hrDipLatencyMin: z.number().nonnegative().optional(),
        hrCurveType: z.enum(['hammock', 'downward_slope', 'early_dip', 'elevated', 'fragmented']).optional(),
        hrCurveReason: z.string().optional(),
        minSpo2: z.number().min(50).max(100).optional(),
        maxSpo2: z.number().min(50).max(100).optional(),
        breathingQuality: z.number().min(0).max(100).optional(),
        hrSeries: z
          .array(
            z.object({
              offsetMin: z.number().nonnegative(),
              bpm: z.number().positive()
            })
          )
          .optional(),
        stageSegments: z
          .array(
            z.object({
              startMin: z.number().nonnegative(),
              endMin: z.number().nonnegative(),
              stage: z.enum(['deep', 'light', 'rem', 'awake'])
            })
          )
          .optional(),
        confounders: z
          .array(z.enum(['ddl', 'exercise', 'alcohol', 'illness', 'stress', 'late_meal']))
          .optional(),
        subjectiveFeeling: z.number().int().min(1).max(5).optional(),
        source: z.enum(['huawei_img2', 'huawei_export', 'manual']),
        note: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  careRoutines: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        icon: z.string(),
        intervalDays: z.number().int().positive(),
        lastDoneAt: z.number().optional(),
        logs: z.array(
          z.object({
            id: z.string().min(1),
            date: z.string().refine(isValidDateString, '无效日期'),
            time: z.string(),
            doneAt: z.number(),
            note: z.string().optional()
          })
        ),
        isArchived: z.boolean(),
        sortOrder: z.number(),
        note: z.string(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  todoItems: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        note: z.string(),
        category: z.enum(['lab', 'love', 'daily', 'memo']),
        kind: z.enum(['todo', 'memo']),
        status: z.enum(['open', 'done']),
        priority: z.enum(['high', 'normal', 'low']),
        dueDate: z.string().refine(isValidDateString, '无效日期').optional(),
        dueTime: z.string().optional(),
        pinned: z.boolean().optional(),
        checklist: z
          .array(
            z.object({
              id: z.string().min(1),
              text: z.string(),
              done: z.boolean()
            })
          )
          .optional(),
        linkedTransactionId: z.string().optional(),
        completedAt: z.number().optional(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  dailyCheckIns: z
    .array(
      z.object({
        date: z.string().refine(isValidDateString, '无效日期'),
        energyScore: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
        moodScore: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
        tags: z.array(z.string()).optional(),
        note: z.string().optional(),
        updatedAt: z.number()
      })
    )
    .optional(),
  customDrinkPresets: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        brand: z.string().optional(),
        category: z.enum(['soda_bottled', 'coffee', 'milk_tea', 'tea', 'energy', 'caffeine_free']),
        caffeineMg: z.number().nonnegative(),
        volumeMl: z.number().int().nonnegative(),
        defaultPriceCents: z.number().int().nonnegative(),
        healthTier: z.enum(['clean', 'moderate', 'unhealthy']).optional(),
        sugarG: z.number().nonnegative().optional(),
        sugarLevel: z.enum(['none', 'low', 'half', 'full']).optional(),
        note: z.string().optional(),
        createdAt: z.number()
      })
    )
    .optional(),
  drinkResistLogs: z
    .array(
      z.object({
        id: z.string().min(1),
        date: z.string().refine(isValidDateString, '无效日期'),
        drinkName: z.string().min(1),
        savedSugarG: z.number().nonnegative(),
        savedPriceCents: z.number().int().nonnegative(),
        replacedWith: z.string().optional(),
        createdAt: z.number()
      })
    )
    .optional(),
  merchantAliasRules: z
    .array(
      z.object({
        alias: z.string().min(1),
        canonical: z.string().min(1),
        group: z.enum(['canteen', 'restaurant', 'brand', 'software_game', 'other']).optional()
      })
    )
    .optional(),
  autoBookkeepingRules: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        keyword: z.string().min(1),
        matchField: z.enum(['merchant', 'note', 'both']),
        txType: z.enum(['all', 'expense', 'income']),
        canonicalMerchant: z.string().optional(),
        categoryId: z.string().optional(),
        tags: z.array(z.string()).optional(),
        markReimburse: z.boolean().optional(),
        reimburseStage: z.enum(['unbilled', 'waiting_invoice', 'submitted']).optional(),
        enabled: z.boolean(),
        priority: z.number(),
        createdAt: z.number(),
        updatedAt: z.number()
      })
    )
    .optional(),
  preferences: z
    .object({
      theme: z.enum(['light', 'dark', 'system']),
      includeDebtsInNetWorth: z.boolean(),
      hideAmounts: z.boolean().optional(),
      scholarMode: z.boolean().optional(),
      caffeineHalfLifeHours: z.number().positive().optional(),
      caffeineDailyLimitMg: z.number().positive().optional(),
      caffeineSleepThresholdMg: z.number().nonnegative().optional(),
      caffeineBedtime: z.string().optional(),
      weeklyUnhealthyDrinkLimit: z.number().int().nonnegative().optional(),
      dailySugarLimitG: z.number().positive().optional(),
      countModerateAsUnhealthy: z.boolean().optional(),
      workbenchQuickActions: z
        .array(
          z.enum([
            'record_expense',
            'ai_quick',
            'add_drink',
            'add_todo',
            'supplement_checkin',
            'sleep_import',
            'care_checkin',
            'reimburse_center',
            'fixed_plans',
            'ledger_stats'
          ])
        )
        .optional(),
      workbenchHiddenWidgets: z.array(z.enum(['budget', 'caffeine', 'todo', 'reimburse'])).optional(),
      lastBackupAt: z.number().nullable(),
      lastBackupTxCount: z.number().int().nonnegative()
    })
    .optional()
});

const AppBackupSchema = z.object({
  schemaVersion: z.number().int().positive(),
  appVersion: z.string(),
  exportedAt: z.string(),
  data: BackupDataSchema,
  checksum: z.string().min(16)
});

export type AppBackupPayload = z.infer<typeof AppBackupSchema>;

export interface ExportBackupOptions {
  /** 设为 true 时不写回 lastBackupAt/lastBackupTxCount（用于崩溃兜底只读导出，避免二次副作用） */
  skipMetaWrite?: boolean;
}

export async function exportBackupJson(
  targetDb: QingJiDB = db,
  options: ExportBackupOptions = {}
): Promise<string> {
  const [
    accounts,
    categories,
    transactions,
    ledgerEntries,
    debts,
    debtRepayments,
    budgets,
    importBatches,
    invoices,
    invoiceHeaders,
    fixedPlans,
    consumables,
    gearItems,
    drinkLogs,
    wishlistItems,
    sleepRecords,
    careRoutines,
    todoItems,
    dailyCheckIns,
    customDrinkPresets,
    drinkResistLogs,
    merchantAliasRules,
    autoBookkeepingRules,
    preferences
  ] = await Promise.all([
    targetDb.accounts.toArray(),
    targetDb.categories.toArray(),
    targetDb.transactions.toArray(),
    targetDb.ledgerEntries.toArray(),
    targetDb.debts.toArray(),
    targetDb.debtRepayments.toArray(),
    targetDb.budgets.toArray(),
    targetDb.importBatches.toArray(),
    targetDb.invoices.toArray(),
    targetDb.invoiceHeaders.toArray(),
    targetDb.fixedPlans.toArray(),
    targetDb.consumables.toArray(),
    targetDb.gearItems.toArray(),
    targetDb.drinkLogs.toArray(),
    targetDb.wishlistItems.toArray(),
    targetDb.sleepRecords.toArray(),
    targetDb.careRoutines.toArray(),
    targetDb.todoItems.toArray(),
    targetDb.dailyCheckIns.toArray(),
    getCustomDrinkPresets(targetDb),
    getDrinkResistLogs(targetDb),
    getMerchantAliasRules(targetDb),
    getAutoBookkeepingRules(targetDb),
    getPreferences(targetDb)
  ]);

  const now = Date.now();
  const nextPrefs: AppPreferences = options.skipMetaWrite
    ? preferences
    : {
        ...preferences,
        lastBackupAt: now,
        lastBackupTxCount: transactions.length
      };

  if (!options.skipMetaWrite) {
    // 暂停 dataRevision 通知，避免导出/自动备份写回 lastBackupAt 触发无限自循环
    await withRevisionSuppressed(
      () => savePreferences({ lastBackupAt: now, lastBackupTxCount: transactions.length }, targetDb),
      targetDb
    );
  }

  // 注意：刻意不导出 aiConfig 与 cloudSyncConfig（彻底排除密钥避免备份文件泄密）
  const data = {
    accounts,
    categories,
    transactions,
    ledgerEntries,
    debts,
    debtRepayments,
    budgets,
    importBatches,
    invoices,
    invoiceHeaders,
    fixedPlans,
    consumables,
    gearItems,
    drinkLogs,
    wishlistItems,
    sleepRecords,
    careRoutines,
    todoItems,
    dailyCheckIns,
    customDrinkPresets,
    drinkResistLogs,
    merchantAliasRules,
    autoBookkeepingRules,
    preferences: nextPrefs
  };

  const canonicalData = JSON.stringify(data);
  const checksum = sha256Hex(canonicalData);

  const payload: AppBackupPayload = {
    schemaVersion: 1,
    appVersion: '1.0.0',
    exportedAt: new Date(now).toISOString(),
    data,
    checksum
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * 极端崩溃兜底只读导出：不做任何写入、不抛整包异常，使用 Promise.allSettled 尽力抢救所有本地表数据，
 * 并主动剥离 aiConfig 与 cloudSyncConfig 敏感凭据。
 */
export async function emergencyDumpAllTablesJson(targetDb: QingJiDB = db): Promise<string> {
  const tableReaders: Array<[string, () => Promise<unknown>]> = [
    ['accounts', () => targetDb.accounts.toArray()],
    ['categories', () => targetDb.categories.toArray()],
    ['transactions', () => targetDb.transactions.toArray()],
    ['ledgerEntries', () => targetDb.ledgerEntries.toArray()],
    ['debts', () => targetDb.debts.toArray()],
    ['debtRepayments', () => targetDb.debtRepayments.toArray()],
    ['budgets', () => targetDb.budgets.toArray()],
    ['importBatches', () => targetDb.importBatches.toArray()],
    ['invoices', () => targetDb.invoices.toArray()],
    ['invoiceHeaders', () => targetDb.invoiceHeaders.toArray()],
    ['fixedPlans', () => targetDb.fixedPlans.toArray()],
    ['consumables', () => targetDb.consumables.toArray()],
    ['gearItems', () => targetDb.gearItems.toArray()],
    ['drinkLogs', () => targetDb.drinkLogs.toArray()],
    ['wishlistItems', () => targetDb.wishlistItems.toArray()],
    ['sleepRecords', () => targetDb.sleepRecords.toArray()],
    ['careRoutines', () => targetDb.careRoutines.toArray()],
    ['todoItems', () => targetDb.todoItems.toArray()],
    ['dailyCheckIns', () => targetDb.dailyCheckIns.toArray()],
    [
      'settings',
      async () => {
        const rows = await targetDb.settings.toArray();
        return rows.filter((r) => r.key !== 'aiConfig' && r.key !== 'cloudSyncConfig');
      }
    ]
  ];

  const settled = await Promise.allSettled(tableReaders.map(([, fn]) => fn()));
  const tables: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  settled.forEach((result, idx) => {
    const name = tableReaders[idx][0];
    if (result.status === 'fulfilled') {
      tables[name] = result.value;
    } else {
      tables[name] = [];
      errors[name] = result.reason instanceof Error ? result.reason.message : String(result.reason);
    }
  });

  return JSON.stringify(
    {
      emergencyDump: true,
      exportedAt: new Date().toISOString(),
      tables,
      errors
    },
    null,
    2
  );
}

/**
 * 第一阶段（事务外纯内存）：完整校验格式、版本、SHA-256 校验和、外键完整性与账务守恒。
 */
export function validateBackupPayload(rawJson: string): AppBackupPayload {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }

  const parsed = AppBackupSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(`备份文件结构校验失败: ${parsed.error.issues[0]?.message ?? '格式错误'}`);
  }

  const payload = parsed.data;
  if (payload.schemaVersion > 1) {
    throw new Error(`不支持更高版本的备份文件 (schemaVersion=${payload.schemaVersion})`);
  }

  // 使用原始 JSON.parse 出的 data 计算校验和，避免 Zod 重排对象键顺序导致合法备份被误判
  const rawData = (parsedJson as { data: unknown }).data;
  const recomputedChecksum = sha256Hex(JSON.stringify(rawData));
  if (recomputedChecksum !== payload.checksum) {
    throw new Error('备份文件校验和不匹配，文件可能已被篡改或损坏');
  }

  // 外键引用完整性与账务守恒预检
  const accountIds = new Set(payload.data.accounts.map((a) => a.id));
  const txMap = new Map(payload.data.transactions.map((t) => [t.id, t]));
  const debtMap = new Map(payload.data.debts.map((d) => [d.id, d]));

  for (const entry of payload.data.ledgerEntries) {
    if (!accountIds.has(entry.accountId)) {
      throw new Error(`资金流水引用了不存在的账户: ${entry.accountId}`);
    }
    if (!txMap.has(entry.transactionId)) {
      throw new Error(`资金流水引用了不存在的交易: ${entry.transactionId}`);
    }
  }

  const repPrincipalByDebt = new Map<string, number>();
  for (const rep of payload.data.debtRepayments) {
    if (!debtMap.has(rep.debtId)) {
      throw new Error(`还款记录引用了不存在的借贷: ${rep.debtId}`);
    }
    repPrincipalByDebt.set(rep.debtId, (repPrincipalByDebt.get(rep.debtId) ?? 0) + rep.principalCents);
  }

  for (const debt of payload.data.debts) {
    const sumPrincipal = repPrincipalByDebt.get(debt.id) ?? 0;
    if (sumPrincipal !== debt.settledPrincipalCents) {
      throw new Error(`借贷「${debt.person}」已还本金与还款明细合计不一致，已中止恢复`);
    }
  }

  return payload;
}

/**
 * 第二阶段（单事务纯 IDB 读写）：仅在第一阶段 100% 校验通过后原子替换，
 * 保留本机 AI 配置，绝不在事务内做非 IDB 异步操作。
 */
export async function restoreBackupJson(
  rawJson: string,
  targetDb: QingJiDB = db
): Promise<{
  accounts: number;
  transactions: number;
  debts: number;
}> {
  const payload = validateBackupPayload(rawJson);
  const { data } = payload;

  await withRevisionSuppressed(async () => {
    await targetDb.transaction(
      'rw',
      [
        targetDb.accounts,
        targetDb.categories,
        targetDb.transactions,
        targetDb.ledgerEntries,
        targetDb.debts,
        targetDb.debtRepayments,
        targetDb.budgets,
        targetDb.importBatches,
        targetDb.invoices,
        targetDb.invoiceHeaders,
        targetDb.fixedPlans,
        targetDb.consumables,
        targetDb.gearItems,
        targetDb.drinkLogs,
        targetDb.wishlistItems,
        targetDb.sleepRecords,
        targetDb.careRoutines,
        targetDb.todoItems,
        targetDb.dailyCheckIns,
        targetDb.settings
      ],
      async () => {
        await targetDb.accounts.clear();
        await targetDb.categories.clear();
        await targetDb.transactions.clear();
        await targetDb.ledgerEntries.clear();
        await targetDb.debts.clear();
        await targetDb.debtRepayments.clear();
        await targetDb.budgets.clear();
        await targetDb.importBatches.clear();
        await targetDb.invoices.clear();
        await targetDb.invoiceHeaders.clear();
        await targetDb.fixedPlans.clear();
        await targetDb.consumables.clear();
        await targetDb.gearItems.clear();
        await targetDb.drinkLogs.clear();
        await targetDb.wishlistItems.clear();
        await targetDb.sleepRecords.clear();
        await targetDb.careRoutines.clear();
        await targetDb.todoItems.clear();
        await targetDb.dailyCheckIns.clear();

        if (data.accounts.length > 0) await targetDb.accounts.bulkAdd(data.accounts);
        if (data.categories.length > 0) await targetDb.categories.bulkAdd(data.categories);
        if (data.transactions.length > 0) await targetDb.transactions.bulkAdd(data.transactions);
        if (data.ledgerEntries.length > 0) await targetDb.ledgerEntries.bulkAdd(data.ledgerEntries);
        if (data.debts.length > 0) await targetDb.debts.bulkAdd(data.debts);
        if (data.debtRepayments.length > 0) await targetDb.debtRepayments.bulkAdd(data.debtRepayments);
        if (data.budgets.length > 0) await targetDb.budgets.bulkAdd(data.budgets);
        if (data.importBatches.length > 0) await targetDb.importBatches.bulkAdd(data.importBatches);
        if (data.invoices && data.invoices.length > 0) await targetDb.invoices.bulkAdd(data.invoices);
        if (data.invoiceHeaders && data.invoiceHeaders.length > 0) await targetDb.invoiceHeaders.bulkAdd(data.invoiceHeaders);
        if (data.fixedPlans && data.fixedPlans.length > 0) await targetDb.fixedPlans.bulkAdd(data.fixedPlans);
        if (data.consumables && data.consumables.length > 0) await targetDb.consumables.bulkAdd(data.consumables);
        if (data.gearItems && data.gearItems.length > 0) await targetDb.gearItems.bulkAdd(data.gearItems);
        if (data.drinkLogs && data.drinkLogs.length > 0) await targetDb.drinkLogs.bulkAdd(data.drinkLogs);
        if (data.wishlistItems && data.wishlistItems.length > 0) await targetDb.wishlistItems.bulkAdd(data.wishlistItems);
        if (data.sleepRecords && data.sleepRecords.length > 0) await targetDb.sleepRecords.bulkAdd(data.sleepRecords);
        if (data.careRoutines && data.careRoutines.length > 0) await targetDb.careRoutines.bulkAdd(data.careRoutines);
        if (data.todoItems && data.todoItems.length > 0) await targetDb.todoItems.bulkAdd(data.todoItems);
        if (data.dailyCheckIns && data.dailyCheckIns.length > 0) {
          await targetDb.dailyCheckIns.bulkAdd(data.dailyCheckIns);
        }

        if (data.preferences) {
          await targetDb.settings.put({ key: 'preferences', value: data.preferences });
        }
        await targetDb.settings.put({ key: 'customDrinkPresets', value: data.customDrinkPresets ?? [] });
        await targetDb.settings.put({ key: 'drinkResistLogs', value: data.drinkResistLogs ?? [] });
        await targetDb.settings.put({ key: 'merchantAliasRules', value: data.merchantAliasRules ?? [] });
        await targetDb.settings.put({ key: 'autoBookkeepingRules', value: data.autoBookkeepingRules ?? [] });
      }
    );
  }, targetDb);

  return {
    accounts: data.accounts.length,
    transactions: data.transactions.length,
    debts: data.debts.length
  };
}

export function triggerFileDownload(content: string | Blob, fileName: string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 10_000);
}

export function buildExportFileName(prefix: string, ext: string): string {
  return `${prefix}_${getLocalDateString()}.${ext}`;
}
