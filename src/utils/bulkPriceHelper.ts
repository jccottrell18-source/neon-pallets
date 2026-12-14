import type { PalletItem } from '../types';

export type BulkPriceRule =
  | 'none'
  | 'msrp_pct'
  | 'pct_off_current'
  | 'pct_up_current'
  | 'cost_markup_pct'
  | 'flat_delta';

export interface BulkPriceOptions {
  rule: BulkPriceRule;
  /** Numeric parameter: e.g. 30 for 30% MSRP, 15 for -15% off, 50 for +50% over cost, -5 for -$5 flat. */
  value: number;
  respectCostFloor?: boolean;
  /** Optional per-item manual override price (takes precedence over rule). */
  manualOverride?: number;
}

export interface BulkRepricePreview {
  costBasis: number;
  currentListed: number;
  proposedPrice: number;
  delta: number;
  deltaPct: number;
  estProfit: number;
  estMarginPct: number;
  belowCost: boolean;
  changed: boolean;
}

export interface BulkRepriceTotals {
  itemCount: number;
  unitCount: number;
  changedCount: number;
  belowCostCount: number;
  totalCostBasis: number;
  totalCurrentListed: number;
  totalProposedListed: number;
  totalDelta: number;
  totalEstProfit: number;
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

  let proposed = currentListed;
  const hasManualOverride =
    options.manualOverride !== undefined && Number.isFinite(options.manualOverride);

  if (hasManualOverride) {
    proposed = Math.max(0, roundCents(options.manualOverride!));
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

    if (options.respectCostFloor && options.rule !== 'none' && costBasis > 0 && proposed < costBasis) {
      proposed = costBasis;
    }
    proposed = Math.max(0, roundCents(proposed));
  }

  const delta = roundCents(proposed - currentListed);
  const deltaPct = currentListed > 0 ? Math.round((delta / currentListed) * 100) : 0;
  const estProfit = roundCents(proposed - costBasis);
  const estMarginPct = proposed > 0 ? Math.round((estProfit / proposed) * 100) : 0;
  const belowCost = costBasis > 0 && proposed < costBasis;
  const changed = Math.abs(delta) >= 0.01;

  return {
    costBasis,
    currentListed,
    proposedPrice: proposed,
    delta,
    deltaPct,
    estProfit,
    estMarginPct,
    belowCost,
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
  let totalCostBasis = 0;
  let totalCurrentListed = 0;
  let totalProposedListed = 0;

  for (const item of items) {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const preview = computeBulkRepricePreview(item, {
      rule: options.rule,
      value: options.value,
      respectCostFloor: options.respectCostFloor,
      manualOverride: options.manualOverrides?.[item.id],
    });
    unitCount += qty;
    if (preview.changed) changedCount += 1;
    if (preview.belowCost) belowCostCount += 1;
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
    totalCostBasis,
    totalCurrentListed,
    totalProposedListed,
    totalDelta: roundCents(totalProposedListed - totalCurrentListed),
    totalEstProfit: roundCents(totalProposedListed - totalCostBasis),
  };
}
