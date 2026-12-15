import { describe, it, expect } from 'vitest';
import {
  computeBulkRepricePreview,
  DEFAULT_PROFIT_FLOOR_MULTIPLIER,
  getCostProfitFloor,
  getSelectedFilterKeys,
  isFilterKeySelected,
  matchesMultiBoothFilter,
  matchesMultiPalletFilter,
  reconcileSelectionAfterFilterChange,
  summarizeBulkRepriceSelection,
  toggleMultiFilterKey,
  UNASSIGNED_BOOTH_FILTER_KEY,
} from '../../src/utils/bulkPriceHelper';
import {
  getInitialNumericFocusDraft,
  parseNumericInputText,
} from '../../src/components/layout/NumericInput';
import { isItemInBoothScope, normalizeBoothNumber } from '../../src/utils/storeDirectory';

describe('bulkPriceHelper', () => {
  it('computes 30% MSRP reprice preview with live cost basis, delta, and profit', () => {
    const preview = computeBulkRepricePreview(
      { msrp: 149.0, resaleValue: 99.0, costBasis: 28.5 },
      { rule: 'msrp_pct', value: 30 }
    );

    expect(preview.costBasis).toBe(28.5);
    expect(preview.currentListed).toBe(99);
    expect(preview.proposedPrice).toBe(44.7);
    expect(preview.delta).toBe(-54.3);
    expect(preview.deltaPct).toBe(-55);
    expect(preview.estProfit).toBe(16.2);
    expect(preview.estMarginPct).toBe(36);
    expect(preview.belowCost).toBe(false);
    expect(preview.changed).toBe(true);
  });

  it('respects cost floor when enabled and flags below-cost when disabled', () => {
    const item = { msrp: 100, resaleValue: 60, costBasis: 45 };

    const floored = computeBulkRepricePreview(item, {
      rule: 'msrp_pct',
      value: 30,
      respectCostFloor: true,
    });
    expect(floored.proposedPrice).toBe(45);
    expect(floored.estProfit).toBe(0);
    expect(floored.belowCost).toBe(false);

    const unfloored = computeBulkRepricePreview(item, {
      rule: 'msrp_pct',
      value: 30,
      respectCostFloor: false,
    });
    expect(unfloored.proposedPrice).toBe(30);
    expect(unfloored.estProfit).toBe(-15);
    expect(unfloored.belowCost).toBe(true);
  });

  it('supports pct_off_current, pct_up_current, cost_markup_pct, flat_delta, and none rules', () => {
    const base = { msrp: 200, resaleValue: 100, costBasis: 40 };

    expect(
      computeBulkRepricePreview(base, { rule: 'pct_off_current', value: 25 }).proposedPrice
    ).toBe(75);
    expect(
      computeBulkRepricePreview(base, { rule: 'pct_up_current', value: 10 }).proposedPrice
    ).toBe(110);
    expect(
      computeBulkRepricePreview(base, { rule: 'cost_markup_pct', value: 100 }).proposedPrice
    ).toBe(80);
    expect(
      computeBulkRepricePreview(base, { rule: 'flat_delta', value: -12.5 }).proposedPrice
    ).toBe(87.5);

    const unchanged = computeBulkRepricePreview(base, { rule: 'none', value: 50 });
    expect(unchanged.proposedPrice).toBe(100);
    expect(unchanged.delta).toBe(0);
    expect(unchanged.changed).toBe(false);
  });

  it('gives per-item manual override precedence over rule and cost floor', () => {
    const preview = computeBulkRepricePreview(
      { msrp: 200, resaleValue: 120, costBasis: 50 },
      {
        rule: 'msrp_pct',
        value: 50,
        respectCostFloor: true,
        manualOverride: 42.25,
      }
    );

    expect(preview.proposedPrice).toBe(42.25);
    expect(preview.delta).toBe(-77.75);
    expect(preview.estProfit).toBe(-7.75);
    expect(preview.belowCost).toBe(true);
    expect(preview.changed).toBe(true);
  });

  it('falls back to current listed price when MSRP or costBasis is zero', () => {
    const noMsrp = computeBulkRepricePreview(
      { msrp: 0, resaleValue: 55, costBasis: 20 },
      { rule: 'msrp_pct', value: 30 }
    );
    expect(noMsrp.proposedPrice).toBe(55);
    expect(noMsrp.changed).toBe(false);

    const noCost = computeBulkRepricePreview(
      { msrp: 100, resaleValue: 55, costBasis: 0 },
      { rule: 'cost_markup_pct', value: 100 }
    );
    expect(noCost.proposedPrice).toBe(55);
    expect(noCost.belowCost).toBe(false);
  });

  it('aggregates quantity-weighted selection totals accurately with overrides', () => {
    const items = [
      { id: 'a', msrp: 149, resaleValue: 99, costBasis: 25, quantity: 9 },
      { id: 'b', msrp: 400, resaleValue: 250, costBasis: 130, quantity: 1 },
      { id: 'c', msrp: 0, resaleValue: 30, costBasis: 10, quantity: 2 },
    ];

    const totals = summarizeBulkRepriceSelection(items, {
      rule: 'msrp_pct',
      value: 30,
      respectCostFloor: false,
      manualOverrides: { c: 25 },
    });

    // Item a: qty 9, cost 25*9=225, current 99*9=891, proposed 44.70*9=402.30 (changed, profit +177.30)
    // Item b: qty 1, cost 130, current 250, proposed 120 (changed, belowCost, profit -10)
    // Item c: qty 2, cost 10*2=20, current 30*2=60, proposed 25*2=50 (manual override, changed, profit +30)
    expect(totals.itemCount).toBe(3);
    expect(totals.unitCount).toBe(12);
    expect(totals.changedCount).toBe(3);
    expect(totals.belowCostCount).toBe(1);
    expect(totals.totalCostBasis).toBe(375);
    expect(totals.totalCurrentListed).toBe(1201);
    expect(totals.totalProposedListed).toBe(572.3);
    expect(totals.totalDelta).toBe(-628.7);
    expect(totals.totalEstProfit).toBe(197.3);
  });

  it('toggles subsets of pallets and booths cleanly from all, partial, and empty states', () => {
    const allPallets = ['p1', 'p2', 'p3', 'p4', 'p5'];

    // Deselecting 1 of 5 pallets from 'all' leaves the other 4 selected
    const minusP3 = toggleMultiFilterKey('all', 'p3', allPallets);
    expect(minusP3).toEqual(['p1', 'p2', 'p4', 'p5']);
    expect(isFilterKeySelected(minusP3, 'p3')).toBe(false);
    expect(isFilterKeySelected(minusP3, 'p1')).toBe(true);

    // Re-selecting the last unchecked pallet normalizes back to 'all'
    expect(toggleMultiFilterKey(minusP3, 'p3', allPallets)).toBe('all');

    // Selecting 2 of 5 pallets after Clear ([]) selects only those 2
    const pick1 = toggleMultiFilterKey([], 'p2', allPallets);
    const pick2 = toggleMultiFilterKey(pick1, 'p5', allPallets);
    expect(pick2).toEqual(['p2', 'p5']);
    expect(getSelectedFilterKeys(pick2, allPallets)).toEqual(['p2', 'p5']);
    expect(matchesMultiPalletFilter('p2', pick2)).toBe(true);
    expect(matchesMultiPalletFilter('p5', pick2)).toBe(true);
    expect(matchesMultiPalletFilter('p1', pick2)).toBe(false);
    expect(matchesMultiPalletFilter('p2', [])).toBe(false);
  });

  it('matches multi-booth subsets including Crawfordsville alias and Unassigned Backstock', () => {
    const subset = ['713-CRA', UNASSIGNED_BOOTH_FILTER_KEY];
    expect(
      matchesMultiBoothFilter('713-CRA', subset, normalizeBoothNumber, isItemInBoothScope)
    ).toBe(true);
    expect(
      matchesMultiBoothFilter('713', subset, normalizeBoothNumber, isItemInBoothScope)
    ).toBe(true);
    expect(
      matchesMultiBoothFilter('', subset, normalizeBoothNumber, isItemInBoothScope)
    ).toBe(true);
    expect(
      matchesMultiBoothFilter('713-LAF', subset, normalizeBoothNumber, isItemInBoothScope)
    ).toBe(false);
    expect(
      matchesMultiBoothFilter('713-LAF', [], normalizeBoothNumber, isItemInBoothScope)
    ).toBe(false);
    expect(
      matchesMultiBoothFilter('713-LAF', 'all', normalizeBoothNumber, isItemInBoothScope)
    ).toBe(true);
  });

  it('reconciles item selections cleanly when toggling pallets/booths in Bulk Edit mode', () => {
    // User cleared pallets -> 0 filtered -> then checks Pallet 1 => Pallet 1 items auto-select
    expect(reconcileSelectionAfterFilterChange([], [], ['a1', 'a2'], true)).toEqual(['a1', 'a2']);

    // User manually unchecked a2 in Pallet 1, then checks Pallet 2 => keeps a2 unchecked, auto-selects b1/b2
    expect(
      reconcileSelectionAfterFilterChange(['a1'], ['a1', 'a2'], ['a1', 'a2', 'b1', 'b2'], true)
    ).toEqual(['a1', 'b1', 'b2']);

    // User unchecks Pallet 2 => prunes b1/b2 cleanly
    expect(
      reconcileSelectionAfterFilterChange(['a1', 'b1', 'b2'], ['a1', 'a2', 'b1', 'b2'], ['a1', 'a2'], true)
    ).toEqual(['a1']);

    // User explicitly deselected all items while items were visible => toggling another pallet keeps 0 selected
    expect(
      reconcileSelectionAfterFilterChange([], ['a1', 'a2'], ['a1', 'a2', 'b1'], true)
    ).toEqual([]);
  });

  it('enforces the Hard 2x Cost (+100% Profit) Floor across bulk rules and manual overrides', () => {
    expect(DEFAULT_PROFIT_FLOOR_MULTIPLIER).toBe(2);
    expect(getCostProfitFloor(25)).toBe(50);
    expect(getCostProfitFloor(0)).toBe(0);

    // Item with $26 cost basis (2x floor = $52), $100 MSRP -> 30% MSRP ($30) gets clamped to $52
    const clampedRule = computeBulkRepricePreview(
      { msrp: 100, resaleValue: 70, costBasis: 26 },
      {
        rule: 'msrp_pct',
        value: 30,
        respectCostFloor: true,
        costFloorMultiplier: 2,
      }
    );
    expect(clampedRule.floorPrice).toBe(52);
    expect(clampedRule.proposedPrice).toBe(52);
    expect(clampedRule.floorClamped).toBe(true);
    expect(clampedRule.belowFloor).toBe(false);
    expect(clampedRule.estProfit).toBe(26);

    // Manual override below 2x floor is clamped when enforceFloorOnManual is true
    const clampedManual = computeBulkRepricePreview(
      { msrp: 100, resaleValue: 70, costBasis: 26 },
      {
        rule: 'none',
        value: 0,
        respectCostFloor: true,
        costFloorMultiplier: 2,
        enforceFloorOnManual: true,
        manualOverride: 40,
      }
    );
    expect(clampedManual.proposedPrice).toBe(52);
    expect(clampedManual.floorClamped).toBe(true);

    // Low-cost item ($6.60 cost -> 2x floor = $13.20) at 30% MSRP ($30) passes cleanly without clamping
    const lowCost = computeBulkRepricePreview(
      { msrp: 100, resaleValue: 60, costBasis: 6.6 },
      {
        rule: 'msrp_pct',
        value: 30,
        respectCostFloor: true,
        costFloorMultiplier: 2,
      }
    );
    expect(lowCost.proposedPrice).toBe(30);
    expect(lowCost.floorClamped).toBe(false);
    expect(lowCost.isManualOverride).toBe(false);
    expect(lowCost.estProfit).toBe(23.4);
  });

  it('keeps manual inline overrides sticky alongside 30% MSRP rule with 2x floor warning metadata', () => {
    const items = [
      { id: 'rule-clamped', msrp: 100, resaleValue: 70, costBasis: 26, quantity: 1 },
      { id: 'manual-above', msrp: 200, resaleValue: 120, costBasis: 25, quantity: 1 },
      { id: 'manual-below', msrp: 200, resaleValue: 120, costBasis: 40, quantity: 1 },
    ];

    // Rule-priced item below 2x floor ($30 < $52) still clamps to $52
    const rulePreview = computeBulkRepricePreview(items[0], {
      rule: 'msrp_pct',
      value: 30,
      respectCostFloor: true,
      costFloorMultiplier: 2,
      enforceFloorOnManual: false,
    });
    expect(rulePreview.proposedPrice).toBe(52);
    expect(rulePreview.floorClamped).toBe(true);
    expect(rulePreview.isManualOverride).toBe(false);

    // Manual override above 2x floor ($75 >= $50) sticks cleanly
    const manualAbove = computeBulkRepricePreview(items[1], {
      rule: 'msrp_pct',
      value: 30,
      respectCostFloor: true,
      costFloorMultiplier: 2,
      enforceFloorOnManual: false,
      manualOverride: 75,
    });
    expect(manualAbove.proposedPrice).toBe(75);
    expect(manualAbove.isManualOverride).toBe(true);
    expect(manualAbove.floorClamped).toBe(false);
    expect(manualAbove.belowFloor).toBe(false);

    // Manual override below 2x floor ($55 < $80) sticks instead of silently snapping back,
    // while flagging belowFloor so the UI warns and asks explicit confirmation on Apply.
    const manualBelow = computeBulkRepricePreview(items[2], {
      rule: 'msrp_pct',
      value: 30,
      respectCostFloor: true,
      costFloorMultiplier: 2,
      enforceFloorOnManual: false,
      manualOverride: 55,
    });
    expect(manualBelow.proposedPrice).toBe(55);
    expect(manualBelow.isManualOverride).toBe(true);
    expect(manualBelow.floorClamped).toBe(false);
    expect(manualBelow.belowFloor).toBe(true);
    expect(manualBelow.floorPrice).toBe(80);

    const totals = summarizeBulkRepriceSelection(items, {
      rule: 'msrp_pct',
      value: 30,
      respectCostFloor: true,
      costFloorMultiplier: 2,
      enforceFloorOnManual: false,
      manualOverrides: {
        'manual-above': 75,
        'manual-below': 55,
      },
    });
    expect(totals.manualOverrideCount).toBe(2);
    expect(totals.floorClampedCount).toBe(1);
    expect(totals.belowFloorCount).toBe(1);
    expect(totals.totalProposedListed).toBe(182); // 52 + 75 + 55
  });

  it('clears leading zero on focus and parses numeric drafts without sticky-zero bounce', () => {
    expect(getInitialNumericFocusDraft(0)).toBe('');
    expect(getInitialNumericFocusDraft(44.7)).toBe('44.7');

    expect(parseNumericInputText('')).toEqual({ cleanedText: '', parsedValue: null });
    expect(parseNumericInputText('.')).toEqual({ cleanedText: '.', parsedValue: null });
    expect(parseNumericInputText('25.50')).toEqual({ cleanedText: '25.50', parsedValue: 25.5 });
    expect(parseNumericInputText('12a.3.4')).toEqual({ cleanedText: '12.34', parsedValue: 12.34 });
  });
});
