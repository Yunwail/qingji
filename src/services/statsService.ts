import {
  TOTAL_BUDGET_CATEGORY_ID,
  type Account,
  type Budget,
  type Category,
  type Debt,
  type LedgerEntry,
  type MerchantAliasRule,
  type MerchantGroup,
  type Transaction
} from '../types';
import { getDaysInMonth, getLocalDateString, getMonthPrefix, getYearPrefix, shiftMonth } from '../utils/date';
import { computeAccountBalances } from './ledgerService';
import { inferMerchantFromTransaction, inferMerchantGroup } from './merchantService';

/**
 * 单一收口：计算单笔交易对“日常净支出 & 预算”的贡献（单位：分）。
 * - expense: +amountCents
 * - refund: -amountCents（冲减对应分类支出）
 * - repay_out: +(interestCents ?? 0)（仅借入利息计支出，归还本金不计）
 * - 其余（transfer, lend, borrow, repay_in, adjustment, income）: 0
 */
export function getEffectiveExpenseCents(tx: Transaction): number {
  switch (tx.type) {
    case 'expense':
      return tx.amountCents;
    case 'refund':
      return -tx.amountCents;
    case 'repay_out':
      return tx.interestCents ?? 0;
    default:
      return 0;
  }
}

/**
 * 单一收口：计算单笔交易对“日常净收入”的贡献（单位：分）。
 * - income: +amountCents
 * - repay_in: +(interestCents ?? 0)（仅借出利息计收入，收回本金不计）
 * - 其余: 0
 */
export function getEffectiveIncomeCents(tx: Transaction): number {
  switch (tx.type) {
    case 'income':
      return tx.amountCents;
    case 'repay_in':
      return tx.interestCents ?? 0;
    default:
      return 0;
  }
}

export interface CategoryStatItem {
  categoryId: string;
  name: string;
  parentName?: string;
  icon: string;
  color: string;
  netCents: number;
  count: number;
  /** 仅针对正净额在正净额总和中的占比（0~100） */
  piePercent: number;
  /** 一级聚合模式下包含的子分类明细 */
  children?: CategoryStatItem[];
}

export interface PeriodSummary {
  netExpenseCents: number;
  netIncomeCents: number;
  balanceCents: number;
  expenseCategories: CategoryStatItem[];
  /** 仅净支出 > 0 的分类，供 ECharts 饼图安全渲染 */
  expensePieCategories: CategoryStatItem[];
  /** 按一级大类聚合的支出统计 */
  expenseParentCategories: CategoryStatItem[];
  expenseParentPieCategories: CategoryStatItem[];
  incomeCategories: CategoryStatItem[];
  incomePieCategories: CategoryStatItem[];
  /** 按一级大类聚合的收入统计 */
  incomeParentCategories: CategoryStatItem[];
  incomeParentPieCategories: CategoryStatItem[];
}

