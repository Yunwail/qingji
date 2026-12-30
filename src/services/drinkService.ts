import { db, getCustomDrinkPresets, saveCustomDrinkPresets, type QingJiDB } from '../db/database';
import type { AppPreferences, CustomDrinkPreset, DrinkCategory, DrinkLog } from '../types';
import {
  addDaysToDateString,
  getLocalDateString,
  getLocalTimeString,
  parseLocalDateParts
} from '../utils/date';
import { createTransaction, generateId } from './ledgerService';
import { normalizeMerchantName } from './merchantService';

export const DRINK_CATEGORY_META: Record<
  DrinkCategory,
  { label: string; shortLabel: string; enLabel: string; color: string }
> = {
  soda_bottled: { label: '碳酸 / 瓶装饮料', shortLabel: '瓶装碳酸', enLabel: 'Bottled / Soda', color: '#E64B35' },
  coffee: { label: '连锁 / 自冲咖啡', shortLabel: '咖啡', enLabel: 'Coffee', color: '#7E6148' },
  milk_tea: { label: '连锁奶茶 / 果茶', shortLabel: '奶茶果茶', enLabel: 'Milk Tea', color: '#F39B7F' },
  tea: { label: '纯茶 / 瓶装茶饮', shortLabel: '纯茶', enLabel: 'Tea', color: '#00A087' },
  energy: { label: '功能饮料', shortLabel: '功能饮料', enLabel: 'Energy', color: '#3C5488' },
  caffeine_free: { label: '无咖啡因饮品', shortLabel: '无咖啡因', enLabel: 'Caffeine-Free', color: '#4DBBD5' }
};

export const DRINK_CATEGORY_ORDER: DrinkCategory[] = [
  'soda_bottled',
  'coffee',
  'milk_tea',
  'tea',
  'energy',
  'caffeine_free'
];

export interface DrinkPreset {
  id: string;
  name: string;
  brand?: string;
  category: DrinkCategory;
  caffeineMg: number;
  volumeMl: number;
  defaultPriceCents: number;
  /** 是否默认出现在首页/顶部常用快点栏 */
  featured?: boolean;
  note?: string;
}

/**
 * 常见中国瓶装饮料、连锁咖啡、连锁奶茶、纯茶、功能饮料与无咖啡因预设库
 * 咖啡因含量参考品牌公开营养参数及实测均值（支持用户录入时按杯型/浓缩份数微调）
 */
