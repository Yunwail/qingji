import Dexie, { type Table, type Transaction as DexieTransaction } from 'dexie';
import {
  SYSTEM_CATEGORY_IDS,
  type Account,
  type AIConfig,
  type AppPreferences,
  type AutoBookkeepingRule,
  type Budget,
  type CareRoutineItem,
  type Category,
  type CloudSyncConfig,
  type ConsumableItem,
  type CustomDrinkPreset,
  type DailyCheckIn,
  type Debt,
  type DebtRepayment,
  type DrinkLog,
  type DrinkResistLog,
  type FixedExpensePlan,
  type GearItem,
  type ImportBatch,
  type Invoice,
  type InvoiceHeader,
  type LedgerEntry,
  type MerchantAliasRule,
  type SettingRecord,
  type SleepRecord,
  type TodoItem,
  type Transaction,
  type WishlistItem,
  type WorkbenchQuickActionId
} from '../types';

export const DEFAULT_ACCOUNTS: Account[] = [
  {
    id: 'acc_wechat',
    name: '微信零钱',
    type: 'asset',
    subType: 'wechat',
    initialBalanceCents: 0,
    icon: 'MessageCircle',
    color: '#07c160',
    includeInNetWorth: true,
    isArchived: false,
    sortOrder: 1
  },
  {
    id: 'acc_alipay',
    name: '支付宝',
    type: 'asset',
    subType: 'alipay',
    initialBalanceCents: 0,
    icon: 'Smartphone',
    color: '#1677ff',
    includeInNetWorth: true,
    isArchived: false,
    sortOrder: 2
  },
  {
    id: 'acc_bank',
    name: '银行卡',
    type: 'asset',
    subType: 'bank',
    initialBalanceCents: 0,
    icon: 'Landmark',
    color: '#f59e0b',
    includeInNetWorth: true,
    isArchived: false,
    sortOrder: 3
  },
  {
    id: 'acc_cash',
    name: '现金',
    type: 'asset',
    subType: 'cash',
    initialBalanceCents: 0,
    icon: 'Wallet',
    color: '#10b981',
    includeInNetWorth: true,
    isArchived: false,
    sortOrder: 4
  },
  {
    id: 'acc_credit',
    name: '信用卡 / 花呗',
    type: 'liability',
    subType: 'credit',
    initialBalanceCents: 0,
    icon: 'CreditCard',
    color: '#ef4444',
    includeInNetWorth: true,
    isArchived: false,
    sortOrder: 5
  }
];

