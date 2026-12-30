import type {
  Account,
  AIConfig,
  Budget,
  Category,
  ConsumableItem,
  Debt,
  DrinkLog,
  FixedExpensePlan,
  GearItem,
  MerchantAliasRule,
  SleepRecord,
  Transaction,
  WishlistItem
} from '../types';
import { formatMoney } from '../utils/money';
import { formatMonthLabel, getMonthPrefix, getYearPrefix, shiftMonth } from '../utils/date';
import {
  computeBudgetProgress,
  computeMerchantSummaries,
  computePeriodSummary,
  getEffectiveExpenseCents
} from './statsService';
import { MERCHANT_GROUP_META } from './merchantService';
import { formatCategoryDisplayName } from './catalogService';
import { getReimburseStage, isPendingReimbursement } from './reimburseService';
import { computeFixedPlanSummary, CYCLE_LABELS } from './fixedPlanService';
import { computeConsumableMetrics } from './consumableService';
import { computeGearMetrics, computeGearOverview, GEAR_STATUS_LABELS } from './gearService';
import { computeDrinkPeriodSummary } from './drinkService';
import { computeWishlistOverview } from './wishlistService';
import { computePersonalHrBaseline, formatSleepDuration } from './sleepService';
import { computeHealthSupplementsOverview, computeSupplementItemStats } from './supplementService';
import {
  buildCaffeineSleepPairs,
  estimatePersonalToleranceLine,
  formatPValueText
} from './toleranceService';

export interface AnalysisChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface FinancialSnapshotInput {
  scope: 'month' | 'year';
  month: string;
  transactions: Transaction[];
  categories: Category[];
  accounts?: Account[];
  merchantAliasRules?: MerchantAliasRule[];
  budgets: Budget[];
  debts: Debt[];
  fixedPlans?: FixedExpensePlan[];
  consumables?: ConsumableItem[];
  gearItems?: GearItem[];
  drinkLogs?: DrinkLog[];
  wishlistItems?: WishlistItem[];
  sleepRecords?: SleepRecord[];
  caffeineHalfLifeHours?: number;
  caffeineSleepThresholdMg?: number;
}