export const DRINK_PRESETS: DrinkPreset[] = [
  // ==================== 碳酸 / 瓶装饮料 ====================
  {
    id: 'preset_coke_zero_500',
    name: '无糖可口可乐 (500ml 瓶装)',
    brand: '可口可乐',
    category: 'soda_bottled',
    caffeineMg: 50,
    volumeMl: 500,
    defaultPriceCents: 350,
    featured: true
  },
  {
    id: 'preset_pepsi_zero_500',
    name: '百事无糖可乐 (500ml 瓶装)',
    brand: '百事',
    category: 'soda_bottled',
    caffeineMg: 55,
    volumeMl: 500,
    defaultPriceCents: 350
  },
  {
    id: 'preset_coke_zero_330',
    name: '无糖可乐 (330ml 罐装)',
    brand: '可口可乐',
    category: 'soda_bottled',
    caffeineMg: 34,
    volumeMl: 330,
    defaultPriceCents: 300
  },
  {
    id: 'preset_coke_classic_500',
    name: '经典可口可乐 (500ml 瓶装)',
    brand: '可口可乐',
    category: 'soda_bottled',
    caffeineMg: 48,
    volumeMl: 500,
    defaultPriceCents: 350
  },
  {
    id: 'preset_coke_classic_330',
    name: '经典可乐 (330ml 罐装)',
    brand: '可口可乐',
    category: 'soda_bottled',
    caffeineMg: 32,
    volumeMl: 330,
    defaultPriceCents: 300
  },
  {
    id: 'preset_sprite_zero_500',
    name: '无糖雪碧 / 芬达 (500ml)',
    brand: '可口可乐',
    category: 'soda_bottled',
    caffeineMg: 0,
    volumeMl: 500,
    defaultPriceCents: 350
  },
  {
    id: 'preset_genki_480',
    name: '元气森林气泡水 (480ml)',
    brand: '元气森林',
    category: 'soda_bottled',
    caffeineMg: 0,
    volumeMl: 480,
    defaultPriceCents: 550
  },
  {
    id: 'preset_iced_black_tea_500',
    name: '康师傅冰红茶 (500ml 瓶装)',
    brand: '康师傅',
    category: 'soda_bottled',
    caffeineMg: 40,
    volumeMl: 500,
    defaultPriceCents: 350
  },
  {
    id: 'preset_vita_lemon_500',
    name: '维他柠檬茶 (500ml 瓶装)',
    brand: '维他',
    category: 'soda_bottled',
    caffeineMg: 85,
    volumeMl: 500,
    defaultPriceCents: 500
  },
  {
    id: 'preset_vita_lemon_250',
    name: '维他柠檬茶 (250ml 盒装)',
    brand: '维他',
    category: 'soda_bottled',
    caffeineMg: 45,
    volumeMl: 250,
    defaultPriceCents: 300
  },
  {
    id: 'preset_alien_electrolyte_500',
    name: '外星人电解质水 (500ml)',
    brand: '元气森林',
    category: 'soda_bottled',
    caffeineMg: 0,
    volumeMl: 500,
    defaultPriceCents: 600
  },
  {
    id: 'preset_mizone_500',
    name: '脉动 / 宝矿力水特 (500ml)',
    brand: '脉动',
    category: 'soda_bottled',
    caffeineMg: 0,
    volumeMl: 500,
    defaultPriceCents: 500
  },

  // ==================== 连锁咖啡 / 自冲咖啡 ====================
  {
    id: 'preset_luckin_americano',
    name: '瑞幸 冰美式 (大杯)',
    brand: '瑞幸',
    category: 'coffee',
    caffeineMg: 180,
    volumeMl: 480,
    defaultPriceCents: 990,
    featured: true
  },
  {
    id: 'preset_luckin_coconut_latte',
    name: '瑞幸 生椰拿铁',
    brand: '瑞幸',
    category: 'coffee',
    caffeineMg: 120,
    volumeMl: 480,
    defaultPriceCents: 990,
    featured: true
  },
  {
    id: 'preset_luckin_orange_c',
    name: '瑞幸 橙C美式',
    brand: '瑞幸',
    category: 'coffee',
    caffeineMg: 150,
    volumeMl: 480,
    defaultPriceCents: 990
  },
  {
    id: 'preset_luckin_velvet_latte',
    name: '瑞幸 丝绒 / 厚乳拿铁',
    brand: '瑞幸',
    category: 'coffee',
    caffeineMg: 120,
    volumeMl: 480,
    defaultPriceCents: 1290
  },
  {
    id: 'preset_cotti_americano',
    name: '库迪 冰美式 / 柚见美式',
    brand: '库迪',
    category: 'coffee',
    caffeineMg: 165,
    volumeMl: 480,
    defaultPriceCents: 880
  },
  {
    id: 'preset_cotti_latte',
    name: '库迪 生椰 / 潘帕斯拿铁',
    brand: '库迪',
    category: 'coffee',
    caffeineMg: 120,
    volumeMl: 480,
    defaultPriceCents: 990
  },
  {
    id: 'preset_sbux_americano_grande',
    name: '星巴克 美式 (大杯 Grande)',
    brand: '星巴克',
    category: 'coffee',
    caffeineMg: 225,
    volumeMl: 473,
    defaultPriceCents: 3000
  },
  {
    id: 'preset_sbux_latte_grande',
    name: '星巴克 拿铁 (大杯 Grande)',
    brand: '星巴克',
    category: 'coffee',
    caffeineMg: 150,
    volumeMl: 473,
    defaultPriceCents: 3300
  },
  {
    id: 'preset_sbux_coldbrew',
    name: '星巴克 冷萃冰咖啡 (大杯)',
    brand: '星巴克',
    category: 'coffee',
    caffeineMg: 205,
    volumeMl: 473,
    defaultPriceCents: 3600
  },
  {
    id: 'preset_manner_americano',
    name: 'Manner 冰美式 (大杯)',
    brand: 'Manner',
    category: 'coffee',
    caffeineMg: 170,
    volumeMl: 450,
    defaultPriceCents: 1500
  },
  {
    id: 'preset_manner_latte',
    name: 'Manner 拿铁 / 桂花拿铁',
    brand: 'Manner',
    category: 'coffee',
    caffeineMg: 130,
    volumeMl: 450,
    defaultPriceCents: 2000
  },
  {
    id: 'preset_luckycup_americano',
    name: '幸运咖 美式 / 椰椰拿铁',
    brand: '幸运咖',
    category: 'coffee',
    caffeineMg: 140,
    volumeMl: 450,
    defaultPriceCents: 600
  },
  {
    id: 'preset_pourover_drip',
    name: '挂耳 / 手冲黑咖啡',
    brand: '自冲',
    category: 'coffee',
    caffeineMg: 130,
    volumeMl: 250,
    defaultPriceCents: 0
  },
  {
    id: 'preset_instant_coffee',
    name: '冻干 / 速溶咖啡 (1 条)',
    brand: '自冲',
    category: 'coffee',
    caffeineMg: 80,
    volumeMl: 250,
    defaultPriceCents: 0
  },
  {
    id: 'preset_espresso_double',
    name: '浓缩 Espresso (双份 Double)',
    brand: '意式',
    category: 'coffee',
    caffeineMg: 130,
    volumeMl: 60,
    defaultPriceCents: 1500
  },

  // ==================== 连锁奶茶 / 果茶 ====================
  {
    id: 'preset_chagee_boya_m',
    name: '霸王茶姬 伯牙绝弦 (中杯)',
    brand: '霸王茶姬',
    category: 'milk_tea',
    caffeineMg: 115,
    volumeMl: 470,
    defaultPriceCents: 1600,
    featured: true
  },
  {
    id: 'preset_chagee_boya_l',
    name: '霸王茶姬 伯牙绝弦 (大杯)',
    brand: '霸王茶姬',
    category: 'milk_tea',
    caffeineMg: 155,
    volumeMl: 620,
    defaultPriceCents: 2000
  },
  {
    id: 'preset_chagee_oolong',
    name: '霸王茶姬 花田乌龙 / 桂馥兰香',
    brand: '霸王茶姬',
    category: 'milk_tea',
    caffeineMg: 130,
    volumeMl: 500,
    defaultPriceCents: 1800
  },
  {
    id: 'preset_luckin_jasmine_tea',
    name: '瑞幸 轻轻茉莉 (轻乳茶)',
    brand: '瑞幸',
    category: 'milk_tea',
    caffeineMg: 105,
    volumeMl: 480,
    defaultPriceCents: 990
  },
  {
    id: 'preset_molly_tea',
    name: '茉莉奶白 招牌轻乳茶',
    brand: '茉莉奶白',
    category: 'milk_tea',
    caffeineMg: 110,
    volumeMl: 500,
    defaultPriceCents: 1600
  },
  {
    id: 'preset_heytea_boba',
    name: '喜茶 烤黑糖波波 / 轻波波牛乳茶',
    brand: '喜茶',
    category: 'milk_tea',
    caffeineMg: 95,
    volumeMl: 500,
    defaultPriceCents: 1900
  },
  {
    id: 'preset_heytea_grape',
    name: '喜茶 多肉葡萄 / 芒芒甘露',
    brand: '喜茶',
    category: 'milk_tea',
    caffeineMg: 55,
    volumeMl: 500,
    defaultPriceCents: 1900
  },
  {
    id: 'preset_mixue_lemon',
    name: '蜜雪冰城 冰鲜柠檬水',
    brand: '蜜雪冰城',
    category: 'milk_tea',
    caffeineMg: 0,
    volumeMl: 660,
    defaultPriceCents: 400
  },
  {
    id: 'preset_mixue_milktea',
    name: '蜜雪冰城 珍珠奶茶 / 茉莉奶绿',
    brand: '蜜雪冰城',
    category: 'milk_tea',
    caffeineMg: 65,
    volumeMl: 660,
    defaultPriceCents: 700
  },
  {
    id: 'preset_chapanda_taro',
    name: '茶百道 杨枝甘露 / 豆乳玉麒麟',
    brand: '茶百道',
    category: 'milk_tea',
    caffeineMg: 75,
    volumeMl: 500,
    defaultPriceCents: 1500
  },
  {
    id: 'preset_goodme_light',
    name: '古茗 轻乳茶 / 芝士莓莓',
    brand: '古茗',
    category: 'milk_tea',
    caffeineMg: 90,
    volumeMl: 500,
    defaultPriceCents: 1500
  },
  {
    id: 'preset_nayuki_lemon',
    name: '奈雪 霸气橙子 / 鸭屎香柠檬茶',
    brand: '奈雪的茶',
    category: 'milk_tea',
    caffeineMg: 85,
    volumeMl: 500,
    defaultPriceCents: 1800
  },
  {
    id: 'preset_linlee_lemon',
    name: '林里 / 柠季 手打鸭屎香柠檬茶',
    brand: '手打柠檬茶',
    category: 'milk_tea',
    caffeineMg: 110,
    volumeMl: 650,
    defaultPriceCents: 1600
  },

  // ==================== 纯茶 / 瓶装茶饮 ====================
  {
    id: 'preset_oriental_leaf_500',
    name: '东方树叶 茉莉/乌龙/青柑普洱 (500ml)',
    brand: '东方树叶',
    category: 'tea',
    caffeineMg: 85,
    volumeMl: 500,
    defaultPriceCents: 500
  },
  {
    id: 'preset_oriental_leaf_900',
    name: '东方树叶 大瓶装 (900ml)',
    brand: '东方树叶',
    category: 'tea',
    caffeineMg: 150,
    volumeMl: 900,
    defaultPriceCents: 700
  },
  {
    id: 'preset_suntory_oolong_500',
    name: '三得利 无糖乌龙茶 (500ml)',
    brand: '三得利',
    category: 'tea',
    caffeineMg: 75,
    volumeMl: 500,
    defaultPriceCents: 500
  },
  {
    id: 'preset_tea_pi_500',
    name: '茶π / 康师傅茉莉蜜茶 (500ml)',
    brand: '瓶装茶',
    category: 'tea',
    caffeineMg: 45,
    volumeMl: 500,
    defaultPriceCents: 450
  },
  {
    id: 'preset_brewed_tea',
    name: '自泡绿茶 / 乌龙茶 / 红茶 (一杯)',
    brand: '自泡',
    category: 'tea',
    caffeineMg: 60,
    volumeMl: 300,
    defaultPriceCents: 0
  },

  // ==================== 功能饮料 ====================
  {
    id: 'preset_redbull_250',
    name: '红牛 (250ml 金罐)',
    brand: '红牛',
    category: 'energy',
    caffeineMg: 50,
    volumeMl: 250,
    defaultPriceCents: 600
  },
  {
    id: 'preset_dongpeng_500',
    name: '东鹏特饮 (500ml 瓶装)',
    brand: '东鹏',
    category: 'energy',
    caffeineMg: 100,
    volumeMl: 500,
    defaultPriceCents: 500
  },
  {
    id: 'preset_monster_330',
    name: '魔爪 Monster (330ml 罐装)',
    brand: '魔爪',
    category: 'energy',
    caffeineMg: 110,
    volumeMl: 330,
    defaultPriceCents: 600
  },
  {
    id: 'preset_warhorse_310',
    name: '战马 / 乐虎 (310ml)',
    brand: '功能饮料',
    category: 'energy',
    caffeineMg: 75,
    volumeMl: 310,
    defaultPriceCents: 550
  },

  // ==================== 无咖啡因饮品 ====================
  {
    id: 'preset_coconut_water',
    name: '椰子水 (IF / 佳果源 350ml)',
    brand: '椰子水',
    category: 'caffeine_free',
    caffeineMg: 0,
    volumeMl: 350,
    defaultPriceCents: 700
  },
  {
    id: 'preset_milk_250',
    name: '纯牛奶 / 酸奶 (250ml)',
    brand: '乳制品',
    category: 'caffeine_free',
    caffeineMg: 0,
    volumeMl: 250,
    defaultPriceCents: 400
  },
  {
    id: 'preset_soymilk_300',
    name: '豆浆 / 燕麦奶 (300ml)',
    brand: '植物蛋白',
    category: 'caffeine_free',
    caffeineMg: 0,
    volumeMl: 300,
    defaultPriceCents: 350
  },
  {
    id: 'preset_sparkling_water',
    name: '无糖苏打水 / 纯净气泡水 (500ml)',
    brand: '气泡水',
    category: 'caffeine_free',
    caffeineMg: 0,
    volumeMl: 500,
    defaultPriceCents: 350
  },
  {
    id: 'preset_juice_350',
    name: '鲜榨果汁 / NFC 橙汁 (350ml)',
    brand: '果汁',
    category: 'caffeine_free',
    caffeineMg: 0,
    volumeMl: 350,
    defaultPriceCents: 1000
  }
];

