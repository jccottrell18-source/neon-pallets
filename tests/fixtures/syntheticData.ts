import type { BackupPayload } from '../../src/types';

// >105 KB dummy inline data URI for testing auto-checkpoint image stripping
export const OVERSIZED_INLINE_DATA_URL = `data:image/jpeg;base64,${'A'.repeat(110_000)}`;

export const SYNTHETIC_BACKUP_PAYLOAD: BackupPayload = {
  version: '1.2',
  exportDate: '2026-12-01T12:00:00.000Z',
  pallets: [
    {
      id: 'pal-tools-1',
      name: 'Midwest Tool Lot A',
      purchaseCost: 1150,
      merchandisePrice: 950,
      buyersPremium: 120,
      inboundFreight: 65,
      otherLandedFees: 15,
      supplier: 'Auction Co',
      datePurchased: '2026-08-01',
      boothNumber: '713',
      storeLocation: 'Primary Location',
      sheetId: null,
      status: 'Active',
      invoiceDocuments: [
        {
          id: 'doc-1',
          name: 'invoice_lot_a.pdf',
          url: '/api/attachments/invoice_lot_a.pdf',
          docType: 'invoice',
          uploadedAt: '2026-08-01T12:00:00.000Z',
        },
      ],
    },
    {
      id: 'pal-mix-2',
      name: 'North Yard Mixed Lot B',
      purchaseCost: 600,
      supplier: 'Wholesale Source',
      datePurchased: '2025-11-15',
      boothNumber: '713-LAF',
      storeLocation: 'Lafayette Branch',
      sheetId: null,
      status: 'Active',
    },
  ],
  items: [
    {
      id: 'it-drill-1',
      rootId: 'it-drill-1',
      palletId: 'pal-tools-1',
      sku: '2953-20',
      modelNumber: '2953-20',
      name: 'Milwaukee M18 1/4 in. Hex Impact Driver',
      description: 'Brushless impact driver',
      msrp: 199,
      costBasis: 74.12,
      resaleValue: 100,
      soldPrice: null,
      status: 'Active',
      imageUrl: '/api/attachments/impact-driver.jpg',
      driveFileId: null,
      dateAdded: '2026-08-02T10:00:00.000Z',
      dateUpdated: '2026-08-02T10:00:00.000Z',
      fleaMarketNotes: 'Firm $100',
      boothNumber: '713',
      auditNotes: '',
      ebayListing: '',
      facebookListing: '',
      quantity: 3,
      condition: 'New',
    },
    {
      id: 'it-drill-1-laf',
      rootId: 'it-drill-1',
      palletId: 'pal-tools-1',
      sku: '2953-20',
      modelNumber: '2953-20',
      name: 'Milwaukee M18 1/4 in. Hex Impact Driver',
      description: 'Brushless impact driver transferred to Lafayette',
      msrp: 199,
      costBasis: 74.12,
      resaleValue: 105,
      soldPrice: null,
      status: 'Active',
      imageUrl: OVERSIZED_INLINE_DATA_URL,
      driveFileId: null,
      dateAdded: '2026-08-02T10:00:00.000Z',
      dateUpdated: '2026-09-05T10:00:00.000Z',
      fleaMarketNotes: '',
      boothNumber: '713-LAF',
      auditNotes: '',
      ebayListing: '',
      facebookListing: '',
      quantity: 2,
      condition: 'New',
    },
    {
      id: 'it-light-cra',
      rootId: 'it-light-cra',
      palletId: 'pal-tools-1',
      sku: 'PVL-FLT-0021',
      name: 'Husky 1800 Lumen Dual Power Flashlight',
      description: 'Rechargeable LED flashlight',
      msrp: 34.98,
      costBasis: 13.03,
      resaleValue: 20,
      soldPrice: null,
      status: 'Active',
      imageUrl: '',
      driveFileId: null,
      dateAdded: '2026-08-02T10:00:00.000Z',
      dateUpdated: '2026-08-02T10:00:00.000Z',
      fleaMarketNotes: '',
      boothNumber: '713-CRA',
      auditNotes: '',
      ebayListing: '',
      facebookListing: '',
      quantity: 4,
      condition: 'New',
    },
    {
      id: 'it-damaged-1',
      rootId: 'it-damaged-1',
      palletId: 'pal-tools-1',
      sku: 'DMG-101-DAMAGED',
      name: 'Cracked Shop Vacuum Shell',
      description: 'Broken housing on arrival',
      msrp: 129,
      costBasis: 0,
      resaleValue: 0,
      soldPrice: null,
      status: 'Damaged',
      unsalvageable: true,
      imageUrl: '',
      driveFileId: null,
      dateAdded: '2026-08-02T10:00:00.000Z',
      dateUpdated: '2026-08-02T10:00:00.000Z',
      fleaMarketNotes: '',
      boothNumber: '713',
      auditNotes: '',
      ebayListing: '',
      facebookListing: '',
      quantity: 1,
      condition: 'Damaged',
    },
    {
      id: 'it-sold-2025',
      rootId: 'it-sold-2025',
      palletId: 'pal-mix-2',
      sku: 'WD1680-SOLD',
      name: 'RIDGID 16 Gallon Wet/Dry Vacuum',
      description: 'Sold in 2025',
      msrp: 179,
      costBasis: 62.5,
      resaleValue: 125.3,
      soldPrice: 125.3,
      status: 'Sold',
      imageUrl: '',
      driveFileId: null,
      dateAdded: '2025-11-16T10:00:00.000Z',
      dateUpdated: '2025-12-01T10:00:00.000Z',
      dateSold: '2025-11-28T15:00:00.000Z',
      fleaMarketNotes: '',
      boothNumber: '713-LAF',
      auditNotes: '',
      ebayListing: '',
      facebookListing: '',
      quantity: 1,
      condition: 'New',
    },
    {
      id: 'it-stolen-1',
      rootId: 'it-stolen-1',
      palletId: 'pal-mix-2',
      sku: 'STL-99-STOLEN',
      name: 'DeWalt 20V Max Battery Pack',
      description: 'Missing from booth',
      msrp: 149,
      costBasis: 48.0,
      resaleValue: 85,
      soldPrice: null,
      status: 'Stolen',
      imageUrl: '',
      driveFileId: null,
      dateAdded: '2026-01-10T10:00:00.000Z',
      dateUpdated: '2026-02-01T10:00:00.000Z',
      fleaMarketNotes: '',
      boothNumber: '713-LAF',
      auditNotes: '',
      ebayListing: '',
      facebookListing: '',
      quantity: 1,
      condition: 'New',
    },
  ],
  auditLogs: [
    {
      id: 'aud-master-1',
      palletId: 'master-dashboard',
      date: '2026-10-15T18:00:00.000Z',
      itemsScanned: 3,
      itemsLost: 1,
      itemsStolen: 1,
      itemsDamaged: 1,
      notes: 'Master audit without boothNumber',
    },
    {
      id: 'aud-all-2',
      palletId: 'ALL',
      date: '2026-11-01T18:00:00.000Z',
      itemsScanned: 4,
      itemsLost: 0,
      itemsStolen: 0,
      boothNumber: '713',
      notes: 'Legacy ALL audit',
    },
  ],
  salesLedger: [
    {
      id: 'ledger-no-booth',
      batchName: '2026-08 Cash & Booth Summary',
      dateReconciled: '2026-08-31T23:00:00.000Z',
      sourceType: 'monthly_statement',
      statementMonth: '2026-08',
      totalGrossSales: 500,
      totalCcFees: 15,
      totalConsFees: 32.5,
      totalCommFees: 0,
      totalRentExpenses: 155,
      vipFee: 5,
      totalOtherExpenses: 0,
      totalNetPayout: 292.5,
      itemSalesCount: 0,
      matchedCount: 0,
    },
  ],
};

