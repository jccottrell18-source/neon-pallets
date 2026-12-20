export type ItemStatus = 'Active' | 'Sold' | 'Stolen' | 'Damaged' | 'Lost' | 'Installed';

export interface PalletItem {
  id: string;
  rootId?: string; // Original base item ID before splits or status allocations
  palletId: string;
  sku: string; // SKU code for labels, e.g., "P1-001"
  name: string;
  description: string;
  msrp: number;
  costBasis: number;
  resaleValue: number; // estimated resale price
  soldPrice: number | null; // actual sold price
  status: ItemStatus;
  imageUrl: string; // URL(s) of image(s), separated by '|||' or data/attachment URL
  driveFileId: string | null; // Google Drive file ID
  dateAdded: string;
  dateUpdated: string;
  priceUpdatedAt?: string; // ISO timestamp when asking price (resaleValue) last changed; resets the Stale 30d+ clock
  dateSold?: string; // ISO timestamp when item was marked Sold (for multi-year Schedule C accuracy)
  fleaMarketNotes: string; // Extra details on label for booth staff (e.g. "Firm Price", "In Box")
  boothNumber?: string; // Booth location e.g. "713", "713-CRA", "713-LAF"
  auditNotes: string; // Extra audit details
  ebayListing: string; // Generated eBay listing copy
  facebookListing: string; // Generated Facebook listing copy
  facebookUrl?: string; // Live Facebook listing URL
  ebayUrl?: string; // Live eBay listing URL
  quantity?: number; // Track quantity of the item
  condition?: string; // Physical condition of the item
  modelNumber?: string; // Model number or MPN
  tagPrintedAt?: string; // ISO timestamp when QR price tag was last printed
  policeReportNumber?: string; // Police report / case # for Stolen items
  policeReportUrl?: string; // Uploaded PDF/photo URL of police report
  policeReportFileName?: string; // Original filename of uploaded police report
  unsalvageable?: boolean; // When true (or status === 'Damaged'), receives $0 COGS weight so landed cost spreads across sellable lot items
  _rowIndex?: number;
  _needsPush?: boolean;
}

export interface PalletDocument {
  id: string;
  name: string;
  url: string;
  docType: 'invoice' | 'freight' | 'receipt' | 'other';
  uploadedAt: string;
}

export interface Pallet {
  id: string;
  name: string;
  purchaseCost: number; // Total Lot Landed Cost = merchandisePrice + buyersPremium + inboundFreight + otherLandedFees
  merchandisePrice?: number; // Wholesale hammer / merchandise price
  buyersPremium?: number; // Auction buyer's premium / platform fees
  inboundFreight?: number; // Inbound freight / third-party delivery fee
  otherLandedFees?: number; // Other acquisition fees included in landed cost
  invoiceDocuments?: PalletDocument[]; // Supplier invoices, auction receipts, freight bills
  supplier?: string;
  datePurchased?: string;
  boothNumber?: string; // Assigned Store / Booth # e.g. "713", "713-CRA"
  storeLocation?: string; // Store name / address note e.g. "Trader Bucks - Crawfordsville, IN"
  sheetId: string | null;
  sheetUrl?: string | null;
  driveFolderId?: string | null;
  status?: 'Active' | 'Archived';
  items?: PalletItem[];
}

export interface AuditLog {
  id: string;
  palletId: string; // May be a pallet ID, "ALL", or "master-dashboard"
  date: string;
  itemsScanned: number;
  itemsLost: number;
  itemsStolen: number;
  itemsDamaged?: number;
  boothNumber?: string;
  policeReportNumber?: string;
  policeReportUrl?: string;
  policeReportFileName?: string;
  evidenceUrls?: string;
  notes: string;
}

export interface SalesLedgerRow {
  id: string;
  rawDate: string;
  type: string; // e.g. "Item Sale", "Adjustment", "Check Payment", "Rent", "Fee", "Rent Payment"
  description: string;
  qty: number;
  transactionAmount: number; // Gross amount
  unitPrice: number; // transactionAmount / max(1, qty)
  ccFee: number; // Credit card fee
  consFee: number; // Consignment fee
  commFee: number; // Commission fee
  netAmount: number; // Net payout for this line
  isItemSale: boolean;
  isBalanceTransfer?: boolean; // True for Carryover, Check Sent, Rent Payment offset rows
}

