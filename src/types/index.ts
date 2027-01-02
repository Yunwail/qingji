export type AccountType = 'asset' | 'liability';

export type AccountSubType = 'cash' | 'wechat' | 'alipay' | 'bank' | 'credit' | 'other';

export type CategoryType = 'expense' | 'income';

export type TransactionType =
  | 'expense'
  | 'income'
  | 'transfer'
  | 'refund'
  | 'lend'
  | 'borrow'
  | 'repay_in'
  | 'repay_out'
  | 'adjustment';

export type ReimburseStage = 'unbilled' | 'waiting_invoice' | 'submitted';

export type TransactionSource = 'manual' | 'ai' | 'wechat' | 'alipay' | 'jinsha' | 'csv' | 'debt' | 'system';

export type DebtDirection = 'lend' | 'borrow';
export type DebtStatus = 'active' | 'settled';

export const TOTAL_BUDGET_CATEGORY_ID = '__TOTAL__';

export const SYSTEM_CATEGORY_IDS = {
  DEBT_INTEREST_EXPENSE: 'sys_debt_interest_expense',
  DEBT_INTEREST_INCOME: 'sys_debt_interest_income'
} as const;

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  subType: AccountSubType;
  /** 初始余额（单位：分）。负债账户欠款存负数，例如欠 3000 元存 -300000 */
  initialBalanceCents: number;
  icon: string;
  color: string;
  includeInNetWorth: boolean;
  isArchived: boolean;
  sortOrder: number;
}

export interface Category {
  id: string;
  name: string;
  type: CategoryType;
  /** 一级分类为空/undefined；二级分类指向对应一级分类的 id */
  parentId?: string;
  icon: string;
  color: string;
  isSystem?: boolean;
  isArchived: boolean;
  sortOrder: number;
}

