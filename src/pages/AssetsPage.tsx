import { useEffect, useMemo, useState } from 'react';
import { Archive, ArrowRightLeft, ChevronDown, ChevronRight, ChevronUp, Pencil, Plus, Settings, Sliders, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getPreferences } from '../db/database';
import type { Account, AccountSubType, AccountType, Transaction } from '../types';
import { computeNetWorthSummary } from '../services/statsService';
import { calibrateAccountBalance } from '../services/ledgerService';
import { createAccount, updateAccount } from '../services/catalogService';
import { isPendingReimbursement } from '../services/reimburseService';
import { getLocalDateString } from '../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../utils/money';
import { DynamicIcon } from '../components/common/DynamicIcon';
import { MoneyDisplay } from '../components/common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../components/common/PrivacyEyeButton';
import { DebtSection } from '../components/debt/DebtSection';
import { ReimburseSection } from '../components/reimburse/ReimburseSection';
import { ConsumableSection } from '../components/consumable/ConsumableSection';
import { GearSection } from '../components/gear/GearSection';
import { WishlistSection } from '../components/wishlist/WishlistSection';
import { useModalBackHandler } from '../hooks/useModalBackHandler';

export type AssetsSubTab = 'accounts' | 'debts' | 'reimburse' | 'items';

interface AssetsPageProps {
  activeSubTab: AssetsSubTab;
  onChangeSubTab: (tab: AssetsSubTab) => void;
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  selectedDebtIdExternal?: string | null;
  onClearExternalDebt?: () => void;
  highlightedReimburseTxId?: string | null;
  onClearHighlightedReimburseTx?: () => void;
  externalItemsSubView?: 'gear' | 'consumables' | 'wishlist' | null;
  onClearExternalItemsSubView?: () => void;
  onOpenTransfer: (fromAccountId?: string) => void;
  onQuickAddReimburse: () => void;
  onOpenInvoiceCenter: (options?: {
    tab?: 'invoices' | 'headers';
    prefillTx?: Transaction | null;
    filterTxId?: string | null;
  }) => void;
  onEditTransaction: (tx: Transaction) => void;
  onOpenSettings: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const SUBTYPE_DEFAULTS: Record<AccountSubType, { label: string; icon: string; color: string; type: AccountType }> = {
  wechat: { label: '微信', icon: 'MessageCircle', color: '#07c160', type: 'asset' },
  alipay: { label: '支付宝', icon: 'Smartphone', color: '#1677ff', type: 'asset' },
  bank: { label: '银行卡', icon: 'Landmark', color: '#f59e0b', type: 'asset' },
  cash: { label: '现金', icon: 'Wallet', color: '#10b981', type: 'asset' },
  credit: { label: '信用卡/花呗', icon: 'CreditCard', color: '#ef4444', type: 'liability' },
  other: { label: '其他账户', icon: 'Briefcase', color: '#6366f1', type: 'asset' }
};

export function AssetsPage({
  activeSubTab,
  onChangeSubTab,
  hideAmounts,
  onToggleHideAmounts,
  selectedDebtIdExternal,
  onClearExternalDebt,
  highlightedReimburseTxId,
  onClearHighlightedReimburseTx,
  externalItemsSubView,
  onClearExternalItemsSubView,
  onOpenTransfer,
  onQuickAddReimburse,
  onOpenInvoiceCenter,
  onEditTransaction,
  onOpenSettings,
  onToast
}: AssetsPageProps) {
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const ledgerEntries = useLiveQuery(() => db.ledgerEntries.toArray(), []) ?? [];
  const debts = useLiveQuery(() => db.debts.toArray(), []) ?? [];
  const pendingReimburseCount =
    useLiveQuery(() => db.transactions.filter(isPendingReimbursement).count(), []) ?? 0;
  const activeGearCount =
    useLiveQuery(() => db.gearItems.where('status').equals('active').count(), []) ?? 0;
  const inUseConsumableCount =
    useLiveQuery(() => db.consumables.where('status').equals('in_use').count(), []) ?? 0;
  const coolingWishlistCount =
    useLiveQuery(() => db.wishlistItems.where('status').equals('cooling').count(), []) ?? 0;
  const prefs = useLiveQuery(() => getPreferences(), []);

  const [itemsSubView, setItemsSubView] = useState<'gear' | 'consumables' | 'wishlist'>('gear');

  useEffect(() => {
    if (externalItemsSubView) {
      setItemsSubView(externalItemsSubView);
      onClearExternalItemsSubView?.();
    }
  }, [externalItemsSubView, onClearExternalItemsSubView]);

  const includeDebts = prefs?.includeDebtsInNetWorth ?? true;
  const activeDebtCount = debts.filter((d) => d.status === 'active').length;
  const totalActiveItemsCount = activeGearCount + inUseConsumableCount + coolingWishlistCount;

  const netWorth = useMemo(
    () => computeNetWorthSummary(accounts, ledgerEntries, debts, includeDebts),
    [accounts, ledgerEntries, debts, includeDebts]
  );

  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const archivedAccounts = accounts.filter((a) => a.isArchived);

  const [showArchived, setShowArchived] = useState(false);
  const [showCreateAcc, setShowCreateAcc] = useState(false);
  const [actionAccount, setActionAccount] = useState<Account | null>(null);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [calibratingAcc, setCalibratingAcc] = useState<Account | null>(null);

  useModalBackHandler(showCreateAcc, () => setShowCreateAcc(false), 'acc_create');
  useModalBackHandler(Boolean(actionAccount), () => setActionAccount(null), 'acc_action');
  useModalBackHandler(Boolean(editingAccount), () => setEditingAccount(null), 'acc_edit');
  useModalBackHandler(Boolean(calibratingAcc), () => setCalibratingAcc(null), 'acc_calibrate');

  // 新建账户表单
  const [accName, setAccName] = useState('');
  const [accSubType, setAccSubType] = useState<AccountSubType>('bank');
  const [accInitStr, setAccInitStr] = useState('');
  const [accIsOverpay, setAccIsOverpay] = useState(false);
  const [accIncludeNetWorth, setAccIncludeNetWorth] = useState(true);

  // 编辑账户表单
  const [editAccName, setEditAccName] = useState('');
  const [editAccIncludeNetWorth, setEditAccIncludeNetWorth] = useState(true);

  // 校准余额表单
  const [calibValueStr, setCalibValueStr] = useState('');
  const [calibIsOverpay, setCalibIsOverpay] = useState(false);
  const [calibNote, setCalibNote] = useState('余额校准');

  const openCalibrate = (acc: Account) => {
    const bal = netWorth.accountBalances.get(acc.id) ?? acc.initialBalanceCents;
    if (acc.type === 'liability') {
      setCalibIsOverpay(bal > 0);
      setCalibValueStr(centsToYuanString(Math.abs(bal)));
    } else {
      setCalibIsOverpay(false);
      setCalibValueStr(centsToYuanString(bal));
    }
    setCalibNote('余额校准');
    setCalibratingAcc(acc);
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const spec = SUBTYPE_DEFAULTS[accSubType];
    try {
      let initCents = accInitStr.trim() ? parseAmountToCents(accInitStr) : 0;
      if (spec.type === 'liability') {
        initCents = accIsOverpay ? Math.abs(initCents) : -Math.abs(initCents);
      }
      await createAccount({
        name: accName,
        type: spec.type,
        subType: accSubType,
        initialBalanceCents: initCents,
        icon: spec.icon,
        color: spec.color,
        includeInNetWorth: accIncludeNetWorth
      });
      onToast('账户已创建', 'success');
      setAccName('');
      setAccInitStr('');
      setAccIsOverpay(false);
      setShowCreateAcc(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '创建失败', 'error');
    }
  };

  const handleCalibrateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!calibratingAcc) return;
    try {
      let targetCents = parseAmountToCents(calibValueStr);
      if (calibratingAcc.type === 'liability') {
        targetCents = calibIsOverpay ? Math.abs(targetCents) : -Math.abs(targetCents);
      }
      const tx = await calibrateAccountBalance(
        calibratingAcc.id,
        targetCents,
        getLocalDateString(),
        calibNote
      );
      onToast(tx ? '余额已校准并生成调整流水' : '当前余额已一致，无需调整', 'success');
      setCalibratingAcc(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '校准失败', 'error');
    }
  };

  const openEditAccount = (acc: Account) => {
    setEditAccName(acc.name);
    setEditAccIncludeNetWorth(acc.includeInNetWorth);
    setEditingAccount(acc);
  };

  const handleEditAccountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount) return;
    try {
      await updateAccount(editingAccount.id, {
        name: editAccName,
        includeInNetWorth: editAccIncludeNetWorth
      });
      onToast('账户信息已更新', 'success');
      setEditingAccount(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新失败', 'error');
    }
  };

  const toggleArchiveAccount = async (acc: Account) => {
    const next = !acc.isArchived;
    if (next && activeAccounts.length <= 1) {
      onToast('至少需要保留一个启用账户', 'error');
      return;
    }
    const bal = netWorth.accountBalances.get(acc.id) ?? acc.initialBalanceCents;
    if (next && bal !== 0 && acc.includeInNetWorth) {
      const confirmed = window.confirm(
        `账户「${acc.name}」当前仍有非零余额 ${maskAmount(formatMoney(bal), hideAmounts)}，归档后仍会计入净资产统计，确认归档吗？`
      );
      if (!confirmed) return;
    }
    await updateAccount(acc.id, { isArchived: next });
    onToast(next ? `已归档「${acc.name}」（历史流水完好保留）` : `已恢复「${acc.name}」`, 'info');
  };

  return (
    <div className="px-4 pt-3 pb-24 space-y-4">
      {/* 顶部四页签切换 + 右上角设置齿轮 */}
      <div className="flex items-center gap-2">
        <div className="flex-1 grid grid-cols-4 bg-slate-200/65 dark:bg-slate-800 p-1 rounded-2xl text-xs font-bold gap-1">
          <button
            type="button"
            onClick={() => onChangeSubTab('accounts')}
            className={`py-2 rounded-xl transition whitespace-nowrap ${
              activeSubTab === 'accounts'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            账户
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('debts')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'debts'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            借贷
            {activeDebtCount > 0 && (
              <span className="text-[10px] font-semibold opacity-60 tabular-nums">{activeDebtCount}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('reimburse')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'reimburse'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            报销
            {pendingReimburseCount > 0 && (
              <span className="text-[10px] font-semibold opacity-60 tabular-nums">{pendingReimburseCount}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onChangeSubTab('items')}
            className={`py-2 rounded-xl transition flex items-center justify-center gap-1 whitespace-nowrap ${
              activeSubTab === 'items'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            物品
            {totalActiveItemsCount > 0 && (
              <span className="text-[10px] font-semibold opacity-60 tabular-nums">{totalActiveItemsCount}</span>
            )}
          </button>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2.5 rounded-2xl surface-card text-slate-600 dark:text-slate-300 shrink-0 active:scale-95 transition"
          aria-label="打开设置与数据"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {activeSubTab === 'debts' ? (
        <DebtSection
          hideAmounts={hideAmounts}
          onToggleHideAmounts={onToggleHideAmounts}
          selectedDebtIdExternal={selectedDebtIdExternal}
          onClearExternalDebt={onClearExternalDebt}
          onToast={onToast}
        />
      ) : activeSubTab === 'reimburse' ? (
        <ReimburseSection
          hideAmounts={hideAmounts}
          onToggleHideAmounts={onToggleHideAmounts}
          highlightedTxId={highlightedReimburseTxId}
          onClearHighlightedTx={onClearHighlightedReimburseTx}
          onQuickAddReimburse={onQuickAddReimburse}
          onEditTransaction={onEditTransaction}
          onOpenInvoiceCenter={onOpenInvoiceCenter}
          onToast={onToast}
        />
      ) : activeSubTab === 'items' ? (
        <div className="space-y-3.5">
          {/* 二级三胶囊切换：装备资产 vs 消耗品 vs 冷静心愿 */}
          <div className="grid grid-cols-3 surface-card p-1 rounded-2xl gap-1">
            <button
              type="button"
              onClick={() => setItemsSubView('gear')}
              className={`py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 whitespace-nowrap ${
                itemsSubView === 'gear'
                  ? 'bg-emerald-500 text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              装备资产
              {activeGearCount > 0 && (
                <span className="text-[10px] opacity-80 tabular-nums">{activeGearCount}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setItemsSubView('consumables')}
              className={`py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 whitespace-nowrap ${
                itemsSubView === 'consumables'
                  ? 'bg-emerald-500 text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              消耗品
              {inUseConsumableCount > 0 && (
                <span className="text-[10px] opacity-80 tabular-nums">{inUseConsumableCount}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setItemsSubView('wishlist')}
              className={`py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 whitespace-nowrap ${
                itemsSubView === 'wishlist'
                  ? 'bg-emerald-500 text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              冷静心愿
              {coolingWishlistCount > 0 && (
                <span className="text-[10px] opacity-80 tabular-nums">{coolingWishlistCount}</span>
              )}
            </button>
          </div>

          {itemsSubView === 'gear' ? (
            <GearSection
              hideAmounts={hideAmounts}
              onToggleHideAmounts={onToggleHideAmounts}
              onToast={onToast}
            />
          ) : itemsSubView === 'consumables' ? (
            <ConsumableSection
              hideAmounts={hideAmounts}
              onToggleHideAmounts={onToggleHideAmounts}
              onToast={onToast}
            />
          ) : (
            <WishlistSection
              hideAmounts={hideAmounts}
              onToggleHideAmounts={onToggleHideAmounts}
              onToast={onToast}
            />
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* 极简通透白卡 · 净资产总览 */}
          <div className="hero-minimal rounded-[22px] p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-slate-400">
                    净资产{includeDebts ? '（含借贷）' : '（仅账户）'}
                  </span>
                  <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
                </div>
                <div className="text-[34px] leading-tight font-extrabold text-slate-900 dark:text-white mt-1">
                  <MoneyDisplay cents={netWorth.netWorthCents} hidden={hideAmounts} />
                </div>
              </div>
              <div className="flex gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenTransfer()}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  转账
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateAcc(true)}
                  className="px-2.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  账户
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-3.5 border-t border-slate-100 dark:border-slate-800">
              <div>
                <div className="text-[11px] text-slate-400">总资产</div>
                <div className="text-base font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                  <MoneyDisplay cents={netWorth.totalAssetsCents} hidden={hideAmounts} />
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">总负债</div>
                <div className="text-base font-bold text-rose-500 mt-0.5">
                  <MoneyDisplay cents={netWorth.totalLiabilitiesCents} hidden={hideAmounts} />
                </div>
              </div>
            </div>
          </div>

          {/* 轻分组账户清单卡（日常支付 / 银行卡 / 信用负债 / 不计净资产） */}
          <div className="surface-card rounded-[22px] overflow-hidden">
            <div className="px-4 py-3 bg-slate-50/80 dark:bg-white/[0.025] border-b border-black/[0.045] dark:border-white/[0.06] flex items-center justify-between">
              <span className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                我的账户
              </span>
              <span className="text-xs text-slate-400">共 {activeAccounts.length} 个 · 点击校准或管理</span>
            </div>
            {(() => {
              const groups = [
                {
                  key: 'daily',
                  label: '日常支付',
                  items: activeAccounts.filter((a) => a.includeInNetWorth && a.type === 'asset' && a.subType !== 'bank')
                },
                {
                  key: 'bank',
                  label: '银行卡',
                  items: activeAccounts.filter((a) => a.includeInNetWorth && a.type === 'asset' && a.subType === 'bank')
                },
                {
                  key: 'liability',
                  label: '信用负债',
                  items: activeAccounts.filter((a) => a.includeInNetWorth && a.type === 'liability')
                },
                {
                  key: 'excluded',
                  label: '不计净资产',
                  items: activeAccounts.filter((a) => !a.includeInNetWorth)
                }
              ].filter((g) => g.items.length > 0);

              return (
                <div>
                  {groups.map((grp, grpIdx) => {
                    const grpTotal = grp.items.reduce(
                      (sum, a) => sum + (netWorth.accountBalances.get(a.id) ?? a.initialBalanceCents),
                      0
                    );
                    return (
                      <div
                        key={grp.key}
                        className={grpIdx > 0 ? 'border-t border-slate-100 dark:border-slate-800' : ''}
                      >
                        {groups.length > 1 && (
                          <div className="px-4 py-1.5 bg-slate-50/60 dark:bg-white/[0.02] flex items-center justify-between text-[11px] font-bold text-slate-400">
                            <span>
                              {grp.label} ({grp.items.length})
                            </span>
                            <span className="font-mono tabular-nums">
                              {maskAmount(formatMoney(grpTotal), hideAmounts)}
                            </span>
                          </div>
                        )}
                        <div className="divide-y divide-slate-100 dark:divide-slate-800">
                          {grp.items.map((acc) => {
                            const bal = netWorth.accountBalances.get(acc.id) ?? acc.initialBalanceCents;
                            return (
                              <button
                                key={acc.id}
                                type="button"
                                onClick={() => setActionAccount(acc)}
                                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left active:bg-slate-50 dark:active:bg-slate-800/60 transition"
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  <div
                                    className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                                    style={{ backgroundColor: `${acc.color}14`, color: acc.color }}
                                  >
                                    <DynamicIcon name={acc.icon} className="w-5 h-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                                      <span className="truncate">{acc.name}</span>
                                      {acc.type === 'liability' && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-950 text-rose-500">
                                          负债
                                        </span>
                                      )}
                                      {!acc.includeInNetWorth && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-400">
                                          不计净资产
                                        </span>
                                      )}
                                    </div>
                                    {acc.type === 'liability' && bal < 0 && (
                                      <div className="text-[11px] text-rose-400 mt-0.5">待还欠款</div>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span
                                    className={`text-[15px] font-bold tabular-nums ${
                                      bal < 0 ? 'text-rose-500' : 'text-slate-900 dark:text-white'
                                    }`}
                                  >
                                    {maskAmount(formatMoney(bal), hideAmounts)}
                                  </span>
                                  <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600" />
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          {/* 可折叠的已归档账户分组 */}
          {archivedAccounts.length > 0 && (
            <div className="surface-card rounded-[20px] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="w-full px-4 py-3 flex items-center justify-between text-xs font-bold text-slate-500"
              >
                <span>已归档账户（{archivedAccounts.length}）</span>
                {showArchived ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showArchived && (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
                  {archivedAccounts.map((acc) => {
                    const bal = netWorth.accountBalances.get(acc.id) ?? acc.initialBalanceCents;
                    return (
                      <div key={acc.id} className="px-4 py-3 flex items-center justify-between text-xs">
                        <div>
                          <span className="font-semibold text-slate-600 dark:text-slate-300">{acc.name}</span>
                          <span className="ml-2 text-slate-400 tabular-nums">{maskAmount(formatMoney(bal), hideAmounts)}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void toggleArchiveAccount(acc)}
                          className="text-emerald-600 font-semibold"
                        >
                          恢复启用
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 点击账户弹出的轻量操作抽屉 */}
      {actionAccount && (() => {
        const bal = netWorth.accountBalances.get(actionAccount.id) ?? actionAccount.initialBalanceCents;
        return (
          <div
            className="fixed inset-0 z-50 bg-black/45 flex items-end sm:items-center justify-center"
            onClick={() => setActionAccount(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-3 animate-sheet-up"
            >
              <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                    style={{ backgroundColor: `${actionAccount.color}14`, color: actionAccount.color }}
                  >
                    <DynamicIcon name={actionAccount.icon} className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                      {actionAccount.name}
                    </div>
                    <div className="text-xs text-slate-400 tabular-nums">
                      当前余额 {maskAmount(formatMoney(bal), hideAmounts)}
                    </div>
                  </div>
                </div>
                <button type="button" onClick={() => setActionAccount(null)} className="p-1 text-slate-400">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = actionAccount;
                    setActionAccount(null);
                    openCalibrate(target);
                  }}
                  className="w-full px-4 py-3 rounded-2xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-sm font-bold flex items-center gap-2.5 active:scale-[0.99] transition"
                >
                  <Sliders className="w-4 h-4 text-emerald-500" />
                  校准余额
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = actionAccount;
                    setActionAccount(null);
                    openEditAccount(target);
                  }}
                  className="w-full px-4 py-3 rounded-2xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-sm font-bold flex items-center gap-2.5 active:scale-[0.99] transition"
                >
                  <Pencil className="w-4 h-4 text-sky-500" />
                  编辑账户（名称 / 净资产计入）
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fromId = actionAccount.id;
                    setActionAccount(null);
                    onOpenTransfer(fromId);
                  }}
                  className="w-full px-4 py-3 rounded-2xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-sm font-bold flex items-center gap-2.5 active:scale-[0.99] transition"
                >
                  <ArrowRightLeft className="w-4 h-4 text-slate-500" />
                  账户间转账
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const target = actionAccount;
                    setActionAccount(null);
                    await toggleArchiveAccount(target);
                  }}
                  className="w-full px-4 py-3 rounded-2xl bg-slate-50 dark:bg-slate-800 text-rose-500 text-sm font-bold flex items-center gap-2.5 active:scale-[0.99] transition"
                >
                  <Archive className="w-4 h-4" />
                  归档该账户（保留历史流水）
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 编辑账户弹窗 */}
      {editingAccount && (
        <div
          onClick={() => setEditingAccount(null)}
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleEditAccountSubmit(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">编辑账户</h3>
              <button type="button" onClick={() => setEditingAccount(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-500">账户名称</label>
                <input
                  required
                  type="text"
                  value={editAccName}
                  onChange={(e) => setEditAccName(e.target.value)}
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm outline-none"
                />
              </div>

              <label className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs cursor-pointer">
                <span>计入总净资产统计</span>
                <input
                  type="checkbox"
                  checked={editAccIncludeNetWorth}
                  onChange={(e) => setEditAccIncludeNetWorth(e.target.checked)}
                  className="accent-emerald-500"
                />
              </label>
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold"
            >
              保存修改
            </button>
          </form>
        </div>
      )}

      {/* 新建账户弹窗 */}
      {showCreateAcc && (
        <div
          onClick={() => setShowCreateAcc(false)}
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleCreateAccount(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">新增账户</h3>
              <button type="button" onClick={() => setShowCreateAcc(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-500">账户类型</label>
                <div className="grid grid-cols-3 gap-2 mt-1.5">
                  {(Object.keys(SUBTYPE_DEFAULTS) as AccountSubType[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        setAccSubType(st);
                        setAccIsOverpay(false);
                      }}
                      className={`py-2 rounded-xl text-xs font-semibold border transition ${
                        accSubType === st
                          ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {SUBTYPE_DEFAULTS[st].label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-xs text-slate-500">账户名称</label>
                <input
                  required
                  type="text"
                  value={accName}
                  onChange={(e) => setAccName(e.target.value)}
                  placeholder="例如：招商银行储蓄卡"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm outline-none"
                />
              </div>

              <div>
                <label className="text-xs text-slate-500">
                  {SUBTYPE_DEFAULTS[accSubType].type === 'liability'
                    ? accIsOverpay
                      ? '当前溢缴款金额（元）'
                      : '当前待还欠款（元，输入正数即可）'
                    : '期初余额（元）'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={accInitStr}
                  onChange={(e) => setAccInitStr(e.target.value)}
                  placeholder="0.00"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-bold outline-none"
                />
                {SUBTYPE_DEFAULTS[accSubType].type === 'liability' && (
                  <label className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={accIsOverpay}
                      onChange={(e) => setAccIsOverpay(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    当前为溢缴款（多存了钱）
                  </label>
                )}
              </div>

              <label className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs cursor-pointer">
                <span>计入总净资产统计</span>
                <input
                  type="checkbox"
                  checked={accIncludeNetWorth}
                  onChange={(e) => setAccIncludeNetWorth(e.target.checked)}
                  className="accent-emerald-500"
                />
              </label>
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold"
            >
              创建账户
            </button>
          </form>
        </div>
      )}

      {/* 余额校准弹窗 */}
      {calibratingAcc && (
        <div
          onClick={() => setCalibratingAcc(null)}
          className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleCalibrateSubmit(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">校准「{calibratingAcc.name}」</h3>
              <button type="button" onClick={() => setCalibratingAcc(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-500">
              当前账面余额：{maskAmount(formatMoney(netWorth.accountBalances.get(calibratingAcc.id) ?? calibratingAcc.initialBalanceCents), hideAmounts)}
              （校准将生成独立调整流水，不改写历史交易、不计入日常消费）
            </div>

            <div>
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {calibratingAcc.type === 'liability'
                  ? calibIsOverpay
                    ? '当前实际溢缴款（元）'
                    : '当前实际待还欠款（元，输入正数）'
                  : '当前实际余额（元）'}
              </label>
              <input
                required
                type="number"
                step="0.01"
                value={calibValueStr}
                onChange={(e) => setCalibValueStr(e.target.value)}
                className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-lg font-bold outline-none"
              />
              {calibratingAcc.type === 'liability' && (
                <label className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={calibIsOverpay}
                    onChange={(e) => setCalibIsOverpay(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  当前为溢缴款（余额为正）
                </label>
              )}
            </div>

            <div>
              <label className="text-xs text-slate-500">校准原因备注</label>
              <input
                type="text"
                value={calibNote}
                onChange={(e) => setCalibNote(e.target.value)}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold"
            >
              确认校准
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
