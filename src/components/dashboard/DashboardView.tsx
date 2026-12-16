import { useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Layers,
  Loader2,
  MapPin,
  Package,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Split,
  Square,
  Store,
  Tag,
  Trash2,
  TrendingUp,
  AlertTriangle,
  Clock,
  Sparkles,
  Upload,
} from 'lucide-react';
import { saveAttachmentRecord } from '../../db/indexedDb';
import { analyzeReceiptDocument } from '../../services/geminiService';
import { useInventory } from '../../state/InventoryContext';
import {
  ensureSoldDate,
  getBaseSku,
  getItemRootId,
  getStatusSkuSuffix,
  type ItemStatus,
  type Pallet,
  type PalletDocument,
  type PalletItem,
} from '../../types';
import {
  computeBulkRepricePreview,
  DEFAULT_PROFIT_FLOOR_MULTIPLIER,
  getSelectedFilterKeys,
  isFilterKeySelected,
  matchesMultiBoothFilter,
  matchesMultiPalletFilter,
  reconcileSelectionAfterFilterChange,
  summarizeBulkRepriceSelection,
  toggleMultiFilterKey,
  UNASSIGNED_BOOTH_FILTER_KEY,
  type BulkPriceRule,
  type MultiFilterSelection,
} from '../../utils/bulkPriceHelper';
import {
  classifyInventoryItem,
  deselectMatchingIds,
  groupInventoryByFamilyAndType,
  matchesInventorySearch,
  selectMatchingIds,
} from '../../utils/productTaxonomy';
import {
  applyStatusCogsTransition,
  calculateWeightedCosts,
  getPalletLandedCost,
  isItemUnsalvageableForCogs,
} from '../../utils/costCalculator';
import {
  formatBoothOptionLabel,
  formatBoothShortLabel,
  isItemInBoothScope,
  normalizeBoothNumber,
} from '../../utils/storeDirectory';
import {
  compressFileForIntakeSinglePass,
  getRenderableImageSrc,
  parseImageUrls,
  readFileAsDataUrl,
  sanitizeExternalUrl,
} from '../../utils/imageUtils';
import { extractPdfTextAndPages } from '../../utils/pdfDocumentHelper';
import {
  buildPlannedPalletsFromReceipt,
  materializePalletsFromPlan,
  type ParsedReceiptData,
  type PlannedPalletFromReceipt,
  type ReceiptGroupingMode,
} from '../../utils/receiptSplitHelper';
import NeonDialog from '../layout/NeonDialog';
import NumericInput from '../layout/NumericInput';

export interface DashboardViewProps {
  onSelectPallet: (palletId: string) => void;
  onOpenIntake: (palletId?: string) => void;
  onOpenItem: (item: PalletItem) => void;
  onOpenBoothsTransfer: () => void;
  onOpenSalesReconcile: (tab?: 'reconcile' | 'cash_sale' | 'history') => void;
  onOpenTagPrint: (filter?: 'active' | 'unprinted' | 'recent' | 'all', selectedIds?: string[]) => void;
  onOpenMarkdownQueue: (boothFilter?: string) => void;
  onOpenAudits: () => void;
}

function daysSince(iso?: string): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
}

