import { useState, useEffect, useMemo, useCallback } from 'react';
import type {
  BoothDisambiguationResult,
  Pallet,
  PalletItem,
  SalesExpenseEntry,
  StoreLocation,
} from '../types';

export type { StoreLocation };

const STORE_DIRECTORY_STORAGE_KEY = 'neon_pallets_store_directory_v1';
const STORE_DIRECTORY_EVENT = 'neon-pallets-store-directory-updated';

export const DEFAULT_STORE_LOCATIONS: StoreLocation[] = [
  {
    boothNumber: '713-CRA',
    storeName: "Trader Buck's — Crawfordsville",
    address: 'Crawfordsville, IN',
    notes: 'Primary vendor booth — Crawfordsville (legacy #713)',
    locationCode: 'CRA',
  },
  {
    boothNumber: '713-LAF',
    storeName: "Trader Buck's — Lafayette",
    address: '1400 Teal Rd, Lafayette, IN 47905',
    notes: 'Vendor booth — Lafayette',
    locationCode: 'LAF',
  },
];

/**
 * Normalizes a booth string by trimming prefixes ("Booth #", "Vendor #", "Store #", "#")
 * and collapsing Unassigned/Warehouse labels to ''.
 * Preserves '713', '713-CRA', and '713-LAF' verbatim (never rewrites '713' -> '713-CRA').
 */
