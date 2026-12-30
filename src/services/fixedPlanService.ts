import { db, getMerchantAliasRules, type QingJiDB } from '../db/database';
import type { FixedExpensePlan, FixedPlanCycle, Transaction } from '../types';
import { daysBetween, getDaysInMonth, getLocalDateString, getLocalTimeString, parseLocalDateParts } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { createTransaction, generateId } from './ledgerService';
import { normalizeMerchantName } from './merchantService';

export interface FixedPlanTemplate {
  name: string;
  cycle: FixedPlanCycle;
  categoryId: string;
  placeholderYuan: string;
}

export const FIXED_PLAN_TEMPLATES: FixedPlanTemplate[] = [
  { name: '学费 / 住宿费', cycle: 'yearly', categoryId: 'cat_s_other_study', placeholderYuan: '8000' },
  { name: 'AI 会员 / API 额度', cycle: 'monthly', categoryId: 'cat_s_fixed_software', placeholderYuan: '140' },
  { name: 'GPU 算力 / 云服务器', cycle: 'monthly', categoryId: 'cat_s_fixed_software', placeholderYuan: '100' },
  { name: '网络加速器', cycle: 'monthly', categoryId: 'cat_s_fixed_software', placeholderYuan: '15' },
  { name: '学术存储 (Zotero/网盘)', cycle: 'yearly', categoryId: 'cat_s_fixed_software', placeholderYuan: '150' },
  { name: '健身房会员', cycle: 'yearly', categoryId: 'cat_s_fixed_fitness', placeholderYuan: '1500' },
  { name: '手机话费 / 校园网', cycle: 'monthly', categoryId: 'cat_s_fixed_telecom', placeholderYuan: '39' },
  { name: '房租水电', cycle: 'monthly', categoryId: 'cat_s_fixed_housing', placeholderYuan: '1500' }
];

export const CYCLE_LABELS: Record<FixedPlanCycle, string> = {
  monthly: '每月',
  quarterly: '每季',
  yearly: '每年'
};

/** 计算指定日期所属的固定支出周期键（如 2026-12 / 2026-Q4 / 2026） */
export function getPeriodKeyForPlan(
  cycle: FixedPlanCycle,
  dateStr: string = getLocalDateString()
): string {
  const { year, month } = parseLocalDateParts(dateStr);
  switch (cycle) {
    case 'monthly':
      return `${year}-${String(month).padStart(2, '0')}`;
    case 'quarterly':
      return `${year}-Q${Math.floor((month - 1) / 3) + 1}`;
    case 'yearly':
      return `${year}`;
  }
}

/** 判断某固定支出计划在当前周期是否已通过一键记账记录过 */
export function isPlanRecordedInCurrentPeriod(
  plan: Pick<FixedExpensePlan, 'cycle' | 'lastRecordedPeriod'>,
  todayStr: string = getLocalDateString()
): boolean {
  if (!plan.lastRecordedPeriod) return false;
  return plan.lastRecordedPeriod === getPeriodKeyForPlan(plan.cycle, todayStr);
}

/** 计算当前周期内对应的账单日期（自动将 29/30/31 钳制到当月实际最大天数，无日期配置则返回 null） */
export function getDueDateForPlanInCurrentPeriod(
  plan: Pick<FixedExpensePlan, 'cycle' | 'dueMonth' | 'dueDay'>,
  todayStr: string = getLocalDateString()
): string | null {
  const { year, month } = parseLocalDateParts(todayStr);

  if (plan.cycle === 'monthly') {
    if (!plan.dueDay) return null;
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    const clampedDay = Math.min(Math.max(1, Math.floor(plan.dueDay)), getDaysInMonth(ym));
    return `${ym}-${String(clampedDay).padStart(2, '0')}`;
  }

  if (plan.cycle === 'quarterly') {
    if (!plan.dueMonth && !plan.dueDay) return null;
    const qStart = Math.floor((month - 1) / 3) * 3 + 1;
    const offsetInQuarter = plan.dueMonth ? (Math.max(1, Math.floor(plan.dueMonth)) - 1) % 3 : 0;
    const targetMonth = qStart + offsetInQuarter;
    const ym = `${year}-${String(targetMonth).padStart(2, '0')}`;
    const clampedDay = Math.min(Math.max(1, Math.floor(plan.dueDay ?? 1)), getDaysInMonth(ym));
    return `${ym}-${String(clampedDay).padStart(2, '0')}`;
  }

  // yearly
  if (!plan.dueMonth) return null;
  const targetMonth = Math.min(12, Math.max(1, Math.floor(plan.dueMonth)));
  const ym = `${year}-${String(targetMonth).padStart(2, '0')}`;
  const clampedDay = Math.min(Math.max(1, Math.floor(plan.dueDay ?? 1)), getDaysInMonth(ym));
  return `${ym}-${String(clampedDay).padStart(2, '0')}`;
}

