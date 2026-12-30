import type { Account, Category, MerchantAliasRule, MerchantGroup, Transaction } from '../types';

export const MERCHANT_GROUP_ORDER: MerchantGroup[] = [
  'canteen',
  'restaurant',
  'brand',
  'software_game',
  'other'
];

export const MERCHANT_GROUP_META: Record<
  MerchantGroup,
  { label: string; shortLabel: string; color: string; pillClass: string }
> = {
  canteen: {
    label: '食堂校园',
    shortLabel: '食堂',
    color: '#00A087',
    pillClass: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
  },
  restaurant: {
    label: '餐饮小店',
    shortLabel: '餐饮小店',
    color: '#F39B7F',
    pillClass: 'bg-orange-50 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300'
  },
  brand: {
    label: '品牌连锁',
    shortLabel: '品牌',
    color: '#3C5488',
    pillClass: 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
  },
  software_game: {
    label: '软件游戏',
    shortLabel: '软件游戏',
    color: '#7E6148',
    pillClass: 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300'
  },
  other: {
    label: '其他商户',
    shortLabel: '其他',
    color: '#8491B4',
    pillClass: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
  }
};

interface BuiltinAliasEntry {
  canonical: string;
  group: MerchantGroup;
  aliases: string[];
}

const BUILTIN_MERCHANT_ENTRIES: BuiltinAliasEntry[] = [
  // ---- 食堂 ----
  {
    canonical: '食堂',
    group: 'canteen',
    aliases: ['学校食堂', '高校食堂', '学生食堂', '一食堂', '二食堂', '三食堂', '四食堂', '清真食堂', '教工食堂', '食堂']
  },

  // ---- 饮品与连锁咖啡/奶茶品牌 ----
  { canonical: '瑞幸', group: 'brand', aliases: ['瑞幸咖啡', 'luckin coffee', 'luckin', '瑞幸'] },
  { canonical: '星巴克', group: 'brand', aliases: ['starbucks', '星巴克咖啡', '星巴克'] },
  { canonical: '库迪', group: 'brand', aliases: ['库迪咖啡', 'cotti', '库迪'] },
  { canonical: '霸王茶姬', group: 'brand', aliases: ['霸王茶姬', 'chagee'] },
  { canonical: '喜茶', group: 'brand', aliases: ['喜茶', 'heytea'] },
  { canonical: '蜜雪冰城', group: 'brand', aliases: ['蜜雪冰城', '蜜雪'] },
  { canonical: '奈雪的茶', group: 'brand', aliases: ['奈雪的茶', '奈雪'] },
  { canonical: '古茗', group: 'brand', aliases: ['古茗奶茶', '古茗'] },
  { canonical: '茶百道', group: 'brand', aliases: ['茶百道'] },
  { canonical: '茉莉奶白', group: 'brand', aliases: ['茉莉奶白'] },
  { canonical: '沪上阿姨', group: 'brand', aliases: ['沪上阿姨'] },
  { canonical: '一点点', group: 'brand', aliases: ['一点点奶茶', '一点点'] },
  { canonical: '幸运咖', group: 'brand', aliases: ['幸运咖'] },
  { canonical: 'Manner', group: 'brand', aliases: ['manner coffee', 'manner'] },
  { canonical: 'Costa', group: 'brand', aliases: ['costa咖啡', 'costa coffee', 'costa'] },
  { canonical: '可口可乐', group: 'brand', aliases: ['无糖可口可乐', '零度可乐', '无糖可乐', '可口可乐'] },
  { canonical: '百事可乐', group: 'brand', aliases: ['百事无糖', '无糖百事', '百事可乐'] },
  { canonical: '东方树叶', group: 'brand', aliases: ['东方树叶'] },

  // ---- 餐饮连锁品牌 ----
  { canonical: '麦当劳', group: 'brand', aliases: ['麦当劳', '金拱门', 'mcdonald'] },
  { canonical: '肯德基', group: 'brand', aliases: ['肯德基', 'kfc'] },
  { canonical: '汉堡王', group: 'brand', aliases: ['汉堡王', 'burger king'] },
  { canonical: '塔斯汀', group: 'brand', aliases: ['塔斯汀'] },
  { canonical: '华莱士', group: 'brand', aliases: ['华莱士'] },
  { canonical: '必胜客', group: 'brand', aliases: ['必胜客', 'pizza hut'] },
  { canonical: '达美乐', group: 'brand', aliases: ['达美乐'] },
  { canonical: '萨莉亚', group: 'brand', aliases: ['萨莉亚'] },
  { canonical: '海底捞', group: 'brand', aliases: ['海底捞'] },
  { canonical: '呷哺呷哺', group: 'brand', aliases: ['呷哺呷哺', '呷哺'] },
  { canonical: '袁记云饺', group: 'brand', aliases: ['袁记云饺'] },
  { canonical: '吉祥馄饨', group: 'brand', aliases: ['吉祥馄饨'] },
  { canonical: '沙县小吃', group: 'restaurant', aliases: ['沙县小吃', '沙县'] },
  { canonical: '兰州拉面', group: 'restaurant', aliases: ['兰州拉面', '兰州牛肉面'] },

  // ---- 零售 / 超市 / 电商 / 出行品牌 ----
  { canonical: '罗森', group: 'brand', aliases: ['罗森便利店', 'lawson', '罗森'] },
  { canonical: '全家', group: 'brand', aliases: ['全家便利店', 'familymart', '全家'] },
  { canonical: '7-11', group: 'brand', aliases: ['7-eleven', '7eleven', '7-11', '711'] },
  { canonical: '便利蜂', group: 'brand', aliases: ['便利蜂'] },
  { canonical: '盒马', group: 'brand', aliases: ['盒马鲜生', '盒马'] },
  { canonical: '山姆', group: 'brand', aliases: ['山姆会员店', '山姆'] },
  { canonical: '沃尔玛', group: 'brand', aliases: ['沃尔玛', 'walmart'] },
  { canonical: '永辉超市', group: 'brand', aliases: ['永辉超市', '永辉'] },
  { canonical: '大润发', group: 'brand', aliases: ['大润发'] },
  { canonical: '屈臣氏', group: 'brand', aliases: ['屈臣氏'] },
  { canonical: '名创优品', group: 'brand', aliases: ['名创优品', 'miniso'] },
  { canonical: '优衣库', group: 'brand', aliases: ['优衣库', 'uniqlo'] },
  { canonical: '迪卡侬', group: 'brand', aliases: ['迪卡侬', 'decathlon'] },
  { canonical: '宜家', group: 'brand', aliases: ['宜家家居', 'ikea', '宜家'] },
  { canonical: '美团', group: 'brand', aliases: ['美团外卖', '美团团购', '美团优选', '美团'] },
  { canonical: '饿了么', group: 'brand', aliases: ['饿了么'] },
  { canonical: '淘宝', group: 'brand', aliases: ['淘宝网', '淘宝'] },
  { canonical: '天猫', group: 'brand', aliases: ['天猫超市', '天猫'] },
  { canonical: '京东', group: 'brand', aliases: ['京东自营', '京东商城', '京东到家', '京东'] },
  { canonical: '拼多多', group: 'brand', aliases: ['拼多多'] },
  { canonical: '得物', group: 'brand', aliases: ['得物'] },
  { canonical: '滴滴出行', group: 'brand', aliases: ['滴滴出行', '滴滴打车', '滴滴快车', '滴滴'] },
  { canonical: '高德打车', group: 'brand', aliases: ['高德打车', '高德地图'] },
  { canonical: '12306', group: 'brand', aliases: ['铁路12306', '中国铁路', '12306'] },
  { canonical: '哈啰', group: 'brand', aliases: ['哈啰单车', '哈啰出行', '哈啰'] },
  { canonical: '青桔', group: 'brand', aliases: ['青桔单车', '青桔'] },

  // ---- 软件 / AI / 游戏 / 数字会员 ----
  { canonical: 'Steam', group: 'software_game', aliases: ['steam游戏', 'steam'] },
  { canonical: 'Apple', group: 'software_game', aliases: ['app store', 'icloud', 'apple music', 'apple pay', '苹果商店'] },
  { canonical: 'DeepSeek', group: 'software_game', aliases: ['deepseek', '深度求索'] },
  { canonical: 'OpenAI', group: 'software_game', aliases: ['openai', 'chatgpt'] },
  { canonical: 'Claude', group: 'software_game', aliases: ['anthropic', 'claude'] },
  { canonical: 'Cursor', group: 'software_game', aliases: ['cursor'] },
  { canonical: 'GitHub', group: 'software_game', aliases: ['github copilot', 'github'] },
  { canonical: 'Google', group: 'software_game', aliases: ['google play', 'google one', 'gemini'] },
  { canonical: 'B站', group: 'software_game', aliases: ['哔哩哔哩', 'bilibili', '大会员', 'b站'] },
  { canonical: '网易云音乐', group: 'software_game', aliases: ['网易云音乐', '网易云'] },
  { canonical: 'QQ音乐', group: 'software_game', aliases: ['qq音乐'] },
  { canonical: '腾讯视频', group: 'software_game', aliases: ['腾讯视频'] },
  { canonical: '爱奇艺', group: 'software_game', aliases: ['爱奇艺'] },
  { canonical: '百度网盘', group: 'software_game', aliases: ['百度网盘'] },
  { canonical: '夸克网盘', group: 'software_game', aliases: ['夸克网盘', '夸克'] },
  { canonical: 'WPS', group: 'software_game', aliases: ['wps会员', 'wps'] },
  { canonical: 'UU加速器', group: 'software_game', aliases: ['网易uu加速器', 'uu加速器', '网易uu'] },
  { canonical: '雷神加速器', group: 'software_game', aliases: ['雷神加速器'] },
  { canonical: '迅游加速器', group: 'software_game', aliases: ['迅游加速器'] },
  { canonical: '米哈游', group: 'software_game', aliases: ['米哈游', '原神', '崩坏', '星穹铁道', '绝区零'] },
  { canonical: '腾讯游戏', group: 'software_game', aliases: ['腾讯游戏', '王者荣耀', '和平精英', '英雄联盟', '金铲铲'] },
  { canonical: 'Nintendo', group: 'software_game', aliases: ['nintendo', '任天堂', 'switch'] },
  { canonical: 'PlayStation', group: 'software_game', aliases: ['playstation', 'psn'] },
  { canonical: 'Epic', group: 'software_game', aliases: ['epic games', 'epic'] }
];

