import {
  TOTAL_BUDGET_CATEGORY_ID,
  type Account,
  type Budget,
  type Category,
  type Debt,
  type LedgerEntry,
  type Transaction
} from '../types';
import { getDaysInMonth, getMonthPrefix, getYearPrefix } from '../utils/date';
import { computeAccountBalances } from './ledgerService';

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
