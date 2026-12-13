import { getBaseSku, rawNormalizeBoothForKey, type PalletItem } from '../types';
import { mergeImageUrlFields } from './imageUtils';

const AUTO_GENERATED_SKU_REGEX =
  /^(?:SKU-\d+|ITEM(?:-\d+)?|UNKNOWN|NONE|N\/A|NA|TBD|CUSTOM|[A-Z0-9]{1,4}-\d{3}(?:-\d+)?)$/i;

const FILLER_TOKENS = new Set([
  'new', 'open', 'box', 'nib', 'in', 'the', 'and', 'with', 'for', 'tool', 'power',
  'cordless', 'brushless', 'lithium', 'ion', 'li', 'max', 'fuel', 'xr', 'redlithium',
  'one', 'plus', 'lxt', 'series', 'pro', 'heavy', 'duty', 'compact', 'portable',
  'electric', 'imported', 'overstock', 'product', 'item',
]);

const KNOWN_BRANDS = new Set([
  'milwaukee', 'dewalt', 'makita', 'ryobi', 'ridgid', 'bosch', 'craftsman', 'kobalt',
  'husky', 'hart', 'dremel', 'skil', 'metabo', 'flex', 'ego', 'greenworks', 'stanley',
  'klein', 'knipex', 'diablo', 'irwin', 'crescent', 'gearwrench', 'werner', 'gorilla',
  'anker', 'sony', 'ring', 'cosori', 'ninja', 'shark', 'dyson', 'bissell', 'keurig',
  'instant',
]);

function normalizeStatusCategory(status?: string): string {
  if (!status) return 'Active';
  if (status === 'Damaged' || status === 'Sold' || status === 'Stolen') return status;
  return 'Active';
}

export function isMeaningfulManufacturerSku(rawSku?: string | null): boolean {
  if (!rawSku) return false;
  const clean = getBaseSku(String(rawSku).trim());
  if (clean.length < 4) return false;
  if (AUTO_GENERATED_SKU_REGEX.test(clean)) return false;
  return /\d/.test(clean);
}

function normalizeModelCode(code: string): string {
  return code.toUpperCase().trim().replace(/[^A-Z0-9-]/g, '');
}

export function extractProductIdentifiers(item: {
  name?: string;
  sku?: string;
  modelNumber?: string;
  fleaMarketNotes?: string;
}): { upcs: string[]; models: string[] } {
  const upcs = new Set<string>();
  const models = new Set<string>();

  const candidates = [
    item.modelNumber ? String(item.modelNumber).trim() : '',
    isMeaningfulManufacturerSku(item.sku) ? getBaseSku(String(item.sku).trim()) : '',
  ].filter(Boolean);

  for (const raw of candidates) {
    const digits = raw.replace(/\D/g, '');
    if (
      /^\d{8,14}$/.test(raw.trim()) ||
      (digits.length >= 11 && digits.length <= 14 && digits === raw.replace(/[-\s]/g, ''))
    ) {
      upcs.add(digits);
    } else if (isMeaningfulManufacturerSku(raw)) {
      models.add(normalizeModelCode(raw));
    }
  }

  const combinedText = `${item.name || ''} ${item.fleaMarketNotes || ''}`;

  const upcMatches = combinedText.match(/\b\d{11,14}\b/g);
  if (upcMatches) {
    upcMatches.forEach((u) => upcs.add(u));
  }

  const milwaukeeMatches = combinedText.match(
    /\b(?:\d{4}-\d{2}[A-Z]?|48-\d{2}-\d{4}[A-Z]?)\b/gi
  );
  if (milwaukeeMatches) {
    milwaukeeMatches.forEach((m) => models.add(normalizeModelCode(m)));
  }

  const alphaNumMatches = combinedText.match(/\b[A-Z]{2,5}\d{3,5}[A-Z0-9]{0,2}\b/g);
  if (alphaNumMatches) {
    for (const m of alphaNumMatches) {
      const upper = m.toUpperCase();
      if (/^(?:M12|M18|V20|V60|XC\d+|CP\d+|HD\d+|AH\d+|PACK\d+|QTY\d+)$/.test(upper)) continue;
      if (upper.length >= 5) {
        models.add(normalizeModelCode(upper));
      }
    }
  }

  return {
    upcs: Array.from(upcs),
    models: Array.from(models),
  };
}