export function normalizeBoothNumber(val?: string | null): string {
  if (!val) return '';
  const trimmed = String(val).trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (
    lower === 'unassigned' ||
    lower === 'warehouse' ||
    lower === 'none' ||
    lower === 'unassigned / warehouse' ||
    lower === 'unassigned backstock'
  ) {
    return '';
  }
  const stripped = trimmed
    .replace(/^(?:booth|vendor|store)\s*#?\s*/i, '')
    .replace(/^#+\s*/, '')
    .trim();
  return stripped.slice(0, 64);
}

/**
 * Strict booth alias group helper:
 * Bare '713' maps ONLY to the primary/legacy Crawfordsville group ('713-cra')
 * and NEVER matches '713-LAF' or any user-added '713-<NEW>' location.
 */
export function getBoothAliasGroup(val?: string | null): string {
  const norm = normalizeBoothNumber(val);
  if (!norm) return '';
  const lower = norm.toLowerCase();
  if (lower === '713') {
    return '713-cra';
  }
  return lower;
}

/**
 * Strict multi-booth comparison for reconciliation and booth audits.
 * - Unassigned items (empty itemBooth) are NOT considered explicitly different.
 * - Bare '713' belongs exclusively to the '713-CRA' alias group when allowLegacy713Alias !== false.
 * - '713-LAF' and any '713-<NEW>' never match '713' or '713-CRA'.
 */
export function areBoothsExplicitlyDifferent(
  targetBooth?: string | null,
  itemBooth?: string | null,
  options?: { allowLegacy713Alias?: boolean }
): boolean {
  const normTarget = normalizeBoothNumber(targetBooth);
  const normItem = normalizeBoothNumber(itemBooth);
  if (!normTarget || !normItem) return false;

  const allowAlias = options?.allowLegacy713Alias !== false;
  if (allowAlias) {
    return getBoothAliasGroup(normTarget) !== getBoothAliasGroup(normItem);
  }
  return normTarget.toLowerCase() !== normItem.toLowerCase();
}

/**
 * Returns true if an item belongs to `targetBooth` (strictly respecting multi-booth isolation).
 */
export function isItemInBoothScope(
  itemBooth: string | undefined | null,
  targetBooth: string | undefined | null,
  options?: { allowLegacy713Alias?: boolean }
): boolean {
  const normTarget = normalizeBoothNumber(targetBooth);
  const normItem = normalizeBoothNumber(itemBooth);
  if (!normTarget) return !normItem;
  if (!normItem) return false;
  return !areBoothsExplicitlyDifferent(normTarget, normItem, options);
}

/**
 * Splits a location-qualified booth key like "713-LAF" or "LAF-713" into its cashier-facing
 * booth number ("713") and short location code ("LAF"). Plain keys like "713" return { numericBooth: "713", locationCode: "" }.
 */
export function parseBoothKey(
  val?: string | null
): { raw: string; numericBooth: string; locationCode: string } {
  const norm = normalizeBoothNumber(val);
  if (!norm) return { raw: '', numericBooth: '', locationCode: '' };

  const suffixMatch = norm.match(/^(\d+[A-Za-z]?)[-\s_]+([A-Za-z0-9]{1,24})$/);
  if (suffixMatch) {
    return {
      raw: norm,
      numericBooth: suffixMatch[1],
      locationCode: suffixMatch[2].toUpperCase(),
    };
  }

  const prefixMatch = norm.match(/^([A-Za-z]{2,24})[-\s_]+(\d+[A-Za-z]?)$/);
  if (prefixMatch) {
    return {
      raw: norm,
      numericBooth: prefixMatch[2],
      locationCode: prefixMatch[1].toUpperCase(),
    };
  }

  return { raw: norm, numericBooth: norm, locationCode: '' };
}

/**
 * Builds a short 3-4 letter city/branch code from a store name or address (e.g. "Lafayette" -> "LAF").
 */
export function deriveLocationCode(cityOrName?: string | null): string {
  const clean = String(cityOrName || '')
    .replace(/trader\s*buck'?s?/gi, '')
    .replace(/\b(?:booth|store|market|location|in|indiana)\b/gi, '')
    .replace(/[^a-zA-Z\s]/g, ' ')
    .trim();

  const tokens = clean.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return 'LOC2';
  const primary = tokens[0].toUpperCase();
  return primary.slice(0, 3);
}

/**
 * Suggests a unique location-qualified booth key (e.g. "713-LAF") when a booth number already exists at another store.
 */
export function suggestUniqueBoothKey(
  boothNumber: string,
  storeName: string,
  address: string,
  existingStores: StoreLocation[]
): string {
  const parsed = parseBoothKey(boothNumber);
  const baseBooth = parsed.numericBooth || normalizeBoothNumber(boothNumber);
  if (!baseBooth) return '';

  const code = parsed.locationCode || deriveLocationCode(address || storeName);
  const candidate = `${baseBooth}-${code}`;
  const existingKeys = new Set(existingStores.map((s) => s.boothNumber.toLowerCase()));
  if (!existingKeys.has(candidate.toLowerCase())) {
    return candidate;
  }

  let n = 2;
  while (existingKeys.has(`${candidate}${n}`.toLowerCase())) {
    n++;
  }
  return `${candidate}${n}`;
}

export function loadSavedStoreLocations(): StoreLocation[] {
  if (typeof window === 'undefined') return [...DEFAULT_STORE_LOCATIONS];
  try {
    const raw = window.localStorage.getItem(STORE_DIRECTORY_STORAGE_KEY);
    if (!raw) return [...DEFAULT_STORE_LOCATIONS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_STORE_LOCATIONS];
    const cleaned: StoreLocation[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      const rawNorm = normalizeBoothNumber(entry?.boothNumber);
      if (!rawNorm) continue;
      const boothNumber = rawNorm === '713' ? '713-CRA' : rawNorm;
      if (seen.has(boothNumber.toLowerCase())) continue;
      seen.add(boothNumber.toLowerCase());
      const parsedKey = parseBoothKey(boothNumber);
      cleaned.push({
        boothNumber,
        storeName:
          boothNumber === '713-CRA' &&
          (!entry?.storeName || /^trader\s*buck'?s?$/i.test(String(entry.storeName).trim()))
            ? "Trader Buck's — Crawfordsville"
            : String(entry?.storeName || '').trim().slice(0, 120),
        address:
          boothNumber === '713-CRA' && !String(entry?.address || '').trim()
            ? 'Crawfordsville, IN'
            : String(entry?.address || '').trim().slice(0, 240),
        notes: String(entry?.notes || '').trim().slice(0, 300),
        locationCode:
          String(entry?.locationCode || parsedKey.locationCode || '')
            .trim()
            .toUpperCase()
            .slice(0, 12) || undefined,
      });
    }
    return cleaned.length > 0 ? cleaned : [...DEFAULT_STORE_LOCATIONS];
  } catch {
    return [...DEFAULT_STORE_LOCATIONS];
  }
}

export function saveStoreLocations(stores: StoreLocation[]): StoreLocation[] {
  const cleaned: StoreLocation[] = [];
  const seen = new Set<string>();
  for (const entry of stores) {
    const rawNorm = normalizeBoothNumber(entry.boothNumber);
    if (!rawNorm) continue;
    const boothNumber = rawNorm === '713' ? '713-CRA' : rawNorm;
    if (seen.has(boothNumber.toLowerCase())) continue;
    seen.add(boothNumber.toLowerCase());
    const parsedKey = parseBoothKey(boothNumber);
    cleaned.push({
      boothNumber,
      storeName: String(entry.storeName || '').trim().slice(0, 120),
      address: String(entry.address || '').trim().slice(0, 240),
      notes: String(entry.notes || '').trim().slice(0, 300),
      locationCode:
        String(entry.locationCode || parsedKey.locationCode || '')
          .trim()
          .toUpperCase()
          .slice(0, 12) || undefined,
    });
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORE_DIRECTORY_STORAGE_KEY, JSON.stringify(cleaned));
      window.dispatchEvent(new Event(STORE_DIRECTORY_EVENT));
    } catch {
      // Ignore storage quota errors
    }
  }
  return cleaned;
}

export function upsertStoreLocation(
  entry: Partial<StoreLocation> & { boothNumber: string },
  currentStores?: StoreLocation[]
): StoreLocation[] {
  const rawNorm = normalizeBoothNumber(entry.boothNumber);
  const existing = currentStores ? [...currentStores] : loadSavedStoreLocations();
  if (!rawNorm) return existing;

  const boothNumber = rawNorm === '713' ? '713-CRA' : rawNorm;
  const parsedKey = parseBoothKey(boothNumber);
  const idx = existing.findIndex(
    (s) => s.boothNumber.toLowerCase() === boothNumber.toLowerCase()
  );

  if (idx >= 0) {
    const prev = existing[idx];
    const next = [...existing];
    next[idx] = {
      boothNumber,
      storeName:
        entry.storeName !== undefined ? String(entry.storeName).trim() : prev.storeName,
      address: entry.address !== undefined ? String(entry.address).trim() : prev.address,
      notes: entry.notes !== undefined ? String(entry.notes).trim() : prev.notes,
      locationCode:
        entry.locationCode !== undefined
          ? String(entry.locationCode).trim().toUpperCase() || undefined
          : prev.locationCode || parsedKey.locationCode || undefined,
    };
    return saveStoreLocations(next);
  }

  return saveStoreLocations([
    ...existing,
    {
      boothNumber,
      storeName: String(entry.storeName || '').trim(),
      address: String(entry.address || '').trim(),
      notes: String(entry.notes || '').trim(),
      locationCode:
        String(entry.locationCode || parsedKey.locationCode || '')
          .trim()
          .toUpperCase() || undefined,
    },
  ]);
}

export function removeStoreLocation(
  boothNumber: string,
  currentStores?: StoreLocation[]
): StoreLocation[] {
  const norm = normalizeBoothNumber(boothNumber).toLowerCase();
  const existing = currentStores ? [...currentStores] : loadSavedStoreLocations();
  const filtered = existing.filter((s) => s.boothNumber.toLowerCase() !== norm);
  return saveStoreLocations(filtered);
}

/**
 * Auto-discovers booths/stores across saved stores, pallets, items, and salesLedger.
 * Maps bare legacy '713' discovery cleanly to '713-CRA' in the directory while preserving
 * all item/pallet records untouched.
 */
export function getMergedStoreLocations(
  savedStores: StoreLocation[] = [],
  pallets: Pallet[] = [],
  items: PalletItem[] = [],
  salesLedger: SalesExpenseEntry[] = []
): StoreLocation[] {
  const map = new Map<string, StoreLocation>();

  const registerDiscoveredBooth = (
    rawBooth: string | undefined | null,
    addressHint?: string
  ) => {
    const norm = normalizeBoothNumber(rawBooth);
    if (!norm) return;
    const canonical = norm === '713' ? '713-CRA' : norm;
    const key = canonical.toLowerCase();
    const parsedKey = parseBoothKey(canonical);

    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        boothNumber: canonical,
        storeName:
          canonical === '713-CRA'
            ? "Trader Buck's — Crawfordsville"
            : parsedKey.locationCode === 'LAF'
              ? "Trader Buck's — Lafayette"
              : `Booth #${canonical}`,
        address:
          String(addressHint || '').trim() ||
          (canonical === '713-CRA'
            ? 'Crawfordsville, IN'
            : parsedKey.locationCode === 'LAF'
              ? '1400 Teal Rd, Lafayette, IN 47905'
              : ''),
        notes: canonical === '713-CRA' ? 'Primary vendor booth — Crawfordsville (legacy #713)' : '',
        locationCode: parsedKey.locationCode || undefined,
      });
    } else if (!existing.address && addressHint) {
      map.set(key, {
        ...existing,
        address: String(addressHint).trim(),
      });
    }
  };

  for (const s of savedStores) {
    const norm = normalizeBoothNumber(s.boothNumber);
    if (!norm) continue;
    const canonical = norm === '713' ? '713-CRA' : norm;
    const parsedKey = parseBoothKey(canonical);
    map.set(canonical.toLowerCase(), {
      ...s,
      boothNumber: canonical,
      locationCode: s.locationCode || parsedKey.locationCode || undefined,
    });
  }

  for (const p of pallets) {
    registerDiscoveredBooth(p.boothNumber, p.storeLocation);
  }

  for (const item of items) {
    registerDiscoveredBooth(item.boothNumber);
  }

  for (const entry of salesLedger) {
    registerDiscoveredBooth(entry.boothNumber);
  }

  if (!map.has('713-cra')) {
    map.set('713-cra', DEFAULT_STORE_LOCATIONS[0]);
  }
  if (!map.has('713-laf') && !map.has('713-lafayette')) {
    map.set('713-laf', DEFAULT_STORE_LOCATIONS[1]);
  }

  return Array.from(map.values()).sort((a, b) =>
    a.boothNumber.localeCompare(b.boothNumber, undefined, { numeric: true })
  );
}

