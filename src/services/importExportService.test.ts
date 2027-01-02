import { beforeEach, describe, expect, it } from 'vitest';
import {
  ensureDatabaseInitialized,
  getAIConfig,
  getAutoBookkeepingRules,
  getCloudSyncConfig,
  getCustomDrinkPresets,
  getDrinkResistLogs,
  getMerchantAliasRules,
  getPreferences,
  QingJiDB,
  saveAIConfig,
  saveAutoBookkeepingRules,
  saveCloudSyncConfig,
  saveCustomDrinkPresets,
  saveDrinkResistLogs,
  saveMerchantAliasRules,
  savePreferences
} from '../db/database';
import {
  commitImportPreview,
  escapeCsvFormulaText,
  exportBackupJson,
  exportTransactionsCsv,
  exportTransactionsXlsxBlob,
  parseBillFile,
  restoreBackupJson,
  rollbackImportBatch,
  validateBackupPayload,
  type ImportPreviewRow
} from './importExportService';
import { sha256Hex } from '../utils/checksum';
import {
  calibrateAccountBalance,
  createSplitTransactions,
  createTransaction,
  getAccountCurrentBalance
} from './ledgerService';
import { createDebt } from './debtService';
import { createTodoItem } from './todoService';
import { upsertDailyCheckIn } from './dailyStateService';

let testDb: QingJiDB;
let seq = 0;

function stringToArrayBuffer(str: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(str);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}

