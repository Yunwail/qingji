import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Link2,
  Paperclip,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  User,
  X
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/database';
import type { Invoice, InvoiceHeader, InvoiceStatus, Transaction } from '../../types';
import {
  createInvoice,
  dataUrlToBlob,
  deleteInvoice,
  deleteInvoiceHeader,
  downloadInvoiceAttachment,
  formatInvoiceHeaderForCopy,
  prepareInvoiceAttachment,
  saveInvoiceHeader,
  updateInvoice,
  type PreparedAttachment
} from '../../services/invoiceService';
import { isReimbursableExpense } from '../../services/reimburseService';
import { getLocalDateString } from '../../utils/date';
import { centsToYuanString, formatMoney, parseAmountToCents } from '../../utils/money';
import { useModalBackHandler } from '../../hooks/useModalBackHandler';
import { maskAmount, PrivacyEyeButton } from '../common/PrivacyEyeButton';

function deriveInvoiceStatusFromTx(linkedTx?: Transaction): InvoiceStatus {
  if (!linkedTx) return 'unused';
  if (linkedTx.reimburseStatus === 'reimbursed') return 'reimbursed';
  if (linkedTx.reimburseStage === 'submitted') return 'submitted';
  return 'unused';
}

interface InvoiceCenterModalProps {
  isOpen: boolean;
  initialTab?: 'invoices' | 'headers';
  /** 从某笔待报销订单直接点击「上传发票」传入，自动预填并打开上传弹窗 */
  prefillTx?: Transaction | null;
  /** 从某笔待报销订单直接点击「查看发票」传入，自动筛选定位该订单关联的发票 */
  filterTxId?: string | null;
  hideAmounts?: boolean;
  onToggleHideAmounts?: () => void;
  onClose: () => void;
  onLocateReimburseTx: (txId: string) => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
}

