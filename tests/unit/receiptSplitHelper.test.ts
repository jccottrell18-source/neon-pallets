import { describe, it, expect } from 'vitest';
import { isLikelyScannedPdfText } from '../../src/utils/pdfDocumentHelper';
import {
  allocateAmountProRataCents,
  buildPlannedPalletsFromReceipt,
  materializePalletsFromPlan,
  normalizeReceiptDateToIso,
  type ParsedReceiptData,
} from '../../src/utils/receiptSplitHelper';

const JIMENEZ_RECEIPT: ParsedReceiptData = {
  supplier: 'Jimenez Mr Discount #5 LLC',
  auctionTitle: 'Reseller Pallet & Gaylord Auction: Milwaukee, DEWALT + more',
  invoiceNumber: '186880-6301593',
  purchaseDate: '2026-11-05',
  pageCount: 1,
  merchandiseSubtotal: 540.0,
  buyersPremiumTotal: 81.0,
  inboundFreightTotal: 0,
  taxTotal: 43.47,
  otherFeesTotal: 0,
  settlementTotal: 664.47,
  lots: [
    {
      lotNumber: '10',
      title: '1 pallet of Mixed (Murray Ryobi lawn mower-Dewalt washer) items',
      description: 'Condition: Open Box - Not Tested In Packaging?: Yes',
      quantity: 1,
      hammerPrice: 300.0,
    },
    {
      lotNumber: '21',
      title: '1 pallet of Mixed (3 RYOBI, 3 Murray mowers, 1 Mr. Heater) items',
      description: 'Condition: Open Box - Not Tested In Packaging?: Yes',
      quantity: 1,
      hammerPrice: 240.0,
    },
  ],
};

