import { db, type QingJiDB } from '../db/database';
import { TOTAL_BUDGET_CATEGORY_ID, type Account, type Budget, type Category, type Transaction } from '../types';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { generateId } from './ledgerService';

export function makeBudgetId(month: string, categoryId: string): string {
  return `${month}:${categoryId}`;
}

export async function upsertBudget(
  month: string,
  categoryId: string,
  amountCents: number,
  targetDb: QingJiDB = db
): Promise<Budget | null> {
  const safeCategoryId = categoryId || TOTAL_BUDGET_CATEGORY_ID;
  const id = makeBudgetId(month, safeCategoryId);
  if (amountCents <= 0) {
    await targetDb.budgets.delete(id);
    return null;
  }
  const budget: Budget = {
    id,
    month,
    categoryId: safeCategoryId,
    amountCents
  };
  await targetDb.budgets.put(budget);
  return budget;
}

export async function deleteBudget(
  month: string,
  categoryId: string,
  targetDb: QingJiDB = db
): Promise<void> {
  const id = makeBudgetId(month, categoryId || TOTAL_BUDGET_CATEGORY_ID);
  await targetDb.budgets.delete(id);
}

export async function createAccount(
  input: Omit<Account, 'id' | 'isArchived' | 'sortOrder'>,
  targetDb: QingJiDB = db
): Promise<Account> {
  const all = await targetDb.accounts.toArray();
  const maxOrder = all.reduce((m, a) => Math.max(m, a.sortOrder), 0);
  const acc: Account = {
    ...input,
    id: generateId('acc'),
    name: input.name.trim(),
    isArchived: false,
    sortOrder: maxOrder + 1
  };
  if (!acc.name) {
    throw new Error('账户名称不能为空');
  }
  if (
    !Number.isSafeInteger(input.initialBalanceCents) ||
    Math.abs(input.initialBalanceCents) > MAX_AMOUNT_CENTS
  ) {
    throw new Error('期初余额超出安全范围');
  }
  await targetDb.accounts.add(acc);
  return acc;
}

export async function updateAccount(
  id: string,
  patch: Partial<Pick<Account, 'name' | 'type' | 'subType' | 'icon' | 'color' | 'includeInNetWorth' | 'isArchived'>>,
  targetDb: QingJiDB = db
): Promise<Account> {
  const existing = await targetDb.accounts.get(id);
  if (!existing) throw new Error('账户不存在');
  const next: Account = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() : existing.name
  };
  if (!next.name) throw new Error('账户名称不能为空');
  await targetDb.accounts.put(next);
  return next;
}

export async function createCategory(
  input: Omit<Category, 'id' | 'isArchived' | 'sortOrder'>,
  targetDb: QingJiDB = db
): Promise<Category> {
  const all = await targetDb.categories.toArray();
  const maxOrder = all.reduce((m, c) => (c.type === input.type && !c.isSystem ? Math.max(m, c.sortOrder) : m), 0);
  const cat: Category = {
    ...input,
    id: generateId(input.parentId ? 'cat_s' : 'cat_p'),
    name: input.name.trim(),
    parentId: input.parentId || undefined,
    isArchived: false,
    sortOrder: maxOrder + 1
  };
  if (!cat.name) throw new Error('分类名称不能为空');
  await targetDb.categories.add(cat);
  return cat;
}

/** 格式化分类展示名：若为二级分类，返回「一级 · 二级」 */
export function formatCategoryDisplayName(
  categoryId: string | undefined,
  catMap: Map<string, Category>
): string {
  if (!categoryId) return '未分类';
  const cat = catMap.get(categoryId);
  if (!cat) return '未分类';
  if (cat.parentId) {
    const parent = catMap.get(cat.parentId);
    if (parent && parent.name !== cat.name) {
      return `${parent.name} · ${cat.name}`;
    }
  }
  return cat.name;
}