const STATUS_LABELS: Record<InvoiceStatus, { label: string; badgeClass: string }> = {
  unused: { label: '未报销', badgeClass: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' },
  submitted: { label: '已提交', badgeClass: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' },
  reimbursed: { label: '已报销', badgeClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' }
};

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function InvoiceCenterModal({
  isOpen,
  initialTab = 'invoices',
  prefillTx = null,
  filterTxId = null,
  hideAmounts = false,
  onToggleHideAmounts,
  onClose,
  onLocateReimburseTx,
  onToast
}: InvoiceCenterModalProps) {
  const invoices =
    useLiveQuery(() => db.invoices.toArray().then((l) => l.sort((a, b) => b.createdAt - a.createdAt)), []) ?? [];
  const headers =
    useLiveQuery(() => db.invoiceHeaders.toArray().then((l) => l.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.createdAt - a.createdAt)), []) ?? [];
  const transactions = useLiveQuery(() => db.transactions.toArray(), []) ?? [];

  const reimburseTxs = useMemo(
    () => transactions.filter(isReimbursableExpense).sort((a, b) => b.date.localeCompare(a.date)),
    [transactions]
  );
  const txMap = useMemo(() => new Map(transactions.map((t) => [t.id, t])), [transactions]);
  const headerMap = useMemo(() => new Map(headers.map((h) => [h.id, h])), [headers]);

  const [tab, setTab] = useState<'invoices' | 'headers'>(initialTab);
  const [activeFilterTxId, setActiveFilterTxId] = useState<string | null>(filterTxId);
  const [statusFilter, setStatusFilter] = useState<'all' | InvoiceStatus>('all');
  const [keyword, setKeyword] = useState('');

  // 上传发票表单
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [attachment, setAttachment] = useState<PreparedAttachment | null>(null);
  const [invTitle, setInvTitle] = useState('');
  const [invAmountStr, setInvAmountStr] = useState('');
  const [invDate, setInvDate] = useState(getLocalDateString());
  const [invNo, setInvNo] = useState('');
  const [invSeller, setInvSeller] = useState('');
  const [invTxId, setInvTxId] = useState('');
  const [invHeaderId, setInvHeaderId] = useState('');
  const [invNote, setInvNote] = useState('');
  const [uploading, setUploading] = useState(false);
  const headerAutoFilledRef = useRef(false);

  // 预览发票附件
  const [previewInv, setPreviewInv] = useState<Invoice | null>(null);

  // 抬头表单
  const [showHeaderForm, setShowHeaderForm] = useState(false);
  const [editingHeaderId, setEditingHeaderId] = useState<string | undefined>(undefined);
  const [hdrName, setHdrName] = useState('');
  const [hdrType, setHdrType] = useState<'company' | 'personal'>('company');
  const [hdrTaxId, setHdrTaxId] = useState('');
  const [hdrAddress, setHdrAddress] = useState('');
  const [hdrPhone, setHdrPhone] = useState('');
  const [hdrBankName, setHdrBankName] = useState('');
  const [hdrBankAccount, setHdrBankAccount] = useState('');
  const [hdrEmail, setHdrEmail] = useState('');
  const [hdrDefault, setHdrDefault] = useState(true);

  const handleBack = () => {
    if (previewInv) setPreviewInv(null);
    else if (showUploadForm) setShowUploadForm(false);
    else if (showHeaderForm) setShowHeaderForm(false);
    else onClose();
  };
  useModalBackHandler(isOpen, handleBack, 'invoice_center');

  // 根据外部打开意图初始化状态
  useEffect(() => {
    if (!isOpen) return;
    setTab(initialTab);
    setActiveFilterTxId(filterTxId);
    setPreviewInv(null);
    setShowHeaderForm(false);

    if (prefillTx) {
      setTab('invoices');
      setShowUploadForm(true);
      setAttachment(null);
      setInvTitle(prefillTx.note || '报销电子发票');
      setInvAmountStr(centsToYuanString(prefillTx.amountCents));
      setInvDate(prefillTx.date);
      setInvNo('');
      setInvSeller('');
      setInvTxId(prefillTx.id);
      const defHdr = headers.find((h) => h.isDefault);
      setInvHeaderId(defHdr?.id ?? '');
      headerAutoFilledRef.current = Boolean(defHdr);
      setInvNote('');
    } else {
      setShowUploadForm(false);
      headerAutoFilledRef.current = false;
    }
  }, [isOpen, initialTab, prefillTx, filterTxId]);

  // 当抬头列表异步返回后，为刚打开的上传表单自动补填默认抬头（仅自动填充一次，不覆盖用户手动清除）
  useEffect(() => {
    if (!showUploadForm) {
      headerAutoFilledRef.current = false;
      return;
    }
    if (headerAutoFilledRef.current || invHeaderId || headers.length === 0) return;
    const defHdr = headers.find((h) => h.isDefault);
    if (defHdr) {
      setInvHeaderId(defHdr.id);
      headerAutoFilledRef.current = true;
    }
  }, [showUploadForm, invHeaderId, headers]);

  if (!isOpen) return null;

  const filteredInvoices = invoices.filter((inv) => {
    if (activeFilterTxId && inv.transactionId !== activeFilterTxId) return false;
    if (statusFilter !== 'all' && inv.status !== statusFilter) return false;
    if (keyword.trim()) {
      const kw = keyword.trim().toLowerCase();
      const text = `${inv.title} ${inv.invoiceNo ?? ''} ${inv.sellerName ?? ''} ${inv.note}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });

  const unusedTotalCents = invoices
    .filter((i) => i.status !== 'reimbursed')
    .reduce((s, i) => s + i.amountCents, 0);

  const openBlankUpload = () => {
    setAttachment(null);
    setInvTitle('');
    setInvAmountStr('');
    setInvDate(getLocalDateString());
    setInvNo('');
    setInvSeller('');
    setInvTxId(activeFilterTxId ?? '');
    const defHdr = headers.find((h) => h.isDefault);
    setInvHeaderId(defHdr?.id ?? '');
    setInvNote('');
    setShowUploadForm(true);
  };

  const handleSelectAttachment = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const prepared = await prepareInvoiceAttachment(file);
      setAttachment(prepared);
      if (!invTitle.trim()) {
        setInvTitle(file.name.replace(/\.[^.]+$/, ''));
      }
      onToast(`已读取附件：${prepared.fileName}`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '读取附件失败', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attachment) {
      onToast('请先选择 PDF 或图片发票附件', 'error');
      return;
    }
    try {
      const amountCents = parseAmountToCents(invAmountStr);
      const linkedTx = invTxId ? txMap.get(invTxId) : undefined;
      await createInvoice({
        transactionId: invTxId || undefined,
        title: invTitle,
        invoiceNo: invNo,
        amountCents,
        issueDate: invDate,
        sellerName: invSeller,
        headerId: invHeaderId || undefined,
        status: deriveInvoiceStatusFromTx(linkedTx),
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        fileDataUrl: attachment.fileDataUrl,
        fileSizeBytes: attachment.fileSizeBytes,
        note: invNote
      });
      onToast('发票已保存并绑定！', 'success');
      setShowUploadForm(false);
      setAttachment(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存发票失败', 'error');
    }
  };

  const openHeaderEditor = (hdr?: InvoiceHeader) => {
    if (hdr) {
      setEditingHeaderId(hdr.id);
      setHdrName(hdr.name);
      setHdrType(hdr.type);
      setHdrTaxId(hdr.taxId ?? '');
      setHdrAddress(hdr.address ?? '');
      setHdrPhone(hdr.phone ?? '');
      setHdrBankName(hdr.bankName ?? '');
      setHdrBankAccount(hdr.bankAccount ?? '');
      setHdrEmail(hdr.email ?? '');
      setHdrDefault(hdr.isDefault);
    } else {
      setEditingHeaderId(undefined);
      setHdrName('');
      setHdrType('company');
      setHdrTaxId('');
      setHdrAddress('');
      setHdrPhone('');
      setHdrBankName('');
      setHdrBankAccount('');
      setHdrEmail('');
      setHdrDefault(headers.length === 0);
    }
    setShowHeaderForm(true);
  };

  const handleSaveHeader = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await saveInvoiceHeader({
        id: editingHeaderId,
        name: hdrName,
        type: hdrType,
        taxId: hdrTaxId,
        address: hdrAddress,
        phone: hdrPhone,
        bankName: hdrBankName,
        bankAccount: hdrBankAccount,
        email: hdrEmail,
        isDefault: hdrDefault
      });
      onToast(editingHeaderId ? '抬头已更新' : '发票抬头已添加', 'success');
      setShowHeaderForm(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存抬头失败', 'error');
    }
  };

  const openPdfInNewTab = (inv: Invoice) => {
    const blob = dataUrlToBlob(inv.fileDataUrl, 'application/pdf');
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50 dark:bg-slate-950 app-viewport">
      {/* 顶部栏 */}
      <div className="safe-pt bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onClose}
          className="w-9 h-9 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300"
          aria-label="关闭"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl gap-1">
          <button
            type="button"
            onClick={() => setTab('invoices')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
              tab === 'invoices' ? 'bg-emerald-500 text-white shadow-sm' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            发票管理 ({invoices.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('headers')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
              tab === 'headers' ? 'bg-emerald-500 text-white shadow-sm' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            发票抬头 ({headers.length})
          </button>
        </div>

        <button
          type="button"
          onClick={() => (tab === 'invoices' ? openBlankUpload() : openHeaderEditor())}
          className="px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-300 text-xs font-bold flex items-center gap-1 whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          {tab === 'invoices' ? '传发票' : '新抬头'}
        </button>
      </div>

      {/* 主体内容 */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {tab === 'invoices' ? (
          <>
            {/* 发票汇总卡 */}
            <div className="rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white p-4 shadow-sm flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-emerald-100">未报销发票总额</span>
                  {onToggleHideAmounts && (
                    <PrivacyEyeButton hidden={hideAmounts} onToggle={onToggleHideAmounts} variant="onDark" />
                  )}
                </div>
                <div className="text-2xl font-extrabold tabular-nums mt-0.5">
                  {maskAmount(formatMoney(unusedTotalCents), hideAmounts)}
                </div>
                <div className="text-[11px] text-emerald-100 mt-1">
                  共存档 {invoices.length} 张发票（支持 PDF 与图片离线查看）
                </div>
              </div>
              <button
                type="button"
                onClick={openBlankUpload}
                className="px-3.5 py-2.5 rounded-xl bg-white/20 hover:bg-white/30 text-white text-xs font-bold flex items-center gap-1.5 shrink-0"
              >
                <Upload className="w-4 h-4" />
                上传发票
              </button>
            </div>

            {/* 若当前正按某笔待报销订单筛选，显示清除筛选条 */}
            {activeFilterTxId && (
              <div className="px-3 py-2 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 flex items-center justify-between text-xs text-teal-800 dark:text-teal-200">
                <span className="truncate">
                  正查看订单「{txMap.get(activeFilterTxId)?.note || '待报销'}」关联的发票
                </span>
                <button
                  type="button"
                  onClick={() => setActiveFilterTxId(null)}
                  className="shrink-0 font-bold underline ml-2"
                >
                  查看全部发票
                </button>
              </div>
            )}

            {/* 筛选与搜索 */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs">
                {(['all', 'unused', 'submitted', 'reimbursed'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-2.5 py-1.5 rounded-xl font-semibold transition ${
                      statusFilter === st
                        ? 'bg-slate-900 dark:bg-emerald-500 text-white'
                        : 'bg-white dark:bg-slate-900 text-slate-500 border border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {st === 'all' ? '全部' : STATUS_LABELS[st].label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 bg-white dark:bg-slate-900 rounded-xl px-3 py-2 border border-slate-200 dark:border-slate-800">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="搜索发票名称、发票号、销方商户..."
                  className="flex-1 bg-transparent text-xs outline-none"
                />
                {keyword && (
                  <button type="button" onClick={() => setKeyword('')} className="text-slate-400">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* 发票列表 */}
            {filteredInvoices.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-100 dark:border-slate-800 space-y-2">
                <Paperclip className="w-9 h-9 text-slate-300 dark:text-slate-700 mx-auto" />
                <div className="text-sm font-medium text-slate-500">暂无发票记录</div>
                <p className="text-xs text-slate-400">上传 PDF 电子发票或拍照存档，并与待报销账单双向关联</p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredInvoices.map((inv) => {
                  const isPdf = inv.mimeType === 'application/pdf';
                  const linkedTx = inv.transactionId ? txMap.get(inv.transactionId) : undefined;
                  const hdr = inv.headerId ? headerMap.get(inv.headerId) : undefined;
                  const badge = STATUS_LABELS[inv.status];
                  return (
                    <div
                      key={inv.id}
                      className="bg-white dark:bg-slate-900 rounded-2xl p-3.5 border border-slate-100 dark:border-slate-800 shadow-sm space-y-2.5"
                    >
                      <div className="flex items-start gap-3">
                        {/* 附件缩略图/图标（点击预览） */}
                        <button
                          type="button"
                          onClick={() => setPreviewInv(inv)}
                          className="w-14 h-14 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0"
                        >
                          {isPdf ? (
                            <div className="flex flex-col items-center text-rose-500">
                              <FileText className="w-6 h-6" />
                              <span className="text-[9px] font-bold">PDF</span>
                            </div>
                          ) : (
                            <img src={inv.fileDataUrl} alt={inv.title} className="w-full h-full object-cover" />
                          )}
                        </button>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${badge.badgeClass}`}>
                                  {badge.label}
                                </span>
                                <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                  {inv.title}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-400 mt-1 space-y-0.5">
                                <div>
                                  开票日 {inv.issueDate}
                                  {inv.sellerName ? ` · ${inv.sellerName}` : ''}
                                </div>
                                {inv.invoiceNo && <div>票号：{inv.invoiceNo}</div>}
                                {hdr && <div>抬头：{hdr.name}</div>}
                              </div>
                            </div>
                            <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white shrink-0">
                              {maskAmount(formatMoney(inv.amountCents), hideAmounts)}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* 关联的待报销订单定位栏（支持一键定位与解绑重绑） */}
                      {linkedTx ? (
                        <div className="w-full px-3 py-2 rounded-xl bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 text-xs font-semibold flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onLocateReimburseTx(linkedTx.id);
                            }}
                            className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left"
                          >
                            <span className="flex items-center gap-1.5 truncate">
                              <Link2 className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">
                                关联账单：{linkedTx.date} · {linkedTx.note || '待报销'}（
                                {maskAmount(formatMoney(linkedTx.amountCents), hideAmounts)}）
                              </span>
                            </span>
                            <span className="shrink-0 underline">定位 →</span>
                          </button>
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              await updateInvoice(inv.id, { transactionId: '' });
                              onToast('已解除与该账单的关联，可重新绑定其他订单', 'info');
                            }}
                            className="shrink-0 px-2 py-0.5 rounded-lg bg-white/80 dark:bg-slate-900/70 text-slate-500 hover:text-rose-500 text-[11px] font-bold border border-teal-200/80 dark:border-teal-800/70"
                          >
                            解绑
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <select
                            defaultValue=""
                            onChange={async (e) => {
                              const txId = e.target.value;
                              if (!txId) return;
                              const targetTx = txMap.get(txId);
                              await updateInvoice(inv.id, {
                                transactionId: txId,
                                status: deriveInvoiceStatusFromTx(targetTx)
                              });
                              onToast('已关联到指定待报销订单', 'success');
                            }}
                            className="flex-1 text-[11px] px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 outline-none"
                          >
                            <option value="">尚未关联待报销订单（点击选择关联）</option>
                            {reimburseTxs.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.date} · {t.note || '待报销'} ({maskAmount(formatMoney(t.amountCents), hideAmounts)})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* 底部操作条 */}
                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setPreviewInv(inv)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold flex items-center gap-1"
                          >
                            <ImageIcon className="w-3.5 h-3.5" />
                            预览
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadInvoiceAttachment(inv)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold flex items-center gap-1"
                          >
                            <Download className="w-3.5 h-3.5" />
                            下载原件
                          </button>
                        </div>

                        <div className="flex items-center gap-2">
                          <select
                            value={inv.status}
                            onChange={async (e) => {
                              await updateInvoice(inv.id, { status: e.target.value as InvoiceStatus });
                              onToast('发票状态已更新', 'info');
                            }}
                            className="text-[11px] px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none"
                          >
                            <option value="unused">未报销</option>
                            <option value="submitted">已提交</option>
                            <option value="reimbursed">已报销</option>
                          </select>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`确认删除发票「${inv.title}」？`)) return;
                              await deleteInvoice(inv.id);
                              onToast('发票已删除', 'info');
                            }}
                            className="p-1.5 text-slate-400 hover:text-rose-500"
                            aria-label="删除发票"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          /* ---------- 发票抬头管理页签 ---------- */
          <>
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between">
              <div>
                <div className="text-sm font-bold text-slate-900 dark:text-white">常用开票抬头</div>
                <div className="text-xs text-slate-400 mt-0.5">开发票时 1 秒复制税号或完整开票资料发给商家</div>
              </div>
              <button
                type="button"
                onClick={() => openHeaderEditor()}
                className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 shrink-0"
              >
                <Plus className="w-4 h-4" />
                新增抬头
              </button>
            </div>

            {headers.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl p-8 text-center border border-slate-100 dark:border-slate-800 space-y-2">
                <Building2 className="w-9 h-9 text-slate-300 dark:text-slate-700 mx-auto" />
                <div className="text-sm font-medium text-slate-500">还没有保存任何发票抬头</div>
                <p className="text-xs text-slate-400">添加学校、公司或个人抬头，随时一键复制税号与开票信息</p>
              </div>
            ) : (
              <div className="space-y-3">
                {headers.map((hdr) => (
                  <div
                    key={hdr.id}
                    className={`bg-white dark:bg-slate-900 rounded-2xl p-4 border shadow-sm space-y-3 ${
                      hdr.isDefault ? 'border-emerald-400 dark:border-emerald-700' : 'border-slate-100 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {hdr.type === 'company' ? (
                            <Building2 className="w-4 h-4 text-emerald-500 shrink-0" />
                          ) : (
                            <User className="w-4 h-4 text-blue-500 shrink-0" />
                          )}
                          <span className="text-sm font-bold text-slate-900 dark:text-white">{hdr.name}</span>
                          {hdr.isDefault && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                              默认
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 space-y-1">
                          {hdr.taxId && <div className="font-mono text-[11px]">税号：{hdr.taxId}</div>}
                          {(hdr.address || hdr.phone) && (
                            <div>
                              {hdr.address} {hdr.phone}
                            </div>
                          )}
                          {(hdr.bankName || hdr.bankAccount) && (
                            <div>
                              {hdr.bankName} {hdr.bankAccount}
                            </div>
                          )}
                          {hdr.email && <div>收票邮箱：{hdr.email}</div>}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {!hdr.isDefault && (
                          <button
                            type="button"
                            onClick={async () => {
                              await saveInvoiceHeader({ ...hdr, isDefault: true });
                              onToast('已设为默认抬头', 'success');
                            }}
                            className="p-1.5 text-slate-400 hover:text-amber-500"
                            title="设为默认"
                          >
                            <Star className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openHeaderEditor(hdr)}
                          className="text-xs font-semibold text-emerald-600 px-2 py-1"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.confirm(`确认删除抬头「${hdr.name}」？`)) return;
                            await deleteInvoiceHeader(hdr.id);
                            onToast('抬头已删除', 'info');
                          }}
                          className="p-1.5 text-slate-400 hover:text-rose-500"
                          aria-label="删除抬头"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      {hdr.taxId && (
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyTextSafe(hdr.taxId!);
                            onToast(ok ? '已复制纳税人识别号' : '复制失败，请手动选中复制', ok ? 'success' : 'error');
                          }}
                          className="flex-1 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          复制税号
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextSafe(formatInvoiceHeaderForCopy(hdr));
                          onToast(ok ? '已复制完整开票信息' : '复制失败', ok ? 'success' : 'error');
                        }}
                        className="flex-1 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center justify-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        复制全部开票信息
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* ---------- 上传发票抽屉 ---------- */}
      {showUploadForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10">
          <form
            onSubmit={(e) => void handleCreateInvoice(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[85dvh] overflow-y-auto space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">上传发票附件</h3>
              <button type="button" onClick={() => setShowUploadForm(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <label className="flex flex-col items-center justify-center gap-1.5 py-5 px-4 rounded-2xl border-2 border-dashed border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 cursor-pointer">
              <Upload className="w-6 h-6 text-emerald-500" />
              <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 text-center">
                {uploading
                  ? '正在处理附件...'
                  : attachment
                    ? `已选：${attachment.fileName}（点击重新选择）`
                    : '点击选择 PDF 电子发票或拍照/相册图片'}
              </span>
              <span className="text-[11px] text-slate-400">支持 PDF（≤5MB）与 JPG/PNG 图片自动高清压缩</span>
              <input
                type="file"
                accept="application/pdf,image/*"
                className="hidden"
                onChange={(e) => {
                  void handleSelectAttachment(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>

            <div className="space-y-2.5">
              <div>
                <label className="text-xs text-slate-500">关联待报销账单（双向定位）</label>
                <select
                  value={invTxId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setInvTxId(id);
                    const tx = txMap.get(id);
                    if (tx) {
                      if (!invTitle) setInvTitle(tx.note || '待报销发票');
                      if (!invAmountStr) setInvAmountStr(centsToYuanString(tx.amountCents));
                      setInvDate(tx.date);
                    }
                  }}
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                >
                  <option value="">暂不关联（稍后可在发票列表关联）</option>
                  {reimburseTxs.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.date} · {t.note || '待报销'}（{maskAmount(formatMoney(t.amountCents), hideAmounts)}）
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-500">发票名称/品名 *</label>
                  <input
                    required
                    type="text"
                    value={invTitle}
                    onChange={(e) => setInvTitle(e.target.value)}
                    placeholder="如 滴滴电子发票"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500">发票金额（元）*</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={invAmountStr}
                    onChange={(e) => setInvAmountStr(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-500">开票日期</label>
                  <input
                    required
                    type="date"
                    value={invDate}
                    onChange={(e) => setInvDate(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500">开票抬头（选填）</label>
                  <select
                    value={invHeaderId}
                    onChange={(e) => setInvHeaderId(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  >
                    <option value="">不指定抬头</option>
                    {headers.map((h) => (
                      <option key={h.id} value={h.id}>{h.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={invNo}
                  onChange={(e) => setInvNo(e.target.value)}
                  placeholder="发票号码（选填）"
                  className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
                <input
                  type="text"
                  value={invSeller}
                  onChange={(e) => setInvSeller(e.target.value)}
                  placeholder="销方商户（选填）"
                  className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                />
              </div>

              <input
                type="text"
                value={invNote}
                onChange={(e) => setInvNote(e.target.value)}
                placeholder="备注（选填）"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={uploading}
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold disabled:opacity-50"
            >
              保存发票附件
            </button>
          </form>
        </div>
      )}

      {/* ---------- 新增/编辑发票抬头抽屉 ---------- */}
      {showHeaderForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center pt-10">
          <form
            onSubmit={(e) => void handleSaveHeader(e)}
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 safe-pb max-h-[85dvh] overflow-y-auto space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">{editingHeaderId ? '编辑发票抬头' : '新增发票抬头'}</h3>
              <button type="button" onClick={() => setShowHeaderForm(false)} className="p-1 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setHdrType('company')}
                className={`py-2 rounded-lg ${hdrType === 'company' ? 'bg-white dark:bg-slate-700 shadow-sm' : 'text-slate-500'}`}
              >
                单位 / 学校
              </button>
              <button
                type="button"
                onClick={() => setHdrType('personal')}
                className={`py-2 rounded-lg ${hdrType === 'personal' ? 'bg-white dark:bg-slate-700 shadow-sm' : 'text-slate-500'}`}
              >
                个人抬头
              </button>
            </div>

            <div className="space-y-2.5">
              <input
                required
                type="text"
                value={hdrName}
                onChange={(e) => setHdrName(e.target.value)}
                placeholder={hdrType === 'company' ? '单位/学校全称 *' : '个人姓名 *'}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
              {hdrType === 'company' && (
                <>
                  <input
                    type="text"
                    value={hdrTaxId}
                    onChange={(e) => setHdrTaxId(e.target.value)}
                    placeholder="纳税人识别号 / 统一社会信用代码"
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono outline-none"
                  />
                  <input
                    type="text"
                    value={hdrAddress}
                    onChange={(e) => setHdrAddress(e.target.value)}
                    placeholder="单位注册地址（选填）"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                  <input
                    type="text"
                    value={hdrPhone}
                    onChange={(e) => setHdrPhone(e.target.value)}
                    placeholder="单位电话（选填）"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={hdrBankName}
                      onChange={(e) => setHdrBankName(e.target.value)}
                      placeholder="开户银行（选填）"
                      className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    />
                    <input
                      type="text"
                      value={hdrBankAccount}
                      onChange={(e) => setHdrBankAccount(e.target.value)}
                      placeholder="银行账号（选填）"
                      className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
                    />
                  </div>
                </>
              )}
              <input
                type="email"
                value={hdrEmail}
                onChange={(e) => setHdrEmail(e.target.value)}
                placeholder="接收电子发票邮箱（选填）"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs outline-none"
              />
              <label className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs cursor-pointer">
                <span>设为默认常用抬头</span>
                <input
                  type="checkbox"
                  checked={hdrDefault}
                  onChange={(e) => setHdrDefault(e.target.checked)}
                  className="accent-emerald-500"
                />
              </label>
            </div>

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold"
            >
              保存抬头
            </button>
          </form>
        </div>
      )}

      {/* ---------- 发票附件高清预览弹窗 ---------- */}
      {previewInv && (
        <div className="fixed inset-0 z-50 bg-black/80 flex flex-col justify-center items-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl overflow-hidden flex flex-col max-h-[85dvh]">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-bold truncate">{previewInv.title}</div>
                <div className="text-[11px] text-slate-400">
                  {previewInv.issueDate} · {maskAmount(formatMoney(previewInv.amountCents), hideAmounts)} · {previewInv.fileName}
                </div>
              </div>
              <button type="button" onClick={() => setPreviewInv(null)} className="p-1.5 text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-auto p-4 bg-slate-100 dark:bg-slate-950 flex items-center justify-center min-h-[260px]">
              {previewInv.mimeType === 'application/pdf' ? (
                <div className="text-center space-y-3 py-6">
                  <FileText className="w-14 h-14 text-rose-500 mx-auto" />
                  <div className="text-sm font-bold text-slate-800 dark:text-slate-100">{previewInv.fileName}</div>
                  <p className="text-xs text-slate-400">
                    手机浏览器内请点击下方按钮打开 PDF 原件或下载保存
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => openPdfInNewTab(previewInv)}
                      className="px-4 py-2 rounded-xl bg-emerald-500 text-white text-xs font-bold flex items-center gap-1"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      新窗口查看 PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadInvoiceAttachment(previewInv)}
                      className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-bold flex items-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载原件
                    </button>
                  </div>
                </div>
              ) : (
                <img
                  src={previewInv.fileDataUrl}
                  alt={previewInv.title}
                  className="max-w-full max-h-[60dvh] rounded-xl object-contain"
                />
              )}
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              {previewInv.transactionId ? (
                <button
                  type="button"
                  onClick={() => {
                    const tid = previewInv.transactionId!;
                    setPreviewInv(null);
                    onClose();
                    onLocateReimburseTx(tid);
                  }}
                  className="text-xs font-bold text-teal-600 dark:text-teal-400 flex items-center gap-1"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  定位到待报销订单
                </button>
              ) : (
                <span className="text-xs text-slate-400">未关联账单</span>
              )}
              <button
                type="button"
                onClick={() => downloadInvoiceAttachment(previewInv)}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-500 text-white text-xs font-bold flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                保存原件
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
