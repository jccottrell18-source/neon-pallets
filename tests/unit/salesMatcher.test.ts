import { describe, expect, it } from 'vitest';
import {
  applyConfirmedSalesMatches,
  buildLedgerEntryForCommitMode,
  buildSaleRowFingerprint,
  buildSalesReconciliationBatch,
  checkDuplicateStatement,
  detectLedgerBoothWithDisambiguation,
  isHardcopyReceiptCsv,
  matchSalesToInventory,
  parseCurrencyNumber,
  parseHardcopyReceiptCsv,
  parseSalesLedgerCSV,
} from '../../src/utils/salesMatcher';
import { DEFAULT_STORE_LOCATIONS } from '../../src/utils/storeDirectory';
import {
  buildWaveTransactionsCsvString,
  computeScheduleCSummary,
} from '../../src/utils/taxAccountingHelper';
import {
  SYNTHETIC_AMBIGUOUS_713_CSV,
  SYNTHETIC_BACKUP_PAYLOAD,
  SYNTHETIC_HARDCOPY_RECEIPT_CSV,
  SYNTHETIC_NOV_LEDGER_CSV,
  SYNTHETIC_OCT_MOJIBAKE_CSV,
} from '../fixtures/syntheticData';
import type { PalletItem, SalesExpenseEntry } from '../../src/types';

