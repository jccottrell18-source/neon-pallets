import type { PalletItem } from '../types';

export type MultiFilterSelection = 'all' | string[];

export const UNASSIGNED_BOOTH_FILTER_KEY = '__UNASSIGNED__';

export function isFilterKeySelected(
  selection: MultiFilterSelection,
  key: string
): boolean {
  return selection === 'all' || selection.includes(key);
}

export function getSelectedFilterKeys(
  selection: MultiFilterSelection,
  allKeys: string[]
): string[] {
  if (selection === 'all') return [...allKeys];
  const valid = new Set(allKeys);
  return selection.filter((k) => valid.has(k));
}

/**
 * Toggles a single booth or pallet key in a multi-select filter:
 * - From `'all'`, clicking a key deselects ONLY that key (leaving all other keys selected).
 * - From an explicit list, clicking a selected key removes it; clicking an unselected key adds it.
 * - Normalizes back to `'all'` once every key in `allKeys` is selected.
 */
export function toggleMultiFilterKey(
  selection: MultiFilterSelection,
  key: string,
  allKeys: string[]
): MultiFilterSelection {
  if (allKeys.length === 0) return 'all';
  const current = selection === 'all' ? [...allKeys] : getSelectedFilterKeys(selection, allKeys);
  const exists = current.includes(key);
  const next = exists ? current.filter((k) => k !== key) : [...current, key];
  if (next.length === allKeys.length && allKeys.every((k) => next.includes(k))) {
    return 'all';
  }
  return next;
}

/**
 * Matches an item's booth against a multi-select booth filter (`'all'` or list of booth keys
 * plus optional `UNASSIGNED_BOOTH_FILTER_KEY`).
 */
export function matchesMultiBoothFilter(
  itemBooth: string | undefined | null,
  selection: MultiFilterSelection,
  normalizeBoothFn: (val?: string | null) => string,
  inBoothScopeFn: (
    itemBooth: string | undefined | null,
    targetBooth: string | undefined | null
  ) => boolean
): boolean {
  if (selection === 'all') return true;
  if (selection.length === 0) return false;
  const norm = normalizeBoothFn(itemBooth);
  if (!norm) {
    return selection.includes(UNASSIGNED_BOOTH_FILTER_KEY);
  }
  return selection.some(
    (key) => key !== UNASSIGNED_BOOTH_FILTER_KEY && inBoothScopeFn(itemBooth, key)
  );
}

/**
 * Matches an item's palletId against a multi-select pallet filter.
 */
export function matchesMultiPalletFilter(
  itemPalletId: string | undefined | null,
  selection: MultiFilterSelection
): boolean {
  if (selection === 'all') return true;
  if (selection.length === 0) return false;
  return Boolean(itemPalletId && selection.includes(itemPalletId));
}

/**
 * Keeps item checkbox selections intuitive when toggling booths/pallets during Bulk Edit:
 * - Prunes items that left the filtered view.
 * - Preserves manual per-item unchecks on items that stayed in view.
 * - Auto-selects newly revealed items when `autoSelectNewlyShown` is true and the user
 *   hadn't explicitly cleared all selections while items were visible.
 */
export function reconcileSelectionAfterFilterChange(
  prevSelectedIds: string[],
  prevFilteredIds: string[],
  nextFilteredIds: string[],
  autoSelectNewlyShown: boolean
): string[] {
  const prevFilteredSet = new Set(prevFilteredIds);
  const nextFilteredSet = new Set(nextFilteredIds);
  const keptSet = new Set(prevSelectedIds.filter((id) => nextFilteredSet.has(id)));

  const shouldAddNewlyShown =
    autoSelectNewlyShown && (prevSelectedIds.length > 0 || prevFilteredIds.length === 0);

  if (shouldAddNewlyShown) {
    for (const id of nextFilteredIds) {
      if (!prevFilteredSet.has(id)) {
        keptSet.add(id);
      }
    }
  }

  return nextFilteredIds.filter((id) => keptSet.has(id));
}

