import { describe, expect, it } from 'vitest';
import {
  applyStatusCogsTransition,
  calculateSingleItemWeightedCost,
  calculateWeightedCosts,
  getPalletLandedCost,
  getPalletLandedCostBreakdown,
  isItemUnsalvageableForCogs,
  type ItemWithPrice,
} from '../../src/utils/costCalculator';
import {
  areBoothsExplicitlyDifferent,
  DEFAULT_STORE_LOCATIONS,
  getBoothAliasGroup,
  getMergedStoreLocations,
  normalizeBoothNumber,
  parseBoothKey,
  resolveBoothFromTextWithDisambiguation,
  suggestUniqueBoothKey,
} from '../../src/utils/storeDirectory';
import type { PalletItem } from '../../src/types';

describe('costCalculator: 4-component landed cost & MSRP-weighted COGS', () => {
  it('sums merchandisePrice + buyersPremium + inboundFreight + otherLandedFees', () => {
    const breakdown = getPalletLandedCostBreakdown({
      purchaseCost: 1000,
      merchandisePrice: 1000,
      buyersPremium: 150,
      inboundFreight: 85.5,
      otherLandedFees: 14.5,
    });
    expect(breakdown.totalLandedCost).toBe(1250);
    expect(
      getPalletLandedCost({
        merchandisePrice: 1000,
        buyersPremium: 150,
        inboundFreight: 85.5,
        otherLandedFees: 14.5,
      })
    ).toBe(1250);
  });

  it('allocates COGS by Relative MSRP and gives $0 to Damaged/unsalvageable items', () => {
    const items: ItemWithPrice[] = [
      { id: 'a', msrp: 200, quantity: 2, status: 'Active' },
      { id: 'b', msrp: 200, quantity: 1, status: 'Active' },
      { id: 'd', msrp: 500, quantity: 1, status: 'Damaged' }, // $0 allocable MSRP
      { id: 'u', msrp: 300, quantity: 1, status: 'Active', unsalvageable: true }, // $0 allocable MSRP
    ];

    const weighted = calculateWeightedCosts(items, 600);
    expect(weighted.find((x) => x.id === 'a')?.costBasis).toBe(200);
    expect(weighted.find((x) => x.id === 'b')?.costBasis).toBe(200);
    expect(weighted.find((x) => x.id === 'd')?.costBasis).toBe(0);
    expect(weighted.find((x) => x.id === 'u')?.costBasis).toBe(0);

    // Total allocated cost across sellable units = 200*2 + 200*1 = 600 (100% of lot landed cost)
    const totalAllocated = weighted.reduce(
      (sum, it) => sum + (it.costBasis || 0) * (it.quantity || 1),
      0
    );
    expect(totalAllocated).toBe(600);
  });

  it('falls back to equal split across sellable units when total sellable MSRP is 0', () => {
    const items: ItemWithPrice[] = [
      { id: 'a', msrp: 0, quantity: 2, status: 'Active' },
      { id: 'b', msrp: 0, quantity: 1, status: 'Active' },
      { id: 'd', msrp: 0, quantity: 2, status: 'Damaged' },
    ];
    const weighted = calculateWeightedCosts(items, 300);
    expect(weighted[0].costBasis).toBe(100);
    expect(weighted[1].costBasis).toBe(100);
    expect(weighted[2].costBasis).toBe(0);

    expect(calculateSingleItemWeightedCost(100, [{ msrp: 100, quantity: 1 }], 200, 1)).toBe(100);
  });

  it('restores COGS eligibility when a Damaged item is repaired and marked Active again', () => {
    const damagedMower: ItemWithPrice = {
      id: 'mower-1',
      msrp: 400,
      quantity: 1,
      status: 'Damaged',
      condition: 'Damaged',
      unsalvageable: true,
      costBasis: 0,
    };
    const drill: ItemWithPrice = {
      id: 'drill-1',
      msrp: 400,
      quantity: 1,
      status: 'Active',
      condition: 'New',
      unsalvageable: false,
      costBasis: 400,
    };

    // Before repair: mower gets $0 COGS, drill absorbs 100% ($400)
    const before = calculateWeightedCosts([damagedMower, drill], 400);
    expect(before[0].costBasis).toBe(0);
    expect(before[1].costBasis).toBe(400);

    // After repair: transition Damaged -> Active clears unsalvageable & Damaged condition
    const transitioned = applyStatusCogsTransition(damagedMower, 'Active');
    expect(transitioned.unsalvageable).toBe(false);
    expect(transitioned.condition).toBe('Repaired / Good');

    const repairedMower: ItemWithPrice = {
      ...damagedMower,
      status: 'Active',
      ...transitioned,
    };
    expect(isItemUnsalvageableForCogs(repairedMower)).toBe(false);

    // Recalculated COGS splits $400 evenly ($200 each)
    const after = calculateWeightedCosts([repairedMower, drill], 400);
    expect(after[0].costBasis).toBe(200);
    expect(after[1].costBasis).toBe(200);
  });
});

