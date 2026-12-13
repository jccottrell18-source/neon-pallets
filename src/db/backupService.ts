import {
  cleanAndDeduplicateItems,
  ensureUniqueItemIds,
  getItemRootId,
  type AuditLog,
  type BackupPayload,
  type BackupSummary,
  type MileageLogEntry,
  type Pallet,
  type PalletItem,
  type SafetySnapshotData,
  type SafetySnapshotMeta,
  type SalesAliasRecord,
  type SalesExpenseEntry,
  type StoreLocation,
  type StoredSafetySnapshot,
} from '../types';
import { getMergedStoreLocations } from '../utils/storeDirectory';
import { joinImageUrls, parseImageUrls } from '../utils/imageUtils';
import {
  getAllSafetySnapshots,
  loadFullStateFromDb,
  replaceFullInventoryState,
  replaceSafetySnapshots,
} from './indexedDb';

const MAX_SAFETY_SNAPSHOTS = 8;
const MAX_PINNED_MANUAL_SNAPSHOTS = 2;
const AUTO_SNAPSHOT_INLINE_DATA_URL_LIMIT = 100 * 1024; // 100 KB

export function summarizeInventoryState(state: {
  pallets?: Pallet[];
  items?: PalletItem[];
  salesLedger?: SalesExpenseEntry[];
}): BackupSummary {
  let activeUnits = 0;
  let soldUnits = 0;
  let stolenUnits = 0;
  let damagedUnits = 0;

  for (const item of state.items || []) {
    const qty = Math.max(1, Number(item.quantity) || 1);
    if (item.status === 'Active') activeUnits += qty;
    else if (item.status === 'Sold' || item.status === 'Installed') soldUnits += qty;
    else if (item.status === 'Damaged') damagedUnits += qty;
    else if (item.status === 'Stolen' || item.status === 'Lost') stolenUnits += qty;
  }

  return {
    palletCount: (state.pallets || []).length,
    listingCount: (state.items || []).length,
    activeUnits,
    soldUnits,
    stolenUnits,
    damagedUnits,
    lostUnits: stolenUnits + damagedUnits,
    ledgerCount: (state.salesLedger || []).length,
  };
}

function normalizeAliasesInput(
  rawAliases?: Record<string, string> | SalesAliasRecord[]
): Record<string, string> {
  if (!rawAliases) return {};
  if (Array.isArray(rawAliases)) {
    const out: Record<string, string> = {};
    for (const rec of rawAliases) {
      const key = String(rec?.alias || '').trim().toLowerCase();
      const target = rec?.targetItemId || rec?.targetSku;
      if (key && target) out[key] = target;
    }
    return out;
  }
  if (typeof rawAliases === 'object') {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawAliases)) {
      if (typeof v === 'string' && v.trim()) {
        out[k.trim().toLowerCase()] = v.trim();
      }
    }
    return out;
  }
  return {};
}

function sanitizeImportedItemVerbatim(raw: PalletItem): PalletItem {
  const rootId = raw.rootId || getItemRootId(raw) || raw.id;
  const qty = Number(raw.quantity);
  return {
    ...raw,
    id: String(raw.id || ''),
    rootId,
    palletId: String(raw.palletId || 'general'),
    sku: String(raw.sku ?? ''),
    name: String(raw.name ?? ''),
    description: String(raw.description ?? ''),
    msrp: Number(raw.msrp) || 0,
    costBasis: Number(raw.costBasis) || 0,
    resaleValue: Number(raw.resaleValue) || 0,
    soldPrice:
      raw.soldPrice !== null && raw.soldPrice !== undefined ? Number(raw.soldPrice) : null,
    status: raw.status || 'Active',
    imageUrl: String(raw.imageUrl ?? ''),
    driveFileId: raw.driveFileId ?? null,
    dateAdded: String(raw.dateAdded || new Date().toISOString()),
    dateUpdated: String(raw.dateUpdated || raw.dateAdded || new Date().toISOString()),
    ...(raw.dateSold ? { dateSold: String(raw.dateSold) } : {}),
    fleaMarketNotes: String(raw.fleaMarketNotes ?? ''),
    ...(raw.boothNumber !== undefined ? { boothNumber: String(raw.boothNumber) } : {}),
    auditNotes: String(raw.auditNotes ?? ''),
    ebayListing: String(raw.ebayListing ?? ''),
    facebookListing: String(raw.facebookListing ?? ''),
    quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
  };
}