export function computePeriodSummary(
  transactions: Transaction[],
  categories: Category[]
): PeriodSummary {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const expAgg = new Map<string, { netCents: number; count: number }>();
  const incAgg = new Map<string, { netCents: number; count: number }>();

  let netExpenseCents = 0;
  let netIncomeCents = 0;

  for (const tx of transactions) {
    const expDelta = getEffectiveExpenseCents(tx);
    if (expDelta !== 0) {
      netExpenseCents += expDelta;
      const cid = tx.categoryId ?? 'cat_s_other_misc';
      const cur = expAgg.get(cid) ?? { netCents: 0, count: 0 };
      cur.netCents += expDelta;
      cur.count += 1;
      expAgg.set(cid, cur);
    }

    const incDelta = getEffectiveIncomeCents(tx);
    if (incDelta !== 0) {
      netIncomeCents += incDelta;
      const cid = tx.categoryId ?? 'cat_s_inc_other';
      const cur = incAgg.get(cid) ?? { netCents: 0, count: 0 };
      cur.netCents += incDelta;
      cur.count += 1;
      incAgg.set(cid, cur);
    }
  }

  const buildLeafList = (agg: Map<string, { netCents: number; count: number }>) => {
    const raw: CategoryStatItem[] = [];
    let positiveTotal = 0;
    for (const [categoryId, v] of agg.entries()) {
      const cat = catMap.get(categoryId);
      const parent = cat?.parentId ? catMap.get(cat.parentId) : undefined;
      if (v.netCents > 0) positiveTotal += v.netCents;
      raw.push({
        categoryId,
        name: cat?.name ?? '未分类',
        parentName: parent?.name,
        icon: cat?.icon ?? 'MoreHorizontal',
        color: cat?.color ?? '#64748b',
        netCents: v.netCents,
        count: v.count,
        piePercent: 0
      });
    }
    raw.sort((a, b) => b.netCents - a.netCents);
    for (const item of raw) {
      item.piePercent =
        item.netCents > 0 && positiveTotal > 0
          ? Number(((item.netCents / positiveTotal) * 100).toFixed(1))
          : 0;
    }
    return {
      all: raw,
      pie: raw.filter((item) => item.netCents > 0)
    };
  };

  const buildParentList = (leafAll: CategoryStatItem[]) => {
    const parentAgg = new Map<string, { netCents: number; count: number; children: CategoryStatItem[] }>();
    for (const leaf of leafAll) {
      const cat = catMap.get(leaf.categoryId);
      const pid = cat?.parentId ?? leaf.categoryId;
      const cur = parentAgg.get(pid) ?? { netCents: 0, count: 0, children: [] };
      cur.netCents += leaf.netCents;
      cur.count += leaf.count;
      cur.children.push(leaf);
      parentAgg.set(pid, cur);
    }
    const raw: CategoryStatItem[] = [];
    let positiveTotal = 0;
    for (const [pid, v] of parentAgg.entries()) {
      const pCat = catMap.get(pid);
      if (v.netCents > 0) positiveTotal += v.netCents;
      v.children.sort((a, b) => b.netCents - a.netCents);
      raw.push({
        categoryId: pid,
        name: pCat?.name ?? '未分类',
        icon: pCat?.icon ?? 'MoreHorizontal',
        color: pCat?.color ?? '#64748b',
        netCents: v.netCents,
        count: v.count,
        piePercent: 0,
        children: v.children
      });
    }
    raw.sort((a, b) => b.netCents - a.netCents);
    for (const item of raw) {
      item.piePercent =
        item.netCents > 0 && positiveTotal > 0
          ? Number(((item.netCents / positiveTotal) * 100).toFixed(1))
          : 0;
    }
    return {
      all: raw,
      pie: raw.filter((item) => item.netCents > 0)
    };
  };

  const expList = buildLeafList(expAgg);
  const expParentList = buildParentList(expList.all);
  const incList = buildLeafList(incAgg);
  const incParentList = buildParentList(incList.all);

  return {
    netExpenseCents,
    netIncomeCents,
    balanceCents: netIncomeCents - netExpenseCents,
    expenseCategories: expList.all,
    expensePieCategories: expList.pie,
    expenseParentCategories: expParentList.all,
    expenseParentPieCategories: expParentList.pie,
    incomeCategories: incList.all,
    incomePieCategories: incList.pie,
    incomeParentCategories: incParentList.all,
    incomeParentPieCategories: incParentList.pie
  };
}

export interface TrendPoint {
  label: string;
  key: string;
  expenseCents: number;
  incomeCents: number;
}

export function computeMonthlyDailyTrend(monthStr: string, transactions: Transaction[]): TrendPoint[] {
  const days = getDaysInMonth(monthStr);
  const buckets = new Map<string, { expenseCents: number; incomeCents: number }>();
  for (let d = 1; d <= days; d += 1) {
    const key = `${monthStr}-${String(d).padStart(2, '0')}`;
    buckets.set(key, { expenseCents: 0, incomeCents: 0 });
  }

  for (const tx of transactions) {
    if (getMonthPrefix(tx.date) !== monthStr) continue;
    const bucket = buckets.get(tx.date);
    if (!bucket) continue;
    bucket.expenseCents += getEffectiveExpenseCents(tx);
    bucket.incomeCents += getEffectiveIncomeCents(tx);
  }

  const result: TrendPoint[] = [];
  for (let d = 1; d <= days; d += 1) {
    const key = `${monthStr}-${String(d).padStart(2, '0')}`;
    const b = buckets.get(key)!;
    result.push({
      label: `${d}日`,
      key,
      expenseCents: b.expenseCents,
      incomeCents: b.incomeCents
    });
  }
  return result;
}

