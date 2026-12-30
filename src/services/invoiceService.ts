import { db, type QingJiDB } from '../db/database';
import type { Invoice, InvoiceHeader, InvoiceStatus } from '../types';
import { isValidDateString } from '../utils/date';
import { MAX_AMOUNT_CENTS } from '../utils/money';
import { generateId } from './ledgerService';

export const MAX_INVOICE_FILE_BYTES = 5 * 1024 * 1024; // 5MB

export interface PreparedAttachment {
  fileName: string;
  mimeType: string;
  fileDataUrl: string;
  fileSizeBytes: number;
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取附件文件失败'));
    reader.readAsDataURL(file);
  });
}

async function compressInvoiceImage(file: File): Promise<PreparedAttachment> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解析所选图片'));
      el.src = objectUrl;
    });

    const maxEdge = 1600;
    let w = img.naturalWidth;
    let h = img.naturalHeight;
    if (Math.max(w, h) > maxEdge) {
      const ratio = maxEdge / Math.max(w, h);
      w = Math.round(w * ratio);
      h = Math.round(h * ratio);
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持图片处理');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    const approxBytes = Math.round((dataUrl.length * 3) / 4);
    return {
      fileName: file.name || '发票图片.jpg',
      mimeType: 'image/jpeg',
      fileDataUrl: dataUrl,
      fileSizeBytes: approxBytes
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * 预处理发票附件：
 * - 图片（JPG/PNG/WEBP/HEIC 浏览器可解码）自动高清压缩（最长边 1600px），省空间且文字清晰
 * - PDF 电子发票直接保留原件 DataURL（限制 ≤5MB）供随时预览与原样下载
 */
export async function prepareInvoiceAttachment(file: File): Promise<PreparedAttachment> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  const isImg =
    file.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|bmp|gif)$/i.test(file.name);

  if (!isPdf && !isImg) {
    throw new Error('发票附件仅支持 PDF 或图片格式（JPG/PNG/WEBP）');
  }

  if (isImg) {
    return compressInvoiceImage(file);
  }

  if (file.size > MAX_INVOICE_FILE_BYTES) {
    throw new Error('PDF 发票文件过大（超过 5MB），请压缩后再上传');
  }

  const dataUrl = await readFileAsDataUrl(file);
  return {
    fileName: file.name || '电子发票.pdf',
    mimeType: 'application/pdf',
    fileDataUrl: dataUrl,
    fileSizeBytes: file.size
  };
}

export interface CreateInvoiceInput {
  transactionId?: string;
  title: string;
  invoiceNo?: string;
  amountCents: number;
  issueDate: string;
  sellerName?: string;
  headerId?: string;
  status?: InvoiceStatus;
  fileName: string;
  mimeType: string;
  fileDataUrl: string;
  fileSizeBytes: number;
  note?: string;
}

export async function createInvoice(
  input: CreateInvoiceInput,
  targetDb: QingJiDB = db
): Promise<Invoice> {
  const title = input.title.trim();
  if (!title) throw new Error('请填写发票名称或品名');
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > MAX_AMOUNT_CENTS) {
    throw new Error('发票金额必须大于 0');
  }
  if (!isValidDateString(input.issueDate)) {
    throw new Error(`开票日期格式无效: ${input.issueDate}`);
  }
  if (!input.fileDataUrl) {
    throw new Error('请先上传发票附件（PDF 或图片）');
  }

  const now = Date.now();
  const invoice: Invoice = {
    id: generateId('inv'),
    transactionId: input.transactionId || undefined,
    title,
    invoiceNo: input.invoiceNo?.trim() || undefined,
    amountCents: input.amountCents,
    issueDate: input.issueDate,
    sellerName: input.sellerName?.trim() || undefined,
    headerId: input.headerId || undefined,
    status: input.status ?? 'unused',
    fileName: input.fileName,
    mimeType: input.mimeType,
    fileDataUrl: input.fileDataUrl,
    fileSizeBytes: input.fileSizeBytes,
    note: (input.note ?? '').trim(),
    createdAt: now,
    updatedAt: now
  };

  await targetDb.invoices.add(invoice);
  return invoice;
}

export async function updateInvoice(
  id: string,
  patch: Partial<
    Pick<
      Invoice,
      'transactionId' | 'title' | 'invoiceNo' | 'amountCents' | 'issueDate' | 'sellerName' | 'headerId' | 'status' | 'note'
    >
  >,
  targetDb: QingJiDB = db
): Promise<Invoice> {
  const existing = await targetDb.invoices.get(id);
  if (!existing) throw new Error('发票记录不存在');
  const next: Invoice = {
    ...existing,
    ...patch,
    transactionId: patch.transactionId !== undefined ? (patch.transactionId || undefined) : existing.transactionId,
    headerId: patch.headerId !== undefined ? (patch.headerId || undefined) : existing.headerId,
    title: patch.title !== undefined ? patch.title.trim() : existing.title,
    updatedAt: Date.now()
  };
  if (!next.title) throw new Error('发票名称不能为空');
  await targetDb.invoices.put(next);
  return next;
}

