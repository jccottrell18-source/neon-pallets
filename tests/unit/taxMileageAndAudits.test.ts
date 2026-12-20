import { describe, expect, it, vi } from 'vitest';
import {
  applyApprovedSmartTagSwaps,
  computeSmartTagSwapProposals,
} from '../../src/utils/auditTagReconciler';
import { extractItemBrand, isItemDamaged } from '../../src/utils/brandHelper';
import { reconcileAuditCsvList } from '../../src/utils/csvAuditReconciler';
import {
  getDisplayImageUrl,
  getDocumentFormatBadge,
  getRenderableImageSrc,
  isDownloadPreferredDocument,
  isGoogleWorkspaceShortcutFile,
  isLegacyAttachmentUrl,
  normalizeDocumentDataUrl,
  parseExternalDocumentLink,
  parseImageUrls,
  resolveViewableDocumentUrl,
  sanitizeExternalUrl,
} from '../../src/utils/imageUtils';
import {
  areItemsSameProduct,
  consolidatePalletDuplicates,
  countConsolidatablePalletDuplicates,
} from '../../src/utils/itemGroupingHelper';
import {
  calculateMultiStopRouteMiles,
  clearGeoCacheForTests,
  normalizeWaypointForGeocoding,
} from '../../src/utils/mileageCalculator';
import { findMatchingInventoryItem, parseAuditQrCode } from '../../src/utils/qrParser';
import { parseStatementCsvText } from '../../src/utils/reportExporter';
import {
  buildScheduleCCsvString,
  buildWaveTransactionsCsvString,
  classifySalesLedgerEntry,
  computeScheduleCSummary,
  getIrsMileageRate,
  getStandaloneOpExTotal,
} from '../../src/utils/taxAccountingHelper';
import {
  SYNTHETIC_BACKUP_PAYLOAD,
  SYNTHETIC_NOV_LEDGER_CSV,
} from '../fixtures/syntheticData';
import type { PalletItem } from '../../src/types';