export function computeYearlyMonthlyTrend(yearStr: string, transactions: Transaction[]): TrendPoint[] {
  const buckets = new Map<string, { expenseCents: number; incomeCents: number }>();
  for (let m = 1; m <= 12; m += 1) {
    const key = `${yearStr}-${String(m).padStart(2, '0')}`;
    buckets.set(key, { expenseCents: 0, incomeCents: 0 });
  }

  for (const tx of transactions) {
    if (getYearPrefix(tx.date) !== yearStr) continue;
    const mKey = getMonthPrefix(tx.date);
    const bucket = buckets.get(mKey);
    if (!bucket) continue;
    bucket.expenseCents += getEffectiveExpenseCents(tx);
    bucket.incomeCents += getEffectiveIncomeCents(tx);
  }

  const result: TrendPoint[] = [];
  for (let m = 1; m <= 12; m += 1) {
    const key = `${yearStr}-${String(m).padStart(2, '0')}`;
    const b = buckets.get(key)!;
    result.push({
      label: `${m}月`,
      key,
      expenseCents: b.expenseCents,
      incomeCents: b.incomeCents
    });
  }
  return result;
}

export interface BudgetProgressItem {
  categoryId: string;
  name: string;
  icon?: string;
  color?: string;
  budgetCents: number;
  spentCents: number;
  remainingCents: number;
  /** 实际百分比，可能 < 0（跨月净退款）或 > 100 */
  rawPercent: number;
  /** 供 UI 进度条安全渲染的宽度百分比 0~100 */
  barPercent: number;
  status: 'normal' | 'warning' | 'exceeded';
  isMonthOverride: boolean;
}

export function resolveEffectiveBudgets(monthStr: string, budgets: Budget[]): Map<string, { amountCents: number; isMonthOverride: boolean }> {
  const result = new Map<string, { amountCents: number; isMonthOverride: boolean }>();
  for (const b of budgets) {
    if (b.month === 'default' && b.amountCents > 0) {
      result.set(b.categoryId, { amountCents: b.amountCents, isMonthOverride: false });
    }
  }
  for (const b of budgets) {
    if (b.month === monthStr) {
      if (b.amountCents > 0) {
        result.set(b.categoryId, { amountCents: b.amountCents, isMonthOverride: true });
      } else {
        result.delete(b.categoryId);
      }
    }
  }
  return result;
}

export function computeBudgetProgress(
  monthStr: string,
  transactions: Transaction[],
  budgets: Budget[],
  categories: Category[]
): { total: BudgetProgressItem | null; categories: BudgetProgressItem[] } {
  const monthTxs = transactions.filter((tx) => getMonthPrefix(tx.date) === monthStr);
  const summary = computePeriodSummary(monthTxs, categories);
  const effective = resolveEffectiveBudgets(monthStr, budgets);
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const spentByLeaf = new Map(summary.expenseCategories.map((c) => [c.categoryId, c.netCents]));
  const spentByParent = new Map(summary.expenseParentCategories.map((c) => [c.categoryId, c.netCents]));

  const makeItem = (
    categoryId: string,
    name: string,
    budgetCents: number,
    spentCents: number,
    isMonthOverride: boolean,
    icon?: string,
    color?: string
  ): BudgetProgressItem => {
    const rawPercent = budgetCents > 0 ? Math.round((spentCents / budgetCents) * 100) : 0;
    const barPercent = Math.max(0, Math.min(100, rawPercent));
    const status: BudgetProgressItem['status'] =
      spentCents > budgetCents ? 'exceeded' : rawPercent >= 80 ? 'warning' : 'normal';
    return {
      categoryId,
      name,
      icon,
      color,
      budgetCents,
      spentCents,
      remainingCents: budgetCents - spentCents,
      rawPercent,
      barPercent,
      status,
      isMonthOverride
    };
  };

  const totalSpec = effective.get(TOTAL_BUDGET_CATEGORY_ID);
  const total = totalSpec
    ? makeItem(
        TOTAL_BUDGET_CATEGORY_ID,
        '本月总预算',
        totalSpec.amountCents,
        summary.netExpenseCents,
        totalSpec.isMonthOverride
      )
    : null;

  const catItems: BudgetProgressItem[] = [];
  for (const [cid, spec] of effective.entries()) {
    if (cid === TOTAL_BUDGET_CATEGORY_ID) continue;
    const cat = catMap.get(cid);
    // 若预算绑定的是一级分类，自动汇总该一级分类下所有二级分类的净支出！
    const isParentCategory = Boolean(cat && !cat.parentId);
    const spent = isParentCategory ? (spentByParent.get(cid) ?? 0) : (spentByLeaf.get(cid) ?? 0);
    const parentName = cat?.parentId ? catMap.get(cat.parentId)?.name : undefined;
    const displayName = cat ? (parentName ? `${parentName} · ${cat.name}` : `${cat.name}（整类）`) : '已删除分类';
    catItems.push(
      makeItem(
        cid,
        displayName,
        spec.amountCents,
        spent,
        spec.isMonthOverride,
        cat?.icon,
        cat?.color
      )
    );
  }
  catItems.sort((a, b) => b.rawPercent - a.rawPercent);

  return { total, categories: catItems };
}