export function buildFinancialContextSummary(input: FinancialSnapshotInput): {
  periodLabel: string;
  contextText: string;
  metrics: {
    netExpenseCents: number;
    netIncomeCents: number;
    balanceCents: number;
    prevExpenseCents: number;
    pendingReimburseCents: number;
    pendingReimburseCount: number;
    receivableCents: number;
    payableCents: number;
  };
} {
  const { scope, month, transactions, categories, budgets, debts } = input;
  const yearStr = month.slice(0, 4);
  const periodLabel = scope === 'month' ? formatMonthLabel(month) : `${yearStr}年`;
  const prevKey = scope === 'month' ? shiftMonth(month, -1) : String(Number(yearStr) - 1);

  const periodTxs = transactions.filter((tx) =>
    scope === 'month' ? getMonthPrefix(tx.date) === month : getYearPrefix(tx.date) === yearStr
  );
  const prevTxs = transactions.filter((tx) =>
    scope === 'month' ? getMonthPrefix(tx.date) === prevKey : getYearPrefix(tx.date) === prevKey
  );

  const curSummary = computePeriodSummary(periodTxs, categories);
  const prevSummary = computePeriodSummary(prevTxs, categories);
  const budgetProg = computeBudgetProgress(month, transactions, budgets, categories);
  const catMap = new Map(categories.map((c) => [c.id, c]));

  const pendingReimburseList = transactions.filter(isPendingReimbursement);
  const pendingReimburseCents = pendingReimburseList.reduce((s, t) => s + t.amountCents, 0);
  const reimburseStageCounts = {
    unbilled: pendingReimburseList.filter((t) => getReimburseStage(t) === 'unbilled').length,
    waiting: pendingReimburseList.filter((t) => getReimburseStage(t) === 'waiting_invoice').length,
    submitted: pendingReimburseList.filter((t) => getReimburseStage(t) === 'submitted').length
  };
  const drink30 = computeDrinkPeriodSummary(input.drinkLogs ?? [], 30);
  const wishOverview = computeWishlistOverview(input.wishlistItems ?? []);
  const sleepRecords = input.sleepRecords ?? [];
  const halfLife = input.caffeineHalfLifeHours ?? 5.0;
  const thresholdMg = input.caffeineSleepThresholdMg ?? 50;
  const sleepPairs = buildCaffeineSleepPairs(sleepRecords, input.drinkLogs ?? [], halfLife);
  const toleranceEst = estimatePersonalToleranceLine({
    allSleepRecords: sleepRecords,
    pairs: sleepPairs,
    currentThresholdMg: thresholdMg
  });
  const hrBaseline = computePersonalHrBaseline(sleepRecords);
  const recent14Sleep = [...sleepRecords].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 14);
  const sleepSummaryText = (() => {
    if (recent14Sleep.length === 0) return '';
    const avgMin = Math.round(recent14Sleep.reduce((s, r) => s + r.totalSleepMinutes, 0) / recent14Sleep.length);
    const avgDeep = Math.round(recent14Sleep.reduce((s, r) => s + r.deepPct, 0) / recent14Sleep.length);
    const avgAwake = (recent14Sleep.reduce((s, r) => s + r.awakeCount, 0) / recent14Sleep.length).toFixed(1);
    const curveCounts = recent14Sleep.reduce(
      (acc, r) => {
        if (r.hrCurveType) acc[r.hrCurveType] = (acc[r.hrCurveType] ?? 0) + 1;
        return acc;
      },
      {} as Record<string, number>
    );
    const curveDesc = [
      curveCounts.hammock ? `吊床型${curveCounts.hammock}晚` : '',
      curveCounts.downward_slope ? `缓降斜坡${curveCounts.downward_slope}晚` : '',
      curveCounts.early_dip ? `早谷反弹${curveCounts.early_dip}晚` : '',
      curveCounts.elevated ? `高位平台${curveCounts.elevated}晚` : '',
      curveCounts.fragmented ? `锯齿波动${curveCounts.fragmented}晚` : ''
    ]
      .filter(Boolean)
      .join('、');
    const domStr = toleranceEst.dominantSignal
      ? `；最敏感指标「${toleranceEst.dominantSignal.label}」(r=${toleranceEst.dominantSignal.r > 0 ? '+' : ''}${toleranceEst.dominantSignal.r.toFixed(2)}, ${formatPValueText(toleranceEst.dominantSignal.pValue)})`
      : '';
    return `共 ${sleepRecords.length} 晚（近14晚均时长 ${formatSleepDuration(avgMin)}，均深睡 ${avgDeep}%，均清醒 ${avgAwake} 次${hrBaseline.baselineMinHr !== null ? `，静息最低心率基线 ${hrBaseline.baselineMinHr} bpm` : ''}${curveDesc ? `，心率恢复型：${curveDesc}` : ''}）；个人咖啡因耐受估算 C_tol ≈ ${toleranceEst.estimatedToleranceMg}mg（${toleranceEst.phenotypeLabel}，干净样本 n=${toleranceEst.cleanN}${domStr}）`;
  })();

  let receivableCents = 0;
  let payableCents = 0;
  for (const d of debts) {
    if (d.status !== 'active') continue;
    const rem = Math.max(0, d.principalCents - d.settledPrincipalCents);
    if (d.direction === 'lend') receivableCents += rem;
    else payableCents += rem;
  }

  const topExpenses = periodTxs
    .filter((t) => getEffectiveExpenseCents(t) > 0)
    .sort((a, b) => getEffectiveExpenseCents(b) - getEffectiveExpenseCents(a))
    .slice(0, 12)
    .map(
      (t) =>
        `  - ${t.date} ${formatMoney(getEffectiveExpenseCents(t))} [${formatCategoryDisplayName(t.categoryId, catMap)}] ${t.note || ''}`
    );

  const parentBreakdown = curSummary.expenseParentCategories.map((p) => {
    const subStr = (p.children ?? [])
      .slice(0, 5)
      .map((c) => `${c.name}${formatMoney(c.netCents)}`)
      .join('、');
    return `  - ${p.name}: ${formatMoney(p.netCents)} (${p.piePercent}%, ${p.count}笔)${subStr ? ` [含: ${subStr}]` : ''}`;
  });

  const incomeBreakdown = curSummary.incomeParentCategories.map(
    (p) => `  - ${p.name}: ${formatMoney(p.netCents)} (${p.count}笔)`
  );

  const budgetLines: string[] = [];
  if (budgetProg.total) {
    budgetLines.push(
      `  - 总预算: ${formatMoney(budgetProg.total.budgetCents)}，已用 ${formatMoney(budgetProg.total.spentCents)} (${budgetProg.total.rawPercent}%)`
    );
  }
  for (const cb of budgetProg.categories.slice(0, 8)) {
    budgetLines.push(`  - ${cb.name}: 预算 ${formatMoney(cb.budgetCents)}，已用 ${formatMoney(cb.spentCents)} (${cb.rawPercent}%)`);
  }

  const fixedPlans = input.fixedPlans ?? [];
  const fixedSummary = computeFixedPlanSummary(fixedPlans);
  const fixedPlanLines = fixedPlans
    .filter((p) => p.isActive)
    .map((p) => `  - ${p.name}: ${formatMoney(p.amountCents)}/${CYCLE_LABELS[p.cycle]}`);

  const consumables = input.consumables ?? [];
  const syncedSupplements = consumables.filter((c) => c.syncToHealth);
  const supplementSummaryText = (() => {
    if (syncedSupplements.length === 0) return '';
    const ov = computeHealthSupplementsOverview(syncedSupplements);
    const activeLines = syncedSupplements
      .filter((c) => c.status === 'in_use')
      .slice(0, 8)
      .map((c) => {
        const st = computeSupplementItemStats(c);
        return `${c.name}(${
          st.adherencePct !== null ? `30天依从率${st.adherencePct}%` : `按需近30天${st.dosesInRange}次`
        }${st.remainingDaysByPlan !== null ? `,剩约${st.remainingDaysByPlan}天` : ''})`;
      });
    return `每日计划 ${ov.dailyTotalCount} 项（今日已完成 ${ov.dailyCompletedToday}/${ov.dailyTotalCount}，近30天综合全勤率 ${ov.overallAdherence30d ?? '--'}%，连续全勤 ${ov.overallStreakDays} 天），按需常备药 ${ov.prnCount} 项；在服清单：${activeLines.join('、') || '暂无'}`;
  })();
  const activeConsumableLines = consumables
    .filter((c) => c.status !== 'unopened')
    .slice(0, 10)
    .map((c) => {
      const m = computeConsumableMetrics(c);
      return `  - ${c.name}(${c.status === 'finished' ? '已耗尽' : '使用中'}): 总价${formatMoney(c.totalAmountCents)}, ${m.usedDays}天, 日均${m.costPerDayCents ? formatMoney(m.costPerDayCents) : '-'}/天${m.costPerUseCents ? `, 单次${formatMoney(m.costPerUseCents)}/次(${c.usedCount}次)` : ''}`;
    });

  const gearItems = input.gearItems ?? [];
  const gearOverview = computeGearOverview(gearItems);
  const gearLines = gearItems.slice(0, 12).map((g) => {
    const m = computeGearMetrics(g);
    return `  - ${g.name}(${GEAR_STATUS_LABELS[g.status]}·${g.categoryLabel}): 总投入${formatMoney(m.totalInvestedCents)}${m.resaleCents > 0 ? `(出二手回血${formatMoney(m.resaleCents)})` : ''}, 持有${m.usedDays}天(${m.durationLabel}), 日均${m.costPerDayCents !== null ? formatMoney(m.costPerDayCents) : '-'}/天`;
  });

  const tagTotals = new Map<string, { expenseCents: number; count: number }>();
  for (const t of transactions) {
    if (!t.tags || t.tags.length === 0) continue;
    const eff = getEffectiveExpenseCents(t);
    for (const tag of t.tags) {
      const cur = tagTotals.get(tag) ?? { expenseCents: 0, count: 0 };
      cur.expenseCents += eff;
      cur.count += 1;
      tagTotals.set(tag, cur);
    }
  }
  const tagLines = Array.from(tagTotals.entries())
    .sort((a, b) => b[1].expenseCents - a[1].expenseCents)
    .slice(0, 8)
    .map(([tag, st]) => `  - #${tag}: 净支出 ${formatMoney(st.expenseCents)} (${st.count}笔)`);

  const merchantStats = computeMerchantSummaries(
    periodTxs,
    categories,
    input.accounts ?? [],
    input.merchantAliasRules
  );
  const merchantTopLines = merchantStats
    .slice(0, 10)
    .map(
      (m) =>
        `  - ${m.merchant}[${MERCHANT_GROUP_META[m.group].shortLabel}]: 净支出 ${formatMoney(m.netExpenseCents)} (${m.count}笔, 均单${formatMoney(m.avgCents)}, 占比${m.sharePercent}%)`
    );
  const canteenTotal = merchantStats.filter((m) => m.group === 'canteen').reduce((s, m) => s + m.netExpenseCents, 0);
  const softwareTotal = merchantStats.filter((m) => m.group === 'software_game').reduce((s, m) => s + m.netExpenseCents, 0);
  const merchantGroupSummary = [
    canteenTotal > 0 ? `食堂合计 ${formatMoney(canteenTotal)}` : '',
    softwareTotal > 0 ? `软件游戏合计 ${formatMoney(softwareTotal)}` : ''
  ]
    .filter(Boolean)
    .join('；');

  const lines = [
    `【统计周期】${periodLabel}（上期 ${scope === 'month' ? formatMonthLabel(prevKey) : `${prevKey}年`}）`,
    `【核心收支】净支出 ${formatMoney(curSummary.netExpenseCents)}（上期 ${formatMoney(prevSummary.netExpenseCents)}）；净收入 ${formatMoney(curSummary.netIncomeCents)}；净结余 ${formatMoney(curSummary.balanceCents, { showSign: true })}`,
    `【支出大类分布】\n${parentBreakdown.length > 0 ? parentBreakdown.join('\n') : '  - 暂无支出'}`,
    `【收入大类分布】\n${incomeBreakdown.length > 0 ? incomeBreakdown.join('\n') : '  - 暂无收入'}`,
    `【大额支出 Top 12】\n${topExpenses.length > 0 ? topExpenses.join('\n') : '  - 暂无'}`,
    ...(merchantTopLines.length > 0
      ? [
          `【高频商户 / 品牌 / 食堂 / 软件游戏 Top 10】${merchantGroupSummary ? `（${merchantGroupSummary}）` : ''}\n${merchantTopLines.join('\n')}`
        ]
      : []),
    ...(tagLines.length > 0 ? [`【专项事件 #标签 汇总（全周期）】\n${tagLines.join('\n')}`] : []),
    `【预算执行（当月）】\n${budgetLines.length > 0 ? budgetLines.join('\n') : '  - 尚未设置预算'}`,
    `【固定支出前置规划】共 ${fixedSummary.activeCount} 项，折合每月预留 ${formatMoney(fixedSummary.monthlyReserveCents)} / 全年 ${formatMoney(fixedSummary.yearlyTotalCents)}${fixedPlanLines.length > 0 ? `\n${fixedPlanLines.join('\n')}` : ''}`,
    `【装备资产折旧】在役 ${gearOverview.activeCount} 件，总投入 ${formatMoney(gearOverview.activeTotalInvestedCents)}，合计日均 ${formatMoney(gearOverview.activeDailyCostCents)}/天${gearLines.length > 0 ? `\n${gearLines.join('\n')}` : ''}`,
    `【消耗品性价比追踪】${activeConsumableLines.length > 0 ? `\n${activeConsumableLines.join('\n')}` : '暂无'}`,
    `【饮品与咖啡因摄入（近30天）】共 ${drink30.totalCount} 杯，累计咖啡因 ${drink30.totalCaffeineMg}mg（日均 ${drink30.dailyAvgCaffeineMg}mg/天），花费 ${formatMoney(drink30.totalSpendCents)}${drink30.centsPer100MgCaffeine !== null ? `，提神性价比 ${formatMoney(drink30.centsPer100MgCaffeine)}/100mg` : ''}`,
    ...(sleepSummaryText ? [`【睡眠、夜间心率与咖啡因耐受（N-of-1）】${sleepSummaryText}`] : []),
    ...(supplementSummaryText ? [`【补剂与家庭药箱打卡（近30天）】${supplementSummaryText}`] : []),
    `【冷静心愿单】冷静中 ${wishOverview.coolingCount} 件（预估 ${formatMoney(wishOverview.coolingTotalCents)}），已成功拔草 ${wishOverview.droppedCount} 件累计省下 ${formatMoney(wishOverview.savedByDroppingCents)}`,
    `【待报销垫付】未报销 ${pendingReimburseList.length} 笔（未开票 ${reimburseStageCounts.unbilled} / 等待开票 ${reimburseStageCounts.waiting} / 已提交 ${reimburseStageCounts.submitted}），合计 ${formatMoney(pendingReimburseCents)}`,
    `【借贷概况】待收回(应收) ${formatMoney(receivableCents)}，待归还(应付) ${formatMoney(payableCents)}`
  ];

  return {
    periodLabel,
    contextText: lines.join('\n'),
    metrics: {
      netExpenseCents: curSummary.netExpenseCents,
      netIncomeCents: curSummary.netIncomeCents,
      balanceCents: curSummary.balanceCents,
      prevExpenseCents: prevSummary.netExpenseCents,
      pendingReimburseCents,
      pendingReimburseCount: pendingReimburseList.length,
      receivableCents,
      payableCents
    }
  };
}