export type BulkPriceRule =
  | 'none'
  | 'msrp_pct'
  | 'pct_off_current'
  | 'pct_up_current'
  | 'cost_markup_pct'
  | 'flat_delta';

export const DEFAULT_PROFIT_FLOOR_MULTIPLIER = 2; // Cost + 100% profit (2x cost basis)

export interface BulkPriceOptions {
  rule: BulkPriceRule;
  /** Numeric parameter: e.g. 30 for 30% MSRP, 15 for -15% off, 50 for +50% over cost, -5 for -$5 flat. */
  value: number;
  respectCostFloor?: boolean;
  /** Floor multiplier when respectCostFloor is true (default 1 for backwards compat, 2 for Cost + 100% profit). */
  costFloorMultiplier?: number;
  /** When true alongside respectCostFloor, even manual per-row overrides are clamped to the floor. */
  enforceFloorOnManual?: boolean;
  /** Optional per-item manual override price (takes precedence over rule). */
  manualOverride?: number;
}

export interface BulkRepricePreview {
  costBasis: number;
  floorPrice: number;
  currentListed: number;
  proposedPrice: number;
  delta: number;
  deltaPct: number;
  estProfit: number;
  estMarginPct: number;
  belowCost: boolean;
  belowFloor: boolean;
  floorClamped: boolean;
  isManualOverride: boolean;
  changed: boolean;
}

export interface BulkRepriceTotals {
  itemCount: number;
  unitCount: number;
  changedCount: number;
  belowCostCount: number;
  belowFloorCount: number;
  floorClampedCount: number;
  manualOverrideCount: number;
  totalCostBasis: number;
  totalCurrentListed: number;
  totalProposedListed: number;
  totalDelta: number;
  totalEstProfit: number;
}

/**
 * Computes the hard profit floor for an item: costBasis * multiplier (default 2x = Cost + 100% profit).
 * Returns 0 if costBasis <= 0.
 */
export function getCostProfitFloor(
  costBasis: number,
  multiplier = DEFAULT_PROFIT_FLOOR_MULTIPLIER
): number {
  const c = Math.max(0, roundCents(Number(costBasis) || 0));
  const m = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : DEFAULT_PROFIT_FLOOR_MULTIPLIER;
  if (c <= 0) return 0;
  return roundCents(c * m);
}