function sanitizeImportedPalletVerbatim(raw: Pallet): Pallet {
  const { items: _nested, ...rest } = raw;
  return {
    ...rest,
    id: String(raw.id || ''),
    name: String(raw.name || 'Unnamed Lot'),
    purchaseCost: Number(raw.purchaseCost) || 0,
    sheetId: raw.sheetId ?? null,
    ...(raw.invoiceDocuments
      ? {
          invoiceDocuments: raw.invoiceDocuments.map((doc) => ({
            ...doc,
            url: String(doc.url ?? ''),
          })),
        }
      : {}),
  };
}

function sanitizeAuditLog(raw: AuditLog): AuditLog {
  return {
    ...raw,
    id: String(raw.id || `audit-${Date.now()}`),
    palletId: String(raw.palletId || 'ALL'),
    date: String(raw.date || new Date().toISOString()),
    itemsScanned: Number(raw.itemsScanned) || 0,
    itemsLost: Number(raw.itemsLost) || 0,
    itemsStolen: Number(raw.itemsStolen) || 0,
    ...(raw.itemsDamaged !== undefined ? { itemsDamaged: Number(raw.itemsDamaged) || 0 } : {}),
    ...(raw.boothNumber !== undefined && raw.boothNumber !== ''
      ? { boothNumber: String(raw.boothNumber) }
      : {}),
    notes: String(raw.notes ?? ''),
  };
}

function sanitizeSalesLedgerEntry(raw: SalesExpenseEntry): SalesExpenseEntry {
  return {
    ...raw,
    id: String(raw.id || `ledger-${Date.now()}`),
    batchName: String(raw.batchName || 'Imported Entry'),
    dateReconciled: String(raw.dateReconciled || new Date().toISOString()),
    sourceType: raw.sourceType || 'monthly_statement',
    ...(raw.boothNumber !== undefined && raw.boothNumber !== ''
      ? { boothNumber: String(raw.boothNumber) }
      : {}),
    totalGrossSales: Number(raw.totalGrossSales) || 0,
    totalCcFees: Number(raw.totalCcFees) || 0,
    totalConsFees: Number(raw.totalConsFees) || 0,
    totalCommFees: Number(raw.totalCommFees) || 0,
    totalRentExpenses: Number(raw.totalRentExpenses) || 0,
    ...(raw.vipFee !== undefined ? { vipFee: Number(raw.vipFee) || 0 } : {}),
    ...(raw.suppliesExpense !== undefined
      ? { suppliesExpense: Number(raw.suppliesExpense) || 0 }
      : {}),
    totalOtherExpenses: Number(raw.totalOtherExpenses) || 0,
    totalNetPayout: Number(raw.totalNetPayout) || 0,
    itemSalesCount: Number(raw.itemSalesCount) || 0,
    matchedCount: Number(raw.matchedCount) || 0,
  };
}

/**
 * Parses and validates a BackupPayload (v1.2, v2.0, or version-less).
 * Preserves costBasis, msrp, resaleValue, soldPrice, boothNumber ('713', '713-CRA', '713-LAF'),
 * sku, quantity, and `/api/attachments/...` URLs verbatim with ZERO cost recalculation.
 */