export const DEFAULT_CATEGORIES: Category[] = [
  // ==================== 支出：一级分类 ====================
  { id: 'cat_p_daily', name: '日常支出', type: 'expense', icon: 'Utensils', color: '#0ea5e9', isArchived: false, sortOrder: 1 },
  { id: 'cat_p_fun', name: '吃喝玩乐', type: 'expense', icon: 'Gamepad2', color: '#f97316', isArchived: false, sortOrder: 2 },
  { id: 'cat_p_fixed', name: '基本固定', type: 'expense', icon: 'Home', color: '#8b5cf6', isArchived: false, sortOrder: 3 },
  { id: 'cat_p_shopping', name: '购物消费', type: 'expense', icon: 'ShoppingBag', color: '#ec4899', isArchived: false, sortOrder: 4 },
  { id: 'cat_p_social', name: '人情往来', type: 'expense', icon: 'Gift', color: '#f43f5e', isArchived: false, sortOrder: 5 },
  { id: 'cat_p_other', name: '其他刚需', type: 'expense', icon: 'MoreHorizontal', color: '#64748b', isArchived: false, sortOrder: 6 },

  // ---------- 支出二级：日常支出 ----------
  { id: 'cat_s_daily_meals', parentId: 'cat_p_daily', name: '三餐', type: 'expense', icon: 'Utensils', color: '#0ea5e9', isArchived: false, sortOrder: 11 },
  { id: 'cat_s_daily_transit', parentId: 'cat_p_daily', name: '公共交通', type: 'expense', icon: 'Car', color: '#0284c7', isArchived: false, sortOrder: 12 },
  { id: 'cat_s_daily_taxi', parentId: 'cat_p_daily', name: '打车出行', type: 'expense', icon: 'Car', color: '#38bdf8', isArchived: false, sortOrder: 13 },
  { id: 'cat_s_daily_goods', parentId: 'cat_p_daily', name: '生活日用', type: 'expense', icon: 'Package', color: '#14b8a6', isArchived: false, sortOrder: 14 },
  { id: 'cat_s_daily_laundry', parentId: 'cat_p_daily', name: '洗护洗衣', type: 'expense', icon: 'Package', color: '#06b6d4', isArchived: false, sortOrder: 15 },

  // ---------- 支出二级：吃喝玩乐 ----------
  { id: 'cat_s_fun_snack', parentId: 'cat_p_fun', name: '零食甜品', type: 'expense', icon: 'Utensils', color: '#f97316', isArchived: false, sortOrder: 21 },
  { id: 'cat_s_fun_drink', parentId: 'cat_p_fun', name: '奶茶咖啡', type: 'expense', icon: 'Utensils', color: '#fb923c', isArchived: false, sortOrder: 22 },
  { id: 'cat_s_fun_dining', parentId: 'cat_p_fun', name: '聚餐下馆子', type: 'expense', icon: 'Utensils', color: '#ea580c', isArchived: false, sortOrder: 23 },
  { id: 'cat_s_fun_ent', parentId: 'cat_p_fun', name: '休闲娱乐', type: 'expense', icon: 'Gamepad2', color: '#eab308', isArchived: false, sortOrder: 24 },
  { id: 'cat_s_fun_travel', parentId: 'cat_p_fun', name: '旅行游玩', type: 'expense', icon: 'Car', color: '#f59e0b', isArchived: false, sortOrder: 25 },

  // ---------- 支出二级：基本固定 ----------
  { id: 'cat_s_fixed_housing', parentId: 'cat_p_fixed', name: '房租水电', type: 'expense', icon: 'Home', color: '#8b5cf6', isArchived: false, sortOrder: 31 },
  { id: 'cat_s_fixed_telecom', parentId: 'cat_p_fixed', name: '话费宽带', type: 'expense', icon: 'Wifi', color: '#7c3aed', isArchived: false, sortOrder: 32 },
  { id: 'cat_s_fixed_software', parentId: 'cat_p_fixed', name: '软件订阅', type: 'expense', icon: 'Laptop', color: '#6366f1', isArchived: false, sortOrder: 33 },
  { id: 'cat_s_fixed_fitness', parentId: 'cat_p_fixed', name: '运动健身', type: 'expense', icon: 'HeartPulse', color: '#a855f7', isArchived: false, sortOrder: 34 },

  // ---------- 支出二级：购物消费 ----------
  { id: 'cat_s_shop_clothes', parentId: 'cat_p_shopping', name: '服饰鞋包', type: 'expense', icon: 'ShoppingBag', color: '#ec4899', isArchived: false, sortOrder: 41 },
  { id: 'cat_s_shop_digital', parentId: 'cat_p_shopping', name: '数码电器', type: 'expense', icon: 'Smartphone', color: '#db2777', isArchived: false, sortOrder: 42 },
  { id: 'cat_s_shop_online', parentId: 'cat_p_shopping', name: '网购百货', type: 'expense', icon: 'ShoppingBag', color: '#f472b6', isArchived: false, sortOrder: 43 },

  // ---------- 支出二级：人情往来 ----------
  { id: 'cat_s_social_gift', parentId: 'cat_p_social', name: '送礼请客', type: 'expense', icon: 'Gift', color: '#f43f5e', isArchived: false, sortOrder: 51 },
  { id: 'cat_s_social_redpacket', parentId: 'cat_p_social', name: '人情红包', type: 'expense', icon: 'Mail', color: '#e11d48', isArchived: false, sortOrder: 52 },

  // ---------- 支出二级：其他刚需 ----------
  { id: 'cat_s_other_med', parentId: 'cat_p_other', name: '医疗健康', type: 'expense', icon: 'HeartPulse', color: '#ef4444', isArchived: false, sortOrder: 61 },
  { id: 'cat_s_other_study', parentId: 'cat_p_other', name: '学习提升', type: 'expense', icon: 'BookOpen', color: '#3b82f6', isArchived: false, sortOrder: 62 },
  { id: 'cat_s_other_reimburse', parentId: 'cat_p_other', name: '待报销', type: 'expense', icon: 'Briefcase', color: '#0d9488', isArchived: false, sortOrder: 63 },
  { id: 'cat_s_other_misc', parentId: 'cat_p_other', name: '其他支出', type: 'expense', icon: 'MoreHorizontal', color: '#64748b', isArchived: false, sortOrder: 69 },

  // 系统内置（借入利息）
  {
    id: SYSTEM_CATEGORY_IDS.DEBT_INTEREST_EXPENSE,
    parentId: 'cat_p_other',
    name: '借入利息',
    type: 'expense',
    icon: 'Percent',
    color: '#d97706',
    isSystem: true,
    isArchived: false,
    sortOrder: 100
  },

  // ==================== 收入：一级分类 ====================
  { id: 'cat_p_inc_work', name: '职业学业', type: 'income', icon: 'Briefcase', color: '#10b981', isArchived: false, sortOrder: 1 },
  { id: 'cat_p_inc_family', name: '家庭人情', type: 'income', icon: 'Gift', color: '#f59e0b', isArchived: false, sortOrder: 2 },
  { id: 'cat_p_inc_invest', name: '理财变现', type: 'income', icon: 'TrendingUp', color: '#8b5cf6', isArchived: false, sortOrder: 3 },
  { id: 'cat_p_inc_other', name: '其他收入', type: 'income', icon: 'PlusCircle', color: '#64748b', isArchived: false, sortOrder: 4 },

  // ---------- 收入二级：职业学业 ----------
  { id: 'cat_s_inc_salary', parentId: 'cat_p_inc_work', name: '工资薪资', type: 'income', icon: 'Briefcase', color: '#10b981', isArchived: false, sortOrder: 11 },
  { id: 'cat_s_inc_stipend', parentId: 'cat_p_inc_work', name: '津贴补助', type: 'income', icon: 'Award', color: '#059669', isArchived: false, sortOrder: 12 },
  { id: 'cat_s_inc_bonus', parentId: 'cat_p_inc_work', name: '奖金奖学金', type: 'income', icon: 'Award', color: '#34d399', isArchived: false, sortOrder: 13 },
  { id: 'cat_s_inc_parttime', parentId: 'cat_p_inc_work', name: '兼职副业', type: 'income', icon: 'Laptop', color: '#3b82f6', isArchived: false, sortOrder: 14 },

  // ---------- 收入二级：家庭人情 ----------
  { id: 'cat_s_inc_allowance', parentId: 'cat_p_inc_family', name: '生活费', type: 'income', icon: 'Wallet', color: '#f59e0b', isArchived: false, sortOrder: 21 },
  { id: 'cat_s_inc_redpacket', parentId: 'cat_p_inc_family', name: '收红包', type: 'income', icon: 'Mail', color: '#ef4444', isArchived: false, sortOrder: 22 },
  { id: 'cat_s_inc_transfer', parentId: 'cat_p_inc_family', name: '他人转账', type: 'income', icon: 'Gift', color: '#fb923c', isArchived: false, sortOrder: 23 },

  // ---------- 收入二级：理财变现 ----------
  { id: 'cat_s_inc_invest', parentId: 'cat_p_inc_invest', name: '理财利息', type: 'income', icon: 'TrendingUp', color: '#8b5cf6', isArchived: false, sortOrder: 31 },
  { id: 'cat_s_inc_secondhand', parentId: 'cat_p_inc_invest', name: '闲置变现', type: 'income', icon: 'ShoppingBag', color: '#a855f7', isArchived: false, sortOrder: 32 },

  // ---------- 收入二级：其他收入 ----------
  { id: 'cat_s_inc_other', parentId: 'cat_p_inc_other', name: '其他收入', type: 'income', icon: 'PlusCircle', color: '#64748b', isArchived: false, sortOrder: 41 },

  // 系统内置（借出利息）
  {
    id: SYSTEM_CATEGORY_IDS.DEBT_INTEREST_INCOME,
    parentId: 'cat_p_inc_invest',
    name: '借出利息',
    type: 'income',
    icon: 'Percent',
    color: '#059669',
    isSystem: true,
    isArchived: false,
    sortOrder: 100
  }
];