describe('receiptSplitHelper', () => {
  it('defaults to combining an entire invoice into 1 pallet (even across multi-lot / 5-page invoices)', () => {
    const combined = buildPlannedPalletsFromReceipt(JIMENEZ_RECEIPT, 'combine_invoice');
    expect(combined).toHaveLength(1);
    expect(combined[0].name).toBe('Jimenez Mr Discount #5 LLC — Lots 10 & 21');
    expect(combined[0].merchandisePrice).toBe(540);
    expect(combined[0].buyersPremium).toBe(81);
    expect(combined[0].inboundFreight).toBe(0);
    expect(combined[0].otherLandedFees).toBe(43.47);
    expect(combined[0].purchaseCost).toBe(664.47);
    expect(combined[0].lotNumbers).toEqual(['10', '21']);

    // Multi-page (5 pages) pickup invoice with 4 lots also defaults to 1 combined pallet
    const fivePageReceipt: ParsedReceiptData = {
      supplier: 'Brownsburg Liquidation',
      invoiceNumber: 'INV-5501',
      purchaseDate: '2026-12-01',
      pageCount: 5,
      merchandiseSubtotal: 1000,
      buyersPremiumTotal: 150,
      inboundFreightTotal: 50,
      taxTotal: 0,
      otherFeesTotal: 0,
      settlementTotal: 1200,
      lots: [
        { lotNumber: '1', title: 'Lot 1 Tools', quantity: 1, hammerPrice: 250 },
        { lotNumber: '2', title: 'Lot 2 Hardware', quantity: 1, hammerPrice: 250 },
        { lotNumber: '3', title: 'Lot 3 Lawn', quantity: 1, hammerPrice: 250 },
        { lotNumber: '4', title: 'Lot 4 Electrical', quantity: 1, hammerPrice: 250 },
      ],
    };
    const defaultCombined = buildPlannedPalletsFromReceipt(fivePageReceipt);
    expect(defaultCombined).toHaveLength(1);
    expect(defaultCombined[0].purchaseCost).toBe(1200);
    expect(defaultCombined[0].lotNumbers).toEqual(['1', '2', '3', '4']);
  });

  it('splits multi-lot receipts pro-rata by hammer price to exact penny totals', () => {
    const split = buildPlannedPalletsFromReceipt(JIMENEZ_RECEIPT, 'split_by_lot');
    expect(split).toHaveLength(2);

    // Lot 10: 300 / 540 = 5/9 -> Premium 45.00, Tax 24.15, Total 369.15
    expect(split[0].lotNumbers).toEqual(['10']);
    expect(split[0].merchandisePrice).toBe(300);
    expect(split[0].buyersPremium).toBe(45);
    expect(split[0].otherLandedFees).toBe(24.15);
    expect(split[0].purchaseCost).toBe(369.15);

    // Lot 21: 240 / 540 = 4/9 -> Premium 36.00, Tax 19.32, Total 295.32
    expect(split[1].lotNumbers).toEqual(['21']);
    expect(split[1].merchandisePrice).toBe(240);
    expect(split[1].buyersPremium).toBe(36);
    expect(split[1].otherLandedFees).toBe(19.32);
    expect(split[1].purchaseCost).toBe(295.32);

    // Total across split pallets reconciles to $664.47 exact
    const totalSum = Number(
      split.reduce((s, p) => s + p.purchaseCost, 0).toFixed(2)
    );
    expect(totalSum).toBe(664.47);
  });

  it('handles repeating decimals penny-exact with largest-remainder allocation', () => {
    const shares = allocateAmountProRataCents(100, [1, 1, 1]);
    expect(shares).toEqual([33.34, 33.33, 33.33]);
    expect(Number(shares.reduce((s, v) => s + v, 0).toFixed(2))).toBe(100);

    // Zero weights fall back to equal split
    const zeroWeightShares = allocateAmountProRataCents(10, [0, 0, 0]);
    expect(zeroWeightShares).toEqual([3.34, 3.33, 3.33]);
  });

  it('honors explicit per-lot fees when itemized on receipt', () => {
    const itemized: ParsedReceiptData = {
      supplier: 'Auction Co',
      purchaseDate: '2026-11-10',
      merchandiseSubtotal: 500,
      buyersPremiumTotal: 75,
      inboundFreightTotal: 40,
      taxTotal: 35,
      otherFeesTotal: 0,
      settlementTotal: 650,
      lots: [
        {
          lotNumber: 'A',
          title: 'Heavy Pallet',
          quantity: 1,
          hammerPrice: 200,
          buyersPremium: 30,
          inboundFreight: 30,
          tax: 14,
        },
        {
          lotNumber: 'B',
          title: 'Light Pallet',
          quantity: 1,
          hammerPrice: 300,
          buyersPremium: 45,
          inboundFreight: 10,
          tax: 21,
        },
      ],
    };
    const split = buildPlannedPalletsFromReceipt(itemized, 'split_by_lot');
    expect(split[0].inboundFreight).toBe(30);
    expect(split[1].inboundFreight).toBe(10);
    expect(split[0].purchaseCost).toBe(274);
    expect(split[1].purchaseCost).toBe(376);
  });

  it('normalizes US and ISO receipt dates and materializes persisted pallets with attached doc', () => {
    expect(normalizeReceiptDateToIso('11/5/2026')).toBe('2026-11-05');
    expect(normalizeReceiptDateToIso('2026-11-05')).toBe('2026-11-05');

    const planned = buildPlannedPalletsFromReceipt(JIMENEZ_RECEIPT, 'split_by_lot');
    const doc = {
      id: 'doc-1',
      name: 'receipt.pdf',
      url: 'data:application/pdf;base64,JVBERi0=',
      docType: 'receipt' as const,
      uploadedAt: '2026-12-13T12:00:00Z',
    };
    const pallets = materializePalletsFromPlan(planned, {
      boothNumber: '713-CRA',
      attachedDoc: doc,
      nowTs: 1700000000000,
    });
    expect(pallets).toHaveLength(2);
    expect(pallets[0].boothNumber).toBe('713-CRA');
    expect(pallets[0].invoiceDocuments).toEqual([doc]);
    expect(pallets[1].invoiceDocuments).toEqual([doc]);
    expect(pallets[0].purchaseCost + pallets[1].purchaseCost).toBeCloseTo(664.47, 2);
  });

  it('detects scanned image-only PDFs vs digital text PDFs accurately', () => {
    expect(isLikelyScannedPdfText([''])).toBe(true);
    expect(isLikelyScannedPdfText(['   ', 'Page 1 of 2'])).toBe(true);
    expect(
      isLikelyScannedPdfText([
        'Settlement Jimenez Mr Discount #5 LLC Lot 10 Hammer Price $300.00 Lot 21 Hammer Price $240.00 Total $664.47',
      ])
    ).toBe(false);
  });
});