export interface NetWorthSummary {
  totalAssetsCents: number;
  totalLiabilitiesCents: number;
  netWorthCents: number;
  receivableCents: number;
  payableCents: number;
  accountBalances: Map<string, number>;
}

/**
 * 统一资产看板计算：严格恒满足 netWorthCents === totalAssetsCents - totalLiabilitiesCents。
 * 无论储蓄卡透支为负，还是信用卡溢缴款为正，均按实际符号精确归入资产或负债。
 */
export function computeNetWorthSummary(
  accounts: Account[],
  ledgerEntries: LedgerEntry[],
  debts: Debt[],
  includeDebtsInNetWorth: boolean
): NetWorthSummary {
  const accountBalances = computeAccountBalances(accounts, ledgerEntries);

  let totalAssetsCents = 0;
  let totalLiabilitiesCents = 0;

  for (const acc of accounts) {
    if (!acc.includeInNetWorth) continue;
    const bal = accountBalances.get(acc.id) ?? acc.initialBalanceCents;
    if (bal >= 0) {
      totalAssetsCents += bal;
    } else {
      totalLiabilitiesCents += Math.abs(bal);
    }
  }

  let receivableCents = 0;
  let payableCents = 0;
  for (const d of debts) {
    if (d.status !== 'active') continue;
    const remaining = Math.max(0, d.principalCents - d.settledPrincipalCents);
    if (d.direction === 'lend') {
      receivableCents += remaining;
    } else {
      payableCents += remaining;
    }
  }

  if (includeDebtsInNetWorth) {
    totalAssetsCents += receivableCents;
    totalLiabilitiesCents += payableCents;
  }

  return {
    totalAssetsCents,
    totalLiabilitiesCents,
    netWorthCents: totalAssetsCents - totalLiabilitiesCents,
    receivableCents,
    payableCents,
    accountBalances
  };
}

// ==================== 月度消费日历 & 零消费日打卡 ====================

export interface CalendarDayCell {
  date: string;
  day: number;
  expenseCents: number;
  incomeCents: number;
  txCount: number;
  isToday: boolean;
  isFuture: boolean;
  isZeroSpend: boolean;
  /** 0: 无消费/零消费; 1~4: 由浅入深的消费热力等级 */
  heatLevel: 0 | 1 | 2 | 3 | 4;
}

export interface MonthlyCalendarStats {
  month: string;
  /** 周一开始的日历头部空格数量 (0=周一 .. 6=周日) */
  leadingEmptyCells: number;
  days: CalendarDayCell[];
  elapsedDays: number;
  zeroSpendDays: number;
  /** 低消费省钱日（单日净支出 <= 30元，更贴合校园食堂日常） */
  frugalDays: number;
  totalExpenseCents: number;
  dailyAvgExpenseCents: number;
  maxExpenseDay: { date: string; day: number; amountCents: number } | null;
}