/** V1 旧平级分类 ID -> V2 二级分类 ID 无缝迁移映射 */
export const LEGACY_CATEGORY_ID_MAP: Record<string, string> = {
  cat_food: 'cat_s_daily_meals',
  cat_transport: 'cat_s_daily_transit',
  cat_shopping: 'cat_s_shop_online',
  cat_daily: 'cat_s_daily_goods',
  cat_housing: 'cat_s_fixed_housing',
  cat_entertainment: 'cat_s_fun_ent',
  cat_medical: 'cat_s_other_med',
  cat_study: 'cat_s_other_study',
  cat_social: 'cat_s_social_gift',
  cat_telecom: 'cat_s_fixed_telecom',
  cat_other_expense: 'cat_s_other_misc',
  cat_salary: 'cat_s_inc_salary',
  cat_bonus: 'cat_s_inc_bonus',
  cat_parttime: 'cat_s_inc_parttime',
  cat_invest: 'cat_s_inc_invest',
  cat_redpacket: 'cat_s_inc_redpacket',
  cat_other_income: 'cat_s_inc_other'
};

export const DEFAULT_WORKBENCH_QUICK_ACTIONS: WorkbenchQuickActionId[] = [
  'record_expense',
  'add_drink',
  'add_todo',
  'supplement_checkin',
  'sleep_import',
  'reimburse_center'
];