/**
 * 离线或未配置 API Key 时的本地财务智能诊断（100% 基于真实统计数据，绝不胡编数字）。
 */
export function generateLocalFinancialAnalysis(input: FinancialSnapshotInput, userQuestion: string): string {
  const snapshot = buildFinancialContextSummary(input);
  const { scope, month, transactions, categories } = input;
  const yearStr = month.slice(0, 4);
  const periodTxs = transactions.filter((tx) =>
    scope === 'month' ? getMonthPrefix(tx.date) === month : getYearPrefix(tx.date) === yearStr
  );
  const summary = computePeriodSummary(periodTxs, categories);
  const { metrics, periodLabel } = snapshot;

  const isReviewerMode = /reviewer|审稿|锐评|论文|rebuttal/i.test(userQuestion);
  if (isReviewerMode) {
    if (metrics.netExpenseCents === 0 && metrics.netIncomeCents === 0) {
      return `🎓 **Reviewer #2 审稿意见（${periodLabel}）**\n\n**Decision: Desk Reject**\n当前周期尚无任何实验数据（账单记录），请补充至少几笔真实消费后再投稿审稿！`;
    }
    const savingsRate =
      metrics.netIncomeCents > 0 ? Math.round((metrics.balanceCents / metrics.netIncomeCents) * 100) : null;
    const funCat = summary.expenseParentCategories.find((c) => c.categoryId === 'cat_p_fun');
    const drinkCat = summary.expenseCategories.find((c) => c.categoryId === 'cat_s_fun_drink');
    const snackCat = summary.expenseCategories.find((c) => c.categoryId === 'cat_s_fun_snack');
    const topParent = summary.expenseParentCategories[0];

    const verdict =
      savingsRate !== null && savingsRate >= 30 && (funCat?.piePercent ?? 0) < 35
        ? 'Strong Accept（财务表现优异，经费健康！）'
        : metrics.balanceCents >= 0 && (funCat?.piePercent ?? 0) < 45
          ? 'Weak Accept / Minor Revision（整体可控，小修即可）'
          : 'Major Revision（建议下月提交 Rebuttal 控制非刚需支出）';

    const strengths: string[] = [];
    if (metrics.balanceCents > 0) {
      strengths.push(
        `本周期实现正结余 ${formatMoney(metrics.balanceCents, { showSign: true })}${savingsRate !== null ? `（储蓄率 ${savingsRate}%）` : ''}，财务模型具备正向收敛趋势。`
      );
    }
    if (metrics.prevExpenseCents > 0 && metrics.netExpenseCents < metrics.prevExpenseCents) {
      strengths.push(
        `相较基线期（上期 ${formatMoney(metrics.prevExpenseCents)}），净支出下降 ${formatMoney(metrics.prevExpenseCents - metrics.netExpenseCents)}，消融实验效果显著。`
      );
    }
    if (strengths.length === 0) {
      strengths.push('账目记录规范清晰，数据可复现性达到 100%（本地 IndexedDB 零丢失）。');
    }

    const weaknesses: string[] = [];
    if (funCat && funCat.piePercent >= 30) {
      weaknesses.push(
        `Table 1 显示「吃喝玩乐」占比高达 **${funCat.piePercent}%**（${formatMoney(funCat.netCents)}，共 ${funCat.count} 笔），作者声称在理性消费的说法缺乏充分实证支撑。`
      );
    }
    if (drinkCat && drinkCat.count >= 5) {
      weaknesses.push(
        `续命燃料依赖度偏高：本周期共摄入 **${drinkCat.count} 笔奶茶/咖啡**（${formatMoney(drinkCat.netCents)}），建议检查是否存在超参数（糖分/咖啡因）过拟合。`
      );
    }
    if (snackCat && snackCat.count >= 5) {
      weaknesses.push(`零食甜品出现 **${snackCat.count} 笔**（${formatMoney(snackCat.netCents)}），疑似赶 DDL 期间存在显著情绪化投喂偏差。`);
    }
    if (metrics.pendingReimburseCents > 0) {
      weaknesses.push(
        `尚有 **${metrics.pendingReimburseCount} 笔垫付（${formatMoney(metrics.pendingReimburseCents)}）**滞留报销流程，现金流存在明显外部延迟瓶颈。`
      );
    }
    if (weaknesses.length === 0 && topParent) {
      weaknesses.push(`最大支出项集中在「${topParent.name}」（${formatMoney(topParent.netCents)}，${topParent.piePercent}%），下周期可重点做预算敏感性分析。`);
    }

    return [
      `🎓 **Reviewer #2 审稿意见 · ${periodLabel}**`,
      `\n**Summary**\n本周期共录得净支出 **${formatMoney(metrics.netExpenseCents)}**、净收入 **${formatMoney(metrics.netIncomeCents)}**、净结余 **${formatMoney(metrics.balanceCents, { showSign: true })}**${topParent ? `，第一大支出类目为「${topParent.name}」（${topParent.piePercent}%）` : ''}。`,
      `\n**Strengths**\n${strengths.map((s) => `- ${s}`).join('\n')}`,
      `\n**Weaknesses & Questions for Authors**\n${weaknesses.map((w) => `- ${w}`).join('\n')}`,
      `\n**Overall Recommendation**\n- **Decision**: ${verdict}`,
      `\n> 💡 配置大模型 API Key 后，Reviewer #2 还能结合你的具体备注与装备列表进行更深度的多轮 Rebuttal 辩论！`
    ].join('\n');
  }

  const lines: string[] = [`📊 **${periodLabel} 本地财务诊断**（基于本机真实账本数据）`];

  if (metrics.netExpenseCents === 0 && metrics.netIncomeCents === 0) {
    return `${lines[0]}\n\n当前周期还没有记账记录，先记几笔或导入账单后再来分析吧！`;
  }

  // 1. 收支与环比
  let diffNote = '';
  if (metrics.prevExpenseCents > 0) {
    const diff = metrics.netExpenseCents - metrics.prevExpenseCents;
    const pct = Math.round((Math.abs(diff) / metrics.prevExpenseCents) * 100);
    diffNote = diff > 0 ? `，较上期增加 ${formatMoney(diff)}（+${pct}%）` : diff < 0 ? `，较上期节省 ${formatMoney(Math.abs(diff))}（-${pct}%）` : '，与上期持平';
  }
  lines.push(
    `\n**1. 收支总览**\n- 净支出 ${formatMoney(metrics.netExpenseCents)}${diffNote}\n- 净收入 ${formatMoney(metrics.netIncomeCents)}，净结余 ${formatMoney(metrics.balanceCents, { showSign: true })}`
  );

  // 2. 一级大类结构（日常 vs 吃喝玩乐 vs 基本固定 vs 人情）
  if (summary.expenseParentCategories.length > 0) {
    const topParents = summary.expenseParentCategories
      .slice(0, 4)
      .map((p) => `- **${p.name}**：${formatMoney(p.netCents)}（占比 ${p.piePercent}%，${p.count} 笔）`)
      .join('\n');
    lines.push(`\n**2. 支出结构（一级大类）**\n${topParents}`);
  }

  // 3. 吃喝玩乐评估 & Top3 二级细项
  const funCat = summary.expenseParentCategories.find((c) => c.categoryId === 'cat_p_fun');
  const topLeafs = summary.expenseCategories
    .filter((c) => c.netCents > 0)
    .slice(0, 3)
    .map((c, idx) => `${idx + 1}. ${c.parentName ? `${c.parentName}·` : ''}${c.name} ${formatMoney(c.netCents)}`)
    .join('；');

  const tips: string[] = [];
  if (topLeafs) tips.push(`花销最高的 3 个细分项：${topLeafs}`);
  if (funCat && funCat.piePercent >= 35) {
    tips.push(`「吃喝玩乐」占比达 ${funCat.piePercent}%，建议下月为吃喝玩乐单独设一个整类预算上限。`);
  }
  if (metrics.pendingReimburseCents > 0) {
    tips.push(`当前还有 **${metrics.pendingReimburseCount} 笔未报销垫付（合计 ${formatMoney(metrics.pendingReimburseCents)}）**，记得及时提交报销并在「资产 → 待报销」核销到账。`);
  }
  if (metrics.receivableCents > 0 || metrics.payableCents > 0) {
    tips.push(`借贷账本尚有应收 ${formatMoney(metrics.receivableCents)}、应付 ${formatMoney(metrics.payableCents)}。`);
  }

  if (tips.length > 0) {
    lines.push(`\n**3. 关键洞察与提醒**\n${tips.map((t) => `- ${t}`).join('\n')}`);
  }

  if (/预算/.test(userQuestion) && summary.expenseParentCategories.length > 0) {
    const suggested = summary.expenseParentCategories
      .filter((p) => p.netCents > 0)
      .slice(0, 5)
      .map((p) => {
        const factor = p.categoryId === 'cat_p_fun' || p.categoryId === 'cat_p_shopping' ? 0.85 : 1.0;
        const target = Math.ceil((p.netCents * factor) / 10000) * 10000;
        return `- ${p.name}：建议 ${formatMoney(target, { compact: true })}`;
      })
      .join('\n');
    lines.push(`\n**4. 下月分类预算参考**\n${suggested}`);
  }

  lines.push('\n> 💡 当前为离线/未配置 AI Key 时的本地数据诊断。在「我的 → AI 识别模型配置」填入 API Key 后，即可与大模型自由多轮深聊！');
  return lines.join('\n');
}