export interface FixedPlanDueStatus {
  recorded: boolean;
  dueDate: string | null;
  daysUntilDue: number | null;
  status: 'inactive' | 'recorded' | 'overdue' | 'due_soon' | 'pending';
}

export function getFixedPlanDueStatus(
  plan: FixedExpensePlan,
  todayStr: string = getLocalDateString(),
  windowDays = 5
): FixedPlanDueStatus {
  if (!plan.isActive) {
    return { recorded: false, dueDate: null, daysUntilDue: null, status: 'inactive' };
  }
  const recorded = isPlanRecordedInCurrentPeriod(plan, todayStr);
  const dueDate = getDueDateForPlanInCurrentPeriod(plan, todayStr);
  const daysUntilDue = dueDate ? daysBetween(todayStr, dueDate) : null;

  if (recorded) {
    return { recorded: true, dueDate, daysUntilDue, status: 'recorded' };
  }
  if (daysUntilDue !== null) {
    if (daysUntilDue < 0) {
      return { recorded: false, dueDate, daysUntilDue, status: 'overdue' };
    }
    if (daysUntilDue <= windowDays) {
      return { recorded: false, dueDate, daysUntilDue, status: 'due_soon' };
    }
  }
  return { recorded: false, dueDate, daysUntilDue, status: 'pending' };
}

/** 判断固定支出是否已进入到期提醒窗口（默认提前 5 天内或已逾期）且本期尚未记账 */
export function isPlanDueSoonOrOverdue(
  plan: FixedExpensePlan,
  todayStr: string = getLocalDateString(),
  windowDays = 5
): boolean {
  const s = getFixedPlanDueStatus(plan, todayStr, windowDays).status;
  return s === 'overdue' || s === 'due_soon';
}

/** 单项折算：每月摊销预留额（分）与全年总金额（分） */
export function normalizePlanAmounts(plan: Pick<FixedExpensePlan, 'amountCents' | 'cycle'>): {
  monthlyCents: number;
  yearlyCents: number;
} {
  switch (plan.cycle) {
    case 'monthly':
      return {
        monthlyCents: plan.amountCents,
        yearlyCents: plan.amountCents * 12
      };
    case 'quarterly':
      return {
        monthlyCents: Math.round(plan.amountCents / 3),
        yearlyCents: plan.amountCents * 4
      };
    case 'yearly':
      return {
        monthlyCents: Math.round(plan.amountCents / 12),
        yearlyCents: plan.amountCents
      };
  }
}

export interface FixedPlanSummary {
  activeCount: number;
  monthlyReserveCents: number;
  yearlyTotalCents: number;
  monthlyCycleCents: number;
  quarterlyCycleCents: number;
  yearlyCycleCents: number;
}

export function computeFixedPlanSummary(plans: FixedExpensePlan[]): FixedPlanSummary {
  let activeCount = 0;
  let monthlyReserveCents = 0;
  let yearlyTotalCents = 0;
  let monthlyCycleCents = 0;
  let quarterlyCycleCents = 0;
  let yearlyCycleCents = 0;

  for (const p of plans) {
    if (!p.isActive) continue;
    activeCount += 1;
    const { monthlyCents, yearlyCents } = normalizePlanAmounts(p);
    monthlyReserveCents += monthlyCents;
    yearlyTotalCents += yearlyCents;
    if (p.cycle === 'monthly') monthlyCycleCents += p.amountCents;
    else if (p.cycle === 'quarterly') quarterlyCycleCents += p.amountCents;
    else yearlyCycleCents += p.amountCents;
  }

  return {
    activeCount,
    monthlyReserveCents,
    yearlyTotalCents,
    monthlyCycleCents,
    quarterlyCycleCents,
    yearlyCycleCents
  };
}

export interface SaveFixedPlanInput {
  id?: string;
  name: string;
  amountCents: number;
  cycle: FixedPlanCycle;
  categoryId: string;
  accountId?: string;
  dueMonth?: number;
  dueDay?: number;
  merchant?: string;
  isActive?: boolean;
  note?: string;
}