export const DEFAULT_PREFERENCES: AppPreferences = {
  theme: 'system',
  includeDebtsInNetWorth: true,
  hideAmounts: false,
  scholarMode: true,
  caffeineHalfLifeHours: 5.0,
  caffeineDailyLimitMg: 400,
  caffeineSleepThresholdMg: 50,
  caffeineBedtime: '01:00',
  weeklyUnhealthyDrinkLimit: 2,
  dailySugarLimitG: 25,
  countModerateAsUnhealthy: false,
  workbenchQuickActions: DEFAULT_WORKBENCH_QUICK_ACTIONS,
  workbenchHiddenWidgets: [],
  lastBackupAt: null,
  lastBackupTxCount: 0
};

export const DEFAULT_AI_CONFIG: AIConfig = {
  presetId: 'dashscope',
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model: 'qwen-vl-plus',
  supportsVision: true,
  keyStorageMode: 'local',
  apiKey: ''
};

export const DEFAULT_CLOUD_SYNC_CONFIG: CloudSyncConfig = {
  enabled: false,
  autoBackup: true,
  token: '',
  gistId: '',
  lastSyncAt: null,
  lastSyncStatus: 'idle',
  lastSyncMessage: ''
};

export class QingJiDB extends Dexie {
  accounts!: Table<Account, string>;
  categories!: Table<Category, string>;
  transactions!: Table<Transaction, string>;
  ledgerEntries!: Table<LedgerEntry, string>;
  debts!: Table<Debt, string>;
  debtRepayments!: Table<DebtRepayment, string>;
  budgets!: Table<Budget, string>;
  importBatches!: Table<ImportBatch, string>;
  invoices!: Table<Invoice, string>;
  invoiceHeaders!: Table<InvoiceHeader, string>;
  fixedPlans!: Table<FixedExpensePlan, string>;
  consumables!: Table<ConsumableItem, string>;
  gearItems!: Table<GearItem, string>;
  drinkLogs!: Table<DrinkLog, string>;
  wishlistItems!: Table<WishlistItem, string>;
  sleepRecords!: Table<SleepRecord, string>;
  careRoutines!: Table<CareRoutineItem, string>;
  todoItems!: Table<TodoItem, string>;
  dailyCheckIns!: Table<DailyCheckIn, string>;
  settings!: Table<SettingRecord, string>;

  /** 纯内存数据变更版本号（绝不在写钩子中发起新的 IndexedDB 写入，避免事务作用域 NotFoundError） */
  private _dataRevision = 0;
  private _revisionListeners = new Set<(rev: number) => void>();
  private _suppressRevisionDepth = 0;
  private _trackedTransactions = new WeakSet<DexieTransaction>();
  private _pendingUnscopedBump = false;