// ==================== 一室口服药代动力学模型（Bateman Equation） ====================

/**
 * 咖啡因口服吸收速率常数 k_a = 4.8 h^-1
 * 在标准半衰期 t_1/2 = 5.0 h (k_e = 0.1386 h^-1) 下：
 * T_max = ln(k_a / k_e) / (k_a - k_e) ≈ 0.76 h ≈ 45.6 分钟，精准吻合人体临床药理学实测达峰时间。
 */
export const CAFFEINE_KA_PER_HOUR = 4.8;

export interface CaffeineSettings {
  halfLifeHours: number;
  dailyLimitMg: number;
  sleepThresholdMg: number;
  bedtime: string; // HH:mm，如 '01:00'
}

export function resolveCaffeineSettings(prefs?: Partial<AppPreferences> | null): CaffeineSettings {
  return {
    halfLifeHours:
      prefs?.caffeineHalfLifeHours && prefs.caffeineHalfLifeHours > 0 ? prefs.caffeineHalfLifeHours : 5.0,
    dailyLimitMg:
      prefs?.caffeineDailyLimitMg && prefs.caffeineDailyLimitMg > 0 ? prefs.caffeineDailyLimitMg : 400,
    sleepThresholdMg:
      typeof prefs?.caffeineSleepThresholdMg === 'number' && prefs.caffeineSleepThresholdMg >= 0
        ? prefs.caffeineSleepThresholdMg
        : 50,
    bedtime: prefs?.caffeineBedtime && /^\d{2}:\d{2}$/.test(prefs.caffeineBedtime) ? prefs.caffeineBedtime : '01:00'
  };
}

