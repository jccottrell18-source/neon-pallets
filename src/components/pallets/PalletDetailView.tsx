import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpDown,
  Camera,
  CheckSquare,
  ClipboardCheck,
  DollarSign,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  FolderInput,
  Grid,
  Layers,
  Link2,
  Loader2,
  Paperclip,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { saveAttachmentRecord } from '../../db/indexedDb';
import { analyzeProductImage } from '../../services/geminiService';
import { useInventory } from '../../state/InventoryContext';
import {
  ensureSoldDate,
  getBaseSku,
  getStatusSkuSuffix,
  isItemStale,
  type ItemStatus,
  type Pallet,
  type PalletDocument,
  type PalletItem,
} from '../../types';
import { getCostProfitFloor } from '../../utils/bulkPriceHelper';
import {
  applyStatusCogsTransition,
  calculateSingleItemWeightedCost,
  calculateWeightedCosts,
  getPalletLandedCost,
  getPalletLandedCostBreakdown,
  isItemUnsalvageableForCogs,
  isUnsalvageableCondition,
} from '../../utils/costCalculator';
import {
  VAULT_DOCUMENT_ACCEPT,
  compressFileForIntakeSinglePass,
  getDocumentFormatBadge,
  getRenderableImageSrc,
  isDownloadPreferredDocument,
  isGoogleWorkspaceShortcutFile,
  isLegacyAttachmentUrl,
  normalizeDocumentDataUrl,
  openOrDownloadVaultDocument,
  parseExternalDocumentLink,
  parseImageUrls,
  readFileAsDataUrl,
} from '../../utils/imageUtils';
import {
  consolidatePalletDuplicates,
  countConsolidatablePalletDuplicates,
} from '../../utils/itemGroupingHelper';
import {
  deselectMatchingIds,
  matchesInventorySearch,
  selectMatchingIds,
} from '../../utils/productTaxonomy';
import { downloadCsvReport, downloadPdfReport } from '../../utils/reportExporter';
import { formatBoothOptionLabel, normalizeBoothNumber } from '../../utils/storeDirectory';
import NeonDialog from '../layout/NeonDialog';
import NumericInput from '../layout/NumericInput';

export interface PalletDetailViewProps {
  palletId: string;
  onBack: () => void;
  onOpenIntake: (palletId: string) => void;
  onOpenItem: (item: PalletItem) => void;
  onOpenTagPrint: (selectedIds: string[]) => void;
  onOpenAudit: (palletId: string) => void;
}

type StatusTab = 'All' | 'Active' | 'Sold' | 'Stolen' | 'Damaged' | 'Multiples' | 'Stale 30d+';
type SortField = 'dateAdded' | 'sku' | 'msrp' | 'resaleValue';