  constructor(name = 'QingJiLedgerDB') {
    super(name);
    // 严格遵守 W3C IndexedDB Key 规范：不对 boolean 或可 null 字段建立查询依赖
    this.version(1).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      settings: 'key'
    });
    // v2 增量新增发票表与发票抬头表（零破坏兼容已有用户数据）
    this.version(2).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      settings: 'key'
    });
    // v3 增量新增固定支出前置规划表
    this.version(3).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      settings: 'key'
    });
    // v4 增量新增消耗品全生命周期追踪表
    this.version(4).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      settings: 'key'
    });
    // v5 增量新增耐用品/装备资产全生命周期追踪表
    this.version(5).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      gearItems: 'id, status, purchaseDate, createdAt',
      settings: 'key'
    });
    // v6 增量新增饮料与咖啡因摄入代谢记录表
    this.version(6).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      gearItems: 'id, status, purchaseDate, createdAt',
      drinkLogs: 'id, date, consumedAt, category, linkedTransactionId, createdAt',
      settings: 'key'
    });
    // v7 增量新增购买冷静期 / 心愿单表
    this.version(7).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      gearItems: 'id, status, purchaseDate, createdAt',
      drinkLogs: 'id, date, consumedAt, category, linkedTransactionId, createdAt',
      wishlistItems: 'id, status, unlockDate, createdAt',
      settings: 'key'
    });
    // v8 增量新增华为睡眠与夜间心率记录表
    this.version(8).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      gearItems: 'id, status, purchaseDate, createdAt',
      drinkLogs: 'id, date, consumedAt, category, linkedTransactionId, createdAt',
      wishlistItems: 'id, status, unlockDate, createdAt',
      sleepRecords: 'id, date, fallAsleepAt, createdAt',
      settings: 'key'
    });
    // v9 增量新增个人洗护/洗衣周期打卡提醒表
    this.version(9).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      gearItems: 'id, status, purchaseDate, createdAt',
      drinkLogs: 'id, date, consumedAt, category, linkedTransactionId, createdAt',
      wishlistItems: 'id, status, unlockDate, createdAt',
      sleepRecords: 'id, date, fallAsleepAt, createdAt',
      careRoutines: 'id, sortOrder, createdAt',
      settings: 'key'
    });
    // v10 增量新增个人待办与备忘录表（严格不对 boolean 字段 pinned 建索引）
    this.version(10).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      gearItems: 'id, status, purchaseDate, createdAt',
      drinkLogs: 'id, date, consumedAt, category, linkedTransactionId, createdAt',
      wishlistItems: 'id, status, unlockDate, createdAt',
      sleepRecords: 'id, date, fallAsleepAt, createdAt',
      careRoutines: 'id, sortOrder, createdAt',
      todoItems: 'id, category, kind, status, dueDate, updatedAt',
      settings: 'key'
    });
    // v11 增量新增每日状态微打卡表（主键为本地日期 YYYY-MM-DD）
    this.version(11).stores({
      accounts: 'id, sortOrder',
      categories: 'id, type, sortOrder',
      transactions: 'id, date, type, categoryId, accountId, debtId, importBatchId, externalTradeNo',
      ledgerEntries: 'id, transactionId, accountId, date',
      debts: 'id, direction, status, dueDate',
      debtRepayments: 'id, debtId, date',
      budgets: 'id, month',
      importBatches: 'id, createdAt',
      invoices: 'id, transactionId, status, issueDate, createdAt',
      invoiceHeaders: 'id, createdAt',
      fixedPlans: 'id, cycle, createdAt',
      consumables: 'id, status, openedDate, createdAt',
      gearItems: 'id, status, purchaseDate, createdAt',
      drinkLogs: 'id, date, consumedAt, category, linkedTransactionId, createdAt',
      wishlistItems: 'id, status, unlockDate, createdAt',
      sleepRecords: 'id, date, fallAsleepAt, createdAt',
      careRoutines: 'id, sortOrder, createdAt',
      todoItems: 'id, category, kind, status, dueDate, updatedAt',
      dailyCheckIns: 'date, updatedAt',
      settings: 'key'
    });

    this.installRevisionHooks();
  }

  private emitRevisionBump(): void {
    this._dataRevision += 1;
    const rev = this._dataRevision;
    for (const listener of this._revisionListeners) {
      try {
        listener(rev);
      } catch {
        // 隔离订阅者异常，防止影响数据库正常写入
      }
    }
  }

  private scheduleRevisionBump(): void {
    if (this._suppressRevisionDepth > 0) return;
    const tx = Dexie.currentTransaction;
    if (tx) {
      // 同一事务多次写入去重，且仅在事务真正 commit 完成后递增（回滚事务不触发）
      if (this._trackedTransactions.has(tx)) return;
      this._trackedTransactions.add(tx);
      tx.on('complete', () => {
        if (this._suppressRevisionDepth > 0) return;
        this.emitRevisionBump();
      });
      return;
    }
    if (!this._pendingUnscopedBump) {
      this._pendingUnscopedBump = true;
      queueMicrotask(() => {
        this._pendingUnscopedBump = false;
        if (this._suppressRevisionDepth > 0) return;
        this.emitRevisionBump();
      });
    }
  }

  private installRevisionHooks(): void {
    const isIgnoredSettingKey = (key: unknown): boolean => {
      const k = String(key ?? '');
      return k === 'cloudSyncConfig' || k === 'aiConfig' || k === 'careRoutinesSeeded';
    };

    for (const table of this.tables) {
      if (table.name === 'settings') {
        table.hook('creating', (primKey, obj: SettingRecord) => {
          if (isIgnoredSettingKey(primKey ?? obj?.key)) return;
          this.scheduleRevisionBump();
        });
        table.hook('updating', (_mods, primKey, obj: SettingRecord) => {
          if (isIgnoredSettingKey(primKey ?? obj?.key)) return;
          this.scheduleRevisionBump();
        });
        table.hook('deleting', (primKey, obj: SettingRecord) => {
          if (isIgnoredSettingKey(primKey ?? obj?.key)) return;
          this.scheduleRevisionBump();
        });
      } else {
        table.hook('creating', () => {
          this.scheduleRevisionBump();
        });
        table.hook('updating', () => {
          this.scheduleRevisionBump();
        });
        table.hook('deleting', () => {
          this.scheduleRevisionBump();
        });
      }
    }
  }

  public getDataRevision(): number {
    return this._dataRevision;
  }

  public subscribeDataRevision(listener: (rev: number) => void): () => void {
    this._revisionListeners.add(listener);
    return () => {
      this._revisionListeners.delete(listener);
    };
  }

  public async withRevisionSuppressed<T>(fn: () => Promise<T>): Promise<T> {
    this._suppressRevisionDepth += 1;
    try {
      return await fn();
    } finally {
      this._suppressRevisionDepth = Math.max(0, this._suppressRevisionDepth - 1);
    }
  }
}