/**
 * 将本地 YYYY-MM-DD 与 HH:mm 转为毫秒时间戳。
 */
export function buildConsumedTimestamp(dateStr: string, timeStr: string): number {
  const { year, month, day } = parseLocalDateParts(dateStr);
  const [hhRaw, mmRaw] = timeStr.split(':');
  const hh = Number(hhRaw) || 0;
  const mm = Number(mmRaw) || 0;
  return new Date(year, month - 1, day, hh, mm, 0, 0).getTime();
}

/**
 * 单次口服剂量 D（mg）在服药/饮用后 elapsedHours 小时的体内咖啡因负荷（mg）。
 * 采用临床药理学一室口服 Bateman 方程（F ≈ 1）：
 *   A(t) = D * [k_a / (k_a - k_e)] * (e^{-k_e * t} - e^{-k_a * t})
 */
export function computeSingleDoseCaffeineMg(
  doseMg: number,
  elapsedHours: number,
  halfLifeHours = 5.0
): number {
  if (doseMg <= 0 || elapsedHours <= 0) return 0;
  // 超过 48 小时残余微乎其微（< 0.13%），直接截断为 0 提升性能
  if (elapsedHours > 48) return 0;
  const hl = Math.max(1.0, Math.min(15.0, halfLifeHours));
  const ke = Math.LN2 / hl;
  const ka = CAFFEINE_KA_PER_HOUR;
  if (Math.abs(ka - ke) < 1e-6) {
    return doseMg * ke * elapsedHours * Math.exp(-ke * elapsedHours);
  }
  const amount = doseMg * (ka / (ka - ke)) * (Math.exp(-ke * elapsedHours) - Math.exp(-ka * elapsedHours));
  return Math.max(0, amount);
}

/**
 * 线性叠加所有历史摄入，计算任意时刻 timestampMs 的体内咖啡因残余总量（mg）。
 */
export function computeTotalCaffeineAt(
  logs: Pick<DrinkLog, 'consumedAt' | 'caffeineMg'>[],
  timestampMs: number,
  halfLifeHours = 5.0
): number {
  let total = 0;
  for (const log of logs) {
    if (log.caffeineMg <= 0) continue;
    const elapsedHours = (timestampMs - log.consumedAt) / 3_600_000;
    if (elapsedHours <= 0 || elapsedHours > 48) continue;
    total += computeSingleDoseCaffeineMg(log.caffeineMg, elapsedHours, halfLifeHours);
  }
  return total;
}

