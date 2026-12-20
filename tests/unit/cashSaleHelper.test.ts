import { describe, expect, it } from 'vitest';
import type { PalletItem } from '../../src/types';
import { buildDirectCashSalePlan } from '../../src/utils/cashSaleHelper';

function makeActiveItem(overrides: Partial<PalletItem> = {}): PalletItem {
  return {
    id: 'item-jump-1',
    rootId: 'item-jump-1',
    palletId: 'pal-big',
    sku: 'JI-008',
    name: 'DeWalt 1400 Peak Amp Jump Starter',
    description: 'Portable jump starter',
    msrp: 199.99,
    costBasis: 36.5,
    resaleValue: 145,
    soldPrice: null,
    status: 'Active',
    imageUrl: '',
    driveFileId: null,
    dateAdded: '2026-11-15T12:00:00.000Z',
    dateUpdated: '2026-12-01T12:00:00.000Z',
    fleaMarketNotes: '',
    auditNotes: '',
    ebayListing: '',
    facebookListing: '',
    boothNumber: '713-CRA',
    quantity: 2,
    ...overrides,
  };
}

describe('cashSaleHelper', () => {
  it('marks full quantity Sold and creates matching $0-fee Cash Sale ledger entry', () => {
    const plan = buildDirectCashSalePlan({
      item: makeActiveItem({ quantity: 2 }),
      quantity: 2,
      unitCollectedPrice: 145,
      channel: 'Facebook Marketplace / Cash',
      saleDate: '2026-12-13',
      notes: 'Cash pickup',
      nowIso: '2026-12-19T21:50:00.000Z',
    });

    expect(plan.soldQty).toBe(2);
    expect(plan.remainingActiveQty).toBe(0);
    expect(plan.grossRevenueExTax).toBe(290);
    expect(plan.totalCogs).toBe(73);
    expect(plan.estNetProfit).toBe(217);

    // Full quantity sold updates item in place, no split child created
    expect(plan.updatedItems).toHaveLength(1);
    expect(plan.newItems).toHaveLength(0);
    expect(plan.updatedItems[0].status).toBe('Sold');
    expect(plan.updatedItems[0].sku).toBe('JI-008-SOLD');
    expect(plan.updatedItems[0].soldPrice).toBe(145);
    expect(plan.updatedItems[0].dateSold).toBe('2026-12-13T12:00:00.000Z');

    // Ledger entry matches $0-fee Cash Sale format
    expect(plan.ledgerEntry.batchName).toBe('Cash Sale: DeWalt 1400 Peak Amp Jump Starter');
    expect(plan.ledgerEntry.statementMonth).toBe('2026-12');
    expect(plan.ledgerEntry.totalGrossSales).toBe(290);
    expect(plan.ledgerEntry.totalNetPayout).toBe(290);
    expect(plan.ledgerEntry.totalCcFees).toBe(0);
    expect(plan.ledgerEntry.itemSalesCount).toBe(2);
  });

  it('splits partial quantity cleanly and backs out 7% Indiana sales tax when checked', () => {
    const plan = buildDirectCashSalePlan({
      item: makeActiveItem({ quantity: 5, resaleValue: 100, costBasis: 40 }),
      quantity: 1,
      unitCollectedPrice: 100,
      includesSalesTax: true,
      channel: 'Local Cash Pickup',
      saleDate: '2026-12-19',
      nowIso: '2026-12-19T21:50:00.000Z',
    });

    expect(plan.soldQty).toBe(1);
    expect(plan.remainingActiveQty).toBe(4);
    expect(plan.totalCollected).toBe(100);
    expect(plan.grossRevenueExTax).toBe(93.46);
    expect(plan.salesTaxCollected).toBe(6.54);
    expect(plan.unitGrossExTax).toBe(93.46);
    expect(plan.estNetProfit).toBe(53.46);

    // Partial split keeps 4 Active + creates 1 Sold child with ex-tax soldPrice
    expect(plan.updatedItems).toHaveLength(1);
    expect(plan.updatedItems[0].status).toBe('Active');
    expect(plan.updatedItems[0].quantity).toBe(4);

    expect(plan.newItems).toHaveLength(1);
    expect(plan.newItems[0].status).toBe('Sold');
    expect(plan.newItems[0].quantity).toBe(1);
    expect(plan.newItems[0].soldPrice).toBe(93.46);
    expect(plan.ledgerEntry.totalGrossSales).toBe(93.46);
  });
});