export const db = new QingJiDB();

export function getDataRevision(targetDb: QingJiDB = db): number {
  return targetDb.getDataRevision();
}

export function subscribeDataRevision(
  listener: (rev: number) => void,
  targetDb: QingJiDB = db
): () => void {
  return targetDb.subscribeDataRevision(listener);
}

export function withRevisionSuppressed<T>(
  fn: () => Promise<T>,
  targetDb: QingJiDB = db
): Promise<T> {
  return targetDb.withRevisionSuppressed(fn);
}

let initPromise: Promise<void> | null = null;

export async function ensureDatabaseInitialized(targetDb: QingJiDB = db): Promise<void> {
  if (targetDb === db && initPromise) {
    return initPromise;
  }

  const run = async () => {
    await targetDb.withRevisionSuppressed(async () => {
      await targetDb.transaction(
        'rw',
        [targetDb.accounts, targetDb.categories, targetDb.transactions, targetDb.budgets, targetDb.careRoutines, targetDb.settings],
        async () => {
        const accountCount = await targetDb.accounts.count();
        if (accountCount === 0) {
          await targetDb.accounts.bulkPut(DEFAULT_ACCOUNTS);
        }

        const existingCats = await targetDb.categories.toArray();
        if (existingCats.length === 0) {
          await targetDb.categories.bulkPut(DEFAULT_CATEGORIES);
        } else {
          // 检测是否仍为旧版平级分类（没有任何带 parentId 的预设二级分类）
          const hasHierarchy = existingCats.some((c) => Boolean(c.parentId) && !c.isSystem);
          if (!hasHierarchy) {
            // 1. 写入全部新的一二级预设分类（含系统分类 parentId 更新）
            await targetDb.categories.bulkPut(DEFAULT_CATEGORIES);

            // 2. 将历史交易中的旧预设分类 ID 平滑映射到对应的新二级分类
            const allTxs = await targetDb.transactions.toArray();
            const updatedTxs = allTxs
              .filter((t) => t.categoryId && LEGACY_CATEGORY_ID_MAP[t.categoryId])
              .map((t) => ({ ...t, categoryId: LEGACY_CATEGORY_ID_MAP[t.categoryId!] }));
            if (updatedTxs.length > 0) {
              await targetDb.transactions.bulkPut(updatedTxs);
            }

            // 3. 将历史预算中的旧分类 ID 平滑迁移
            const allBudgets = await targetDb.budgets.toArray();
            for (const b of allBudgets) {
              const mapped = LEGACY_CATEGORY_ID_MAP[b.categoryId];
              if (mapped) {
                await targetDb.budgets.delete(b.id);
                await targetDb.budgets.put({
                  ...b,
                  id: `${b.month}:${mapped}`,
                  categoryId: mapped
                });
              }
            }

            // 4. 清理旧的预设平级分类（保留用户自己额外新建的自定义分类，归入对应“其他”大类下）
            const legacyIds = Object.keys(LEGACY_CATEGORY_ID_MAP);
            await targetDb.categories.bulkDelete(legacyIds);

            const customOldCats = existingCats.filter(
              (c) => !c.isSystem && !LEGACY_CATEGORY_ID_MAP[c.id] && !DEFAULT_CATEGORIES.some((d) => d.id === c.id)
            );
            for (const customCat of customOldCats) {
              await targetDb.categories.put({
                ...customCat,
                parentId: customCat.type === 'expense' ? 'cat_p_other' : 'cat_p_inc_other'
              });
            }
          } else {
            // 确保系统利息分类始终存在且带正确 parentId
            for (const sysCat of DEFAULT_CATEGORIES.filter((c) => c.isSystem)) {
              const exists = await targetDb.categories.get(sysCat.id);
              if (!exists || !exists.parentId) {
                await targetDb.categories.put(sysCat);
              }
            }
          }
        }

        const pref = await targetDb.settings.get('preferences');
        if (!pref) {
          await targetDb.settings.put({ key: 'preferences', value: DEFAULT_PREFERENCES });
        }
        const aiConf = await targetDb.settings.get('aiConfig');
        if (!aiConf) {
          await targetDb.settings.put({ key: 'aiConfig', value: DEFAULT_AI_CONFIG });
        }
        const cloudConf = await targetDb.settings.get('cloudSyncConfig');
        if (!cloudConf) {
          await targetDb.settings.put({ key: 'cloudSyncConfig', value: DEFAULT_CLOUD_SYNC_CONFIG });
        }
        const careSeeded = await targetDb.settings.get('careRoutinesSeeded');
        if (!careSeeded) {
          const existingCare = await targetDb.careRoutines.count();
          if (existingCare === 0) {
            const now = Date.now();
            await targetDb.careRoutines.bulkPut([
              {
                id: 'care_underwear',
                name: '洗内裤',
                icon: 'droplets',
                intervalDays: 1,
                logs: [],
                isArchived: false,
                sortOrder: 1,
                note: '建议每日换洗',
                createdAt: now,
                updatedAt: now
              },
              {
                id: 'care_socks',
                name: '洗袜子',
                icon: 'footprints',
                intervalDays: 2,
                logs: [],
                isArchived: false,
                sortOrder: 2,
                note: '建议 1–2 天清洗一次',
                createdAt: now,
                updatedAt: now
              },
              {
                id: 'care_clothes',
                name: '洗衣服',
                icon: 'shirt',
                intervalDays: 4,
                logs: [],
                isArchived: false,
                sortOrder: 3,
                note: '常规衣物清洗周期',
                createdAt: now,
                updatedAt: now
              }
            ]);
          }
          await targetDb.settings.put({ key: 'careRoutinesSeeded', value: true });
        }
      }
      );
    });
  };

  if (targetDb === db) {
    initPromise = run().catch((err) => {
      initPromise = null;
      throw err;
    });
    return initPromise;
  }

  return run();
}