describe('taxAccountingHelper & mileageCalculator', () => {
  it('returns exact IRS mileage rates for 2024, 2025, and 2026', () => {
    expect(getIrsMileageRate(2024)).toBe(0.67);
    expect(getIrsMileageRate('2025-05-01')).toBe(0.7);
    expect(getIrsMileageRate('2026-11-10')).toBe(0.725);
  });

  it('filters Schedule C summary by year using dateSold and neutralizes CSV formula injection', () => {
    const summary2025 = computeScheduleCSummary({
      pallets: SYNTHETIC_BACKUP_PAYLOAD.pallets,
      items: SYNTHETIC_BACKUP_PAYLOAD.items,
      salesLedger: SYNTHETIC_BACKUP_PAYLOAD.salesLedger || [],
      mileageLogs: [
        {
          id: 'm-1',
          date: '2025-11-15',
          origin: 'Home',
          destination: 'Lafayette',
          purpose: 'Pickup',
          roundTripMiles: 60,
          irsRate: 0.7,
          deductionAmount: 42,
        },
      ],
      taxYear: '2025',
    });

    expect(summary2025.itemizedGrossSales).toBe(125.3);
    expect(summary2025.soldItemsLandedCogs).toBe(62.5);
    expect(summary2025.line9CarTruckMileage).toBe(42);
    expect(summary2025.trueNetProfit).toBe(20.8);
    expect(summary2025.revenueBasisUsed).toBe('itemized');

    // When statement batches exist for the year, Auto mode prioritizes Statements (actual cash collected)
    const summaryAutoStatements = computeScheduleCSummary({
      pallets: SYNTHETIC_BACKUP_PAYLOAD.pallets,
      items: SYNTHETIC_BACKUP_PAYLOAD.items,
      salesLedger: [
        {
          id: 'stmt-2025-11',
          batchName: "Trader Buck's Statement (2025-11)",
          statementMonth: '2025-11',
          dateReconciled: '2025-11-30T12:00:00.000Z',
          sourceType: 'monthly_statement',
          totalGrossSales: 110,
          totalCcFees: 4,
          totalConsFees: 7.15,
          totalCommFees: 0,
          totalRentExpenses: 0,
          vipFee: 0,
          suppliesExpense: 0,
          totalOtherExpenses: 0,
          totalNetPayout: 98.85,
          itemSalesCount: 1,
          matchedCount: 1,
        },
      ],
      mileageLogs: [],
      taxYear: '2025',
      revenueBasis: 'auto',
    });
    expect(summaryAutoStatements.revenueBasisUsed).toBe('statements');
    expect(summaryAutoStatements.grossReceiptsLine1).toBe(110);
    expect(summaryAutoStatements.itemizedGrossSales).toBe(125.3);

    const maliciousPallet = {
      ...SYNTHETIC_BACKUP_PAYLOAD.pallets[0],
      name: '=HYPERLINK("http://evil.example","Click")',
      supplier: '+SUM(A1:A2)',
    };
    const schedCsv = buildScheduleCCsvString({
      summary: summary2025,
      pallets: [maliciousPallet],
      salesLedger: [],
      mileageLogs: [],
    });
    expect(schedCsv).toContain("'=HYPERLINK");
    expect(schedCsv).toContain("'+SUM(A1:A2)");

    const waveCsv = buildWaveTransactionsCsvString({
      pallets: [maliciousPallet],
      salesLedger: [],
      mileageLogs: [],
    });
    // Preserves negative accounting numbers (-1150.00) while neutralizing formula prefixes
    expect(waveCsv).toContain(',-1150.00,');
  });

  it('calculates multi-stop routes with injectable fetchImpl and falls back cleanly offline', async () => {
    clearGeoCacheForTests();
    expect(normalizeWaypointForGeocoding('Trader Bucks - Lafayette')).toBe(
      '1400 Teal Rd, Lafayette, IN 47905'
    );
    expect(normalizeWaypointForGeocoding('Home', { homeAddress: '100 Oak St, Crawfordsville, IN' })).toBe(
      '100 Oak St, Crawfordsville, IN'
    );

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('nominatim')) {
        const isLaf = url.includes('Lafayette');
        return new Response(
          JSON.stringify([
            {
              lat: isLaf ? '40.4000' : '40.0411',
              lon: isLaf ? '-86.8800' : '-86.8745',
              display_name: isLaf ? 'Lafayette, IN' : 'Crawfordsville, IN',
            },
          ]),
          { status: 200 }
        );
      }
      if (url.includes('project-osrm.org')) {
        return new Response(
          JSON.stringify({ code: 'Ok', routes: [{ distance: 45061.6 }] }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const res = await calculateMultiStopRouteMiles(
      ['Home', '713-LAF', 'Home'],
      { fetchImpl: mockFetch, homeAddress: 'Crawfordsville, IN' }
    );
    expect(res.miles).toBe(28.0);

    const failingFetch = vi.fn(async () => {
      throw new Error('offline');
    });
    clearGeoCacheForTests();
    const offlineRes = await calculateMultiStopRouteMiles(
      ['Crawfordsville, IN', 'Lafayette, IN'],
      { fetchImpl: failingFetch }
    );
    expect(offlineRes.miles).toBeNull();
    expect(offlineRes.error).toBeTruthy();
  });
});

describe('qrParser, auditTagReconciler, csvAuditReconciler, itemGrouping, brand, imageUtils, reportExporter', () => {
  it('parses ID|SKU|U and legacy ?sku= QR payloads and matches forgivingly', () => {
    const structured = parseAuditQrCode('ID:it-drill-1|SKU:2953-20|U:2');
    expect(structured.itemId).toBe('it-drill-1');
    expect(structured.baseSku).toBe('2953-20');
    expect(structured.unitNumber).toBe(2);
    expect(structured.uniqueScanKey).toBe('it-drill-1#U2');

    const legacy = parseAuditQrCode('https://example.com/?sku=PVL-FLT-0021&u=1');
    expect(legacy.baseSku).toBe('PVL-FLT-0021');
    expect(legacy.unitNumber).toBe(1);

    const matched = findMatchingInventoryItem('ID:it-drill-1|SKU:2953-20|U:2', SYNTHETIC_BACKUP_PAYLOAD.items);
    expect(matched.item?.id).toBe('it-drill-1');

    // Exact ID: priority even when an Active sibling shares the same rootId (required for Smart Tag-Swap!)
    const poolWithSoldExactId: PalletItem[] = [
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[2],
        id: 'tag-root-active',
        rootId: 'tag-root',
        sku: 'HUS-100',
        status: 'Active',
      },
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[2],
        id: 'tag-root-sold',
        rootId: 'tag-root',
        sku: 'HUS-100-SOLD',
        status: 'Sold',
        soldPrice: 20,
      },
    ];
    const soldExactMatch = findMatchingInventoryItem(
      'ID:tag-root-sold|SKU:HUS-100|U:1',
      poolWithSoldExactId
    );
    expect(soldExactMatch.item?.id).toBe('tag-root-sold');
  });

  it('computes and applies Smart Tag-Swap with booth isolation and dateSold population', () => {
    const items: PalletItem[] = [
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[2],
        id: 'tag-1',
        rootId: 'tag-1',
        sku: 'HUS-100-1-SOLD',
        status: 'Sold',
        soldPrice: 20,
        dateSold: '2026-11-10T10:00:00.000Z',
        boothNumber: '713-CRA',
        quantity: 1,
      },
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[2],
        id: 'tag-2',
        rootId: 'tag-1',
        sku: 'HUS-100-2',
        status: 'Active',
        soldPrice: null,
        boothNumber: '713-CRA',
        quantity: 1,
      },
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[2],
        id: 'tag-laf',
        rootId: 'tag-1',
        sku: 'HUS-100-3',
        status: 'Active',
        soldPrice: null,
        boothNumber: '713-LAF',
        quantity: 1,
      },
    ];

    const proposals = computeSmartTagSwapProposals({
      allItems: items,
      scannedSoldItemIds: ['tag-1'],
      isItemAudited: () => false,
      boothScope: '713-CRA',
    });

    expect(proposals).toHaveLength(1);
    expect(proposals[0].activeSiblingItem.id).toBe('tag-2');

    // Cross-booth guard: scanning a 713-CRA Sold tag while scoped to 713-LAF must NOT swap with 713-LAF Active sibling
    const crossBoothProposals = computeSmartTagSwapProposals({
      allItems: items,
      scannedSoldItemIds: ['tag-1'],
      isItemAudited: () => false,
      boothScope: '713-LAF',
    });
    expect(crossBoothProposals).toHaveLength(0);

    const applied = applyApprovedSmartTagSwaps({
      finalItems: items,
      approvedProposals: proposals,
      todayStr: '2026-12-01',
      nowIso: '2026-12-01T15:00:00.000Z',
    });

    expect(applied.swapCount).toBe(1);
    const restoredTag1 = applied.updatedItems.find((i) => i.id === 'tag-1')!;
    const swappedTag2 = applied.updatedItems.find((i) => i.id === 'tag-2')!;
    const untouchedLaf = applied.updatedItems.find((i) => i.id === 'tag-laf')!;
    expect(restoredTag1.status).toBe('Active');
    expect(restoredTag1.dateSold).toBeUndefined();
    expect(swappedTag2.status).toBe('Sold');
    expect(swappedTag2.dateSold).toBe('2026-11-10T10:00:00.000Z');
    expect(untouchedLaf.status).toBe('Active');
  });

  it('csvAuditReconciler enforces scopeToBoothOnly in BOTH Step 1 matching AND matchedActiveRootKeys', () => {
    const multiBoothItems: PalletItem[] = [
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[0],
        id: 'item-cra-1',
        rootId: 'root-driver',
        palletId: 'pal-tools-1',
        sku: '2953-20',
        boothNumber: '713-CRA',
        quantity: 2,
      },
      {
        ...SYNTHETIC_BACKUP_PAYLOAD.items[0],
        id: 'item-laf-1',
        rootId: 'root-driver',
        palletId: 'pal-tools-1',
        sku: '2953-20',
        boothNumber: '713-LAF',
        quantity: 3,
      },
    ];

    // Audit CSV for Booth 713-LAF counts 2 of the 3 drivers; must NOT touch 713-CRA item!
    const lafAuditCsv = `Product / Item Description,Qty,SKU / Model #,Booth #713-LAF Price
Milwaukee M18 1/4 in. Hex Impact Driver,2,2953-20,$100.00`;

    const result = reconcileAuditCsvList(lafAuditCsv, multiBoothItems, SYNTHETIC_BACKUP_PAYLOAD.pallets, {
      boothNumber: '713-LAF',
      scopeToBoothOnly: true,
      unlistedAction: 'mark_sold',
      nowIso: '2026-12-01T12:00:00.000Z',
    });

    const craAfter = result.updatedItems.find((i) => i.id === 'item-cra-1');
    const lafActiveAfter = result.updatedItems.find((i) => i.id === 'item-laf-1');
    const lafSoldAfter = result.updatedItems.find(
      (i) => i.boothNumber === '713-LAF' && i.status === 'Sold'
    );

    // 713-CRA item remained completely untouched (Active, qty 2)
    expect(craAfter?.status).toBe('Active');
    expect(craAfter?.quantity).toBe(2);
    // 713-LAF item adjusted to 2 Active + 1 Sold with dateSold populated
    expect(lafActiveAfter?.quantity).toBe(2);
    expect(lafSoldAfter?.quantity).toBe(1);
    expect(lafSoldAfter?.dateSold).toBe('2026-12-01T12:00:00.000Z');
  });

  it('groups duplicate pallet items without collapsing across booths & handles brands/images/statements', () => {
    const a = SYNTHETIC_BACKUP_PAYLOAD.items[0];
    const b = { ...a, id: 'it-drill-dup', boothNumber: '713', quantity: 1 };
    const c = { ...a, id: 'it-drill-other-booth', boothNumber: '713-LAF', quantity: 1 };
    expect(areItemsSameProduct(a, b)).toBe(true);
    expect(countConsolidatablePalletDuplicates([a, b, c])).toBe(1);

    const consolidated = consolidatePalletDuplicates([a, b, c]);
    expect(consolidated.mergedRowCount).toBe(1);
    expect(consolidated.items).toHaveLength(2);

    expect(extractItemBrand(a)).toBe('Milwaukee');
    expect(isItemDamaged({ status: 'Damaged', condition: 'Damaged' })).toBe(true);

    expect(isLegacyAttachmentUrl('/api/attachments/photo.jpg')).toBe(true);
    expect(getRenderableImageSrc('/api/attachments/photo.jpg')).toBe('');
    expect(getDisplayImageUrl('/api/attachments/photo.jpg')).toBe('/api/attachments/photo.jpg');
    expect(parseImageUrls('/api/attachments/a.jpg|||https://example.com/b.jpg')).toEqual([
      '/api/attachments/a.jpg',
      'https://example.com/b.jpg',
    ]);

    const stmt = parseStatementCsvText(SYNTHETIC_NOV_LEDGER_CSV);
    expect(stmt?.grossSales).toBe(140);
    expect(stmt?.boothRent).toBe(155);
    expect(stmt?.vipFee).toBe(5);
    expect(stmt?.boothHint).toBe('713-CRA');

    // XSS URL & document hardening
    expect(sanitizeExternalUrl('https://www.ebay.com/itm/123')).toBe('https://www.ebay.com/itm/123');
    expect(sanitizeExternalUrl('http://example.com/item')).toBe('http://example.com/item');
    expect(sanitizeExternalUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeExternalUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe('');

    expect(resolveViewableDocumentUrl('https://example.com/doc.pdf')).toBe('https://example.com/doc.pdf');
    expect(resolveViewableDocumentUrl('blob:https://example.com/abc')).toBe('blob:https://example.com/abc');
    expect(resolveViewableDocumentUrl('javascript:alert(1)')).toBe('');
    expect(resolveViewableDocumentUrl('vbscript:msgbox(1)')).toBe('');
    expect(resolveViewableDocumentUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(resolveViewableDocumentUrl('data:image/svg+xml,<svg onload=alert(1)/>')).toBe('');

    // Spreadsheet (CSV/Excel) and Google Sheets link support in Invoice Vault
    const csvDataUrl = 'data:text/csv;base64,U0tVLE5hbWUKMSxEcmlsbA==';
    const xlsxDataUrl =
      'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==';
    expect(resolveViewableDocumentUrl(csvDataUrl)).toMatch(/^blob:/);
    expect(resolveViewableDocumentUrl(xlsxDataUrl)).toMatch(/^blob:/);

    expect(
      normalizeDocumentDataUrl('data:application/octet-stream;base64,U0tV', 'IHO Pallets.csv')
    ).toBe('data:text/csv;base64,U0tV');
    expect(
      normalizeDocumentDataUrl('data:;base64,UEs=', 'Manifest.xlsx')
    ).toBe('data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEs=');

    expect(isGoogleWorkspaceShortcutFile('2026-08-01_IHO_Ledger.gsheet')).toBe(true);
    expect(isGoogleWorkspaceShortcutFile('IHO Pallets.csv')).toBe(false);

    const parsedSheet = parseExternalDocumentLink(
      'docs.google.com/spreadsheets/d/1AbCdEfGh/edit#gid=0',
      'IHO Pallets Ledger'
    );
    expect(parsedSheet).toEqual({
      url: 'https://docs.google.com/spreadsheets/d/1AbCdEfGh/edit#gid=0',
      name: 'IHO Pallets Ledger',
      kind: 'google_sheet',
    });
    expect(parseExternalDocumentLink('javascript:alert(1)')).toBeNull();

    expect(getDocumentFormatBadge(parsedSheet!.url, parsedSheet!.name)).toBe('GOOGLE SHEET');
    expect(getDocumentFormatBadge(csvDataUrl, 'IHO Pallets.csv')).toBe('CSV');
    expect(getDocumentFormatBadge(xlsxDataUrl, 'Lot.xlsx')).toBe('EXCEL');
    expect(isDownloadPreferredDocument(csvDataUrl, 'IHO Pallets.csv')).toBe(true);
    expect(isDownloadPreferredDocument(parsedSheet!.url, parsedSheet!.name)).toBe(false);

    // Sales ledger classification separates Vendor Statements, Cash Sales, and Standalone OpEx
    expect(
      classifySalesLedgerEntry({
        id: 'stmt-tb-oct',
        batchName: 'Cash Sales Report (2026-08) (2026-10)',
        dateReconciled: '2026-10-31T00:00:00Z',
        sourceType: 'monthly_statement',
        totalGrossSales: 322.48,
        totalCcFees: 6.87,
        totalConsFees: 20.98,
        totalCommFees: 0,
        totalRentExpenses: 155,
        vipFee: 5,
        totalOtherExpenses: 0,
        totalNetPayout: 134.63,
        itemSalesCount: 0,
        matchedCount: 0,
      })
    ).toBe('vendor_statement');

    expect(
      classifySalesLedgerEntry({
        id: 'stmt-cash-2026-12-13',
        batchName: 'Cash Sale: DeWalt Jump Starters (2x)',
        dateReconciled: '2026-12-13T00:00:00Z',
        sourceType: 'csv_reconciliation',
        totalGrossSales: 290,
        totalCcFees: 0,
        totalConsFees: 0,
        totalCommFees: 0,
        totalRentExpenses: 0,
        vipFee: 0,
        totalOtherExpenses: 0,
        totalNetPayout: 290,
        itemSalesCount: 2,
        matchedCount: 2,
      })
    ).toBe('cash_sale');

    const opExSample = {
      id: 'opex-1',
      batchName: 'Thermal Labels 4x6',
      dateReconciled: '2026-12-19T12:00:00Z',
      sourceType: 'manual_expense' as const,
      totalGrossSales: 0,
      totalCcFees: 0,
      totalConsFees: 0,
      totalCommFees: 0,
      totalRentExpenses: 0,
      vipFee: 0,
      suppliesExpense: 42.5,
      totalOtherExpenses: 0,
      totalNetPayout: -42.5,
      opExCategory: 'supplies' as const,
      itemSalesCount: 0,
      matchedCount: 0,
    };
    expect(classifySalesLedgerEntry(opExSample)).toBe('standalone_opex');
    expect(getStandaloneOpExTotal(opExSample)).toBe(42.5);
  });
});