export function parseBackupPayload(input: string | BackupPayload): BackupPayload {
  const raw = typeof input === 'string' ? (JSON.parse(input) as Partial<BackupPayload>) : input;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.pallets) || !Array.isArray(raw.items)) {
    throw new Error('Invalid backup JSON: missing pallets or items array.');
  }

  const pallets = raw.pallets.map(sanitizeImportedPalletVerbatim);
  const rawItems = raw.items.map(sanitizeImportedItemVerbatim);

  // Deduplicate only true duplicate splits sharing exact palletId+rootId+status+rawNormBooth
  // while preserving verbatim sku/costBasis/boothNumber fields.
  const preNormalized = ensureUniqueItemIds(rawItems);
  const seenKeys = new Map<string, PalletItem>();
  for (const it of preNormalized) {
    const key = `${it.palletId}___${it.rootId || it.id}___${it.status}___${String(it.boothNumber || '')
      .replace(/^(?:booth|vendor|store)\s*#?\s*/i, '')
      .replace(/^#+\s*/, '')
      .trim()
      .toLowerCase()}`;
    if (!seenKeys.has(key)) {
      seenKeys.set(key, it);
    } else {
      const merged = cleanAndDeduplicateItems([seenKeys.get(key)!, it]);
      if (merged[0]) {
        // Restore verbatim sku/costBasis/boothNumber from primary record
        const primary = seenKeys.get(key)!;
        seenKeys.set(key, {
          ...merged[0],
          sku: primary.sku,
          costBasis: primary.costBasis,
          boothNumber: primary.boothNumber,
          soldPrice: primary.soldPrice,
        });
      }
    }
  }
  const items = Array.from(seenKeys.values());

  const auditLogs = Array.isArray(raw.auditLogs) ? raw.auditLogs.map(sanitizeAuditLog) : [];
  const salesLedger = Array.isArray(raw.salesLedger)
    ? raw.salesLedger.map(sanitizeSalesLedgerEntry)
    : [];
  const mileageLogs: MileageLogEntry[] = Array.isArray(raw.mileageLogs) ? raw.mileageLogs : [];
  const salesAliases = normalizeAliasesInput(raw.salesAliases);
  const stores = getMergedStoreLocations(
    Array.isArray(raw.stores) ? raw.stores : [],
    pallets,
    items,
    salesLedger
  );

  return {
    version: String(raw.version || '1.2'),
    exportDate: String(raw.exportDate || new Date().toISOString()),
    summary: summarizeInventoryState({ pallets, items, salesLedger }),
    pallets,
    items,
    auditLogs,
    salesLedger,
    mileageLogs,
    salesAliases,
    stores,
  };
}

export async function importBackupIntoDb(
  input: string | BackupPayload,
  factory?: IDBFactory
): Promise<{ payload: BackupPayload; summary: BackupSummary }> {
  const payload = parseBackupPayload(input);
  await replaceFullInventoryState(
    {
      pallets: payload.pallets,
      items: payload.items,
      auditLogs: payload.auditLogs || [],
      salesLedger: payload.salesLedger || [],
      mileageLogs: payload.mileageLogs || [],
      stores: payload.stores || [],
      salesAliases: normalizeAliasesInput(payload.salesAliases),
    },
    factory
  );

  return {
    payload,
    summary: payload.summary || summarizeInventoryState(payload),
  };
}

export function buildBackupPayload(state: {
  pallets: Pallet[];
  items: PalletItem[];
  auditLogs?: AuditLog[];
  salesLedger?: SalesExpenseEntry[];
  mileageLogs?: MileageLogEntry[];
  salesAliases?: Record<string, string>;
  stores?: StoreLocation[];
}): BackupPayload {
  const pallets = (state.pallets || []).map((p) => {
    const { items: _nested, ...rest } = p;
    return rest;
  });
  const items = state.items || [];
  const auditLogs = state.auditLogs || [];
  const salesLedger = state.salesLedger || [];
  const mileageLogs = state.mileageLogs || [];
  const stores = getMergedStoreLocations(state.stores || [], pallets, items, salesLedger);

  return {
    version: '2.0',
    exportDate: new Date().toISOString(),
    summary: summarizeInventoryState({ pallets, items, salesLedger }),
    pallets,
    items,
    auditLogs,
    salesLedger,
    mileageLogs,
    salesAliases: state.salesAliases || {},
    stores,
  };
}

