import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Cloud,
  CloudDownload,
  CloudUpload,
  Database,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Loader2,
  Moon,
  Package,
  PieChart,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Store,
  Sun,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  checkStoragePersistence,
  db,
  getAIConfig,
  getAutoBookkeepingRules,
  getCloudSyncConfig,
  getMerchantAliasRules,
  getPreferences,
  saveAIConfig,
  saveCloudSyncConfig,
  saveMerchantAliasRules,
  savePreferences,
  type StorageHealth
} from '../db/database';
import {
  TOTAL_BUDGET_CATEGORY_ID,
  type AIConfig,
  type CategoryType,
  type CloudSyncConfig,
  type MerchantAliasRule,
  type MerchantGroup,
  type ThemeMode
} from '../types';
import { MERCHANT_GROUP_META, MERCHANT_GROUP_ORDER } from '../services/merchantService';
import {
  CLOUD_BACKUP_HARD_WARN_BYTES,
  CLOUD_BACKUP_SOFT_WARN_BYTES,
  CloudSyncConflictError,
  GITHUB_CREATE_TOKEN_URL,
  pullBackupFromGitHubGist,
  pushBackupToGitHubGist,
  testAndDiscoverCloudBackup
} from '../services/cloudSyncService';
import { AI_PRESETS, testAIConnection } from '../services/aiService';
import { buildCategoryTree, createCategory, setCategoryArchived, upsertBudget } from '../services/catalogService';
import { computeFixedPlanSummary } from '../services/fixedPlanService';
import { computeConsumablesOverview } from '../services/consumableService';
import { computeGearOverview } from '../services/gearService';
import { computeBudgetProgress } from '../services/statsService';
import {
  buildExportFileName,
  exportBackupJson,
  exportTransactionsCsv,
  exportTransactionsXlsxBlob,
  restoreBackupJson,
  triggerFileDownload
} from '../services/importExportService';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../utils/money';
import { formatMonthLabel } from '../utils/date';
import { DynamicIcon, SELECTABLE_ICON_NAMES } from '../components/common/DynamicIcon';
import { maskAmount } from '../components/common/PrivacyEyeButton';
import { ImportBillModal } from '../components/settings/ImportBillModal';
import { AutoRulesDrawer } from '../components/settings/AutoRulesDrawer';
import { useModalBackHandler } from '../hooks/useModalBackHandler';