/**
 * 计算下一次目标入睡时刻（毫秒时间戳），完美支持跨午夜晚睡（如 01:00）。
 * - 若目标为 01:00：
 *   - 当前是今天 14:00 -> 明天 01:00
 *   - 当前是今天 23:30 -> 明天 01:00
 *   - 当前是今天 00:25 -> 今天 01:00（还没到 1 点）
 *   - 当前是今天 01:30 -> 明天 01:00（已过今日 1 点）
 */
export function getNextBedtimeTimestamp(nowMs: number, bedtimeHHMM = '01:00'): number {
  const [hhRaw, mmRaw] = bedtimeHHMM.split(':');
  const targetH = Math.max(0, Math.min(23, Number(hhRaw) || 0));
  const targetM = Math.max(0, Math.min(59, Number(mmRaw) || 0));

  const now = new Date(nowMs);
  const candidate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    targetH,
    targetM,
    0,
    0
  );

  // 如果今天的该时间已经过去，则顺延到明天同一时间
  if (candidate.getTime() <= nowMs) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate.getTime();
}

export function formatShortClock(timestampMs: number): string {
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatClockWithDayHint(timestampMs: number, referenceMs: number): string {
  const refDate = getLocalDateString(new Date(referenceMs));
  const targetDate = getLocalDateString(new Date(timestampMs));
  const clock = formatShortClock(timestampMs);
  if (targetDate === refDate) return clock;
  if (targetDate === addDaysToDateString(refDate, 1)) return `次日 ${clock}`;
  return `${targetDate.slice(5)} ${clock}`;
}

export interface CaffeineCurvePoint {
  timestampMs: number;
  label: string;
  mg: number;
  isNow?: boolean;
}

export interface CaffeineRealtimeSnapshot {
  nowMs: number;
  currentMg: number;
  todayIntakeMg: number;
  todayVolumeMl: number;
  todayCount: number;
  todaySpendCents: number;
  dailyLimitRatio: number;
  bedtimeMs: number;
  bedtimeLabel: string;
  bedtimePredictedMg: number;
  /** 从当前时刻往后，体内残余首次稳定降至 sleepThresholdMg 以下的时间；若当前已低于阈值且后续不再反弹则为 null */
  safeSleepAtMs: number | null;
  peakUpcomingMg: number;
  curve: CaffeineCurvePoint[];
  /** 在曲线时间窗内的饮品摄入节点（用于在图上打点标注） */
  intakeMarkers: Array<{
    id: string;
    name: string;
    consumedAt: number;
    timeLabel: string;
    caffeineMg: number;
    curveIndex: number;
  }>;
}

/**
 * 计算过去 6 小时 → 未来 18 小时（共 24 小时，每 15 分钟一个采样点）的实时代谢曲线与核心 KPI。
 */
export function computeCaffeineRealtimeSnapshot(
  logs: DrinkLog[],
  nowMs: number = Date.now(),
  settings: CaffeineSettings = resolveCaffeineSettings()
): CaffeineRealtimeSnapshot {
  const todayStr = getLocalDateString(new Date(nowMs));
  let todayIntakeMg = 0;
  let todayVolumeMl = 0;
  let todayCount = 0;
  let todaySpendCents = 0;

  for (const log of logs) {
    if (log.date === todayStr) {
      todayIntakeMg += log.caffeineMg;
      todayVolumeMl += log.volumeMl;
      todayCount += 1;
      todaySpendCents += log.priceCents;
    }
  }

  const currentMg = computeTotalCaffeineAt(logs, nowMs, settings.halfLifeHours);
  const bedtimeMs = getNextBedtimeTimestamp(nowMs, settings.bedtime);
  const bedtimePredictedMg = computeTotalCaffeineAt(logs, bedtimeMs, settings.halfLifeHours);

  // 对齐到最近的 15 分钟刻度作为曲线窗口，确保刻度整齐美观
  const stepMs = 15 * 60_000;
  const alignedNow = Math.round(nowMs / stepMs) * stepMs;
  const startMs = alignedNow - 6 * 3_600_000;
  const endMs = alignedNow + 18 * 3_600_000;

  const curve: CaffeineCurvePoint[] = [];
  let peakUpcomingMg = currentMg;

  for (let t = startMs; t <= endMs; t += stepMs) {
    const mg = Number(computeTotalCaffeineAt(logs, t, settings.halfLifeHours).toFixed(1));
    if (t >= nowMs && mg > peakUpcomingMg) {
      peakUpcomingMg = mg;
    }
    curve.push({
      timestampMs: t,
      label: formatShortClock(t),
      mg,
      isNow: t === alignedNow
    });
  }

  // 向后扫描最多 36 小时（每 10 分钟），找到吸收达峰后彻底降到 sleepThresholdMg 以下的时刻
  let safeSleepAtMs: number | null = null;
  const scanStepMs = 10 * 60_000;
  const maxScanMs = nowMs + 36 * 3_600_000;
  // 先判断当前或未来 2 小时（吸收相）是否会高于阈值
  let everAbove = currentMg > settings.sleepThresholdMg;
  if (!everAbove) {
    for (let t = nowMs + scanStepMs; t <= nowMs + 2 * 3_600_000; t += scanStepMs) {
      if (computeTotalCaffeineAt(logs, t, settings.halfLifeHours) > settings.sleepThresholdMg) {
        everAbove = true;
        break;
      }
    }
  }
  if (everAbove) {
    // 找到峰值之后首次 <= threshold 的时刻
    let passedPeak = false;
    let prev = currentMg;
    for (let t = nowMs + scanStepMs; t <= maxScanMs; t += scanStepMs) {
      const val = computeTotalCaffeineAt(logs, t, settings.halfLifeHours);
      if (val < prev) passedPeak = true;
      prev = val;
      if (passedPeak && val <= settings.sleepThresholdMg) {
        safeSleepAtMs = t;
        break;
      }
    }
  }

  const intakeMarkers = logs
    .filter((l) => l.caffeineMg > 0 && l.consumedAt >= startMs && l.consumedAt <= endMs)
    .sort((a, b) => a.consumedAt - b.consumedAt)
    .map((l) => {
      const idx = Math.max(0, Math.min(curve.length - 1, Math.round((l.consumedAt - startMs) / stepMs)));
      return {
        id: l.id,
        name: l.name,
        consumedAt: l.consumedAt,
        timeLabel: l.time,
        caffeineMg: l.caffeineMg,
        curveIndex: idx
      };
    });

  return {
    nowMs,
    currentMg: Number(currentMg.toFixed(1)),
    todayIntakeMg: Math.round(todayIntakeMg),
    todayVolumeMl: Math.round(todayVolumeMl),
    todayCount,
    todaySpendCents,
    dailyLimitRatio: settings.dailyLimitMg > 0 ? todayIntakeMg / settings.dailyLimitMg : 0,
    bedtimeMs,
    bedtimeLabel: formatClockWithDayHint(bedtimeMs, nowMs),
    bedtimePredictedMg: Number(bedtimePredictedMg.toFixed(1)),
    safeSleepAtMs,
    peakUpcomingMg: Number(peakUpcomingMg.toFixed(1)),
    curve,
    intakeMarkers
  };
}

export interface BedtimeSimulationResult {
  bedtimeMs: number;
  bedtimeLabel: string;
  projectedBedtimeMg: number;
  exceedsSleepThreshold: boolean;
  projectedSafeSleepAtMs: number | null;
  projectedDailyMg: number;
  exceedsDailyLimit: boolean;
}

/**
 * 防失眠模拟预览：如果现在/指定时刻喝下这杯 addCaffeineMg，目标入睡时刻（如 01:00）体内还剩多少 mg？
 */
export function simulateAdditionalDrink(
  existingLogs: DrinkLog[],
  addCaffeineMg: number,
  consumeAtMs: number,
  nowMs: number,
  settings: CaffeineSettings,
  editingLogId?: string
): BedtimeSimulationResult {
  const baseLogs = editingLogId ? existingLogs.filter((l) => l.id !== editingLogId) : existingLogs;
  const virtualDate = getLocalDateString(new Date(consumeAtMs));
  const virtualLog: DrinkLog = {
    id: '__sim__',
    name: 'sim',
    category: 'coffee',
    date: virtualDate,
    time: formatShortClock(consumeAtMs),
    consumedAt: consumeAtMs,
    caffeineMg: Math.max(0, addCaffeineMg),
    volumeMl: 0,
    priceCents: 0,
    note: '',
    createdAt: nowMs,
    updatedAt: nowMs
  };
  const combined = [...baseLogs, virtualLog];
  const snap = computeCaffeineRealtimeSnapshot(combined, nowMs, settings);

  return {
    bedtimeMs: snap.bedtimeMs,
    bedtimeLabel: snap.bedtimeLabel,
    projectedBedtimeMg: snap.bedtimePredictedMg,
    exceedsSleepThreshold: snap.bedtimePredictedMg > settings.sleepThresholdMg,
    projectedSafeSleepAtMs: snap.safeSleepAtMs,
    projectedDailyMg: snap.todayIntakeMg,
    exceedsDailyLimit: snap.todayIntakeMg > settings.dailyLimitMg
  };
}

// ==================== SCI 周期饮品定量统计 ====================

export interface DrinkCategoryStatRow {
  category: DrinkCategory;
  label: string;
  shortLabel: string;
  count: number;
  caffeineMg: number;
  volumeMl: number;
  spendCents: number;
  sharePercent: number;
}

export interface DrinkPeriodSummary {
  rangeDays: number;
  totalCount: number;
  totalCaffeineMg: number;
  totalVolumeMl: number;
  totalSpendCents: number;
  dailyAvgCaffeineMg: number;
  /** 提神性价比：每 100mg 咖啡因的平均花费（分），无咖啡因支出时为 null */
  centsPer100MgCaffeine: number | null;
  rows: DrinkCategoryStatRow[];
}

export function computeDrinkPeriodSummary(
  logs: DrinkLog[],
  rangeDays: number,
  todayStr: string = getLocalDateString()
): DrinkPeriodSummary {
  const startDate = addDaysToDateString(todayStr, -(rangeDays - 1));
  const matched = logs.filter((l) => l.date >= startDate && l.date <= todayStr);

  const byCat = new Map<
    DrinkCategory,
    { count: number; caffeineMg: number; volumeMl: number; spendCents: number }
  >();

  let totalCount = 0;
  let totalCaffeineMg = 0;
  let totalVolumeMl = 0;
  let totalSpendCents = 0;
  let caffeinatedSpendCents = 0;

  for (const log of matched) {
    totalCount += 1;
    totalCaffeineMg += log.caffeineMg;
    totalVolumeMl += log.volumeMl;
    totalSpendCents += log.priceCents;
    if (log.caffeineMg > 0) {
      caffeinatedSpendCents += log.priceCents;
    }

    const cur = byCat.get(log.category) ?? { count: 0, caffeineMg: 0, volumeMl: 0, spendCents: 0 };
    cur.count += 1;
    cur.caffeineMg += log.caffeineMg;
    cur.volumeMl += log.volumeMl;
    cur.spendCents += log.priceCents;
    byCat.set(log.category, cur);
  }

  const rows: DrinkCategoryStatRow[] = Array.from(byCat.entries())
    .map(([category, v]) => ({
      category,
      label: DRINK_CATEGORY_META[category].label,
      shortLabel: DRINK_CATEGORY_META[category].shortLabel,
      count: v.count,
      caffeineMg: Math.round(v.caffeineMg),
      volumeMl: Math.round(v.volumeMl),
      spendCents: v.spendCents,
      sharePercent: totalCount > 0 ? Number(((v.count / totalCount) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.caffeineMg - a.caffeineMg || b.count - a.count);

  const centsPer100MgCaffeine =
    totalCaffeineMg > 0 && caffeinatedSpendCents > 0
      ? Math.round((caffeinatedSpendCents / totalCaffeineMg) * 100)
      : null;

  return {
    rangeDays,
    totalCount,
    totalCaffeineMg: Math.round(totalCaffeineMg),
    totalVolumeMl: Math.round(totalVolumeMl),
    totalSpendCents,
    dailyAvgCaffeineMg: rangeDays > 0 ? Math.round(totalCaffeineMg / rangeDays) : 0,
    centsPer100MgCaffeine,
    rows
  };
}

export interface DailyCaffeinePoint {
  date: string;
  label: string;
  caffeineMg: number;
  count: number;
  volumeMl: number;
}

/**
 * 计算近 N 天（如 14 天 / 30 天）每日咖啡因摄入柱状分布数据。
 */
export function computeDailyCaffeineTrend(
  logs: DrinkLog[],
  rangeDays: number,
  todayStr: string = getLocalDateString()
): DailyCaffeinePoint[] {
  const days = Math.max(1, Math.min(90, Math.round(rangeDays)));
  const startDate = addDaysToDateString(todayStr, -(days - 1));
  const map = new Map<string, { caffeineMg: number; count: number; volumeMl: number }>();

  for (let i = 0; i < days; i += 1) {
    const d = addDaysToDateString(startDate, i);
    map.set(d, { caffeineMg: 0, count: 0, volumeMl: 0 });
  }

  for (const log of logs) {
    const bucket = map.get(log.date);
    if (!bucket) continue;
    bucket.caffeineMg += log.caffeineMg;
    bucket.count += 1;
    bucket.volumeMl += log.volumeMl;
  }

  const points: DailyCaffeinePoint[] = [];
  for (let i = 0; i < days; i += 1) {
    const d = addDaysToDateString(startDate, i);
    const b = map.get(d)!;
    points.push({
      date: d,
      label: `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`,
      caffeineMg: Math.round(b.caffeineMg),
      count: b.count,
      volumeMl: Math.round(b.volumeMl)
    });
  }
  return points;
}

/**
 * 动态生成「常喝快点」4 个快捷预设：优先按用户历史饮用频次提取，不足用默认 featured 补齐。
 */
export function getFrequentQuickPresets(logs: DrinkLog[], limit = 4): DrinkPreset[] {
  const freq = new Map<string, { count: number; latest: number; sample: DrinkLog }>();
  for (const log of logs) {
    const key = log.name.trim();
    if (!key) continue;
    const cur = freq.get(key);
    if (!cur) {
      freq.set(key, { count: 1, latest: log.consumedAt, sample: log });
    } else {
      cur.count += 1;
      if (log.consumedAt > cur.latest) {
        cur.latest = log.consumedAt;
        cur.sample = log;
      }
    }
  }

  const fromHistory: DrinkPreset[] = Array.from(freq.values())
    .sort((a, b) => b.count - a.count || b.latest - a.latest)
    .slice(0, limit)
    .map(({ sample }, idx) => ({
      id: `freq_${idx}_${sample.name}`,
      name: sample.name,
      brand: sample.brand,
      category: sample.category,
      caffeineMg: sample.caffeineMg,
      volumeMl: sample.volumeMl,
      defaultPriceCents: sample.priceCents
    }));

  const usedNames = new Set(fromHistory.map((p) => p.name));
  const defaults = DRINK_PRESETS.filter((p) => p.featured && !usedNames.has(p.name));
  return [...fromHistory, ...defaults].slice(0, limit);
}

// ==================== CRUD 与记账联动 ====================

export interface CreateDrinkLogInput {
  name: string;
  brand?: string;
  category: DrinkCategory;
  date?: string;
  time?: string;
  caffeineMg: number;
  volumeMl: number;
  priceCents?: number;
  note?: string;
  /** 若为 true 且 priceCents > 0，自动在「吃喝玩乐 · 奶茶咖啡」下生成联动支出账单 */
  syncToLedger?: boolean;
  accountId?: string;
  /** 如果是从记账页顺手挂载，直接传入已创建的 transactionId */
  linkedTransactionId?: string;
  /** 如果是从速溶/浓缩液等消耗品打卡同步，记录来源消耗品 ID */
  linkedConsumableId?: string;
}

export async function createDrinkLog(
  input: CreateDrinkLogInput,
  targetDb: QingJiDB = db
): Promise<DrinkLog> {
  const name = input.name.trim();
  if (!name) {
    throw new Error('请输入饮品名称');
  }
  const now = Date.now();
  const date = input.date || getLocalDateString(new Date(now));
  const time = input.time || getLocalTimeString(new Date(now));
  const consumedAt = buildConsumedTimestamp(date, time);
  const priceCents = Math.max(0, Math.round(input.priceCents ?? 0));

  let linkedTransactionId = input.linkedTransactionId;
  if (!linkedTransactionId && input.syncToLedger && priceCents > 0) {
    const accounts = await targetDb.accounts.orderBy('sortOrder').toArray();
    const targetAccId =
      input.accountId || accounts.find((a) => !a.isArchived)?.id || 'acc_wechat';
    const tx = await createTransaction(
      {
        type: 'expense',
        amountCents: priceCents,
        categoryId: 'cat_s_fun_drink',
        accountId: targetAccId,
        date,
        time,
        merchant: normalizeMerchantName(input.brand || name),
        note: input.note?.trim() ? `${name} · ${input.note.trim()}` : name
      },
      targetDb
    );
    linkedTransactionId = tx.id;
  }

  const record: DrinkLog = {
    id: generateId('drk'),
    name,
    brand: input.brand?.trim() || undefined,
    category: input.category,
    date,
    time,
    consumedAt,
    caffeineMg: Math.max(0, Math.round(input.caffeineMg)),
    volumeMl: Math.max(0, Math.round(input.volumeMl)),
    priceCents,
    linkedTransactionId,
    linkedConsumableId: input.linkedConsumableId,
    note: input.note?.trim() ?? '',
    createdAt: now,
    updatedAt: now
  };

  await targetDb.drinkLogs.add(record);
  return record;
}

export interface UpdateDrinkLogInput {
  name?: string;
  brand?: string;
  category?: DrinkCategory;
  date?: string;
  time?: string;
  caffeineMg?: number;
  volumeMl?: number;
  priceCents?: number;
  note?: string;
}

export async function updateDrinkLog(
  id: string,
  patch: UpdateDrinkLogInput,
  targetDb: QingJiDB = db
): Promise<DrinkLog> {
  const existing = await targetDb.drinkLogs.get(id);
  if (!existing) {
    throw new Error('饮品记录不存在');
  }
  const date = patch.date ?? existing.date;
  const time = patch.time ?? existing.time;
  const updated: DrinkLog = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
    brand: patch.brand !== undefined ? patch.brand.trim() || undefined : existing.brand,
    category: patch.category ?? existing.category,
    date,
    time,
    consumedAt: buildConsumedTimestamp(date, time),
    caffeineMg: patch.caffeineMg !== undefined ? Math.max(0, Math.round(patch.caffeineMg)) : existing.caffeineMg,
    volumeMl: patch.volumeMl !== undefined ? Math.max(0, Math.round(patch.volumeMl)) : existing.volumeMl,
    priceCents: patch.priceCents !== undefined ? Math.max(0, Math.round(patch.priceCents)) : existing.priceCents,
    note: patch.note !== undefined ? patch.note.trim() : existing.note,
    updatedAt: Date.now()
  };
  await targetDb.drinkLogs.put(updated);
  return updated;
}

export async function deleteDrinkLog(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.drinkLogs.delete(id);
}

// ==================== 用户自定义饮品预设库 CRUD ====================

export interface SaveCustomDrinkPresetInput {
  id?: string;
  name: string;
  brand?: string;
  category: DrinkCategory;
  caffeineMg: number;
  volumeMl: number;
  defaultPriceCents?: number;
  note?: string;
}

export async function saveCustomDrinkPreset(
  input: SaveCustomDrinkPresetInput,
  targetDb: QingJiDB = db
): Promise<CustomDrinkPreset> {
  const name = input.name.trim();
  if (!name) throw new Error('请输入自定义饮品名称');

  const existingList = await getCustomDrinkPresets(targetDb);
  const now = Date.now();
  const normalized: CustomDrinkPreset = {
    id: input.id || generateId('cdrk'),
    name,
    brand: input.brand?.trim() || undefined,
    category: input.category,
    caffeineMg: Math.max(0, Math.round(input.caffeineMg)),
    volumeMl: Math.max(0, Math.round(input.volumeMl)),
    defaultPriceCents: Math.max(0, Math.round(input.defaultPriceCents ?? 0)),
    note: input.note?.trim() || undefined,
    createdAt: now
  };

  const matchIdx = existingList.findIndex((p) => (input.id ? p.id === input.id : p.name === name));
  let nextList: CustomDrinkPreset[];
  if (matchIdx >= 0) {
    const prev = existingList[matchIdx];
    normalized.id = prev.id;
    normalized.createdAt = prev.createdAt;
    nextList = existingList.map((p, idx) => (idx === matchIdx ? normalized : p));
  } else {
    nextList = [normalized, ...existingList];
  }

  await saveCustomDrinkPresets(nextList, targetDb);
  return normalized;
}

export async function deleteCustomDrinkPreset(
  id: string,
  targetDb: QingJiDB = db
): Promise<void> {
  const existingList = await getCustomDrinkPresets(targetDb);
  await saveCustomDrinkPresets(
    existingList.filter((p) => p.id !== id),
    targetDb
  );
}