export async function getPreferences(targetDb: QingJiDB = db): Promise<AppPreferences> {
  const rec = await targetDb.settings.get('preferences');
  if (!rec || typeof rec.value !== 'object' || rec.value === null) {
    return { ...DEFAULT_PREFERENCES };
  }
  return { ...DEFAULT_PREFERENCES, ...(rec.value as Partial<AppPreferences>) };
}

export async function savePreferences(
  patch: Partial<AppPreferences>,
  targetDb: QingJiDB = db
): Promise<AppPreferences> {
  const current = await getPreferences(targetDb);
  const next = { ...current, ...patch };
  await targetDb.settings.put({ key: 'preferences', value: next });
  return next;
}

let sessionOnlyApiKey = '';

export function getSessionApiKey(): string {
  return sessionOnlyApiKey;
}

export function setSessionApiKey(key: string): void {
  sessionOnlyApiKey = key;
}

export async function getAIConfig(targetDb: QingJiDB = db): Promise<AIConfig> {
  const rec = await targetDb.settings.get('aiConfig');
  const stored: AIConfig =
    rec && typeof rec.value === 'object' && rec.value !== null
      ? { ...DEFAULT_AI_CONFIG, ...(rec.value as Partial<AIConfig>) }
      : { ...DEFAULT_AI_CONFIG };

  if (stored.keyStorageMode === 'session') {
    return { ...stored, apiKey: sessionOnlyApiKey };
  }
  return stored;
}

