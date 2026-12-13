import {
  cleanAndDeduplicateItems,
  ensureSoldDate,
  getBaseSku,
  getItemRootId,
  rawNormalizeBoothForKey,
  type AuditLog,
  type Pallet,
  type PalletItem,
} from '../types';
import { isItemInBoothScope, normalizeBoothNumber } from './storeDirectory';

export type UnlistedAuditAction =
  | 'mark_sold'
  | 'mark_stolen'
  | 'mark_damaged'
  | 'mark_lost'
  | 'keep_active';

export interface ParsedAuditCsvRow {
  rowNumber: number;
  rawDescription: string;
  qty: number;
  rawSku: string;
  skuCandidates: string[];
  prefixSkuCandidates: string[];
  price: number | null;
  reference: string;
}

export interface AuditCsvMatchDetail {
  row: ParsedAuditCsvRow;
  matchType: 'matched_active' | 'restored_to_active' | 'created_new' | 'skipped_unmatched';
  matchedItem?: PalletItem;
  previousQty?: number;
  newQty: number;
  soldDeltaQty: number;
  previousPrice?: number;
  newPrice: number;
  matchReason: string;
}

export interface UnlistedActiveSummary {
  item: PalletItem;
  qtyMarked: number;
  actionApplied: UnlistedAuditAction;
}

export interface CsvAuditReconciliationResult {
  parsedRows: ParsedAuditCsvRow[];
  matchDetails: AuditCsvMatchDetail[];
  unlistedItems: UnlistedActiveSummary[];
  updatedItems: PalletItem[];
  auditLog: AuditLog;
  detectedBoothNumber: string;
  stats: {
    csvRowCount: number;
    totalActiveListingsAfter: number;
    totalActiveUnitsAfter: number;
    matchedExistingCount: number;
    restoredFromInactiveCount: number;
    createdNewCount: number;
    unlistedActiveItemsCount: number;
    newlyMarkedSoldUnits: number;
    newlyMarkedStolenUnits: number;
    newlyMarkedDamagedUnits: number;
    newlyMarkedLostUnits: number;
    priceUpdatedCount: number;
    qtyAdjustedCount: number;
  };
}

export interface ReconcileAuditCsvOptions {
  targetPalletId?: string;
  defaultPalletId?: string;
  boothNumber?: string;
  scopeToBoothOnly?: boolean;
  allowLegacy713Alias?: boolean;
  unlistedAction?: UnlistedAuditAction;
  createMissingItems?: boolean;
  auditId?: string;
  auditTagMarker?: string;
  auditTitle?: string;
  nowIso?: string;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'use', 'set', 'kit', 'pack', 'qty', 'of', 'in', 'to', 'by', 'on', 'or', 'new', 'item', 'sku',
]);

