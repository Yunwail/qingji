import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDatabaseInitialized, QingJiDB } from '../db/database';
import { createTransaction } from './ledgerService';
import { REIMBURSE_CATEGORY_ID, settleReimbursement, undoReimbursement } from './reimburseService';
import {
  createInvoice,
  deleteInvoiceHeader,
  formatInvoiceHeaderForCopy,
  saveInvoiceHeader
} from './invoiceService';

let testDb: QingJiDB;
let seq = 0;

describe('Invoice attachment & InvoiceHeader management', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiInvoiceTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('links invoice to reimbursement transaction and syncs invoice status on settle & undo', async () => {
    const exp = await createTransaction(
      {
        type: 'expense',
        amountCents: 6800,
        categoryId: REIMBURSE_CATEGORY_ID,
        accountId: 'acc_alipay',
        date: '2026-12-25',
        note: '学术会议打车'
      },
      testDb
    );

    const inv = await createInvoice(
      {
        transactionId: exp.id,
        title: '滴滴电子发票',
        invoiceNo: '261120000001',
        amountCents: 6800,
        issueDate: '2026-12-25',
        sellerName: '滴滴出行科技有限公司',
        fileName: 'didi.pdf',
        mimeType: 'application/pdf',
        fileDataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
        fileSizeBytes: 1024
      },
      testDb
    );

    expect(inv.transactionId).toBe(exp.id);
    expect(inv.status).toBe('unused');

    // 报销到账 -> 关联发票自动变为 reimbursed
    await settleReimbursement(
      {
        expenseTxId: exp.id,
        amountCents: 6800,
        accountId: 'acc_bank',
        date: '2026-12-28'
      },
      testDb
    );
    expect((await testDb.invoices.get(inv.id))?.status).toBe('reimbursed');

    // 撤销报销 -> 关联发票自动退回 unused
    await undoReimbursement(exp.id, testDb);
    expect((await testDb.invoices.get(inv.id))?.status).toBe('unused');
  });

  it('maintains single default invoice header and formats copy text cleanly', async () => {
    const h1 = await saveInvoiceHeader(
      {
        name: 'XX大学',
        type: 'company',
        taxId: '12100000400000001X',
        email: 'student@edu.cn'
      },
      testDb
    );
    expect(h1.isDefault).toBe(true);

    const h2 = await saveInvoiceHeader(
      {
        name: 'YY研究院',
        type: 'company',
        taxId: '91110000MA00000001',
        isDefault: true
      },
      testDb
    );
    expect(h2.isDefault).toBe(true);
    expect((await testDb.invoiceHeaders.get(h1.id))?.isDefault).toBe(false);

    const copyText = formatInvoiceHeaderForCopy(h1);
    expect(copyText).toContain('名称：XX大学');
    expect(copyText).toContain('税号：12100000400000001X');
    expect(copyText).toContain('收票邮箱：student@edu.cn');

    // 删除默认抬头 h2 后：关联发票 headerId 自动清空，剩余抬头 h1 自动递补为默认
    const inv = await createInvoice(
      {
        title: '会议注册费发票',
        amountCents: 120000,
        issueDate: '2026-12-28',
        headerId: h2.id,
        fileName: 'conf.pdf',
        mimeType: 'application/pdf',
        fileDataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
        fileSizeBytes: 512
      },
      testDb
    );
    await deleteInvoiceHeader(h2.id, testDb);
    expect((await testDb.invoices.get(inv.id))?.headerId).toBeUndefined();
    expect((await testDb.invoiceHeaders.get(h1.id))?.isDefault).toBe(true);
  });
});
