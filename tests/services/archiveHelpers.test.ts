import { describe, it, expect, beforeEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import * as XLSX from 'xlsx';
import {
  archiveIntakeHardCopy,
  buildArchiveFromCreatedItems,
  buildIntakeHardCopyCsv,
  exportIntakeToExcelWorkbook,
  fetchIntakeArchiveList,
  loadFullIntakeArchive,
} from '../../src/utils/intakeArchiveHelper';
import {
  archiveSalesReconciliationHardCopy,
  buildReconciliationReceiptCsv,
  downloadArchivedSalesFile,
  fetchSalesArchiveIndex,
} from '../../src/utils/salesArchiveHelper';
import { resetDatabaseForTests, setDbFactoryForTests } from '../../src/db/indexedDb';
import type { Pallet, PalletItem, SalesExpenseEntry } from '../../src/types';

describe('intakeArchiveHelper & salesArchiveHelper', () => {
  let idb: IDBFactory;

  beforeEach(async () => {
    localStorage.clear();
    idb = new IDBFactory();
    setDbFactoryForTests(idb);
    await resetDatabaseForTests(idb);
  });

  it('neutralizes CSV formula injection in both intake and sales hard-copy CSVs while preserving negative accounting numbers', () => {
    const pallets: Pallet[] = [
      { id: 'pal-1', name: '=CMD() Pallet', purchaseCost: 500, sheetId: null },
    ];
    const items: PalletItem[] = [
      {
        id: 'itm-1',
        palletId: 'pal-1',
        sku: '+1234',
        name: '=HYPERLINK("http://evil","Click")',
        description: '@SUM(A1:A2)',
        msrp: 100,
        costBasis: 25,
        resaleValue: 80,
        soldPrice: null,
        status: 'Active',
        imageUrl: '',
        driveFileId: null,
        dateAdded: '2026-12-01',
        dateUpdated: '2026-12-01',
        fleaMarketNotes: '-evilFormula',
        boothNumber: '713-CRA',
        auditNotes: '',
        ebayListing: '',
        facebookListing: '',
        quantity: 1,
      },
    ];

    const archive = buildArchiveFromCreatedItems({
      batchTitle: '=BatchInject',
      sourceMethod: 'CSV Manifest',
      items,
      pallets,
      boothNumber: '713-CRA',
    });

    const intakeCsv = buildIntakeHardCopyCsv(archive, archive.rows);
    expect(intakeCsv).toContain("'=BatchInject");
    expect(intakeCsv).toContain("'+1234");
    expect(intakeCsv).toContain("'=HYPERLINK");
    expect(intakeCsv).toContain("'@SUM(A1:A2)");
    expect(intakeCsv).toContain("'-evilFormula");

    const receiptCsv = buildReconciliationReceiptCsv(
      {
        batchName: '+EVIL_BATCH',
        dateReconciled: '2026-12-01T12:00:00Z',
        sourceType: 'csv_reconciliation',
        totalGrossSales: 100,
        totalCcFees: 3.5,
        totalConsFees: 6.5,
        totalCommFees: 0,
        totalRentExpenses: 155,
        vipFee: 5,
        totalOtherExpenses: 12,
        totalNetPayout: -82,
        matchedCount: 1,
      },
      [
        {
          sku: '=SKU',
          itemName: '@ITEM',
          qty: 1,
          unitPrice: 100,
          grossAmount: 100,
          netAmount: 90,
          channelOrNote: '+note',
        },
      ]
    );

    expect(receiptCsv).toContain("'+EVIL_BATCH");
    expect(receiptCsv).toContain("'=SKU");
    expect(receiptCsv).toContain("'@ITEM");
    expect(receiptCsv).toContain("'+note");
    // Valid negative accounting numbers MUST NOT be prefixed with apostrophe
    expect(receiptCsv).toContain('CC Fees ($),-3.50');
    expect(receiptCsv).toContain('Booth Rent Included ($),-155.00');
    expect(receiptCsv).toContain('VIP Fee ($),-5.00');
    expect(receiptCsv).toContain('Other Booth Fees ($),-12.00');
    expect(receiptCsv).toContain('Net Payout ($),-82.00');
  });

  it('builds valid multi-sheet XLSX workbook and persists intake & sales archives in IndexedDB', async () => {
    const pallets: Pallet[] = [
      { id: 'pal-1', name: 'Milwaukee Lot', purchaseCost: 1200, sheetId: null },
    ];
    const items: PalletItem[] = [
      {
        id: 'itm-1',
        palletId: 'pal-1',
        sku: '2953-20',
        name: 'Milwaukee M18 Impact',
        description: 'Brushless',
        msrp: 149,
        costBasis: 45,
        resaleValue: 119,
        soldPrice: null,
        status: 'Active',
        imageUrl: '',
        driveFileId: null,
        dateAdded: '2026-12-01',
        dateUpdated: '2026-12-01',
        fleaMarketNotes: 'Booth ready',
        boothNumber: '713-CRA',
        auditNotes: '',
        ebayListing: '',
        facebookListing: '',
        quantity: 2,
      },
    ];

    const record = buildArchiveFromCreatedItems({
      batchTitle: 'Dec Intake',
      sourceMethod: 'Tool Photo Scan',
      items,
      pallets,
      boothNumber: '713-CRA',
    });

    const xlsxBytes = await exportIntakeToExcelWorkbook(record, record.rows, { download: false });
    const wb = XLSX.read(xlsxBytes, { type: 'array' });
    expect(wb.SheetNames).toEqual(['Intake Items', 'Batch Summary']);
    const parsedItems = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Intake Items']);
    expect(parsedItems[0]['SKU']).toBe('2953-20');
    expect(parsedItems[1]['Item / Tool Name']).toBe('TOTALS');

    await archiveIntakeHardCopy(record, idb);
    const list = await fetchIntakeArchiveList(idb);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(record.id);

    const loaded = await loadFullIntakeArchive(record.id, idb);
    expect(loaded?.rows).toHaveLength(1);

    const ledgerEntry: SalesExpenseEntry = {
      id: 'stmt-1',
      batchName: '2026-11 Trader Bucks 713-CRA',
      dateReconciled: '2026-12-01T10:00:00Z',
      sourceType: 'csv_reconciliation',
      boothNumber: '713-CRA',
      statementMonth: '2026-11',
      totalGrossSales: 843.49,
      totalCcFees: 24.87,
      totalConsFees: 54.83,
      totalCommFees: 0,
      totalRentExpenses: 155,
      vipFee: 5,
      totalOtherExpenses: 5,
      totalNetPayout: 603.79,
      itemSalesCount: 10,
      matchedCount: 10,
    };

    const receiptCsv = buildReconciliationReceiptCsv(ledgerEntry, [
      {
        sku: '2953-20',
        itemName: 'Milwaukee M18 Impact',
        qty: 1,
        unitPrice: 119,
        grossAmount: 119,
        netAmount: 107.76,
      },
    ]);

    await archiveSalesReconciliationHardCopy(
      {
        ledgerEntry,
        rawCsv: 'Date,Type,Description\n2026-11-05,Item Sale,Impact\n',
        receiptCsv,
        receiptLines: ['Milwaukee M18 Impact x1 — $119.00'],
      },
      idb
    );

    const salesIdx = await fetchSalesArchiveIndex(idb);
    expect(salesIdx['stmt-1']?.hasRawCsv).toBe(true);
    expect(salesIdx['stmt-1']?.hasReceiptCsv).toBe(true);

    const dlReceipt = await downloadArchivedSalesFile(ledgerEntry, 'receipt', [], idb);
    expect(dlReceipt.ok).toBe(true);
    expect(dlReceipt.csvText).toContain('Milwaukee M18 Impact');
  });
});