export function computeMonthlyCalendarStats(
  monthStr: string,
  transactions: Transaction[],
  todayStr: string = getLocalDateString()
): MonthlyCalendarStats {
  const totalDays = getDaysInMonth(monthStr);
  const year = Number(monthStr.slice(0, 4));
  const monthIdx = Number(monthStr.slice(5, 7)) - 1;
  const firstWeekdayJs = new Date(year, monthIdx, 1).getDay(); // 0=Sun..6=Sat
  const leadingEmptyCells = (firstWeekdayJs + 6) % 7; // 0=Mon..6=Sun

  const buckets = new Map<string, { expenseCents: number; incomeCents: number; txCount: number }>();
  for (let d = 1; d <= totalDays; d += 1) {
    const key = `${monthStr}-${String(d).padStart(2, '0')}`;
    buckets.set(key, { expenseCents: 0, incomeCents: 0, txCount: 0 });
  }

  for (const tx of transactions) {
    if (getMonthPrefix(tx.date) !== monthStr) continue;
    const b = buckets.get(tx.date);
    if (!b) continue;
    b.expenseCents += getEffectiveExpenseCents(tx);
    b.incomeCents += getEffectiveIncomeCents(tx);
    b.txCount += 1;
  }

  // 收集正向支出用于平滑热力分档
  const positiveExpenses: number[] = [];
  for (const b of buckets.values()) {
    if (b.expenseCents > 0) positiveExpenses.push(b.expenseCents);
  }
  positiveExpenses.sort((a, b) => a - b);
  const q25 = positiveExpenses[Math.floor(positiveExpenses.length * 0.25)] ?? 0;
  const q50 = positiveExpenses[Math.floor(positiveExpenses.length * 0.5)] ?? 0;
  const q80 = positiveExpenses[Math.floor(positiveExpenses.length * 0.8)] ?? 0;

  const days: CalendarDayCell[] = [];
  let elapsedDays = 0;
  let zeroSpendDays = 0;
  let frugalDays = 0;
  let totalExpenseCents = 0;
  let maxExpenseDay: { date: string; day: number; amountCents: number } | null = null;

  for (let d = 1; d <= totalDays; d += 1) {
    const date = `${monthStr}-${String(d).padStart(2, '0')}`;
    const b = buckets.get(date)!;
    const isFuture = date > todayStr;
    const isToday = date === todayStr;
    const isZeroSpend = !isFuture && b.expenseCents <= 0;

    if (!isFuture) {
      elapsedDays += 1;
      if (isZeroSpend) zeroSpendDays += 1;
      if (b.expenseCents <= 3000) frugalDays += 1;
    }
    totalExpenseCents += b.expenseCents;

    if (b.expenseCents > 0 && (!maxExpenseDay || b.expenseCents > maxExpenseDay.amountCents)) {
      maxExpenseDay = { date, day: d, amountCents: b.expenseCents };
    }

    let heatLevel: 0 | 1 | 2 | 3 | 4 = 0;
    if (b.expenseCents > 0) {
      if (b.expenseCents >= q80 && q80 > 0) heatLevel = 4;
      else if (b.expenseCents >= q50 && q50 > 0) heatLevel = 3;
      else if (b.expenseCents >= q25 && q25 > 0) heatLevel = 2;
      else heatLevel = 1;
    }

    days.push({
      date,
      day: d,
      expenseCents: b.expenseCents,
      incomeCents: b.incomeCents,
      txCount: b.txCount,
      isToday,
      isFuture,
      isZeroSpend,
      heatLevel
    });
  }

  const dailyAvgExpenseCents = elapsedDays > 0 ? Math.round(Math.max(0, totalExpenseCents) / elapsedDays) : 0;

  return {
    month: monthStr,
    leadingEmptyCells,
    days,
    elapsedDays,
    zeroSpendDays,
    frugalDays,
    totalExpenseCents,
    dailyAvgExpenseCents,
    maxExpenseDay
  };
}

// ==================== 多月收支对比、储蓄率 & 净资产趋势 ====================

export interface MultiMonthPoint {
  month: string;
  label: string;
  expenseCents: number;
  incomeCents: number;
  balanceCents: number;
  /** 储蓄率 = 结余 / 收入 * 100（无收入时为 null） */
  savingsRatePercent: number | null;
}

export interface MultiMonthComparison {
  points: MultiMonthPoint[];
  avgExpenseCents: number;
  avgIncomeCents: number;
  totalBalanceCents: number;
  overallSavingsRatePercent: number | null;
}

