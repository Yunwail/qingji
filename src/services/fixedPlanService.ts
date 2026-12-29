import { db, type QingJiDB } from '../db/database';
import type { FixedExpensePlan, FixedPlanCycle, Transaction } from '../types';
import { getLocalDateString, getLocalTimeString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { createTransaction, generateId } from './ledgerService';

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
  const existing = input.id ? await targetDb.fixedPlans.get(input.id) : undefined;
  const plan: FixedExpensePlan = {
    id: existing?.id ?? generateId('fplan'),
    name,
    amountCents: input.amountCents,
    cycle: input.cycle,
    categoryId: input.categoryId,
    accountId: input.accountId || undefined,
    dueMonth: input.dueMonth && input.dueMonth >= 1 && input.dueMonth <= 12 ? input.dueMonth : undefined,
    dueDay: input.dueDay && input.dueDay >= 1 && input.dueDay <= 31 ? input.dueDay : undefined,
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

/** 根据某条固定支出规划，一键记一笔真实消费流水 */
export async function recordTransactionFromFixedPlan(
  plan: FixedExpensePlan,
  fallbackAccountId: string,
  date: string = getLocalDateString(),
  targetDb: QingJiDB = db
): Promise<Transaction> {
  const accountId = plan.accountId || fallbackAccountId;
  return createTransaction(
    {
      type: 'expense',
      amountCents: plan.amountCents,
      categoryId: plan.categoryId,
      accountId,
      date,
      time: getLocalTimeString(),
      note: `${plan.name}${plan.note ? ` · ${plan.note}` : ''}`,
      source: 'manual'
    },
    targetDb
  );
}
