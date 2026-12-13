/**
 * Utility functions for 4-component Landed Cost & Relative MSRP-weighted COGS allocation.
 *
 * Tax & Schedule C Rule (Part III — COGS):
 * - Total Lot Landed Cost = Merchandise Price + Buyer's Premium / Fees + Inbound Freight / Delivery + Other Landed Fees.
 * - Each sellable item receives a proportional share of Total Lot Landed Cost based on Relative MSRP Weight:
 *     Allocable Unit MSRP = $0 if item is Damaged or marked Unsalvageable (original MSRP stays preserved for reference)
 *     Total Sellable Lot MSRP = sum(Allocable Unit MSRP * Quantity)
 *     Unit Cost Basis = Total Lot Landed Cost * (Allocable Unit MSRP / Total Sellable Lot MSRP)
 * - Unsalvageable / Broken items receive $0.00 COGS weight so 100% of the pallet's landed cost
 *   automatically spreads across the sellable tools in that lot.
 */

export interface ItemWithPrice {
  id?: string;
  msrp?: number;
  quantity?: number;
  costBasis?: number;
  status?: string;
  condition?: string;
  unsalvageable?: boolean;
}

export interface PalletWithLandedCost {
  purchaseCost?: number;
  merchandisePrice?: number;
  buyersPremium?: number;
  inboundFreight?: number;
  otherLandedFees?: number;
}

export function getPalletLandedCostBreakdown(
  pallet: PalletWithLandedCost | null | undefined
): {
  merchandisePrice: number;
  buyersPremium: number;
  inboundFreight: number;
  otherLandedFees: number;
  totalLandedCost: number;
  hasExplicitBreakdown: boolean;
} {
  if (!pallet) {
    return {
      merchandisePrice: 0,
      buyersPremium: 0,
      inboundFreight: 0,
      otherLandedFees: 0,
      totalLandedCost: 0,
      hasExplicitBreakdown: false,
    };
  }

  const fallbackPurchase = Math.max(0, Number(pallet.purchaseCost) || 0);

  const hasExplicitBreakdown =
    (pallet.merchandisePrice !== undefined && pallet.merchandisePrice !== null) ||
    (pallet.buyersPremium !== undefined && pallet.buyersPremium !== null) ||
    (pallet.inboundFreight !== undefined && pallet.inboundFreight !== null) ||
    (pallet.otherLandedFees !== undefined && pallet.otherLandedFees !== null);

  if (hasExplicitBreakdown) {
    const hasMerchandisePrice =
      pallet.merchandisePrice !== undefined && pallet.merchandisePrice !== null;
    const merchandisePrice = hasMerchandisePrice
      ? Math.max(0, Number(pallet.merchandisePrice) || 0)
      : fallbackPurchase;
    const buyersPremium = Math.max(0, Number(pallet.buyersPremium) || 0);
    const inboundFreight = Math.max(0, Number(pallet.inboundFreight) || 0);
    const otherLandedFees = Math.max(0, Number(pallet.otherLandedFees) || 0);
    const sum = Number(
      (merchandisePrice + buyersPremium + inboundFreight + otherLandedFees).toFixed(2)
    );
    return {
      merchandisePrice,
      buyersPremium,
      inboundFreight,
      otherLandedFees,
      totalLandedCost: sum > 0 || fallbackPurchase === 0 ? sum : fallbackPurchase,
      hasExplicitBreakdown: true,
    };
  }

  return {
    merchandisePrice: fallbackPurchase,
    buyersPremium: 0,
    inboundFreight: 0,
    otherLandedFees: 0,
    totalLandedCost: fallbackPurchase,
    hasExplicitBreakdown: false,
  };
}

export function getPalletLandedCost(pallet: PalletWithLandedCost | null | undefined): number {
  return getPalletLandedCostBreakdown(pallet).totalLandedCost;
}

const UNSALVAGEABLE_CONDITION_RE =
  /^(damaged|broken|unsalvageable|salvage|defective|parts\s*only|scrap)$/i;

export function isUnsalvageableCondition(condition?: string | null): boolean {
  return UNSALVAGEABLE_CONDITION_RE.test(String(condition || '').trim());
}

export function isItemUnsalvageableForCogs(item: ItemWithPrice | null | undefined): boolean {
  if (!item) return false;
  if (item.unsalvageable === true) return true;
  if (item.status === 'Damaged') return true;
  if (isUnsalvageableCondition(item.condition)) return true;
  return false;
}

/**
 * Synchronizes `condition` and `unsalvageable` flags whenever an item's status changes
 * to or from `'Damaged'`.
 * - Marking an item `'Damaged'` sets `unsalvageable: true` and `condition: 'Damaged'` ($0 COGS).
 * - Moving a previously Damaged item back to `'Active'` / `'Sold'` (e.g. after repair) clears
 *   `unsalvageable: false` and converts `'Damaged'` condition to `'Repaired / Good'` so
 *   weighted COGS immediately restores its proportional share of pallet landed cost.
 */