interface SettingsPageProps {
  month: string;
  hideAmounts?: boolean;
  externalDrawer?: 'budget' | 'ai' | 'cloud' | null;
  onClearExternalDrawer?: () => void;
  onClose?: () => void;
  onOpenInvoiceCenter: (tab?: 'invoices' | 'headers') => void;
  onOpenFixedPlans: () => void;
  onOpenConsumables: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  onDataRestored?: () => void | Promise<void>;
  onCloudConflictChange?: (hasConflict: boolean) => void;
  onCheckAppUpdate?: () => void | Promise<void>;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const COLOR_PALETTE = [
  '#10b981', '#f97316', '#3b82f6', '#ec4899', '#8b5cf6', '#ef4444', '#eab308', '#14b8a6', '#6366f1', '#64748b'
];

export function SettingsPage({
  month,
  hideAmounts = false,
  externalDrawer,
  onClearExternalDrawer,
  onClose,
  onOpenInvoiceCenter,
  onOpenFixedPlans,
  onOpenConsumables,
  onThemeChange,
  onDataRestored,
  onCloudConflictChange,
  onCheckAppUpdate,
  onToast
}: SettingsPageProps) {
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const budgets = useLiveQuery(() => db.budgets.toArray(), []) ?? [];
  const txCount = useLiveQuery(() => db.transactions.count(), []) ?? 0;
  const monthTransactions =
    useLiveQuery(
      () => db.transactions.where('date').between(`${month}-01`, `${month}-31`, true, true).toArray(),
      [month]
    ) ?? [];
  const invoiceCount = useLiveQuery(() => db.invoices.count(), []) ?? 0;
  const invoiceHeaderCount = useLiveQuery(() => db.invoiceHeaders.count(), []) ?? 0;
  const fixedPlans = useLiveQuery(() => db.fixedPlans.toArray(), []) ?? [];
  const consumables = useLiveQuery(() => db.consumables.toArray(), []) ?? [];
  const gearItems = useLiveQuery(() => db.gearItems.toArray(), []) ?? [];
  const fixedPlanSummary = useMemo(() => computeFixedPlanSummary(fixedPlans), [fixedPlans]);
  const consumableOverview = useMemo(() => computeConsumablesOverview(consumables), [consumables]);
  const gearOverview = useMemo(() => computeGearOverview(gearItems), [gearItems]);
  const prefs = useLiveQuery(() => getPreferences(), []);
  const cloudConfig = useLiveQuery(() => getCloudSyncConfig(), []);
  const merchantRules = useLiveQuery(() => getMerchantAliasRules(), []) ?? [];
  const autoRules = useLiveQuery(() => getAutoBookkeepingRules(), []) ?? [];

  const [activeDrawer, setActiveDrawer] = useState<
    'budget' | 'category' | 'merchant_alias' | 'auto_rules' | 'ai' | 'cloud' | 'harmony' | null
  >(null);
  const [newAliasFrom, setNewAliasFrom] = useState('');
  const [newAliasTo, setNewAliasTo] = useState('');
  const [newAliasGroup, setNewAliasGroup] = useState<MerchantGroup | ''>('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [storageHealth, setStorageHealth] = useState<StorageHealth | null>(null);

  useEffect(() => {
    void checkStoragePersistence().then(setStorageHealth);
  }, []);

  useEffect(() => {
    if (externalDrawer) {
      setActiveDrawer(externalDrawer);
    }
  }, [externalDrawer]);

  const closeDrawer = () => {
    setActiveDrawer(null);
    onClearExternalDrawer?.();
  };

  useModalBackHandler(Boolean(activeDrawer), closeDrawer, 'settings_drawer');

  // ---------- 预算抽屉状态 ----------
  const [budgetScope, setBudgetScope] = useState<'default' | 'month'>('default');
  const budgetTargetMonth = budgetScope === 'default' ? 'default' : month;
  const budgetProgress = useMemo(
    () => computeBudgetProgress(month, monthTransactions, budgets, categories),
    [month, monthTransactions, budgets, categories]
  );
  const currentBudgetMap = useMemo(
    () => new Map(budgets.filter((b) => b.month === budgetTargetMonth).map((b) => [b.categoryId, b.amountCents])),
    [budgets, budgetTargetMonth]
  );
  const [restoringJson, setRestoringJson] = useState(false);

  // ---------- 分类抽屉状态 ----------
  const [catTab, setCatTab] = useState<CategoryType>('expense');
  const [newCatParentId, setNewCatParentId] = useState<string>('');
  const [newCatName, setNewCatName] = useState('');
  const [newCatIcon, setNewCatIcon] = useState('Utensils');
  const [newCatColor, setNewCatColor] = useState('#10b981');

  // ---------- AI 配置状态 ----------
  const [aiForm, setAiForm] = useState<AIConfig | null>(null);
  const [testingAI, setTestingAI] = useState(false);

  // ---------- GitHub 私有云备份状态 ----------
  const [cloudForm, setCloudForm] = useState<CloudSyncConfig | null>(null);
  const [cloudBusy, setCloudBusy] = useState<'idle' | 'test' | 'push' | 'pull'>('idle');

  useEffect(() => {
    if (activeDrawer === 'ai') {
      void getAIConfig().then(setAiForm);
    } else if (activeDrawer === 'cloud') {
      void getCloudSyncConfig().then(setCloudForm);
    }
  }, [activeDrawer]);

  const needsBackupReminder = (() => {
    if (!prefs) return false;
    if (txCount === 0) return false;
    // 若已启用 GitHub 自动云备份且 7 天内成功同步过，不打扰用户
    if (
      cloudConfig?.enabled &&
      cloudConfig.autoBackup &&
      cloudConfig.lastSyncStatus === 'success' &&
      cloudConfig.lastSyncAt &&
      Date.now() - cloudConfig.lastSyncAt < 7 * 86_400_000
    ) {
      return false;
    }
    if (!prefs.lastBackupAt) return true;
    const daysSince = (Date.now() - prefs.lastBackupAt) / 86_400_000;
    return daysSince >= 30 || txCount - prefs.lastBackupTxCount >= 30;
  })();

  const formatSyncTime = (ts: number | null) => {
    if (!ts) return '尚未同步';
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const handleCloudSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cloudForm) return;
    const trimmedToken = cloudForm.token.trim();
    const saved = await saveCloudSyncConfig({
      ...cloudForm,
      token: trimmedToken,
      enabled: Boolean(trimmedToken)
    });
    setCloudForm(saved);
    onToast(trimmedToken ? 'GitHub 云备份配置已保存' : '已关闭 GitHub 云备份', 'success');
  };

  const handleCloudTest = async () => {
    if (!cloudForm?.token.trim()) {
      onToast('请先粘贴 GitHub Token', 'error');
      return;
    }
    setCloudBusy('test');
    try {
      const res = await testAndDiscoverCloudBackup(cloudForm.token);
      if (res.foundGistId) {
        const refreshed = await getCloudSyncConfig();
        setCloudForm(refreshed);
        onToast('验证通过！已自动发现你之前的私有云备份，可直接拉取恢复或覆盖备份', 'success');
      } else {
        await saveCloudSyncConfig({
          token: cloudForm.token.trim(),
          enabled: true,
          autoBackup: cloudForm.autoBackup
        });
        onToast('Token 验证通过！云端暂无旧备份，点击「立即备份到云端」即可创建', 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '验证失败', 'error');
    } finally {
      setCloudBusy('idle');
    }
  };

  const handleCloudPush = async (force = false) => {
    if (!cloudForm?.token.trim()) {
      onToast('请先粘贴 GitHub Token', 'error');
      return;
    }
    if (
      force &&
      !window.confirm('确认以当前本机账本强制覆盖云端 Gist？（云端其他设备的未拉取修改将被覆盖）')
    ) {
      return;
    }
    setCloudBusy('push');
    try {
      const res = await pushBackupToGitHubGist({
        isAuto: false,
        force,
        overrideConfig: {
          token: cloudForm.token.trim(),
          gistId: cloudForm.gistId.trim(),
          autoBackup: cloudForm.autoBackup
        }
      });
      const refreshed = await getCloudSyncConfig();
      setCloudForm(refreshed);
      onCloudConflictChange?.(refreshed.lastSyncStatus === 'conflict');
      if (res.sizeWarning === 'hard') {
        onToast('备份成功！但体积已超过 8 MB，建议清理旧 PDF 附件或改用本地备份', 'info');
      } else if (res.sizeWarning === 'soft') {
        onToast('备份成功！（当前备份体积已超 5 MB，可定期整理大发票附件）', 'success');
      } else {
        onToast(
          force
            ? '已以本机为准强制覆盖 GitHub 私有云！'
            : res.createdNew
              ? '已创建私有云备份并上传成功！'
              : '已同步最新账本至 GitHub 私有云！',
          'success'
        );
      }
    } catch (err) {
      const refreshed = await getCloudSyncConfig();
      setCloudForm(refreshed);
      onCloudConflictChange?.(refreshed.lastSyncStatus === 'conflict');
      if (err instanceof CloudSyncConflictError) {
        onToast('检测到云端已被其他设备更新，请在下方选择拉取或强制覆盖', 'error');
      } else {
        onToast(err instanceof Error ? err.message : '云端备份失败', 'error');
      }
    } finally {
      setCloudBusy('idle');
    }
  };

  const handleCloudPull = async () => {
    if (!cloudForm?.token.trim()) {
      onToast('请先粘贴 GitHub Token', 'error');
      return;
    }
    if (!window.confirm('从 GitHub 云端恢复将用云端账本替换当前本机账目（先完成完整性校验，校验失败不改动本机数据）。确认继续？')) {
      return;
    }
    setCloudBusy('pull');
    try {
      const stats = await pullBackupFromGitHubGist({
        token: cloudForm.token.trim(),
        gistId: cloudForm.gistId.trim()
      });
      const refreshed = await getCloudSyncConfig();
      setCloudForm(refreshed);
      onCloudConflictChange?.(refreshed.lastSyncStatus === 'conflict');
      await onDataRestored?.();
      onToast(`云端恢复成功：${stats.accounts} 个账户，${stats.transactions} 条流水，${stats.debts} 笔借贷`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '云端恢复失败', 'error');
    } finally {
      setCloudBusy('idle');
    }
  };

  const handleSaveBudget = async (categoryId: string, rawValue: string) => {
    try {
      const cents = rawValue.trim() ? parseAmountToCents(rawValue) : 0;
      const prevCents = currentBudgetMap.get(categoryId) ?? 0;
      if (cents === prevCents) return;
      await upsertBudget(budgetTargetMonth, categoryId, cents);
      onToast(cents > 0 ? '预算已更新' : '预算已清除', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '预算格式有误', 'error');
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createCategory({
        name: newCatName,
        type: catTab,
        parentId: newCatParentId || undefined,
        icon: newCatIcon,
        color: newCatColor
      });
      setNewCatName('');
      onToast(newCatParentId ? '二级分类已新增' : '一级大类已新增', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '新增失败', 'error');
    }
  };

  const handleSaveAI = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiForm) return;
    await saveAIConfig(aiForm);
    onToast(
      aiForm.keyStorageMode === 'session'
        ? 'AI 配置已保存（Key 仅本次会话有效，关闭页面自动清除）'
        : 'AI 配置已保存至本机数据库',
      'success'
    );
    closeDrawer();
  };