export function computeMultiMonthComparison(
  endMonth: string,
  monthCount: number,
  transactions: Transaction[]
): MultiMonthComparison {
  const count = Math.max(1, Math.min(24, Math.round(monthCount)));
  const months: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    months.push(shiftMonth(endMonth, -i));
  }
  const monthSet = new Set(months);
  const buckets = new Map<string, { expenseCents: number; incomeCents: number }>();
  for (const m of months) {
    buckets.set(m, { expenseCents: 0, incomeCents: 0 });
  }

  for (const tx of transactions) {
    const m = getMonthPrefix(tx.date);
    if (!monthSet.has(m)) continue;
    const b = buckets.get(m)!;
    b.expenseCents += getEffectiveExpenseCents(tx);
    b.incomeCents += getEffectiveIncomeCents(tx);
  }

  const spansYears = months[0].slice(0, 4) !== months[months.length - 1].slice(0, 4);
  let totalExp = 0;
  let totalInc = 0;

  const points: MultiMonthPoint[] = months.map((m, idx) => {
    const b = buckets.get(m)!;
    const balanceCents = b.incomeCents - b.expenseCents;
    const savingsRatePercent =
      b.incomeCents > 0 ? Math.round((balanceCents / b.incomeCents) * 100) : null;
    totalExp += b.expenseCents;
    totalInc += b.incomeCents;
    const monthNum = Number(m.slice(5, 7));
    const showYear = spansYears && (idx === 0 || monthNum === 1);
    return {
      month: m,
      label: showYear ? `${m.slice(2, 4)}/${monthNum}月` : `${monthNum}月`,
      expenseCents: b.expenseCents,
      incomeCents: b.incomeCents,
      balanceCents,
      savingsRatePercent
    };
  });

  const totalBalanceCents = totalInc - totalExp;
  const overallSavingsRatePercent =
    totalInc > 0 ? Math.round((totalBalanceCents / totalInc) * 100) : null;

  return {
    points,
    avgExpenseCents: Math.round(totalExp / count),
    avgIncomeCents: Math.round(totalInc / count),
    totalBalanceCents,
    overallSavingsRatePercent
  };
}

export interface NetWorthTrendPoint {
  month: string;
  label: string;
  netWorthCents: number;
  assetsCents: number;
  liabilitiesCents: number;
}

export interface NetWorthTrendResult {
  points: NetWorthTrendPoint[];
  deltaCents: number;
  latestNetWorthCents: number;
}

/**
 * 基于真实资金流水（LedgerEntry）按月回溯计算各月末账户净资产变化曲线。
 */
export function computeNetWorthTrend(
  endMonth: string,
  monthCount: number,
  accounts: Account[],
  ledgerEntries: LedgerEntry[]
): NetWorthTrendResult {
  const count = Math.max(1, Math.min(24, Math.round(monthCount)));
  const months: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    months.push(shiftMonth(endMonth, -i));
  }

  const includedAccounts = accounts.filter((a) => a.includeInNetWorth);
  const includedIds = new Set(includedAccounts.map((a) => a.id));
  const spansYears = months[0].slice(0, 4) !== months[months.length - 1].slice(0, 4);

  const points: NetWorthTrendPoint[] = months.map((m, idx) => {
    const cutoff = `${m}-31`;
    const balances = new Map<string, number>();
    for (const acc of includedAccounts) {
      balances.set(acc.id, acc.initialBalanceCents);
    }
    for (const entry of ledgerEntries) {
      if (!includedIds.has(entry.accountId)) continue;
      if (entry.date > cutoff) continue;
      balances.set(entry.accountId, (balances.get(entry.accountId) ?? 0) + entry.deltaCents);
    }

    let assetsCents = 0;
    let liabilitiesCents = 0;
    for (const bal of balances.values()) {
      if (bal >= 0) assetsCents += bal;
      else liabilitiesCents += Math.abs(bal);
    }
    const monthNum = Number(m.slice(5, 7));
    const showYear = spansYears && (idx === 0 || monthNum === 1);
    return {
      month: m,
      label: showYear ? `${m.slice(2, 4)}/${monthNum}月` : `${monthNum}月`,
      netWorthCents: assetsCents - liabilitiesCents,
      assetsCents,
      liabilitiesCents
    };
  });

  const first = points[0]?.netWorthCents ?? 0;
  const latest = points[points.length - 1]?.netWorthCents ?? 0;

  return {
    points,
    deltaCents: latest - first,
    latestNetWorthCents: latest
  };
}

// ==================== 专项事件 #标签 汇总 ====================