export async function exportBackupFromDb(factory?: IDBFactory): Promise<BackupPayload> {
  const state = await loadFullStateFromDb(factory);
  return buildBackupPayload({
    pallets: state.pallets,
    items: state.items,
    auditLogs: state.auditLogs,
    salesLedger: state.salesLedger,
    mileageLogs: state.mileageLogs,
    salesAliases: state.salesAliases,
    stores: state.stores,
  });
}

export function downloadBackupJsonFile(payload: BackupPayload, tag = 'neon_pallets_backup'): void {
  const summary = payload.summary || summarizeInventoryState(payload);
  const datePart = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${tag}_${datePart}_${summary.activeUnits}active_${summary.soldUnits}sold.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// Bounded Safety Snapshots (Max 8, up to 2 pinned manual, >100KB data:image stripped)
// ============================================================================

function stripLargeInlineDataUrlsFromUrlField(raw: string | undefined): string {
  if (!raw) return '';
  if (!raw.includes('data:image/')) return raw;
  const parts = parseImageUrls(raw);
  if (parts.length > 0) {
    const kept = parts.filter(
      (u) => !(u.startsWith('data:image/') && u.length > AUTO_SNAPSHOT_INLINE_DATA_URL_LIMIT)
    );
    return joinImageUrls(kept);
  }
  if (raw.startsWith('data:image/') && raw.length > AUTO_SNAPSHOT_INLINE_DATA_URL_LIMIT) {
    return '';
  }
  return raw;
}

function stripLargeDataUri(val: string | undefined): string | undefined {
  if (!val) return val;
  if (val.startsWith('data:image/') && val.length > AUTO_SNAPSHOT_INLINE_DATA_URL_LIMIT) {
    return undefined;
  }
  return val;
}

function compactSnapshotDataForAutoCheckpoint(data: SafetySnapshotData): SafetySnapshotData {
  const leanPallets: Pallet[] = (data.pallets || []).map((p) => {
    const { items: _nested, ...rest } = p;
    return {
      ...rest,
      ...(rest.invoiceDocuments
        ? {
            invoiceDocuments: rest.invoiceDocuments.map((d) => ({
              ...d,
              url:
                d.url.startsWith('data:image/') && d.url.length > AUTO_SNAPSHOT_INLINE_DATA_URL_LIMIT
                  ? ''
                  : d.url,
            })),
          }
        : {}),
    };
  });

  const compactItems: PalletItem[] = (data.items || []).map((item) => ({
    ...item,
    imageUrl: stripLargeInlineDataUrlsFromUrlField(item.imageUrl),
    ...(item.policeReportUrl
      ? { policeReportUrl: stripLargeDataUri(item.policeReportUrl) }
      : {}),
  }));

  const compactAuditLogs: AuditLog[] = (data.auditLogs || []).map((log) => ({
    ...log,
    ...(log.policeReportUrl
      ? { policeReportUrl: stripLargeDataUri(log.policeReportUrl) }
      : {}),
    ...(log.evidenceUrls
      ? { evidenceUrls: stripLargeInlineDataUrlsFromUrlField(log.evidenceUrls) }
      : {}),
  }));

  const compactLedger: SalesExpenseEntry[] = (data.salesLedger || []).map((entry) => ({
    ...entry,
    ...(entry.statementFileUrl
      ? { statementFileUrl: stripLargeDataUri(entry.statementFileUrl) }
      : {}),
  }));

  return {
    pallets: leanPallets,
    items: compactItems,
    auditLogs: compactAuditLogs,
    salesLedger: compactLedger,
    mileageLogs: data.mileageLogs || [],
    ...(data.stores ? { stores: data.stores } : {}),
  };
}

/**
 * Enforces bounded snapshot retention: max 8 snapshots total, preserving up to 2 pinned manual checkpoints.
 */
export function enforceSnapshotRetentionCap(
  snapshots: StoredSafetySnapshot[]
): StoredSafetySnapshot[] {
  const sorted = [...snapshots].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt))
  );
  if (sorted.length <= MAX_SAFETY_SNAPSHOTS) return sorted;

  const pinnedManualIds = new Set(
    sorted
      .filter((s) => s.manual === true)
      .slice(0, MAX_PINNED_MANUAL_SNAPSHOTS)
      .map((s) => s.id)
  );

  const kept: StoredSafetySnapshot[] = [];
  for (const snap of sorted) {
    if (pinnedManualIds.has(snap.id)) {
      kept.push(snap);
    }
  }
  for (const snap of sorted) {
    if (kept.length >= MAX_SAFETY_SNAPSHOTS) break;
    if (!pinnedManualIds.has(snap.id)) {
      kept.push(snap);
    }
  }

  return kept.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function createSafetySnapshot(
  label: string,
  state: SafetySnapshotData,
  options?: { manual?: boolean; source?: 'local' | 'drive' | 'both' },
  factory?: IDBFactory
): Promise<SafetySnapshotMeta> {
  const isManual = Boolean(options?.manual);
  const createdAt = new Date().toISOString();
  const id = `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const summary = summarizeInventoryState(state);

  const snapshotData: SafetySnapshotData = isManual
    ? {
        pallets: (state.pallets || []).map(({ items: _n, ...rest }) => rest),
        items: state.items || [],
        auditLogs: state.auditLogs || [],
        salesLedger: state.salesLedger || [],
        mileageLogs: state.mileageLogs || [],
        ...(state.stores ? { stores: state.stores } : {}),
      }
    : compactSnapshotDataForAutoCheckpoint(state);

  const newEntry: StoredSafetySnapshot = {
    id,
    createdAt,
    label: label.trim() || 'Safety Restore Point',
    manual: isManual,
    source: options?.source || 'local',
    summary,
    data: snapshotData,
  };

  const existing = await getAllSafetySnapshots(factory);
  const bounded = enforceSnapshotRetentionCap([newEntry, ...existing]);
  await replaceSafetySnapshots(bounded, factory);

  const { data: _data, ...meta } = newEntry;
  return meta;
}

export async function listSafetySnapshots(
  factory?: IDBFactory
): Promise<SafetySnapshotMeta[]> {
  const all = await getAllSafetySnapshots(factory);
  return all.map(({ data: _data, ...meta }) => meta);
}

export async function restoreSafetySnapshot(
  snapshotId: string,
  currentStateForBackup?: SafetySnapshotData,
  factory?: IDBFactory
): Promise<{ restored: SafetySnapshotData; meta: SafetySnapshotMeta } | null> {
  const all = await getAllSafetySnapshots(factory);
  const target = all.find((s) => s.id === snapshotId);
  if (!target) return null;

  if (currentStateForBackup && currentStateForBackup.items.length > 0) {
    const curSummary = summarizeInventoryState(currentStateForBackup);
    await createSafetySnapshot(
      `Before Restore (${curSummary.activeUnits} Active / ${curSummary.soldUnits} Sold)`,
      currentStateForBackup,
      { manual: false },
      factory
    );
  }

  await replaceFullInventoryState(
    {
      pallets: target.data.pallets || [],
      items: target.data.items || [],
      auditLogs: target.data.auditLogs || [],
      salesLedger: target.data.salesLedger || [],
      mileageLogs: target.data.mileageLogs || [],
      ...(target.data.stores ? { stores: target.data.stores } : {}),
    },
    factory
  );

  const { data: _d, ...meta } = target;
  return { restored: target.data, meta };
}