export async function saveFixedPlan(
  input: SaveFixedPlanInput,
  targetDb: QingJiDB = db
): Promise<FixedExpensePlan> {
  const name = input.name.trim();
  if (!name) throw new Error('请填写固定支出项目名称');
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > MAX_AMOUNT_CENTS) {
    throw new Error('金额必须大于 0');
  }
  if (!input.categoryId) throw new Error('请选择对应支出分类');

  const now = Date.now();
  const [existing, aliasRules] = await Promise.all([
    input.id ? targetDb.fixedPlans.get(input.id) : Promise.resolve(undefined),
    input.merchant !== undefined ? getMerchantAliasRules(targetDb) : Promise.resolve([])
  ]);
  const cycleChanged = Boolean(existing && existing.cycle !== input.cycle);
  const resolvedMerchant =
    input.merchant !== undefined
      ? input.merchant.trim()
        ? (normalizeMerchantName(input.merchant, aliasRules) ?? input.merchant.trim())
        : undefined
      : existing?.merchant;

  const plan: FixedExpensePlan = {
    id: existing?.id ?? generateId('fplan'),
    name,
    amountCents: input.amountCents,
    cycle: input.cycle,
    categoryId: input.categoryId,
    accountId: input.accountId || undefined,
    dueMonth: input.dueMonth && input.dueMonth >= 1 && input.dueMonth <= 12 ? input.dueMonth : undefined,
    dueDay: input.dueDay && input.dueDay >= 1 && input.dueDay <= 31 ? input.dueDay : undefined,
    merchant: resolvedMerchant,
    lastRecordedPeriod: cycleChanged ? undefined : existing?.lastRecordedPeriod,
    lastRecordedAt: cycleChanged ? undefined : existing?.lastRecordedAt,
    lastRecordedTxId: cycleChanged ? undefined : existing?.lastRecordedTxId,
    isActive: input.isActive ?? existing?.isActive ?? true,
    note: (input.note ?? '').trim(),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
  await targetDb.fixedPlans.put(plan);
  return plan;
}

export async function toggleFixedPlanActive(
  id: string,
  targetDb: QingJiDB = db
): Promise<FixedExpensePlan> {
  const existing = await targetDb.fixedPlans.get(id);
  if (!existing) throw new Error('固定支出规划项不存在');
  const next: FixedExpensePlan = {
    ...existing,
    isActive: !existing.isActive,
    updatedAt: Date.now()
  };
  await targetDb.fixedPlans.put(next);
  return next;
}

export async function deleteFixedPlan(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.fixedPlans.delete(id);
}

export interface FixedPlanRecordOverride {
  amountCents?: number;
  date?: string;
  accountId?: string;
  merchant?: string;
  note?: string;
}

/** 根据某条固定支出规划，一键记一笔真实消费流水并在同一原子事务内标记「本期已记」与关联流水 ID */
export async function recordTransactionFromFixedPlan(
  plan: FixedExpensePlan,
  fallbackAccountId: string,
  dateOrOverride: string | FixedPlanRecordOverride = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<Transaction> {
  const override: FixedPlanRecordOverride =
    typeof dateOrOverride === 'string' ? { date: dateOrOverride } : dateOrOverride;

  const date = override.date ?? getLocalDateString();
  const amountCents = override.amountCents ?? plan.amountCents;
  const accountId = override.accountId || plan.accountId || fallbackAccountId;
  const rawMerchant = override.merchant !== undefined ? override.merchant : plan.merchant;
  const defaultNote = `${plan.name}${plan.note ? ` · ${plan.note}` : ''}`;
  const note = override.note !== undefined ? override.note.trim() || plan.name : defaultNote;

  const aliasRules = rawMerchant?.trim() ? await getMerchantAliasRules(targetDb) : [];
  const normalizedMerchant = rawMerchant?.trim()
    ? (normalizeMerchantName(rawMerchant, aliasRules) ?? rawMerchant.trim())
    : undefined;

  const now = Date.now();
  const periodKey = getPeriodKeyForPlan(plan.cycle, date);

  return targetDb.transaction(
    'rw',
    [
      targetDb.accounts,
      targetDb.categories,
      targetDb.transactions,
      targetDb.ledgerEntries,
      targetDb.fixedPlans
    ],
    async () => {
      const tx = await createTransaction(
        {
          type: 'expense',
          amountCents,
          categoryId: plan.categoryId,
          accountId,
          date,
          time: getLocalTimeString(),
          merchant: normalizedMerchant,
          note,
          source: 'manual'
        },
        targetDb
      );

      const storedPlan = (await targetDb.fixedPlans.get(plan.id)) ?? plan;
      await targetDb.fixedPlans.put({
        ...storedPlan,
        lastRecordedPeriod: periodKey,
        lastRecordedAt: now,
        lastRecordedTxId: tx.id,
        updatedAt: now
      });

      return tx;
    }
  );
}
