import { useState } from 'react';
import { AlertTriangle, Check, FileSpreadsheet, RotateCcw, Upload, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import {
  commitImportPreview,
  parseBillFile,
  rollbackImportBatch,
  type BillPlatform,
  type ImportPreviewRow,
  type ParsedBillPreview
} from '../../services/importExportService';
import { buildCategoryTree } from '../../services/catalogService';
import { formatMoney } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';

interface ImportBillModalProps {
  isOpen: boolean;
  onClose: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

export function ImportBillModal({ isOpen, onClose, onToast }: ImportBillModalProps) {
  useModalBackHandler(isOpen, onClose, 'import_bill');

  const accounts = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), []) ?? [];
  const categories = useLiveQuery(() => db.categories.orderBy('sortOrder').toArray(), []) ?? [];
  const batches = useLiveQuery(() => db.importBatches.orderBy('createdAt').reverse().toArray(), []) ?? [];

  const activeAccounts = accounts.filter((a) => !a.isArchived);
  const expenseCatTree = buildCategoryTree(categories, 'expense');
  const incomeCatTree = buildCategoryTree(categories, 'income');

  const [preferredPlatform, setPreferredPlatform] = useState<BillPlatform | 'auto'>('auto');
  const [preview, setPreview] = useState<ParsedBillPreview | null>(null);
  const [rows, setRows] = useState<ImportPreviewRow[]>([]);
  const [paymentMap, setPaymentMap] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [calibrationNotice, setCalibrationNotice] = useState<string[]>([]);
  const [visibleLimit, setVisibleLimit] = useState(80);
  const [rowFilter, setRowFilter] = useState<'all' | 'selected' | 'duplicate'>('all');

  if (!isOpen) return null;

  const platformLabel = (p: BillPlatform) =>
    p === 'wechat' ? '微信' : p === 'alipay' ? '支付宝' : p === 'jinsha' ? '鲸鲨记账' : 'CSV账单';

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setLoading(true);
    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parseBillFile(
        file.name,
        buffer,
        preferredPlatform === 'auto' ? undefined : preferredPlatform
      );
      setPreview(parsed);
      setRows(parsed.rows);
      setPaymentMap(parsed.suggestedAccountMap);
      setVisibleLimit(80);
      setRowFilter('all');
      onToast(`解析完成（${platformLabel(parsed.platform)}）：共 ${parsed.rows.length} 条可审核记录`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '账单解析失败', 'error');
    } finally {
      setLoading(false);
    }
  };

  const toggleRow = (rowId: string) => {
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, selected: !r.selected } : r)));
  };

  const updateRow = (rowId: string, patch: Partial<ImportPreviewRow>) => {
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const selectedRows = rows.filter((r) => r.selected);
  const selectedSummary = selectedRows.reduce(
    (acc, r) => {
      if (r.type === 'expense') {
        acc.expenseNetCents += r.amountCents;
        acc.hasExpense = true;
      } else if (r.type === 'refund') {
        acc.expenseNetCents -= r.amountCents;
        acc.hasExpense = true;
      } else if (r.type === 'income') {
        acc.incomeCents += r.amountCents;
        acc.hasIncome = true;
      } else if (r.type === 'transfer') {
        acc.transferCount += 1;
      }
      return acc;
    },
    { expenseNetCents: 0, hasExpense: false, incomeCents: 0, hasIncome: false, transferCount: 0 }
  );

  const handleCommit = async () => {
    if (!preview) return;
    setCommitting(true);
    try {
      const result = await commitImportPreview(preview.platform, preview.fileName, rows, paymentMap);
      onToast(`已导入 ${result.batch.importedCount} 条账单（跳过 ${result.batch.skippedCount} 条）`, 'success');
      if (result.calibrationWarnings.length > 0) {
        setCalibrationNotice(result.calibrationWarnings);
      }
      setPreview(null);
      setRows([]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导入失败', 'error');
    } finally {
      setCommitting(false);
    }
  };

  const handleRollback = async (batchId: string, fileName: string) => {
    if (rollingBackId) return;
    if (!window.confirm(`确认撤销整批导入「${fileName}」并回滚关联账户余额？`)) return;
    setRollingBackId(batchId);
    try {
      const count = await rollbackImportBatch(batchId);
      onToast(`已撤销导入批次，共移除 ${count} 条流水`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '撤销失败', 'error');
    } finally {
      setRollingBackId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50 dark:bg-slate-950 app-viewport">
      <div className="safe-pt bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between">
        <button type="button" onClick={onClose} className="w-10 h-10 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300">
          <X className="w-5 h-5" />
        </button>
        <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
          <FileSpreadsheet className="w-4 h-4 text-emerald-500" />
          账单导入（微信 / 支付宝 / 鲸鲨 / CSV）
        </div>
        <div className="w-10" />
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {calibrationNotice.length > 0 && (
          <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 p-3.5 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                <span>余额校准日期提示（请核对账户余额）</span>
              </div>
              <button
                type="button"
                onClick={() => setCalibrationNotice([])}
                className="p-0.5 text-amber-600 dark:text-amber-300 shrink-0"
                aria-label="关闭提示"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1 text-[11px] text-amber-800/90 dark:text-amber-200/90 leading-relaxed">
              {calibrationNotice.map((msg, i) => (
                <p key={i}>{msg}</p>
              ))}
            </div>
          </div>
        )}
        {!preview ? (
          <>
            {/* 上传引导卡 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold">选择账单文件（先审核再入账）</span>
                <select
                  value={preferredPlatform}
                  onChange={(e) => setPreferredPlatform(e.target.value as BillPlatform | 'auto')}
                  className="text-xs px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 outline-none"
                >
                  <option value="auto">自动识别格式</option>
                  <option value="wechat">微信账单</option>
                  <option value="alipay">支付宝账单</option>
                  <option value="jinsha">鲸鲨记账 CSV</option>
                  <option value="csv">通用 / 轻记 CSV</option>
                </select>
              </div>

              <label className="flex flex-col items-center justify-center gap-2 py-8 px-4 rounded-2xl border-2 border-dashed border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 cursor-pointer">
                <Upload className="w-8 h-8 text-emerald-500" />
                <span className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                  {loading ? '正在解码并解析账单...' : '点击选择 CSV 或 XLSX 账单文件'}
                </span>
                <span className="text-[11px] text-slate-500 text-center">
                  支持微信、支付宝、鲸鲨记账及通用 CSV/XLSX，自动处理 GBK 编码、去重与分类映射
                </span>
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => {
                    void handleFileChange(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {/* 历史导入批次与一键撤销 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <h4 className="text-xs font-bold text-slate-500">历史导入批次（支持整批撤销）</h4>
              {batches.length === 0 ? (
                <div className="text-xs text-slate-400 py-4 text-center">暂无导入记录</div>
              ) : (
                batches.map((b) => (
                  <div
                    key={b.id}
                    className="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                        [{platformLabel(b.platform)}] {b.fileName}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        导入 {b.importedCount} 笔 · 跳过 {b.skippedCount} 笔 · 合计 {formatMoney(b.totalAmountCents)}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(rollingBackId)}
                      onClick={() => void handleRollback(b.id, b.fileName)}
                      className="shrink-0 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950 text-rose-600 dark:text-rose-300 text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {rollingBackId === b.id ? '撤销中...' : '撤销'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </>
        ) : (
          <>
            {/* 步骤 1：支付方式 -> 本地账户映射 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                    步骤 1：核对支付方式 → 本地账户映射
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    将银行卡、花呗、零钱分别映射到对应本地账户，避免单账户余额爆负
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPreview(null);
                    setRows([]);
                  }}
                  className="text-xs text-slate-500 underline shrink-0"
                >
                  重选文件
                </button>
              </div>

              <div className="space-y-2">
                {preview.paymentMethods.map((pm) => (
                  <div key={pm} className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-200 truncate max-w-[48%]">{pm}</span>
                    <select
                      value={paymentMap[pm] ?? ''}
                      onChange={(e) => setPaymentMap((prev) => ({ ...prev, [pm]: e.target.value }))}
                      className="flex-1 max-w-[50%] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none"
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>{acc.name}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>

            {/* 步骤 2：逐条预览与审核 */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                  步骤 2：审核明细（共 {rows.length} 条，已勾选 {selectedRows.length} 条）
                </span>
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setRows((prev) =>
                        prev.map((r) =>
                          r.isDuplicate || r.type === 'transfer' ? r : { ...r, selected: true }
                        )
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-semibold"
                  >
                    全选新增
                  </button>
                  <button
                    type="button"
                    onClick={() => setRows((prev) => prev.map((r) => ({ ...r, selected: false })))}
                    className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold"
                  >
                    全不选
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 px-1 text-[11px]">
                {([
                  { id: 'all', label: `全部 (${rows.length})` },
                  { id: 'selected', label: `待导入 (${selectedRows.length})` },
                  { id: 'duplicate', label: `重复跳过 (${rows.filter((r) => r.isDuplicate).length})` }
                ] as const).map((tabItem) => (
                  <button
                    key={tabItem.id}
                    type="button"
                    onClick={() => {
                      setRowFilter(tabItem.id);
                      setVisibleLimit(80);
                    }}
                    className={`px-2.5 py-1 rounded-lg font-semibold ${
                      rowFilter === tabItem.id
                        ? 'bg-slate-900 dark:bg-emerald-500 text-white'
                        : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {tabItem.label}
                  </button>
                ))}
              </div>

              {(() => {
                const filtered = rows.filter((r) =>
                  rowFilter === 'selected' ? r.selected : rowFilter === 'duplicate' ? r.isDuplicate : true
                );
                const displayed = filtered.slice(0, visibleLimit);
                return (
                  <>
                    {displayed.map((row) => {
                      const catTree = row.type === 'income' ? incomeCatTree : expenseCatTree;
                      return (
                        <div
                          key={row.rowId}
                          className={`bg-white dark:bg-slate-900 rounded-2xl p-3 border space-y-2 ${
                            row.isDuplicate
                              ? 'border-slate-200 dark:border-slate-800 opacity-60'
                              : row.possibleManualDuplicate
                                ? 'border-amber-300 dark:border-amber-700'
                                : 'border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={row.selected}
                              onChange={() => toggleRow(row.rowId)}
                              className="mt-1 w-4 h-4 accent-emerald-500 shrink-0"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                  {row.note}
                                </span>
                                <span
                                  className={`text-sm font-bold tabular-nums shrink-0 ${
                                    row.type === 'expense'
                                      ? 'text-rose-500'
                                      : row.type === 'income'
                                        ? 'text-emerald-500'
                                        : row.type === 'refund'
                                          ? 'text-amber-500'
                                          : 'text-blue-500'
                                  }`}
                                >
                                  {row.type === 'expense' ? '-' : row.type === 'income' || row.type === 'refund' ? '+' : ''}
                                  {formatMoney(row.amountCents)}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-2 gap-y-0.5 mt-0.5">
                                <span>{row.date} {row.time ?? ''}</span>
                                <span>{row.paymentMethod}</span>
                                <span>{row.type === 'refund' ? '退款(冲减支出)' : row.type === 'transfer' ? '中性/转账' : row.statusText}</span>
                                {row.matchedRuleName && (
                                  <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-semibold">
                                    规则: {row.matchedRuleName}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {(row.isDuplicate || row.possibleManualDuplicate || row.skipReason) && (
                            <div className="text-[11px] flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              {row.isDuplicate
                                ? `重复跳过：${row.duplicateReason}`
                                : row.possibleManualDuplicate
                                  ? '提示：同日同金额已有手动记账，请核对是否重复'
                                  : row.skipReason}
                            </div>
                          )}

                          {row.selected && (
                            <div className="flex items-center gap-2 pl-6">
                              {row.type === 'transfer' ? (
                                <select
                                  value={row.toAccountId ?? ''}
                                  onChange={(e) => updateRow(row.rowId, { toAccountId: e.target.value })}
                                  className="flex-1 text-xs px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                                >
                                  <option value="">请选择转账目标账户（必填）</option>
                                  {activeAccounts.map((a) => (
                                    <option key={a.id} value={a.id}>转入：{a.name}</option>
                                  ))}
                                </select>
                              ) : (
                                <select
                                  value={row.categoryId ?? ''}
                                  onChange={(e) => updateRow(row.rowId, { categoryId: e.target.value })}
                                  className="flex-1 text-xs px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                                >
                                  {catTree.map((g) => (
                                    <optgroup key={g.parent.id} label={g.parent.name}>
                                      {(g.children.length > 0 ? g.children : [g.parent]).map((c) => (
                                        <option key={c.id} value={c.id}>
                                          {g.parent.name} · {c.name}
                                        </option>
                                      ))}
                                    </optgroup>
                                  ))}
                                </select>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {filtered.length > visibleLimit && (
                      <button
                        type="button"
                        onClick={() => setVisibleLimit((n) => n + 150)}
                        className="w-full py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold text-emerald-600"
                      >
                        加载更多（当前显示 {displayed.length} / {filtered.length} 条，点底部「确认导入」会导入全部已勾选的 {selectedRows.length} 条）
                      </button>
                    )}
                  </>
                );
              })()}
            </div>
          </>
        )}
      </div>

      {preview && (
        <div className="safe-pb bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500 min-w-0 space-y-0.5">
            <div>
              将导入 <span className="font-bold text-slate-900 dark:text-white">{selectedRows.length}</span> 笔
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
              {selectedSummary.hasExpense && (
                <span>
                  净支 <span className="font-bold text-rose-600">{formatMoney(selectedSummary.expenseNetCents)}</span>
                </span>
              )}
              {selectedSummary.hasIncome && (
                <span>
                  收入 <span className="font-bold text-emerald-600">{formatMoney(selectedSummary.incomeCents)}</span>
                </span>
              )}
              {selectedSummary.transferCount > 0 && (
                <span>
                  转账 <span className="font-bold text-blue-600">{selectedSummary.transferCount} 笔</span>
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={committing || selectedRows.length === 0}
            onClick={() => void handleCommit()}
            className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Check className="w-4 h-4" />
            {committing ? '导入中...' : '确认导入'}
          </button>
        </div>
      )}
    </div>
  );
}