export async function deleteInvoice(id: string, targetDb: QingJiDB = db): Promise<void> {
  await targetDb.invoices.delete(id);
}

export function dataUrlToBlob(dataUrl: string, fallbackMime = 'application/octet-stream'): Blob {
  const parts = dataUrl.split(',');
  const mimeMatch = /data:([^;]+);base64/.exec(parts[0] ?? '');
  const mime = mimeMatch?.[1] ?? fallbackMime;
  const binStr = atob(parts[1] ?? '');
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function downloadInvoiceAttachment(inv: Invoice): void {
  const blob = dataUrlToBlob(inv.fileDataUrl, inv.mimeType);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = inv.fileName || `${inv.title}.${inv.mimeType === 'application/pdf' ? 'pdf' : 'jpg'}`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 300);
}

// ---------- 发票抬头管理 ----------

export interface SaveInvoiceHeaderInput {
  id?: string;
  name: string;
  type: 'company' | 'personal';
  taxId?: string;
  bankName?: string;
  bankAccount?: string;
  address?: string;
  phone?: string;
  email?: string;
  isDefault?: boolean;
}

export async function saveInvoiceHeader(
  input: SaveInvoiceHeaderInput,
  targetDb: QingJiDB = db
): Promise<InvoiceHeader> {
  const name = input.name.trim();
  if (!name) throw new Error('请填写发票抬头名称');

  const now = Date.now();
  return targetDb.transaction('rw', [targetDb.invoiceHeaders], async () => {
    const all = await targetDb.invoiceHeaders.toArray();
    const shouldBeDefault = input.isDefault ?? all.length === 0;

    if (shouldBeDefault) {
      for (const h of all) {
        if (h.isDefault && h.id !== input.id) {
          await targetDb.invoiceHeaders.put({ ...h, isDefault: false, updatedAt: now });
        }
      }
    }

    const existing = input.id ? await targetDb.invoiceHeaders.get(input.id) : undefined;
    const header: InvoiceHeader = {
      id: existing?.id ?? generateId('hdr'),
      name,
      type: input.type,
      taxId: input.taxId?.trim() || undefined,
      bankName: input.bankName?.trim() || undefined,
      bankAccount: input.bankAccount?.trim() || undefined,
      address: input.address?.trim() || undefined,
      phone: input.phone?.trim() || undefined,
      email: input.email?.trim() || undefined,
      isDefault: shouldBeDefault,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    await targetDb.invoiceHeaders.put(header);
    return header;
  });
}

export async function deleteInvoiceHeader(id: string, targetDb: QingJiDB = db): Promise<void> {
  const now = Date.now();
  await targetDb.transaction('rw', [targetDb.invoiceHeaders, targetDb.invoices], async () => {
    const existing = await targetDb.invoiceHeaders.get(id);
    await targetDb.invoiceHeaders.delete(id);

    const linkedInvoices = await targetDb.invoices.filter((inv) => inv.headerId === id).toArray();
    if (linkedInvoices.length > 0) {
      await targetDb.invoices.bulkPut(
        linkedInvoices.map((inv) => ({ ...inv, headerId: undefined, updatedAt: now }))
      );
    }

    if (existing?.isDefault) {
      const remaining = await targetDb.invoiceHeaders.toArray();
      if (remaining.length > 0 && !remaining.some((h) => h.isDefault)) {
        const sorted = [...remaining].sort((a, b) => b.createdAt - a.createdAt);
        await targetDb.invoiceHeaders.put({ ...sorted[0], isDefault: true, updatedAt: now });
      }
    }
  });
}

export function formatInvoiceHeaderForCopy(header: InvoiceHeader): string {
  const lines: string[] = [`名称：${header.name}`];
  if (header.taxId) lines.push(`税号：${header.taxId}`);
  if (header.address) lines.push(`地址：${header.address}`);
  if (header.phone) lines.push(`电话：${header.phone}`);
  if (header.bankName) lines.push(`开户行：${header.bankName}`);
  if (header.bankAccount) lines.push(`账号：${header.bankAccount}`);
  if (header.email) lines.push(`收票邮箱：${header.email}`);
  return lines.join('\n');
}