describe('Bill import/export, deduplication, batch rollback & two-stage backup', () => {
  beforeEach(async () => {
    seq += 1;
    testDb = new QingJiDB(`QingJiImportTest_${Date.now()}_${seq}`);
    await ensureDatabaseInitialized(testDb);
  });

  it('parses WeChat CSV with preamble lines, thousands commas, multiple payment methods, same-day distinct tradeNo, and batch rollback', async () => {
    const wechatCsv = [
      '微信支付账单明细,,,,,,,,',
      '昵称：[测试用户],,,,,,,,',
      '起始时间：[2026-12-01 00:00:00] 终止时间：[2026-12-31 23:59:59],,,,,,,,',
      '----------------------微信支付账单明细列表--------------------,,,,,,,,',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-12-10 08:10:00,商户消费,上海地铁,乘车码,支出,¥5.00,零钱,支付成功,WX0001,M1,/',
      '2026-12-10 08:10:00,商户消费,上海地铁,乘车码,支出,¥5.00,零钱,支付成功,WX0002,M2,/',
      '2026-12-11 19:20:00,商户消费,海底捞火锅,堂食,支出,"¥1,234.50",招商银行储蓄卡(1234),支付成功,WX0003,M3,聚餐',
      '2026-12-12 10:00:00,零钱提现,银行卡,提现,/,¥500.00,零钱,已到账,WX0004,M4,/'
    ].join('\n');

    const preview = await parseBillFile('微信支付账单.csv', stringToArrayBuffer('\uFEFF' + wechatCsv), 'wechat', testDb);
    expect(preview.platform).toBe('wechat');
    expect(preview.rows).toHaveLength(4);
    expect(preview.paymentMethods).toContain('零钱');
    expect(preview.paymentMethods).toContain('招商银行储蓄卡(1234)');

    // 同一时间同一商户同金额但交易单号不同（WX0001 vs WX0002）均应选中导入，不可误去重
    const selected = preview.rows.filter((r) => r.selected);
    expect(selected).toHaveLength(3); // 2笔地铁 + 1笔火锅；零钱提现中性默认跳过
    expect(selected[2].amountCents).toBe(123450);
    expect(selected[2].categoryId).toBe('cat_s_fun_dining');
    expect(preview.suggestedAccountMap['招商银行储蓄卡(1234)']).toBe('acc_bank');

    // 提交导入：零钱 -> acc_wechat，招行储蓄卡 -> acc_bank
    const { batch } = await commitImportPreview(
      preview.platform,
      preview.fileName,
      preview.rows,
      preview.suggestedAccountMap,
      testDb
    );
    expect(batch.importedCount).toBe(3);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(-1000);
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(-123450);

    // 再次导入同一文件：已存在单号全部标记重复且默认取消勾选
    const preview2 = await parseBillFile('微信支付账单.csv', stringToArrayBuffer(wechatCsv), 'wechat', testDb);
    const dupCount = preview2.rows.filter((r) => r.isDuplicate).length;
    expect(dupCount).toBe(3);

    // 整批撤销回滚：余额归零
    const removed = await rollbackImportBatch(batch.id, testDb);
    expect(removed).toBe(3);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(0);
    expect(await getAccountCurrentBalance('acc_bank', testDb)).toBe(0);
  });

  it('recognizes Alipay refund marked as 不计收支 + 退款成功 as refund type', async () => {
    const alipayCsv = [
      '支付宝交易记录明细查询',
      '账号:[test@example.com]',
      '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注',
      '2026-12-15 12:00:00,服饰装扮,优衣库旗舰店,uniqlo,羽绒服,支出,399.00,花呗,交易成功,ALI001,S1,',
      '2026-12-16 09:30:00,退款,优衣库旗舰店,uniqlo,羽绒服退款,不计收支,399.00,花呗,退款成功,ALI002,S2,',
      '2026-12-16 10:00:00,其他,某商户,x,未支付订单,支出,99.00,支付宝,交易关闭,ALI003,S3,'
    ].join('\n');

    const preview = await parseBillFile('alipay_record.csv', stringToArrayBuffer(alipayCsv), 'alipay', testDb);
    // 交易关闭应被过滤，仅剩消费 + 退款
    expect(preview.rows).toHaveLength(2);
    expect(preview.rows[0].type).toBe('expense');
    expect(preview.rows[1].type).toBe('refund');
    expect(preview.rows[1].selected).toBe(true);
    expect(preview.suggestedAccountMap['花呗']).toBe('acc_credit');
  });

  it('adds UTF-8 BOM to CSV export and escapes formulas only in text columns without breaking numeric amounts', async () => {
    await createTransaction(
      {
        type: 'expense',
        amountCents: 3550,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-18',
        note: '=SUM(A1:A10)'
      },
      testDb
    );

    expect(escapeCsvFormulaText('=1+1')).toBe("'=1+1");
    expect(escapeCsvFormulaText('+cmd')).toBe("'+cmd");
    expect(escapeCsvFormulaText('普通备注')).toBe('普通备注');

    const csv = await exportTransactionsCsv({}, testDb);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=SUM(A1:A10)");
    expect(csv).toContain(',35.5,');
  });

  it('strips AI apiKey on backup export, rejects tampered backups without harming DB, and restores cleanly', async () => {
    await saveAIConfig(
      {
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        supportsVision: false,
        keyStorageMode: 'local',
        apiKey: 'sk-secret-do-not-export'
      },
      testDb
    );
    await calibrateAccountBalance('acc_wechat', 88800, '2026-12-01', '期初', testDb);
    await createDebt(
      {
        direction: 'lend',
        person: '王五',
        principalCents: 20000,
        date: '2026-12-05',
        syncAccount: true,
        accountId: 'acc_wechat'
      },
      testDb
    );

    const backupJson = await exportBackupJson(testDb);
    expect(backupJson).not.toContain('sk-secret-do-not-export');

    // 篡改 checksum 应被第一阶段预检拒绝，且原库完好无损
    const tampered = backupJson.replace('王五', '赵六');
    expect(() => validateBackupPayload(tampered)).toThrow(/校验和/);
    await expect(restoreBackupJson(tampered, testDb)).rejects.toThrow();
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(68800);

    // 清空后再恢复应完全还原账目，并保留本机 AI Key
    await testDb.transactions.clear();
    await testDb.ledgerEntries.clear();
    await testDb.debts.clear();
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(0);

    const restored = await restoreBackupJson(backupJson, testDb);
    expect(restored.debts).toBe(1);
    expect(await getAccountCurrentBalance('acc_wechat', testDb)).toBe(68800);
    const aiAfter = await getAIConfig(testDb);
    expect(aiAfter.apiKey).toBe('sk-secret-do-not-export');
  });

  it('parses Jinsha CSV with sub-category priority, preserves same-day duplicate entries on first import, and deduplicates all on re-import', async () => {
    const jinshaCsv = [
      '收支类型,账单类型,金额,分类,子分类,记账日期,备注,记账用户',
      '支出,AI记账,5.00,日常开销,公共交通,2026-12-20,地铁,',
      '支出,AI记账,5.00,日常开销,公共交通,2026-12-20,地铁,',
      '支出,AI记账,85.60,日常开销,三餐,2026-12-26,午饭,',
      '支出,AI记账,15.00,软件消费,软件会员,2026-12-26,加速器,',
      '收入,AI记账,600.00,职业收入,津贴补助,2026-12-09,研究生补助,',
      '收入,AI记账,18.10,资金往来,退款返现,2026-12-16,退款收入,'
    ].join('\n');

    const preview = await parseBillFile('鲸鲨记账账单.csv', stringToArrayBuffer(jinshaCsv), undefined, testDb);
    expect(preview.platform).toBe('jinsha');
    expect(preview.rows).toHaveLength(6);
    expect(preview.rows.every((r) => r.selected)).toBe(true);

    // 子分类优先精准落位到新二级分类体系
    expect(preview.rows[0].categoryId).toBe('cat_s_daily_transit');
    expect(preview.rows[2].categoryId).toBe('cat_s_daily_meals');
    expect(preview.rows[3].categoryId).toBe('cat_s_fixed_software');
    expect(preview.rows[4].categoryId).toBe('cat_s_inc_stipend');
    expect(preview.rows[5].type).toBe('refund');

    // 两笔同日相同地铁 hash 必须不同（带序号），首次导入全部写入
    expect(preview.rows[0].importHash).not.toBe(preview.rows[1].importHash);

    const { batch } = await commitImportPreview(
      preview.platform,
      preview.fileName,
      preview.rows,
      { [preview.paymentMethods[0]]: 'acc_wechat' },
      testDb
    );
    expect(batch.importedCount).toBe(6);

    // 再次导入同一文件：6 条全部精准判重跳过
    const preview2 = await parseBillFile('鲸鲨记账账单.csv', stringToArrayBuffer(jinshaCsv), undefined, testDb);
    expect(preview2.rows.filter((r) => r.isDuplicate)).toHaveLength(6);
    expect(preview2.rows.filter((r) => r.selected)).toHaveLength(0);

    // 验证含 jinsha 来源的 JSON 备份与恢复通过 Zod 校验
    const backup = await exportBackupJson(testDb);
    const restored = await restoreBackupJson(backup, testDb);
    expect(restored.transactions).toBe(6);
  });

  it('clears optional extension settings keys when restoring an older backup while preserving local AI and Cloud Sync configs', async () => {
    await saveAIConfig(
      {
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        supportsVision: false,
        keyStorageMode: 'local',
        apiKey: 'sk-local-keep'
      },
      testDb
    );
    await saveCloudSyncConfig(
      {
        enabled: true,
        autoBackup: true,
        token: 'ghp-local-keep',
        gistId: 'gist_keep'
      },
      testDb
    );
    await saveCustomDrinkPresets(
      [
        {
          id: 'custom_1',
          name: '自制手冲',
          category: 'coffee',
          caffeineMg: 120,
          volumeMl: 250,
          defaultPriceCents: 1500,
          healthTier: 'clean',
          sugarG: 0,
          createdAt: Date.now()
        }
      ],
      testDb
    );
    await saveDrinkResistLogs(
      [
        {
          id: 'resist_1',
          date: '2026-12-30',
          drinkName: '经典可乐',
          savedSugarG: 35,
          savedPriceCents: 350,
          replacedWith: '无糖可乐',
          createdAt: Date.now()
        }
      ],
      testDb
    );
    await saveMerchantAliasRules([{ alias: '瑞幸咖啡(校门)', canonical: '瑞幸', group: 'brand' }], testDb);

    // 构造不含 3 个新可选扩展键的旧版合法备份 JSON
    const rawBackup = JSON.parse(await exportBackupJson(testDb, { skipMetaWrite: true })) as {
      schemaVersion: number;
      appVersion: string;
      exportedAt: string;
      data: Record<string, unknown>;
      checksum: string;
    };
    delete rawBackup.data.customDrinkPresets;
    delete rawBackup.data.drinkResistLogs;
    delete rawBackup.data.merchantAliasRules;
    rawBackup.checksum = sha256Hex(JSON.stringify(rawBackup.data));

    await restoreBackupJson(JSON.stringify(rawBackup), testDb);

    expect(await getCustomDrinkPresets(testDb)).toEqual([]);
    expect(await getDrinkResistLogs(testDb)).toEqual([]);
    expect(await getMerchantAliasRules(testDb)).toEqual([]);
    expect((await getAIConfig(testDb)).apiKey).toBe('sk-local-keep');
    expect((await getCloudSyncConfig(testDb)).token).toBe('ghp-local-keep');
    expect((await getCloudSyncConfig(testDb)).gistId).toBe('gist_keep');
  });

  it('rejects commitImportPreview rows with non-existent accountId or invalid date without writing dirty records', async () => {
    const baseRow: ImportPreviewRow = {
      rowId: 'r1',
      platform: 'wechat',
      date: '2026-12-28',
      type: 'expense',
      amountCents: 2500,
      paymentMethod: '零钱',
      counterparty: '测试食堂',
      product: '午饭',
      statusText: '支付成功',
      note: '测试脏数据拦截',
      categoryId: 'cat_s_daily_meals',
      importHash: 'hash_guard_1',
      selected: true,
      isDuplicate: false,
      possibleManualDuplicate: false
    };

    // 1. 不存在的账户 ID 必须被拒绝
    await expect(
      commitImportPreview('wechat', 'bad_acc.csv', [baseRow], { 零钱: 'acc_missing' }, testDb)
    ).rejects.toThrow(/不存在/);

    // 2. 非法日期必须被拒绝
    await expect(
      commitImportPreview(
        'wechat',
        'bad_date.csv',
        [{ ...baseRow, rowId: 'r2', date: '2026-02-31', importHash: 'hash_guard_2' }],
        { 零钱: 'acc_wechat' },
        testDb
      )
    ).rejects.toThrow(/日期格式无效/);

    // 数据库应完全干净（零脏写入）
    expect(await testDb.transactions.count()).toBe(0);
    expect(await testDb.ledgerEntries.count()).toBe(0);
    expect(await testDb.importBatches.count()).toBe(0);
  });

  it('exports XLSX category column in parent/child format matching CSV export', async () => {
    await createTransaction(
      {
        type: 'expense',
        amountCents: 2850,
        categoryId: 'cat_s_daily_meals',
        accountId: 'acc_wechat',
        date: '2026-12-30',
        note: '导出格式一致性测试'
      },
      testDb
    );

    const csv = await exportTransactionsCsv({}, testDb);
    expect(csv).toContain('日常支出/三餐');

    const blob = await exportTransactionsXlsxBlob({}, testDb);
    const XLSX = await import('xlsx');
    const wb = XLSX.read(await blob.arrayBuffer(), { type: 'array' });
    const firstSheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet);
    expect(rows).toHaveLength(1);
    expect(rows[0]['分类']).toBe('日常支出/三餐');
  });

  it('round-trips todoItems and preferences.workbenchQuickActions through export, validate, and restore', async () => {
    await createTodoItem(
      {
        title: '提交实验室周报',
        category: 'lab',
        priority: 'high',
        dueDate: '2027-01-08',
        pinned: true,
        checklist: [{ id: 'chk_1', text: '整理图 2', done: true }]
      },
      testDb
    );
    await savePreferences(
      {
        workbenchQuickActions: ['ai_quick', 'record_expense', 'add_todo', 'care_checkin'],
        workbenchHiddenWidgets: ['reimburse']
      },
      testDb
    );

    const backupJson = await exportBackupJson(testDb);
    const parsed = validateBackupPayload(backupJson);
    expect(parsed.data.todoItems).toHaveLength(1);
    expect(parsed.data.preferences?.workbenchQuickActions).toEqual([
      'ai_quick',
      'record_expense',
      'add_todo',
      'care_checkin'
    ]);

    await testDb.todoItems.clear();
    await savePreferences({ workbenchQuickActions: ['record_expense', 'add_drink', 'add_todo', 'sleep_import'] }, testDb);

    await restoreBackupJson(backupJson, testDb);
    const restoredTodos = await testDb.todoItems.toArray();
    expect(restoredTodos).toHaveLength(1);
    expect(restoredTodos[0].title).toBe('提交实验室周报');
    expect(restoredTodos[0].checklist?.[0].done).toBe(true);
    const restoredPrefs = await getPreferences(testDb);
    expect(restoredPrefs.workbenchQuickActions).toEqual([
      'ai_quick',
      'record_expense',
      'add_todo',
      'care_checkin'
    ]);
    expect(restoredPrefs.workbenchHiddenWidgets).toEqual(['reimburse']);
  });

  it('round-trips splitGroupId, autoBookkeepingRules, and dailyCheckIns through backup/restore and applies rules during bill import', async () => {
    const splitTxs = await createSplitTransactions(
      {
        type: 'expense',
        totalAmountCents: 6000,
        accountId: 'acc_wechat',
        date: '2027-01-02',
        merchant: '瑞幸',
        items: [
          { amountCents: 2000, categoryId: 'cat_s_fun_drink', note: '生椰拿铁' },
          { amountCents: 4000, categoryId: 'cat_s_daily_meals', note: '三明治' }
        ]
      },
      testDb
    );
    await saveAutoBookkeepingRules(
      [
        {
          id: 'rule_lab_reimb',
          name: '实验耗材待报销',
          keyword: '离心管|试剂',
          matchField: 'both',
          txType: 'expense',
          canonicalMerchant: '科研耗材',
          categoryId: 'cat_s_other_reimburse',
          tags: ['课题组'],
          markReimburse: true,
          reimburseStage: 'waiting_invoice',
          enabled: true,
          priority: 1,
          createdAt: 100,
          updatedAt: 100
        }
      ],
      testDb
    );
    await upsertDailyCheckIn(
      {
        date: '2027-01-02',
        energyScore: 4,
        moodScore: 5,
        tags: ['实验顺'],
        note: '效率很高'
      },
      testDb
    );

    // 账单导入预览应优先命中 autoBookkeepingRules
    const wechatCsv = [
      '微信支付账单明细,,,,,,,,',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2027-01-02 10:00:00,商户消费,某旗舰店,棕色离心管50ml,支出,¥56.00,零钱,支付成功,WX_RULE_1,M1,/'
    ].join('\n');
    const preview = await parseBillFile('wechat.csv', stringToArrayBuffer(wechatCsv), 'wechat', testDb);
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0].matchedRuleName).toBe('实验耗材待报销');
    expect(preview.rows[0].categoryId).toBe('cat_s_other_reimburse');
    expect(preview.rows[0].merchant).toBe('科研耗材');
    expect(preview.rows[0].tags).toEqual(['课题组']);
    expect(preview.rows[0].reimburseStatus).toBe('pending');

    // 完整导出 -> 校验 -> 清空 -> 恢复往返验证
    const backupJson = await exportBackupJson(testDb);
    const parsed = validateBackupPayload(backupJson);
    expect(parsed.data.dailyCheckIns).toHaveLength(1);
    expect(parsed.data.autoBookkeepingRules).toHaveLength(1);
    expect(parsed.data.transactions.every((t) => t.splitGroupId === splitTxs[0].splitGroupId)).toBe(true);

    await testDb.transactions.clear();
    await testDb.ledgerEntries.clear();
    await testDb.dailyCheckIns.clear();
    await saveAutoBookkeepingRules([], testDb);

    await restoreBackupJson(backupJson, testDb);
    const restoredTxs = await testDb.transactions.toArray();
    expect(restoredTxs).toHaveLength(2);
    expect(restoredTxs[0].splitGroupId).toBe(splitTxs[0].splitGroupId);
    const restoredRules = await getAutoBookkeepingRules(testDb);
    expect(restoredRules).toHaveLength(1);
    expect(restoredRules[0].name).toBe('实验耗材待报销');
    const restoredCheckIns = await testDb.dailyCheckIns.toArray();
    expect(restoredCheckIns).toHaveLength(1);
    expect(restoredCheckIns[0].energyScore).toBe(4);
  });
});