export interface TagStatItem {
  tag: string;
  netExpenseCents: number;
  netIncomeCents: number;
  count: number;
  firstDate: string;
  lastDate: string;
}

export function computeTagSummaries(transactions: Transaction[]): TagStatItem[] {
  const map = new Map<string, TagStatItem>();

  for (const tx of transactions) {
    if (!tx.tags || tx.tags.length === 0) continue;
    const exp = getEffectiveExpenseCents(tx);
    const inc = getEffectiveIncomeCents(tx);

    for (const rawTag of tx.tags) {
      const tag = rawTag.trim();
      if (!tag) continue;
      const cur = map.get(tag);
      if (!cur) {
        map.set(tag, {
          tag,
          netExpenseCents: exp,
          netIncomeCents: inc,
          count: 1,
          firstDate: tx.date,
          lastDate: tx.date
        });
      } else {
        cur.netExpenseCents += exp;
        cur.netIncomeCents += inc;
        cur.count += 1;
        if (tx.date < cur.firstDate) cur.firstDate = tx.date;
        if (tx.date > cur.lastDate) cur.lastDate = tx.date;
      }
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => Math.abs(b.netExpenseCents) - Math.abs(a.netExpenseCents) || b.count - a.count
  );
}

// ==================== 商户 / 品牌 / 小店 / 食堂 / 软件游戏 消费统计 ====================

export interface MerchantSummaryItem {
  merchant: string;
  group: MerchantGroup;
  netExpenseCents: number;
  count: number;
  avgCents: number;
  sharePercent: number;
  latestDate: string;
  txIds: string[];
}

export function computeMerchantSummaries(
  transactions: Transaction[],
  categories: Category[],
  accounts: Account[],
  customRules?: MerchantAliasRule[]
): MerchantSummaryItem[] {
  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const lookup = { categoryMap, accountMap };

  const agg = new Map<
    string,
    {
      netExpenseCents: number;
      expenseCount: number;
      totalCount: number;
      latestDate: string;
      txIds: string[];
      catFreq: Map<string, number>;
    }
  >();

  for (const tx of transactions) {
    if (tx.type !== 'expense' && tx.type !== 'refund') continue;
    const eff = getEffectiveExpenseCents(tx);
    if (eff === 0) continue;

    const merchant = inferMerchantFromTransaction(tx, categories, accounts, customRules, lookup);
    if (!merchant) continue;

    let cur = agg.get(merchant);
    if (!cur) {
      cur = {
        netExpenseCents: 0,
        expenseCount: 0,
        totalCount: 0,
        latestDate: tx.date,
        txIds: [],
        catFreq: new Map()
      };
      agg.set(merchant, cur);
    }

    cur.netExpenseCents += eff;
    cur.totalCount += 1;
    if (tx.type === 'expense') cur.expenseCount += 1;
    if (tx.date > cur.latestDate) cur.latestDate = tx.date;
    cur.txIds.push(tx.id);
    if (tx.categoryId) {
      cur.catFreq.set(tx.categoryId, (cur.catFreq.get(tx.categoryId) ?? 0) + 1);
    }
  }

  let positiveTotal = 0;
  const rows: MerchantSummaryItem[] = [];

  for (const [merchant, v] of agg.entries()) {
    if (v.netExpenseCents <= 0) continue;
    positiveTotal += v.netExpenseCents;

    let primaryCategoryId: string | undefined;
    let bestCatCount = 0;
    for (const [cid, cnt] of v.catFreq.entries()) {
      if (cnt > bestCatCount) {
        bestCatCount = cnt;
        primaryCategoryId = cid;
      }
    }

    const effectiveCount = Math.max(1, v.expenseCount || v.totalCount);
    rows.push({
      merchant,
      group: inferMerchantGroup(merchant, primaryCategoryId, customRules),
      netExpenseCents: v.netExpenseCents,
      count: v.totalCount,
      avgCents: Math.round(v.netExpenseCents / effectiveCount),
      sharePercent: 0,
      latestDate: v.latestDate,
      txIds: v.txIds
    });
  }

  rows.sort((a, b) => b.netExpenseCents - a.netExpenseCents || b.count - a.count);

  for (const row of rows) {
    row.sharePercent =
      positiveTotal > 0 ? Number(((row.netExpenseCents / positiveTotal) * 100).toFixed(1)) : 0;
  }

  return rows;
}