export const SYNTHETIC_NOV_LEDGER_CSV = `"Date","Type","Description","Qty","Transaction Amount","CC","Cons","Comm","Net"
"2026-11-01 00:00:00","Adjustment","Carryover Amount","0","$294.67","$0.00","$0.00","$0.00","$294.67"
"2026-11-01 00:00:00","Check Payment","Check Sent","0","$-134.67","$0.00","$0.00","$0.00","$-134.67"
"2026-11-01 05:00:00","Rent","Monthly Rent - Crawfordsville","0","$-155.00","$0.00","$0.00","$0.00","$-155.00"
"2026-11-01 05:00:00","Fee","VIP Fee","0","$-5.00","$0.00","$0.00","$0.00","$-5.00"
"2026-11-07 16:54:55","Item Sale","husky 1800 lumen flashlight","2","$40.00","$-1.80","$-2.60","$0.00","$35.60"
"2026-11-27 17:59:34","Item Sale","milwakee 1/4 driver","1","$100.00","$-4.50","$-6.50","$0.00","$89.00"
"Date","Type","Description","Qty","Transaction Amount","CC","Cons","Comm","Net"
"2026-11-21 12:09:23","Rent Payment","Payment Made","0","$160.00","$0.00","$0.00","$0.00","$160.00"
"TOTAL",,,,$300.00,$-6.30,$-9.10,$0.00,$284.60`;

