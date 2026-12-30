import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Pencil,
  Plus,
  RotateCcw,
  ShoppingBag,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type { WishlistItem, WishlistStatus, WishlistTargetType } from '../../types';
import {
  computeWishlistMetrics,
  computeWishlistOverview,
  COOLING_DAY_PRESETS,
  createWishlistItem,
  deleteWishlistItem,
  dropWishlistItem,
  purchaseWishlistItem,
  reopenWishlistItem,
  updateWishlistItem,
  WISHLIST_TARGET_LABELS
} from '../../services/wishlistService';
import { buildCategoryTree } from '../../services/catalogService';
import { getLocalDateString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { MoneyDisplay } from '../common/MoneyDisplay';
import { maskAmount, PrivacyEyeButton } from '../common/PrivacyEyeButton';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface WishlistSectionProps {
  hideAmounts: boolean;
  onToggleHideAmounts: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

function getDefaultExpenseCatForWishlist(target: WishlistTargetType): string {
  if (target === 'gear') return 'cat_s_shop_digital';
  if (target === 'consumable') return 'cat_s_daily_goods';
  return 'cat_s_shop_online';
}

export function WishlistSection({ hideAmounts, onToggleHideAmounts, onToast }: WishlistSectionProps) {
  const items = useLiveQuery(() => db.wishlistItems.orderBy('createdAt').reverse().toArray(), []) ?? [];
  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.isArchived), [accounts]);
  const expenseCatTree = useMemo(() => buildCategoryTree(categories, 'expense'), [categories]);

  const [statusTab, setStatusTab] = useState<WishlistStatus>('cooling');

  // 新建 / 编辑抽屉
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<WishlistItem | null>(null);
  const [formName, setFormName] = useState('');
  const [formPriceYuan, setFormPriceYuan] = useState('');
  const [formTargetType, setFormTargetType] = useState<WishlistTargetType>('gear');
  const [formCategoryLabel, setFormCategoryLabel] = useState('');
  const [formCoolingDays, setFormCoolingDays] = useState(7);
  const [formExpectedYears, setFormExpectedYears] = useState('2');
  const [formReason, setFormReason] = useState('');
  const [saving, setSaving] = useState(false);

  // 决定拿下（购买转化）抽屉
  const [purchasingItem, setPurchasingItem] = useState<WishlistItem | null>(null);
  const [buyPriceYuan, setBuyPriceYuan] = useState('');
  const [buyDate, setBuyDate] = useState(getLocalDateString());
  const [buyConvertTo, setBuyConvertTo] = useState<WishlistTargetType>('gear');
  const [buySyncTx, setBuySyncTx] = useState(true);
  const [buyAccountId, setBuyAccountId] = useState('');
  const [buyCategoryId, setBuyCategoryId] = useState('cat_s_shop_digital');
  const [buyBusy, setBuyBusy] = useState(false);

  useModalBackHandler(formOpen, () => setFormOpen(false), 'wish_form');
  useModalBackHandler(Boolean(purchasingItem), () => setPurchasingItem(null), 'wish_purchase');

  const todayStr = getLocalDateString();
  const overview = useMemo(() => computeWishlistOverview(items, todayStr), [items, todayStr]);

  const filteredItems = useMemo(() => {
    const list = items.filter((i) => i.status === statusTab);
    if (statusTab === 'cooling') {
      return [...list].sort((a, b) => a.unlockDate.localeCompare(b.unlockDate));
    }
    return list;
  }, [items, statusTab]);

  const openCreateForm = () => {
    setEditingItem(null);
    setFormName('');
    setFormPriceYuan('');
    setFormTargetType('gear');
    setFormCategoryLabel('');
    setFormCoolingDays(7);
    setFormExpectedYears('2');
    setFormReason('');
    setFormOpen(true);
  };

  const openEditForm = (item: WishlistItem) => {
    setEditingItem(item);
    setFormName(item.name);
    setFormPriceYuan(centsToYuanString(item.estimatedPriceCents));
    setFormTargetType(item.targetType);
    setFormCategoryLabel(item.categoryLabel ?? '');
    setFormCoolingDays(item.coolingDays);
    setFormExpectedYears(item.expectedUseDays ? String(Number((item.expectedUseDays / 365).toFixed(1))) : '');
    setFormReason(item.reason);
    setFormOpen(true);
  };

  const openPurchaseModal = (item: WishlistItem) => {
    setPurchasingItem(item);
    setBuyPriceYuan(centsToYuanString(item.estimatedPriceCents));
    setBuyDate(getLocalDateString());
    setBuyConvertTo(item.targetType);
    setBuySyncTx(true);
    setBuyAccountId(activeAccounts[0]?.id ?? 'acc_wechat');
    setBuyCategoryId(getDefaultExpenseCatForWishlist(item.targetType));
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      onToast('请输入想买的物品名称', 'error');
      return;
    }
    setSaving(true);
    try {
      const priceCents = parseAmountToCents(formPriceYuan);
      const yearsNum = Number(formExpectedYears);
      const expectedUseDays =
        formExpectedYears.trim() && Number.isFinite(yearsNum) && yearsNum > 0
          ? Math.round(yearsNum * 365)
          : undefined;

      if (editingItem) {
        await updateWishlistItem(editingItem.id, {
          name: formName,
          estimatedPriceCents: priceCents,
          targetType: formTargetType,
          categoryLabel: formCategoryLabel,
          coolingDays: formCoolingDays,
          expectedUseDays: expectedUseDays ?? null,
          reason: formReason
        });
        onToast('心愿已更新', 'success');
      } else {
        await createWishlistItem({
          name: formName,
          estimatedPriceCents: priceCents,
          targetType: formTargetType,
          categoryLabel: formCategoryLabel,
          coolingDays: formCoolingDays,
          expectedUseDays,
          reason: formReason
        });
        onToast(`已加入冷静期（${formCoolingDays} 天后再决定）`, 'success');
      }
      setFormOpen(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDrop = async (item: WishlistItem) => {
    await dropWishlistItem(item.id);
    onToast(
      `成功拔草「${item.name}」！理智省下 ${maskAmount(formatMoney(item.estimatedPriceCents), hideAmounts)}`,
      'success'
    );
  };

  const handleReopen = async (item: WishlistItem) => {
    await reopenWishlistItem(item.id, 7);
    onToast(`已重新放入冷静期（7 天）`, 'info');
  };

  const handleConfirmPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!purchasingItem) return;
    setBuyBusy(true);
    try {
      const finalPriceCents = parseAmountToCents(buyPriceYuan);
      await purchaseWishlistItem(purchasingItem.id, {
        finalPriceCents,
        purchaseDate: buyDate,
        convertTo: buyConvertTo,
        categoryLabel: purchasingItem.categoryLabel,
        syncTransaction: buySyncTx,
        accountId: buyAccountId,
        expenseCategoryId: buyCategoryId
      });
      const destLabel = WISHLIST_TARGET_LABELS[buyConvertTo];
      const toastMsg =
        buyConvertTo === 'expense' && !buySyncTx
          ? `已标记拿下「${purchasingItem.name}」（未生成消费账单）`
          : buySyncTx
            ? `已拿下「${purchasingItem.name}」，同步入「${destLabel}」并记账`
            : `已拿下「${purchasingItem.name}」，同步入「${destLabel}」`;
      onToast(toastMsg, 'success');
      setPurchasingItem(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '转化失败', 'error');
    } finally {
      setBuyBusy(false);
    }
  };

  const handleDelete = async (item: WishlistItem) => {
    if (!window.confirm(`确定删除心愿「${item.name}」吗？`)) return;
    await deleteWishlistItem(item.id);
    onToast('已删除该心愿', 'info');
  };

  return (
    <div className="space-y-3.5">
      {/* 顶部极简白卡 · 拔草省钱战绩 */}
      <div className="hero-minimal rounded-[22px] p-5 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-400">冷静避坑累计省下</span>
              <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onLight" />
            </div>
            <div className="text-[32px] leading-tight font-extrabold text-[#00A087] dark:text-[#19B89D] mt-1">
              <MoneyDisplay cents={overview.savedByDroppingCents} hidden={hideAmounts} />
            </div>
          </div>
          <button
            type="button"
            onClick={openCreateForm}
            className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 shrink-0 active:scale-95 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            记心愿
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-center">
          <div>
            <div className="text-[10px] text-slate-400">冷静中</div>
            <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {overview.coolingCount} 件
            </div>
          </div>
          <div className="border-x border-slate-100 dark:border-slate-800">
            <div className="text-[10px] text-slate-400">冷静总金额</div>
            <div className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {maskAmount(formatMoney(overview.coolingTotalCents, { compact: true }), hideAmounts)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">成功拔草</div>
            <div className="text-sm font-extrabold text-[#00A087] dark:text-[#19B89D] tabular-nums mt-0.5">
              {overview.droppedCount} 件
            </div>
          </div>
        </div>
      </div>

      {/* 状态切换胶囊 */}
      <div className="grid grid-cols-3 bg-slate-200/65 dark:bg-slate-800 p-1 rounded-2xl text-xs font-bold gap-1">
        {(
          [
            { id: 'cooling', label: `冷静中 (${overview.coolingCount})` },
            { id: 'dropped', label: `已拔草 (${overview.droppedCount})` },
            { id: 'purchased', label: `已拿下 (${overview.purchasedCount})` }
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setStatusTab(t.id)}
            className={`py-2 rounded-xl transition whitespace-nowrap ${
              statusTab === t.id
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-500'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* 心愿列表 */}
      {filteredItems.length === 0 ? (
        <div className="surface-card rounded-[22px] p-8 text-center space-y-2">
          <Sparkles className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
          <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
            {statusTab === 'cooling'
              ? '暂无冷静中的心愿'
              : statusTab === 'dropped'
                ? '还没有拔草记录'
                : '还没有已拿下的心愿'}
          </div>
          <div className="text-xs text-slate-400 leading-relaxed">
            {statusTab === 'cooling'
              ? '看到想买的数码、装备或鞋服先别急着下单，丢进这里冷静 7 天，冲动消费少一半！'
              : '冷静期后决定不买就会计入你的「拔草省钱战绩」。'}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const m = computeWishlistMetrics(item, todayStr);
            return (
              <div key={item.id} className="surface-card rounded-[20px] p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                        {item.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 text-[10px] font-semibold">
                        {WISHLIST_TARGET_LABELS[item.targetType]}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                      {item.status === 'cooling' ? (
                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            m.isUnlocked ? 'text-[#00A087] dark:text-[#19B89D]' : 'text-[#3C5488] dark:text-[#6E88C4]'
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          {m.isUnlocked ? '冷静期已满 · 可以决定了' : `还剩 ${m.remainingDays} 天解禁 (${item.unlockDate})`}
                        </span>
                      ) : item.status === 'dropped' ? (
                        <span className="text-[#00A087] dark:text-[#19B89D] font-semibold">
                          已于 {item.decidedDate ?? item.startDate} 理智拔草
                        </span>
                      ) : (
                        <span className="text-slate-500 font-semibold">
                          已于 {item.decidedDate ?? item.startDate} 决定拿下
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-base font-extrabold tabular-nums text-slate-900 dark:text-white">
                      {maskAmount(formatMoney(item.estimatedPriceCents), hideAmounts)}
                    </span>
                    {item.status === 'cooling' && (
                      <button
                        type="button"
                        onClick={() => openEditForm(item)}
                        className="p-1 text-slate-400 hover:text-slate-600"
                        aria-label="编辑心愿"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDelete(item)}
                      className="p-1 text-slate-300 hover:text-rose-500"
                      aria-label="删除心愿"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* 冷静期进度条 */}
                {item.status === 'cooling' && (
                  <div className="space-y-1">
                    <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(6, m.progressPercent)}%`,
                          backgroundColor: m.isUnlocked ? '#00A087' : '#3C5488'
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* 理性换算尺 */}
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2 flex-wrap tabular-nums">
                  <span>
                    ≈ <strong className="text-slate-700 dark:text-slate-200">{m.canteenMeals}</strong> 顿食堂饭 ·{' '}
                    <strong className="text-slate-700 dark:text-slate-200">{m.zeroColas}</strong> 瓶无糖可乐
                  </span>
                  {m.projectedDailyCents !== null && (
                    <span className="font-mono font-bold text-[#3C5488] dark:text-[#6E88C4]">
                      预期 {maskAmount(formatMoney(m.projectedDailyCents), hideAmounts)}/天
                    </span>
                  )}
                </div>

                {item.reason && (
                  <div className="text-xs text-slate-500 dark:text-slate-400 px-0.5">
                    理由：{item.reason}
                  </div>
                )}

                {/* 操作按钮 */}
                {item.status === 'cooling' ? (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleDrop(item)}
                      className="py-2 rounded-xl bg-[#00A087]/10 text-[#00A087] dark:text-[#19B89D] text-xs font-bold flex items-center justify-center gap-1 active:scale-95 transition"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      成功拔草 (省钱)
                    </button>
                    <button
                      type="button"
                      onClick={() => openPurchaseModal(item)}
                      className="py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold flex items-center justify-center gap-1 active:scale-95 transition"
                    >
                      <ShoppingBag className="w-3.5 h-3.5" />
                      {m.isUnlocked ? '决定拿下' : '提前拿下'}
                    </button>
                  </div>
                ) : item.status === 'dropped' ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleReopen(item)}
                      className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-semibold flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      重新放回冷静期
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* ---------- 新建 / 编辑心愿抽屉 ---------- */}
      {formOpen && (
        <div
          className="fixed inset-0 z-[55] bg-black/50 flex items-end sm:items-center justify-center pt-10"
          onClick={() => setFormOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSaveForm(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[88dvh] overflow-y-auto shadow-2xl space-y-3.5 animate-sheet-up"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                {editingItem ? '编辑冷静心愿' : '添加冷静期心愿'}
              </h3>
              <button type="button" onClick={() => setFormOpen(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-500">想买什么？</label>
                <input
                  required
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：索尼降噪耳机、机械键盘、公路车锁鞋"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-xs font-semibold text-slate-500">预估价格 (元)</label>
                  <input
                    required
                    type="text"
                    inputMode="decimal"
                    value={formPriceYuan}
                    onChange={(e) => setFormPriceYuan(e.target.value)}
                    placeholder="如 1299"
                    className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-mono font-bold outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-500">预期使用年限 (年，选填)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.1"
                    max="20"
                    value={formExpectedYears}
                    onChange={(e) => setFormExpectedYears(e.target.value)}
                    placeholder="如 2"
                    className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-mono font-bold outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-500 block mb-1.5">
                  冷静期时长（当前 {formCoolingDays} 天）
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {COOLING_DAY_PRESETS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setFormCoolingDays(d)}
                      className={`py-2 rounded-xl text-xs font-bold transition ${
                        formCoolingDays === d
                          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {d} 天
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-500 block mb-1.5">如果真买了，归入哪一类？</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['gear', 'consumable', 'expense'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setFormTargetType(t)}
                      className={`py-2 rounded-xl text-xs font-bold transition ${
                        formTargetType === t
                          ? 'bg-emerald-500 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {WISHLIST_TARGET_LABELS[t]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-500">为什么想买？（写下来帮自己冷静思考）</label>
                <input
                  type="text"
                  value={formReason}
                  onChange={(e) => setFormReason(e.target.value)}
                  placeholder="例如：实验室太吵，降噪能提升写论文效率"
                  className="mt-1 w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold active:scale-[0.99] transition disabled:opacity-50"
            >
              {saving ? '保存中...' : editingItem ? '保存修改' : '开始冷静倒计时'}
            </button>
          </form>
        </div>
      )}

      {/* ---------- 决定拿下（一键转化）抽屉 ---------- */}
      {purchasingItem && (
        <div
          className="fixed inset-0 z-[55] bg-black/50 flex items-end sm:items-center justify-center pt-10"
          onClick={() => setPurchasingItem(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleConfirmPurchase(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb space-y-3.5 shadow-2xl animate-sheet-up"
          >
            <div className="flex items-center justify-between">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                  决定拿下 · {purchasingItem.name}
                </h3>
                <div className="text-[11px] text-slate-400">确认实际成交价与流转去向，绝不重复记账</div>
              </div>
              <button type="button" onClick={() => setPurchasingItem(null)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-xs font-semibold text-slate-500">实际成交价 (元)</label>
                <input
                  required
                  type="text"
                  inputMode="decimal"
                  value={buyPriceYuan}
                  onChange={(e) => setBuyPriceYuan(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm font-mono font-bold outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500">购买日期</label>
                <input
                  type="date"
                  value={buyDate}
                  onChange={(e) => setBuyDate(e.target.value)}
                  className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-500 block mb-1.5">一键流转至</label>
              <div className="grid grid-cols-3 gap-1.5">
                {(['gear', 'consumable', 'expense'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setBuyConvertTo(t);
                      setBuyCategoryId(getDefaultExpenseCatForWishlist(t));
                    }}
                    className={`py-2 rounded-xl text-xs font-bold transition ${
                      buyConvertTo === t
                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {WISHLIST_TARGET_LABELS[t]}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3 space-y-2.5">
              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span className="font-semibold text-slate-700 dark:text-slate-200">同步生成一笔消费账单</span>
                <input
                  type="checkbox"
                  checked={buySyncTx}
                  onChange={(e) => setBuySyncTx(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500"
                />
              </label>
              {buySyncTx && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] text-slate-500 block mb-1">付款账户</label>
                    <select
                      value={buyAccountId}
                      onChange={(e) => setBuyAccountId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-500 block mb-1">支出分类</label>
                    <select
                      value={buyCategoryId}
                      onChange={(e) => setBuyCategoryId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    >
                      {expenseCatTree.map((g) => (
                        <optgroup key={g.parent.id} label={g.parent.name}>
                          {(g.children.length > 0 ? g.children : [g.parent]).map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {g.parent.name} · {cat.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={buyBusy}
              className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold active:scale-[0.99] transition disabled:opacity-50"
            >
              {buyBusy ? '处理中...' : '确认拿下并转化'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