export async function saveAIConfig(
  config: AIConfig,
  targetDb: QingJiDB = db
): Promise<AIConfig> {
  if (config.keyStorageMode === 'session') {
    sessionOnlyApiKey = config.apiKey;
    const toStore: AIConfig = { ...config, apiKey: '' };
    await targetDb.settings.put({ key: 'aiConfig', value: toStore });
    return config;
  }

  sessionOnlyApiKey = '';
  await targetDb.settings.put({ key: 'aiConfig', value: config });
  return config;
}

export async function getCloudSyncConfig(targetDb: QingJiDB = db): Promise<CloudSyncConfig> {
  const rec = await targetDb.settings.get('cloudSyncConfig');
  if (!rec || typeof rec.value !== 'object' || rec.value === null) {
    return { ...DEFAULT_CLOUD_SYNC_CONFIG };
  }
  return { ...DEFAULT_CLOUD_SYNC_CONFIG, ...(rec.value as Partial<CloudSyncConfig>) };
}

export async function saveCloudSyncConfig(
  patch: Partial<CloudSyncConfig>,
  targetDb: QingJiDB = db
): Promise<CloudSyncConfig> {
  const current = await getCloudSyncConfig(targetDb);
  const next: CloudSyncConfig = { ...current, ...patch };
  await targetDb.settings.put({ key: 'cloudSyncConfig', value: next });
  return next;
}

export async function getCustomDrinkPresets(targetDb: QingJiDB = db): Promise<CustomDrinkPreset[]> {
  const rec = await targetDb.settings.get('customDrinkPresets');
  if (!rec || !Array.isArray(rec.value)) return [];
  return rec.value as CustomDrinkPreset[];
}

export async function saveCustomDrinkPresets(
  presets: CustomDrinkPreset[],
  targetDb: QingJiDB = db
): Promise<CustomDrinkPreset[]> {
  await targetDb.settings.put({ key: 'customDrinkPresets', value: presets });
  return presets;
}

export async function getMerchantAliasRules(targetDb: QingJiDB = db): Promise<MerchantAliasRule[]> {
  const rec = await targetDb.settings.get('merchantAliasRules');
  if (!rec || !Array.isArray(rec.value)) return [];
  return rec.value as MerchantAliasRule[];
}

export async function saveMerchantAliasRules(
  rules: MerchantAliasRule[],
  targetDb: QingJiDB = db
): Promise<MerchantAliasRule[]> {
  await targetDb.settings.put({ key: 'merchantAliasRules', value: rules });
  return rules;
}

export async function getDrinkResistLogs(targetDb: QingJiDB = db): Promise<DrinkResistLog[]> {
  const rec = await targetDb.settings.get('drinkResistLogs');
  if (!rec || !Array.isArray(rec.value)) return [];
  return rec.value as DrinkResistLog[];
}

export async function saveDrinkResistLogs(
  logs: DrinkResistLog[],
  targetDb: QingJiDB = db
): Promise<DrinkResistLog[]> {
  await targetDb.settings.put({ key: 'drinkResistLogs', value: logs });
  return logs;
}

export async function getAutoBookkeepingRules(targetDb: QingJiDB = db): Promise<AutoBookkeepingRule[]> {
  const rec = await targetDb.settings.get('autoBookkeepingRules');
  if (!rec || !Array.isArray(rec.value)) return [];
  return rec.value as AutoBookkeepingRule[];
}

export async function saveAutoBookkeepingRules(
  rules: AutoBookkeepingRule[],
  targetDb: QingJiDB = db
): Promise<AutoBookkeepingRule[]> {
  await targetDb.settings.put({ key: 'autoBookkeepingRules', value: rules });
  return rules;
}

export interface StorageHealth {
  supported: boolean;
  persisted: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
}

export async function checkStoragePersistence(): Promise<StorageHealth> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return { supported: false, persisted: false, usageBytes: null, quotaBytes: null };
  }

  let persisted = false;
  try {
    if (typeof navigator.storage.persisted === 'function') {
      persisted = await navigator.storage.persisted();
    }
    if (!persisted && typeof navigator.storage.persist === 'function') {
      persisted = await navigator.storage.persist();
    }
  } catch {
    persisted = false;
  }

  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  try {
    if (typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      usageBytes = typeof est.usage === 'number' ? est.usage : null;
      quotaBytes = typeof est.quota === 'number' ? est.quota : null;
    }
  } catch {
    // 忽略部分浏览器不支持 estimate
  }

  return { supported: true, persisted, usageBytes, quotaBytes };
}