interface SpecFingerprint {
  brand: string;
  voltages: string[];
  sizesAndCapacities: string[];
  isKit: boolean;
  isBareTool: boolean;
  packCount: number;
  coreTokens: string[];
}

function buildSpecFingerprint(rawName?: string): SpecFingerprint {
  const lower = String(rawName || '')
    .toLowerCase()
    .replace(/["”″]/g, ' in ')
    .replace(/[()[\],/\\|+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const rawLower = String(rawName || '').toLowerCase();
  const fractions = rawLower.match(/\b(?:\d+-)?\d+\/\d+\b/g) || [];

  const voltages = new Set<string>();
  if (/\bm12\b|\b12\s*v(?:olt)?\b/.test(rawLower)) voltages.add('12v');
  if (/\bm18\b|\b18\s*v(?:olt)?\b/.test(rawLower)) voltages.add('18v');
  if (/\b20\s*v(?:olt)?\b|\bv20\b/.test(rawLower)) voltages.add('20v');
  if (/\b40\s*v(?:olt)?\b/.test(rawLower)) voltages.add('40v');
  if (/\b56\s*v(?:olt)?\b/.test(rawLower)) voltages.add('56v');
  if (/\b60\s*v(?:olt)?\b/.test(rawLower)) voltages.add('60v');

  const sizes = new Set<string>(fractions);
  const ahMatches = rawLower.match(/\b(\d+(?:\.\d+)?)\s*ah\b|\b(?:xc|cp|hd)\s*(\d+(?:\.\d+)?)\b/g);
  if (ahMatches) {
    ahMatches.forEach((m) => {
      const num = m.match(/\d+(?:\.\d+)?/)?.[0];
      if (num) sizes.add(`${parseFloat(num)}ah`);
    });
  }
  const inchMatches = rawLower.match(/\b(\d+(?:\.\d+)?)\s*(?:in\b|inch\b|inches\b|"|”)/g);
  if (inchMatches) {
    inchMatches.forEach((m) => {
      const num = m.match(/\d+(?:\.\d+)?/)?.[0];
      if (num) sizes.add(`${parseFloat(num)}in`);
    });
  }

  const packMatch = rawLower.match(
    /\b(\d+)\s*-\s*pack\b|\b(\d+)\s*pk\b|\b(\d+)\s*pack\b|\bpack\s*of\s*(\d+)\b/
  );
  const packCount = packMatch
    ? parseInt(packMatch[1] || packMatch[2] || packMatch[3] || packMatch[4] || '1', 10) || 1
    : /\bpair\b|\b2pc\b/.test(rawLower)
      ? 2
      : 1;

  const isKit = /\bkit\b|\bw\/\s*battery\b|\bwith\s+battery\b/.test(rawLower);
  const isBareTool = /\bbare\s*tool\b|\btool\s*only\b|\bbare\b/.test(rawLower) && !isKit;

  const rawTokens = lower
    .split(/[^a-z0-9.-]+/)
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 2);

  let detectedBrand = '';
  for (const tok of rawTokens) {
    if (KNOWN_BRANDS.has(tok)) {
      detectedBrand = tok;
      break;
    }
  }

  const coreTokens = rawTokens.filter((tok) => {
    if (FILLER_TOKENS.has(tok)) return false;
    if (/^\d{11,14}$/.test(tok)) return false;
    return true;
  });

  return {
    brand: detectedBrand,
    voltages: Array.from(voltages).sort(),
    sizesAndCapacities: Array.from(sizes).sort(),
    isKit,
    isBareTool,
    packCount,
    coreTokens: Array.from(new Set(coreTokens)),
  };
}

function modelsMatchWithBareSuffixTolerance(modelsA: string[], modelsB: string[]): boolean {
  for (const a of modelsA) {
    for (const b of modelsB) {
      if (a === b) return true;
      const strippedA = a.replace(/^([A-Z]{3}\d{3,4})B$/, '$1');
      const strippedB = b.replace(/^([A-Z]{3}\d{3,4})B$/, '$1');
      if (strippedA.length >= 6 && strippedA === strippedB) return true;
    }
  }
  return false;
}

export interface StagedGroupingItem {
  id: string;
  name?: string;
  sku?: string;
  modelNumber?: string;
  description?: string;
  msrp?: number;
  resaleValue?: number;
  costBasis?: number;
  quantity?: number;
  status?: string;
  condition?: string;
  imageUrl?: string;
  targetPalletId?: string;
  palletName?: string;
  palletCost?: number;
  fleaMarketNotes?: string;
  mergedCount?: number;
  lastGroupedAddedQty?: number;
}

export function areItemsSameProduct(itemA: StagedGroupingItem, itemB: StagedGroupingItem): boolean {
  if (!itemA || !itemB) return false;

  const nameA = String(itemA.name || '').trim();
  const nameB = String(itemB.name || '').trim();
  if (!nameA || !nameB) return false;

  if (/^new custom item$/i.test(nameA) || /^new custom item$/i.test(nameB)) {
    return false;
  }

  if (normalizeStatusCategory(itemA.status) !== normalizeStatusCategory(itemB.status)) {
    return false;
  }

  const idsA = extractProductIdentifiers(itemA);
  const idsB = extractProductIdentifiers(itemB);

  const specA = buildSpecFingerprint(nameA);
  const specB = buildSpecFingerprint(nameB);

  if (specA.packCount !== specB.packCount) return false;
  if ((specA.isKit && specB.isBareTool) || (specB.isKit && specA.isBareTool)) return false;

  if (idsA.upcs.length > 0 && idsB.upcs.length > 0) {
    return idsA.upcs.some((u) => idsB.upcs.includes(u));
  }

  if (idsA.models.length > 0 && idsB.models.length > 0) {
    if (modelsMatchWithBareSuffixTolerance(idsA.models, idsB.models)) {
      return true;
    }
    return false;
  }

  if (specA.brand && specB.brand && specA.brand !== specB.brand) {
    return false;
  }

  if (
    specA.voltages.length > 0 &&
    specB.voltages.length > 0 &&
    specA.voltages.join(',') !== specB.voltages.join(',')
  ) {
    return false;
  }

  if (
    (specA.sizesAndCapacities.length > 0 || specB.sizesAndCapacities.length > 0) &&
    specA.sizesAndCapacities.join(',') !== specB.sizesAndCapacities.join(',')
  ) {
    return false;
  }

  if (specA.coreTokens.length === 0 || specB.coreTokens.length === 0) {
    return false;
  }

  const keyA = [...specA.coreTokens].sort().join(' ');
  const keyB = [...specB.coreTokens].sort().join(' ');
  if (keyA === keyB) {
    return true;
  }

  if (specA.coreTokens.length >= 3 && specB.coreTokens.length >= 3) {
    const setA = new Set(specA.coreTokens);
    const setB = new Set(specB.coreTokens);
    let intersection = 0;
    for (const t of setA) {
      if (setB.has(t)) intersection++;
    }
    const union = new Set([...specA.coreTokens, ...specB.coreTokens]).size;
    const jaccard = union > 0 ? intersection / union : 0;
    const minCoverage = intersection / Math.min(setA.size, setB.size);
    if (jaccard >= 0.8 || (minCoverage >= 0.92 && Math.abs(setA.size - setB.size) <= 1)) {
      return true;
    }
  }

  return false;
}

function areStagedTargetsCompatible(a: StagedGroupingItem, b: StagedGroupingItem): boolean {
  const targetA = String(a.targetPalletId || '');
  const targetB = String(b.targetPalletId || '');
  if (targetA && targetB && targetA !== targetB) return false;

  const pNameA = String(a.palletName || '').trim().toLowerCase();
  const pNameB = String(b.palletName || '').trim().toLowerCase();
  if (pNameA && pNameB && pNameA !== pNameB) return false;

  return true;
}

function combineTwoStagedItems<T extends StagedGroupingItem>(existing: T, incoming: T): T {
  const prevQty = Math.max(1, Number(existing.quantity) || 1);
  const addedQty = Math.max(1, Number(incoming.quantity) || 1);
  const nextQty = prevQty + addedQty;

  const bestMsrp = Math.max(Number(existing.msrp) || 0, Number(incoming.msrp) || 0);
  const bestResale =
    Number(existing.resaleValue) > 0
      ? Number(existing.resaleValue)
      : Number(incoming.resaleValue) > 0
        ? Number(incoming.resaleValue)
        : parseFloat((bestMsrp * 0.8).toFixed(2));

  const preferredSku = isMeaningfulManufacturerSku(existing.sku)
    ? existing.sku
    : isMeaningfulManufacturerSku(incoming.sku)
      ? incoming.sku
      : existing.sku || incoming.sku || '';

  const preferredDescription =
    String(existing.description || '').length >= String(incoming.description || '').length
      ? existing.description
      : incoming.description;

  const mergedImages = mergeImageUrlFields(existing.imageUrl, incoming.imageUrl);

  return {
    ...existing,
    name:
      String(existing.name || '').length >= String(incoming.name || '').length
        ? existing.name
        : incoming.name,
    sku: preferredSku,
    modelNumber: existing.modelNumber || incoming.modelNumber || undefined,
    description: preferredDescription || '',
    msrp: bestMsrp,
    resaleValue: bestResale,
    quantity: nextQty,
    imageUrl: mergedImages,
    targetPalletId: existing.targetPalletId || incoming.targetPalletId || undefined,
    palletName: existing.palletName || incoming.palletName || '',
    palletCost: Number(existing.palletCost) || Number(incoming.palletCost) || 0,
    fleaMarketNotes: existing.fleaMarketNotes || incoming.fleaMarketNotes || '',
    mergedCount: (Number(existing.mergedCount) || 1) + (Number(incoming.mergedCount) || 1),
    lastGroupedAddedQty: addedQty,
  };
}

export function mergeIncomingStagedItems<T extends StagedGroupingItem>(
  existingStaged: T[],
  incomingBatch: T[]
): {
  items: T[];
  groupedEvents: Array<{ id: string; name: string; addedQty: number; totalQty: number }>;
  touchedIds: string[];
} {
  const workingExisting = [...existingStaged];
  const bubbledTop: T[] = [];
  const groupedEvents: Array<{ id: string; name: string; addedQty: number; totalQty: number }> = [];
  const touchedIds = new Set<string>();

  for (const rawIncoming of incomingBatch) {
    const topIdx = bubbledTop.findIndex(
      (cand) => areStagedTargetsCompatible(cand, rawIncoming) && areItemsSameProduct(cand, rawIncoming)
    );
    if (topIdx !== -1) {
      const addedQty = Math.max(1, Number(rawIncoming.quantity) || 1);
      const merged = combineTwoStagedItems(bubbledTop[topIdx], rawIncoming);
      bubbledTop[topIdx] = merged;
      touchedIds.add(merged.id);
      const existingEvt = groupedEvents.find((e) => e.id === merged.id);
      if (existingEvt) {
        existingEvt.addedQty += addedQty;
        existingEvt.totalQty = Number(merged.quantity) || 1;
      } else {
        groupedEvents.push({
          id: merged.id,
          name: String(merged.name || ''),
          addedQty,
          totalQty: Number(merged.quantity) || 1,
        });
      }
      continue;
    }

    const existIdx = workingExisting.findIndex(
      (cand) => areStagedTargetsCompatible(cand, rawIncoming) && areItemsSameProduct(cand, rawIncoming)
    );
    if (existIdx !== -1) {
      const matchedExisting = workingExisting[existIdx];
      workingExisting.splice(existIdx, 1);
      const addedQty = Math.max(1, Number(rawIncoming.quantity) || 1);
      const merged = combineTwoStagedItems(matchedExisting, rawIncoming);
      bubbledTop.unshift(merged);
      touchedIds.add(merged.id);
      groupedEvents.push({
        id: merged.id,
        name: String(merged.name || ''),
        addedQty,
        totalQty: Number(merged.quantity) || 1,
      });
      continue;
    }

    bubbledTop.push(rawIncoming);
    touchedIds.add(rawIncoming.id);
  }

  return {
    items: [...bubbledTop, ...workingExisting],
    groupedEvents,
    touchedIds: Array.from(touchedIds),
  };
}

export function consolidateStagedItemsList<T extends StagedGroupingItem>(
  stagedItems: T[]
): {
  items: T[];
  removedRowsCount: number;
} {
  const consolidated: T[] = [];
  let removedRowsCount = 0;

  for (const item of stagedItems) {
    const matchIdx = consolidated.findIndex(
      (cand) => areStagedTargetsCompatible(cand, item) && areItemsSameProduct(cand, item)
    );
    if (matchIdx !== -1) {
      consolidated[matchIdx] = combineTwoStagedItems(consolidated[matchIdx], item);
      removedRowsCount++;
    } else {
      consolidated.push(item);
    }
  }

  return { items: consolidated, removedRowsCount };
}

export function countConsolidatablePalletDuplicates(palletItems: PalletItem[]): number {
  const seen: PalletItem[] = [];
  let duplicateRowCount = 0;

  for (const item of palletItems) {
    if (item.status !== 'Active' && item.status !== 'Damaged') continue;
    const itemBooth = rawNormalizeBoothForKey(item.boothNumber);
    const match = seen.find(
      (cand) =>
        cand.palletId === item.palletId &&
        cand.status === item.status &&
        rawNormalizeBoothForKey(cand.boothNumber) === itemBooth &&
        areItemsSameProduct(cand, item)
    );
    if (match) {
      duplicateRowCount++;
    } else {
      seen.push(item);
    }
  }

  return duplicateRowCount;
}

export function consolidatePalletDuplicates(palletItems: PalletItem[]): {
  items: PalletItem[];
  mergedRowCount: number;
  deletedItemIds: string[];
} {
  const result: PalletItem[] = [];
  const deletedItemIds: string[] = [];
  let mergedRowCount = 0;
  const now = new Date().toISOString();

  for (const item of palletItems) {
    if (item.status !== 'Active' && item.status !== 'Damaged') {
      result.push(item);
      continue;
    }

    const itemBooth = rawNormalizeBoothForKey(item.boothNumber);
    const matchIdx = result.findIndex(
      (cand) =>
        (cand.status === 'Active' || cand.status === 'Damaged') &&
        cand.palletId === item.palletId &&
        cand.status === item.status &&
        rawNormalizeBoothForKey(cand.boothNumber) === itemBooth &&
        areItemsSameProduct(cand, item)
    );

    if (matchIdx === -1) {
      result.push(item);
      continue;
    }

    const primary = result[matchIdx];
    const q1 = Math.max(1, Number(primary.quantity) || 1);
    const q2 = Math.max(1, Number(item.quantity) || 1);
    const totalQty = q1 + q2;

    const weightedCost =
      Math.round((((primary.costBasis || 0) * q1 + (item.costBasis || 0) * q2) / totalQty) * 100) /
      100;
    const bestMsrp = Math.max(Number(primary.msrp) || 0, Number(item.msrp) || 0);
    const weightedResale =
      Number(primary.resaleValue) > 0 && Number(item.resaleValue) > 0
        ? Math.round(
            (((primary.resaleValue || 0) * q1 + (item.resaleValue || 0) * q2) / totalQty) * 100
          ) / 100
        : Math.max(Number(primary.resaleValue) || 0, Number(item.resaleValue) || 0);

    const preferredSku = isMeaningfulManufacturerSku(primary.sku)
      ? primary.sku
      : isMeaningfulManufacturerSku(item.sku)
        ? item.sku
        : primary.sku;

    result[matchIdx] = {
      ...primary,
      sku: preferredSku,
      modelNumber: primary.modelNumber || item.modelNumber,
      description:
        (primary.description || '').length >= (item.description || '').length
          ? primary.description
          : item.description,
      msrp: bestMsrp,
      costBasis: weightedCost,
      resaleValue: weightedResale,
      quantity: totalQty,
      imageUrl: mergeImageUrlFields(primary.imageUrl, item.imageUrl),
      fleaMarketNotes: primary.fleaMarketNotes || item.fleaMarketNotes || '',
      dateUpdated: now,
    };

    deletedItemIds.push(item.id);
    mergedRowCount++;
  }

  return { items: result, mergedRowCount, deletedItemIds };
}

export function mergeNewIntakeItemsIntoExistingStock(
  existingItems: PalletItem[],
  newlyCreatedItems: PalletItem[]
): {
  updatedItems: PalletItem[];
  mergedIntoExistingCount: number;
  newlyInsertedCount: number;
  finalArchivedItems: PalletItem[];
} {
  const working = [...existingItems];
  let mergedIntoExistingCount = 0;
  let newlyInsertedCount = 0;
  const finalArchivedItems: PalletItem[] = [];
  const now = new Date().toISOString();

  for (const incoming of newlyCreatedItems) {
    if (incoming.status !== 'Active' && incoming.status !== 'Damaged') {
      working.push(incoming);
      newlyInsertedCount++;
      finalArchivedItems.push(incoming);
      continue;
    }

    const incomingBooth = rawNormalizeBoothForKey(incoming.boothNumber);
    const matchIdx = working.findIndex(
      (cand) =>
        cand.palletId === incoming.palletId &&
        cand.status === incoming.status &&
        rawNormalizeBoothForKey(cand.boothNumber) === incomingBooth &&
        areItemsSameProduct(cand, incoming)
    );

    if (matchIdx !== -1) {
      const existing = working[matchIdx];
      const q1 = Math.max(1, Number(existing.quantity) || 1);
      const q2 = Math.max(1, Number(incoming.quantity) || 1);
      const combinedQty = q1 + q2;
      const weightedCost =
        Math.round(
          (((existing.costBasis || 0) * q1 + (incoming.costBasis || 0) * q2) / combinedQty) * 100
        ) / 100;

      const updatedRow: PalletItem = {
        ...existing,
        sku: isMeaningfulManufacturerSku(existing.sku)
          ? existing.sku
          : isMeaningfulManufacturerSku(incoming.sku)
            ? incoming.sku
            : existing.sku,
        modelNumber: existing.modelNumber || incoming.modelNumber,
        msrp: Math.max(Number(existing.msrp) || 0, Number(incoming.msrp) || 0),
        costBasis: weightedCost,
        resaleValue:
          Number(existing.resaleValue) > 0 ? existing.resaleValue : incoming.resaleValue,
        quantity: combinedQty,
        imageUrl: mergeImageUrlFields(existing.imageUrl, incoming.imageUrl),
        fleaMarketNotes: existing.fleaMarketNotes || incoming.fleaMarketNotes || '',
        dateUpdated: now,
        tagPrintedAt: undefined,
      };
      working[matchIdx] = updatedRow;
      mergedIntoExistingCount++;
      finalArchivedItems.push({
        ...incoming,
        imageUrl: updatedRow.imageUrl || incoming.imageUrl,
      });
    } else {
      working.push(incoming);
      newlyInsertedCount++;
      finalArchivedItems.push(incoming);
    }
  }

  return {
    updatedItems: working,
    mergedIntoExistingCount,
    newlyInsertedCount,
    finalArchivedItems,
  };
}