describe('salesMatcher: Trader Bucks CSV parsing, multi-booth isolation & 5-part discrepancies', () => {
  it('normalizes currency variants ($-x, -$x, $ -x, ($x), commas)', () => {
    expect(parseCurrencyNumber('$20.00')).toBe(20);
    expect(parseCurrencyNumber('$-249.17')).toBe(-249.17);
    expect(parseCurrencyNumber('-$506.38')).toBe(-506.38);
    expect(parseCurrencyNumber('$ -15.50')).toBe(-15.5);
    expect(parseCurrencyNumber('($155.00)')).toBe(-155);
    expect(parseCurrencyNumber('$1,200.50')).toBe(1200.5);
  });

  it('handles repeated mid-file headers, TOTAL rows, and Rent Payment as isBalanceTransfer = true', () => {
    const parsed = parseSalesLedgerCSV(SYNTHETIC_NOV_LEDGER_CSV, '2026-11-30_Vendor_713.csv');

    expect(parsed.itemSalesCount).toBe(3); // 2 flashlights + 1 driver
    expect(parsed.totalGrossSales).toBe(140);
    expect(parsed.totalCcFees).toBe(6.3);
    expect(parsed.totalConsFees).toBe(9.1);
    expect(parsed.totalRentExpenses).toBe(155);
    expect(parsed.vipFee).toBe(5);
    expect(parsed.totalOtherExpenses).toBe(0);
    // 140 - 6.30 - 9.10 - 155 - 5 = -35.40 (Rent Payment $160 is a balance transfer, NOT gross sales or rent offset!)
    expect(parsed.totalNetPayout).toBe(-35.4);
    expect(parsed.statementMonth).toBe('2026-11');

    const rentPaymentRow = parsed.rows.find((r) => r.type === 'Rent Payment');
    expect(rentPaymentRow?.isBalanceTransfer).toBe(true);
    expect(rentPaymentRow?.isItemSale).toBe(false);
    // Repeated mid-file header row should NOT be in parsed.rows
    expect(parsed.rows.some((r) => r.rawDate === 'Date')).toBe(false);
  });

  it('fixes mojibake (â€¦ -> …) and single-digit hours in unquoted CSVs', () => {
    const parsed = parseSalesLedgerCSV(SYNTHETIC_OCT_MOJIBAKE_CSV);
    const sale = parsed.rows.find((r) => r.isItemSale);
    expect(sale?.description).toBe('husky 1800 lumen dual …');
    expect(parsed.statementMonth).toBe('2026-10');
  });

  it('detects _hardcopy_receipt.csv and routes strictly to read-only receipt preview', () => {
    expect(
      isHardcopyReceiptCsv(SYNTHETIC_HARDCOPY_RECEIPT_CSV, '2026-11-30_hardcopy_receipt.csv')
    ).toBe(true);
    expect(isHardcopyReceiptCsv(SYNTHETIC_NOV_LEDGER_CSV, '2026-11-30.csv')).toBe(false);

    const preview = parseHardcopyReceiptCsv(SYNTHETIC_HARDCOPY_RECEIPT_CSV);
    expect(preview).not.toBeNull();
    expect(preview?.grossSales).toBe(100);
    expect(preview?.items).toHaveLength(1);
    expect(preview?.items[0].sku).toBe('2953-20');
  });

  it('enforces strict multi-booth isolation: 713-LAF never matches 713 or 713-CRA items, and 713-CRA matches 713', () => {
    const parsed = parseSalesLedgerCSV(SYNTHETIC_AMBIGUOUS_713_CSV);
    const saleRow = parsed.rows.filter((r) => r.isItemSale);

    // Targeting 713-LAF should match ONLY 'it-drill-1-laf' (at $105) and NEVER 'it-drill-1' (tagged '713')
    const lafMatches = matchSalesToInventory(
      saleRow,
      SYNTHETIC_BACKUP_PAYLOAD.items,
      undefined,
      '713-LAF'
    );
    expect(lafMatches[0].matchedItem?.id).toBe('it-drill-1-laf');
    expect(lafMatches[0].candidates.some((c) => c.item.id === 'it-drill-1')).toBe(false);

    // Targeting 713-IND (new store) should NEVER match '713', '713-CRA', or '713-LAF'
    const storesWithInd = [
      ...DEFAULT_STORE_LOCATIONS,
      {
        boothNumber: '713-IND',
        storeName: "Trader Buck's — Indianapolis",
        address: 'Indianapolis, IN',
        notes: '',
        locationCode: 'IND',
      },
    ];
    const disambig = detectLedgerBoothWithDisambiguation(
      'Monthly Rent - Indianapolis',
      '2026-12-31_Vendor_713.csv',
      storesWithInd
    );
    expect(disambig.resolvedBooth).toBe('713-IND');

    const indMatches = matchSalesToInventory(
      saleRow,
      SYNTHETIC_BACKUP_PAYLOAD.items,
      undefined,
      '713-IND'
    );
    expect(indMatches[0].matchedItem).toBeNull();

    // Targeting 713-CRA matches both '713' and '713-CRA' items when legacy alias is enabled
    const craBatch = buildSalesReconciliationBatch({
      csvText: SYNTHETIC_NOV_LEDGER_CSV,
      fileName: '2026-11-30_Vendor_713.csv',
      inventoryItems: SYNTHETIC_BACKUP_PAYLOAD.items,
    });
    expect(craBatch.detectedBooth).toBe('713-CRA');
    const driverMatch = craBatch.matchItems.find((m) =>
      m.saleRow.description.includes('driver')
    );
    expect(driverMatch?.matchedItem?.id).toBe('it-drill-1');
  });

  it('surfaces all 5 discrepancy classes & populates dateSold on Sold commit', () => {
    const inventory: PalletItem[] = [
      ...SYNTHETIC_BACKUP_PAYLOAD.items,
      // Add a $20 ambiguous tie item in 713-CRA so $20 sale ties or triggers variance
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[2],
        id: 'it-tie-1',
        rootId: 'it-tie-1',
        sku: 'TIE-1',
        name: 'Husky 1800 Lumen Flashlight Copy',
        resaleValue: 20,
        quantity: 1,
        boothNumber: '713-CRA',
      },
    ];

    const discrepancyCsv = `"Date","Type","Description","Qty","Transaction Amount","CC","Cons","Comm","Net"
"2026-11-01 05:00:00","Rent","Monthly Rent - Crawfordsville","0","$-155.00","$0.00","$0.00","$0.00","$-155.00"
"2026-11-07 16:00:00","Item Sale","mystery widget never cataloged","1","$45.00","$0.00","$-2.93","$0.00","$42.07"
"2026-11-08 16:00:00","Item Sale","flashlight","1","$20.00","$0.00","$-1.30","$0.00","$18.70"
"2026-11-09 16:00:00","Item Sale","milwakee 1/4 driver","5","$450.00","$0.00","$-29.25","$0.00","$420.75"
"TOTAL",,,,$515.00,$0.00,$-33.48,$0.00,$350.00`;

    const batch = buildSalesReconciliationBatch({
      csvText: discrepancyCsv,
      fileName: '2026-11-30_Vendor_713.csv',
      inventoryItems: inventory,
    });

    // Force-confirm the driver row (qty 5 vs active qty 3, price $90 vs catalog $100) to assert shortfalls + price variance
    const driverMatch = batch.matchItems.find((m) => m.saleRow.description.includes('driver'))!;
    driverMatch.userDecision = 'confirm';

    const recomputed = buildSalesReconciliationBatch({
      csvText: discrepancyCsv,
      fileName: '2026-11-30_Vendor_713.csv',
      inventoryItems: inventory,
    });

    expect(recomputed.discrepancies).toBeDefined();
    expect(recomputed.discrepancies!.unmatchedRows.length).toBeGreaterThanOrEqual(1);
    expect(recomputed.discrepancies!.ambiguousPriceTies.length).toBeGreaterThanOrEqual(1);
    expect(recomputed.discrepancies!.oversoldShortfalls.length).toBe(1);
    expect(recomputed.discrepancies!.oversoldShortfalls[0].shortfallQty).toBe(2);
    expect(recomputed.discrepancies!.unitPriceVariances.length).toBe(1);
    expect(recomputed.discrepancies!.unitPriceVariances[0].variance).toBe(-10);
    expect(Math.abs(recomputed.discrepancies!.statementPayoutVariance.variance)).toBeGreaterThan(1);

    // Commit Sold transitions & verify dateSold populated + partial split works
    const commit = applyConfirmedSalesMatches({
      inventoryItems: inventory,
      matchItems: [driverMatch],
      batchName: 'Nov 2026 Reconcile',
      targetBoothNumber: '713-CRA',
    });
    expect(commit.soldUnitsCommitted).toBe(3);
    const updatedDriver = commit.updatedItems.find((i) => i.id === 'it-drill-1');
    expect(updatedDriver?.status).toBe('Sold');
    expect(updatedDriver?.dateSold).toBe('2026-11-09T16:00:00.000Z');
  });

  it('detects statement-level duplicates and generates consistent row fingerprints', () => {
    const ledger: SalesExpenseEntry[] = [
      {
        id: 'led-nov',
        batchName: '2026-11-30_Vendor_713.csv',
        dateReconciled: '2026-12-01T00:00:00.000Z',
        sourceType: 'csv_reconciliation',
        boothNumber: '713-CRA',
        statementMonth: '2026-11',
        statementFileName: '2026-11-30_Vendor_713.csv',
        totalGrossSales: 140,
        totalCcFees: 6.3,
        totalConsFees: 9.1,
        totalCommFees: 0,
        totalRentExpenses: 155,
        totalOtherExpenses: 5,
        totalNetPayout: -35.4,
        itemSalesCount: 3,
        matchedCount: 2,
      },
    ];

    const dupByMonthAndBooth = checkDuplicateStatement(ledger, {
      statementMonth: '2026-11',
      boothNumber: '713', // maps to 713-CRA alias group!
      fileName: 'different_export_name.csv',
    });
    expect(dupByMonthAndBooth.isDuplicate).toBe(true);
    expect(dupByMonthAndBooth.reason).toBe('month_and_booth');

    const notDupDifferentBooth = checkDuplicateStatement(ledger, {
      statementMonth: '2026-11',
      boothNumber: '713-LAF',
      fileName: 'lafayette_nov.csv',
    });
    expect(notDupDifferentBooth.isDuplicate).toBe(false);

    const parsed = parseSalesLedgerCSV(SYNTHETIC_NOV_LEDGER_CSV);
    const fpCra = buildSaleRowFingerprint(parsed.rows[4], '713-CRA');
    const fp713 = buildSaleRowFingerprint(parsed.rows[4], '713');
    const fpLaf = buildSaleRowFingerprint(parsed.rows[4], '713-LAF');
    expect(fpCra).toBe(fp713);
    expect(fpCra).not.toBe(fpLaf);
  });

  it('keeps VIP Fee strictly disjoint from totalOtherExpenses across Schedule C and Wave CSV (no $10 double-count)', () => {
    const parsed = parseSalesLedgerCSV(SYNTHETIC_NOV_LEDGER_CSV, '2026-11-30_Vendor_713.csv');
    const ledgerEntry: SalesExpenseEntry = {
      id: 'led-vip-check',
      batchName: '2026-11-30_Vendor_713.csv',
      dateReconciled: '2026-11-30T23:59:00.000Z',
      sourceType: 'csv_reconciliation',
      boothNumber: '713-CRA',
      statementMonth: '2026-11',
      totalGrossSales: parsed.totalGrossSales,
      totalCcFees: parsed.totalCcFees,
      totalConsFees: parsed.totalConsFees,
      totalCommFees: parsed.totalCommFees,
      totalRentExpenses: parsed.totalRentExpenses,
      vipFee: parsed.vipFee,
      totalOtherExpenses: parsed.totalOtherExpenses,
      totalNetPayout: parsed.totalNetPayout,
      itemSalesCount: parsed.itemSalesCount,
      matchedCount: 2,
    };

    const sched = computeScheduleCSummary({
      pallets: [],
      items: [],
      salesLedger: [ledgerEntry],
      mileageLogs: [],
      revenueBasis: 'statements',
    });

    // Rent ($155) + VIP ($5) = $160 on Line 20b; Line 27a Other OpEx = $0; Total OpEx = 6.30 + 9.10 + 160 = $175.40
    expect(sched.line20bRentAndLease).toBe(160);
    expect(sched.line27aOtherExpenses).toBe(0);
    expect(sched.totalOperatingExpenses).toBe(175.4);

    const waveCsv = buildWaveTransactionsCsvString({
      pallets: [],
      salesLedger: [ledgerEntry],
      mileageLogs: [],
    });
    expect(waveCsv).toContain('Booth Rent & VIP Fee,-160.00,');
    expect(waveCsv).not.toContain('Other Operating Expense');
  });

  it('supports inventory_only and totals_only commit modes without double-counting financials', () => {
    const existing: SalesExpenseEntry = {
      id: 'stmt-nov-existing',
      batchName: "Trader Buck's Monthly Vendor Statement (2026-11)",
      dateReconciled: '2026-11-01T12:00:00.000Z',
      sourceType: 'monthly_statement',
      boothNumber: '713-CRA',
      statementMonth: '2026-11',
      totalGrossSales: 843.49,
      totalCcFees: 24.87,
      totalConsFees: 54.83,
      totalCommFees: 0,
      totalRentExpenses: 155,
      vipFee: 5,
      totalOtherExpenses: 0,
      totalNetPayout: 603.79,
      itemSalesCount: 0,
      matchedCount: 0,
      notes: 'Original summary',
    };

    const candidate: SalesExpenseEntry = {
      ...existing,
      id: 'recon-new-123',
      sourceType: 'csv_reconciliation',
      totalGrossSales: 999.99, // intentionally different to prove existing financials stay untouched
      totalRentExpenses: 0,
      totalNetPayout: 999.99,
      itemSalesCount: 26,
      matchedCount: 23,
      notes: '1x [WD1680] RIDGID Vac — $125.30',
    };

    // 1. inventory_only WITH existing entry -> preserves existing ID and all financials verbatim, upgrades matchedCount
    const invOnlyUpdated = buildLedgerEntryForCommitMode({
      mode: 'inventory_only',
      candidateEntry: candidate,
      existingEntry: existing,
      confirmedCount: 23,
      receiptLines: ['1x [WD1680] RIDGID Vac — $125.30'],
    });
    expect(invOnlyUpdated?.id).toBe('stmt-nov-existing');
    expect(invOnlyUpdated?.totalGrossSales).toBe(843.49);
    expect(invOnlyUpdated?.totalRentExpenses).toBe(155);
    expect(invOnlyUpdated?.totalNetPayout).toBe(603.79);
    expect(invOnlyUpdated?.matchedCount).toBe(23);
    expect(invOnlyUpdated?.itemSalesCount).toBe(26);
    expect(invOnlyUpdated?.notes).toContain('Original summary');
    expect(invOnlyUpdated?.notes).toContain('RIDGID Vac');

    // 2. inventory_only WITHOUT existing entry -> skips adding any financial entry
    const invOnlyNoExisting = buildLedgerEntryForCommitMode({
      mode: 'inventory_only',
      candidateEntry: candidate,
      existingEntry: undefined,
      confirmedCount: 5,
      receiptLines: ['1x [WD1680] RIDGID Vac — $125.30'],
    });
    expect(invOnlyNoExisting).toBeUndefined();

    // 3. totals_only WITH existing entry -> updates financials in-place reusing existing ID
    const totalsOnly = buildLedgerEntryForCommitMode({
      mode: 'totals_only',
      candidateEntry: candidate,
      existingEntry: existing,
      confirmedCount: 0,
      receiptLines: [],
    });
    expect(totalsOnly?.id).toBe('stmt-nov-existing');
    expect(totalsOnly?.totalGrossSales).toBe(999.99);
    expect(totalsOnly?.matchedCount).toBe(0);
  });
});