const BUILTIN_GROUP_BY_CANONICAL = new Map<string, MerchantGroup>(
  BUILTIN_MERCHANT_ENTRIES.map((e) => [e.canonical.toLowerCase(), e.group])
);

/** 仅允许精确匹配、不做子串包含匹配的易误命中中文短词 */
const EXACT_ONLY_BUILTIN_ALIASES = new Set<string>(['全家']);

interface FlatBuiltinAlias {
  canonical: string;
  aliasLower: string;
  exactOnly: boolean;
  asciiBoundaryRe?: RegExp;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const FLAT_BUILTIN_ALIASES: FlatBuiltinAlias[] = (() => {
  const list: FlatBuiltinAlias[] = [];
  for (const entry of BUILTIN_MERCHANT_ENTRIES) {
    for (const alias of entry.aliases) {
      const aliasLower = alias.trim().toLowerCase();
      if (!aliasLower) continue;
      const isAsciiToken = /^[a-z0-9 -]+$/i.test(aliasLower);
      list.push({
        canonical: entry.canonical,
        aliasLower,
        exactOnly: EXACT_ONLY_BUILTIN_ALIASES.has(aliasLower),
        asciiBoundaryRe: isAsciiToken
          ? new RegExp(`(^|[^a-z0-9])${escapeRegExp(aliasLower)}([^a-z0-9]|$)`, 'i')
          : undefined
      });
    }
  }
  return list.sort((a, b) => b.aliasLower.length - a.aliasLower.length);
})();

const EXACT_BUILTIN_MAP = new Map<string, string>(
  FLAT_BUILTIN_ALIASES.map((item) => [item.aliasLower, item.canonical])
);

/** 不适合被当成“独立小店名”的泛化日常词 */
const GENERIC_NOTE_WORDS = new Set([
  '早饭',
  '早餐',
  '午饭',
  '午餐',
  '晚饭',
  '晚餐',
  '夜宵',
  '三餐',
  '吃饭',
  '干饭',
  '外卖',
  '点外卖',
  '聚餐',
  '请客',
  '零食',
  '水果',
  '饮料',
  '奶茶',
  '咖啡',
  '可乐',
  '矿泉水',
  '水',
  '买菜',
  '超市',
  '购物',
  '网购',
  '日用品',
  '生活用品',
  '打车',
  '地铁',
  '公交',
  '地铁公交',
  '交通',
  '话费',
  '充值',
  '房租',
  '水电',
  '电费',
  '水费',
  '理发',
  '洗衣',
  '洗衣服',
  '报销',
  '待报销',
  '实验',
  '耗材',
  '药品',
  '买药',
  '退款',
  '转账',
  '红包',
  '礼物',
  '游戏',
  '会员',
  '软件',
  '加速器',
  '电影',
  '无备注',
  '其他',
  '杂项'
]);

const MEAL_LIKE_CATEGORY_IDS = new Set([
  'cat_s_daily_meals',
  'cat_s_fun_dining',
  'cat_s_fun_drink',
  'cat_s_fun_snack'
]);

const SHOP_INFER_CATEGORY_IDS = new Set([
  'cat_s_daily_meals',
  'cat_s_fun_dining',
  'cat_s_fun_drink',
  'cat_s_fixed_software',
  'cat_s_fun_ent'
]);

function stripMerchantNoise(raw: string): string {
  let s = raw.trim().replace(/\s+/g, ' ');
  if (!s || s === '/' || s === '-' || s === '--') return '';

  // 去掉支付通道前缀（如 "微信支付-瑞幸咖啡" / "美团外卖-大牛牛肉面"）
  s = s.replace(/^(微信支付|支付宝|美团外卖|饿了么外卖|抖音生活服务)[\s：:-]+/i, '').trim();

  // 去掉末尾分店括号后缀，如 "瑞幸咖啡(中关村店)" / "麦当劳（大学城餐厅）" / "XX店(外卖)"
  s = s.replace(/[（(][^()（）]{1,18}(?:店|分店|餐厅|校区|广场|大厦|中心|外卖|自提|官方|直营|专卖|旗舰)[)）]\s*$/i, '').trim();
  // 去掉通用括号尾巴（仅当括号前有足够主体名）
  const beforeParen = s.replace(/[（(][^()（）]{1,20}[)）]\s*$/, '').trim();
  if (beforeParen.length >= 2) {
    s = beforeParen;
  }

  // 去掉电商尾缀（仅当剩余主体 >= 2 字符）
  const strippedShop = s.replace(/(官方旗舰店|自营旗舰店|旗舰店|官方自营|专营店|专卖店|大药房|有限公司|餐饮管理.*)$/, '').trim();
  if (strippedShop.length >= 2) {
    s = strippedShop;
  }

  return s.slice(0, 28).trim();
}

function matchCustomAlias(cleaned: string, customRules?: MerchantAliasRule[]): string | undefined {
  if (!customRules || customRules.length === 0) return undefined;
  const lower = cleaned.toLowerCase();
  // 优先精确匹配
  for (const r of customRules) {
    const alias = r.alias.trim();
    const canonical = r.canonical.trim();
    if (!alias || !canonical) continue;
    if (lower === alias.toLowerCase()) return canonical;
  }
  // 再按较长别名包含匹配
  const sorted = [...customRules]
    .filter((r) => r.alias.trim().length >= 2 && r.canonical.trim().length > 0)
    .sort((a, b) => b.alias.trim().length - a.alias.trim().length);
  for (const r of sorted) {
    if (lower.includes(r.alias.trim().toLowerCase())) {
      return r.canonical.trim();
    }
  }
  return undefined;
}

function matchBuiltinAlias(text: string): string | undefined {
  const lower = text.trim().toLowerCase();
  if (!lower) return undefined;

  // 1. 优先精确匹配
  const exactHit = EXACT_BUILTIN_MAP.get(lower);
  if (exactHit) return exactHit;

  // 2. 长词优先包含匹配（ASCII 短词强制非字母数字边界检查，易误命中短词跳过包含匹配）
  for (const item of FLAT_BUILTIN_ALIASES) {
    if (item.exactOnly) continue;
    if (item.asciiBoundaryRe) {
      if (item.asciiBoundaryRe.test(lower)) {
        return item.canonical;
      }
    } else if (lower.includes(item.aliasLower)) {
      return item.canonical;
    }
  }
  return undefined;
}

/**
 * 归一化商户/品牌名称：清洗空格与分店括号后缀，优先应用用户自定义别名规则，再匹配内置高频品牌别名。
 */
export function normalizeMerchantName(
  raw?: string | null,
  customRules?: MerchantAliasRule[]
): string | undefined {
  if (!raw) return undefined;
  const cleaned = stripMerchantNoise(raw);
  if (!cleaned) return undefined;

  const customHit = matchCustomAlias(cleaned, customRules);
  if (customHit) return customHit;

  const builtinHit = matchBuiltinAlias(cleaned);
  if (builtinHit) return builtinHit;

  return cleaned;
}

export interface MerchantInferLookup {
  categoryMap?: Map<string, Category>;
  accountMap?: Map<string, Account>;
}

/**
 * 从单笔交易解析归属商户/品牌：
 * 1. 优先取显式填写的 tx.merchant（并做别名归一化）；
 * 2. 若历史流水为空，按轻量兜底规则推断（校园卡三餐→食堂、备注命中自定义/内置品牌或小店名），让旧账单上线即有数。
 */
export function inferMerchantFromTransaction(
  tx: Transaction,
  categories: Category[],
  accounts: Account[],
  customRules?: MerchantAliasRule[],
  lookup?: MerchantInferLookup
): string | undefined {
  if (tx.merchant && tx.merchant.trim()) {
    return normalizeMerchantName(tx.merchant, customRules);
  }
  if (tx.type !== 'expense' && tx.type !== 'refund') {
    return undefined;
  }

  const note = (tx.note ?? '').trim();

  // 1. 备注直接命中用户自定义别名规则
  if (note) {
    const customHit = matchCustomAlias(note, customRules);
    if (customHit) return customHit;
  }

  // 2. 校园卡/饭卡 + 三餐分类 → 食堂（优先使用预建 Map，避免 O(N) 线性扫描）
  const acc = tx.accountId
    ? lookup?.accountMap
      ? lookup.accountMap.get(tx.accountId)
      : accounts.find((a) => a.id === tx.accountId)
    : undefined;
  const cat = tx.categoryId
    ? lookup?.categoryMap
      ? lookup.categoryMap.get(tx.categoryId)
      : categories.find((c) => c.id === tx.categoryId)
    : undefined;
  const isCampusCard = Boolean(acc && /校园卡|饭卡|一卡通|食堂卡/.test(acc.name));
  const isMealCategory = Boolean(
    tx.categoryId === 'cat_s_daily_meals' || (cat && /三餐|食堂|餐饮/.test(cat.name))
  );
  if (isCampusCard && (isMealCategory || !note || /食堂|早|午|晚|餐|饭|面|粉|粥|豆浆|包/.test(note))) {
    return '食堂';
  }

  // 3. 备注命中内置高频品牌/软件游戏/食堂关键词
  if (note) {
    const builtinHit = matchBuiltinAlias(note);
    if (builtinHit) return builtinHit;
  }

  // 4. 餐饮/饮品/软件娱乐类短备注，排除泛化日常词后作为独立小店/软件名提取
  if (note && tx.categoryId && SHOP_INFER_CATEGORY_IDS.has(tx.categoryId)) {
    // 去掉前缀日期/餐次修饰和尾部括号备注
    const candidate = stripMerchantNoise(
      note
        .replace(/^(早饭|早餐|午饭|午餐|晚饭|晚餐|夜宵|外卖|下馆子|聚餐|购买|充值|续费)[\s：:-]*/, '')
        .replace(/#[^\s#]+/g, '')
        .trim()
    );
    if (
      candidate.length >= 2 &&
      candidate.length <= 14 &&
      !GENERIC_NOTE_WORDS.has(candidate) &&
      !/^\d+(\.\d+)?$/.test(candidate) &&
      !/^(买|吃|喝|点|充)了?/.test(candidate)
    ) {
      return candidate;
    }
  }

  return undefined;
}

/**
 * 自动判断商户归属分组：食堂 / 餐饮小店 / 品牌连锁 / 软件游戏 / 其他。
 */
export function inferMerchantGroup(
  merchant: string,
  categoryId?: string,
  customRules?: MerchantAliasRule[]
): MerchantGroup {
  const m = merchant.trim();
  const lower = m.toLowerCase();

  // 1. 用户自定义规则指定分组优先
  if (customRules && customRules.length > 0) {
    const rule = customRules.find(
      (r) => r.group && (r.canonical.trim().toLowerCase() === lower || r.alias.trim().toLowerCase() === lower)
    );
    if (rule?.group) return rule.group;
  }

  // 2. 食堂
  if (m === '食堂' || /食堂|饭堂|校园餐/.test(m)) {
    return 'canteen';
  }

  // 3. 内置品牌 / 软件游戏字典
  const builtinGroup = BUILTIN_GROUP_BY_CANONICAL.get(lower);
  if (builtinGroup) return builtinGroup;

  // 4. 软件游戏启发式
  if (
    categoryId === 'cat_s_fixed_software' ||
    /加速器|会员|网盘|云服务|token|api|steam|游戏|软件|gpt|claude|deepseek|copilot|b站|哔哩|网易云|qq音乐|爱奇艺|腾讯视频|wps|apple|icloud|switch|psn/i.test(
      m
    )
  ) {
    return 'software_game';
  }

  // 5. 餐饮小店启发式
  if (
    (categoryId && MEAL_LIKE_CATEGORY_IDS.has(categoryId)) ||
    /面馆|牛肉面|拉面|刀削面|米线|螺蛳粉|酸辣粉|烧烤|火锅|串串|麻辣烫|冒菜|饺子|云吞|馄饨|包子|粥铺|砂锅|盖饭|快餐|饭店|餐厅|小馆|茶餐厅|烤肉|炸鸡|汉堡|披萨|寿司|日料|奶茶|咖啡|甜品|蛋糕|烘焙|面包|小吃|卤味|鸭脖/.test(
      m
    )
  ) {
    return 'restaurant';
  }

  return 'other';
}

/**
 * 为记账弹窗提供当前分类下的高频商户快捷建议。
 */
export function buildMerchantSuggestions(
  transactions: Transaction[],
  categoryId: string | undefined,
  customRules?: MerchantAliasRule[],
  limit = 8
): string[] {
  const catFreq = new Map<string, number>();
  const globalFreq = new Map<string, number>();

  for (const tx of transactions) {
    if (tx.type !== 'expense' && tx.type !== 'refund') continue;
    if (!tx.merchant?.trim()) continue;
    const norm = normalizeMerchantName(tx.merchant, customRules) ?? tx.merchant.trim();
    globalFreq.set(norm, (globalFreq.get(norm) ?? 0) + 1);
    if (categoryId && tx.categoryId === categoryId) {
      catFreq.set(norm, (catFreq.get(norm) ?? 0) + 1);
    }
  }

  const fromCat = Array.from(catFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([m]) => m);
  const fromGlobal = Array.from(globalFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([m]) => m);

  const fallbackByCategory: Record<string, string[]> = {
    cat_s_daily_meals: ['食堂', '美团', '麦当劳', '肯德基'],
    cat_s_fun_drink: ['瑞幸', '霸王茶姬', '蜜雪冰城', '喜茶', '可口可乐'],
    cat_s_fun_dining: ['海底捞', '麦当劳', '萨莉亚'],
    cat_s_fixed_software: ['DeepSeek', 'Apple', 'UU加速器', 'B站', '网易云音乐'],
    cat_s_fun_ent: ['Steam', '米哈游', '腾讯游戏', 'B站'],
    cat_s_shop_online: ['淘宝', '京东', '拼多多', '天猫'],
    cat_s_daily_goods: ['罗森', '全家', '盒马', '永辉超市']
  };
  const defaults = (categoryId && fallbackByCategory[categoryId]) || ['食堂', '瑞幸', '美团', '淘宝', '京东', 'Steam'];

  const merged: string[] = [];
  for (const m of [...fromCat, ...fromGlobal, ...defaults]) {
    if (!merged.includes(m)) merged.push(m);
    if (merged.length >= limit) break;
  }
  return merged;
}
