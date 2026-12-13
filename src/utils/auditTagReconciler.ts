import {
  areSiblingItems,
  ensureSoldDate,
  getBaseSku,
  getStatusSkuSuffix,
  type PalletItem,
} from '../types';
import { getBoothAliasGroup, isItemInBoothScope, normalizeBoothNumber } from './storeDirectory';

export interface SmartTagSwapProposal {
  soldTagItem: PalletItem;
  activeSiblingItem: PalletItem;
  soldPrice: number | null;
  reason: string;
}

function normalizeProductName(name?: string | null): string {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function areIdenticalProductSiblings(a: PalletItem, b: PalletItem): boolean {
  if (!a || !b || a.id === b.id) return false;

  if (areSiblingItems(a, b)) return true;

  const stripIndex = (sku: string) =>
    getBaseSku(sku || '')
      .toLowerCase()
      .replace(/(?:-u|#|-)\d+$/i, '')
      .trim();

  const skuPrefixA = stripIndex(a.sku);
  const skuPrefixB = stripIndex(b.sku);
  const nameA = normalizeProductName(a.name);
  const nameB = normalizeProductName(b.name);
  const modelA = (a.modelNumber || '').toLowerCase().trim();
  const modelB = (b.modelNumber || '').toLowerCase().trim();

  if (skuPrefixA && skuPrefixA !== 'item' && skuPrefixA === skuPrefixB && nameA && nameA === nameB) {
    return true;
  }

  if (nameA && nameA.length >= 4 && nameA === nameB) {
    if (modelA && modelB && modelA !== modelB) {
      return false;
    }
    const priceA = Number(a.resaleValue) || 0;
    const priceB = Number(b.resaleValue) || 0;
    const priceDiff = Math.abs(priceA - priceB);
    const maxAllowedDiff = Math.max(2, Math.max(priceA, priceB) * 0.05);
    if (priceA === 0 || priceB === 0 || priceDiff <= maxAllowedDiff) {
      return true;
    }
  }

  return false;
}

export function computeSmartTagSwapProposals(params: {
  allItems: PalletItem[];
  scannedSoldItemIds: string[];
  isItemAudited: (itemId: string) => boolean;
  boothScope: string;
}): SmartTagSwapProposal[] {
  const { allItems, scannedSoldItemIds, isItemAudited, boothScope } = params;
  if (!scannedSoldItemIds || scannedSoldItemIds.length === 0) return [];

  const proposals: SmartTagSwapProposal[] = [];
  const claimedActiveSiblingIds = new Set<string>();

  const matchesScope = (item: PalletItem): boolean => {
    if (!boothScope || boothScope === 'All') return true;
    const norm = normalizeBoothNumber(item.boothNumber);
    if (boothScope === 'Unassigned') return !norm;
    return isItemInBoothScope(item.boothNumber, boothScope);
  };

  for (const soldId of scannedSoldItemIds) {
    const soldItem = allItems.find((it) => it.id === soldId);
    if (!soldItem || soldItem.status !== 'Sold') continue;
    if (!matchesScope(soldItem)) continue;

    const soldBoothGroup = getBoothAliasGroup(soldItem.boothNumber);

    const candidates = allItems.filter((cand) => {
      if (cand.id === soldItem.id) return false;
      if (cand.status !== 'Active') return false;
      if (claimedActiveSiblingIds.has(cand.id)) return false;
      if (isItemAudited(cand.id)) return false;
      if (!matchesScope(cand)) return false;
      return areIdenticalProductSiblings(soldItem, cand);
    });

    if (candidates.length === 0) continue;

    candidates.sort((a, b) => {
      const aSameBooth = getBoothAliasGroup(a.boothNumber) === soldBoothGroup ? 1 : 0;
      const bSameBooth = getBoothAliasGroup(b.boothNumber) === soldBoothGroup ? 1 : 0;
      if (aSameBooth !== bSameBooth) return bSameBooth - aSameBooth;

      const aSamePallet = a.palletId === soldItem.palletId ? 1 : 0;
      const bSamePallet = b.palletId === soldItem.palletId ? 1 : 0;
      if (aSamePallet !== bSamePallet) return bSamePallet - aSamePallet;

      const aSingle = (a.quantity || 1) === 1 ? 1 : 0;
      const bSingle = (b.quantity || 1) === 1 ? 1 : 0;
      if (aSingle !== bSingle) return bSingle - aSingle;

      return (a.sku || '').localeCompare(b.sku || '', undefined, { numeric: true });
    });

    const bestSibling = candidates[0];
    claimedActiveSiblingIds.add(bestSibling.id);

    const preservedSoldPrice =
      soldItem.soldPrice !== null && soldItem.soldPrice !== undefined
        ? Number(soldItem.soldPrice)
        : soldItem.resaleValue || null;

    proposals.push({
      soldTagItem: soldItem,
      activeSiblingItem: bestSibling,
      soldPrice: preservedSoldPrice,
      reason: `Scanned physical tag ${soldItem.sku} (marked Sold) while identical tag ${bestSibling.sku} remained unscanned.`,
    });
  }

  return proposals;
}

export function applyApprovedSmartTagSwaps(params: {
  finalItems: PalletItem[];
  approvedProposals: SmartTagSwapProposal[];
  todayStr: string;
  nowIso: string;
}): { updatedItems: PalletItem[]; swapCount: number; swapSummaryNotes: string[] } {
  const { finalItems, approvedProposals, todayStr, nowIso } = params;
  if (!approvedProposals || approvedProposals.length === 0) {
    return { updatedItems: finalItems, swapCount: 0, swapSummaryNotes: [] };
  }

  const working = [...finalItems];
  const swapSummaryNotes: string[] = [];
  let swapCount = 0;

  for (const proposal of approvedProposals) {
    const { soldTagItem, activeSiblingItem, soldPrice } = proposal;
    const scannedIdx = working.findIndex((i) => i.id === soldTagItem.id);
    const siblingIdx = working.findIndex((i) => i.id === activeSiblingItem.id);

    if (scannedIdx === -1 || siblingIdx === -1) continue;

    const currentScanned = working[scannedIdx];
    const currentSibling = working[siblingIdx];
    const cleanScannedSku = getBaseSku(currentScanned.sku);
    const cleanSiblingSku = getBaseSku(currentSibling.sku);
    const preservedSaleNote = soldTagItem.auditNotes
      ? ` (Original sale ref: ${soldTagItem.auditNotes})`
      : '';
    const preservedDateSold = soldTagItem.dateSold || soldTagItem.dateUpdated || nowIso;

    // 1. Restore the physically scanned tag to Active
    working[scannedIdx] = {
      ...currentScanned,
      status: 'Active',
      sku: cleanScannedSku,
      soldPrice: null,
      dateSold: undefined,
      dateUpdated: nowIso,
      auditNotes: `[TAG SWAP RECONCILED ${todayStr}] Physically scanned on shelf; Sold status & $${(soldPrice ?? currentScanned.resaleValue ?? 0).toFixed(2)} sale transferred to unscanned identical tag ${cleanSiblingSku}.`,
    };

    // 2. Transfer Sold status + dateSold to the unscanned sibling tag
    const siblingQty = Math.max(1, Number(currentSibling.quantity) || 1);
    const swapQty = Math.min(Math.max(1, Number(soldTagItem.quantity) || 1), siblingQty);

    if (siblingQty <= swapQty) {
      working[siblingIdx] = ensureSoldDate(
        {
          ...currentSibling,
          status: 'Sold',
          sku: `${cleanSiblingSku}${getStatusSkuSuffix('Sold')}`,
          soldPrice: soldPrice ?? currentSibling.resaleValue ?? 0,
          dateUpdated: nowIso,
          auditNotes: `[TAG SWAP RECONCILED ${todayStr}] Marked Sold via sibling tag swap with physically verified tag ${cleanScannedSku}.${preservedSaleNote}`,
        },
        preservedDateSold
      );
    } else {
      working[siblingIdx] = {
        ...currentSibling,
        quantity: siblingQty - swapQty,
        dateUpdated: nowIso,
        auditNotes: `[TAG SWAP RECONCILED ${todayStr}] Deducted ${swapQty} sold unit(s) via sibling tag swap with ${cleanScannedSku}.`,
      };
      const baseId = currentSibling.id.replace(/-(sold|lost|stolen|damaged).*/i, '');
      working.push(
        ensureSoldDate(
          {
            ...currentSibling,
            id: `${baseId}-sold-${Date.now().toString(36)}`,
            sku: `${cleanSiblingSku}${getStatusSkuSuffix('Sold')}`,
            quantity: swapQty,
            status: 'Sold',
            soldPrice: soldPrice ?? currentSibling.resaleValue ?? 0,
            dateUpdated: nowIso,
            auditNotes: `[TAG SWAP RECONCILED ${todayStr}] Transferred Sold status from physically scanned tag ${cleanScannedSku}.${preservedSaleNote}`,
          },
          preservedDateSold
        )
      );
    }

    swapCount++;
    swapSummaryNotes.push(`${cleanScannedSku} (Active) ⇄ ${cleanSiblingSku} (Sold)`);
  }

  return { updatedItems: working, swapCount, swapSummaryNotes };
}