/** 获取指定类型下按一级分组的树状结构（适用于选择器、分类管理、预算设置） */
export function buildCategoryTree(
  categories: Category[],
  type: 'expense' | 'income',
  options?: { includeArchived?: boolean; includeSystem?: boolean; keepCategoryId?: string }
): Array<{ parent: Category; children: Category[] }> {
  const filtered = categories.filter((c) => {
    if (c.type !== type) return false;
    if (!options?.includeSystem && c.isSystem) return false;
    if (!options?.includeArchived && c.isArchived && c.id !== options?.keepCategoryId) return false;
    return true;
  });

  const parents = filtered.filter((c) => !c.parentId).sort((a, b) => a.sortOrder - b.sortOrder);
  const byParent = new Map<string, Category[]>();
  for (const c of filtered) {
    if (!c.parentId) continue;
    const arr = byParent.get(c.parentId) ?? [];
    arr.push(c);
    byParent.set(c.parentId, arr);
  }

  return parents.map((parent) => ({
    parent,
    children: (byParent.get(parent.id) ?? []).sort((a, b) => a.sortOrder - b.sortOrder)
  }));
}

export async function setCategoryArchived(
  id: string,
  isArchived: boolean,
  targetDb: QingJiDB = db
): Promise<void> {
  const cat = await targetDb.categories.get(id);
  if (!cat) throw new Error('分类不存在');
  if (cat.isSystem) throw new Error('系统内置分类不可归档');
  await targetDb.categories.put({ ...cat, isArchived });
}

function getTxCategoryBucket(tx: Transaction): number {
  if (tx.type === 'expense' || tx.type === 'refund' || tx.type === 'repay_out') return 0;
  if (tx.type === 'income' || tx.type === 'repay_in') return 1;
  if (tx.type === 'transfer') return 2;
  if (tx.type === 'lend' || tx.type === 'borrow') return 3;
  return 4;
}

/**
 * 同一天内按「收支类型 → 一级大分类 → 二级小分类」聚合排序，
 * 让同大类、同小类的账单自然聚集在一起；同小类内部按时间排序。
 */
export function sortDailyTransactionsByCategory(
  items: Transaction[],
  catMap: Map<string, Category>,
  timeOrder: 'desc' | 'asc' = 'desc'
): Transaction[] {
  return [...items].sort((a, b) => {
    const bucketDiff = getTxCategoryBucket(a) - getTxCategoryBucket(b);
    if (bucketDiff !== 0) return bucketDiff;

    const catA = a.categoryId ? catMap.get(a.categoryId) : undefined;
    const catB = b.categoryId ? catMap.get(b.categoryId) : undefined;
    const parentA = catA?.parentId ? catMap.get(catA.parentId) : catA;
    const parentB = catB?.parentId ? catMap.get(catB.parentId) : catB;

    const pOrderA = parentA?.sortOrder ?? 9999;
    const pOrderB = parentB?.sortOrder ?? 9999;
    if (pOrderA !== pOrderB) return pOrderA - pOrderB;

    const pIdA = parentA?.id ?? '';
    const pIdB = parentB?.id ?? '';
    if (pIdA !== pIdB) return pIdA.localeCompare(pIdB);

    const cOrderA = catA?.sortOrder ?? 9999;
    const cOrderB = catB?.sortOrder ?? 9999;
    if (cOrderA !== cOrderB) return cOrderA - cOrderB;

    const cIdA = catA?.id ?? '';
    const cIdB = catB?.id ?? '';
    if (cIdA !== cIdB) return cIdA.localeCompare(cIdB);

    if (timeOrder === 'asc') {
      if ((a.time ?? '') !== (b.time ?? '')) return (a.time ?? '').localeCompare(b.time ?? '');
      return a.createdAt - b.createdAt;
    }
    if ((a.time ?? '') !== (b.time ?? '')) return (b.time ?? '').localeCompare(a.time ?? '');
    return b.createdAt - a.createdAt;
  });
}