  const handleTestAI = async () => {
    if (!aiForm) return;
    setTestingAI(true);
    try {
      const reply = await testAIConnection(aiForm);
      onToast(`连接成功！模型回复：${reply.slice(0, 30)}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '测试失败', 'error');
    } finally {
      setTestingAI(false);
    }
  };

  const handleExportJson = async () => {
    try {
      const json = await exportBackupJson();
      triggerFileDownload(json, buildExportFileName('轻记备份', 'json'), 'application/json;charset=utf-8');
      onToast('JSON 备份已导出（已自动排除 AI Key）', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导出失败', 'error');
    }
  };

  const handleRestoreJson = async (file: File | undefined) => {
    if (!file || restoringJson) return;
    if (!window.confirm('恢复备份将替换当前全部账目数据（先完整校验，校验失败不改动现有数据）。确认继续？')) {
      return;
    }
    setRestoringJson(true);
    try {
      const raw = await file.text();
      const stats = await restoreBackupJson(raw);
      await onDataRestored?.();
      onToast(`恢复成功：${stats.accounts} 个账户，${stats.transactions} 条流水，${stats.debts} 笔借贷`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '备份恢复失败', 'error');
    } finally {
      setRestoringJson(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      const csv = await exportTransactionsCsv();
      triggerFileDownload(csv, buildExportFileName('轻记账单', 'csv'), 'text/csv;charset=utf-8');
      onToast('CSV 账单已导出（兼容 Excel 中文）', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导出失败', 'error');
    }
  };

  const handleExportXlsx = async () => {
    try {
      const blob = await exportTransactionsXlsxBlob();
      triggerFileDownload(blob, buildExportFileName('轻记账单', 'xlsx'));
      onToast('Excel 账单已导出', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导出失败', 'error');
    }
  };

  const formatBytes = (bytes: number | null) => {
    if (bytes === null) return '未知';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  return (
    <div className="px-4 pt-3 pb-24 space-y-4">
      <div className="flex items-center gap-2.5 px-1">
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-2xl surface-card text-slate-700 dark:text-slate-200 active:scale-95 transition shrink-0"
            aria-label="返回"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        )}
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">设置与数据</h1>
          <p className="text-xs text-slate-400">纯本地零后端架构 · 数据完全掌握在你自己手里</p>
        </div>
      </div>

      {/* 备份提醒条 */}
      {needsBackupReminder && (
        <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 p-3.5 flex items-center justify-between gap-2">
          <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
            <span>
              {prefs?.lastBackupAt
                ? '距离上次备份已有一段时间或新增多笔账单，建议导出一份 JSON 备份。'
                : '你已开始记账，建议定期导出 JSON 备份以防浏览器清理缓存。'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleExportJson()}
            className="shrink-0 px-3 py-1.5 rounded-xl bg-amber-500 text-white text-xs font-bold"
          >
            立即备份
          </button>
        </div>
      )}

      {/* 核心功能配置入口 */}
      <div className="surface-card rounded-[22px] divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
        <button
          type="button"
          onClick={() => setActiveDrawer('budget')}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950 text-emerald-600 flex items-center justify-center">
              <PieChart className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">预算管理</div>
              <div className="text-xs text-slate-400">
                {budgetProgress.total
                  ? `本月总预算 ${maskAmount(formatMoney(budgetProgress.total.budgetCents, { compact: true }), hideAmounts)} · 已用 ${budgetProgress.total.rawPercent}%`
                  : '设置月总预算与分类预算预警'}
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setActiveDrawer('category')}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950 text-blue-600 flex items-center justify-center">
              <FolderKanban className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">分类管理</div>
              <div className="text-xs text-slate-400">新增自定义分类、归档停用（不破坏历史账单）</div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setActiveDrawer('merchant_alias')}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950 text-emerald-600 flex items-center justify-center">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">商户别名合并</div>
              <div className="text-xs text-slate-400">
                {merchantRules.length > 0
                  ? `已设 ${merchantRules.length} 条归并规则（自动合并分店/别名消费统计）`
                  : '把不同分店或简称合并到同一商户/食堂/品牌统计'}
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setActiveDrawer('auto_rules')}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950 text-indigo-600 flex items-center justify-center">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">自动记账规则</div>
              <div className="text-xs text-slate-400">
                {autoRules.length > 0
                  ? `已设 ${autoRules.length} 条规则（启用 ${autoRules.filter((r) => r.enabled).length} 条 · 导入自动归类 / 手动提示应用）`
                  : '按关键词自动归类、打标签或标记待报销'}
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={onOpenFixedPlans}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-violet-50 dark:bg-violet-950 text-violet-600 flex items-center justify-center">
              <CalendarClock className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">固定支出前置规划</div>
              <div className="text-xs text-slate-400">
                {fixedPlanSummary.activeCount > 0
                  ? `${fixedPlanSummary.activeCount} 项 · 月摊 ${maskAmount(formatMoney(fixedPlanSummary.monthlyReserveCents), hideAmounts)} · 全年 ${maskAmount(formatMoney(fixedPlanSummary.yearlyTotalCents, { compact: true }), hideAmounts)}`
                  : '提前规划学费、健身房、话费、加速器等年/月固定支出'}
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={onOpenConsumables}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-orange-50 dark:bg-orange-950 text-orange-600 flex items-center justify-center">
              <Package className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">物品管理（装备与消耗品）</div>
              <div className="text-xs text-slate-400">
                {gearOverview.activeCount > 0 || consumableOverview.inUseCount > 0
                  ? `在役装备 ${gearOverview.activeCount} 件（${maskAmount(formatMoney(gearOverview.activeDailyCostCents), hideAmounts)}/天）· 消耗品 ${consumableOverview.inUseCount} 件`
                  : '追踪数码/自行车/电脑日均持有成本与消耗品性价比'}
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onOpenInvoiceCenter('invoices')}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-600 flex items-center justify-center">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">发票管理与抬头</div>
              <div className="text-xs text-slate-400">
                已存 {invoiceCount} 张发票 · {invoiceHeaderCount} 个开票抬头（一键复制税号/定位账单）
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setActiveDrawer('ai')}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-purple-50 dark:bg-purple-950 text-purple-600 flex items-center justify-center">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">AI 识别模型配置</div>
              <div className="text-xs text-slate-400">支持百炼 / DeepSeek / OpenRouter / OpenAI 与会话密钥模式</div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setActiveDrawer('cloud')}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-sky-50 dark:bg-sky-950 text-sky-600 flex items-center justify-center">
              <Cloud className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                GitHub 私有云备份 / 恢复
                {cloudConfig?.enabled && cloudConfig.token && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-300 font-semibold">
                    {cloudConfig.autoBackup ? '自动备份已开' : '已配置'}
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-400">
                {cloudConfig?.lastSyncAt
                  ? `上次云同步：${formatSyncTime(cloudConfig.lastSyncAt)}`
                  : '免费私有 Gist 备份，防浏览器清缓存、换新机秒恢复'}
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setShowImportModal(true)}
          className="w-full px-4 py-3.5 flex items-center justify-between text-left active:bg-slate-50 dark:active:bg-slate-800"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950 text-amber-600 flex items-center justify-center">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">账单导入（微信 / 支付宝 / 鲸鲨 / CSV）</div>
              <div className="text-xs text-slate-400">支持支付方式映射、单号/指纹去重、审核入账与批次撤销</div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>
      </div>

      {/* 数据备份与导出 */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <Database className="w-4 h-4 text-emerald-500" />
            数据安全与导入导出
          </div>
          <span
            className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
              storageHealth?.persisted
                ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-300'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
            }`}
          >
            {storageHealth?.persisted ? '持久化已保护' : '常规本地存储'}
          </span>
        </div>

        <div className="text-xs text-slate-400 flex items-center justify-between">
          <span>本地已存 {txCount} 条流水</span>
          <span>占用 {formatBytes(storageHealth?.usageBytes ?? null)}</span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleExportJson()}
            className="py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            导出 JSON 备份
          </button>

          <label
            className={`py-2.5 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-bold flex items-center justify-center gap-1.5 ${
              restoringJson ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
            }`}
          >
            {restoringJson ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {restoringJson ? '正在恢复...' : '从 JSON 恢复'}
            <input
              type="file"
              disabled={restoringJson}
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleRestoreJson(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>

          <button
            type="button"
            onClick={() => void handleExportCsv()}
            className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            导出 CSV 表格
          </button>

          <button
            type="button"
            onClick={() => void handleExportXlsx()}
            className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            导出 Excel (.xlsx)
          </button>
        </div>
      </div>

      {/* 偏好与鸿蒙指引 */}
      <div className="surface-card rounded-[22px] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold">
            {prefs?.theme === 'dark' ? <Moon className="w-4 h-4 text-indigo-400" /> : <Sun className="w-4 h-4 text-amber-500" />}
            外观主题
          </div>
          <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold">
            {([
              { id: 'light', label: '浅色' },
              { id: 'dark', label: '深色' },
              { id: 'system', label: '系统' }
            ] as const).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={async () => {
                  await savePreferences({ theme: t.id });
                  onThemeChange(t.id);
                }}
                className={`px-2.5 py-1 rounded-lg ${
                  (prefs?.theme ?? 'system') === t.id
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 cursor-pointer">
          <div>
            <div className="text-sm font-semibold">净资产计入借出/借入余额</div>
            <div className="text-[11px] text-slate-400">应收款计入总资产，应付款计入总负债</div>
          </div>
          <input
            type="checkbox"
            checked={prefs?.includeDebtsInNetWorth ?? true}
            onChange={async (e) => {
              await savePreferences({ includeDebtsInNetWorth: e.target.checked });
            }}
            className="w-4 h-4 accent-emerald-500"
          />
        </label>

        <label className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 cursor-pointer">
          <div>
            <div className="text-sm font-semibold">科研人彩蛋模式</div>
            <div className="text-[11px] text-slate-400">开启续命咖啡折算、财务处排队天数、论文风月报与趣味提示</div>
          </div>
          <input
            type="checkbox"
            checked={prefs?.scholarMode ?? true}
            onChange={async (e) => {
              await savePreferences({ scholarMode: e.target.checked });
              onToast(e.target.checked ? '已开启科研人彩蛋模式 🎓' : '已切换为纯商务模式', 'info');
            }}
            className="w-4 h-4 accent-emerald-500"
          />
        </label>

        <button
          type="button"
          onClick={() => setActiveDrawer('harmony')}
          className="w-full pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-left"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
            <Smartphone className="w-4 h-4" />
            鸿蒙手机“添加到桌面”使用指南
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        {onCheckAppUpdate && (
          <button
            type="button"
            onClick={() => void onCheckAppUpdate()}
            className="w-full pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-left"
          >
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                <RefreshCw className="w-4 h-4 text-emerald-500" />
                检查并强制刷新至最新版
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                仅清理旧页面缓存并重拉新版，绝不删除本机账本与健康数据
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          </button>
        )}
      </div>

      {/* ---------- 预算管理抽屉 ---------- */}
      {activeDrawer === 'budget' && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[88vh] flex flex-col space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">预算管理</h3>
              <button type="button" onClick={closeDrawer} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setBudgetScope('default')}
                className={`py-2 rounded-lg ${budgetScope === 'default' ? 'bg-white dark:bg-slate-700 shadow-sm' : 'text-slate-500'}`}
              >
                每月默认预算
              </button>
              <button
                type="button"
                onClick={() => setBudgetScope('month')}
                className={`py-2 rounded-lg ${budgetScope === 'month' ? 'bg-white dark:bg-slate-700 shadow-sm' : 'text-slate-500'}`}
              >
                仅 {formatMonthLabel(month)} 覆盖
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3">
              {/* 总预算 */}
              <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-emerald-800 dark:text-emerald-200">月总预算（元）</div>
                  <div className="text-[11px] text-emerald-600/80 dark:text-emerald-400">填 0 或清空表示不设限</div>
                </div>
                <input
                  key={`${budgetTargetMonth}_${TOTAL_BUDGET_CATEGORY_ID}`}
                  type="number"
                  step="1"
                  defaultValue={
                    currentBudgetMap.get(TOTAL_BUDGET_CATEGORY_ID)
                      ? centsToYuanString(currentBudgetMap.get(TOTAL_BUDGET_CATEGORY_ID)!, 0)
                      : ''
                  }
                  onBlur={(e) => void handleSaveBudget(TOTAL_BUDGET_CATEGORY_ID, e.target.value)}
                  placeholder="如 3000"
                  className="w-28 text-right font-bold px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-800 text-sm outline-none"
                />
              </div>

              {/* 分类预算（按一级大类分组，支持整类预算与二级单项预算） */}
              <div className="space-y-2.5">
                <div className="text-xs font-bold text-slate-500 px-1">
                  支出分类预算（可给一级大类设整类上限，也可给二级细项单独设限）
                </div>
                {buildCategoryTree(categories, 'expense').map((group) => {
                  const parentSaved = currentBudgetMap.get(group.parent.id);
                  const parentProg = budgetProgress.categories.find((p) => p.categoryId === group.parent.id);
                  return (
                    <div
                      key={`${budgetTargetMonth}_${group.parent.id}`}
                      className="rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden"
                    >
                      {/* 一级大类整类预算 */}
                      <div className="p-3 bg-slate-100/85 dark:bg-slate-800/80 border-b border-slate-200/70 dark:border-slate-700/70 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <DynamicIcon name={group.parent.icon} className="w-4 h-4" style={{ color: group.parent.color }} />
                            <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                              {group.parent.name}（整类）
                            </span>
                          </div>
                          <input
                            type="number"
                            step="1"
                            defaultValue={parentSaved ? centsToYuanString(parentSaved, 0) : ''}
                            onBlur={(e) => void handleSaveBudget(group.parent.id, e.target.value)}
                            placeholder="整类限额"
                            className="w-24 text-right font-bold px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                          />
                        </div>
                        {parentProg && (
                          <div className="space-y-1">
                            <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  parentProg.status === 'exceeded'
                                    ? 'bg-rose-500'
                                    : parentProg.status === 'warning'
                                      ? 'bg-amber-500'
                                      : 'bg-emerald-500'
                                }`}
                                style={{ width: `${parentProg.barPercent}%` }}
                              />
                            </div>
                            <div className="flex justify-between text-[10px] text-slate-400">
                              <span>本月整类净支出 {maskAmount(formatMoney(parentProg.spentCents), hideAmounts)}</span>
                              <span>{parentProg.rawPercent}%</span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* 二级细项预算 */}
                      {group.children.length > 0 && (
                        <div className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                          {group.children.map((cat) => {
                            const saved = currentBudgetMap.get(cat.id);
                            const prog = budgetProgress.categories.find((p) => p.categoryId === cat.id);
                            return (
                              <div key={`${budgetTargetMonth}_${cat.id}`} className="px-3 py-2 pl-7 space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs text-slate-600 dark:text-slate-300">{cat.name}</span>
                                  <input
                                    type="number"
                                    step="1"
                                    defaultValue={saved ? centsToYuanString(saved, 0) : ''}
                                    onBlur={(e) => void handleSaveBudget(cat.id, e.target.value)}
                                    placeholder="未设"
                                    className="w-20 text-right font-semibold px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] outline-none"
                                  />
                                </div>
                                {prog && (
                                  <div className="flex justify-between text-[10px] text-slate-400">
                                    <span>本月 {maskAmount(formatMoney(prog.spentCents), hideAmounts)}</span>
                                    <span>{prog.rawPercent}%</span>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------- 分类管理抽屉 ---------- */}
      {activeDrawer === 'category' && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[88vh] flex flex-col space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">分类管理</h3>
              <button type="button" onClick={closeDrawer} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => {
                  setCatTab('expense');
                  setNewCatParentId('');
                }}
                className={`py-2 rounded-lg ${catTab === 'expense' ? 'bg-rose-500 text-white' : 'text-slate-500'}`}
              >
                支出分类
              </button>
              <button
                type="button"
                onClick={() => {
                  setCatTab('income');
                  setNewCatParentId('');
                }}
                className={`py-2 rounded-lg ${catTab === 'income' ? 'bg-emerald-500 text-white' : 'text-slate-500'}`}
              >
                收入分类
              </button>
            </div>

            {/* 新增一级/二级分类 */}
            <form onSubmit={(e) => void handleCreateCategory(e)} className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 space-y-2.5">
              <select
                value={newCatParentId}
                onChange={(e) => setNewCatParentId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              >
                <option value="">新建为「一级大类」</option>
                {categories
                  .filter((c) => c.type === catTab && !c.parentId && !c.isArchived && !c.isSystem)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      归属一级大类：{p.name}（新增二级分类）
                    </option>
                  ))}
              </select>
              <div className="flex gap-2">
                <input
                  required
                  type="text"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder={newCatParentId ? '新二级分类名（如 宠物、桌游）' : '新一级大类名（如 宠物养育）'}
                  className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
                <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold">
                  添加
                </button>
              </div>
              <div className="flex gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                {COLOR_PALETTE.map((col) => (
                  <button
                    key={col}
                    type="button"
                    onClick={() => setNewCatColor(col)}
                    className={`w-6 h-6 rounded-full shrink-0 ${newCatColor === col ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white' : ''}`}
                    style={{ backgroundColor: col }}
                  />
                ))}
              </div>
              <div className="flex gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                {SELECTABLE_ICON_NAMES.slice(0, 14).map((ic) => (
                  <button
                    key={ic}
                    type="button"
                    onClick={() => setNewCatIcon(ic)}
                    className={`w-8 h-8 rounded-lg shrink-0 flex items-center justify-center ${
                      newCatIcon === ic ? 'bg-emerald-500 text-white' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <DynamicIcon name={ic} className="w-4 h-4" />
                  </button>
                ))}
              </div>
            </form>

            {/* 分组树状分类列表 */}
            <div className="flex-1 overflow-y-auto space-y-2.5">
              {buildCategoryTree(categories, catTab, { includeArchived: true }).map((group) => (
                <div
                  key={group.parent.id}
                  className="rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden"
                >
                  <div className="px-3.5 py-3 bg-slate-100/85 dark:bg-slate-800/80 border-b border-slate-200/70 dark:border-slate-700/70 flex items-center justify-between">
                    <div className={`flex items-center gap-2.5 ${group.parent.isArchived ? 'opacity-50' : ''}`}>
                      <div
                        className="w-7 h-7 rounded-lg flex items-center justify-center"
                        style={{ backgroundColor: `${group.parent.color}20`, color: group.parent.color }}
                      >
                        <DynamicIcon name={group.parent.icon} className="w-4 h-4" />
                      </div>
                      <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                        {group.parent.name} {group.parent.isArchived && '(已归档)'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await setCategoryArchived(group.parent.id, !group.parent.isArchived);
                        onToast(group.parent.isArchived ? '已恢复大类' : '已归档大类（历史流水不受影响）', 'info');
                      }}
                      className="text-[11px] font-semibold text-slate-500 hover:text-emerald-600 flex items-center gap-1"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      {group.parent.isArchived ? '恢复' : '归档'}
                    </button>
                  </div>
                  {group.children.length > 0 && (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                      {group.children.map((cat) => (
                        <div key={cat.id} className="px-3 py-2 pl-8 flex items-center justify-between">
                          <span className={`text-xs ${cat.isArchived ? 'opacity-50 line-through' : 'text-slate-700 dark:text-slate-200'}`}>
                            {cat.name} {cat.isArchived && '(已归档)'}
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              await setCategoryArchived(cat.id, !cat.isArchived);
                              onToast(cat.isArchived ? '已恢复二级分类' : '已归档（历史记录仍保留该分类）', 'info');
                            }}
                            className="text-[11px] text-slate-400 hover:text-emerald-600"
                          >
                            {cat.isArchived ? '恢复' : '归档'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ---------- AI 配置抽屉 ---------- */}
      {activeDrawer === 'ai' && aiForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <form
            onSubmit={(e) => void handleSaveAI(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[90vh] overflow-y-auto space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">AI 识别模型配置（BYOK）</h3>
              <button type="button" onClick={closeDrawer} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-[11px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-500 leading-relaxed">
              零后端纯前端直连：你输入的文本与压缩后的小票图片会直接发送至下方配置的模型服务商。建议使用独立的限额子 API Key；JSON 导出备份会自动剔除密钥。
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-500">服务商预设</label>
                <select
                  value={aiForm.presetId}
                  onChange={(e) => {
                    const p = AI_PRESETS.find((item) => item.id === e.target.value);
                    if (!p) return;
                    setAiForm((prev) =>
                      prev
                        ? {
                            ...prev,
                            presetId: p.id,
                            baseUrl: p.baseUrl || prev.baseUrl,
                            model: p.defaultModel || prev.model,
                            supportsVision: p.supportsVision
                          }
                        : prev
                    );
                  }}
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                >
                  {AI_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">
                  {AI_PRESETS.find((p) => p.id === aiForm.presetId)?.note}
                </p>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-500">接口 Base URL</label>
                <input
                  required
                  type="url"
                  value={aiForm.baseUrl}
                  onChange={(e) => setAiForm({ ...aiForm, baseUrl: e.target.value })}
                  placeholder="https://.../v1"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-500">模型名称</label>
                <input
                  required
                  type="text"
                  value={aiForm.model}
                  onChange={(e) => {
                    const nextModel = e.target.value;
                    const looksVision = /flash|vl|vision|gpt-4o|gemini/i.test(nextModel);
                    setAiForm({
                      ...aiForm,
                      model: nextModel,
                      supportsVision: looksVision ? true : aiForm.supportsVision
                    });
                  }}
                  placeholder="deepseek-flash / qwen-vl-plus / deepseek-chat / gpt-4o-mini"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <label className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs cursor-pointer">
                <span>该模型支持图片 / 截图视觉识别</span>
                <input
                  type="checkbox"
                  checked={aiForm.supportsVision}
                  onChange={(e) => setAiForm({ ...aiForm, supportsVision: e.target.checked })}
                  className="accent-emerald-500"
                />
              </label>

              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-500">API Key</label>
                  {aiForm.apiKey && (
                    <button
                      type="button"
                      onClick={() => setAiForm({ ...aiForm, apiKey: '' })}
                      className="text-[11px] text-rose-500 flex items-center gap-0.5"
                    >
                      <Trash2 className="w-3 h-3" />
                      清除密钥
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  value={aiForm.apiKey}
                  onChange={(e) => setAiForm({ ...aiForm, apiKey: e.target.value })}
                  placeholder="sk-..."
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setAiForm({ ...aiForm, keyStorageMode: 'local' })}
                  className={`p-2.5 rounded-xl border text-left text-xs ${
                    aiForm.keyStorageMode === 'local'
                      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <div className="font-bold">本机记住 Key</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">存本机浏览器，下次免输</div>
                </button>
                <button
                  type="button"
                  onClick={() => setAiForm({ ...aiForm, keyStorageMode: 'session' })}
                  className={`p-2.5 rounded-xl border text-left text-xs ${
                    aiForm.keyStorageMode === 'session'
                      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <div className="font-bold">仅本次会话</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">仅存内存，关闭即清</div>
                </button>
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={testingAI}
                onClick={() => void handleTestAI()}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
              >
                {testingAI ? '测试中...' : '测试连通性'}
              </button>
              <button
                type="submit"
                className="flex-1 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1"
              >
                <CheckCircle2 className="w-4 h-4" />
                保存配置
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ---------- GitHub 私有云备份抽屉 ---------- */}
      {activeDrawer === 'cloud' && cloudForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <form
            onSubmit={(e) => void handleCloudSave(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[90vh] overflow-y-auto space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base flex items-center gap-1.5">
                <Cloud className="w-5 h-5 text-sky-500" />
                GitHub 私有云备份 / 恢复
              </h3>
              <button type="button" onClick={closeDrawer} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-[11px] px-3 py-2.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-900 text-slate-600 dark:text-slate-300 space-y-1.5 leading-relaxed">
              <div className="font-bold text-sky-700 dark:text-sky-300">1 分钟免费配置步骤：</div>
              <div>
                1. 点击打开{' '}
                <a
                  href={GITHUB_CREATE_TOKEN_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-600 dark:text-sky-400 font-bold underline inline-flex items-center gap-0.5"
                >
                  GitHub 申请 Token 页面
                  <ExternalLink className="w-3 h-3" />
                </a>
                （已自动勾好最小 <code>gist</code> 权限）
              </div>
              <div>2. 页面拉到最底部点绿色按钮「Generate token」，复制 <code>ghp_...</code> 粘贴到下方即可。</div>
              <div className="text-slate-400">
                注：账本存在你账号下仅自己可见的 <strong>Secret Gist</strong>，备份内容自动剔除 AI Key 与 GitHub Token。
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-500">GitHub Personal Access Token</label>
                  {cloudForm.token && (
                    <button
                      type="button"
                      onClick={() => setCloudForm({ ...cloudForm, token: '', enabled: false })}
                      className="text-[11px] text-rose-500 flex items-center gap-0.5"
                    >
                      <Trash2 className="w-3 h-3" />
                      清除 Token
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  value={cloudForm.token}
                  onChange={(e) => setCloudForm({ ...cloudForm, token: e.target.value })}
                  placeholder="粘贴 ghp_...（只需 gist 权限）"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <label className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 cursor-pointer">
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">记账 / 导入后自动后台云备份</div>
                  <div className="text-[11px] text-slate-400">联网时静默防抖上传；新机空账本自动保护不覆盖云端</div>
                </div>
                <input
                  type="checkbox"
                  checked={cloudForm.autoBackup}
                  onChange={(e) => setCloudForm({ ...cloudForm, autoBackup: e.target.checked })}
                  className="w-4 h-4 accent-emerald-500"
                />
              </label>

              {cloudForm.gistId && (
                <div className="text-[11px] text-slate-400 px-1 truncate">
                  已绑定私有 Gist ID：<code>{cloudForm.gistId}</code>
                  {typeof cloudForm.lastBackupBytes === 'number' && cloudForm.lastBackupBytes > 0
                    ? ` · 最近体积 ${formatBytes(cloudForm.lastBackupBytes)}`
                    : ''}
                </div>
              )}

              {/* 备份体积分级提醒（>=5MB 软提示，>=8MB 硬警告） */}
              {typeof cloudForm.lastBackupBytes === 'number' &&
                cloudForm.lastBackupBytes >= CLOUD_BACKUP_SOFT_WARN_BYTES && (
                  <div
                    className={`text-xs px-3 py-2.5 rounded-xl border leading-relaxed ${
                      cloudForm.lastBackupBytes >= CLOUD_BACKUP_HARD_WARN_BYTES
                        ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200'
                        : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    <div className="font-bold">
                      {cloudForm.lastBackupBytes >= CLOUD_BACKUP_HARD_WARN_BYTES
                        ? `⚠️ 备份体积已达 ${formatBytes(cloudForm.lastBackupBytes)}（≥ 8 MB 警戒线）`
                        : `备份体积提示：当前 ${formatBytes(cloudForm.lastBackupBytes)}（≥ 5 MB）`}
                    </div>
                    <div className="text-[11px] opacity-90 mt-0.5">
                      {cloudForm.lastBackupBytes >= CLOUD_BACKUP_HARD_WARN_BYTES
                        ? '继续上传大体积 PDF 发票可能触发 GitHub Gist 截断或同步失败，建议删除已报销旧 PDF 原件并定期导出本地 JSON 备份。'
                        : '主要由发票原件附件占用，建议已报销归档的旧 PDF 发票导出留存后适当精简。'}
                    </div>
                  </div>
                )}

              {/* 云端冲突提示与双选项解决卡片 */}
              {cloudForm.lastSyncStatus === 'conflict' && (
                <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 p-3 space-y-2.5">
                  <div className="text-xs font-bold text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
                    <span>检测到云端冲突（已自动中止覆盖）</span>
                  </div>
                  <div className="text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed space-y-1.5">
                    <div>远端 Gist 内容与本机上次同步记录不一致，请选择处理方式：</div>
                    <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                      <div className="px-2 py-1.5 rounded-lg bg-white/75 dark:bg-slate-900/60">
                        <div className="text-slate-400">本机上次同步</div>
                        <div className="font-semibold font-mono text-slate-700 dark:text-slate-200 mt-0.5">
                          {cloudForm.lastSyncAt ? new Date(cloudForm.lastSyncAt).toLocaleString() : '暂无记录'}
                        </div>
                      </div>
                      <div className="px-2 py-1.5 rounded-lg bg-white/75 dark:bg-slate-900/60">
                        <div className="text-slate-400">远端更新时间</div>
                        <div className="font-semibold font-mono text-amber-800 dark:text-amber-200 mt-0.5">
                          {cloudForm.conflictRemoteUpdatedAt
                            ? new Date(cloudForm.conflictRemoteUpdatedAt).toLocaleString()
                            : '未知'}
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={cloudBusy !== 'idle'}
                      onClick={() => void handleCloudPull()}
                      className="py-2 rounded-xl bg-sky-500 hover:bg-sky-600 text-white text-xs font-bold disabled:opacity-50"
                    >
                      拉取云端覆盖本机
                    </button>
                    <button
                      type="button"
                      disabled={cloudBusy !== 'idle'}
                      onClick={() => void handleCloudPush(true)}
                      className="py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold disabled:opacity-50"
                    >
                      以本机强制覆盖云端
                    </button>
                  </div>
                </div>
              )}

              {cloudForm.lastSyncMessage && cloudForm.lastSyncStatus !== 'conflict' && (
                <div
                  className={`text-xs px-3 py-2 rounded-xl ${
                    cloudForm.lastSyncStatus === 'error'
                      ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-300'
                      : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {cloudForm.lastSyncMessage}
                  {cloudForm.lastSyncAt ? ` · ${formatSyncTime(cloudForm.lastSyncAt)}` : ''}
                </div>
              )}
            </div>

            <div className="space-y-2 pt-1">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={cloudBusy !== 'idle'}
                  onClick={() => void handleCloudTest()}
                  className="py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1 disabled:opacity-50"
                >
                  {cloudBusy === 'test' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  验证 & 查找备份
                </button>
                <button
                  type="submit"
                  disabled={cloudBusy !== 'idle'}
                  className="py-2.5 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-bold flex items-center justify-center gap-1 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  保存设置
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={cloudBusy !== 'idle'}
                  onClick={() => void handleCloudPush()}
                  className="py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {cloudBusy === 'push' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CloudUpload className="w-4 h-4" />}
                  立即备份到云端
                </button>
                <button
                  type="button"
                  disabled={cloudBusy !== 'idle'}
                  onClick={() => void handleCloudPull()}
                  className="py-2.5 rounded-xl bg-sky-500 hover:bg-sky-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {cloudBusy === 'pull' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CloudDownload className="w-4 h-4" />}
                  从云端恢复账本
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ---------- 商户别名合并抽屉 ---------- */}
      {activeDrawer === 'merchant_alias' && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[86vh] flex flex-col space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base flex items-center gap-1.5">
                <Store className="w-5 h-5 text-emerald-500" />
                商户别名合并
              </h3>
              <button type="button" onClick={closeDrawer} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed bg-slate-50 dark:bg-slate-800/70 px-3 py-2 rounded-xl">
              系统已内置瑞幸、食堂、Steam、美团等常见品牌归并；可在此补充个性化规则（例如把「学二食堂」合并为「食堂」），统计页立即生效。
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const alias = newAliasFrom.trim();
                const canonical = newAliasTo.trim();
                if (!alias || !canonical) {
                  onToast('请填写原商户名与归并标准名', 'error');
                  return;
                }
                const nextRule: MerchantAliasRule = {
                  alias,
                  canonical,
                  group: newAliasGroup || undefined
                };
                const filtered = merchantRules.filter(
                  (r) => r.alias.trim().toLowerCase() !== alias.toLowerCase()
                );
                await saveMerchantAliasRules([nextRule, ...filtered]);
                setNewAliasFrom('');
                setNewAliasTo('');
                setNewAliasGroup('');
                onToast(`已添加归并：${alias} → ${canonical}`, 'success');
              }}
              className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 space-y-2"
            >
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={newAliasFrom}
                  onChange={(e) => setNewAliasFrom(e.target.value)}
                  placeholder="原名/关键词（如 学二餐厅）"
                  className="px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
                <input
                  type="text"
                  required
                  value={newAliasTo}
                  onChange={(e) => setNewAliasTo(e.target.value)}
                  placeholder="归并标准名（如 食堂）"
                  className="px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
              <div className="flex gap-2">
                <select
                  value={newAliasGroup}
                  onChange={(e) => setNewAliasGroup(e.target.value as MerchantGroup | '')}
                  className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                >
                  <option value="">自动识别分组</option>
                  {MERCHANT_GROUP_ORDER.map((g) => (
                    <option key={g} value={g}>
                      指定分组：{MERCHANT_GROUP_META[g].label}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold shrink-0"
                >
                  添加规则
                </button>
              </div>
            </form>

            <div className="flex-1 overflow-y-auto space-y-2">
              {merchantRules.length === 0 ? (
                <div className="text-center text-xs text-slate-400 py-6">
                  暂无自定义别名规则
                </div>
              ) : (
                merchantRules.map((r) => (
                  <div
                    key={r.alias}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                      <span className="text-slate-600 dark:text-slate-300 truncate">{r.alias}</span>
                      <span className="text-slate-400">→</span>
                      <span className="font-bold text-slate-900 dark:text-white">{r.canonical}</span>
                      {r.group && (
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${MERCHANT_GROUP_META[r.group].pillClass}`}>
                          {MERCHANT_GROUP_META[r.group].shortLabel}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await saveMerchantAliasRules(merchantRules.filter((x) => x.alias !== r.alias));
                        onToast('已删除规则', 'info');
                      }}
                      className="p-1 text-slate-400 hover:text-rose-500 shrink-0"
                      aria-label="删除规则"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ---------- 自动记账规则管理抽屉 ---------- */}
      {activeDrawer === 'auto_rules' && (
        <AutoRulesDrawer
          rules={autoRules}
          categories={categories}
          onClose={closeDrawer}
          onToast={onToast}
        />
      )}

      {/* ---------- 鸿蒙桌面安装指引抽屉 ---------- */}
      {activeDrawer === 'harmony' && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">鸿蒙手机添加到桌面指南</h3>
              <button type="button" onClick={closeDrawer} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-2.5 list-decimal pl-4 leading-relaxed">
              <li>将构建后的 <code>dist/</code> 免费部署到 Cloudflare Pages / Vercel / GitHub Pages，获得 <strong>HTTPS</strong> 访问地址。</li>
              <li>首次在 <strong>华为浏览器</strong> 中联网打开该地址，等待页面加载完成（Service Worker 会自动缓存静态资源以便断网离线启动）。</li>
              <li>点击浏览器底部或右上角菜单「<strong>更多 / 分享</strong>」→ 选择「<strong>添加到桌面 / 添加快捷方式</strong>」。</li>
              <li>后续直接从鸿蒙桌面图标即可启动记账（支持断网离线记账）。换手机或重装浏览器前，请先在本页导出 <strong>JSON 备份</strong>。</li>
            </ol>
          </div>
        </div>
      )}

      {/* 账单导入审核向导弹窗 */}
      <ImportBillModal isOpen={showImportModal} onClose={() => setShowImportModal(false)} onToast={onToast} />
    </div>
  );
}