export async function askOnlineAIFinancialAnalyst(params: {
  config: AIConfig;
  contextText: string;
  history: AnalysisChatMessage[];
  question: string;
}): Promise<string> {
  const { config, contextText, history, question } = params;
  if (!config.apiKey.trim()) {
    throw new Error('尚未配置 AI API Key');
  }
  if (!config.baseUrl.trim() || !config.model.trim()) {
    throw new Error('请先完善 AI 接口地址和模型名称');
  }

  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const isReviewerPrompt = /reviewer|审稿|锐评|rebuttal/i.test(question);
  const systemPrompt = [
    isReviewerPrompt
      ? '你现在扮演一位幽默、毒舌但专业严谨的顶会审稿人（Reviewer #2），请严格按顶会审稿格式（Summary / Strengths / Weaknesses & Questions / Overall Decision: Strong Accept 或 Minor Revision 或 Major Revision）锐评用户的真实账单数据。可以恰当使用科研梗（如基线对比、消融实验、过拟合、Rebuttal、财务处报销延迟等），但所有数字必须 100% 源自下方真实数据，绝不编造，语气让科研人会心一笑且给出实用省钱建议。'
      : '你是一位理性、贴心、严谨的个人财务分析顾问，正在帮助用户分析他自己的记账数据。',
    '请严格基于下面提供的真实统计数据回答，不要编造不存在的交易或金额；回答要简洁有条理、分点给出具体数字和可执行建议，使用中文。',
    '',
    '=== 用户当前周期真实财务数据 ===',
    contextText
  ].join('\n');

  const recentHistory = history.slice(-8).map((m) => ({
    role: m.role,
    content: m.content
  }));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`
      },
      body: JSON.stringify({
        model: config.model.trim(),
        temperature: 0.4,
        messages: [
          { role: 'system', content: systemPrompt },
          ...recentHistory,
          { role: 'user', content: question }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`AI 服务返回错误 (${res.status}): ${errBody.slice(0, 120) || res.statusText}`);
    }

    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const reply = data.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      throw new Error('AI 未返回有效回复');
    }
    return reply;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('AI 分析请求超时（30秒），请稍后重试');
    }
    if (err instanceof TypeError) {
      throw new Error('无法连接 AI 接口（请检查网络或服务商跨域设置）');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