describe('storeDirectory: strict multi-booth & multi-location isolation', () => {
  it('maps bare 713 ONLY to 713-CRA alias group and NEVER to 713-LAF or 713-NEW', () => {
    expect(normalizeBoothNumber('Booth #713')).toBe('713');
    expect(getBoothAliasGroup('713')).toBe('713-cra');
    expect(getBoothAliasGroup('713-CRA')).toBe('713-cra');
    expect(getBoothAliasGroup('713-LAF')).toBe('713-laf');
    expect(getBoothAliasGroup('713-IND')).toBe('713-ind');

    expect(areBoothsExplicitlyDifferent('713-CRA', '713')).toBe(false);
    expect(areBoothsExplicitlyDifferent('713-LAF', '713')).toBe(true);
    expect(areBoothsExplicitlyDifferent('713-LAF', '713-CRA')).toBe(true);
    expect(areBoothsExplicitlyDifferent('713-IND', '713')).toBe(true);
    expect(areBoothsExplicitlyDifferent('713-IND', '713-CRA')).toBe(true);
    expect(areBoothsExplicitlyDifferent('713-CRA', '713', { allowLegacy713Alias: false })).toBe(true);
  });

  it('auto-discovers custom booths from items/pallets and suggests unique booth keys', () => {
    const customItem = { boothNumber: '713-IND' } as PalletItem;
    const merged = getMergedStoreLocations(DEFAULT_STORE_LOCATIONS, [], [customItem]);
    expect(merged.some((s) => s.boothNumber === '713-CRA')).toBe(true);
    expect(merged.some((s) => s.boothNumber === '713-LAF')).toBe(true);
    expect(merged.some((s) => s.boothNumber === '713-IND')).toBe(true);

    const suggested = suggestUniqueBoothKey('713', "Trader Buck's", 'Indianapolis, IN', merged);
    expect(suggested).toBe('713-IND2');
  });

  it('flags ambiguity when Vendor 713 has no city hint across 2+ stores, and auto-resolves when city hint is present', () => {
    const ambig = resolveBoothFromTextWithDisambiguation(
      'Monthly Booth Rent',
      '2026-12-31_Vendor_713.csv',
      DEFAULT_STORE_LOCATIONS
    );
    expect(ambig.needsDisambiguation).toBe(true);
    expect(ambig.candidateBooths).toEqual(['713-CRA', '713-LAF']);

    const resolvedCra = resolveBoothFromTextWithDisambiguation(
      'Monthly Rent - Crawfordsville',
      '2026-11-30_Vendor_713.csv',
      DEFAULT_STORE_LOCATIONS
    );
    expect(resolvedCra.needsDisambiguation).toBe(false);
    expect(resolvedCra.resolvedBooth).toBe('713-CRA');

    const resolvedLaf = resolveBoothFromTextWithDisambiguation(
      'Monthly Rent - Lafayette',
      '2026-12-31_Vendor_713.csv',
      DEFAULT_STORE_LOCATIONS
    );
    expect(resolvedLaf.needsDisambiguation).toBe(false);
    expect(resolvedLaf.resolvedBooth).toBe('713-LAF');
  });

  it('parses numeric suffix 713-2 for disambiguation and ignores street words like Teal in Item Sale descriptions', () => {
    const parsedNumSuffix = parseBoothKey('713-2');
    expect(parsedNumSuffix.numericBooth).toBe('713');
    expect(parsedNumSuffix.locationCode).toBe('2');

    const storesWithNum2 = [
      ...DEFAULT_STORE_LOCATIONS,
      {
        boothNumber: '713-2',
        storeName: "Trader Buck's — Annex 2",
        address: 'Bloomington, IN',
        notes: '',
        locationCode: '2',
      },
    ];
    const ambigWithNum2 = resolveBoothFromTextWithDisambiguation(
      'Monthly Booth Rent',
      '2026-12-31_Vendor_713.csv',
      storesWithNum2
    );
    expect(ambigWithNum2.needsDisambiguation).toBe(true);
    expect(ambigWithNum2.candidateBooths).toContain('713-2');
    expect(ambigWithNum2.candidateBooths).toContain('713-CRA');

    // "Teal" from "1400 Teal Rd, Lafayette, IN 47905" MUST NOT auto-resolve an Item Sale to 713-LAF!
    const streetWordCsv = `"Date","Type","Description","Qty","Transaction Amount","CC","Cons","Comm","Net"
"2026-12-01 05:00:00","Rent","Monthly Booth Rent","0","$-155.00","$0.00","$0.00","$0.00","$-155.00"
"2026-12-05 14:00:00","Item Sale","Teal Ceramic Tool Tote","1","$25.00","$0.00","$-1.63","$0.00","$23.37"`;
    const streetWordRes = resolveBoothFromTextWithDisambiguation(
      streetWordCsv,
      '2026-12-31_Vendor_713.csv',
      DEFAULT_STORE_LOCATIONS
    );
    expect(streetWordRes.needsDisambiguation).toBe(true);
    expect(streetWordRes.resolvedBooth).toBe('');
  });
});