export interface SalesMatchCandidate {
  item: PalletItem;
  confidence: number; // 0 to 100
  matchLevel: 'high' | 'medium' | 'low';
  reasons: string[];
}

export interface SalesMatchItem {
  id: string;
  saleRow: SalesLedgerRow;
  matchedItem: PalletItem | null;
  candidates: SalesMatchCandidate[];
  confidence: number; // 0 to 100
  matchLevel: 'high' | 'medium' | 'low' | 'none';
  matchReason: string;
  userDecision: 'confirm' | 'ignore' | 'create_new';
  overrideItemId?: string;
  saveAsAlias?: boolean;
}

export interface DiscrepancyUnmatchedRow {
  rowId: string;
  rawDate: string;
  description: string;
  qty: number;
  unitPrice: number;
  transactionAmount: number;
  reason: string;
}

export interface DiscrepancyAmbiguousTie {
  rowId: string;
  description: string;
  unitPrice: number;
  candidateIds: string[];
  candidateNames: string[];
  topConfidence: number;
}

export interface DiscrepancyQtyShortfall {
  rowId: string;
  description: string;
  requestedQty: number;
  availableActiveQty: number;
  shortfallQty: number;
  targetItemId: string;
  targetItemName: string;
  boothNumber?: string;
}

export interface DiscrepancyUnitPriceVariance {
  rowId: string;
  description: string;
  saleUnitPrice: number;
  catalogAskingPrice: number;
  variance: number;
  targetItemId: string;
  targetItemName: string;
}

export interface DiscrepancyStatementPayoutVariance {
  expectedPayout: number;
  csvTotalRowNet: number | null;
  balanceTransferNet: number;
  csvImpliedOperatingPayout: number | null;
  variance: number;
  hasTotalRow: boolean;
}

export interface DiscrepancyReport {
  unmatchedRows: DiscrepancyUnmatchedRow[];
  ambiguousPriceTies: DiscrepancyAmbiguousTie[];
  oversoldShortfalls: DiscrepancyQtyShortfall[];
  unitPriceVariances: DiscrepancyUnitPriceVariance[];
  statementPayoutVariance: DiscrepancyStatementPayoutVariance;
  totalIssueCount: number;
}

export interface SalesReconciliationBatch {
  fileName: string;
  fileDate?: string;
  statementMonth?: string;
  detectedBooth?: string;
  rows: SalesLedgerRow[];
  matchItems: SalesMatchItem[];
  totalGrossSales: number;
  totalCcFees: number;
  totalConsFees: number;
  totalCommFees: number;
  totalRentExpenses: number;
  totalOtherExpenses: number;
  vipFee?: number;
  totalNetPayout: number;
  itemSalesCount: number;
  matchedCount: number;
  highConfidenceCount: number;
  discrepancies?: DiscrepancyReport;
}

export interface SalesAliasRecord {
  alias: string; // normalized lower description
  targetItemId?: string;
  targetSku?: string;
  targetName?: string;
  dateAdded: string;
}

export interface SalesExpenseEntry {
  id: string;
  batchName: string;
  dateReconciled: string;
  sourceType: 'csv_reconciliation' | 'manual_expense' | 'monthly_statement';
  boothNumber?: string;
  statementMonth?: string; // YYYY-MM for monthly vendor statements
  totalGrossSales: number;
  totalCcFees: number;
  totalConsFees: number;
  totalCommFees: number;
  totalRentExpenses: number;
  vipFee?: number; // Trader Buck's VIP fee ($5/mo), Schedule C Line 20b Rent/Lease
  suppliesExpense?: number; // Thermal labels, totes, tape — Schedule C Line 22 Supplies
  totalOtherExpenses: number;
  totalNetPayout: number;
  opExCategory?: 'rent_lease' | 'commissions_fees' | 'supplies' | 'other';
  statementFileUrl?: string; // Uploaded Monthly Vendor Statement PDF or receipt photo
  statementFileName?: string;
  itemSalesCount: number;
  matchedCount: number;
  notes?: string;
}