export default function DashboardView({
  onSelectPallet,
  onOpenIntake,
  onOpenItem,
  onOpenBoothsTransfer,
  onOpenSalesReconcile,
  onOpenTagPrint,
  onOpenMarkdownQueue,
  onOpenAudits,
}: DashboardViewProps) {
  const {
    pallets,
    items,
    salesLedger,
    stores,
    settings,
    addPallet,
    updatePallet,
    deletePallets,
    upsertItems,
    deleteItems,
    upsertStore,
    createSnapshot,
  } = useInventory();

  const [sectionTab, setSectionTab] = useState<'pallets' | 'inventory' | 'restock' | 'listings'>('pallets');
  const [palletSearch, setPalletSearch] = useState('');
  const [palletStatusTab, setPalletStatusTab] = useState<'Active' | 'Archived' | 'All'>('Active');
  const [palletBoothFilter, setPalletBoothFilter] = useState<string>('All');
  const [selectedPalletIds, setSelectedPalletIds] = useState<string[]>([]);

  // Master Inventory Register & Inline Bulk Edit state
  const [invSearch, setInvSearch] = useState('');
  const [invStatus, setInvStatus] = useState<'All' | 'Active' | 'Sold' | 'Stolen' | 'Damaged' | 'Stale'>('Active');
  const [invSelectedBooths, setInvSelectedBooths] = useState<MultiFilterSelection>('all');
  const [invSelectedPallets, setInvSelectedPallets] = useState<MultiFilterSelection>('all');
  const [invFiltersOpen, setInvFiltersOpen] = useState<boolean>(true);
  const [invGroupByFamily, setInvGroupByFamily] = useState<boolean>(true);
  const [invCollapsedFamilies, setInvCollapsedFamilies] = useState<Record<string, boolean>>({});
  const [invSelectionFilter, setInvSelectionFilter] = useState<'all' | 'selected' | 'unselected'>('all');
  const [invShowAll, setInvShowAll] = useState<boolean>(false);
  const [selectedInvIds, setSelectedInvIds] = useState<string[]>([]);
  const [invBulkMode, setInvBulkMode] = useState<boolean>(false);
  const [invBulkPinned, setInvBulkPinned] = useState<boolean>(true);
  const [invBulkMinimized, setInvBulkMinimized] = useState<boolean>(false);
  const [invPriceRule, setInvPriceRule] = useState<BulkPriceRule>('none');
  const [invPriceValue, setInvPriceValue] = useState<string>('30');
  const [invRespectCostFloor, setInvRespectCostFloor] = useState<boolean>(true);
  const [invBulkTargetBooth, setInvBulkTargetBooth] = useState<string>('');
  const [invBulkTargetStatus, setInvBulkTargetStatus] = useState<string>('');
  const [invBulkTargetPallet, setInvBulkTargetPallet] = useState<string>('');
  const [invQueueNeedsQr, setInvQueueNeedsQr] = useState<boolean>(true);
  const [invManualPriceOverrides, setInvManualPriceOverrides] = useState<Record<string, number>>({});
  const [invManualCostOverrides, setInvManualCostOverrides] = useState<Record<string, number>>({});
  const [invBulkBusy, setInvBulkBusy] = useState<boolean>(false);
  const [invBulkNotice, setInvBulkNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  // Create Pallet Modal (single, AI receipt scan, or bulk multi-line)
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createMode, setCreateMode] = useState<'single' | 'receipt' | 'bulk'>('single');
  const [newName, setNewName] = useState('');
  const [newMerchPrice, setNewMerchPrice] = useState('');
  const [newPremium, setNewPremium] = useState('');
  const [newFreight, setNewFreight] = useState('');
  const [newOtherFees, setNewOtherFees] = useState('');
  const [newSupplier, setNewSupplier] = useState('');
  const [newDatePurchased, setNewDatePurchased] = useState(() => new Date().toISOString().slice(0, 10));
  const [newBooth, setNewBooth] = useState(() => settings.preferredBoothNumber || '713-CRA');
  const [newLocationNote, setNewLocationNote] = useState('');
  const [bulkLinesText, setBulkLinesText] = useState('');

  // AI Receipt / Multi-Page Invoice PDF Scanner state
  const receiptFileInputRef = useRef<HTMLInputElement | null>(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [receiptStatus, setReceiptStatus] = useState<{
    tone: 'info' | 'error';
    text: string;
  } | null>(null);
  const [receiptSourceFile, setReceiptSourceFile] = useState<File | null>(null);
  const [receiptModelUsed, setReceiptModelUsed] = useState('');
  const [scannedReceipt, setScannedReceipt] = useState<ParsedReceiptData | null>(null);
  const [receiptGroupingMode, setReceiptGroupingMode] =
    useState<ReceiptGroupingMode>('combine_invoice');
  const [plannedReceiptPallets, setPlannedReceiptPallets] = useState<PlannedPalletFromReceipt[]>([]);
  const [attachReceiptDoc, setAttachReceiptDoc] = useState(true);

  // Quick assign unassigned items
  const [quickAssignTarget, setQuickAssignTarget] = useState(() => settings.preferredBoothNumber || '713-CRA');

  // KPI Metrics
  const kpis = useMemo(() => {
    const totalInvested = pallets.reduce((s, p) => s + getPalletLandedCost(p), 0);
    let grossRevenue = 0;
    let soldCogs = 0;
    let projectedActiveValue = 0;
    let activeUnits = 0;
    let soldUnits = 0;
    let stolenUnits = 0;
    let damagedUnits = 0;
    let shrinkageLoss = 0;
    let staleUnits = 0;

    for (const item of items) {
      const qty = Math.max(1, Number(item.quantity) || 1);
      const cogs = Number(item.costBasis) || 0;
      const resale = Number(item.resaleValue) || 0;
      if (item.status === 'Sold' || item.status === 'Installed') {
        const unitSale =
          item.soldPrice !== null && item.soldPrice !== undefined
            ? Number(item.soldPrice)
            : resale;
        grossRevenue += unitSale * qty;
        soldCogs += cogs * qty;
        soldUnits += qty;
      } else if (item.status === 'Active') {
        projectedActiveValue += resale * qty;
        activeUnits += qty;
        if (daysSince(item.dateAdded) >= 30) staleUnits += qty;
      } else if (item.status === 'Stolen' || item.status === 'Lost') {
        stolenUnits += qty;
        shrinkageLoss += cogs * qty;
      } else if (item.status === 'Damaged') {
        damagedUnits += qty;
        shrinkageLoss += cogs * qty;
      }
    }

    const totalOpEx = salesLedger.reduce(
      (sum, e) =>
        sum +
        (Number(e.totalCcFees) || 0) +
        (Number(e.totalConsFees) || 0) +
        (Number(e.totalCommFees) || 0) +
        (Number(e.totalRentExpenses) || 0) +
        (Number(e.vipFee) || 0) +
        (Number(e.suppliesExpense) || 0) +
        (Number(e.totalOtherExpenses) || 0),
      0
    );

    const trueNetProfit = grossRevenue - soldCogs - totalOpEx;

    return {
      totalInvested,
      grossRevenue,
      soldCogs,
      totalOpEx,
      trueNetProfit,
      projectedActiveValue,
      activeUnits,
      soldUnits,
      stolenUnits,
      damagedUnits,
      shrinkageLoss,
      staleUnits,
    };
  }, [pallets, items, salesLedger]);

  // Per-booth breakdown preserving exact booth tags ('713', '713-CRA', '713-LAF', custom, and Unassigned)
  const boothBreakdown = useMemo(() => {
    const map = new Map<
      string,
      {
        boothKey: string;
        label: string;
        activeUnits: number;
        soldUnits: number;
        activeValue: number;
        soldRevenue: number;
      }
    >();

    const ensureBucket = (rawBooth?: string) => {
      const norm = normalizeBoothNumber(rawBooth);
      // Merge legacy bare '713' into canonical Crawfordsville '713-CRA' so Dashboard never shows duplicate Booth 713 cards
      const canonical = norm === '713' ? '713-CRA' : norm;
      const key = canonical || '__UNASSIGNED__';
      let bucket = map.get(key);
      if (!bucket) {
        bucket = {
          boothKey: canonical,
          label: canonical ? formatBoothShortLabel(canonical, stores) : 'Unassigned Backstock',
          activeUnits: 0,
          soldUnits: 0,
          activeValue: 0,
          soldRevenue: 0,
        };
        map.set(key, bucket);
      }
      return bucket;
    };

    for (const s of stores) {
      ensureBucket(s.boothNumber);
    }

    for (const item of items) {
      const bucket = ensureBucket(item.boothNumber);
      const qty = Math.max(1, Number(item.quantity) || 1);
      if (item.status === 'Active') {
        bucket.activeUnits += qty;
        bucket.activeValue += (Number(item.resaleValue) || 0) * qty;
      } else if (item.status === 'Sold' || item.status === 'Installed') {
        bucket.soldUnits += qty;
        const unitSale =
          item.soldPrice !== null && item.soldPrice !== undefined
            ? Number(item.soldPrice)
            : Number(item.resaleValue) || 0;
        bucket.soldRevenue += unitSale * qty;
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (!a.boothKey) return 1;
      if (!b.boothKey) return -1;
      return b.activeUnits + b.soldUnits - (a.activeUnits + a.soldUnits);
    });
  }, [items, stores]);

  // Booth Restock Checklist: sold in a booth + active sibling in backstock or another booth
  const restockSuggestions = useMemo(() => {
    const soldByRoot = new Map<string, PalletItem[]>();
    const backstockByRoot = new Map<string, PalletItem[]>();

    for (const item of items) {
      const root = item.rootId || getItemRootId(item) || item.id;
      if (item.status === 'Sold') {
        const list = soldByRoot.get(root) || [];
        list.push(item);
        soldByRoot.set(root, list);
      } else if (item.status === 'Active' && !normalizeBoothNumber(item.boothNumber)) {
        const list = backstockByRoot.get(root) || [];
        list.push(item);
        backstockByRoot.set(root, list);
      }
    }

    const suggestions: Array<{
      soldItem: PalletItem;
      backstockItem: PalletItem;
      targetBooth: string;
    }> = [];

    for (const [root, soldList] of soldByRoot.entries()) {
      const backstockList = backstockByRoot.get(root);
      if (!backstockList || backstockList.length === 0) continue;
      for (const s of soldList) {
        const b = normalizeBoothNumber(s.boothNumber);
        if (b) {
          suggestions.push({
            soldItem: s,
            backstockItem: backstockList[0],
            targetBooth: b,
          });
          break;
        }
      }
    }
    return suggestions;
  }, [items]);

  // Live Listings Feed
  const liveListings = useMemo(
    () =>
      items.filter(
        (it) =>
          it.status === 'Active' &&
          (Boolean(sanitizeExternalUrl(it.facebookUrl)) || Boolean(sanitizeExternalUrl(it.ebayUrl)))
      ),
    [items]
  );

  // Pallet Stats Map
  const palletStatsMap = useMemo(() => {
    const stats = new Map<
      string,
      { activeUnits: number; soldUnits: number; projectedValue: number; revenue: number; count: number }
    >();
    for (const it of items) {
      const cur = stats.get(it.palletId) || {
        activeUnits: 0,
        soldUnits: 0,
        projectedValue: 0,
        revenue: 0,
        count: 0,
      };
      const qty = Math.max(1, Number(it.quantity) || 1);
      cur.count += 1;
      if (it.status === 'Active') {
        cur.activeUnits += qty;
        cur.projectedValue += (Number(it.resaleValue) || 0) * qty;
      } else if (it.status === 'Sold' || it.status === 'Installed') {
        cur.soldUnits += qty;
        cur.revenue +=
          (it.soldPrice !== null && it.soldPrice !== undefined
            ? Number(it.soldPrice)
            : Number(it.resaleValue) || 0) * qty;
      }
      stats.set(it.palletId, cur);
    }
    return stats;
  }, [items]);

  const filteredPallets = useMemo(() => {
    const q = palletSearch.trim().toLowerCase();
    return pallets.filter((p) => {
      const status = p.status || 'Active';
      if (palletStatusTab !== 'All' && status !== palletStatusTab) return false;
      const pBooth = normalizeBoothNumber(p.boothNumber);
      if (palletBoothFilter === 'Unassigned' && pBooth) return false;
      if (
        palletBoothFilter !== 'All' &&
        palletBoothFilter !== 'Unassigned' &&
        !isItemInBoothScope(p.boothNumber, palletBoothFilter)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.supplier || '').toLowerCase().includes(q) ||
        (p.boothNumber || '').toLowerCase().includes(q) ||
        (p.storeLocation || '').toLowerCase().includes(q)
      );
    });
  }, [pallets, palletSearch, palletStatusTab, palletBoothFilter]);

  const palletNameById = useMemo(
    () => new Map(pallets.map((p) => [p.id, p.name])),
    [pallets]
  );

  const invStatusItems = useMemo(() => {
    return items.filter((it) => {
      if (invStatus === 'Stale') {
        return it.status === 'Active' && daysSince(it.dateAdded) >= 30;
      }
      return invStatus === 'All' || it.status === invStatus;
    });
  }, [items, invStatus]);

  const invBaseItems = useMemo(() => {
    if (!invSearch.trim()) return invStatusItems;
    return invStatusItems.filter((it) =>
      matchesInventorySearch(it, invSearch, palletNameById.get(it.palletId))
    );
  }, [invStatusItems, invSearch, palletNameById]);

  const boothFilterOptions = useMemo(() => {
    const opts = stores.map((s) => {
      const count = invBaseItems.filter((it) =>
        isItemInBoothScope(it.boothNumber, s.boothNumber)
      ).length;
      return {
        key: s.boothNumber,
        label: formatBoothShortLabel(s.boothNumber, stores),
        count,
      };
    });
    const unassignedCount = invBaseItems.filter((it) => !normalizeBoothNumber(it.boothNumber)).length;
    opts.push({
      key: UNASSIGNED_BOOTH_FILTER_KEY,
      label: 'Unassigned Backstock',
      count: unassignedCount,
    });
    return opts;
  }, [stores, invBaseItems]);

  const palletFilterOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of invBaseItems) {
      counts.set(it.palletId, (counts.get(it.palletId) || 0) + 1);
    }
    const opts = pallets.map((p) => ({
      key: p.id,
      label: p.name,
      count: counts.get(p.id) || 0,
      archived: p.status === 'Archived',
    }));
    const known = new Set(pallets.map((p) => p.id));
    for (const [pid, count] of counts.entries()) {
      if (pid && !known.has(pid)) {
        opts.push({ key: pid, label: pid, count, archived: false });
      }
    }
    return opts;
  }, [pallets, invBaseItems]);

  const allBoothFilterKeys = useMemo(
    () => boothFilterOptions.map((o) => o.key),
    [boothFilterOptions]
  );
  const allPalletFilterKeys = useMemo(
    () => palletFilterOptions.map((o) => o.key),
    [palletFilterOptions]
  );
  const selectedBoothKeys = useMemo(
    () => getSelectedFilterKeys(invSelectedBooths, allBoothFilterKeys),
    [invSelectedBooths, allBoothFilterKeys]
  );
  const selectedPalletKeys = useMemo(
    () => getSelectedFilterKeys(invSelectedPallets, allPalletFilterKeys),
    [invSelectedPallets, allPalletFilterKeys]
  );

  // Scoped inventory (Status + Booths + Pallets, WITHOUT search) so searching to deselect
  // specific items (e.g. flashlights) NEVER drops your remaining selections!
  const scopedInventory = useMemo(() => {
    return invStatusItems.filter(
      (it) =>
        matchesMultiBoothFilter(
          it.boothNumber,
          invSelectedBooths,
          normalizeBoothNumber,
          isItemInBoothScope
        ) && matchesMultiPalletFilter(it.palletId, invSelectedPallets)
    );
  }, [invStatusItems, invSelectedBooths, invSelectedPallets]);

  const searchMatchedInventory = useMemo(() => {
    if (!invSearch.trim()) return scopedInventory;
    return scopedInventory.filter((it) =>
      matchesInventorySearch(it, invSearch, palletNameById.get(it.palletId))
    );
  }, [scopedInventory, invSearch, palletNameById]);

  const selectedInvIdSet = useMemo(() => new Set(selectedInvIds), [selectedInvIds]);

  const filteredInventory = useMemo(() => {
    if (invSelectionFilter === 'selected') {
      return searchMatchedInventory.filter((it) => selectedInvIdSet.has(it.id));
    }
    if (invSelectionFilter === 'unselected') {
      return searchMatchedInventory.filter((it) => !selectedInvIdSet.has(it.id));
    }
    return searchMatchedInventory;
  }, [searchMatchedInventory, invSelectionFilter, selectedInvIdSet]);

  const groupedInventory = useMemo(
    () => groupInventoryByFamilyAndType(filteredInventory),
    [filteredInventory]
  );

  const updateInvBoothOrPalletFilters = (
    nextBooths: MultiFilterSelection,
    nextPallets: MultiFilterSelection
  ) => {
    const prevScopedIds = scopedInventory.map((it) => it.id);
    const nextScopedIds = invStatusItems
      .filter(
        (it) =>
          matchesMultiBoothFilter(
            it.boothNumber,
            nextBooths,
            normalizeBoothNumber,
            isItemInBoothScope
          ) && matchesMultiPalletFilter(it.palletId, nextPallets)
      )
      .map((it) => it.id);

    setInvSelectedBooths(nextBooths);
    setInvSelectedPallets(nextPallets);

    if (invBulkMode || selectedInvIds.length > 0) {
      setSelectedInvIds((prev) =>
        reconcileSelectionAfterFilterChange(prev, prevScopedIds, nextScopedIds, invBulkMode)
      );
    }
  };

  const parsedInvPriceValue = Number(invPriceValue) || 0;

  const selectedInventoryItems = useMemo(() => {
    if (selectedInvIds.length === 0) return [];
    return scopedInventory.filter((it) => selectedInvIdSet.has(it.id));
  }, [scopedInventory, selectedInvIds.length, selectedInvIdSet]);

  const selectedInSearchCount = useMemo(
    () => searchMatchedInventory.filter((it) => selectedInvIdSet.has(it.id)).length,
    [searchMatchedInventory, selectedInvIdSet]
  );

  const invSelectionTotals = useMemo(() => {
    const effectiveItems = selectedInventoryItems.map((it) => ({
      ...it,
      costBasis:
        invManualCostOverrides[it.id] !== undefined
          ? invManualCostOverrides[it.id]
          : it.costBasis,
    }));
    return summarizeBulkRepriceSelection(effectiveItems, {
      rule: invPriceRule,
      value: parsedInvPriceValue,
      respectCostFloor: invRespectCostFloor,
      costFloorMultiplier: DEFAULT_PROFIT_FLOOR_MULTIPLIER,
      enforceFloorOnManual: false,
      manualOverrides: invManualPriceOverrides,
    });
  }, [
    selectedInventoryItems,
    invPriceRule,
    parsedInvPriceValue,
    invRespectCostFloor,
    invManualPriceOverrides,
    invManualCostOverrides,
  ]);

  const allFilteredInvSelected =
    filteredInventory.length > 0 &&
    filteredInventory.every((it) => selectedInvIdSet.has(it.id));

  const openInlineMasterBulkEdit = (opts: {
    booths?: MultiFilterSelection;
    pallets?: MultiFilterSelection;
    status?: typeof invStatus;
  }) => {
    const nextBooths: MultiFilterSelection = opts.booths ?? 'all';
    const nextPallets: MultiFilterSelection = opts.pallets ?? 'all';
    const nextStatus = opts.status ?? 'Active';
    setInvSelectedBooths(nextBooths);
    setInvSelectedPallets(nextPallets);
    setInvFiltersOpen(true);
    setInvStatus(nextStatus);
    setInvSearch('');
    setInvBulkMode(true);
    setInvBulkNotice(null);
    setInvManualPriceOverrides({});
    setInvManualCostOverrides({});
    setInvPriceRule('none');
    setInvBulkTargetBooth('');
    setInvBulkTargetStatus('');
    setInvBulkTargetPallet('');

    // Pre-select all items matching the chosen store(s)/pallet(s) filter so user can immediately reprice
    const preselected = items
      .filter((it) => {
        if (nextStatus === 'Stale') {
          if (it.status !== 'Active' || daysSince(it.dateAdded) < 30) return false;
        } else if (nextStatus !== 'All' && it.status !== nextStatus) {
          return false;
        }
        return (
          matchesMultiBoothFilter(
            it.boothNumber,
            nextBooths,
            normalizeBoothNumber,
            isItemInBoothScope
          ) && matchesMultiPalletFilter(it.palletId, nextPallets)
        );
      })
      .map((it) => it.id);
    setSelectedInvIds(preselected);
    setSectionTab('inventory');
  };

  const handleApplyMasterBulkEdits = async (openTagPrintAfter = false) => {
    if (selectedInventoryItems.length === 0 || invBulkBusy) return;

    const computedEntries = selectedInventoryItems.map((item) => {
      const overriddenCost = invManualCostOverrides[item.id];
      const effectiveCost =
        overriddenCost !== undefined && Number.isFinite(overriddenCost)
          ? Math.max(0, Number(overriddenCost.toFixed(2)))
          : Number(item.costBasis) || 0;

      const preview = computeBulkRepricePreview(
        { ...item, costBasis: effectiveCost },
        {
          rule: invPriceRule,
          value: parsedInvPriceValue,
          respectCostFloor: invRespectCostFloor,
          costFloorMultiplier: DEFAULT_PROFIT_FLOOR_MULTIPLIER,
          enforceFloorOnManual: false,
          manualOverride: invManualPriceOverrides[item.id],
        }
      );
      return { item, effectiveCost, preview };
    });

    const manualBelowFloor = computedEntries.filter(
      (entry) => entry.preview.isManualOverride && entry.preview.belowFloor
    );
    if (invRespectCostFloor && manualBelowFloor.length > 0) {
      const examples = manualBelowFloor
        .slice(0, 3)
        .map(
          (e) =>
            `• ${e.item.name}: ${fmtUsd(e.preview.proposedPrice)} (2× floor ${fmtUsd(e.preview.floorPrice)})`
        )
        .join('\n');
      const extraLine =
        manualBelowFloor.length > 3 ? `\n…and ${manualBelowFloor.length - 3} more item(s).` : '';
      const confirmed = window.confirm(
        `${manualBelowFloor.length} manual price override(s) are below your 2× Cost (+100% profit) hard floor:\n\n${examples}${extraLine}\n\nClick OK to explicitly override the 2× floor and save these prices, or Cancel to adjust them.`
      );
      if (!confirmed) return;
    }

    setInvBulkBusy(true);
    setInvBulkNotice(null);
    try {
      await createSnapshot(
        `Before Master Bulk Edit (${selectedInventoryItems.length} items)`,
        false
      );
      const nowIso = new Date().toISOString();
      const cleanBooth =
        invBulkTargetBooth === '__UNASSIGNED__'
          ? ''
          : invBulkTargetBooth.trim()
            ? normalizeBoothNumber(invBulkTargetBooth)
            : undefined;
      if (cleanBooth) {
        await upsertStore({ boothNumber: cleanBooth });
      }

      const affectedPalletsForCogs = new Set<string>();
      const updatedList: PalletItem[] = [];
      let repricedCount = 0;

      for (const { item, effectiveCost, preview } of computedEntries) {
        const nextStatus = (invBulkTargetStatus || item.status) as ItemStatus;
        const transitioned = applyStatusCogsTransition(item, nextStatus);
        const baseSku = getBaseSku(item.sku);
        const nextSku =
          invBulkTargetStatus && nextStatus !== item.status
            ? `${baseSku}${getStatusSkuSuffix(nextStatus)}`
            : item.sku;

        const priceChanged = preview.changed;
        if (priceChanged) repricedCount += 1;
        let nextRow: PalletItem = {
          ...item,
          sku: nextSku,
          status: nextStatus,
          condition: invBulkTargetStatus ? transitioned.condition : item.condition,
          unsalvageable: invBulkTargetStatus ? transitioned.unsalvageable : item.unsalvageable,
          costBasis: effectiveCost,
          resaleValue: preview.proposedPrice,
          ...(cleanBooth !== undefined ? { boothNumber: cleanBooth } : {}),
          ...(invBulkTargetPallet ? { palletId: invBulkTargetPallet } : {}),
          ...(nextStatus === 'Sold' && item.soldPrice === null
            ? { soldPrice: preview.proposedPrice }
            : {}),
          dateUpdated: nowIso,
        };
        if (priceChanged && invQueueNeedsQr) {
          delete nextRow.tagPrintedAt;
        }
        if (nextRow.status === 'Sold') {
          nextRow = ensureSoldDate(nextRow);
        }

        if (
          invBulkTargetStatus &&
          isItemUnsalvageableForCogs(item) !== isItemUnsalvageableForCogs(nextRow)
        ) {
          affectedPalletsForCogs.add(nextRow.palletId);
        }
        updatedList.push(nextRow);
      }

      const updatedById = new Map(updatedList.map((u) => [u.id, u]));
      const finalUpserts: PalletItem[] = [...updatedList];

      // Auto-recalculate MSRP-weighted COGS for any pallet whose Damaged/Active eligibility flipped
      if (affectedPalletsForCogs.size > 0) {
        const addedIds = new Set(finalUpserts.map((u) => u.id));
        for (const pid of affectedPalletsForCogs) {
          const pal = pallets.find((p) => p.id === pid);
          const landed = pal ? getPalletLandedCost(pal) : 0;
          if (!pal || landed <= 0) continue;
          const palletPool = items
            .filter((i) => i.palletId === pid)
            .map((i) => updatedById.get(i.id) || i);
          const reweighted = calculateWeightedCosts(palletPool, landed, {
            zeroWeightDamaged: true,
          });
          for (const rw of reweighted) {
            if (addedIds.has(rw.id)) {
              const idx = finalUpserts.findIndex((x) => x.id === rw.id);
              if (idx >= 0) finalUpserts[idx] = rw;
            } else {
              finalUpserts.push(rw);
              addedIds.add(rw.id);
            }
          }
        }
      }

      await upsertItems(finalUpserts);
      const updatedIds = updatedList.map((u) => u.id);

      setInvManualPriceOverrides({});
      setInvManualCostOverrides({});
      setInvPriceRule('none');
      setInvBulkTargetBooth('');
      setInvBulkTargetStatus('');
      setInvBulkTargetPallet('');
      setInvBulkNotice({
        tone: 'info',
        text: `Updated ${updatedList.length} item(s)${
          repricedCount > 0 && invQueueNeedsQr
            ? ` (${repricedCount} repriced & queued in Needs QR)`
            : ''
        }. Safety Snapshot saved automatically.`,
      });

      if (openTagPrintAfter) {
        onOpenTagPrint('all', updatedIds);
      }
    } catch (err) {
      setInvBulkNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Bulk update failed.',
      });
    } finally {
      setInvBulkBusy(false);
    }
  };

  const handleDeleteSelectedMasterItems = async () => {
    if (selectedInventoryItems.length === 0) return;
    if (
      !window.confirm(
        `Delete ${selectedInventoryItems.length} selected inventory item(s)? A Safety Snapshot will be saved automatically.`
      )
    ) {
      return;
    }
    await deleteItems(selectedInventoryItems.map((i) => i.id));
    setSelectedInvIds([]);
    setInvBulkNotice({
      tone: 'info',
      text: `Deleted ${selectedInventoryItems.length} item(s).`,
    });
  };

  const unassignedActiveItems = useMemo(
    () => items.filter((i) => i.status === 'Active' && !normalizeBoothNumber(i.boothNumber)),
    [items]
  );

  const resetReceiptScanner = () => {
    setReceiptSourceFile(null);
    setScannedReceipt(null);
    setPlannedReceiptPallets([]);
    setReceiptGroupingMode('combine_invoice');
    setReceiptStatus(null);
    setReceiptModelUsed('');
  };

  const applyReceiptAndPlan = (nextReceipt: ParsedReceiptData, nextMode: ReceiptGroupingMode) => {
    setScannedReceipt(nextReceipt);
    setReceiptGroupingMode(nextMode);
    setPlannedReceiptPallets(buildPlannedPalletsFromReceipt(nextReceipt, nextMode));
  };

  const handleScanReceiptFile = async (file: File | undefined) => {
    if (!file) return;
    setReceiptBusy(true);
    setReceiptStatus({ tone: 'info', text: `Inspecting "${file.name}"...` });
    setReceiptSourceFile(file);
    try {
      const lower = file.name.toLowerCase();
      let images: Array<{ base64Data: string; mimeType: string }> = [];
      let text = '';
      let pageCount = 1;

      if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
        setReceiptStatus({
          tone: 'info',
          text: `Rendering PDF page(s) from "${file.name}" for Gemini AI...`,
        });
        const extracted = await extractPdfTextAndPages(file, {
          maxTextPages: 25,
          maxImagePages: 10,
          forceRenderImages: true,
        });
        text = extracted.extractedText;
        pageCount = extracted.pageCount;
        images = extracted.pageImages.map((p) => ({
          base64Data: p.base64Data,
          mimeType: p.mimeType,
        }));
        setReceiptStatus({
          tone: 'info',
          text: extracted.isScannedImagePdf
            ? `Scanning ${images.length} image PDF page(s) with Gemini AI...`
            : `Analyzing ${pageCount} PDF page(s) with Gemini AI...`,
        });
      } else if (file.type.startsWith('image/')) {
        const compressed = await compressFileForIntakeSinglePass(file);
        images = [{ base64Data: compressed.aiBase64Data, mimeType: compressed.mimeType }];
        setReceiptStatus({ tone: 'info', text: 'Scanning receipt photo with Gemini AI...' });
      } else {
        text = await file.text();
        setReceiptStatus({ tone: 'info', text: 'Analyzing receipt text with Gemini AI...' });
      }

      const aiRes = await analyzeReceiptDocument(
        { images, text, fileName: file.name, pageCount },
        {
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
        }
      );

      if (!aiRes.ok) {
        setReceiptStatus({ tone: 'error', text: aiRes.message });
        return;
      }

      if (!aiRes.isReceiptOrInvoice || !aiRes.receipt) {
        setReceiptStatus({
          tone: 'error',
          text:
            aiRes.rejectionReason ||
            'Could not read auction lots or totals from that file. Try a clearer scan or enter manually.',
        });
        return;
      }

      const receipt = aiRes.receipt;
      setReceiptModelUsed(aiRes.modelUsed);
      setNewSupplier(receipt.supplier);
      setNewDatePurchased(receipt.purchaseDate);
      // Default to grouping the entire invoice (even multi-page / multi-lot) into 1 pallet
      applyReceiptAndPlan(receipt, 'combine_invoice');
      setReceiptStatus({
        tone: 'info',
        text: `Parsed ${receipt.lots.length || 1} lot(s) across ${receipt.pageCount || pageCount} page(s) via ${aiRes.modelUsed}. Defaulted to 1 combined pallet for this invoice.`,
      });
    } catch (err) {
      setReceiptStatus({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to scan receipt file.',
      });
    } finally {
      setReceiptBusy(false);
    }
  };

  const handleUpdateReceiptTotal = (
    field: 'merchandiseSubtotal' | 'buyersPremiumTotal' | 'inboundFreightTotal' | 'taxTotal',
    rawValue: string
  ) => {
    if (!scannedReceipt) return;
    const val = Math.max(0, Number(rawValue) || 0);
    const next: ParsedReceiptData = {
      ...scannedReceipt,
      [field]: val,
      otherFeesTotal: field === 'taxTotal' ? 0 : scannedReceipt.otherFeesTotal,
    };
    applyReceiptAndPlan(next, receiptGroupingMode);
  };

  const handleCreatePallet = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBooth = normalizeBoothNumber(newBooth);
    if (cleanBooth) {
      await upsertStore({
        boothNumber: cleanBooth,
        ...(newLocationNote.trim() ? { address: newLocationNote.trim() } : {}),
      });
    }

    if (createMode === 'receipt') {
      if (plannedReceiptPallets.length === 0) return;
      let attachedDoc: PalletDocument | undefined;
      if (attachReceiptDoc && receiptSourceFile) {
        try {
          const dataUrl = await readFileAsDataUrl(receiptSourceFile);
          const docId = `doc-${Date.now()}`;
          await saveAttachmentRecord({
            id: docId,
            fileName: receiptSourceFile.name,
            mimeType: receiptSourceFile.type || 'application/pdf',
            size: receiptSourceFile.size,
            dataUrl,
            category: 'receipt',
            createdAt: new Date().toISOString(),
          });
          attachedDoc = {
            id: docId,
            name: receiptSourceFile.name,
            url: dataUrl,
            docType: 'receipt',
            uploadedAt: new Date().toISOString(),
          };
        } catch {
          // Proceed with creating pallets even if optional attachment save fails
        }
      }

      const syncedPlan = plannedReceiptPallets.map((p) => ({
        ...p,
        supplier: newSupplier.trim() || p.supplier,
        datePurchased: newDatePurchased || p.datePurchased,
      }));
      const created = materializePalletsFromPlan(syncedPlan, {
        boothNumber: cleanBooth || undefined,
        storeLocation: newLocationNote.trim() || undefined,
        attachedDoc,
      });

      for (const p of created) {
        await addPallet(p);
      }
      resetReceiptScanner();
      setNewSupplier('');
      setShowCreateModal(false);
      if (created.length === 1) {
        onSelectPallet(created[0].id);
      }
      return;
    }

    if (createMode === 'single') {
      if (!newName.trim()) return;
      const merch = Math.max(0, Number(newMerchPrice) || 0);
      const prem = Math.max(0, Number(newPremium) || 0);
      const freight = Math.max(0, Number(newFreight) || 0);
      const other = Math.max(0, Number(newOtherFees) || 0);
      const total = Number((merch + prem + freight + other).toFixed(2));
      const newPallet: Pallet = {
        id: `pallet-${Date.now()}`,
        name: newName.trim(),
        merchandisePrice: merch,
        buyersPremium: prem,
        inboundFreight: freight,
        otherLandedFees: other,
        purchaseCost: total,
        supplier: newSupplier.trim() || 'Wholesale Liquidator',
        datePurchased: newDatePurchased || new Date().toISOString().slice(0, 10),
        boothNumber: cleanBooth || undefined,
        storeLocation: newLocationNote.trim() || undefined,
        sheetId: null,
        status: 'Active',
      };
      await addPallet(newPallet);
      setNewName('');
      setNewMerchPrice('');
      setNewPremium('');
      setNewFreight('');
      setNewOtherFees('');
      setNewSupplier('');
      setShowCreateModal(false);
      onSelectPallet(newPallet.id);
      return;
    }

    // Bulk multi-line creation: "Pallet Name, Cost, Supplier"
    const lines = bulkLinesText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(/[,\t|]+/).map((s) => s.trim());
      const pName = parts[0];
      if (!pName) continue;
      const pCost = Math.max(0, Number(String(parts[1] || '0').replace(/[^0-9.]/g, '')) || 0);
      const pSupplier = parts[2] || newSupplier.trim() || 'Wholesale Liquidator';
      await addPallet({
        id: `pallet-${Date.now()}-${i}`,
        name: pName,
        merchandisePrice: pCost,
        purchaseCost: pCost,
        supplier: pSupplier,
        datePurchased: newDatePurchased || new Date().toISOString().slice(0, 10),
        boothNumber: cleanBooth || undefined,
        storeLocation: newLocationNote.trim() || undefined,
        sheetId: null,
        status: 'Active',
      });
    }
    setBulkLinesText('');
    setShowCreateModal(false);
  };

  const handleBulkToggleArchive = async (nextStatus: 'Active' | 'Archived') => {
    for (const id of selectedPalletIds) {
      const p = pallets.find((x) => x.id === id);
      if (p) {
        await updatePallet({ ...p, status: nextStatus });
      }
    }
    setSelectedPalletIds([]);
  };

  const handleBulkDeletePallets = async () => {
    if (selectedPalletIds.length === 0) return;
    if (
      !window.confirm(
        `Delete ${selectedPalletIds.length} pallet(s) and all their items? A Safety Restore Point will be saved automatically.`
      )
    ) {
      return;
    }
    await deletePallets(selectedPalletIds);
    setSelectedPalletIds([]);
  };

  const handleQuickAssignBackstock = async () => {
    const cleanBooth = normalizeBoothNumber(quickAssignTarget);
    if (!cleanBooth || unassignedActiveItems.length === 0) return;
    const now = new Date().toISOString();
    await upsertStore({ boothNumber: cleanBooth });
    await upsertItems(
      unassignedActiveItems.map((it) => ({
        ...it,
        boothNumber: cleanBooth,
        dateUpdated: now,
      }))
    );
  };

  const handleRestockMove = async (backstockItem: PalletItem, targetBooth: string) => {
    const now = new Date().toISOString();
    await upsertItems([
      {
        ...backstockItem,
        boothNumber: targetBooth,
        dateUpdated: now,
      },
    ]);
  };

  const fmtUsd = (n: number) =>
    n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

  return (
    <div className="space-y-6">
      {/* Hero Header & Quick Actions */}
      <section className="neon-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-400/10 border border-cyan-400/30 text-cyan-300 text-[11px] font-mono">
            <Sparkles size={12} aria-hidden="true" />
            <span>{pallets.length} Lots · {kpis.activeUnits} Active Units · {kpis.soldUnits} Sold</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white mt-1.5">
            Liquidation Command Center
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Track pallet landed costs, multi-booth inventory ({stores.map((s) => s.boothNumber).join(', ')}), and net profit offline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-3.5 py-2.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 shadow-lg shadow-cyan-500/15 cursor-pointer"
          >
            <Plus size={15} aria-hidden="true" />
            <span>Buy / Add Pallet</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenIntake()}
            className="px-3.5 py-2.5 rounded-xl bg-lime-400/15 hover:bg-lime-400/25 text-lime-300 border border-lime-400/35 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Layers size={15} aria-hidden="true" />
            <span>AI Intake</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenSalesReconcile('reconcile')}
            className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Receipt size={15} className="text-lime-300" aria-hidden="true" />
            <span>Sales Sync</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenTagPrint('unprinted')}
            className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <QrCode size={15} className="text-cyan-300" aria-hidden="true" />
            <span>QR Tags</span>
          </button>
          <button
            type="button"
            onClick={onOpenAudits}
            className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Store size={15} className="text-amber-300" aria-hidden="true" />
            <span>Booth Audit</span>
          </button>
        </div>
      </section>

      {/* P&L KPI Cards */}
      <section aria-label="Profit and Loss KPIs" className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Total Invested
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-white tabular-nums mt-1">
            {fmtUsd(kpis.totalInvested)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{pallets.length} lot(s) landed</div>
        </div>

        <div className="rounded-2xl border border-lime-400/25 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-lime-300">
            Gross Revenue
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-lime-300 tabular-nums mt-1">
            {fmtUsd(kpis.grossRevenue)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{kpis.soldUnits} units sold</div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Sold COGS
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-slate-100 tabular-nums mt-1">
            {fmtUsd(kpis.soldCogs)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">MSRP-weighted basis</div>
        </div>

        <div
          className={`rounded-2xl border p-3.5 ${
            kpis.trueNetProfit >= 0
              ? 'border-cyan-400/35 bg-cyan-400/10'
              : 'border-rose-400/35 bg-rose-400/10'
          }`}
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-200 flex items-center gap-1">
            <TrendingUp size={12} aria-hidden="true" />
            <span>True Net Profit</span>
          </div>
          <div className="text-lg sm:text-xl font-mono font-black text-white tabular-nums mt-1">
            {fmtUsd(kpis.trueNetProfit)}
          </div>
          <div className="text-[11px] text-slate-300 mt-0.5">
            After {fmtUsd(kpis.totalOpEx)} OpEx
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
            Active Retail Value
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-cyan-300 tabular-nums mt-1">
            {fmtUsd(kpis.projectedActiveValue)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{kpis.activeUnits} active units</div>
        </div>

        <button
          type="button"
          onClick={() => onOpenMarkdownQueue()}
          className="rounded-2xl border border-amber-400/25 bg-[#11182c] hover:border-amber-400/50 p-3.5 text-left transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center justify-between">
            <span>Stale 30d+ / Loss</span>
            <Clock size={12} aria-hidden="true" />
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-amber-200 tabular-nums mt-1">
            {kpis.staleUnits} stale
          </div>
          <div className="text-[11px] text-rose-300 mt-0.5">
            {kpis.stolenUnits + kpis.damagedUnits} shrink ({fmtUsd(kpis.shrinkageLoss)})
          </div>
        </button>
      </section>

      {/* Per-Booth Breakdown Strip */}
      <section className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MapPin size={16} className="text-cyan-300" aria-hidden="true" />
            <h2 className="text-sm font-bold text-white">Multi-Booth Inventory &amp; Sales Breakdown</h2>
          </div>
          <button
            type="button"
            onClick={onOpenBoothsTransfer}
            className="text-xs font-semibold text-cyan-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Manage Stores &amp; Transfer Stock</span>
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {boothBreakdown.map((b) => (
            <div
              key={b.boothKey || 'unassigned'}
              className="rounded-xl border border-slate-800 bg-slate-900/70 hover:border-cyan-400/40 p-3 text-left transition-colors flex flex-col justify-between gap-2"
            >
              <button
                type="button"
                onClick={() => {
                  setInvSelectedBooths([b.boothKey || UNASSIGNED_BOOTH_FILTER_KEY]);
                  setInvSelectedPallets('all');
                  setInvFiltersOpen(true);
                  setSectionTab('inventory');
                }}
                className="text-left cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white truncate">{b.label}</span>
                  {b.boothKey && (
                    <span className="px-2 py-0.5 rounded-full bg-cyan-400/10 border border-cyan-400/30 text-[10px] font-mono text-cyan-300 shrink-0">
                      {b.boothKey}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex items-baseline justify-between text-xs font-mono tabular-nums">
                  <span className="text-cyan-300">{b.activeUnits} active ({fmtUsd(b.activeValue)})</span>
                  <span className="text-lime-300">{b.soldUnits} sold</span>
                </div>
              </button>
              {b.activeUnits > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    openInlineMasterBulkEdit({
                      booths: [b.boothKey || UNASSIGNED_BOOTH_FILTER_KEY],
                      pallets: 'all',
                      status: 'Active',
                    })
                  }
                  className="w-full py-1.5 px-2 rounded-lg bg-amber-400/10 hover:bg-amber-400/20 border border-amber-400/30 text-amber-200 text-[11px] font-bold cursor-pointer"
                >
                  Mass Edit Store Prices
                </button>
              )}
            </div>
          ))}
        </div>

        {unassignedActiveItems.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs min-w-0">
            <span className="text-amber-200 flex items-center gap-1.5 min-w-0">
              <AlertTriangle size={14} className="shrink-0" />
              <span>
                {unassignedActiveItems.length} active listing(s) in Unassigned Backstock.
              </span>
            </span>
            <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
              <select
                aria-label="Assign unassigned backstock to booth"
                value={quickAssignTarget}
                onChange={(e) => setQuickAssignTarget(e.target.value)}
                className="min-w-0 flex-1 sm:flex-initial w-full max-w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-white"
              >
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleQuickAssignBackstock()}
                className="px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                Assign All
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Section Tabs: Pallets | Master Register | Restock Checklist | Live Listings */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 pb-2">
        {(
          [
            { id: 'pallets', label: `Pallets (${pallets.length})` },
            { id: 'inventory', label: `Master Register (${items.length})` },
            { id: 'restock', label: `Booth Restock (${restockSuggestions.length})` },
            { id: 'listings', label: `Live Listings (${liveListings.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSectionTab(tab.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
              sectionTab === tab.id
                ? 'bg-cyan-400/20 text-cyan-300 border border-cyan-400/40'
                : 'bg-slate-800/70 text-slate-300 hover:text-white border border-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Pallets Grid */}
      {sectionTab === 'pallets' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row gap-2.5 items-stretch md:items-center justify-between min-w-0">
            <div className="relative flex-1 min-w-0">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="Search pallets"
                value={palletSearch}
                onChange={(e) => setPalletSearch(e.target.value)}
                placeholder="Search pallets by name, supplier, or booth..."
                className="w-full min-w-0 pl-9 pr-3 py-2.5 rounded-xl bg-[#11182c] border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400 outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 min-w-0 w-full md:w-auto">
              <select
                aria-label="Filter pallets by booth"
                value={palletBoothFilter}
                onChange={(e) => setPalletBoothFilter(e.target.value)}
                className="min-w-0 w-full sm:w-auto max-w-full rounded-xl bg-[#11182c] border border-slate-700 px-3 py-2 text-xs text-white"
              >
                <option value="All">All Booths</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
                <option value="Unassigned">Unassigned</option>
              </select>

              <div className="flex rounded-xl bg-[#11182c] border border-slate-700 p-1">
                {(['Active', 'Archived', 'All'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setPalletStatusTab(st)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                      palletStatusTab === st
                        ? 'bg-cyan-400 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {selectedPalletIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-4 py-2.5 text-xs">
              <span className="font-bold text-cyan-200">
                {selectedPalletIds.length} pallet(s) selected
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const chosenPallets = [...selectedPalletIds];
                    setSelectedPalletIds([]);
                    openInlineMasterBulkEdit({
                      booths: 'all',
                      pallets: chosenPallets,
                      status: 'Active',
                    });
                  }}
                  className="px-3 py-1.5 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-400/40 text-amber-200 font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <SlidersHorizontal size={13} /> Bulk Edit Items
                </button>
                <button
                  type="button"
                  onClick={() => void handleBulkToggleArchive('Archived')}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Archive size={13} /> Archive
                </button>
                <button
                  type="button"
                  onClick={() => void handleBulkToggleArchive('Active')}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw size={13} /> Activate
                </button>
                <button
                  type="button"
                  onClick={() => void handleBulkDeletePallets()}
                  className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 size={13} /> Delete
                </button>
              </div>
            </div>
          )}

          {filteredPallets.length === 0 ? (
            <div className="neon-panel rounded-2xl p-8 text-center space-y-3">
              <Package size={36} className="mx-auto text-cyan-300/70" aria-hidden="true" />
              <h3 className="text-base font-bold text-white">No Pallets Found</h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Add your first wholesale pallet or import an existing backup JSON in Settings.
              </p>
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
              >
                + Add First Pallet
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {filteredPallets.map((pallet) => {
                const st = palletStatsMap.get(pallet.id) || {
                  activeUnits: 0,
                  soldUnits: 0,
                  projectedValue: 0,
                  revenue: 0,
                  count: 0,
                };
                const landedCost = getPalletLandedCost(pallet);
                const isSelected = selectedPalletIds.includes(pallet.id);

                return (
                  <article
                    key={pallet.id}
                    className={`neon-panel rounded-2xl p-4 flex flex-col justify-between gap-3 transition-all ${
                      isSelected ? 'ring-2 ring-cyan-400' : 'hover:border-cyan-400/40'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectPallet(pallet.id)}
                          className="text-left group cursor-pointer min-w-0 flex-1"
                        >
                          <h3 className="text-base font-bold text-white group-hover:text-cyan-300 transition-colors truncate">
                            {pallet.name}
                          </h3>
                          <p className="text-xs text-slate-400 truncate">
                            {pallet.supplier || 'Wholesale Lot'} · {pallet.datePurchased || 'No date'}
                          </p>
                        </button>
                        <button
                          type="button"
                          aria-label={`Select ${pallet.name}`}
                          onClick={() =>
                            setSelectedPalletIds((prev) =>
                              prev.includes(pallet.id)
                                ? prev.filter((id) => id !== pallet.id)
                                : [...prev, pallet.id]
                            )
                          }
                          className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 cursor-pointer"
                        >
                          {isSelected ? <CheckSquare size={18} className="text-cyan-300" /> : <Square size={18} />}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-200">
                          {pallet.boothNumber ? `Booth #${pallet.boothNumber}` : 'Unassigned'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full border ${
                            pallet.status === 'Archived'
                              ? 'bg-slate-800 text-slate-400 border-slate-700'
                              : 'bg-lime-400/10 text-lime-300 border-lime-400/30'
                          }`}
                        >
                          {pallet.status || 'Active'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-cyan-400/10 border border-cyan-400/25 text-cyan-300">
                          {st.activeUnits} active / {st.soldUnits} sold
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-1 text-xs font-mono tabular-nums">
                        <div className="rounded-xl bg-slate-900/80 p-2 border border-slate-800">
                          <div className="text-[10px] text-slate-400">Landed</div>
                          <div className="font-bold text-white">{fmtUsd(landedCost)}</div>
                        </div>
                        <div className="rounded-xl bg-slate-900/80 p-2 border border-slate-800">
                          <div className="text-[10px] text-slate-400">Active Val</div>
                          <div className="font-bold text-cyan-300">{fmtUsd(st.projectedValue)}</div>
                        </div>
                        <div className="rounded-xl bg-slate-900/80 p-2 border border-slate-800">
                          <div className="text-[10px] text-slate-400">Sold Rev</div>
                          <div className="font-bold text-lime-300">{fmtUsd(st.revenue)}</div>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenIntake(pallet.id)}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-lime-300 cursor-pointer"
                        >
                          + Break Down
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openInlineMasterBulkEdit({
                              pallets: [pallet.id],
                              booths: 'all',
                              status: 'Active',
                            })
                          }
                          className="px-2.5 py-1.5 rounded-xl bg-amber-400/10 hover:bg-amber-400/20 border border-amber-400/30 text-xs font-semibold text-amber-200 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <SlidersHorizontal size={12} aria-hidden="true" />
                          <span>Bulk Edit</span>
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => onSelectPallet(pallet.id)}
                        className="px-3 py-1.5 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-400/35 text-xs font-bold text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>Open Lot</span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Master Inventory Register + Inline Mass & Bulk Edit Workbench */}
      {sectionTab === 'inventory' && (
        <div className="space-y-3">
          {/* Multi-Dimensional Filters: Search, Status, Multi-Select Booths & Pallets */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 min-w-0">
            <div className="relative sm:col-span-2 lg:col-span-6 min-w-0">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="Search master inventory"
                value={invSearch}
                onChange={(e) => setInvSearch(e.target.value)}
                placeholder="Search name, description, type (e.g. flashlight), SKU, or pallet..."
                className="w-full min-w-0 pl-9 pr-3 py-2.5 rounded-xl bg-[#11182c] border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400 outline-none"
              />
            </div>
            <select
              aria-label="Filter inventory by status"
              value={invStatus}
              onChange={(e) => setInvStatus(e.target.value as typeof invStatus)}
              className="lg:col-span-3 min-w-0 w-full max-w-full rounded-xl bg-[#11182c] border border-slate-700 px-3 py-2 text-xs text-white"
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Sold">Sold</option>
              <option value="Stolen">Stolen</option>
              <option value="Damaged">Damaged</option>
              <option value="Stale">Stale (30d+)</option>
            </select>
            <button
              type="button"
              onClick={() => setInvFiltersOpen((o) => !o)}
              aria-expanded={invFiltersOpen}
              className={`lg:col-span-3 min-w-0 w-full rounded-xl border px-3 py-2 text-xs font-bold inline-flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                invSelectedBooths !== 'all' || invSelectedPallets !== 'all'
                  ? 'bg-cyan-400/15 border-cyan-400/50 text-cyan-200'
                  : 'bg-[#11182c] border-slate-700 text-slate-200 hover:border-slate-500'
              }`}
            >
              <span className="truncate font-mono">
                Booths {selectedBoothKeys.length}/{allBoothFilterKeys.length} · Pallets{' '}
                {selectedPalletKeys.length}/{allPalletFilterKeys.length}
              </span>
              {invFiltersOpen ? (
                <ChevronUp size={15} className="shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown size={15} className="shrink-0" aria-hidden="true" />
              )}
            </button>
          </div>

          {/* Search-Scoped Select / Deselect Action Strip (keeps all other selections intact!) */}
          {invSearch.trim() && (
            <div className="rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="min-w-0 text-cyan-100">
                <span className="font-bold">
                  {searchMatchedInventory.length} match{searchMatchedInventory.length === 1 ? '' : 'es'}
                </span>{' '}
                for <span className="font-mono text-white">&ldquo;{invSearch.trim()}&rdquo;</span>
                <span className="text-cyan-200/90 ml-1.5 font-mono">
                  ({selectedInSearchCount} selected · {selectedInventoryItems.length} total selected)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={selectedInSearchCount === 0}
                  onClick={() =>
                    setSelectedInvIds((prev) =>
                      deselectMatchingIds(
                        prev,
                        searchMatchedInventory.map((i) => i.id)
                      )
                    )
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 disabled:opacity-40 border border-rose-400/45 text-rose-100 font-bold cursor-pointer"
                >
                  Deselect Matching ({selectedInSearchCount})
                </button>
                <button
                  type="button"
                  disabled={searchMatchedInventory.length === selectedInSearchCount}
                  onClick={() => {
                    setSelectedInvIds((prev) =>
                      selectMatchingIds(
                        prev,
                        searchMatchedInventory.map((i) => i.id)
                      )
                    );
                    if (!invBulkMode) setInvBulkMode(true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-bold cursor-pointer"
                >
                  Select Matching ({searchMatchedInventory.length - selectedInSearchCount})
                </button>
                <button
                  type="button"
                  onClick={() => setInvSearch('')}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                >
                  Clear Search
                </button>
              </div>
            </div>
          )}

          {/* Multi-Select Booths & Pallets Filter Chips (Select/Deselect Any Subset) */}
          {invFiltersOpen && (
            <section
              aria-label="Select or deselect booths and pallets"
              className="rounded-2xl border border-slate-800 bg-[#11182c] p-3 sm:p-3.5 space-y-3 text-xs"
            >
              {/* Booths / Stores Multi-Select */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Store size={13} className="text-cyan-300 shrink-0" aria-hidden="true" />
                    <span className="font-bold text-slate-200">Booths / Stores</span>
                    <span className="font-mono text-[11px] text-slate-400">
                      ({selectedBoothKeys.length} of {allBoothFilterKeys.length} selected)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => updateInvBoothOrPalletFilters('all', invSelectedPallets)}
                      className={`px-2 py-0.5 rounded-lg font-semibold cursor-pointer ${
                        invSelectedBooths === 'all'
                          ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                      }`}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => updateInvBoothOrPalletFilters([], invSelectedPallets)}
                      className={`px-2 py-0.5 rounded-lg font-semibold cursor-pointer ${
                        selectedBoothKeys.length === 0
                          ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                      }`}
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {boothFilterOptions.map((opt) => {
                    const checked = isFilterKeySelected(invSelectedBooths, opt.key);
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() =>
                          updateInvBoothOrPalletFilters(
                            toggleMultiFilterKey(invSelectedBooths, opt.key, allBoothFilterKeys),
                            invSelectedPallets
                          )
                        }
                        className={`px-2.5 py-1.5 rounded-xl border inline-flex items-center gap-1.5 font-semibold transition-colors cursor-pointer ${
                          checked
                            ? 'bg-cyan-400/15 border-cyan-400/50 text-cyan-100'
                            : 'bg-slate-900/80 border-slate-700/80 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        {checked ? (
                          <CheckSquare size={14} className="text-cyan-300 shrink-0" aria-hidden="true" />
                        ) : (
                          <Square size={14} className="text-slate-500 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate max-w-[200px]">{opt.label}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] ${
                            checked ? 'bg-cyan-400/20 text-cyan-200' : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {opt.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Pallets Multi-Select */}
              <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Package size={13} className="text-lime-300 shrink-0" aria-hidden="true" />
                    <span className="font-bold text-slate-200">Pallets</span>
                    <span className="font-mono text-[11px] text-slate-400">
                      ({selectedPalletKeys.length} of {allPalletFilterKeys.length} selected)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => updateInvBoothOrPalletFilters(invSelectedBooths, 'all')}
                      className={`px-2 py-0.5 rounded-lg font-semibold cursor-pointer ${
                        invSelectedPallets === 'all'
                          ? 'bg-lime-400/20 text-lime-200 border border-lime-400/40'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                      }`}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => updateInvBoothOrPalletFilters(invSelectedBooths, [])}
                      className={`px-2 py-0.5 rounded-lg font-semibold cursor-pointer ${
                        selectedPalletKeys.length === 0
                          ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                      }`}
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-0.5">
                  {palletFilterOptions.map((opt) => {
                    const checked = isFilterKeySelected(invSelectedPallets, opt.key);
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() =>
                          updateInvBoothOrPalletFilters(
                            invSelectedBooths,
                            toggleMultiFilterKey(invSelectedPallets, opt.key, allPalletFilterKeys)
                          )
                        }
                        className={`px-2.5 py-1.5 rounded-xl border inline-flex items-center gap-1.5 font-semibold transition-colors cursor-pointer ${
                          checked
                            ? 'bg-lime-400/15 border-lime-400/50 text-lime-100'
                            : 'bg-slate-900/80 border-slate-700/80 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        {checked ? (
                          <CheckSquare size={14} className="text-lime-300 shrink-0" aria-hidden="true" />
                        ) : (
                          <Square size={14} className="text-slate-500 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate max-w-[220px]">{opt.label}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] ${
                            checked ? 'bg-lime-400/20 text-lime-200' : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {opt.count}
                        </span>
                      </button>
                    );
                  })}
                  {palletFilterOptions.length === 0 && (
                    <span className="text-slate-500">No pallets yet.</span>
                  )}
                </div>
              </div>
            </section>
          )}

          {invBulkNotice && (
            <div
              role="status"
              className={`rounded-xl px-4 py-2.5 text-xs border flex items-center justify-between gap-2 ${
                invBulkNotice.tone === 'error'
                  ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
                  : 'bg-lime-500/15 border-lime-400/40 text-lime-200'
              }`}
            >
              <span>{invBulkNotice.text}</span>
              <button
                type="button"
                onClick={() => setInvBulkNotice(null)}
                className="text-slate-300 hover:text-white font-bold px-1.5 cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {/* Pinned Sticky Collapsible Inline Bulk Edit & Live Cost Comparison Dock */}
          {(invBulkMode || selectedInventoryItems.length > 0) && (
            <section
              aria-label="Inline bulk edit controls"
              className={`${
                invBulkPinned
                  ? 'sticky top-[calc(3.5rem+max(0.5rem,env(safe-area-inset-top,0px)))] z-20 max-h-[45dvh] sm:max-h-[62dvh] overflow-y-auto shadow-2xl shadow-black/60'
                  : 'shadow-lg shadow-black/30'
              } rounded-2xl border border-amber-400/50 bg-[#121a30]/95 backdrop-blur-md p-3 sm:p-3.5 space-y-2.5 text-xs`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <SlidersHorizontal size={15} className="text-amber-300 shrink-0" aria-hidden="true" />
                  <h3 className="text-xs sm:text-sm font-extrabold text-white">
                    {invBulkMinimized ? 'Bulk Edit' : 'Inline Mass Edit & Cost Comparison'}
                  </h3>
                  <span className="px-2 py-0.5 rounded-full bg-cyan-400/15 border border-cyan-400/35 text-cyan-200 font-mono text-[11px] shrink-0">
                    {selectedInventoryItems.length} sel ({invSelectionTotals.unitCount}u)
                  </span>
                  {Object.keys(invManualPriceOverrides).length > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-400/15 border border-violet-400/40 text-violet-200 font-mono text-[11px] shrink-0">
                      <span>{Object.keys(invManualPriceOverrides).length} manual</span>
                      <button
                        type="button"
                        onClick={() => setInvManualPriceOverrides({})}
                        title="Reset all manual price overrides back to the bulk rule"
                        className="inline-flex items-center gap-0.5 text-violet-100 hover:text-white underline cursor-pointer ml-0.5"
                      >
                        <RotateCcw size={10} aria-hidden="true" />
                        <span>Reset</span>
                      </button>
                    </span>
                  )}
                  {invBulkMinimized && (
                    <span className="font-mono text-[11px] tabular-nums text-slate-300 flex flex-wrap items-center gap-2">
                      <span className="text-cyan-300">
                        Paid {fmtUsd(invSelectionTotals.totalCostBasis)}
                      </span>
                      <span className="text-lime-300 font-bold">
                        New {fmtUsd(invSelectionTotals.totalProposedListed)}
                      </span>
                      <span
                        className={`font-bold ${
                          invSelectionTotals.totalEstProfit < 0
                            ? 'text-rose-400'
                            : 'text-emerald-300'
                        }`}
                      >
                        {invSelectionTotals.totalEstProfit >= 0 ? '+' : '-'}
                        {fmtUsd(Math.abs(invSelectionTotals.totalEstProfit))}
                      </span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {invBulkMinimized && (
                    <>
                      <button
                        type="button"
                        disabled={selectedInventoryItems.length === 0 || invBulkBusy}
                        onClick={() => void handleApplyMasterBulkEdits(false)}
                        className="px-2.5 py-1 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-extrabold inline-flex items-center gap-1 cursor-pointer"
                      >
                        {invBulkBusy ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Check size={12} aria-hidden="true" />
                        )}
                        <span>Apply ({selectedInventoryItems.length})</span>
                      </button>
                      <button
                        type="button"
                        disabled={selectedInventoryItems.length === 0 || invBulkBusy}
                        onClick={() => void handleApplyMasterBulkEdits(true)}
                        className="px-2.5 py-1 rounded-lg bg-lime-400 hover:bg-lime-300 disabled:opacity-40 text-slate-950 font-extrabold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <QrCode size={12} aria-hidden="true" />
                        <span>Apply &amp; QR</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setInvBulkMinimized((m) => !m)}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-200 font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    {invBulkMinimized ? (
                      <>
                        <ChevronDown size={13} aria-hidden="true" />
                        <span>Expand Rules</span>
                      </>
                    ) : (
                      <>
                        <ChevronUp size={13} aria-hidden="true" />
                        <span>Compact Bar</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setInvBulkPinned((p) => !p)}
                    title={invBulkPinned ? 'Unpin editor from top' : 'Pin editor to top while scrolling'}
                    className={`px-2 py-1 rounded-lg font-semibold border cursor-pointer ${
                      invBulkPinned
                        ? 'bg-cyan-400/15 border-cyan-400/40 text-cyan-200'
                        : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {invBulkPinned ? 'Pinned' : 'Pin Top'}
                  </button>
                  {!invBulkMinimized && (
                    <>
                      <button
                        type="button"
                        onClick={() => setSelectedInvIds(scopedInventory.map((i) => i.id))}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-200 font-semibold cursor-pointer"
                      >
                        Select All ({scopedInventory.length})
                      </button>
                      {selectedInventoryItems.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedInvIds([])}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-200 font-semibold cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedInvIds([]);
                      setInvManualPriceOverrides({});
                      setInvManualCostOverrides({});
                      setInvPriceRule('none');
                      setInvBulkMode(false);
                      setInvBulkMinimized(false);
                    }}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>

              {!invBulkMinimized && (
                <>
              {/* Quick Price Adjustment Presets */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag size={13} className="text-lime-300 mr-0.5 shrink-0" aria-hidden="true" />
                  {(
                    [
                      { id: 'none', val: '0', label: 'Manual / Per-Row' },
                      { id: 'msrp_pct', val: '30', label: '30% MSRP' },
                      { id: 'msrp_pct', val: '50', label: '50% MSRP' },
                      { id: 'msrp_pct', val: '60', label: '60% MSRP' },
                      { id: 'pct_off_current', val: '15', label: '-15% Off Ask' },
                      { id: 'pct_off_current', val: '25', label: '-25% Off Ask' },
                      { id: 'pct_up_current', val: '10', label: '+10% Up' },
                      { id: 'cost_markup_pct', val: '100', label: 'Cost ×2 (+100%)' },
                    ] as const
                  ).map((preset) => {
                    const active =
                      invPriceRule === preset.id &&
                      (preset.id === 'none' || invPriceValue === preset.val);
                    return (
                      <button
                        key={`${preset.id}-${preset.val}`}
                        type="button"
                        onClick={() => {
                          setInvPriceRule(preset.id);
                          setInvPriceValue(preset.val);
                        }}
                        className={`px-2.5 py-1.5 rounded-xl font-bold border cursor-pointer ${
                          active
                            ? 'bg-amber-400 text-slate-950 border-amber-300'
                            : 'bg-slate-900 border-slate-700 text-slate-200 hover:border-slate-500'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                {/* Custom Rule + Target Store / Pallet / Status Row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <select
                      aria-label="Bulk price rule type"
                      value={invPriceRule}
                      onChange={(e) => {
                        setInvPriceRule(e.target.value as BulkPriceRule);
                      }}
                      className="flex-1 min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-white"
                    >
                      <option value="none">Keep / Manual Price</option>
                      <option value="msrp_pct">Custom % of MSRP</option>
                      <option value="pct_off_current">Custom % Off Ask</option>
                      <option value="pct_up_current">Custom % Increase</option>
                      <option value="cost_markup_pct">Cost Basis + % Markup</option>
                      <option value="flat_delta">Flat +/- $ Change</option>
                    </select>
                    {invPriceRule !== 'none' && (
                      <input
                        type="number"
                        step="1"
                        aria-label="Bulk price rule value"
                        value={invPriceValue}
                        onChange={(e) => {
                          setInvPriceValue(e.target.value);
                        }}
                        className="w-16 rounded-xl bg-slate-900 border border-cyan-400/50 px-2 py-1.5 font-mono text-white text-right"
                      />
                    )}
                  </div>

                  <select
                    aria-label="Bulk move selected items to booth or store"
                    value={invBulkTargetBooth}
                    onChange={(e) => setInvBulkTargetBooth(e.target.value)}
                    className="min-w-0 w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-white"
                  >
                    <option value="">Booth: (Keep Current)</option>
                    <option value="__UNASSIGNED__">Move to Unassigned Backstock</option>
                    {stores.map((s) => (
                      <option key={s.boothNumber} value={s.boothNumber}>
                        Move to {formatBoothOptionLabel(s)}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Bulk move selected items to pallet"
                    value={invBulkTargetPallet}
                    onChange={(e) => setInvBulkTargetPallet(e.target.value)}
                    className="min-w-0 w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-white"
                  >
                    <option value="">Pallet: (Keep Current)</option>
                    {pallets.map((p) => (
                      <option key={p.id} value={p.id}>
                        Move to {p.name}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Bulk update status for selected items"
                    value={invBulkTargetStatus}
                    onChange={(e) => setInvBulkTargetStatus(e.target.value)}
                    className="min-w-0 w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-white"
                  >
                    <option value="">Status: (Keep Current)</option>
                    <option value="Active">Set Active</option>
                    <option value="Sold">Set Sold</option>
                    <option value="Stolen">Set Stolen</option>
                    <option value="Damaged">Set Damaged ($0 COGS)</option>
                  </select>

                  <div className="flex flex-col justify-center gap-1">
                    <label
                      className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer"
                      title="Hard floor: never price below Cost Paid + 100% profit (2x cost basis)"
                    >
                      <input
                        type="checkbox"
                        checked={invRespectCostFloor}
                        onChange={(e) => setInvRespectCostFloor(e.target.checked)}
                        className="accent-lime-400"
                      />
                      <span>Hard floor: 2× cost (+100%)</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={invQueueNeedsQr}
                        onChange={(e) => setInvQueueNeedsQr(e.target.checked)}
                        className="accent-cyan-400"
                      />
                      <span>Queue repriced for QR</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Live Cost Basis vs Current Listed vs New Repriced Totals Strip */}
              <div className="rounded-xl bg-slate-950/70 border border-slate-800 px-3 py-2.5 grid grid-cols-2 lg:grid-cols-5 gap-2.5 font-mono tabular-nums">
                <div>
                  <div className="text-[10px] uppercase text-slate-400">Base Cost Paid (COGS)</div>
                  <div className="text-sm font-bold text-cyan-300">
                    {fmtUsd(invSelectionTotals.totalCostBasis)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">Current Listed</div>
                  <div className="text-sm font-bold text-slate-200">
                    {fmtUsd(invSelectionTotals.totalCurrentListed)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">Repriced Listed</div>
                  <div className="text-sm font-bold text-lime-300 flex items-center gap-1.5">
                    <span>{fmtUsd(invSelectionTotals.totalProposedListed)}</span>
                    {Math.abs(invSelectionTotals.totalDelta) >= 0.01 && (
                      <span
                        className={`text-[10px] px-1 rounded ${
                          invSelectionTotals.totalDelta < 0
                            ? 'bg-amber-400/20 text-amber-300'
                            : 'bg-lime-400/20 text-lime-300'
                        }`}
                      >
                        {invSelectionTotals.totalDelta > 0 ? '+' : ''}
                        {fmtUsd(invSelectionTotals.totalDelta)}
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">Est. Gross Profit</div>
                  <div
                    className={`text-sm font-bold ${
                      invSelectionTotals.totalEstProfit < 0 ? 'text-rose-400' : 'text-emerald-300'
                    }`}
                  >
                    {invSelectionTotals.totalEstProfit >= 0 ? '+' : '-'}
                    {fmtUsd(Math.abs(invSelectionTotals.totalEstProfit))}
                  </div>
                </div>
                <div className="col-span-2 lg:col-span-1 flex items-center justify-end gap-1.5 text-[11px]">
                  {invSelectionTotals.belowCostCount > 0 ? (
                    <span className="text-rose-400 font-bold inline-flex items-center gap-1">
                      <AlertTriangle size={13} aria-hidden="true" />
                      {invSelectionTotals.belowCostCount} below cost
                    </span>
                  ) : invSelectionTotals.belowFloorCount > 0 ? (
                    <span className="text-amber-300 font-bold inline-flex items-center gap-1">
                      <AlertTriangle size={13} aria-hidden="true" />
                      {invSelectionTotals.belowFloorCount}{' '}
                      {invRespectCostFloor ? 'manual below 2×' : 'below 2× floor'}
                    </span>
                  ) : invSelectionTotals.floorClampedCount > 0 ? (
                    <span className="text-lime-300 font-bold">
                      {invSelectionTotals.floorClampedCount} held at 2× floor
                    </span>
                  ) : (
                    <span className="text-slate-400">
                      {invSelectionTotals.changedCount} price change(s)
                    </span>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedInventoryItems.length === 0 || invBulkBusy}
                    onClick={() => void handleApplyMasterBulkEdits(false)}
                    className="px-3.5 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {invBulkBusy ? (
                      <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Check size={14} aria-hidden="true" />
                    )}
                    <span>Apply Edits ({selectedInventoryItems.length})</span>
                  </button>
                  <button
                    type="button"
                    disabled={selectedInventoryItems.length === 0 || invBulkBusy}
                    onClick={() => void handleApplyMasterBulkEdits(true)}
                    className="px-3.5 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-40 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <QrCode size={14} aria-hidden="true" />
                    <span>Apply &amp; Print QR Tags</span>
                  </button>
                  <button
                    type="button"
                    disabled={selectedInventoryItems.length === 0}
                    onClick={() =>
                      onOpenTagPrint(
                        'all',
                        selectedInventoryItems.map((i) => i.id)
                      )
                    }
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-cyan-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <QrCode size={13} aria-hidden="true" />
                    <span>Print Selected</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={selectedInventoryItems.length === 0}
                  onClick={() => void handleDeleteSelectedMasterItems()}
                  className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 border border-rose-400/35 text-rose-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Delete Selected</span>
                </button>
              </div>
                </>
              )}
            </section>
          )}

          {/* Inventory List Container */}
          <div className="rounded-2xl border border-slate-800 bg-[#11182c] overflow-hidden">
            <div className="px-3 sm:px-4 py-2.5 border-b border-slate-800 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    const visibleIds = filteredInventory.map((i) => i.id);
                    if (allFilteredInvSelected) {
                      setSelectedInvIds((prev) => deselectMatchingIds(prev, visibleIds));
                    } else {
                      setSelectedInvIds((prev) => selectMatchingIds(prev, visibleIds));
                    }
                  }}
                  className="inline-flex items-center gap-1.5 font-bold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                >
                  {allFilteredInvSelected ? (
                    <CheckSquare size={16} aria-hidden="true" />
                  ) : (
                    <Square size={16} aria-hidden="true" />
                  )}
                  <span>
                    {allFilteredInvSelected
                      ? invSearch.trim()
                        ? 'Deselect Shown'
                        : 'Deselect All'
                      : invSearch.trim()
                        ? 'Select Shown'
                        : 'Select All'}{' '}
                    ({filteredInventory.length})
                  </span>
                </button>

                {/* Selection Filter Pills: All / Selected / Unselected */}
                <div className="inline-flex items-center rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[11px]">
                  {(
                    [
                      { id: 'all', label: `All (${searchMatchedInventory.length})` },
                      { id: 'selected', label: `Selected (${selectedInSearchCount})` },
                      {
                        id: 'unselected',
                        label: `Unselected (${searchMatchedInventory.length - selectedInSearchCount})`,
                      },
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setInvSelectionFilter(pill.id)}
                      className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                        invSelectionFilter === pill.id
                          ? 'bg-cyan-400/20 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setInvGroupByFamily((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 border cursor-pointer ${
                    invGroupByFamily
                      ? 'bg-cyan-400/15 border-cyan-400/45 text-cyan-200'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>{invGroupByFamily ? 'Grouped by Family' : 'Flat List'}</span>
                </button>
                {invGroupByFamily && groupedInventory.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const allCollapsed = groupedInventory.every(
                        (g) => invCollapsedFamilies[g.family]
                      );
                      if (allCollapsed) {
                        setInvCollapsedFamilies({});
                      } else {
                        const next: Record<string, boolean> = {};
                        for (const g of groupedInventory) next[g.family] = true;
                        setInvCollapsedFamilies(next);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 font-semibold cursor-pointer"
                  >
                    {groupedInventory.every((g) => invCollapsedFamilies[g.family])
                      ? 'Expand All'
                      : 'Collapse All'}
                  </button>
                )}
                {!invGroupByFamily && !invShowAll && filteredInventory.length > 120 && (
                  <button
                    type="button"
                    onClick={() => setInvShowAll(true)}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-200 font-semibold cursor-pointer"
                  >
                    Show All {filteredInventory.length}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const next = !invBulkMode;
                    setInvBulkMode(next);
                    if (next && selectedInvIds.length === 0 && scopedInventory.length > 0) {
                      setSelectedInvIds(scopedInventory.map((i) => i.id));
                    }
                  }}
                  className={`px-3 py-1.5 rounded-xl font-bold inline-flex items-center gap-1.5 border cursor-pointer ${
                    invBulkMode
                      ? 'bg-amber-400 text-slate-950 border-amber-300'
                      : 'bg-amber-400/15 hover:bg-amber-400/25 text-amber-200 border-amber-400/35'
                  }`}
                >
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>{invBulkMode ? 'Bulk Edit Active' : 'Bulk Edit'}</span>
                </button>
              </div>
            </div>

            {(() => {
              const renderInventoryRow = (item: PalletItem) => {
                const thumb = getRenderableImageSrc(parseImageUrls(item.imageUrl)[0]);
                const isSelected = selectedInvIdSet.has(item.id);
                const showInlineCompare = invBulkMode || isSelected;
                const effectiveCost =
                  invManualCostOverrides[item.id] !== undefined
                    ? invManualCostOverrides[item.id]
                    : Number(item.costBasis) || 0;
                const preview = computeBulkRepricePreview(
                  { ...item, costBasis: effectiveCost },
                  {
                    rule: isSelected ? invPriceRule : 'none',
                    value: parsedInvPriceValue,
                    respectCostFloor: invRespectCostFloor,
                    costFloorMultiplier: DEFAULT_PROFIT_FLOOR_MULTIPLIER,
                    enforceFloorOnManual: false,
                    manualOverride: invManualPriceOverrides[item.id],
                  }
                );
                const palletLabel = palletNameById.get(item.palletId);
                const tax = classifyInventoryItem(item);

                return (
                  <div
                    key={item.id}
                    className={`px-3 sm:px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 transition-colors ${
                      isSelected ? 'bg-cyan-400/5' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <button
                        type="button"
                        aria-label={`Select ${item.name}`}
                        onClick={() =>
                          setSelectedInvIds((prev) =>
                            prev.includes(item.id)
                              ? prev.filter((id) => id !== item.id)
                              : [...prev, item.id]
                          )
                        }
                        className="p-1 text-slate-400 hover:text-cyan-300 cursor-pointer shrink-0"
                      >
                        {isSelected ? (
                          <CheckSquare size={18} className="text-cyan-300" />
                        ) : (
                          <Square size={18} />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenItem(item)}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="h-10 w-10 rounded-xl bg-slate-900 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                          {thumb ? (
                            <img src={thumb} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <Package size={16} className="text-slate-500" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white hover:text-cyan-300 truncate">
                            {item.name}
                          </div>
                          {invSearch.trim() && item.description && (
                            <div className="text-[11px] text-slate-400 truncate mt-0.5">
                              {item.description}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-400 mt-0.5">
                            <span>{item.sku}</span>
                            <span>·</span>
                            <span>Qty {item.quantity || 1}</span>
                            <span>·</span>
                            <span className="text-cyan-300">
                              {normalizeBoothNumber(item.boothNumber) || 'Backstock'}
                            </span>
                            {!invGroupByFamily && (
                              <>
                                <span>·</span>
                                <span className="text-violet-300">{tax.type}</span>
                              </>
                            )}
                            {palletLabel && (
                              <>
                                <span>·</span>
                                <span className="text-slate-400 truncate max-w-[160px]">
                                  {palletLabel}
                                </span>
                              </>
                            )}
                            <span>·</span>
                            <span>{item.status}</span>
                            {Number(item.msrp) > 0 && (
                              <>
                                <span>·</span>
                                <span className="text-slate-300">
                                  MSRP {fmtUsd(Number(item.msrp))}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </button>
                    </div>

                    {/* Side-by-side Base Cost Paid vs Current Listed vs New Repriced Ask & Est. Profit */}
                    {showInlineCompare ? (
                      <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 pl-8 lg:pl-0 shrink-0 font-mono text-xs tabular-nums">
                        <label
                          className="inline-flex items-center gap-1 text-cyan-300"
                          title="Base Cost Basis paid per unit (editable)"
                        >
                          <span className="text-[10px] uppercase text-slate-400">Paid</span>
                          <NumericInput
                            min={0}
                            blurOnEnter
                            aria-label={`Base cost paid for ${item.name}`}
                            value={effectiveCost}
                            onValueChange={(val) => {
                              setInvManualCostOverrides((prev) => ({ ...prev, [item.id]: val }));
                              setSelectedInvIds((prev) =>
                                prev.includes(item.id) ? prev : [...prev, item.id]
                              );
                            }}
                            onEmptyBlur={() => {
                              setInvManualCostOverrides((prev) => {
                                if (prev[item.id] === undefined) return prev;
                                const next = { ...prev };
                                delete next[item.id];
                                return next;
                              });
                            }}
                            className="w-24 sm:w-20 px-1.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-cyan-300 text-right outline-none focus:border-cyan-400"
                          />
                        </label>

                        <span className="text-slate-400" title="Currently listed asking price">
                          Now{' '}
                          <span
                            className={
                              preview.changed ? 'line-through text-slate-500' : 'text-slate-200'
                            }
                          >
                            {fmtUsd(preview.currentListed)}
                          </span>
                        </span>

                        <label
                          className="inline-flex items-center gap-1 text-lime-300 font-bold"
                          title={
                            preview.floorPrice > 0
                              ? `New repriced asking price (2× floor: ${fmtUsd(preview.floorPrice)}; manual edits stick — clear to reset to rule)`
                              : 'New repriced asking price (editable; manual edits stick)'
                          }
                        >
                          <span className="text-[10px] uppercase text-slate-400">New $</span>
                          <NumericInput
                            min={0}
                            blurOnEnter
                            aria-label={`New asking price for ${item.name}`}
                            value={preview.proposedPrice}
                            onValueChange={(val) => {
                              setInvManualPriceOverrides((prev) => ({ ...prev, [item.id]: val }));
                              setSelectedInvIds((prev) =>
                                prev.includes(item.id) ? prev : [...prev, item.id]
                              );
                            }}
                            onEmptyBlur={() => {
                              setInvManualPriceOverrides((prev) => {
                                if (prev[item.id] === undefined) return prev;
                                const next = { ...prev };
                                delete next[item.id];
                                return next;
                              });
                            }}
                            className={`w-24 sm:w-20 px-2 py-1 rounded-lg bg-slate-900 border font-bold text-right outline-none focus:border-cyan-400 ${
                              preview.isManualOverride && preview.belowFloor
                                ? 'border-amber-400/80 ring-1 ring-amber-400/35 text-amber-200'
                                : preview.isManualOverride
                                  ? 'border-violet-400/80 ring-1 ring-violet-400/35 text-violet-200'
                                  : 'border-slate-700 text-lime-300'
                            }`}
                          />
                        </label>

                        {preview.isManualOverride && (
                          <button
                            type="button"
                            onClick={() => {
                              setInvManualPriceOverrides((prev) => {
                                const next = { ...prev };
                                delete next[item.id];
                                return next;
                              });
                            }}
                            aria-label={`Reset manual price for ${item.name}`}
                            title="Manual override active — click to reset back to bulk rule"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/40 text-violet-200 text-[10px] font-bold cursor-pointer"
                          >
                            <span>Manual</span>
                            <RotateCcw size={10} aria-hidden="true" />
                          </button>
                        )}

                        {preview.isManualOverride && preview.belowFloor && preview.floorPrice > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <span
                              className="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-200 text-[10px] font-bold"
                              title={`Below 2× cost floor (${fmtUsd(preview.floorPrice)})`}
                            >
                              Below 2× ({fmtUsd(preview.floorPrice)})
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setInvManualPriceOverrides((prev) => ({
                                  ...prev,
                                  [item.id]: preview.floorPrice,
                                }));
                              }}
                              title={`Set to 2× cost floor (${fmtUsd(preview.floorPrice)})`}
                              className="px-1.5 py-0.5 rounded bg-cyan-400/20 hover:bg-cyan-400/30 border border-cyan-400/40 text-cyan-200 text-[10px] font-bold cursor-pointer"
                            >
                              Use 2×
                            </button>
                          </span>
                        )}

                        {preview.floorClamped && (
                          <span
                            className="px-1.5 py-0.5 rounded bg-cyan-400/20 text-cyan-200 text-[10px] font-bold"
                            title={`Held at 2× cost basis (${fmtUsd(preview.floorPrice)})`}
                          >
                            2× Floor
                          </span>
                        )}

                        {preview.changed && (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              preview.delta < 0
                                ? 'bg-amber-400/20 text-amber-300'
                                : 'bg-lime-400/20 text-lime-300'
                            }`}
                          >
                            {preview.delta > 0 ? '+' : ''}
                            {fmtUsd(preview.delta)}
                          </span>
                        )}

                        <span
                          className={`font-bold min-w-[64px] text-right ${
                            preview.belowCost ? 'text-rose-400' : 'text-emerald-300'
                          }`}
                          title="Estimated profit above base cost paid"
                        >
                          {preview.estProfit >= 0 ? '+' : '-'}
                          {fmtUsd(Math.abs(preview.estProfit))}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between lg:justify-end gap-3 pl-8 lg:pl-0 shrink-0 font-mono tabular-nums text-xs">
                        <span className="text-cyan-300/90 text-[11px]">
                          Paid {fmtUsd(Number(item.costBasis) || 0)}
                        </span>
                        <span className="font-bold text-lime-300">
                          {fmtUsd(Number(item.resaleValue) || 0)}
                        </span>
                        <span
                          className={`text-[11px] font-semibold ${
                            preview.belowCost ? 'text-rose-400' : 'text-emerald-300/90'
                          }`}
                        >
                          {preview.estProfit >= 0 ? '+' : '-'}
                          {fmtUsd(Math.abs(preview.estProfit))}
                        </span>
                      </div>
                    )}
                  </div>
                );
              };

              if (filteredInventory.length === 0) {
                return (
                  <div className="p-8 text-center text-xs text-slate-400 space-y-1.5">
                    {selectedBoothKeys.length === 0 ? (
                      <p>
                        No booths selected — tap one or more booths above (or click{' '}
                        <strong className="text-cyan-300">All</strong>) to show inventory.
                      </p>
                    ) : selectedPalletKeys.length === 0 ? (
                      <p>
                        No pallets selected — tap one or more pallets above (or click{' '}
                        <strong className="text-lime-300">All</strong>) to show inventory.
                      </p>
                    ) : (
                      <p>No matching inventory records.</p>
                    )}
                  </div>
                );
              }

              if (!invGroupByFamily) {
                return (
                  <div className="divide-y divide-slate-800/80">
                    {(invShowAll ? filteredInventory : filteredInventory.slice(0, 120)).map(
                      renderInventoryRow
                    )}
                  </div>
                );
              }

              return (
                <div className="divide-y divide-slate-800">
                  {groupedInventory.map((familyGroup) => {
                    const isCollapsed = Boolean(invCollapsedFamilies[familyGroup.family]);
                    const famIds = familyGroup.items.map((it) => it.id);
                    const famSelectedCount = famIds.filter((id) => selectedInvIdSet.has(id)).length;
                    const allFamSelected = famIds.length > 0 && famSelectedCount === famIds.length;

                    return (
                      <div key={familyGroup.family} className="bg-[#0e1526]/40">
                        {/* Product Family Header */}
                        <div className="px-3 sm:px-4 py-2.5 bg-[#15203a] border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={allFamSelected}
                              aria-label={`${allFamSelected ? 'Deselect' : 'Select'} all items in ${familyGroup.family}`}
                              onClick={() => {
                                setSelectedInvIds((prev) =>
                                  allFamSelected
                                    ? deselectMatchingIds(prev, famIds)
                                    : selectMatchingIds(prev, famIds)
                                );
                                if (!allFamSelected && !invBulkMode) setInvBulkMode(true);
                              }}
                              className="p-1 text-slate-300 hover:text-cyan-300 cursor-pointer shrink-0"
                            >
                              {allFamSelected ? (
                                <CheckSquare size={17} className="text-cyan-300" aria-hidden="true" />
                              ) : (
                                <Square size={17} aria-hidden="true" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                setInvCollapsedFamilies((prev) => ({
                                  ...prev,
                                  [familyGroup.family]: !prev[familyGroup.family],
                                }))
                              }
                              aria-expanded={!isCollapsed}
                              className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer"
                            >
                              {isCollapsed ? (
                                <ChevronDown size={16} className="text-cyan-300 shrink-0" aria-hidden="true" />
                              ) : (
                                <ChevronUp size={16} className="text-cyan-300 shrink-0" aria-hidden="true" />
                              )}
                              <span className="text-xs sm:text-sm font-extrabold text-white truncate">
                                {familyGroup.family}
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-[10px] font-mono text-slate-300 shrink-0">
                                {familyGroup.items.length} · {familyGroup.unitCount}u
                              </span>
                              {famSelectedCount > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-cyan-400/15 border border-cyan-400/35 text-[10px] font-mono text-cyan-200 shrink-0">
                                  {famSelectedCount}/{famIds.length} sel
                                </span>
                              )}
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedInvIds(famIds);
                                setInvBulkMode(true);
                              }}
                              title={`Select ONLY ${familyGroup.family} items for bulk edit`}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-bold border bg-amber-400/15 hover:bg-amber-400/25 border-amber-400/40 text-amber-200 cursor-pointer shrink-0"
                            >
                              Select Only ({famIds.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedInvIds((prev) =>
                                  allFamSelected
                                    ? deselectMatchingIds(prev, famIds)
                                    : selectMatchingIds(prev, famIds)
                                );
                                if (!allFamSelected && !invBulkMode) setInvBulkMode(true);
                              }}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer shrink-0 ${
                                allFamSelected
                                  ? 'bg-rose-500/15 hover:bg-rose-500/25 border-rose-400/40 text-rose-200'
                                  : 'bg-cyan-400/15 hover:bg-cyan-400/25 border-cyan-400/40 text-cyan-200'
                              }`}
                            >
                              {allFamSelected ? 'Deselect' : '+ Add All'}
                            </button>
                          </div>
                        </div>

                        {/* Product Types Nested Inside Family */}
                        {!isCollapsed && (
                          <div className="divide-y divide-slate-800/70">
                            {familyGroup.types.map((typeGroup) => {
                              const typeIds = typeGroup.items.map((it) => it.id);
                              const typeSelectedCount = typeIds.filter((id) =>
                                selectedInvIdSet.has(id)
                              ).length;
                              const allTypeSelected =
                                typeIds.length > 0 && typeSelectedCount === typeIds.length;

                              return (
                                <div key={typeGroup.type}>
                                  <div className="px-3 sm:px-4 py-1.5 bg-slate-900/70 border-b border-slate-800/60 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <button
                                        type="button"
                                        role="checkbox"
                                        aria-checked={allTypeSelected}
                                        aria-label={`${allTypeSelected ? 'Deselect' : 'Select'} all ${typeGroup.type}`}
                                        onClick={() => {
                                          setSelectedInvIds((prev) =>
                                            allTypeSelected
                                              ? deselectMatchingIds(prev, typeIds)
                                              : selectMatchingIds(prev, typeIds)
                                          );
                                          if (!allTypeSelected && !invBulkMode) setInvBulkMode(true);
                                        }}
                                        className="p-0.5 text-slate-400 hover:text-cyan-300 cursor-pointer shrink-0"
                                      >
                                        {allTypeSelected ? (
                                          <CheckSquare size={15} className="text-cyan-300" aria-hidden="true" />
                                        ) : (
                                          <Square size={15} aria-hidden="true" />
                                        )}
                                      </button>
                                      <span className="font-bold text-violet-300 truncate">
                                        {typeGroup.type}
                                      </span>
                                      <span className="font-mono text-slate-400 shrink-0">
                                        {typeGroup.items.length} listing{typeGroup.items.length === 1 ? '' : 's'} · {typeGroup.unitCount} unit{typeGroup.unitCount === 1 ? '' : 's'}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedInvIds(typeIds);
                                          setInvBulkMode(true);
                                        }}
                                        title={`Select ONLY ${typeGroup.type} for bulk edit`}
                                        className="px-2 py-0.5 rounded-md font-bold bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/35 text-amber-200 cursor-pointer shrink-0"
                                      >
                                        Select Only ({typeIds.length})
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedInvIds((prev) =>
                                            allTypeSelected
                                              ? deselectMatchingIds(prev, typeIds)
                                              : selectMatchingIds(prev, typeIds)
                                          );
                                          if (!allTypeSelected && !invBulkMode) setInvBulkMode(true);
                                        }}
                                        className={`px-2 py-0.5 rounded-md font-bold cursor-pointer shrink-0 ${
                                          allTypeSelected
                                            ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-200'
                                            : 'bg-slate-800 hover:bg-slate-700 text-cyan-200'
                                        }`}
                                      >
                                        {allTypeSelected ? 'Deselect' : '+ Add'}
                                      </button>
                                    </div>
                                  </div>
                                  <div className="divide-y divide-slate-800/70">
                                    {typeGroup.items.map(renderInventoryRow)}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Booth Restock Checklist */}
      {sectionTab === 'restock' && (
        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-white">Booth Restock Checklist</h2>
            <p className="text-xs text-slate-400">
              Items that sold at a booth while identical sibling stock is sitting in Unassigned Backstock.
            </p>
          </div>
          {restockSuggestions.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              All sold booth items with backstock siblings are currently restocked.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {restockSuggestions.map(({ soldItem, backstockItem, targetBooth }) => (
                <div
                  key={`${soldItem.id}-${backstockItem.id}`}
                  className="py-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">
                      {backstockItem.name}
                    </div>
                    <div className="text-xs font-mono text-slate-400">
                      Sold at Booth #{targetBooth} · {backstockItem.quantity || 1} unit(s) ready in backstock
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRestockMove(backstockItem, targetBooth)}
                    className="px-3 py-1.5 rounded-xl bg-lime-400 text-slate-950 text-xs font-bold cursor-pointer"
                  >
                    Restock to #{targetBooth}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Live Listings Feed */}
      {sectionTab === 'listings' && (
        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
          <h2 className="text-sm font-bold text-white">Live Marketplace Listings</h2>
          {liveListings.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              No active items have Facebook or eBay listing URLs attached yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {liveListings.map((item) => (
                <div key={item.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenItem(item)}
                    className="text-left min-w-0 cursor-pointer"
                  >
                    <div className="text-sm font-semibold text-white hover:text-cyan-300 truncate">
                      {item.name}
                    </div>
                    <div className="text-xs font-mono text-slate-400">
                      {item.sku} · {fmtUsd(Number(item.resaleValue) || 0)}
                    </div>
                  </button>
                  <div className="flex items-center gap-2">
                    {sanitizeExternalUrl(item.facebookUrl) && (
                      <a
                        href={sanitizeExternalUrl(item.facebookUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-lg bg-cyan-400/15 border border-cyan-400/30 text-xs text-cyan-300 inline-flex items-center gap-1"
                      >
                        Facebook <ExternalLink size={12} />
                      </a>
                    )}
                    {sanitizeExternalUrl(item.ebayUrl) && (
                      <a
                        href={sanitizeExternalUrl(item.ebayUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-lg bg-lime-400/15 border border-lime-400/30 text-xs text-lime-300 inline-flex items-center gap-1"
                      >
                        eBay <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Single or Bulk Pallet Dialog */}
      <NeonDialog
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Add Wholesale Pallet"
        subtitle="Log landed acquisition cost and assign default booth"
        maxWidthClass="max-w-xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="create-pallet-form"
              disabled={
                createMode === 'receipt' && (receiptBusy || plannedReceiptPallets.length === 0)
              }
              className="px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {createMode === 'single'
                ? 'Create Pallet'
                : createMode === 'receipt'
                  ? plannedReceiptPallets.length > 1
                    ? `Create ${plannedReceiptPallets.length} Pallets`
                    : 'Create 1 Pallet'
                  : 'Create All Pallets'}
            </button>
          </>
        }
      >
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setCreateMode('single')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              createMode === 'single'
                ? 'bg-cyan-400/20 text-cyan-300 border border-cyan-400/40'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            Single Pallet (4-Part Cost)
          </button>
          <button
            type="button"
            onClick={() => setCreateMode('receipt')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              createMode === 'receipt'
                ? 'bg-lime-400/20 text-lime-300 border border-lime-400/40'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>Scan Receipt / PDF (AI)</span>
          </button>
          <button
            type="button"
            onClick={() => setCreateMode('bulk')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              createMode === 'bulk'
                ? 'bg-cyan-400/20 text-cyan-300 border border-cyan-400/40'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            Bulk Add Multiple
          </button>
        </div>

        <form id="create-pallet-form" onSubmit={(e) => void handleCreatePallet(e)} className="space-y-3 min-w-0">
          {createMode === 'receipt' ? (
            <div className="space-y-3 min-w-0">
              <div className="rounded-xl border border-slate-700/80 bg-slate-900/80 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-white flex items-center gap-1.5">
                      <FileText size={14} className="text-lime-300" aria-hidden="true" />
                      <span>Auction Settlement PDF or Receipt Photo</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Reads scanned image PDFs (1–10+ pages) and photos with Gemini Vision. Groups the full invoice into 1 pallet by default, or split multi-lot receipts per lot.
                    </p>
                  </div>
                  <input
                    ref={receiptFileInputRef}
                    type="file"
                    accept=".pdf,image/*"
                    className="hidden"
                    onChange={(e) => {
                      void handleScanReceiptFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={receiptBusy}
                    onClick={() => receiptFileInputRef.current?.click()}
                    className="px-3 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {receiptBusy ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Upload size={14} />
                    )}
                    <span>{scannedReceipt ? 'Scan Different File' : 'Upload Receipt PDF / Photo'}</span>
                  </button>
                </div>

                {receiptStatus && (
                  <div
                    role="status"
                    className={`rounded-lg px-3 py-2 text-xs border ${
                      receiptStatus.tone === 'error'
                        ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
                        : 'bg-cyan-500/10 border-cyan-400/30 text-cyan-200'
                    }`}
                  >
                    {receiptStatus.text}
                  </div>
                )}
              </div>

              {scannedReceipt && (
                <div className="space-y-3">
                  {/* Invoice metadata & grouping toggle */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                      <span>
                        <strong className="text-white">{scannedReceipt.lots.length || 1} lot(s)</strong>
                        {' · '}
                        {scannedReceipt.pageCount || 1} page(s)
                        {scannedReceipt.invoiceNumber ? ` · Inv #${scannedReceipt.invoiceNumber}` : ''}
                      </span>
                      {receiptModelUsed && (
                        <span className="font-mono text-cyan-300">{receiptModelUsed}</span>
                      )}
                    </div>

                    {scannedReceipt.lots.length > 1 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1">
                          <Split size={12} className="text-cyan-300" aria-hidden="true" />
                          <span>Multi-Lot Invoice Grouping</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => applyReceiptAndPlan(scannedReceipt, 'combine_invoice')}
                            className={`px-3 py-2 rounded-xl text-left text-xs border cursor-pointer ${
                              receiptGroupingMode === 'combine_invoice'
                                ? 'bg-cyan-400/15 border-cyan-400/50 text-cyan-200 font-bold'
                                : 'bg-slate-900 border-slate-700 text-slate-300'
                            }`}
                          >
                            <div>1 Pallet — Entire Invoice (Default)</div>
                            <div className="text-[10px] font-normal text-slate-400">
                              Combine all {scannedReceipt.lots.length} lots into one pallet buy
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => applyReceiptAndPlan(scannedReceipt, 'split_by_lot')}
                            className={`px-3 py-2 rounded-xl text-left text-xs border cursor-pointer ${
                              receiptGroupingMode === 'split_by_lot'
                                ? 'bg-lime-400/15 border-lime-400/50 text-lime-200 font-bold'
                                : 'bg-slate-900 border-slate-700 text-slate-300'
                            }`}
                          >
                            <div>Split by Lot ({scannedReceipt.lots.length} Pallets)</div>
                            <div className="text-[10px] font-normal text-slate-400">
                              Pro-rata buyer&apos;s premium, freight &amp; tax
                            </div>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Editable Invoice-Level 4-Part Totals */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label
                          htmlFor="receipt-merch-total"
                          className="block text-[11px] font-semibold text-slate-400 mb-0.5"
                        >
                          Lot / Hammer Total ($)
                        </label>
                        <input
                          id="receipt-merch-total"
                          type="number"
                          step="0.01"
                          value={scannedReceipt.merchandiseSubtotal}
                          onChange={(e) =>
                            handleUpdateReceiptTotal('merchandiseSubtotal', e.target.value)
                          }
                          className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white outline-none focus:border-cyan-400"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="receipt-premium-total"
                          className="block text-[11px] font-semibold text-slate-400 mb-0.5"
                        >
                          Buyer&apos;s Premium ($)
                        </label>
                        <input
                          id="receipt-premium-total"
                          type="number"
                          step="0.01"
                          value={scannedReceipt.buyersPremiumTotal}
                          onChange={(e) =>
                            handleUpdateReceiptTotal('buyersPremiumTotal', e.target.value)
                          }
                          className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white outline-none focus:border-cyan-400"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="receipt-freight-total"
                          className="block text-[11px] font-semibold text-slate-400 mb-0.5"
                        >
                          Inbound Freight ($)
                        </label>
                        <input
                          id="receipt-freight-total"
                          type="number"
                          step="0.01"
                          value={scannedReceipt.inboundFreightTotal}
                          onChange={(e) =>
                            handleUpdateReceiptTotal('inboundFreightTotal', e.target.value)
                          }
                          className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white outline-none focus:border-cyan-400"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="receipt-other-total"
                          className="block text-[11px] font-semibold text-slate-400 mb-0.5"
                        >
                          Tax / Other Landed Fees ($)
                        </label>
                        <input
                          id="receipt-other-total"
                          type="number"
                          step="0.01"
                          value={Number(
                            (
                              (scannedReceipt.taxTotal || 0) +
                              (scannedReceipt.otherFeesTotal || 0)
                            ).toFixed(2)
                          )}
                          onChange={(e) => handleUpdateReceiptTotal('taxTotal', e.target.value)}
                          className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white outline-none focus:border-cyan-400"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Planned Pallets Preview */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-200">
                        Pallets to Create ({plannedReceiptPallets.length})
                      </span>
                      <span className="font-mono font-bold text-lime-300">
                        Total:{' '}
                        {fmtUsd(
                          plannedReceiptPallets.reduce((s, p) => s + p.purchaseCost, 0)
                        )}
                      </span>
                    </div>

                    {plannedReceiptPallets.map((plan, idx) => (
                      <div
                        key={plan.tempId}
                        className="rounded-xl border border-slate-700/80 bg-slate-900 p-2.5 space-y-1.5"
                      >
                        <input
                          type="text"
                          aria-label={`Planned pallet ${idx + 1} name`}
                          value={plan.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPlannedReceiptPallets((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, name: val } : row))
                            );
                          }}
                          className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-white outline-none focus:border-cyan-400"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-300">
                          <span>
                            Hammer {fmtUsd(plan.merchandisePrice)} + Prem {fmtUsd(plan.buyersPremium)}
                            {plan.inboundFreight > 0 ? ` + Frt ${fmtUsd(plan.inboundFreight)}` : ''}
                            {plan.otherLandedFees > 0 ? ` + Tax/Fees ${fmtUsd(plan.otherLandedFees)}` : ''}
                          </span>
                          <span className="font-bold text-cyan-300">
                            = {fmtUsd(plan.purchaseCost)}
                          </span>
                        </div>
                        {plan.notes && (
                          <p className="text-[11px] text-slate-400 line-clamp-2">{plan.notes}</p>
                        )}
                      </div>
                    ))}

                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={attachReceiptDoc}
                        onChange={(e) => setAttachReceiptDoc(e.target.checked)}
                        className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                      />
                      <span>
                        Attach &ldquo;{receiptSourceFile?.name || 'receipt'}&rdquo; to pallet Invoice Vault
                      </span>
                    </label>
                  </div>
                </div>
              )}
            </div>
          ) : createMode === 'single' ? (
            <>
              <div>
                <label htmlFor="new-pallet-name" className="block text-xs font-semibold text-slate-300 mb-1">
                  Pallet / Lot Name *
                </label>
                <input
                  id="new-pallet-name"
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Milwaukee M18 Return Lot #14"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="new-pallet-merch" className="block text-xs font-semibold text-slate-300 mb-1">
                    Merchandise / Hammer ($)
                  </label>
                  <input
                    id="new-pallet-merch"
                    type="number"
                    step="0.01"
                    value={newMerchPrice}
                    onChange={(e) => setNewMerchPrice(e.target.value)}
                    placeholder="1200.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label htmlFor="new-pallet-premium" className="block text-xs font-semibold text-slate-300 mb-1">
                    Buyer&apos;s Premium ($)
                  </label>
                  <input
                    id="new-pallet-premium"
                    type="number"
                    step="0.01"
                    value={newPremium}
                    onChange={(e) => setNewPremium(e.target.value)}
                    placeholder="180.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label htmlFor="new-pallet-freight" className="block text-xs font-semibold text-slate-300 mb-1">
                    Inbound Freight ($)
                  </label>
                  <input
                    id="new-pallet-freight"
                    type="number"
                    step="0.01"
                    value={newFreight}
                    onChange={(e) => setNewFreight(e.target.value)}
                    placeholder="150.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label htmlFor="new-pallet-other" className="block text-xs font-semibold text-slate-300 mb-1">
                    Other Landed Fees ($)
                  </label>
                  <input
                    id="new-pallet-other"
                    type="number"
                    step="0.01"
                    value={newOtherFees}
                    onChange={(e) => setNewOtherFees(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="bulk-pallets-input" className="block text-xs font-semibold text-slate-300 mb-1">
                One pallet per line: Name, Total Landed Cost, Supplier
              </label>
              <textarea
                id="bulk-pallets-input"
                rows={5}
                required
                value={bulkLinesText}
                onChange={(e) => setBulkLinesText(e.target.value)}
                placeholder={'Milwaukee Tools Lot A, 1600, B-Stock\nDeWalt Return Pallet B, 1420, Brownsburg Auction'}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white outline-none focus:border-cyan-400"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="new-pallet-supplier" className="block text-xs font-semibold text-slate-300 mb-1">
                Supplier / Auction Source
              </label>
              <input
                id="new-pallet-supplier"
                type="text"
                value={newSupplier}
                onChange={(e) => setNewSupplier(e.target.value)}
                placeholder="B-Stock / Brownsburg / Direct"
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
            <div>
              <label htmlFor="new-pallet-date" className="block text-xs font-semibold text-slate-300 mb-1">
                Purchase Date
              </label>
              <input
                id="new-pallet-date"
                type="date"
                value={newDatePurchased}
                onChange={(e) => setNewDatePurchased(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 min-w-0">
            <div className="min-w-0">
              <label htmlFor="new-pallet-booth" className="block text-xs font-semibold text-slate-300 mb-1">
                Default Booth / Location
              </label>
              <select
                id="new-pallet-booth"
                value={newBooth}
                onChange={(e) => setNewBooth(e.target.value)}
                className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              >
                <option value="">Unassigned Backstock</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="new-pallet-loc-note" className="block text-xs font-semibold text-slate-300 mb-1">
                Location Note (optional)
              </label>
              <input
                id="new-pallet-loc-note"
                type="text"
                value={newLocationNote}
                onChange={(e) => setNewLocationNote(e.target.value)}
                placeholder="Trader Buck's - Crawfordsville"
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>
        </form>
      </NeonDialog>
    </div>
  );
}