export function applyStatusCogsTransition<T extends ItemWithPrice>(
  prevItem: T,
  nextStatus: string,
  overrides?: { condition?: string; unsalvageable?: boolean }
): { condition: string; unsalvageable: boolean } {
  const baseCondition = String(overrides?.condition ?? prevItem.condition ?? 'New').trim() || 'New';

  if (nextStatus === 'Damaged') {
    return {
      condition: 'Damaged',
      unsalvageable: true,
    };
  }

  const wasDamagedOrUnsalvageable =
    prevItem.status === 'Damaged' ||
    prevItem.unsalvageable === true ||
    isUnsalvageableCondition(prevItem.condition);

  if (wasDamagedOrUnsalvageable && nextStatus !== 'Damaged') {
    const cleanedCondition = isUnsalvageableCondition(baseCondition)
      ? 'Repaired / Good'
      : baseCondition;
    return {
      condition: cleanedCondition,
      unsalvageable: overrides?.unsalvageable === true && prevItem.status !== 'Damaged' ? true : false,
    };
  }

  return {
    condition: baseCondition,
    unsalvageable: Boolean(overrides?.unsalvageable ?? prevItem.unsalvageable),
  };
}

export function getAllocableUnitMsrp(
  item: ItemWithPrice,
  zeroWeightDamaged = true
): number {
  if (zeroWeightDamaged && isItemUnsalvageableForCogs(item)) {
    return 0;
  }
  return Math.max(0, Number(item.msrp) || 0);
}

export function calculateWeightedCosts<T extends ItemWithPrice>(
  items: T[],
  palletPurchaseCost: number,
  options?: { zeroWeightDamaged?: boolean }
): T[] {
  if (!items || items.length === 0) return [];
  const safeCost = Math.max(0, Number(palletPurchaseCost) || 0);
  const zeroWeightDamaged = options?.zeroWeightDamaged !== false;

  if (safeCost <= 0) {
    return items.map((item) => ({ ...item, costBasis: 0 }));
  }

  const totalAllocableMsrp = items.reduce((sum, item) => {
    const unitMsrp = getAllocableUnitMsrp(item, zeroWeightDamaged);
    const qty = Math.max(1, Number(item.quantity) || 1);
    return sum + unitMsrp * qty;
  }, 0);

  if (totalAllocableMsrp > 0) {
    return items.map((item) => {
      const unitMsrp = getAllocableUnitMsrp(item, zeroWeightDamaged);
      const unitCost =
        unitMsrp > 0 ? Number(((unitMsrp / totalAllocableMsrp) * safeCost).toFixed(2)) : 0;

      return {
        ...item,
        costBasis: unitCost,
      };
    });
  }

  const sellableUnits = items.reduce((sum, item) => {
    if (zeroWeightDamaged && isItemUnsalvageableForCogs(item)) return sum;
    return sum + Math.max(1, Number(item.quantity) || 1);
  }, 0);

  if (sellableUnits > 0) {
    const equalUnitCost = Number((safeCost / sellableUnits).toFixed(2));
    return items.map((item) => ({
      ...item,
      costBasis: zeroWeightDamaged && isItemUnsalvageableForCogs(item) ? 0 : equalUnitCost,
    }));
  }

  const totalQty = items.reduce(
    (sum, item) => sum + Math.max(1, Number(item.quantity) || 1),
    0
  );
  const equalUnitCost = totalQty > 0 ? Number((safeCost / totalQty).toFixed(2)) : 0;

  return items.map((item) => ({
    ...item,
    costBasis: equalUnitCost,
  }));
}

export function calculateSingleItemWeightedCost(
  newItemMsrp: number,
  existingItems: ItemWithPrice[],
  palletPurchaseCost: number,
  newItemQty = 1,
  options?: { zeroWeightDamaged?: boolean; newItemUnsalvageable?: boolean }
): number {
  const safeCost = Math.max(0, Number(palletPurchaseCost) || 0);
  const zeroWeightDamaged = options?.zeroWeightDamaged !== false;
  if (safeCost <= 0) return 0;
  if (zeroWeightDamaged && options?.newItemUnsalvageable) return 0;

  const validMsrp = Math.max(0, Number(newItemMsrp) || 0);
  const validNewQty = Math.max(1, Number(newItemQty) || 1);

  const existingTotalMsrp = existingItems.reduce((sum, item) => {
    const unitMsrp = getAllocableUnitMsrp(item, zeroWeightDamaged);
    const qty = Math.max(1, Number(item.quantity) || 1);
    return sum + unitMsrp * qty;
  }, 0);

  const totalMsrp = existingTotalMsrp + validMsrp * validNewQty;

  if (totalMsrp > 0) {
    return validMsrp > 0 ? Number(((validMsrp / totalMsrp) * safeCost).toFixed(2)) : 0;
  }

  const existingSellableQty = existingItems.reduce((sum, item) => {
    if (zeroWeightDamaged && isItemUnsalvageableForCogs(item)) return sum;
    return sum + Math.max(1, Number(item.quantity) || 1);
  }, 0);
  const totalUnits = existingSellableQty + validNewQty;
  return totalUnits > 0 ? Number((safeCost / totalUnits).toFixed(2)) : 0;
}