const BRAND_WORDS = new Set([
  'milwaukee', 'dewalt', 'ryobi', 'ridgid', 'husky', 'kwikset', 'defiant', 'coast',
  'echo', 'graco', 'gwscan', 'homelite', 'paslode', 'vevor', 'towsmart', 'vector',
  'earthwise', 'ambrose', 'stanley', 'makita', 'kreg', 'hp',
]);

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function normalizeAlnum(raw: string): string {
  return (raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function editDistanceOneOrLess(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      diffs++;
      if (diffs > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < a.length || j < b.length) diffs++;
  return diffs <= 1;
}

function extractSkuTokens(
  rawSku: string
): { exact: string[]; prefixes: string[]; displayModel: string } {
  if (!rawSku) return { exact: [], prefixes: [], displayModel: '' };
  const cleaned = rawSku.trim().replace(/^sku\s*:\s*/i, '').trim();
  if (!cleaned || /^[-—–]+$/.test(cleaned) || /^(n\/a|none|null|unknown|tbd)$/i.test(cleaned)) {
    return { exact: [], prefixes: [], displayModel: '' };
  }

  const exactSet = new Set<string>();
  const prefixSet = new Set<string>();

  const segments = cleaned
    .replace(/\(([^)]+)\)/g, ' / $1 ')
    .split(/[\/,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const seg of segments) {
    const trimmed = seg.replace(/^sku\s*:\s*/i, '').trim();
    if (!trimmed) continue;

    if (trimmed.includes('...')) {
      const beforeDots = trimmed.split('...')[0].trim().replace(/[-_\s]+$/, '');
      const normPrefix = normalizeAlnum(beforeDots);
      if (normPrefix.length >= 4) {
        prefixSet.add(normPrefix);
      }
      continue;
    }

    const normFull = normalizeAlnum(trimmed);
    if (normFull.length >= 3) {
      exactSet.add(normFull);
    }

    const strippedUnit = trimmed.replace(/-\d+$/, '');
    const normStripped = normalizeAlnum(strippedUnit);
    if (normStripped.length >= 4 && normStripped !== normFull) {
      exactSet.add(normStripped);
    }
  }

  const cleanDisplay = cleaned.includes('...') ? '' : cleaned;
  return {
    exact: Array.from(exactSet),
    prefixes: Array.from(prefixSet),
    displayModel: cleanDisplay,
  };
}

function extractItemCodeTokens(
  item: PalletItem
): { primaryCodes: string[]; allCodes: string[] } {
  const primary = new Set<string>();
  const all = new Set<string>();

  const baseSku = getBaseSku(item.sku || '');
  const normSku = normalizeAlnum(baseSku);
  if (normSku.length >= 3 && normSku !== 'ITEM' && normSku !== 'NONE') {
    primary.add(normSku);
    all.add(normSku);
  }

  if (item.modelNumber) {
    const { exact } = extractSkuTokens(item.modelNumber);
    exact.forEach((c) => {
      primary.add(c);
      all.add(c);
    });
  }

  const parenMatches = (item.name || '').match(/\(([^)]+)\)/g) || [];
  for (const rawParen of parenMatches) {
    const inner = rawParen.slice(1, -1).trim();
    if (/\d/.test(inner) && !/\b(pack|count|qty|piece|of)\b/i.test(inner)) {
      const norm = normalizeAlnum(inner);
      if (norm.length >= 4) {
        primary.add(norm);
        all.add(norm);
      }
    }
  }

  const primaryArr = Array.from(primary);
  for (const shortCode of primaryArr) {
    const hasLongerSpecific = primaryArr.some(
      (longer) =>
        longer !== shortCode &&
        longer.length >= shortCode.length + 3 &&
        longer.startsWith(shortCode)
    );
    if (hasLongerSpecific) {
      primary.delete(shortCode);
    }
  }

  return {
    primaryCodes: Array.from(primary),
    allCodes: Array.from(all),
  };
}

function tokenizeDescription(text: string): string[] {
  const expanded = (text || '')
    .toLowerCase()
    .replace(/(\d+)\s*"/g, '$1 inch ')
    .replace(/(\d+)\s*'/g, '$1 foot ')
    .replace(/\bin\.\b/g, 'inch')
    .replace(/\bft\.?\b/g, 'foot')
    .replace(/\bw\//g, 'with ')
    .replace(/\(\s*\d+\s*of\s*\d+\s*\)/g, ' ')
    .replace(/[^a-z0-9/.\-]+/g, ' ');

  const tokens: string[] = [];
  for (const raw of expanded.split(/\s+/)) {
    const tok = raw.replace(/^[.\-/]+|[.\-/]+$/g, '');
    if (!tok || tok.length < 2) continue;
    if (STOP_WORDS.has(tok)) continue;
    tokens.push(tok);
  }
  return Array.from(new Set(tokens));
}

function parsePriceValue(rawPrice: string | undefined): number | null {
  if (!rawPrice) return null;
  const cleaned = rawPrice.trim();
  if (!cleaned || /^[-—–]+$/.test(cleaned)) return null;
  const numStr = cleaned.replace(/[$,\s]/g, '');
  const val = Number(numStr);
  if (!Number.isFinite(val) || val < 0) return null;
  return Math.round(val * 100) / 100;
}

export function parseAuditCsvText(csvText: string): {
  rows: ParsedAuditCsvRow[];
  detectedBooth: string | null;
} {
  const lines = (csvText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { rows: [], detectedBooth: null };
  }

  const delimiter = lines[0].includes('\t') && !lines[0].includes(',') ? '\t' : ',';
  const firstCells = splitDelimitedLine(lines[0], delimiter);

  let hasHeader = false;
  let descCol = 0;
  let qtyCol = 1;
  let skuCol = 2;
  let priceCol = 3;
  let refCol = 4;
  let detectedBooth: string | null = null;

  const headerJoined = firstCells.join(' ').toLowerCase();
  if (
    headerJoined.includes('description') ||
    headerJoined.includes('product') ||
    headerJoined.includes('qty') ||
    headerJoined.includes('quantity') ||
    headerJoined.includes('sku') ||
    headerJoined.includes('price')
  ) {
    hasHeader = true;
    descCol = -1;
    qtyCol = -1;
    skuCol = -1;
    priceCol = -1;
    refCol = -1;

    firstCells.forEach((cell, idx) => {
      const c = cell.toLowerCase();
      const boothMatch = cell.match(/booth\s*#?\s*([a-z0-9\-]+)/i);
      if (boothMatch && boothMatch[1] && boothMatch[1].toLowerCase() !== 'price') {
        detectedBooth = boothMatch[1];
      }

      if (
        descCol === -1 &&
        (c.includes('product') ||
          c.includes('description') ||
          c.includes('name') ||
          c.includes('title') ||
          c === 'item')
      ) {
        descCol = idx;
      } else if (
        qtyCol === -1 &&
        (c.includes('qty') || c.includes('quantity') || c.includes('count') || c.includes('units'))
      ) {
        qtyCol = idx;
      } else if (
        skuCol === -1 &&
        (c.includes('sku') ||
          c.includes('model') ||
          c.includes('part') ||
          c.includes('code') ||
          c.includes('tag'))
      ) {
        skuCol = idx;
      } else if (
        priceCol === -1 &&
        (c.includes('price') ||
          c.includes('resale') ||
          c.includes('selling') ||
          c.includes('amount'))
      ) {
        priceCol = idx;
      } else if (
        refCol === -1 &&
        (c.includes('source') ||
          c.includes('ref') ||
          c.includes('file') ||
          c.includes('photo') ||
          c.includes('note'))
      ) {
        refCol = idx;
      }
    });

    if (descCol === -1) descCol = 0;
  }

  const startIdx = hasHeader ? 1 : 0;
  const parsedMap = new Map<string, ParsedAuditCsvRow>();
  const orderedRows: ParsedAuditCsvRow[] = [];

  for (let i = startIdx; i < lines.length; i++) {
    const cells = splitDelimitedLine(lines[i], delimiter);
    if (cells.every((c) => !c)) continue;

    const rawDescription = (descCol >= 0 ? cells[descCol] : cells[0])?.trim() || '';
    const rawQtyStr = qtyCol >= 0 && qtyCol < cells.length ? cells[qtyCol] : '1';
    const parsedQty = Math.max(1, Math.round(Number(rawQtyStr.replace(/[^0-9.]/g, '')) || 1));
    const rawSku = skuCol >= 0 && skuCol < cells.length ? cells[skuCol]?.trim() || '' : '';
    const price =
      priceCol >= 0 && priceCol < cells.length ? parsePriceValue(cells[priceCol]) : null;
    const reference =
      refCol >= 0 && refCol < cells.length ? cells[refCol]?.trim() || '' : '';

    if (!rawDescription && !rawSku) continue;

    const { exact, prefixes } = extractSkuTokens(rawSku);
    const dedupKey =
      exact.length > 0
        ? `sku:${exact[0]}`
        : `desc:${rawDescription.toLowerCase().replace(/\s+/g, ' ')}`;

    if (parsedMap.has(dedupKey)) {
      const existing = parsedMap.get(dedupKey)!;
      existing.qty += parsedQty;
      if (existing.price === null && price !== null) existing.price = price;
    } else {
      const rowObj: ParsedAuditCsvRow = {
        rowNumber: i + 1,
        rawDescription: rawDescription || rawSku,
        qty: parsedQty,
        rawSku,
        skuCandidates: exact,
        prefixSkuCandidates: prefixes,
        price,
        reference,
      };
      parsedMap.set(dedupKey, rowObj);
      orderedRows.push(rowObj);
    }
  }

  return { rows: orderedRows, detectedBooth };
}

function scoreCandidateMatch(
  row: ParsedAuditCsvRow,
  item: PalletItem
): { score: number; reason: string } {
  const { primaryCodes } = extractItemCodeTokens(item);
  const rowTokens = tokenizeDescription(row.rawDescription);
  const itemTokens = tokenizeDescription(`${item.name || ''} ${item.description || ''}`);
  const itemTokenSet = new Set(itemTokens);

  let sharedWords = 0;
  let sharedBrands = 0;
  for (const tok of rowTokens) {
    if (itemTokenSet.has(tok)) {
      sharedWords++;
      if (BRAND_WORDS.has(tok)) sharedBrands++;
    }
  }

  const wordRecall = rowTokens.length > 0 ? sharedWords / rowTokens.length : 0;
  const wordPrecision = itemTokens.length > 0 ? sharedWords / itemTokens.length : 0;
  const wordF1 =
    wordRecall + wordPrecision > 0
      ? (2 * wordRecall * wordPrecision) / (wordRecall + wordPrecision)
      : 0;

  const priceMatchesExact =
    row.price !== null &&
    item.resaleValue > 0 &&
    Math.abs(row.price - Number(item.resaleValue)) <= 0.05;

  for (const rCode of row.skuCandidates) {
    if (primaryCodes.includes(rCode)) {
      return {
        score: 200 + sharedWords * 5 + (item.status === 'Active' ? 15 : 0),
        reason: `Exact SKU/Model match (${rCode})`,
      };
    }
  }

  for (const pref of row.prefixSkuCandidates) {
    if (primaryCodes.some((c) => c.startsWith(pref)) && sharedWords >= 2) {
      return {
        score: 165 + sharedWords * 5 + (item.status === 'Active' ? 15 : 0),
        reason: `SKU prefix + description match (${pref}...)`,
      };
    }
  }

  for (const rCode of row.skuCandidates) {
    if (rCode.length >= 6) {
      const near = primaryCodes.find((c) => c.length >= 6 && editDistanceOneOrLess(rCode, c));
      if (near && sharedWords >= 2) {
        return {
          score: 160 + sharedWords * 5 + (item.status === 'Active' ? 15 : 0),
          reason: `Model # match (${rCode} ≈ ${near})`,
        };
      }
    }
  }

  if (sharedWords >= 2) {
    let descScore = wordF1 * 100 + sharedWords * 6 + sharedBrands * 14;
    if (priceMatchesExact) descScore += 26;
    if (item.status === 'Active') descScore += 8;

    if (descScore >= 68 && (sharedWords >= 3 || (sharedWords >= 2 && priceMatchesExact))) {
      return {
        score: descScore,
        reason: priceMatchesExact
          ? `Description + exact price ($${row.price?.toFixed(2)}) match`
          : `Product description match (${sharedWords} key terms)`,
      };
    }
  }

  return { score: 0, reason: '' };
}

function shouldKeepExistingTitle(rawCsvDesc: string, existingName: string): boolean {
  const trimmed = (rawCsvDesc || '').trim();
  if (!trimmed) return true;
  if (
    trimmed.length <= 15 &&
    trimmed === trimmed.toLowerCase() &&
    existingName.length > trimmed.length + 5
  ) {
    return true;
  }
  return false;
}

function cleanDisplayDescription(rawCsvDesc: string): string {
  return rawCsvDesc.replace(/\s*\(\d+\s*of\s*\d+\)\s*$/i, '').trim();
}

function buildGeneratedSku(desc: string, index: number): string {
  const words = tokenizeDescription(desc);
  const prefix = words
    .slice(0, 2)
    .map((w) => w.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 4))
    .filter(Boolean)
    .join('-');
  return `${prefix || 'BOOTH'}-${100 + index}`;
}

export function reconcileAuditCsvList(
  csvText: string,
  existingItems: PalletItem[],
  _pallets: Pallet[],
  options: ReconcileAuditCsvOptions = {}
): CsvAuditReconciliationResult {
  const { rows, detectedBooth } = parseAuditCsvText(csvText);
  const boothNumber =
    normalizeBoothNumber(options.boothNumber || detectedBooth || '713-CRA') || '713-CRA';
  const unlistedAction: UnlistedAuditAction = options.unlistedAction || 'mark_sold';
  const createMissingItems = options.createMissingItems !== false;
  const nowIso = options.nowIso || new Date().toISOString();
  const dateLabel = new Date(nowIso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const marker = options.auditTagMarker ? `${options.auditTagMarker} ` : '';

  const targetPalletId = options.targetPalletId;
  const fallbackPalletId = targetPalletId || options.defaultPalletId || 'general';
  const allowLegacy713Alias = options.allowLegacy713Alias !== false;

  // Enforce scopeToBoothOnly in BOTH Step 1 candidate matching AND Step 2 unlisted detection
  const isItemInScope = (item: PalletItem): boolean => {
    if (targetPalletId && item.palletId !== targetPalletId) return false;
    if (options.scopeToBoothOnly) {
      return isItemInBoothScope(item.boothNumber, boothNumber, { allowLegacy713Alias });
    }
    return true;
  };

  const inScopeItems: PalletItem[] = [];
  const outOfScopeItems: PalletItem[] = [];
  for (const item of existingItems) {
    if (isItemInScope(item)) inScopeItems.push(item);
    else outOfScopeItems.push(item);
  }

  const claimedItemIds = new Set<string>();
  const matchedActiveRootKeys = new Set<string>();
  const workingItemsMap = new Map<string, PalletItem>();
  inScopeItems.forEach((item) => {
    workingItemsMap.set(item.id, { ...item });
  });
  const extraSplitItems: PalletItem[] = [];
  const matchDetails: AuditCsvMatchDetail[] = [];

  let matchedExistingCount = 0;
  let restoredFromInactiveCount = 0;
  let createdNewCount = 0;
  let newlyMarkedSoldUnits = 0;
  let newlyMarkedStolenUnits = 0;
  let newlyMarkedDamagedUnits = 0;
  let newlyMarkedLostUnits = 0;
  let priceUpdatedCount = 0;
  let qtyAdjustedCount = 0;

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];

    let bestItem: PalletItem | undefined;
    let bestScore = 0;
    let bestReason = '';

    for (const candidate of workingItemsMap.values()) {
      if (claimedItemIds.has(candidate.id)) continue;
      const { score, reason } = scoreCandidateMatch(row, candidate);
      if (score > bestScore) {
        bestScore = score;
        bestItem = candidate;
        bestReason = reason;
      }
    }

    if (bestItem && bestScore >= 68) {
      claimedItemIds.add(bestItem.id);
      const rootId = bestItem.rootId || getItemRootId(bestItem) || bestItem.id;
      const itemNormBoothKey = rawNormalizeBoothForKey(bestItem.boothNumber || boothNumber);
      // Booth-aware rootKey prevents a match in Booth A from marking Booth B's sibling as matched
      const rootKey = `${bestItem.palletId}___${rootId}___${itemNormBoothKey}`;
      matchedActiveRootKeys.add(rootKey);

      const prevQty = Math.max(1, Number(bestItem.quantity) || 1);
      const prevPrice = Number(bestItem.resaleValue) || 0;
      const nextPrice = row.price !== null ? row.price : prevPrice;
      if (row.price !== null && Math.abs(nextPrice - prevPrice) >= 0.01) {
        priceUpdatedCount++;
      }
      if (prevQty !== row.qty) {
        qtyAdjustedCount++;
      }

      const cleanedDesc = cleanDisplayDescription(row.rawDescription);
      const nextName = shouldKeepExistingTitle(cleanedDesc, bestItem.name)
        ? bestItem.name
        : cleanedDesc || bestItem.name;

      const { exact: csvExactCodes, displayModel } = extractSkuTokens(row.rawSku);
      let nextSku = getBaseSku(bestItem.sku);
      if (
        csvExactCodes.length > 0 &&
        (nextSku === 'PVL-FLT' || nextSku === 'ITEM' || nextSku === 'NONE') &&
        row.rawSku
      ) {
        const primaryToken = row.rawSku
          .replace(/^sku\s*:\s*/i, '')
          .split(/[(\/,;]/)[0]
          .trim();
        if (primaryToken && primaryToken.length <= 40) {
          nextSku = primaryToken;
        }
      }
      const nextModelNumber = displayModel || bestItem.modelNumber || undefined;
      const isBoothDealNote = /^booth deal:/i.test(row.reference);
      const refSuffix = row.reference && !isBoothDealNote ? ` (Ref: ${row.reference})` : '';
      const cleanedFleaNotes = isBoothDealNote
        ? row.reference.replace(/^booth deal:\s*/i, '').trim()
        : /\b(unit|units)\s+lost\b|\bloss\)/i.test(bestItem.fleaMarketNotes || '')
          ? ''
          : bestItem.fleaMarketNotes || '';

      const preservedBooth = bestItem.boothNumber || boothNumber;

      if (bestItem.status === 'Active') {
        matchedExistingCount++;
        let soldDelta = 0;

        if (prevQty > row.qty) {
          soldDelta = prevQty - row.qty;
          newlyMarkedSoldUnits += soldDelta;

          const unitSoldPrice =
            nextPrice >= (Number(bestItem.costBasis) || 0) && nextPrice > 0
              ? nextPrice
              : prevPrice > 0
                ? prevPrice
                : nextPrice;

          extraSplitItems.push(
            ensureSoldDate(
              {
                ...bestItem,
                id: `${rootId}-sold-${idx}`,
                rootId,
                sku: `${nextSku}-SOLD`,
                name: nextName,
                modelNumber: nextModelNumber,
                boothNumber: preservedBooth,
                quantity: soldDelta,
                status: 'Sold',
                soldPrice: unitSoldPrice,
                dateUpdated: nowIso,
                auditNotes: `${marker}Audit on ${dateLabel}: ${soldDelta} of ${prevQty} unit(s) no longer in Booth #${boothNumber}; marked Sold.`,
              },
              nowIso
            )
          );
        }

        workingItemsMap.set(bestItem.id, {
          ...bestItem,
          rootId,
          sku: nextSku,
          name: nextName,
          modelNumber: nextModelNumber,
          boothNumber: preservedBooth,
          fleaMarketNotes: cleanedFleaNotes,
          quantity: row.qty,
          resaleValue: nextPrice,
          status: 'Active',
          soldPrice: null,
          dateSold: undefined,
          dateUpdated: nowIso,
          auditNotes: `${marker}Verified in Booth #${boothNumber} on ${dateLabel}: Qty ${row.qty} @ $${nextPrice.toFixed(2)}${
            isBoothDealNote ? ` (${cleanedFleaNotes})` : ''
          }${refSuffix}.`,
        });

        matchDetails.push({
          row,
          matchType: 'matched_active',
          matchedItem: bestItem,
          previousQty: prevQty,
          newQty: row.qty,
          soldDeltaQty: soldDelta,
          previousPrice: prevPrice,
          newPrice: nextPrice,
          matchReason: bestReason,
        });
      } else {
        restoredFromInactiveCount++;
        const prevStatus = bestItem.status;

        if (prevQty > row.qty) {
          const remainInactive = prevQty - row.qty;
          extraSplitItems.push({
            ...bestItem,
            id: `${rootId}-${prevStatus.toLowerCase()}-rem-${idx}`,
            rootId,
            quantity: remainInactive,
            dateUpdated: nowIso,
          });
        }

        workingItemsMap.set(bestItem.id, {
          ...bestItem,
          rootId,
          sku: nextSku,
          name: nextName,
          modelNumber: nextModelNumber,
          boothNumber: preservedBooth,
          fleaMarketNotes: cleanedFleaNotes,
          quantity: row.qty,
          resaleValue: nextPrice,
          status: 'Active',
          soldPrice: null,
          dateSold: undefined,
          dateUpdated: nowIso,
          auditNotes: `${marker}Restored from ${prevStatus} to Active during Booth #${boothNumber} audit on ${dateLabel} (Qty ${row.qty} @ $${nextPrice.toFixed(2)})${refSuffix}.`,
        });

        matchDetails.push({
          row,
          matchType: 'restored_to_active',
          matchedItem: bestItem,
          previousQty: prevQty,
          newQty: row.qty,
          soldDeltaQty: 0,
          previousPrice: prevPrice,
          newPrice: nextPrice,
          matchReason: `${bestReason} (Restored from ${prevStatus})`,
        });
      }
    } else if (createMissingItems) {
      createdNewCount++;
      const cleanedDesc = cleanDisplayDescription(row.rawDescription) || 'Booth Inventory Item';
      const { displayModel } = extractSkuTokens(row.rawSku);
      const rawCleanSku = row.rawSku
        .replace(/^sku\s*:\s*/i, '')
        .split(/[(\/,;]/)[0]
        .trim();
      const validSku =
        rawCleanSku && !/^[-—–]+$/.test(rawCleanSku) && !rawCleanSku.includes('...')
          ? rawCleanSku
          : buildGeneratedSku(cleanedDesc, idx + 1);

      const newPrice = row.price ?? 0;
      const estimatedMsrp = newPrice > 0 ? Math.round((newPrice / 0.7) * 100) / 100 : 0;
      const newId = `item-audit-${Date.now()}-${idx}`;

      const newItem: PalletItem = {
        id: newId,
        rootId: newId,
        palletId: fallbackPalletId,
        sku: validSku,
        name: cleanedDesc,
        description: cleanedDesc,
        msrp: estimatedMsrp,
        costBasis: 0,
        resaleValue: newPrice,
        soldPrice: null,
        status: 'Active',
        imageUrl: '',
        driveFileId: null,
        dateAdded: nowIso,
        dateUpdated: nowIso,
        fleaMarketNotes: '',
        boothNumber,
        auditNotes: `${marker}Added as Active stock during Booth #${boothNumber} CSV audit on ${dateLabel}${
          row.reference ? ` (Ref: ${row.reference})` : ''
        }.`,
        ebayListing: '',
        facebookListing: '',
        quantity: row.qty,
        condition: 'New',
        modelNumber: displayModel || undefined,
      };

      extraSplitItems.push(newItem);
      matchDetails.push({
        row,
        matchType: 'created_new',
        matchedItem: newItem,
        newQty: row.qty,
        soldDeltaQty: 0,
        newPrice,
        matchReason: 'New booth item added from audit list',
      });
    } else {
      matchDetails.push({
        row,
        matchType: 'skipped_unmatched',
        newQty: row.qty,
        soldDeltaQty: 0,
        newPrice: row.price ?? 0,
        matchReason: 'Unmatched row (skipped)',
      });
    }
  }

  // Step 2: Handle all Active items in scope that were NOT on the uploaded booth list
  const unlistedItems: UnlistedActiveSummary[] = [];
  for (const [id, item] of workingItemsMap.entries()) {
    if (claimedItemIds.has(id)) continue;
    if (item.status !== 'Active') continue;

    if (
      options.scopeToBoothOnly &&
      !isItemInBoothScope(item.boothNumber, boothNumber, { allowLegacy713Alias })
    ) {
      continue;
    }

    const rootId = item.rootId || getItemRootId(item) || item.id;
    const itemNormBoothKey = rawNormalizeBoothForKey(item.boothNumber || boothNumber);
    const rootKey = `${item.palletId}___${rootId}___${itemNormBoothKey}`;
    if (matchedActiveRootKeys.has(rootKey)) continue;

    const itemQty = Math.max(1, Number(item.quantity) || 1);
    const cleanSku = getBaseSku(item.sku);

    unlistedItems.push({
      item,
      qtyMarked: itemQty,
      actionApplied: unlistedAction,
    });

    const resolvedItemBooth = (item.boothNumber || '').trim() || boothNumber;

    if (unlistedAction === 'mark_sold') {
      newlyMarkedSoldUnits += itemQty;
      workingItemsMap.set(
        id,
        ensureSoldDate(
          {
            ...item,
            rootId,
            sku: `${cleanSku}-SOLD`,
            status: 'Sold',
            boothNumber: resolvedItemBooth,
            soldPrice: item.soldPrice ?? item.resaleValue ?? 0,
            dateUpdated: nowIso,
            auditNotes: `${marker}Not present in Booth #${boothNumber} audit list on ${dateLabel}; marked Sold.`,
          },
          nowIso
        )
      );
    } else if (unlistedAction === 'mark_stolen' || unlistedAction === 'mark_lost') {
      newlyMarkedStolenUnits += itemQty;
      newlyMarkedLostUnits += itemQty;
      workingItemsMap.set(id, {
        ...item,
        rootId,
        sku: `${cleanSku}-STOLEN`,
        status: 'Stolen',
        boothNumber: resolvedItemBooth,
        soldPrice: null,
        dateSold: undefined,
        dateUpdated: nowIso,
        auditNotes: `${marker}Not present in Booth #${boothNumber} audit list on ${dateLabel}; marked Stolen.`,
      });
    } else if (unlistedAction === 'mark_damaged') {
      newlyMarkedDamagedUnits += itemQty;
      newlyMarkedLostUnits += itemQty;
      workingItemsMap.set(id, {
        ...item,
        rootId,
        sku: `${cleanSku}-DAMAGED`,
        status: 'Damaged',
        condition: 'Damaged',
        boothNumber: resolvedItemBooth,
        soldPrice: null,
        dateSold: undefined,
        dateUpdated: nowIso,
        auditNotes: `${marker}Not present in Booth #${boothNumber} sellable audit list on ${dateLabel}; marked Damaged.`,
      });
    }
  }

  const combinedInScope = cleanAndDeduplicateItems([
    ...Array.from(workingItemsMap.values()),
    ...extraSplitItems,
  ]);
  const finalAllItems = [...outOfScopeItems, ...combinedInScope];

  const activeAfter = combinedInScope.filter((i) => i.status === 'Active');
  const totalActiveListingsAfter = activeAfter.length;
  const totalActiveUnitsAfter = activeAfter.reduce(
    (s, i) => s + Math.max(1, Number(i.quantity) || 1),
    0
  );
  const totalDamagedUnitsAfter = combinedInScope
    .filter((i) => i.status === 'Damaged')
    .reduce((s, i) => s + Math.max(1, Number(i.quantity) || 1), 0);
  const totalStolenUnitsAfter = combinedInScope
    .filter((i) => i.status === 'Stolen' || i.status === 'Lost')
    .reduce((s, i) => s + Math.max(1, Number(i.quantity) || 1), 0);

  const actionNote =
    unlistedAction === 'mark_sold'
      ? `Marked ${newlyMarkedSoldUnits} unlisted/missing unit(s) as Sold.`
      : unlistedAction === 'mark_stolen' || unlistedAction === 'mark_lost'
        ? `Marked ${newlyMarkedStolenUnits} unlisted/missing unit(s) as Stolen.`
        : unlistedAction === 'mark_damaged'
          ? `Marked ${newlyMarkedDamagedUnits} unlisted/missing unit(s) as Damaged.`
          : `Kept ${unlistedItems.length} unlisted Active listing(s) unchanged.`;

  const titlePrefix = options.auditTitle || `Booth #${boothNumber} CSV List Audit`;
  const scopeNote = options.scopeToBoothOnly ? ` (scoped strictly to Booth #${boothNumber})` : '';
  const auditLog: AuditLog = {
    id: options.auditId || `audit-csv-${Date.now()}`,
    palletId: targetPalletId || 'master-dashboard',
    date: nowIso,
    itemsScanned: totalActiveListingsAfter,
    itemsLost: totalDamagedUnitsAfter,
    itemsDamaged: totalDamagedUnitsAfter,
    itemsStolen: totalStolenUnitsAfter,
    ...(boothNumber ? { boothNumber } : {}),
    notes: `${titlePrefix}${scopeNote}: Verified ${totalActiveListingsAfter} listings (${totalActiveUnitsAfter} Active units in Booth #${boothNumber}; ${matchedExistingCount} matched, ${restoredFromInactiveCount} restored, ${createdNewCount} added). ${actionNote}`,
  };

  return {
    parsedRows: rows,
    matchDetails,
    unlistedItems,
    updatedItems: finalAllItems,
    auditLog,
    detectedBoothNumber: boothNumber,
    stats: {
      csvRowCount: rows.length,
      totalActiveListingsAfter,
      totalActiveUnitsAfter,
      matchedExistingCount,
      restoredFromInactiveCount,
      createdNewCount,
      unlistedActiveItemsCount: unlistedItems.length,
      newlyMarkedSoldUnits,
      newlyMarkedStolenUnits,
      newlyMarkedDamagedUnits,
      newlyMarkedLostUnits,
      priceUpdatedCount,
      qtyAdjustedCount,
    },
  };
}