export interface Transaction {
  id: string;
  type: TransactionType;
  /** 全局恒为非负整数（单位：分）；adjustment 正负方向由 LedgerEntry.deltaCents 决定 */
  amountCents: number;
  /** 仅 repay_in / repay_out 使用：本次还款本金（分） */
  principalCents?: number;
  /** 仅 repay_in / repay_out 使用：本次还款利息（分） */
  interestCents?: number;
  categoryId?: string;
  /** 不联动真实账户的借贷/还款可为 null */
  accountId: string | null;
  toAccountId?: string | null;
  /** 记账归属日期，纯字符串 YYYY-MM-DD，杜绝时区偏移 */
  date: string;
  /** 可选时间 HH:mm */
  time?: string;
  /** 可选：商户 / 品牌 / 食堂 / 软件游戏名称（独立于专项事件 tags） */
  merchant?: string;
  note: string;
  /** 可选：自定义专项事件标签，例如 ["云南旅行", "618"]（不含前导 #） */
  tags?: string[];
  source: TransactionSource;
  debtId?: string;
  importBatchId?: string;
  /** 待报销垫付单状态（仅用于 cat_s_other_reimburse 支出单） */
  reimburseStatus?: 'pending' | 'reimbursed';
  /** 未报销前的细粒度进度标记：unbilled=未开票 / waiting_invoice=等待开票 / submitted=已提交报销 */
  reimburseStage?: ReimburseStage;
  /** 已报销时关联的报销到账退款流水 ID */
  reimburseTxId?: string;
  /** 稀疏索引：无外部单号时必须为 undefined，有单号时存 "${platform}:${tradeNo}" */
  externalTradeNo?: string;
  importHash?: string;
  /** 拆分记账共享分组 ID（同一次拆账产生的多笔子交易共享同一 ID） */
  splitGroupId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface LedgerEntry {
  id: string;
  transactionId: string;
  accountId: string;
  /** 有符号整数（单位：分）：正数为转入/增加，负数为转出/减少 */
  deltaCents: number;
  date: string;
}

export interface Debt {
  id: string;
  direction: DebtDirection;
  person: string;
  principalCents: number;
  /** 由 debtRepayments 聚合重算得出，禁止增量加减 */
  settledPrincipalCents: number;
  /** 由 debtRepayments 聚合重算得出 */
  settledInterestCents: number;
  date: string;
  dueDate?: string;
  status: DebtStatus;
  accountId: string | null;
  transactionId: string | null;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface DebtRepayment {
  id: string;
  debtId: string;
  principalCents: number;
  interestCents: number;
  date: string;
  accountId: string | null;
  transactionId: string;
  note: string;
  createdAt: number;
}

export interface Budget {
  /** 确定性主键 "${month}:${categoryId}" */
  id: string;
  /** "YYYY-MM" 或 "default" */
  month: string;
  /** 分类 ID，总预算使用 TOTAL_BUDGET_CATEGORY_ID ('__TOTAL__') */
  categoryId: string;
  amountCents: number;
}

export interface ImportBatch {
  id: string;
  platform: 'wechat' | 'alipay' | 'jinsha' | 'csv';
  fileName: string;
  importedCount: number;
  skippedCount: number;
  totalAmountCents: number;
  createdAt: number;
}

export interface SettingRecord {
  key: string;
  value: unknown;
}

export type MerchantGroup = 'canteen' | 'restaurant' | 'brand' | 'software_game' | 'other';

export interface MerchantAliasRule {
  alias: string;
  canonical: string;
  group?: MerchantGroup;
}

export type AutoRuleMatchField = 'merchant' | 'note' | 'both';
export type AutoRuleTxType = 'all' | 'expense' | 'income';

export interface AutoBookkeepingRule {
  id: string;
  name: string;
  /** 支持用 "|" 分隔多个关键词，大小写不敏感子串匹配 */
  keyword: string;
  matchField: AutoRuleMatchField;
  txType: AutoRuleTxType;
  canonicalMerchant?: string;
  categoryId?: string;
  tags?: string[];
  /** 仅支出生效：自动标记为待报销（pending）及可选初始阶段 */
  markReimburse?: boolean;
  reimburseStage?: ReimburseStage;
  enabled: boolean;
  priority: number;
  createdAt: number;
  updatedAt: number;
}

export interface DailyCheckIn {
  /** 主键：本地日期 YYYY-MM-DD，每天至多 1 条 */
  date: string;
  /** 1-5 整数 */
  energyScore: 1 | 2 | 3 | 4 | 5;
  /** 1-5 整数 */
  moodScore: 1 | 2 | 3 | 4 | 5;
  /** 可选轻量状态标签（如 论文顺、熬夜、约会、疲惫），最多 4 个 */
  tags?: string[];
  /** 可选一句话微日志（限 80 字） */
  note?: string;
  updatedAt: number;
}

export type ThemeMode = 'light' | 'dark' | 'system';

export type WorkbenchQuickActionId =
  | 'record_expense'
  | 'ai_quick'
  | 'add_drink'
  | 'add_todo'
  | 'supplement_checkin'
  | 'sleep_import'
  | 'care_checkin'
  | 'reimburse_center'
  | 'fixed_plans'
  | 'ledger_stats';

export type WorkbenchWidgetId = 'budget' | 'caffeine' | 'todo' | 'reimburse';

export interface AppPreferences {
  theme: ThemeMode;
  includeDebtsInNetWorth: boolean;
  hideAmounts?: boolean;
  /** 科研人/研究生小巧思彩蛋开关（默认开启，可随时关闭恢复纯商务风） */
  scholarMode?: boolean;
  /** 咖啡因代谢半衰期（小时，默认 5.0h） */
  caffeineHalfLifeHours?: number;
  /** 每日咖啡因推荐上限（mg，默认 400mg） */
  caffeineDailyLimitMg?: number;
  /** 睡前安睡残余阈值（mg，默认 50mg） */
  caffeineSleepThresholdMg?: number;
  /** 目标入睡时间 HH:mm（默认 01:00） */
  caffeineBedtime?: string;
  /** 每周红灯高糖/不健康饮品配额上限（杯/周，默认 2） */
  weeklyUnhealthyDrinkLimit?: number;
  /** 每日游离糖参考上限（g/天，默认 25，WHO 参考线） */
  dailySugarLimitG?: number;
  /** 是否将黄灯（代糖/轻负担）饮品一并计入红灯管控配额与连胜判定（默认 false） */
  countModerateAsUnhealthy?: boolean;
  /** 个人工作台常用快捷动作（4~6 项，支持自定义排序） */
  workbenchQuickActions?: WorkbenchQuickActionId[];
  /** 个人工作台隐藏的 2x2 核心信息速览卡 */
  workbenchHiddenWidgets?: WorkbenchWidgetId[];
  lastBackupAt: number | null;
  lastBackupTxCount: number;
}

export type AIKeyStorageMode = 'local' | 'session';

export interface AIConfig {
  presetId: string;
  baseUrl: string;
  model: string;
  supportsVision: boolean;
  keyStorageMode: AIKeyStorageMode;
  /** 仅在 keyStorageMode === 'local' 时持久化到 IndexedDB；备份导出时强制剔除 */
  apiKey: string;
}

export interface CloudSyncConfig {
  enabled: boolean;
  autoBackup: boolean;
  /** GitHub Personal Access Token（仅需 gist 权限），仅保存在本机 IndexedDB，绝不上传至云端备份文件 */
  token: string;
  gistId: string;
  lastSyncAt: number | null;
  lastSyncStatus: 'idle' | 'success' | 'error' | 'conflict';
  lastSyncMessage: string;
  /** 上次成功同步/拉取时云端 Gist 的 ETag（用于 If-None-Match 零流量冲突预检） */
  lastRemoteEtag?: string;
  /** 上次成功同步/拉取时云端 Gist 的 updated_at（配合 ETag 二次校验防止弱 ETag 轮换误报） */
  lastRemoteUpdatedAt?: string;
  /** 上次成功推送或拉取对齐的备份内容 SHA-256 校验和（用于内容级防误报自愈） */
  lastPushedChecksum?: string;
  /** 本次正在发送但尚未收到响应的备份校验和（防止弱网 PATCH 已落盘但客户端断连导致自己冲突自己） */
  inFlightPushChecksum?: string;
  /** 当前冲突状态是否已经过远端内容 checksum 核验（未核验的旧版遗留冲突允许自愈一次） */
  conflictVerified?: boolean;
  /** 最近一次备份 JSON 的字节大小（用于 5MB 提示 / 8MB 警告） */
  lastBackupBytes?: number;
  /** 检测到云端冲突时的远端 updated_at */
  conflictRemoteUpdatedAt?: string;
}

export type InvoiceStatus = 'unused' | 'submitted' | 'reimbursed';

export interface Invoice {
  id: string;
  /** 关联的待报销或普通消费账单 ID，支持订单 <-> 发票双向定位 */
  transactionId?: string;
  title: string;
  invoiceNo?: string;
  amountCents: number;
  issueDate: string;
  sellerName?: string;
  headerId?: string;
  status: InvoiceStatus;
  fileName: string;
  mimeType: string;
  /** 本地 DataURL（图片自动高清压缩，PDF 直接存储供离线预览/下载） */
  fileDataUrl: string;
  fileSizeBytes: number;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface InvoiceHeader {
  id: string;
  name: string;
  type: 'company' | 'personal';
  taxId?: string;
  bankName?: string;
  bankAccount?: string;
  address?: string;
  phone?: string;
  email?: string;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export type FixedPlanCycle = 'monthly' | 'quarterly' | 'yearly';

export interface FixedExpensePlan {
  id: string;
  name: string;
  /** 单期金额（单位：分） */
  amountCents: number;
  cycle: FixedPlanCycle;
  categoryId: string;
  accountId?: string;
  /** 年付/季付时的预期月份 1~12（选填） */
  dueMonth?: number;
  /** 每期扣款/缴费日 1~31（选填） */
  dueDay?: number;
  /** 可选：默认商户/平台（如 DeepSeek / UU加速器 / 中国移动） */
  merchant?: string;
  /** 最近一次通过一键入账记录的周期键（如 2026-12 / 2026-Q4 / 2026） */
  lastRecordedPeriod?: string;
  /** 最近一次通过一键入账记录的时间戳（毫秒） */
  lastRecordedAt?: number;
  /** 最近一次通过一键入账生成的流水 ID（用于删流水时自动回退本期已记状态） */
  lastRecordedTxId?: string;
  isActive: boolean;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export type ConsumableTrackingMode = 'daily' | 'usage';
export type ConsumableStatus = 'unopened' | 'in_use' | 'finished';
export type SupplementScheduleType = 'daily' | 'prn';
export type SupplementTimeSlot = 'morning' | 'noon' | 'evening' | 'bedtime' | 'any';

export interface ConsumableHealthPlan {
  /** daily: 每日固定计划（计入每日打卡与依从率）；prn: 按需服用（如退烧/止痛/褪黑素，不拉低全勤率） */
  scheduleType: SupplementScheduleType;
  /** 每日计划服用次数（1/2/3） */
  timesPerDay: number;
  /** 每次服用单位数量（如 1 粒、2 粒，打卡一次自动扣减该数量） */
  dosePerTime: number;
  /** 剂量单位（如 粒 / 片 / 袋 / 滴 / 勺 / 喷） */
  unitName: string;
  /** 建议服用时段标签 */
  timeSlots: SupplementTimeSlot[];
}

export interface ConsumableCaffeineSync {
  enabled: boolean;
  /** 每次使用摄入的咖啡因含量（mg），例如 1 颗浓缩液 90mg、1 条速溶 65mg */
  caffeineMgPerUse: number;
  /** 每次冲泡/饮用参考容量（ml），例如 250ml */
  volumeMlPerUse: number;
  /** 对应饮品分类（默认 coffee） */
  drinkCategory: DrinkCategory;
  /** 同步写入饮品记录的默认健康分级（默认 clean） */
  healthTier?: DrinkHealthTier;
  /** 每次使用含游离糖克数（g，默认 0） */
  sugarG?: number;
}

export interface ConsumableUsageLog {
  id: string;
  date: string;
  /** 可选精确打卡时刻 HH:mm（便于按需用药与多次服药回溯） */
  time?: string;
  /** 可选关联时段 */
  slot?: SupplementTimeSlot;
  count: number;
  /** 若该次使用同步生成了咖啡因记录，保存其 DrinkLog ID 便于撤回联动删除 */
  linkedDrinkLogId?: string;
  note?: string;
  createdAt: number;
}

export interface ConsumableItem {
  id: string;
  name: string;
  categoryLabel: string;
  /** 总花费金额（整数分） */
  totalAmountCents: number;
  /** daily: 按天计日均；usage: 按次计单次成本（同时展示日均） */
  trackingMode: ConsumableTrackingMode;
  status: ConsumableStatus;
  purchaseDate: string;
  openedDate?: string;
  finishedDate?: string;
  /** 可选：保质期/过期日期 YYYY-MM-DD（30天内自动临期提醒） */
  expiryDate?: string;
  /** 可选：总份数/总次数（如 30 片日抛、60 粒维生素、20 次私教课） */
  totalUnits?: number;
  /** 可选：当前目测余量百分比 0~100（如 100 / 75 / 50 / 25 / 10），用于反推预计总次数与空瓶日期 */
  remainingPercent?: number;
  remainingUpdatedDate?: string;
  /** 可选：每周习惯使用次数（如每天2次=14、每周3次=3），不手动打卡时自动估算每次成本 */
  habitUsesPerWeek?: number;
  usedCount: number;
  usageLogs: ConsumableUsageLog[];
  /** 可选：是否同步到「健康 → 补剂/药箱」参与每日打卡与药箱管理 */
  syncToHealth?: boolean;
  /** 可选：同步到健康时的服用计划（每日/按需、频次、每次剂量、时段） */
  healthPlan?: ConsumableHealthPlan;
  /** 可选：速溶咖啡/浓缩咖啡液/茶包等每次使用同步咖啡因摄入的配置 */
  caffeineSync?: ConsumableCaffeineSync;
  /** 可选：关联消费账单 ID */
  transactionId?: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export type GearStatus = 'active' | 'idle' | 'sold' | 'retired';

export interface GearExtraCost {
  id: string;
  title: string;
  /** 追加配件/保养/维修金额（整数分） */
  amountCents: number;
  date: string;
  transactionId?: string;
  createdAt: number;
}

export interface GearUsageLog {
  id: string;
  date: string;
  count: number;
  note?: string;
  createdAt: number;
}

export interface GearItem {
  id: string;
  name: string;
  categoryLabel: string;
  /** 初始购入金额（整数分） */
  purchasePriceCents: number;
  /** 购买/启用日期 YYYY-MM-DD */
  purchaseDate: string;
  /** active: 服役中；idle: 闲置吃灰；sold: 已出二手；retired: 已退役报废 */
  status: GearStatus;
  /** 退役 / 售出 / 停用日期 YYYY-MM-DD（非服役中时以此日定格持有天数） */
  retiredDate?: string;
  /** 二手出掉回血金额（整数分） */
  resalePriceCents?: number;
  /** 可选：出二手回血同步记账的收入交易 ID */
  resaleTransactionId?: string;
  /** 可选：质保截止日期 YYYY-MM-DD（30天内临近过保提醒） */
  warrantyEndDate?: string;
  /** 可选：目标日均成本（整数分，例如 ¥5/天 = 500） */
  targetDailyCents?: number;
  /** 可选：目标服役天数（例如 3年 = 1095） */
  targetDays?: number;
  /** 后续追加配件 / 保养 / 维修费用列表 */
  extraCosts: GearExtraCost[];
  /** 可选：按次使用计数（如自行车骑行次数、相机出勤次数） */
  usedCount: number;
  usageLogs: GearUsageLog[];
  /** 可选：购入时同步记账的消费交易 ID */
  transactionId?: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export type DrinkCategory =
  | 'soda_bottled' // 碳酸 / 瓶装饮料（无糖可乐等）
  | 'coffee'       // 连锁咖啡 / 自冲咖啡
  | 'milk_tea'     // 连锁奶茶 / 果茶 / 轻乳茶
  | 'tea'          // 纯茶 / 瓶装茶饮
  | 'energy'       // 功能饮料
  | 'caffeine_free'; // 无咖啡因饮品

export type DrinkHealthTier = 'clean' | 'moderate' | 'unhealthy';
export type DrinkSugarLevel = 'none' | 'low' | 'half' | 'full';

export interface DrinkResistLog {
  id: string;
  /** 日期 YYYY-MM-DD */
  date: string;
  /** 忍住没喝的原饮品名称 */
  drinkName: string;
  /** 少摄入估算游离糖（g） */
  savedSugarG: number;
  /** 省下估算金额（整数分） */
  savedPriceCents: number;
  /** 可选：降级替代方案（如 "无糖可乐" 或 "白水/纯茶"） */
  replacedWith?: string;
  createdAt: number;
}

export interface DrinkLog {
  id: string;
  name: string;
  brand?: string;
  category: DrinkCategory;
  /** 摄入日期 YYYY-MM-DD */
  date: string;
  /** 精确到分钟的饮用时间 HH:mm */
  time: string;
  /** 本地精确饮用时间戳（毫秒），用于跨天咖啡因药代动力学实时曲线 */
  consumedAt: number;
  /** 咖啡因含量（mg，允许 0） */
  caffeineMg: number;
  /** 饮品容量（ml） */
  volumeMl: number;
  /** 本杯金额（整数分，0 表示免费/未计费） */
  priceCents: number;
  /** 可选：饮品健康红/黄/绿分级（旧记录为空时由服务层按名称/品类实时推断） */
  healthTier?: DrinkHealthTier;
  /** 可选：估算游离糖含量（g） */
  sugarG?: number;
  /** 可选：现制饮品糖度档位 */
  sugarLevel?: DrinkSugarLevel;
  /** 可选：同步生成的消费交易 ID */
  linkedTransactionId?: string;
  /** 可选：来自速溶/浓缩液等消耗品打卡联动时对应的消耗品 ID */
  linkedConsumableId?: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface CustomDrinkPreset {
  id: string;
  name: string;
  brand?: string;
  category: DrinkCategory;
  caffeineMg: number;
  volumeMl: number;
  defaultPriceCents: number;
  healthTier?: DrinkHealthTier;
  sugarG?: number;
  sugarLevel?: DrinkSugarLevel;
  note?: string;
  createdAt: number;
}

export type WishlistStatus = 'cooling' | 'purchased' | 'dropped';
export type WishlistTargetType = 'gear' | 'consumable' | 'expense';

export interface WishlistItem {
  id: string;
  name: string;
  /** 预估价格（整数分） */
  estimatedPriceCents: number;
  /** 购买后预计流转目标：装备资产 / 消耗品 / 普通消费 */
  targetType: WishlistTargetType;
  categoryLabel?: string;
  /** 冷静期天数（如 3 / 7 / 14 / 30） */
  coolingDays: number;
  /** 可选：预期使用天数（用于试算日均成本，如 730 天 = 2 年） */
  expectedUseDays?: number;
  /** 开始冷静日期 YYYY-MM-DD */
  startDate: string;
  /** 冷静解禁日期 YYYY-MM-DD */
  unlockDate: string;
  status: WishlistStatus;
  /** 拔草或拿下日期 YYYY-MM-DD */
  decidedDate?: string;
  linkedGearId?: string;
  linkedConsumableId?: string;
  linkedTransactionId?: string;
  reason: string;
  createdAt: number;
  updatedAt: number;
}

export type HRCurveType = 'hammock' | 'downward_slope' | 'early_dip' | 'elevated' | 'fragmented';
export type SleepConfounder = 'ddl' | 'exercise' | 'alcohol' | 'illness' | 'stress' | 'late_meal';
export type SleepSource = 'huawei_img2' | 'huawei_export' | 'manual';

export interface SleepStageSegment {
  /** 相对入睡开始的偏移分钟（0 ~ totalSleepMinutes） */
  startMin: number;
  endMin: number;
  stage: 'deep' | 'light' | 'rem' | 'awake';
}

export interface SleepHRPoint {
  /** 相对入睡开始的偏移分钟 */
  offsetMin: number;
  bpm: number;
}

export interface SleepRecord {
  id: string;
  /** 醒来所属日期 YYYY-MM-DD（与华为运动健康「睡眠」日视图日期一致） */
  date: string;
  /** 入睡时刻 HH:mm */
  fallAsleepTime: string;
  /** 醒来时刻 HH:mm */
  wakeUpTime: string;
  /** 实际入睡本地时间戳（毫秒），用于精准对齐入睡瞬间的体内咖啡因残余量 */
  fallAsleepAt: number;
  /** 实际醒来本地时间戳（毫秒） */
  wakeUpAt: number;
  /** 夜间总睡眠时长（分钟） */
  totalSleepMinutes: number;
  /** 各阶段占比（0~100 整数）与时长（分钟） */
  deepPct: number;
  lightPct: number;
  remPct: number;
  deepMinutes: number;
  lightMinutes: number;
  remMinutes: number;
  /** 夜间清醒次数（图2黄色峰值数） */
  awakeCount: number;
  /** 深睡连续性（0~100） */
  deepContinuity?: number;
  /** 睡眠客观评分 / 华为评分（0~100） */
  sleepScore?: number;
  /** 夜间心率指标（bpm） */
  minHr?: number;
  maxHr?: number;
  avgHr?: number;
  /** 入睡前 2 小时平均心率（捕捉交感神经降温延迟 / 隐性咖啡因负担） */
  first2hAvgHr?: number;
  /** 深睡期平均心率（排除醒来尖峰干扰） */
  deepSleepAvgHr?: number;
  /** REM 期平均心率 */
  remAvgHr?: number;
  /** 达到最低心率的相对分钟（入睡后多少分钟探底） */
  hrNadirOffsetMin?: number;
  /** 最低心率时刻 HH:mm */
  hrNadirTime?: string;
  /** 心率降温潜伏期（入睡后多少分钟进入低位恢复区） */
  hrDipLatencyMin?: number;
  /** 夜间心率恢复曲线分型（5 型生理形态分型） */
  hrCurveType?: HRCurveType;
  /** 自动分型的可解释形态学依据 */
  hrCurveReason?: string;
  /** 夜间血氧范围（%） */
  minSpo2?: number;
  maxSpo2?: number;
  /** 可选呼吸质量（0~100） */
  breathingQuality?: number;
  /** 压缩后的下采样心率点（约 48 个点） */
  hrSeries?: SleepHRPoint[];
  /** 压缩后的睡眠分期段落 */
  stageSegments?: SleepStageSegment[];
  /** 干扰因子标记 */
  confounders?: SleepConfounder[];
  /** 可选主观体感（1~5） */
  subjectiveFeeling?: number;
  source: SleepSource;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface CareRoutineLog {
  id: string;
  /** 打卡日期 YYYY-MM-DD */
  date: string;
  /** 打卡时刻 HH:mm */
  time: string;
  /** 精确时间戳（毫秒），用于精准计算距上次多久 */
  doneAt: number;
  note?: string;
}

export interface CareRoutineItem {
  id: string;
  name: string;
  /** 图标标识（如 shirt / socks / sparkles / bed / droplets） */
  icon: string;
  /** 建议周期（天），超过该天数触发「隔太久」提醒 */
  intervalDays: number;
  /** 最近打卡时间戳（毫秒，冗余缓存便于快速排序，由 logs 计算同步） */
  lastDoneAt?: number;
  logs: CareRoutineLog[];
  isArchived: boolean;
  sortOrder: number;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export type TodoCategory = 'lab' | 'love' | 'daily' | 'memo';
export type TodoKind = 'todo' | 'memo';
export type TodoStatus = 'open' | 'done';
export type TodoPriority = 'high' | 'normal' | 'low';

export interface TodoChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TodoItem {
  id: string;
  title: string;
  note: string;
  category: TodoCategory;
  kind: TodoKind;
  status: TodoStatus;
  priority: TodoPriority;
  /** 仅 todo 使用，YYYY-MM-DD */
  dueDate?: string;
  /** 可选时刻 HH:mm */
  dueTime?: string;
  /** 是否置顶到工作台「今日聚焦」 */
  pinned?: boolean;
  /** 轻量单层子检查项 */
  checklist?: TodoChecklistItem[];
  /** 可选关联账单 ID（如报销催款） */
  linkedTransactionId?: string;
  completedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface TransactionUnlinkedRefs {
  drinkLogIds?: string[];
  consumableIds?: string[];
  gearPurchaseIds?: string[];
  gearResaleIds?: string[];
  gearExtraCostRefs?: Array<{ gearId: string; extraCostId: string }>;
  invoiceIds?: string[];
  wishlistIds?: string[];
  todoIds?: string[];
  fixedPlanRefs?: Array<{
    planId: string;
    lastRecordedPeriod?: string;
    lastRecordedAt?: number;
  }>;
}

export interface TransactionSnapshot {
  transaction: Transaction;
  ledgerEntries: LedgerEntry[];
  unlinkedRefs?: TransactionUnlinkedRefs;
}

export type AIDraftLinkAction = 'none' | 'drink' | 'gear' | 'consumable';

export interface AIDraftItem {
  id: string;
  kind:
    | 'expense'
    | 'income'
    | 'transfer'
    | 'refund'
    | 'lend'
    | 'borrow'
    | 'repay_in'
    | 'repay_out'
    | 'drink'
    | 'wishlist'
    | 'todo'
    | 'memo'
    | 'health_checkin';
  amountCents: number;
  date: string;
  time?: string;
  categoryId?: string;
  accountId: string | null;
  toAccountId?: string | null;
  person?: string;
  debtId?: string;
  interestCents?: number;
  dueDate?: string;
  reimburseStage?: ReimburseStage;
  merchant?: string;
  tags?: string[];
  /** 若命中自动记账规则，记录命中的规则名称以便在预览卡片上展示 */
  matchedRuleName?: string;
  /** 扩展模块联动：同步记入咖啡因饮品 / 装备资产 / 消耗品 */
  linkAction?: AIDraftLinkAction;
  drinkInfo?: {
    name: string;
    brand?: string;
    category: DrinkCategory;
    caffeineMg: number;
    volumeMl: number;
    healthTier?: DrinkHealthTier;
    sugarG?: number;
    sugarLevel?: DrinkSugarLevel;
  };
  gearInfo?: {
    name: string;
    categoryLabel: string;
  };
  consumableInfo?: {
    name: string;
    categoryLabel: string;
    trackingMode: ConsumableTrackingMode;
    totalUnits?: number;
  };
  wishlistInfo?: {
    name: string;
    coolingDays: number;
    targetType: WishlistTargetType;
    expectedUseDays?: number;
  };
  todoInfo?: {
    title: string;
    category: TodoCategory;
    kind: TodoKind;
    priority: TodoPriority;
    dueDate?: string;
    dueTime?: string;
    pinned?: boolean;
  };
  checkinInfo?: {
    targetType: 'supplement' | 'care';
    targetId?: string;
    targetName: string;
    count?: number;
  };
  note: string;
  confidence: 'high' | 'medium' | 'low';
  warning?: string;
}