export function formatBoothOptionLabel(
  storeOrBooth: StoreLocation | string,
  stores: StoreLocation[] = []
): string {
  if (typeof storeOrBooth === 'string') {
    const norm = normalizeBoothNumber(storeOrBooth);
    if (!norm) return 'Unassigned Backstock';
    const found = stores.find(
      (s) =>
        s.boothNumber.toLowerCase() === norm.toLowerCase() ||
        getBoothAliasGroup(s.boothNumber) === getBoothAliasGroup(norm)
    );
    if (found) {
      return formatBoothOptionLabel(found);
    }
    const parsed = parseBoothKey(norm);
    return parsed.locationCode
      ? `Booth #${parsed.numericBooth} (${parsed.locationCode})`
      : `Booth #${norm}`;
  }
  const parsed = parseBoothKey(storeOrBooth.boothNumber);
  const head = parsed.locationCode
    ? `Booth #${parsed.numericBooth} (${parsed.locationCode})`
    : `Booth #${storeOrBooth.boothNumber}`;
  const parts = [head];
  if (storeOrBooth.storeName) parts.push(storeOrBooth.storeName);
  if (storeOrBooth.address) parts.push(`(${storeOrBooth.address})`);
  return parts.join(' — ');
}

export function formatBoothShortLabel(
  boothNumber?: string | null,
  stores: StoreLocation[] = []
): string {
  const norm = normalizeBoothNumber(boothNumber);
  if (!norm) return 'Unassigned Backstock';
  const match = stores.find(
    (s) =>
      s.boothNumber.toLowerCase() === norm.toLowerCase() ||
      getBoothAliasGroup(s.boothNumber) === getBoothAliasGroup(norm)
  );
  const parsed = parseBoothKey(norm);
  const head = parsed.locationCode
    ? `Booth #${parsed.numericBooth} (${parsed.locationCode})`
    : `Booth #${norm}`;
  if (match?.storeName) {
    return `${head} · ${match.storeName}`;
  }
  return head;
}