export interface MileageLogEntry {
  id: string;
  date: string; // YYYY-MM-DD
  origin: string;
  destination: string;
  purpose: string;
  palletId?: string; // Optional audit reference only — NEVER blended into COGS
  palletName?: string;
  palletIds?: string[]; // Multiple linked lots/pallets for multi-stop pickups
  palletNames?: string[];
  linkedInvoiceId?: string; // Optional reference to uploaded lot invoice/freight doc
  linkedInvoiceName?: string;
  roundTripMiles: number;
  irsRate: number; // Standard IRS mileage rate (e.g. $0.70/mi)
  deductionAmount: number; // roundTripMiles * irsRate -> Schedule C Part II Line 9
  notes?: string;
}

export interface StoreLocation {
  /** Unique booth key stored on items/pallets/ledger (e.g. "713-CRA" or "713-LAF") */
  boothNumber: string;
  storeName: string;
  address: string;
  notes: string;
  /** Optional short city/branch tag (e.g. "CRA", "LAF") when multiple locations share a numeric booth # */
  locationCode?: string;
}

export interface AppSettings {
  geminiApiKey: string;
  geminiModel: string; // default: 'gemini-3.6-flash'
  googleClientId: string;
  driveFolderId: string; // default: '1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct'
  preferredBoothNumber: string; // default: '713-CRA'
  preferredLabelSize: '3x2' | '2x3' | '2.25x1.25' | '4x6';
  preferredTagPrintMode: 'thermal_roll' | 'letter_sheet';
  homeAddress: string;
  businessName: string; // default: 'Neon Pallets'
  taxReservePct: number; // default: 28
  lastBackupExportAt?: string;
  lastDriveSyncAt?: string;
  lastLocalModifiedAt?: string;
  lastSyncedRemoteModifiedAt?: string;
  lastSyncedRemoteFileId?: string;
  googleDriveFullScope?: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  geminiApiKey: '',
  geminiModel: 'gemini-3.6-flash',
  googleClientId: '',
  driveFolderId: '1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct',
  preferredBoothNumber: '713-CRA',
  preferredLabelSize: '3x2',
  preferredTagPrintMode: 'thermal_roll',
  homeAddress: '',
  businessName: 'Neon Pallets',
  taxReservePct: 28,
};

export interface BackupSummary {
  palletCount: number;
  listingCount: number;
  activeUnits: number;
  soldUnits: number;
  stolenUnits: number;
  damagedUnits: number;
  lostUnits: number;
  ledgerCount: number;
}

export interface BackupPayload {
  version: string; // e.g. "1.2" or "2.0"
  exportDate: string; // ISO timestamp
  summary?: BackupSummary;
  pallets: Pallet[];
  items: PalletItem[];
  auditLogs?: AuditLog[];
  salesLedger?: SalesExpenseEntry[];
  mileageLogs?: MileageLogEntry[];
  salesAliases?: Record<string, string> | SalesAliasRecord[];
  stores?: StoreLocation[];
}