function roundCents(n: number): number {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

/**
 * Computes live Cost Basis (paid per unit) vs. Current Listed vs. Proposed Repriced Ask
 * and estimated profit margin for a single item.
 */
export function computeBulkRepricePreview(
  item: Pick<PalletItem, 'msrp' | 'resaleValue' | 'costBasis'>,
  options: BulkPriceOptions
): BulkRepricePreview {
  const costBasis = Math.max(0, roundCents(Number(item.costBasis) || 0));
  const currentListed = Math.max(0, roundCents(Number(item.resaleValue) || 0));
  const msrp = Math.max(0, roundCents(Number(item.msrp) || 0));
  const val = Number.isFinite(options.value) ? options.value : 0;
  const floorMultiplier =
    options.costFloorMultiplier !== undefined &&
    Number.isFinite(options.costFloorMultiplier) &&
    options.costFloorMultiplier > 0
      ? options.costFloorMultiplier
      : 1;
  const floorPrice = costBasis > 0 ? roundCents(costBasis * floorMultiplier) : 0;

  let proposed = currentListed;
  let floorClamped = false;
  const hasManualOverride =
    options.manualOverride !== undefined && Number.isFinite(options.manualOverride);

  if (hasManualOverride) {
    proposed = Math.max(0, roundCents(options.manualOverride!));
    if (options.respectCostFloor && options.enforceFloorOnManual && floorPrice > 0 && proposed < floorPrice) {
      proposed = floorPrice;
      floorClamped = true;
    }
  } else {
    switch (options.rule) {
      case 'msrp_pct': {
        const pct = Math.max(0, Math.min(500, val));
        proposed = msrp > 0 ? msrp * (pct / 100) : currentListed;
        break;
      }
      case 'pct_off_current': {
        const pct = Math.max(0, Math.min(100, val));
        proposed = currentListed * (1 - pct / 100);
        break;
      }
      case 'pct_up_current': {
        const pct = Math.max(0, Math.min(500, val));
        proposed = currentListed * (1 + pct / 100);
        break;
      }
      case 'cost_markup_pct': {
        const pct = Math.max(0, Math.min(1000, val));
        proposed = costBasis > 0 ? costBasis * (1 + pct / 100) : currentListed;
        break;
      }
      case 'flat_delta': {
        proposed = currentListed + val;
        break;
      }
      case 'none':
      default:
        proposed = currentListed;
        break;
    }

    if (options.respectCostFloor && options.rule !== 'none' && floorPrice > 0 && proposed < floorPrice) {
      proposed = floorPrice;
      floorClamped = true;
    }
    proposed = Math.max(0, roundCents(proposed));
  }

  const delta = roundCents(proposed - currentListed);
  const deltaPct = currentListed > 0 ? Math.round((delta / currentListed) * 100) : 0;
  const estProfit = roundCents(proposed - costBasis);
  const estMarginPct = proposed > 0 ? Math.round((estProfit / proposed) * 100) : 0;
  const belowCost = costBasis > 0 && proposed < costBasis;
  const belowFloor = floorPrice > 0 && proposed + 0.001 < floorPrice;
  const changed = Math.abs(delta) >= 0.01;

  return {
    costBasis,
    floorPrice,
    currentListed,
    proposedPrice: proposed,
    delta,
    deltaPct,
    estProfit,
    estMarginPct,
    belowCost,
    belowFloor,
    floorClamped,
    isManualOverride: hasManualOverride,
    changed,
  };
}

/**
 * Aggregates cost basis, current listed value, proposed repriced value, and estimated profit
 * across all selected items (quantity-weighted).
 */
export function summarizeBulkRepriceSelection(
  items: Array<Pick<PalletItem, 'id' | 'msrp' | 'resaleValue' | 'costBasis' | 'quantity'>>,
  options: Omit<BulkPriceOptions, 'manualOverride'> & {
    manualOverrides?: Record<string, number>;
  }
): BulkRepriceTotals {
  let unitCount = 0;
  let changedCount = 0;
  let belowCostCount = 0;
  let belowFloorCount = 0;
  let floorClampedCount = 0;
  let manualOverrideCount = 0;
  let totalCostBasis = 0;
  let totalCurrentListed = 0;
  let totalProposedListed = 0;

  for (const item of items) {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const preview = computeBulkRepricePreview(item, {
      rule: options.rule,
      value: options.value,
      respectCostFloor: options.respectCostFloor,
      costFloorMultiplier: options.costFloorMultiplier,
      enforceFloorOnManual: options.enforceFloorOnManual,
      manualOverride: options.manualOverrides?.[item.id],
    });
    unitCount += qty;
    if (preview.changed) changedCount += 1;
    if (preview.belowCost) belowCostCount += 1;
    if (preview.belowFloor) belowFloorCount += 1;
    if (preview.floorClamped) floorClampedCount += 1;
    if (preview.isManualOverride) manualOverrideCount += 1;
    totalCostBasis += preview.costBasis * qty;
    totalCurrentListed += preview.currentListed * qty;
    totalProposedListed += preview.proposedPrice * qty;
  }

  totalCostBasis = roundCents(totalCostBasis);
  totalCurrentListed = roundCents(totalCurrentListed);
  totalProposedListed = roundCents(totalProposedListed);

  return {
    itemCount: items.length,
    unitCount,
    changedCount,
    belowCostCount,
    belowFloorCount,
    floorClampedCount,
    manualOverrideCount,
    totalCostBasis,
    totalCurrentListed,
    totalProposedListed,
    totalDelta: roundCents(totalProposedListed - totalCurrentListed),
    totalEstProfit: roundCents(totalProposedListed - totalCostBasis),
  };
}