function getLocationHintsForStore(store: StoreLocation): string[] {
  const parsed = parseBoothKey(store.boothNumber);
  const ignore = new Set([
    'trader',
    'bucks',
    'buck',
    'booth',
    'store',
    'market',
    'indiana',
    'wholesale',
    'pallet',
    'pallets',
    'legacy',
    'primary',
    'vendor',
    'location',
    'branch',
  ]);
  const hints = new Set<string>();

  // 1. Explicit alpha locationCode (e.g. "CRA", "LAF", "IND")
  const rawCode = (store.locationCode || parsed.locationCode || '').trim();
  if (rawCode.length >= 3 && /[a-zA-Z]{2,}/.test(rawCode)) {
    hints.add(rawCode.toLowerCase());
  }

  // 2. Store name suffix after dash/em-dash (e.g. "Trader Buck's — Lafayette" -> "lafayette")
  const nameStr = String(store.storeName || '').trim();
  const dashSplit = nameStr.split(/[—–-]/);
  const nameSegment = dashSplit.length > 1 ? dashSplit[dashSplit.length - 1] : nameStr;
  for (const tok of nameSegment.toLowerCase().split(/[^a-z]+/)) {
    if (tok.length >= 4 && !ignore.has(tok)) {
      hints.add(tok);
    }
  }

  // 3. City/town segment ONLY from address (e.g. "1400 Teal Rd, Lafayette, IN 47905" -> "lafayette"),
  // never indexing street words like "Teal" or "Bentley".
  const addrParts = String(store.address || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (addrParts.length > 0) {
    const stateIdx = addrParts.findIndex((p) =>
      /^[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/i.test(p)
    );
    let citySegment = '';
    if (stateIdx > 0) {
      citySegment = addrParts[stateIdx - 1];
    } else if (addrParts.length === 1 && !/^\d/.test(addrParts[0])) {
      citySegment = addrParts[0];
    }
    if (citySegment && !/^\d/.test(citySegment)) {
      for (const tok of citySegment.toLowerCase().split(/[^a-z]+/)) {
        if (tok.length >= 4 && !ignore.has(tok)) {
          hints.add(tok);
        }
      }
    }
  }

  return Array.from(hints);
}

/**
 * Splits multi-line CSV / statement text into header/metadata/non-item lines vs Item Sale lines
 * so product descriptions in Item Sale rows don't override Rent/Fee/header location hints.
 */
function partitionNonItemAndItemText(text: string): { priorityText: string; fallbackText: string } {
  const lines = String(text || '').split(/\r?\n/);
  const priorityLines: string[] = [];
  const itemLines: string[] = [];
  for (const line of lines) {
    if (/^\s*"?\d{4}-\d{1,2}-\d{1,2}[^,]*,\s*"?item\s*sale"?\s*,/i.test(line)) {
      itemLines.push(line);
    } else {
      priorityLines.push(line);
    }
  }
  return {
    priorityText: priorityLines.join('\n'),
    fallbackText: itemLines.join('\n'),
  };
}

/**
 * Resolves booth/location from text + filename, explicitly surfacing ambiguity when a bare
 * numeric booth (e.g. "Vendor 713") matches 2+ registered stores without a city/location hint.
 */
export function resolveBoothFromTextWithDisambiguation(
  text?: string | null,
  fileName?: string | null,
  stores: StoreLocation[] = DEFAULT_STORE_LOCATIONS
): BoothDisambiguationResult {
  const combined = `${fileName || ''}\n${text || ''}`.trim();
  if (!combined) {
    return {
      resolvedBooth: '',
      needsDisambiguation: false,
      candidateBooths: [],
      reason: 'No booth text found',
    };
  }
  const { priorityText } = partitionNonItemAndItemText(text || '');
  const priorityCombined = `${fileName || ''}\n${priorityText}`.trim();
  const lowerPriority = priorityCombined.toLowerCase();

  // 1. Exact location-qualified booth key in filename + non-item lines first, then full text
  for (const s of stores) {
    const parsed = parseBoothKey(s.boothNumber);
    if (parsed.locationCode) {
      const escapedKey = s.boothNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b${escapedKey}\\b`, 'i');
      if (re.test(priorityCombined) || re.test(combined)) {
        return {
          resolvedBooth: s.boothNumber,
          needsDisambiguation: false,
          candidateBooths: [s.boothNumber],
          reason: `Matched explicit booth code ${s.boothNumber}`,
        };
      }
    }
  }

  // 2. City / store-name hint from filename + non-item lines (Rent/Fee/headers), NEVER polluted by street names or Item Sale descriptions
  const cityMatches: StoreLocation[] = [];
  for (const s of stores) {
    const hints = getLocationHintsForStore(s);
    if (
      hints.some((hint) =>
        new RegExp(`\\b${hint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lowerPriority)
      )
    ) {
      cityMatches.push(s);
    }
  }
  if (cityMatches.length === 1) {
    return {
      resolvedBooth: cityMatches[0].boothNumber,
      needsDisambiguation: false,
      candidateBooths: [cityMatches[0].boothNumber],
      reason: `Matched location hint for ${cityMatches[0].storeName || cityMatches[0].boothNumber}`,
    };
  }
  if (cityMatches.length > 1) {
    return {
      resolvedBooth: '',
      needsDisambiguation: true,
      candidateBooths: cityMatches.map((c) => c.boothNumber),
      reason: `Multiple locations matched hints (${cityMatches.map((c) => c.boothNumber).join(', ')})`,
    };
  }

  // 3. Bare Vendor/Booth number pattern (e.g. "Vendor 713", "_Vendor_713", "Booth #713")
  const explicitMatch = combined.match(
    /(?:^|[^a-zA-Z0-9])(?:vendor|booth)[_\s#-]*([a-zA-Z0-9][a-zA-Z0-9-]{0,15})(?=$|[^a-zA-Z0-9-])/i
  );
  if (explicitMatch && explicitMatch[1]) {
    const candidate = normalizeBoothNumber(explicitMatch[1]);
    if (candidate && /\d/.test(candidate)) {
      const candidateLower = candidate.toLowerCase();
      // Exact store match first (if candidate is already qualified like 713-LAF)
      const exactStore = stores.find((s) => s.boothNumber.toLowerCase() === candidateLower);
      if (exactStore) {
        return {
          resolvedBooth: exactStore.boothNumber,
          needsDisambiguation: false,
          candidateBooths: [exactStore.boothNumber],
          reason: `Matched registered store ${exactStore.boothNumber}`,
        };
      }

      // Check how many stores share this numeric booth
      const matchingNumericStores = stores.filter(
        (s) => parseBoothKey(s.boothNumber).numericBooth.toLowerCase() === candidateLower
      );
      if (matchingNumericStores.length > 1) {
        return {
          resolvedBooth: '',
          needsDisambiguation: true,
          candidateBooths: matchingNumericStores.map((s) => s.boothNumber),
          reason: `Booth #${candidate} is shared across ${matchingNumericStores.length} locations (${matchingNumericStores.map((s) => s.boothNumber).join(', ')}) without a city hint.`,
        };
      }
      if (matchingNumericStores.length === 1) {
        return {
          resolvedBooth: matchingNumericStores[0].boothNumber,
          needsDisambiguation: false,
          candidateBooths: [matchingNumericStores[0].boothNumber],
          reason: `Matched unique store ${matchingNumericStores[0].boothNumber}`,
        };
      }

      return {
        resolvedBooth: candidate,
        needsDisambiguation: false,
        candidateBooths: [candidate],
        reason: `Detected Booth #${candidate}`,
      };
    }
  }

  // 4. Fallback exact store key anywhere in text
  for (const s of stores) {
    const escaped = s.boothNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(combined)) {
      return {
        resolvedBooth: s.boothNumber,
        needsDisambiguation: false,
        candidateBooths: [s.boothNumber],
        reason: `Matched store key ${s.boothNumber}`,
      };
    }
  }

  return {
    resolvedBooth: '',
    needsDisambiguation: false,
    candidateBooths: [],
    reason: 'No booth detected',
  };
}

export function detectBoothFromText(
  text?: string | null,
  stores: StoreLocation[] = DEFAULT_STORE_LOCATIONS
): string {
  const res = resolveBoothFromTextWithDisambiguation(text, undefined, stores);
  return res.resolvedBooth;
}

export function useStoreDirectory(
  pallets: Pallet[] = [],
  items: PalletItem[] = [],
  salesLedger: SalesExpenseEntry[] = []
) {
  const [savedStores, setSavedStores] = useState<StoreLocation[]>(() =>
    loadSavedStoreLocations()
  );

  useEffect(() => {
    const refresh = () => setSavedStores(loadSavedStoreLocations());
    window.addEventListener(STORE_DIRECTORY_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(STORE_DIRECTORY_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const stores = useMemo(
    () => getMergedStoreLocations(savedStores, pallets, items, salesLedger),
    [savedStores, pallets, items, salesLedger]
  );

  const upsertStore = useCallback(
    (entry: Partial<StoreLocation> & { boothNumber: string }) => {
      const updated = upsertStoreLocation(entry);
      setSavedStores(updated);
      return updated;
    },
    []
  );

  const removeStore = useCallback((boothNumber: string) => {
    const updated = removeStoreLocation(boothNumber);
    setSavedStores(updated);
    return updated;
  }, []);

  return {
    stores,
    savedStores,
    upsertStore,
    removeStore,
  };
}