export const SYNTHETIC_OCT_MOJIBAKE_CSV = `Date,Type,Description,Qty,Transaction Amount,CC,Cons,Comm,Net
2026-10-01 0:00:00,Adjustment,Carryover Amount,0,$100.00,$0.00,$0.00,$0.00,$100.00
2026-10-01 5:00:00,Rent,Monthly Rent - Crawfordsville,0,-$155.00,$0.00,$0.00,$0.00,-$155.00
2026-10-01 5:00:00,Fee,VIP Fee,0,-$5.00,$0.00,$0.00,$0.00,-$5.00
2026-10-08 17:54:41,Item Sale,husky 1800 lumen dual â€¦,1,$20.00,-$0.90,-$1.30,$0.00,$17.80
TOTAL,,,,$120.00,-$0.90,-$1.30,$0.00,-$42.20`;

export const SYNTHETIC_AMBIGUOUS_713_CSV = `Date,Type,Description,Qty,Transaction Amount,CC,Cons,Comm,Net
2026-12-01 5:00:00,Rent,Monthly Booth Rent,0,($155.00),$0.00,$0.00,$0.00,($155.00)
2026-12-04 12:15:00,Item Sale,milwaukee impact driver,1,$105.00,-$4.73,-$6.83,$0.00,$93.44
TOTAL,,,,$105.00,-$4.73,-$6.83,$0.00,-$61.56`;

export const SYNTHETIC_HARDCOPY_RECEIPT_CSV = `SALES RECONCILIATION HARD-COPY RECEIPT,2026-11-30_Monthly_Vendor_Ledger_Vendor_713.csv
Date Recorded,2026-12-09T02:04:33.659Z
Record Type,csv_reconciliation
Items Matched / Sold,1
Gross Sales ($),100.00
CC Fees ($),-4.50
Consignment Fees ($),-6.50
Commission Fees ($),0.00
Booth Rent Included ($),-155.00
Other Booth Fees ($),-5.00
Net Payout ($),-71.00

Sale Date,SKU,Inventory Item,Register / Channel Description,Qty,Unit Price ($),Gross Sale ($),Net After Item Fees ($),Notes
2026-11-27,2953-20,Milwaukee M18 1/4 in. Hex Impact Driver,milwakee 1/4 driver,1,100.00,100.00,89.00,Sales Sync`;
