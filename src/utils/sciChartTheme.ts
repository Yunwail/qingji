/**
 * SCI 生物 / 医学顶刊绘图视觉规范（Nature / Cell / GraphPad Prism / R ggplot2::theme_classic）
 * - 色板：ggsci NPG (Nature Publishing Group) 经典 10 色系
 * - 坐标轴：纯 L 型实线（无上/右边框）、朝外短刻度、无冗余重网格、无失真平滑曲线
 * - 字体：Helvetica Neue / Arial 无衬线 + tabular-nums（符合 Nature/Cell 投稿图像规范）
 */

export const NPG_PALETTE_LIGHT = [
  '#E64B35', // Vermilion (朱砂红)
  '#4DBBD5', // Cyan (清冽青蓝)
  '#00A087', // Teal (实验松石绿)
  '#3C5488', // Navy (藏青靛蓝)
  '#F39B7F', // Salmon (珊瑚鲑粉)
  '#8491B4', // Slate Blue (灰蓝紫)
  '#91D1C2', // Mint (薄荷青灰)
  '#7E6148', // Brown (赭褐)
  '#B09C85', // Sand (亚麻暖灰)
  '#DC0000'  // Crimson (深赤红)
] as const;

export const NPG_PALETTE_DARK = [
  '#F06550', // Vermilion bright
  '#5AC8E0', // Cyan bright
  '#19B89D', // Teal bright
  '#6E88C4', // Navy lifted for dark bg
  '#F5AA92', // Salmon
  '#9CA8C9', // Slate Blue lifted
  '#9CD9CA', // Mint
  '#A68568', // Brown lifted
  '#C4B29D', // Sand
  '#F24444'  // Crimson lifted
] as const;

export const SCI_FONT_FAMILY =
  '"Helvetica Neue", Arial, "HarmonyOS Sans SC", "PingFang SC", -apple-system, sans-serif';

export function getNpgColor(index: number, isDark: boolean): string {
  const palette = isDark ? NPG_PALETTE_DARK : NPG_PALETTE_LIGHT;
  return palette[index % palette.length];
}

export function getSciSemanticColors(isDark: boolean) {
  return {
    expense: isDark ? '#F06550' : '#E64B35',     // NPG Vermilion
    expenseBorder: isDark ? '#FF9482' : '#9E2A1B',
    income: isDark ? '#19B89D' : '#00A087',      // NPG Teal
    incomeBorder: isDark ? '#5CE1CA' : '#006B5A',
    balance: isDark ? '#6E88C4' : '#3C5488',     // NPG Navy
    netWorth: isDark ? '#5AC8E0' : '#3C5488',    // NPG Navy / Cyan
    netWorthArea: isDark ? 'rgba(90, 200, 224, 0.14)' : 'rgba(77, 187, 213, 0.16)',
    axisLine: isDark ? '#CBD5E1' : '#1E293B',    // Prism classic crisp axis
    axisLabel: isDark ? '#CBD5E1' : '#334155',
    axisTitle: isDark ? '#94A3B8' : '#475569',
    splitLine: isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(15, 23, 42, 0.06)',
    meanLine: isDark ? '#94A3B8' : '#334155',
    cardBg: isDark ? '#151518' : '#FFFFFF',
    tooltipBg: isDark ? 'rgba(21, 21, 24, 0.96)' : 'rgba(255, 255, 255, 0.98)',
    tooltipBorder: isDark ? '#334155' : '#1E293B',
    tooltipText: isDark ? '#F1F5F9' : '#0F172A'
  };
}

/**
 * 构建 GraphPad Prism / ggplot2::theme_classic() 风格的基础坐标轴配置
 */
export function buildSciAxisBase(isDark: boolean) {
  const c = getSciSemanticColors(isDark);
  return {
    axisLine: { show: true, lineStyle: { color: c.axisLine, width: 1.2 } },
    axisTick: { show: true, length: 4, alignWithLabel: true, lineStyle: { color: c.axisLine, width: 1.1 } },
    axisLabel: {
      color: c.axisLabel,
      fontSize: 10,
      fontFamily: SCI_FONT_FAMILY,
      margin: 6
    }
  };
}

export function buildSciTooltipBase(isDark: boolean) {
  const c = getSciSemanticColors(isDark);
  return {
    confine: true,
    backgroundColor: c.tooltipBg,
    borderColor: c.tooltipBorder,
    borderWidth: 1,
    padding: [6, 10],
    textStyle: {
      color: c.tooltipText,
      fontSize: 11,
      fontFamily: SCI_FONT_FAMILY
    },
    extraCssText: 'border-radius: 4px; box-shadow: 0 2px 8px rgba(15, 23, 42, 0.12);'
  };
}

export interface DescriptiveStats {
  n: number;
  mean: number;
  sd: number;
  median: number;
  q1: number;
  q3: number;
  iqr: number;
  min: number;
  max: number;
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * 计算生物医学论文常用的描述性统计指标：n、Mean ± SD、Median (IQR)
 */
export function computeDescriptiveStats(values: number[]): DescriptiveStats {
  const n = values.length;
  if (n === 0) {
    return { n: 0, mean: 0, sd: 0, median: 0, q1: 0, q3: 0, iqr: 0, min: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const variance =
    n > 1
      ? sorted.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (n - 1)
      : 0;
  const sd = Math.sqrt(variance);
  const median = quantile(sorted, 0.5);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);

  return {
    n,
    mean,
    sd,
    median,
    q1,
    q3,
    iqr: q3 - q1,
    min: sorted[0],
    max: sorted[n - 1]
  };
}