export default function PalletDetailView({
  palletId,
  onBack,
  onOpenIntake,
  onOpenItem,
  onOpenTagPrint,
  onOpenAudit,
}: PalletDetailViewProps) {
  const {
    pallets,
    items,
    stores,
    settings,
    updatePallet,
    upsertItems,
    deleteItems,
    upsertStore,
  } = useInventory();

  const pallet = pallets.find((p) => p.id === palletId);
  const palletItems = useMemo(
    () => items.filter((it) => it.palletId === palletId),
    [items, palletId]
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [statusTab, setStatusTab] = useState<StatusTab>('Active');
  const [boothFilter, setBoothFilter] = useState<string>('All');
  const [sortBy, setSortBy] = useState<SortField>('dateAdded');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  // Bulk Grid Inline Editor
  const [bulkGridMode, setBulkGridMode] = useState(false);
  const [gridEdits, setGridEdits] = useState<Record<string, PalletItem>>({});

  // Landed Cost & Document Vault Modal
  const [showLotEditor, setShowLotEditor] = useState(false);
  const [editName, setEditName] = useState('');
  const [editSupplier, setEditSupplier] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editBooth, setEditBooth] = useState('');
  const [editStatus, setEditStatus] = useState<'Active' | 'Archived'>('Active');
  const [editMerch, setEditMerch] = useState('0');
  const [editPremium, setEditPremium] = useState('0');
  const [editFreight, setEditFreight] = useState('0');
  const [editOther, setEditOther] = useState('0');
  const [editDocs, setEditDocs] = useState<PalletDocument[]>([]);
  const [newDocType, setNewDocType] = useState<PalletDocument['docType']>('invoice');
  const [showDocLinkInput, setShowDocLinkInput] = useState(false);
  const [docLinkName, setDocLinkName] = useState('');
  const [docLinkUrl, setDocLinkUrl] = useState('');
  const [zeroWeightDamaged, setZeroWeightDamaged] = useState(true);
  const [recalcOnSave, setRecalcOnSave] = useState(false);

  // Add Single Item Modal
  const [showAddItem, setShowAddItem] = useState(false);
  const [addName, setAddName] = useState('');
  const [addSku, setAddSku] = useState('');
  const [addDesc, setAddDesc] = useState('');
  const [addMsrp, setAddMsrp] = useState('');
  const [addResale, setAddResale] = useState('');
  const [addQty, setAddQty] = useState('1');
  const [addBooth, setAddBooth] = useState('');
  const [addNotes, setAddNotes] = useState('');

  // Mass Move / Mass Edit Modals
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [moveTargetPalletId, setMoveTargetPalletId] = useState('');
  const [showBulkEditModal, setShowBulkEditModal] = useState(false);
  const [bulkEditStatus, setBulkEditStatus] = useState('');
  const [bulkEditBooth, setBulkEditBooth] = useState('');
  const [bulkEditMsrpPct, setBulkEditMsrpPct] = useState('');
  const [bulkEditHardFloor, setBulkEditHardFloor] = useState(true);

  // Photo Search
  const [isPhotoSearching, setIsPhotoSearching] = useState(false);
  const photoSearchRef = useRef<HTMLInputElement | null>(null);
  const docUploadRef = useRef<HTMLInputElement | null>(null);

  const duplicateCount = useMemo(
    () => countConsolidatablePalletDuplicates(palletItems),
    [palletItems]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = palletItems.filter((it) => {
      if (statusTab === 'Multiples') {
        if ((Number(it.quantity) || 1) <= 1) return false;
      } else if (statusTab === 'Stale 30d+') {
        if (!isItemStale(it)) return false;
      } else if (statusTab !== 'All' && it.status !== statusTab) {
        return false;
      }

      const b = normalizeBoothNumber(it.boothNumber);
      if (boothFilter === 'Unassigned' && b) return false;
      if (
        boothFilter !== 'All' &&
        boothFilter !== 'Unassigned' &&
        b.toLowerCase() !== boothFilter.toLowerCase()
      ) {
        return false;
      }

      if (!q) return true;
      return (
        matchesInventorySearch(it, searchQuery, pallet?.name) ||
        (it.fleaMarketNotes || '').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'sku') cmp = (a.sku || '').localeCompare(b.sku || '');
      else if (sortBy === 'msrp') cmp = (Number(a.msrp) || 0) - (Number(b.msrp) || 0);
      else if (sortBy === 'resaleValue')
        cmp = (Number(a.resaleValue) || 0) - (Number(b.resaleValue) || 0);
      else cmp = String(a.dateAdded || '').localeCompare(String(b.dateAdded || ''));
      return sortOrder === 'asc' ? cmp : -cmp;
    });
  }, [palletItems, searchQuery, statusTab, boothFilter, sortBy, sortOrder]);

  if (!pallet) {
    return (
      <div className="neon-panel rounded-2xl p-8 text-center space-y-3">
        <p className="text-sm text-slate-300">Pallet not found.</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
        >
          Back to Dashboard
        </button>
      </div>
    );
  }

  const landedBreakdown = getPalletLandedCostBreakdown(pallet);
  const fmtUsd = (n: number) =>
    n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

  const openLotEditor = () => {
    setEditName(pallet.name);
    setEditSupplier(pallet.supplier || '');
    setEditDate(pallet.datePurchased || '');
    setEditBooth(normalizeBoothNumber(pallet.boothNumber));
    setEditStatus(pallet.status || 'Active');
    setEditMerch(String(landedBreakdown.merchandisePrice));
    setEditPremium(String(landedBreakdown.buyersPremium));
    setEditFreight(String(landedBreakdown.inboundFreight));
    setEditOther(String(landedBreakdown.otherLandedFees));
    setEditDocs(pallet.invoiceDocuments || []);
    setRecalcOnSave(false);
    setShowLotEditor(true);
  };

  const editedTotalLanded = Number(
    (
      (Number(editMerch) || 0) +
      (Number(editPremium) || 0) +
      (Number(editFreight) || 0) +
      (Number(editOther) || 0)
    ).toFixed(2)
  );

  const handleSaveLotEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBooth = normalizeBoothNumber(editBooth);
    if (cleanBooth) {
      await upsertStore({ boothNumber: cleanBooth });
    }
    const updatedPallet: Pallet = {
      ...pallet,
      name: editName.trim() || pallet.name,
      supplier: editSupplier.trim(),
      datePurchased: editDate.trim() || undefined,
      boothNumber: cleanBooth || undefined,
      status: editStatus,
      merchandisePrice: Math.max(0, Number(editMerch) || 0),
      buyersPremium: Math.max(0, Number(editPremium) || 0),
      inboundFreight: Math.max(0, Number(editFreight) || 0),
      otherLandedFees: Math.max(0, Number(editOther) || 0),
      purchaseCost: editedTotalLanded,
      invoiceDocuments: editDocs,
    };
    await updatePallet(updatedPallet);
    if (recalcOnSave && palletItems.length > 0) {
      const reweighted = calculateWeightedCosts(palletItems, editedTotalLanded, {
        zeroWeightDamaged,
      });
      await upsertItems(reweighted);
      setNotice({
        tone: 'info',
        text: `Saved lot costs (${fmtUsd(editedTotalLanded)}) and recalculated MSRP-weighted COGS across ${reweighted.length} item(s).`,
      });
    } else {
      setNotice({ tone: 'info', text: 'Saved lot landed costs and document vault.' });
    }
    setShowLotEditor(false);
  };

  const handleRecalculateCogsNow = async () => {
    const cost = getPalletLandedCost(pallet);
    let healedCount = 0;
    const normalizedItems = palletItems.map((it) => {
      if (it.status === 'Active' && (it.unsalvageable === true || isUnsalvageableCondition(it.condition))) {
        healedCount += 1;
        return {
          ...it,
          unsalvageable: false,
          condition: isUnsalvageableCondition(it.condition) ? 'Repaired / Good' : it.condition,
          dateUpdated: new Date().toISOString(),
        };
      }
      return it;
    });
    const reweighted = calculateWeightedCosts(normalizedItems, cost, { zeroWeightDamaged });
    await upsertItems(reweighted);
    setNotice({
      tone: 'info',
      text: `Recalculated MSRP-weighted COGS for ${reweighted.length} item(s) against ${fmtUsd(cost)} landed cost${healedCount > 0 ? ` (restored ${healedCount} repaired Active item(s))` : ''}.`,
    });
  };

  const handleUploadPalletDoc = async (file: File | undefined) => {
    if (!file) return;
    if (isGoogleWorkspaceShortcutFile(file.name)) {
      setShowDocLinkInput(true);
      setDocLinkName(file.name.replace(/\.(gsheet|gdoc|gslides|gform)$/i, ''));
      setDocLinkUrl('');
      setNotice({
        tone: 'error',
        text: `"${file.name}" is a Google Drive shortcut. Paste its Google Sheet share link below, or export as CSV/XLSX first.`,
      });
      return;
    }
    try {
      const rawDataUrl = await readFileAsDataUrl(file);
      const dataUrl = normalizeDocumentDataUrl(rawDataUrl, file.name);
      const id = `doc-${Date.now()}`;
      await saveAttachmentRecord({
        id,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        dataUrl,
        category: newDocType === 'other' ? 'other' : newDocType,
        createdAt: new Date().toISOString(),
      });
      const newDoc: PalletDocument = {
        id,
        name: file.name,
        url: dataUrl,
        docType: newDocType,
        uploadedAt: new Date().toISOString(),
      };
      const nextDocs = [...editDocs, newDoc];
      setEditDocs(nextDocs);
      await updatePallet({ ...pallet, invoiceDocuments: nextDocs });
      setNotice({ tone: 'info', text: `Uploaded "${file.name}" to lot vault.` });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to upload document.',
      });
    }
  };

  const handleAttachPalletDocLink = async () => {
    const parsed = parseExternalDocumentLink(docLinkUrl, docLinkName);
    if (!parsed) {
      setNotice({
        tone: 'error',
        text: 'Enter a valid Google Sheets, Google Drive, or https:// link.',
      });
      return;
    }
    const newDoc: PalletDocument = {
      id: `doc-${Date.now()}`,
      name: parsed.name,
      url: parsed.url,
      docType: newDocType,
      uploadedAt: new Date().toISOString(),
    };
    const nextDocs = [...editDocs, newDoc];
    setEditDocs(nextDocs);
    await updatePallet({ ...pallet, invoiceDocuments: nextDocs });
    setShowDocLinkInput(false);
    setDocLinkName('');
    setDocLinkUrl('');
    setNotice({ tone: 'info', text: `Linked "${parsed.name}" to lot vault.` });
  };

  const handleConsolidateDuplicates = async () => {
    const res = consolidatePalletDuplicates(palletItems);
    if (res.mergedRowCount === 0) return;
    if (res.deletedItemIds.length > 0) {
      await deleteItems(res.deletedItemIds);
    }
    await upsertItems(res.items);
    setNotice({
      tone: 'info',
      text: `Consolidated ${res.mergedRowCount} duplicate item row(s).`,
    });
  };

  const handleAddSingleItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addName.trim()) return;
    const msrpVal = Math.max(0, Number(addMsrp) || 0);
    const qtyVal = Math.max(1, Math.round(Number(addQty) || 1));
    const resaleVal =
      addResale.trim() !== ''
        ? Math.max(0, Number(addResale) || 0)
        : Number((msrpVal * 0.8).toFixed(2));
    const landedCost = getPalletLandedCost(pallet);
    const estCost = calculateSingleItemWeightedCost(msrpVal, palletItems, landedCost, qtyVal);
    const cleanBooth = normalizeBoothNumber(addBooth || pallet.boothNumber);
    if (cleanBooth) await upsertStore({ boothNumber: cleanBooth });

    const nowIso = new Date().toISOString();
    const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newItem: PalletItem = {
      id,
      rootId: id,
      palletId: pallet.id,
      sku: addSku.trim() || `NP-${String(palletItems.length + 1).padStart(3, '0')}`,
      name: addName.trim(),
      description: addDesc.trim(),
      msrp: msrpVal,
      costBasis: estCost,
      resaleValue: resaleVal,
      soldPrice: null,
      status: 'Active',
      imageUrl: '',
      driveFileId: null,
      dateAdded: nowIso,
      dateUpdated: nowIso,
      fleaMarketNotes: addNotes.trim(),
      boothNumber: cleanBooth || '',
      auditNotes: '',
      ebayListing: '',
      facebookListing: '',
      quantity: qtyVal,
      condition: 'New',
    };
    await upsertItems([newItem]);
    setAddName('');
    setAddSku('');
    setAddDesc('');
    setAddMsrp('');
    setAddResale('');
    setAddQty('1');
    setAddNotes('');
    setShowAddItem(false);
    setNotice({ tone: 'info', text: `Added "${newItem.name}" to ${pallet.name}.` });
  };

  const enterBulkGridMode = () => {
    const map: Record<string, PalletItem> = {};
    for (const it of filteredItems) {
      map[it.id] = { ...it };
    }
    setGridEdits(map);
    setBulkGridMode(true);
  };

  const handleSaveBulkGrid = async () => {
    const nowIso = new Date().toISOString();
    const origMap = new Map(palletItems.map((it) => [it.id, it]));
    let shouldRecalcCogs = false;

    const editedList = Object.values(gridEdits).map((it) => {
      const orig = origMap.get(it.id) || it;
      const transitioned = applyStatusCogsTransition(orig, it.status, {
        condition: it.condition,
        unsalvageable: it.unsalvageable,
      });
      const nextRow: PalletItem = {
        ...it,
        condition: transitioned.condition,
        unsalvageable: transitioned.unsalvageable,
        dateUpdated: nowIso,
      };
      if (
        isItemUnsalvageableForCogs(orig) !== isItemUnsalvageableForCogs(nextRow) ||
        Number(orig.msrp || 0) !== Number(nextRow.msrp || 0) ||
        Math.max(1, Number(orig.quantity) || 1) !== Math.max(1, Number(nextRow.quantity) || 1)
      ) {
        shouldRecalcCogs = true;
      }
      return nextRow.status === 'Sold' ? ensureSoldDate(nextRow) : nextRow;
    });

    if (editedList.length > 0) {
      const landedCost = getPalletLandedCost(pallet);
      if (shouldRecalcCogs && landedCost > 0) {
        const editedMap = new Map(editedList.map((r) => [r.id, r]));
        const merged = palletItems.map((pItem) => editedMap.get(pItem.id) || pItem);
        const reweighted = calculateWeightedCosts(merged, landedCost, { zeroWeightDamaged });
        await upsertItems(reweighted);
      } else {
        await upsertItems(editedList);
      }
    }
    setBulkGridMode(false);
    setGridEdits({});
    setNotice({
      tone: 'info',
      text: shouldRecalcCogs
        ? `Saved ${editedList.length} grid row(s) & recalculated MSRP-weighted COGS.`
        : `Saved ${editedList.length} grid row(s).`,
    });
  };

  const handleMassMove = async () => {
    if (!moveTargetPalletId || selectedIds.length === 0) return;
    const nowIso = new Date().toISOString();
    const moved = palletItems
      .filter((it) => selectedIds.includes(it.id))
      .map((it) => ({ ...it, palletId: moveTargetPalletId, dateUpdated: nowIso }));
    await upsertItems(moved);
    setSelectedIds([]);
    setShowMoveModal(false);
    setNotice({ tone: 'info', text: `Moved ${moved.length} item(s) to selected pallet.` });
  };

  const handleMassBulkEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) return;
    const nowIso = new Date().toISOString();
    const pct = bulkEditMsrpPct.trim() !== '' ? Number(bulkEditMsrpPct) : null;
    const cleanBooth =
      bulkEditBooth === '__UNASSIGNED__'
        ? ''
        : bulkEditBooth.trim()
          ? normalizeBoothNumber(bulkEditBooth)
          : undefined;
    if (cleanBooth) await upsertStore({ boothNumber: cleanBooth });

    let shouldRecalcCogs = false;
    const updated = palletItems
      .filter((it) => selectedIds.includes(it.id))
      .map((it) => {
        const nextStatus = (bulkEditStatus || it.status) as ItemStatus;
        const baseSku = getBaseSku(it.sku);
        const transitioned = applyStatusCogsTransition(it, nextStatus);
        let row: PalletItem = {
          ...it,
          status: nextStatus,
          condition: transitioned.condition,
          unsalvageable: transitioned.unsalvageable,
          sku: `${baseSku}${getStatusSkuSuffix(nextStatus)}`,
          ...(cleanBooth !== undefined ? { boothNumber: cleanBooth } : {}),
          ...(pct !== null && Number.isFinite(pct)
            ? {
                resaleValue: (() => {
                  const rawPrice = Number(((Number(it.msrp) || 0) * (pct / 100)).toFixed(2));
                  const floor = getCostProfitFloor(Number(it.costBasis) || 0);
                  return bulkEditHardFloor && floor > 0 && rawPrice < floor ? floor : rawPrice;
                })(),
              }
            : {}),
          ...(nextStatus === 'Sold' && it.soldPrice === null
            ? { soldPrice: Number(it.resaleValue) || 0 }
            : {}),
          dateUpdated: nowIso,
        };
        if (row.status === 'Sold') row = ensureSoldDate(row);
        if (isItemUnsalvageableForCogs(it) !== isItemUnsalvageableForCogs(row)) {
          shouldRecalcCogs = true;
        }
        return row;
      });
    const landedCost = getPalletLandedCost(pallet);
    if (shouldRecalcCogs && landedCost > 0) {
      const updatedMap = new Map(updated.map((r) => [r.id, r]));
      const merged = palletItems.map((pItem) => updatedMap.get(pItem.id) || pItem);
      const reweighted = calculateWeightedCosts(merged, landedCost, { zeroWeightDamaged });
      await upsertItems(reweighted);
    } else {
      await upsertItems(updated);
    }
    setSelectedIds([]);
    setShowBulkEditModal(false);
    setNotice({
      tone: 'info',
      text: shouldRecalcCogs
        ? `Updated ${updated.length} selected item(s) & recalculated pallet COGS.`
        : `Updated ${updated.length} selected item(s).`,
    });
  };

  const handleMassDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!window.confirm(`Delete ${selectedIds.length} selected item(s)?`)) return;
    await deleteItems(selectedIds);
    setSelectedIds([]);
  };

  const handlePhotoSearch = async (file: File | undefined) => {
    if (!file) return;
    setIsPhotoSearching(true);
    setNotice(null);
    try {
      const compressed = await compressFileForIntakeSinglePass(file);
      const res = await analyzeProductImage(
        [{ base64Data: compressed.aiBase64Data, mimeType: compressed.mimeType }],
        { apiKey: settings.geminiApiKey, model: settings.geminiModel }
      );
      if (!res.ok) {
        setNotice({ tone: 'error', text: res.message });
        return;
      }
      const query = res.item?.modelNumber || res.item?.name?.split(/\s+/).slice(0, 3).join(' ') || '';
      if (query) {
        setSearchQuery(query);
        setNotice({ tone: 'info', text: `Photo identified "${res.item?.name}" — filtered list.` });
      }
    } finally {
      setIsPhotoSearching(false);
    }
  };

  const handleExportCsv = () => {
    downloadCsvReport(
      `${pallet.name.replace(/[^a-z0-9]+/gi, '_')}_inventory`,
      ['SKU', 'Name', 'Status', 'Booth', 'Qty', 'MSRP', 'Cost Basis', 'Asking', 'Sold Price', 'Notes'],
      filteredItems.map((it) => [
        it.sku,
        it.name,
        it.status,
        it.boothNumber || 'Backstock',
        it.quantity || 1,
        (Number(it.msrp) || 0).toFixed(2),
        (Number(it.costBasis) || 0).toFixed(2),
        (Number(it.resaleValue) || 0).toFixed(2),
        it.soldPrice !== null && it.soldPrice !== undefined ? Number(it.soldPrice).toFixed(2) : '',
        it.fleaMarketNotes || '',
      ])
    );
  };

  const handleExportPdf = async () => {
    await downloadPdfReport({
      fileName: `${pallet.name.replace(/[^a-z0-9]+/gi, '_')}_report.pdf`,
      title: `${pallet.name} — Inventory Register`,
      subtitle: `${pallet.supplier || 'Wholesale Lot'} · Landed Cost ${fmtUsd(landedBreakdown.totalLandedCost)}`,
      columns: [
        { header: 'SKU', widthPct: 16 },
        { header: 'Item', widthPct: 36 },
        { header: 'Status', widthPct: 10 },
        { header: 'Booth', widthPct: 10 },
        { header: 'Qty', widthPct: 6, align: 'right' },
        { header: 'COGS', widthPct: 11, align: 'right' },
        { header: 'Asking', widthPct: 11, align: 'right' },
      ],
      rows: filteredItems.map((it) => [
        it.sku,
        it.name,
        it.status,
        it.boothNumber || 'Backstock',
        it.quantity || 1,
        fmtUsd(Number(it.costBasis) || 0),
        fmtUsd(Number(it.resaleValue) || 0),
      ]),
    });
  };

  const allVisibleSelected =
    filteredItems.length > 0 && filteredItems.every((it) => selectedIds.includes(it.id));

  return (
    <div className="space-y-5">
      {/* Pallet Header */}
      <section className="neon-panel rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to Dashboard"
              className="touch-target px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 inline-flex items-center gap-1.5 text-xs font-semibold shrink-0 cursor-pointer"
            >
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Back</span>
            </button>
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-extrabold text-white truncate">
                {pallet.name}
              </h1>
              <p className="text-xs font-mono text-slate-400 truncate mt-0.5">
                {pallet.supplier || 'Wholesale Lot'} · {pallet.datePurchased || 'No date'} ·{' '}
                {pallet.boothNumber ? `Booth #${pallet.boothNumber}` : 'Unassigned'} · Landed:{' '}
                <span className="text-cyan-300 font-bold">{fmtUsd(landedBreakdown.totalLandedCost)}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openLotEditor}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <DollarSign size={14} className="text-cyan-300" aria-hidden="true" />
              <span>Landed Cost &amp; Vault ({(pallet.invoiceDocuments || []).length})</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRecalculateCogsNow()}
              className="px-3 py-2 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-400/35 text-xs font-semibold text-cyan-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Recalc MSRP COGS</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenIntake(pallet.id)}
              className="px-3 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Layers size={14} aria-hidden="true" />
              <span>AI Intake</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAddBooth(normalizeBoothNumber(pallet.boothNumber));
                setShowAddItem(true);
              }}
              className="px-3 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Add Item</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenAudit(pallet.id)}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-amber-300 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ClipboardCheck size={14} aria-hidden="true" />
              <span>Audit</span>
            </button>
          </div>
        </div>

        {/* 4-Component Cost Summary Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-slate-800 text-xs font-mono tabular-nums">
          <div className="rounded-xl bg-slate-900/70 p-2.5 border border-slate-800">
            <div className="text-[10px] text-slate-400">Merchandise</div>
            <div className="font-bold text-white">{fmtUsd(landedBreakdown.merchandisePrice)}</div>
          </div>
          <div className="rounded-xl bg-slate-900/70 p-2.5 border border-slate-800">
            <div className="text-[10px] text-slate-400">Buyer&apos;s Prem</div>
            <div className="font-bold text-white">{fmtUsd(landedBreakdown.buyersPremium)}</div>
          </div>
          <div className="rounded-xl bg-slate-900/70 p-2.5 border border-slate-800">
            <div className="text-[10px] text-slate-400">Inbound Freight</div>
            <div className="font-bold text-white">{fmtUsd(landedBreakdown.inboundFreight)}</div>
          </div>
          <div className="rounded-xl bg-slate-900/70 p-2.5 border border-slate-800">
            <div className="text-[10px] text-slate-400">Other Fees</div>
            <div className="font-bold text-white">{fmtUsd(landedBreakdown.otherLandedFees)}</div>
          </div>
          <div className="rounded-xl bg-cyan-400/10 p-2.5 border border-cyan-400/30 col-span-2 sm:col-span-1">
            <div className="text-[10px] text-cyan-200">Total Landed</div>
            <div className="font-black text-cyan-300">{fmtUsd(landedBreakdown.totalLandedCost)}</div>
          </div>
        </div>
      </section>

      {notice && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs border flex items-center justify-between gap-2 ${
            notice.tone === 'error'
              ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
              : 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-xs underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Search, Filters & Tools */}
      <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-3">
        <div className="flex flex-col md:flex-row gap-2.5 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              aria-label="Search pallet items"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search SKU, item name, model #, notes..."
              className="w-full min-w-0 pl-9 pr-3 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400 outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0 w-full md:w-auto">
            <input
              ref={photoSearchRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void handlePhotoSearch(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={isPhotoSearching}
              onClick={() => photoSearchRef.current?.click()}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {isPhotoSearching ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
              <span>Photo Search</span>
            </button>

            <select
              aria-label="Filter items by booth"
              value={boothFilter}
              onChange={(e) => setBoothFilter(e.target.value)}
              className="min-w-0 w-full sm:w-auto max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
            >
              <option value="All">All Booths</option>
              {stores.map((s) => (
                <option key={s.boothNumber} value={s.boothNumber}>
                  {formatBoothOptionLabel(s)}
                </option>
              ))}
              <option value="Unassigned">Unassigned Backstock</option>
            </select>

            <select
              aria-label="Sort items"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortField)}
              className="min-w-0 w-full sm:w-auto max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
            >
              <option value="dateAdded">Sort: Date Added</option>
              <option value="sku">Sort: SKU</option>
              <option value="msrp">Sort: MSRP</option>
              <option value="resaleValue">Sort: Asking Price</option>
            </select>

            <button
              type="button"
              aria-label="Toggle sort direction"
              onClick={() => setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
              className="px-2.5 py-2 rounded-xl bg-slate-800 border border-slate-700 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowUpDown size={14} />
              <span>{sortOrder.toUpperCase()}</span>
            </button>
          </div>
        </div>

        {/* Status Tabs + Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap gap-1">
            {(
              ['All', 'Active', 'Sold', 'Stolen', 'Damaged', 'Multiples', 'Stale 30d+'] as StatusTab[]
            ).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusTab(tab)}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                  statusTab === tab
                    ? 'bg-cyan-400 text-slate-950'
                    : 'bg-slate-800/80 text-slate-300 hover:text-white'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {duplicateCount > 0 && (
              <button
                type="button"
                onClick={() => void handleConsolidateDuplicates()}
                className="px-3 py-1.5 rounded-xl bg-amber-400/15 border border-amber-400/40 text-amber-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Sparkles size={13} />
                <span>Merge {duplicateCount} Duplicate(s)</span>
              </button>
            )}

            {!bulkGridMode ? (
              <button
                type="button"
                onClick={enterBulkGridMode}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Grid size={13} className="text-cyan-300" />
                <span>Inline Grid Editor</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleSaveBulkGrid()}
                  className="px-3 py-1.5 rounded-xl bg-lime-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Save size={13} />
                  <span>Save Grid</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBulkGridMode(false);
                    setGridEdits({});
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Cancel Grid
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <FileSpreadsheet size={13} />
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportPdf()}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <Download size={13} />
              <span>PDF</span>
            </button>
          </div>
        </div>
      </div>

      {/* Search-Scoped Select / Deselect Strip */}
      {searchQuery.trim() && (
        <div className="rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0 text-cyan-100">
            <span className="font-bold">
              {filteredItems.length} match{filteredItems.length === 1 ? '' : 'es'}
            </span>{' '}
            for <span className="font-mono text-white">&ldquo;{searchQuery.trim()}&rdquo;</span>
            <span className="text-cyan-200/90 ml-1.5 font-mono">
              ({filteredItems.filter((i) => selectedIds.includes(i.id)).length} selected ·{' '}
              {selectedIds.length} total selected)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!filteredItems.some((i) => selectedIds.includes(i.id))}
              onClick={() =>
                setSelectedIds((prev) =>
                  deselectMatchingIds(
                    prev,
                    filteredItems.map((i) => i.id)
                  )
                )
              }
              className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 disabled:opacity-40 border border-rose-400/45 text-rose-100 font-bold cursor-pointer"
            >
              Deselect Matching ({filteredItems.filter((i) => selectedIds.includes(i.id)).length})
            </button>
            <button
              type="button"
              disabled={filteredItems.every((i) => selectedIds.includes(i.id))}
              onClick={() =>
                setSelectedIds((prev) =>
                  selectMatchingIds(
                    prev,
                    filteredItems.map((i) => i.id)
                  )
                )
              }
              className="px-2.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-bold cursor-pointer"
            >
              Select Matching (
              {filteredItems.filter((i) => !selectedIds.includes(i.id)).length})
            </button>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
            >
              Clear Search
            </button>
          </div>
        </div>
      )}

      {/* Mass Selection Bar */}
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-4 py-2.5 text-xs">
          <span className="font-bold text-cyan-200">{selectedIds.length} item(s) selected</span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowBulkEditModal(true)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Edit3 size={13} /> Bulk Edit
            </button>
            <button
              type="button"
              onClick={() => setShowMoveModal(true)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <FolderInput size={13} /> Move Pallet
            </button>
            <button
              type="button"
              onClick={() => onOpenTagPrint(selectedIds)}
              className="px-3 py-1.5 rounded-lg bg-cyan-400/20 border border-cyan-400/40 text-cyan-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Printer size={13} /> Print Tags
            </button>
            <button
              type="button"
              onClick={() => void handleMassDelete()}
              className="px-3 py-1.5 rounded-lg bg-rose-500/20 border border-rose-400/40 text-rose-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 size={13} /> Delete
            </button>
          </div>
        </div>
      )}

      {/* Register Table / Inline Bulk Grid */}
      <div className="rounded-2xl border border-slate-800 bg-[#11182c] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <button
            type="button"
            onClick={() => {
              if (allVisibleSelected) {
                const visibleSet = new Set(filteredItems.map((i) => i.id));
                setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
              } else {
                setSelectedIds(Array.from(new Set([...selectedIds, ...filteredItems.map((i) => i.id)])));
              }
            }}
            className="inline-flex items-center gap-2 text-slate-200 hover:text-cyan-300 font-semibold cursor-pointer"
          >
            {allVisibleSelected ? (
              <CheckSquare size={16} className="text-cyan-300" />
            ) : (
              <Square size={16} />
            )}
            <span>Select All Visible ({filteredItems.length})</span>
          </button>
          <span className="font-mono">
            {palletItems.filter((i) => i.status === 'Active').length} active rows
          </span>
        </div>

        {bulkGridMode ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse min-w-[720px]">
              <thead className="bg-slate-900/90 text-slate-300 border-b border-slate-800">
                <tr>
                  <th scope="col" className="p-2.5">SKU</th>
                  <th scope="col" className="p-2.5">Name</th>
                  <th scope="col" className="p-2.5">Booth</th>
                  <th scope="col" className="p-2.5">Status</th>
                  <th scope="col" className="p-2.5">Qty</th>
                  <th scope="col" className="p-2.5">MSRP</th>
                  <th scope="col" className="p-2.5">Cost Basis</th>
                  <th scope="col" className="p-2.5">Current Ask</th>
                  <th scope="col" className="p-2.5">New Ask ($)</th>
                  <th scope="col" className="p-2.5">Est. Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredItems.map((it) => {
                  const row = gridEdits[it.id] || it;
                  const origAsk = Number(it.resaleValue) || 0;
                  const newAsk = Number(row.resaleValue) || 0;
                  const rowCost = Number(row.costBasis) || 0;
                  const delta = Number((newAsk - origAsk).toFixed(2));
                  const estProfit = Number((newAsk - rowCost).toFixed(2));
                  const belowCost = rowCost > 0 && newAsk < rowCost;
                  const patchRow = (patch: Partial<PalletItem>) =>
                    setGridEdits((prev) => ({
                      ...prev,
                      [it.id]: { ...(prev[it.id] || it), ...patch },
                    }));
                  return (
                    <tr key={it.id} className="hover:bg-slate-800/40">
                      <td className="p-1.5">
                        <input
                          aria-label={`SKU for ${it.name}`}
                          type="text"
                          value={row.sku}
                          onChange={(e) => patchRow({ sku: e.target.value })}
                          className="w-28 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 font-mono text-white"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          aria-label={`Name for ${it.sku}`}
                          type="text"
                          value={row.name}
                          onChange={(e) => patchRow({ name: e.target.value })}
                          className="w-full min-w-[180px] rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                        />
                      </td>
                      <td className="p-1.5">
                        <select
                          aria-label={`Booth for ${it.name}`}
                          value={normalizeBoothNumber(row.boothNumber)}
                          onChange={(e) => patchRow({ boothNumber: e.target.value })}
                          className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                        >
                          <option value="">Backstock</option>
                          {stores.map((s) => (
                            <option key={s.boothNumber} value={s.boothNumber}>
                              {s.boothNumber}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-1.5">
                        <select
                          aria-label={`Status for ${it.name}`}
                          value={row.status}
                          onChange={(e) => patchRow({ status: e.target.value as ItemStatus })}
                          className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                        >
                          <option value="Active">Active</option>
                          <option value="Sold">Sold</option>
                          <option value="Stolen">Stolen</option>
                          <option value="Damaged">Damaged</option>
                        </select>
                      </td>
                      <td className="p-1.5">
                        <NumericInput
                          aria-label={`Quantity for ${it.name}`}
                          min={1}
                          allowDecimal={false}
                          value={row.quantity || 1}
                          onValueChange={(v) => patchRow({ quantity: Math.max(1, Math.round(v)) })}
                          className="w-16 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 font-mono text-white"
                        />
                      </td>
                      <td className="p-1.5">
                        <NumericInput
                          aria-label={`MSRP for ${it.name}`}
                          min={0}
                          value={row.msrp}
                          onValueChange={(v) => patchRow({ msrp: v })}
                          className="w-24 sm:w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 font-mono text-white"
                        />
                      </td>
                      <td className="p-1.5">
                        <NumericInput
                          aria-label={`COGS for ${it.name}`}
                          min={0}
                          value={row.costBasis}
                          onValueChange={(v) => patchRow({ costBasis: v })}
                          className="w-24 sm:w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 font-mono text-cyan-300"
                        />
                      </td>
                      <td className="p-1.5 font-mono text-slate-400 whitespace-nowrap">
                        {fmtUsd(origAsk)}
                      </td>
                      <td className="p-1.5">
                        <div className="flex items-center gap-1.5">
                          <NumericInput
                            aria-label={`Asking price for ${it.name}`}
                            min={0}
                            value={row.resaleValue}
                            onValueChange={(v) => patchRow({ resaleValue: v })}
                            className="w-24 sm:w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 font-mono text-lime-300"
                          />
                          {Math.abs(delta) >= 0.01 && (
                            <span
                              className={`text-[10px] font-mono px-1 rounded whitespace-nowrap ${
                                delta < 0
                                  ? 'bg-amber-400/20 text-amber-300'
                                  : 'bg-lime-400/20 text-lime-300'
                              }`}
                            >
                              {delta > 0 ? '+' : ''}
                              {delta.toFixed(0)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className={`p-1.5 font-mono font-bold whitespace-nowrap ${
                          belowCost ? 'text-rose-400' : 'text-emerald-300'
                        }`}
                      >
                        {estProfit >= 0 ? '+' : '-'}
                        {fmtUsd(Math.abs(estProfit))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {filteredItems.map((it) => {
              const isSelected = selectedIds.includes(it.id);
              const thumb = getRenderableImageSrc(parseImageUrls(it.imageUrl)[0]);
              const isUnsalv = isItemUnsalvageableForCogs(it);
              return (
                <div
                  key={it.id}
                  className={`px-3 sm:px-4 py-3 flex items-center gap-3 hover:bg-slate-800/40 transition-colors ${
                    isSelected ? 'bg-cyan-400/5' : ''
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Select ${it.name}`}
                    onClick={() =>
                      setSelectedIds((prev) =>
                        prev.includes(it.id) ? prev.filter((id) => id !== it.id) : [...prev, it.id]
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
                    onClick={() => onOpenItem(it)}
                    className="flex-1 min-w-0 flex items-center justify-between gap-3 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-11 w-11 rounded-xl bg-slate-900 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                        {thumb ? (
                          <img src={thumb} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <Layers size={16} className="text-slate-500" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">{it.name}</div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-400 mt-0.5">
                          <span>{it.sku}</span>
                          <span>·</span>
                          <span>Qty {it.quantity || 1}</span>
                          <span>·</span>
                          <span className="text-cyan-300">
                            {it.boothNumber ? `Booth #${it.boothNumber}` : 'Backstock'}
                          </span>
                          {isUnsalv && (
                            <span className="px-1.5 py-0.2 rounded bg-amber-400/15 text-amber-300">
                              $0 COGS
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0 font-mono tabular-nums">
                      <div className="text-xs font-bold text-lime-300">
                        {fmtUsd(Number(it.resaleValue) || 0)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        COGS {fmtUsd(Number(it.costBasis) || 0)} · {it.status}
                      </div>
                    </div>
                  </button>
                </div>
              );
            })}

            {filteredItems.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-400">
                No items match the current filter. Use AI Intake or Add Item above.
              </div>
            )}
          </div>
        )}
      </div>

      {/* Landed Cost Editor & Document Vault Modal */}
      <NeonDialog
        isOpen={showLotEditor}
        onClose={() => setShowLotEditor(false)}
        title="Lot Landed Cost & Document Vault"
        subtitle="4-component acquisition basis + invoices, receipts, and freight bills"
        maxWidthClass="max-w-2xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowLotEditor(false)}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="lot-editor-form"
              className="px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold cursor-pointer"
            >
              Save Lot Details
            </button>
          </>
        }
      >
        <form id="lot-editor-form" onSubmit={(e) => void handleSaveLotEditor(e)} className="space-y-4 min-w-0">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
            <div className="min-w-0">
              <label htmlFor="lot-edit-name" className="block text-xs font-semibold text-slate-300 mb-1">
                Lot Name
              </label>
              <input
                id="lot-edit-name"
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none"
              />
            </div>
            <div className="min-w-0">
              <label htmlFor="lot-edit-supplier" className="block text-xs font-semibold text-slate-300 mb-1">
                Supplier
              </label>
              <input
                id="lot-edit-supplier"
                type="text"
                value={editSupplier}
                onChange={(e) => setEditSupplier(e.target.value)}
                className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none"
              />
            </div>
            <div className="min-w-0">
              <label htmlFor="lot-edit-date" className="block text-xs font-semibold text-slate-300 mb-1">
                Date Purchased
              </label>
              <input
                id="lot-edit-date"
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                className="w-full min-w-0 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none"
              />
            </div>
            <div className="min-w-0">
              <label htmlFor="lot-edit-booth" className="block text-xs font-semibold text-slate-300 mb-1">
                Default Booth
              </label>
              <select
                id="lot-edit-booth"
                value={editBooth}
                onChange={(e) => setEditBooth(e.target.value)}
                className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none"
              >
                <option value="">Unassigned Backstock</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-cyan-300 uppercase">
                4-Component Landed Cost
              </span>
              <span className="text-sm font-mono font-black text-white tabular-nums">
                Total: {fmtUsd(editedTotalLanded)}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label htmlFor="lot-merch" className="block text-[11px] text-slate-400 mb-1">
                  Merchandise ($)
                </label>
                <input
                  id="lot-merch"
                  type="number"
                  step="0.01"
                  value={editMerch}
                  onChange={(e) => setEditMerch(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="lot-prem" className="block text-[11px] text-slate-400 mb-1">
                  Buyer&apos;s Prem ($)
                </label>
                <input
                  id="lot-prem"
                  type="number"
                  step="0.01"
                  value={editPremium}
                  onChange={(e) => setEditPremium(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="lot-freight" className="block text-[11px] text-slate-400 mb-1">
                  Freight ($)
                </label>
                <input
                  id="lot-freight"
                  type="number"
                  step="0.01"
                  value={editFreight}
                  onChange={(e) => setEditFreight(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="lot-other" className="block text-[11px] text-slate-400 mb-1">
                  Other Fees ($)
                </label>
                <input
                  id="lot-other"
                  type="number"
                  step="0.01"
                  value={editOther}
                  onChange={(e) => setEditOther(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-1 text-xs text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={zeroWeightDamaged}
                  onChange={(e) => setZeroWeightDamaged(e.target.checked)}
                />
                <span>$0 COGS weight on Damaged / Unsalvageable items</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={recalcOnSave}
                  onChange={(e) => setRecalcOnSave(e.target.checked)}
                />
                <span>Recalculate MSRP-weighted COGS across all {palletItems.length} item(s) on save</span>
              </label>
            </div>
          </div>

          {/* Document Vault */}
          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-white uppercase">
                Invoice, Receipt &amp; Freight Vault ({editDocs.length})
              </span>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Document type"
                  value={newDocType}
                  onChange={(e) => setNewDocType(e.target.value as PalletDocument['docType'])}
                  className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-white"
                >
                  <option value="invoice">Invoice</option>
                  <option value="receipt">Receipt</option>
                  <option value="freight">Freight Bill</option>
                  <option value="other">Other</option>
                </select>
                <input
                  ref={docUploadRef}
                  type="file"
                  accept={VAULT_DOCUMENT_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadPalletDoc(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => docUploadRef.current?.click()}
                  className="px-2.5 py-1.5 rounded-lg bg-cyan-400/15 border border-cyan-400/35 text-cyan-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Upload size={13} /> Upload File
                </button>
                <button
                  type="button"
                  onClick={() => setShowDocLinkInput((v) => !v)}
                  className="px-2.5 py-1.5 rounded-lg bg-lime-400/15 border border-lime-400/35 text-lime-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Link2 size={13} /> Link Sheet
                </button>
              </div>
            </div>

            {showDocLinkInput && (
              <div className="rounded-xl bg-slate-900 border border-lime-400/35 p-2.5 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={docLinkName}
                    onChange={(e) => setDocLinkName(e.target.value)}
                    placeholder="Label (optional)"
                    className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                  />
                  <input
                    type="url"
                    value={docLinkUrl}
                    onChange={(e) => setDocLinkUrl(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/..."
                    className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDocLinkInput(false)}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAttachPalletDocLink()}
                    className="px-3 py-1 rounded-lg bg-lime-400 text-slate-950 text-xs font-bold cursor-pointer"
                  >
                    Save Link
                  </button>
                </div>
              </div>
            )}

            {editDocs.length === 0 ? (
              <p className="text-xs text-slate-400">No documents attached to this pallet yet.</p>
            ) : (
              <div className="space-y-2">
                {editDocs.map((doc) => {
                  const legacy = isLegacyAttachmentUrl(doc.url);
                  const badge = legacy ? null : getDocumentFormatBadge(doc.url, doc.name);
                  const preferDownload = !legacy && isDownloadPreferredDocument(doc.url, doc.name);
                  return (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-slate-900 border border-slate-800 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText size={14} className="text-cyan-300 shrink-0" />
                        <div className="min-w-0">
                          <div className="font-semibold text-white truncate">{doc.name}</div>
                          <div className="text-[10px] font-mono text-slate-400">
                            {doc.docType.toUpperCase()}
                            {badge && ` · ${badge}`}
                            {legacy && ' · Legacy Attachment Ref'}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {legacy ? (
                          <span className="px-2 py-0.5 rounded bg-amber-400/15 text-amber-200 text-[10px] font-mono inline-flex items-center gap-1">
                            <Paperclip size={10} /> Legacy Ref
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              openOrDownloadVaultDocument(
                                doc.url,
                                doc.name,
                                preferDownload ? 'download' : 'open'
                              )
                            }
                            className="px-2 py-1 rounded bg-slate-800 text-cyan-300 hover:underline cursor-pointer"
                          >
                            {preferDownload ? 'Download' : 'View'}
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove ${doc.name}`}
                          onClick={() => setEditDocs((prev) => prev.filter((d) => d.id !== doc.id))}
                          className="p-1 text-rose-300 hover:text-rose-200 cursor-pointer"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </form>
      </NeonDialog>

      {/* Add Single Item Modal */}
      <NeonDialog
        isOpen={showAddItem}
        onClose={() => setShowAddItem(false)}
        title={`Add Item to ${pallet.name}`}
        maxWidthClass="max-w-lg"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowAddItem(false)}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="add-item-form"
              className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
            >
              Add Item
            </button>
          </>
        }
      >
        <form id="add-item-form" onSubmit={(e) => void handleAddSingleItem(e)} className="space-y-3">
          <div>
            <label htmlFor="add-item-name" className="block text-xs font-semibold text-slate-300 mb-1">
              Product Name *
            </label>
            <input
              id="add-item-name"
              type="text"
              required
              value={addName}
              onChange={(e) => setAddName(e.target.value)}
              className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="add-item-sku" className="block text-xs font-semibold text-slate-300 mb-1">
                SKU / Model
              </label>
              <input
                id="add-item-sku"
                type="text"
                value={addSku}
                onChange={(e) => setAddSku(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="add-item-qty" className="block text-xs font-semibold text-slate-300 mb-1">
                Quantity
              </label>
              <input
                id="add-item-qty"
                type="number"
                min={1}
                value={addQty}
                onChange={(e) => setAddQty(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="add-item-msrp" className="block text-xs font-semibold text-slate-300 mb-1">
                MSRP ($)
              </label>
              <input
                id="add-item-msrp"
                type="number"
                step="0.01"
                value={addMsrp}
                onChange={(e) => setAddMsrp(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="add-item-resale" className="block text-xs font-semibold text-slate-300 mb-1">
                Asking Price ($)
              </label>
              <input
                id="add-item-resale"
                type="number"
                step="0.01"
                value={addResale}
                onChange={(e) => setAddResale(e.target.value)}
                placeholder="Default 80% MSRP"
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white"
              />
            </div>
          </div>
          <div className="min-w-0">
            <label htmlFor="add-item-booth" className="block text-xs font-semibold text-slate-300 mb-1">
              Booth
            </label>
            <select
              id="add-item-booth"
              value={addBooth}
              onChange={(e) => setAddBooth(e.target.value)}
              className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white"
            >
              <option value="">Unassigned Backstock</option>
              {stores.map((s) => (
                <option key={s.boothNumber} value={s.boothNumber}>
                  {formatBoothOptionLabel(s)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="add-item-notes" className="block text-xs font-semibold text-slate-300 mb-1">
              Booth Tag Notes
            </label>
            <input
              id="add-item-notes"
              type="text"
              value={addNotes}
              onChange={(e) => setAddNotes(e.target.value)}
              className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white"
            />
          </div>
        </form>
      </NeonDialog>

      {/* Mass Move Modal */}
      <NeonDialog
        isOpen={showMoveModal}
        onClose={() => setShowMoveModal(false)}
        title={`Move ${selectedIds.length} Item(s) to Another Pallet`}
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowMoveModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleMassMove()}
              disabled={!moveTargetPalletId}
              className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              Move Items
            </button>
          </>
        }
      >
        <label htmlFor="move-pallet-select" className="block text-xs font-semibold text-slate-300 mb-1">
          Destination Pallet
        </label>
        <select
          id="move-pallet-select"
          value={moveTargetPalletId}
          onChange={(e) => setMoveTargetPalletId(e.target.value)}
          className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white"
        >
          <option value="">Select target pallet...</option>
          {pallets
            .filter((p) => p.id !== pallet.id)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </NeonDialog>

      {/* Mass Bulk Edit Modal */}
      <NeonDialog
        isOpen={showBulkEditModal}
        onClose={() => setShowBulkEditModal(false)}
        title={`Bulk Edit ${selectedIds.length} Item(s)`}
        maxWidthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowBulkEditModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="bulk-edit-items-form"
              className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
            >
              Apply to Selected
            </button>
          </>
        }
      >
        <form id="bulk-edit-items-form" onSubmit={(e) => void handleMassBulkEdit(e)} className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-amber-200">
            <AlertTriangle size={14} />
            <span>Only fields you change below will overwrite selected items.</span>
          </div>
          <div>
            <label htmlFor="bulk-status-sel" className="block text-xs font-semibold text-slate-300 mb-1">
              Set Status
            </label>
            <select
              id="bulk-status-sel"
              value={bulkEditStatus}
              onChange={(e) => setBulkEditStatus(e.target.value)}
              className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white"
            >
              <option value="">(Keep Existing)</option>
              <option value="Active">Active</option>
              <option value="Sold">Sold</option>
              <option value="Stolen">Stolen</option>
              <option value="Damaged">Damaged</option>
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="bulk-booth-sel" className="block text-xs font-semibold text-slate-300 mb-1">
              Set Booth / Location
            </label>
            <select
              id="bulk-booth-sel"
              value={bulkEditBooth}
              onChange={(e) => setBulkEditBooth(e.target.value)}
              className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white"
            >
              <option value="">(Keep Existing)</option>
              <option value="__UNASSIGNED__">Unassigned Backstock</option>
              {stores.map((s) => (
                <option key={s.boothNumber} value={s.boothNumber}>
                  {formatBoothOptionLabel(s)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="bulk-msrp-pct" className="block text-xs font-semibold text-slate-300 mb-1">
              Set Asking Price = % of MSRP (e.g. 75)
            </label>
            <input
              id="bulk-msrp-pct"
              type="number"
              min={1}
              max={200}
              value={bulkEditMsrpPct}
              onChange={(e) => setBulkEditMsrpPct(e.target.value)}
              placeholder="Leave blank to keep existing"
              className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={bulkEditHardFloor}
              onChange={(e) => setBulkEditHardFloor(e.target.checked)}
              className="accent-lime-400"
            />
            <span>Hard floor: 2× cost basis (+100% profit minimum)</span>
          </label>
        </form>
      </NeonDialog>
    </div>
  );
}