export interface SafetySnapshotData {
  pallets: Pallet[];
  items: PalletItem[];
  auditLogs: AuditLog[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs?: MileageLogEntry[];
  stores?: StoreLocation[];
}

export interface SafetySnapshotMeta {
  id: string;
  createdAt: string;
  label: string;
  manual?: boolean;
  source: 'local' | 'drive' | 'both';
  summary: BackupSummary;
}

export interface StoredSafetySnapshot extends SafetySnapshotMeta {
  data: SafetySnapshotData;
}

export interface IntakeArchiveRow {
  sku: string;
  name: string;
  status: string;
  condition: string;
  quantity: number;
  msrp: number;
  resaleValue: number;
  costBasis: number;
  palletName: string;
  boothNumber: string;
  description: string;
  notes: string;
  hasPhoto: boolean;
}

export interface IntakeArchiveMeta {
  id: string;
  batchTitle: string;
  createdAt: string;
  sourceMethod: string;
  palletNames: string;
  boothNumber: string;
  lineCount: number;
  totalUnits: number;
  activeUnits: number;
  damagedUnits: number;
  totalMsrp: number;
  totalCostBasis: number;
  totalResaleValue: number;
}

export interface IntakeArchiveFull extends IntakeArchiveMeta {
  rows: IntakeArchiveRow[];
  csvContent?: string;
}

export interface SalesArchiveMeta {
  id: string;
  ledgerEntryId: string;
  batchName: string;
  dateReconciled: string;
  sourceType: string;
  hasRawCsv: boolean;
  hasReceiptCsv: boolean;
  matchedCount: number;
  totalGrossSales: number;
  totalNetPayout: number;
}

export interface SalesArchiveFull extends SalesArchiveMeta {
  rawCsv?: string;
  receiptCsv?: string;
  receiptLines?: string[];
}

export interface AttachmentRecord {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl: string;
  category?: 'police_report' | 'damage_photo' | 'invoice' | 'freight' | 'receipt' | 'statement' | 'other';
  createdAt: string;
}

export interface DuplicateStatementCheck {
  isDuplicate: boolean;
  reason?: 'month_and_booth' | 'filename';
  existingEntry?: SalesExpenseEntry;
}

export interface BoothDisambiguationResult {
  resolvedBooth: string;
  needsDisambiguation: boolean;
  candidateBooths: string[];
  reason: string;
}

// ============================================================================
// Core SKU, Root ID, Status & Deduplication Helpers
// ============================================================================

export function getBaseSku(sku: string | undefined | null): string {
  if (!sku) return 'ITEM';
  let cleaned = String(sku).trim();
  cleaned = cleaned.replace(
    /-(SOL|INS|LOS|STO|DMG|DAM|ACT|SOLD|LOST|STOLEN|DAMAGED|INSTALLED)(-\d+|\d+)?$/i,
    ''
  );
  cleaned = cleaned.replace(
    /-(SOL|INS|LOS|STO|DMG|DAM|ACT|SOLD|LOST|STOLEN|DAMAGED|INSTALLED)$/i,
    ''
  );
  return cleaned || 'ITEM';
}

export function getStatusSkuSuffix(status: PalletItem['status']): string {
  if (status === 'Sold' || status === 'Installed') return '-SOLD';
  if (status === 'Stolen' || status === 'Lost') return '-STOLEN';
  if (status === 'Damaged') return '-DAMAGED';
  return '';
}

export function getItemRootId(itemOrId: PalletItem | string | undefined | null): string {
  if (!itemOrId) return '';
  if (typeof itemOrId === 'object') {
    if (itemOrId.rootId) return itemOrId.rootId;
    return getItemRootId(itemOrId.id);
  }

  const idStr = String(itemOrId).trim();
  if (!idStr) return '';

  let cleaned = idStr.replace(
    /-(sold|lost|stolen|damaged|dmg|act|split\d*|unit\d*)(-(rem-)?\d+)?$/i,
    ''
  );
  cleaned = cleaned.replace(/-(sold|lost|stolen|damaged|dmg|act)(-(rem-)?\d+)?$/i, '');

  return cleaned || idStr;
}

export function areSiblingItems(
  a: PalletItem | null | undefined,
  b: PalletItem | null | undefined
): boolean {
  if (!a || !b) return false;
  if (a.id === b.id) return true;

  if (a.rootId && b.rootId && a.rootId === b.rootId) {
    return true;
  }

  const aRoot = getItemRootId(a);
  const bRoot = getItemRootId(b);

  if (aRoot && bRoot && aRoot.length > 2 && aRoot === bRoot) {
    return true;
  }

  const aPallet = a.palletId || 'default';
  const bPallet = b.palletId || 'default';
  if (aPallet === bPallet) {
    const aBaseSku = getBaseSku(a.sku);
    const bBaseSku = getBaseSku(b.sku);
    const aName = (a.name || '').trim().toLowerCase();
    const bName = (b.name || '').trim().toLowerCase();
    const statusSuffixRe = /-(SOLD|LOST|STOLEN|DAMAGED)$/i;

    if (
      aBaseSku &&
      aBaseSku.toUpperCase() !== 'ITEM' &&
      aBaseSku.length > 2 &&
      aBaseSku.toLowerCase() === bBaseSku.toLowerCase() &&
      aName &&
      aName.length > 1 &&
      aName === bName &&
      (statusSuffixRe.test(a.sku || '') || statusSuffixRe.test(b.sku || ''))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Ensures an item transitioning to Sold has a valid ISO `dateSold` timestamp.
 * Preserves any existing `dateSold` unless `overrideDateSold` is provided.
 */
export function ensureSoldDate(
  item: PalletItem,
  soldDateIso?: string
): PalletItem {
  if (item.status !== 'Sold' && item.status !== 'Installed') {
    return item;
  }
  const resolvedDateSold =
    (soldDateIso && soldDateIso.trim()) ||
    (item.dateSold && item.dateSold.trim()) ||
    (item.dateUpdated && item.dateUpdated.trim()) ||
    new Date().toISOString();

  return {
    ...item,
    dateSold: resolvedDateSold,
  };
}

/**
 * Raw booth normalization used strictly for deduplication grouping keys.
 * Strips prefixes ("Booth #", "Vendor #", "Store #", "#") and case-folds WITHOUT
 * rewriting '713' into '713-CRA', preserving exact multi-booth splits.
 */
export function rawNormalizeBoothForKey(val?: string | null): string {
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
  return trimmed
    .replace(/^(?:booth|vendor|store)\s*#?\s*/i, '')
    .replace(/^#+\s*/, '')
    .trim()
    .toLowerCase()
    .slice(0, 64);
}

export function normalizeItemCategory(item: PalletItem): PalletItem {
  const rawStatus = item.status || 'Active';
  const baseSku = getBaseSku(item.sku);
  const combinedNotes = `${item.fleaMarketNotes || ''} ${item.auditNotes || ''}`;
  const isDamagedCue =
    (item.condition || '').trim().toLowerCase() === 'damaged' ||
    /\b(damag\w*|broken|cracked|defective|unsellable)\b/i.test(combinedNotes);

  if (rawStatus === 'Lost') {
    if (isDamagedCue) {
      return {
        ...item,
        status: 'Damaged',
        condition: 'Damaged',
        sku: `${baseSku}-DAMAGED`,
        soldPrice: null,
        dateSold: undefined,
      };
    }
    const updatedFleaNotes = (item.fleaMarketNotes || '')
      .replace(/\b(\d+|all)\s+units\s+lost\b/gi, '$1 units stolen')
      .replace(/\b1\s+unit\s+lost\b/gi, '1 unit stolen');
    return {
      ...item,
      status: 'Stolen',
      sku: `${baseSku}-STOLEN`,
      soldPrice: null,
      dateSold: undefined,
      fleaMarketNotes: updatedFleaNotes,
    };
  }

  if (rawStatus === 'Installed') {
    return ensureSoldDate({
      ...item,
      status: 'Sold',
      sku: `${baseSku}-SOLD`,
    });
  }

  if (rawStatus === 'Sold') {
    const cleanedFleaNotes = /\b(\d+|all)\s+units?\s+lost\b/i.test(item.fleaMarketNotes || '')
      ? ''
      : item.fleaMarketNotes || '';
    return {
      ...item,
      status: 'Sold',
      sku: item.sku?.toUpperCase().endsWith('-SOLD') ? item.sku : `${baseSku}-SOLD`,
      fleaMarketNotes: cleanedFleaNotes,
    };
  }

  if (rawStatus === 'Damaged') {
    return {
      ...item,
      status: 'Damaged',
      condition: item.condition || 'Damaged',
      sku: `${baseSku}-DAMAGED`,
      soldPrice: null,
      dateSold: undefined,
    };
  }

  if (rawStatus === 'Stolen') {
    return {
      ...item,
      status: 'Stolen',
      sku: `${baseSku}-STOLEN`,
      soldPrice: null,
      dateSold: undefined,
    };
  }

  return {
    ...item,
    status: 'Active',
    sku: baseSku,
    soldPrice: null,
    dateSold: undefined,
  };
}

/**
 * Cleans and deduplicates items while strictly preserving multi-booth splits.
 * Groups by `${palletId}___${rootId}___${status}___${rawNormBooth}` without rewriting '713' -> '713-CRA'.
 */
export function cleanAndDeduplicateItems(itemsList: PalletItem[]): PalletItem[] {
  if (!itemsList || !Array.isArray(itemsList)) return [];

  const normalized = itemsList
    .filter((item) => (Number(item.quantity) || 0) > 0)
    .map((item) => {
      const catNormalized = normalizeItemCategory(item);
      const rootId = catNormalized.rootId || getItemRootId(catNormalized) || catNormalized.id;

      return {
        ...catNormalized,
        rootId,
      };
    });

  const itemMap = new Map<string, PalletItem>();

  normalized.forEach((item) => {
    const palletId = item.palletId || 'default';
    const rootId = item.rootId || getItemRootId(item) || item.id;
    const status = item.status || 'Active';
    const rawNormBooth = rawNormalizeBoothForKey(item.boothNumber);

    // Booth-aware grouping key: partial booth transfers never collapse back into a single record
    const groupKey = `${palletId}___${rootId}___${status}___${rawNormBooth}`;

    const isCurrentActive = status === 'Active';
    const baseSku = getBaseSku(item.sku);
    const statusSuffix = getStatusSkuSuffix(status);

    if (!itemMap.has(groupKey)) {
      const finalSku = isCurrentActive ? baseSku : `${baseSku}${statusSuffix}`;
      const finalSoldPrice = status === 'Sold' ? item.soldPrice : null;
      itemMap.set(groupKey, {
        ...item,
        rootId,
        sku: finalSku,
        soldPrice: finalSoldPrice,
        dateSold: status === 'Sold' ? item.dateSold : undefined,
        quantity: Math.max(1, Number(item.quantity) || 1),
      });
    } else {
      const existing = itemMap.get(groupKey)!;
      const combinedQty =
        Math.max(1, Number(existing.quantity) || 1) + Math.max(1, Number(item.quantity) || 1);

      const suffixRe = /-(sold|lost|stolen|damaged|dmg|act)(-(rem-)?\d+)?$/i;
      const existingIsSuffix = suffixRe.test(existing.id);
      const itemIsSuffix = suffixRe.test(item.id);

      const primaryRecord =
        !existingIsSuffix && itemIsSuffix
          ? existing
          : existingIsSuffix && !itemIsSuffix
            ? item
            : existing;
      const finalSku = isCurrentActive ? baseSku : `${baseSku}${statusSuffix}`;
      const finalSoldPrice =
        status === 'Sold' ? (primaryRecord.soldPrice ?? item.soldPrice ?? existing.soldPrice) : null;

      itemMap.set(groupKey, {
        ...primaryRecord,
        rootId,
        sku: finalSku,
        soldPrice: finalSoldPrice,
        dateSold:
          status === 'Sold'
            ? primaryRecord.dateSold || item.dateSold || existing.dateSold
            : undefined,
        quantity: combinedQty,
        auditNotes:
          existing.auditNotes && item.auditNotes && existing.auditNotes !== item.auditNotes
            ? `${existing.auditNotes} | ${item.auditNotes}`
            : existing.auditNotes || item.auditNotes,
        tagPrintedAt: primaryRecord.tagPrintedAt || item.tagPrintedAt || existing.tagPrintedAt,
        priceUpdatedAt:
          primaryRecord.priceUpdatedAt || item.priceUpdatedAt || existing.priceUpdatedAt,
        policeReportNumber:
          primaryRecord.policeReportNumber || item.policeReportNumber || existing.policeReportNumber,
        policeReportUrl:
          primaryRecord.policeReportUrl || item.policeReportUrl || existing.policeReportUrl,
        policeReportFileName:
          primaryRecord.policeReportFileName ||
          item.policeReportFileName ||
          existing.policeReportFileName,
      });
    }
  });

  const deduplicated = Array.from(itemMap.values());
  return ensureUniqueItemIds(deduplicated);
}

export function ensureUniqueItemIds(itemsList: PalletItem[]): PalletItem[] {
  if (!itemsList || !Array.isArray(itemsList)) return [];
  const seenIds = new Set<string>();
  return itemsList.map((item, idx) => {
    let uniqueId = item.id;
    const rootId = item.rootId || getItemRootId(item) || item.id;
    if (!uniqueId || seenIds.has(uniqueId)) {
      uniqueId = `${item.id || 'item'}-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`;
    }
    seenIds.add(uniqueId);
    return { ...item, id: uniqueId, rootId };
  });
}

/**
 * Returns the ISO timestamp that governs an item's Stale 30d+ clock:
 * - Uses explicit `priceUpdatedAt` whenever recorded (so non-price edits never falsely reset stale status).
 * - For legacy items edited before `priceUpdatedAt` existed, falls back to the newer of `dateUpdated` and `dateAdded`.
 */
export function getStaleClockTimestamp(
  item: Pick<PalletItem, 'dateAdded' | 'dateUpdated' | 'priceUpdatedAt'>
): string {
  if (item.priceUpdatedAt && Number.isFinite(Date.parse(item.priceUpdatedAt))) {
    return item.priceUpdatedAt;
  }
  const addTs = item.dateAdded ? Date.parse(item.dateAdded) : Number.NaN;
  const updTs = item.dateUpdated ? Date.parse(item.dateUpdated) : Number.NaN;
  if (Number.isFinite(updTs) && (!Number.isFinite(addTs) || updTs > addTs)) {
    return item.dateUpdated;
  }
  return item.dateAdded || item.dateUpdated || '';
}

/**
 * Days elapsed since the item was added or last had its asking price adjusted.
 */
export function getDaysSincePriceActivity(
  item: Pick<PalletItem, 'dateAdded' | 'dateUpdated' | 'priceUpdatedAt'>,
  nowMs = Date.now()
): number {
  const iso = getStaleClockTimestamp(item);
  if (!iso) return 0;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 0;
  return Math.max(0, Math.floor((nowMs - ts) / 86_400_000));
}

/**
 * True when an Active item has gone `thresholdDays` (default 30) without being added or repriced.
 */
export function isItemStale(
  item: Pick<PalletItem, 'status' | 'dateAdded' | 'dateUpdated' | 'priceUpdatedAt'>,
  thresholdDays = 30,
  nowMs = Date.now()
): boolean {
  if (item.status !== 'Active') return false;
  return getDaysSincePriceActivity(item, nowMs) >= thresholdDays;
}

/**
 * Stamps `priceUpdatedAt` whenever an item's asking price (`resaleValue`) changes, resetting
 * its Stale 30d+ clock. Preserves the prior price clock on non-price edits (e.g. booth moves or notes).
 */
export function applyPriceChangeTimestamp(
  existing: PalletItem | undefined,
  next: PalletItem,
  nowIso?: string
): PalletItem {
  const stamp = nowIso || next.dateUpdated || new Date().toISOString();
  if (!existing) {
    return {
      ...next,
      priceUpdatedAt: next.priceUpdatedAt || getStaleClockTimestamp(next) || stamp,
    };
  }
  const prevPrice = Number(existing.resaleValue) || 0;
  const nextPrice = Number(next.resaleValue) || 0;
  if (Math.abs(nextPrice - prevPrice) >= 0.01) {
    return {
      ...next,
      priceUpdatedAt: stamp,
    };
  }
  const preserved =
    existing.priceUpdatedAt || next.priceUpdatedAt || getStaleClockTimestamp(existing) || stamp;
  return {
    ...next,
    priceUpdatedAt: preserved,
  };
}
