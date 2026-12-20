import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Banknote,
  Camera,
  Check,
  Copy,
  Download,
  ExternalLink,
  ImageOff,
  Loader2,
  Minus,
  Paperclip,
  Plus,
  Printer,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { saveAttachmentRecord } from '../../db/indexedDb';
import { generateMarketplaceListings } from '../../services/geminiService';
import { useInventory } from '../../state/InventoryContext';
import {
  areSiblingItems,
  ensureSoldDate,
  getBaseSku,
  getItemRootId,
  getStatusSkuSuffix,
  rawNormalizeBoothForKey,
  type ItemStatus,
  type Pallet,
  type PalletItem,
} from '../../types';
import { extractItemBrand } from '../../utils/brandHelper';
import { getCostProfitFloor } from '../../utils/bulkPriceHelper';
import { buildDirectCashSalePlan, INDIANA_SALES_TAX_RATE } from '../../utils/cashSaleHelper';
import {
  archiveSalesReconciliationHardCopy,
  buildReconciliationReceiptCsv,
} from '../../utils/salesArchiveHelper';
import {
  applyStatusCogsTransition,
  calculateWeightedCosts,
  getPalletLandedCost,
  isItemUnsalvageableForCogs,
  isUnsalvageableCondition,
} from '../../utils/costCalculator';
import {
  appendImageUrlToField,
  compressFileForIntakeSinglePass,
  getRenderableImageSrc,
  isLegacyAttachmentUrl,
  parseImageUrls,
  readFileAsDataUrl,
  removeImageUrlFromField,
  sanitizeExternalUrl,
} from '../../utils/imageUtils';
import {
  buildAuditQrPayload,
  downloadLabelsPdf,
  LABEL_SIZE_PRESETS,
  type LabelSizePreset,
  type PdfLabelEntry,
} from '../../utils/labelPdfExporter';
import { formatBoothOptionLabel, normalizeBoothNumber } from '../../utils/storeDirectory';
import NeonDialog from '../layout/NeonDialog';
import NumericInput from '../layout/NumericInput';

export interface ItemDetailsModalProps {
  isOpen: boolean;
  item: PalletItem | null;
  pallet?: Pallet;
  onClose: () => void;
}

export default function ItemDetailsModal({
  isOpen,
  item,
  pallet,
  onClose,
}: ItemDetailsModalProps) {
  const {
    items: allItems,
    pallets,
    stores,
    settings,
    updateItem,
    upsertItems,
    deleteItems,
    splitItem,
    upsertStore,
    commitSalesReconciliation,
  } = useInventory();

  const resolvedPallet = useMemo(
    () => pallet || pallets.find((p) => p.id === item?.palletId),
    [pallet, pallets, item?.palletId]
  );

  const [activeTab, setActiveTab] = useState<'details' | 'cash_sale' | 'split' | 'listings'>('details');
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [modelNumber, setModelNumber] = useState('');
  const [description, setDescription] = useState('');
  const [msrp, setMsrp] = useState('0');
  const [resaleValue, setResaleValue] = useState('0');
  const [costBasis, setCostBasis] = useState('0');
  const [quantity, setQuantity] = useState(1);
  const [status, setStatus] = useState<ItemStatus>('Active');
  const [soldPrice, setSoldPrice] = useState('');
  const [dateSold, setDateSold] = useState('');
  const [condition, setCondition] = useState('New');
  const [unsalvageable, setUnsalvageable] = useState(false);
  const [boothNumber, setBoothNumber] = useState('');
  const [customBoothMode, setCustomBoothMode] = useState(false);
  const [fleaMarketNotes, setFleaMarketNotes] = useState('');
  const [auditNotes, setAuditNotes] = useState('');
  const [facebookUrl, setFacebookUrl] = useState('');
  const [ebayUrl, setEbayUrl] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [policeReportNumber, setPoliceReportNumber] = useState('');
  const [policeReportUrl, setPoliceReportUrl] = useState('');
  const [policeReportFileName, setPoliceReportFileName] = useState('');
  const [fbListing, setFbListing] = useState('');
  const [ebayListing, setEbayListing] = useState('');

  // Split allocation state
  const [totalSplitQty, setTotalSplitQty] = useState(1);
  const [soldQty, setSoldQty] = useState(0);
  const [stolenQty, setStolenQty] = useState(0);
  const [damagedQty, setDamagedQty] = useState(0);
  const [splitSoldUnitPrice, setSplitSoldUnitPrice] = useState('0');

  // Direct Cash Sale state (item-level $0-fee sale synced to both Inventory & Tax Hub)
  const [cashSellQty, setCashSellQty] = useState(1);
  const [cashUnitPrice, setCashUnitPrice] = useState(0);
  const [cashIncludesTax, setCashIncludesTax] = useState(false);
  const [cashChannel, setCashChannel] = useState('Facebook Marketplace / Cash');
  const [cashSaleDate, setCashSaleDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cashNotes, setCashNotes] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [allowBelowProfitFloor, setAllowBelowProfitFloor] = useState(false);
  const [isGeneratingCopy, setIsGeneratingCopy] = useState(false);
  const [isPrintingLabel, setIsPrintingLabel] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'fb' | 'ebay' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [labelSize, setLabelSize] = useState<LabelSizePreset>(settings.preferredLabelSize || '3x2');

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const replaceLegacyInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingLegacyIdx, setReplacingLegacyIdx] = useState<number | null>(null);
  const policeInputRef = useRef<HTMLInputElement | null>(null);

  const siblingItems = useMemo(() => {
    if (!item) return [];
    const targetBoothKey = rawNormalizeBoothForKey(item.boothNumber);
    const samePalletAndBooth = allItems.filter(
      (i) =>
        i.palletId === item.palletId &&
        rawNormalizeBoothForKey(i.boothNumber) === targetBoothKey
    );
    const matches = samePalletAndBooth.filter((i) => areSiblingItems(i, item));
    return matches.length > 0 ? matches : [item];
  }, [allItems, item]);

  useEffect(() => {
    if (!item || !isOpen) return;
    setActiveTab('details');
    setNotice(null);
    setCashSellQty(1);
    setCashUnitPrice(Number(item.resaleValue) || 0);
    setCashIncludesTax(false);
    setCashChannel('Facebook Marketplace / Cash');
    setCashSaleDate(new Date().toISOString().slice(0, 10));
    setCashNotes('');
    setAllowBelowProfitFloor(false);
    setName(item.name || '');
    setSku(item.sku || '');
    setModelNumber(item.modelNumber || '');
    setDescription(item.description || '');
    setMsrp(String(Number(item.msrp) || 0));
    setResaleValue(String(Number(item.resaleValue) || 0));
    setCostBasis(String(Number(item.costBasis) || 0));
    setQuantity(Math.max(1, Number(item.quantity) || 1));
    setStatus(item.status || 'Active');
    setSoldPrice(item.soldPrice !== null && item.soldPrice !== undefined ? String(item.soldPrice) : '');
    setDateSold(item.dateSold ? item.dateSold.slice(0, 10) : '');
    setCondition(item.condition || 'New');
    setUnsalvageable(Boolean(item.unsalvageable) || item.status === 'Damaged');
    setBoothNumber(
      item.boothNumber !== undefined
        ? normalizeBoothNumber(item.boothNumber)
        : normalizeBoothNumber(resolvedPallet?.boothNumber)
    );
    setCustomBoothMode(false);
    setFleaMarketNotes(item.fleaMarketNotes || '');
    setAuditNotes(item.auditNotes || '');
    setFacebookUrl(item.facebookUrl || '');
    setEbayUrl(item.ebayUrl || '');
    setImageUrl(item.imageUrl || '');
    setPoliceReportNumber(item.policeReportNumber || '');
    setPoliceReportUrl(item.policeReportUrl || '');
    setPoliceReportFileName(item.policeReportFileName || '');
    setFbListing(item.facebookListing || '');
    setEbayListing(item.ebayListing || '');

    const sActive = siblingItems
      .filter((s) => s.status === 'Active')
      .reduce((sum, s) => sum + Math.max(1, Number(s.quantity) || 1), 0);
    const sSold = siblingItems
      .filter((s) => s.status === 'Sold' || s.status === 'Installed')
      .reduce((sum, s) => sum + Math.max(1, Number(s.quantity) || 1), 0);
    const sStolen = siblingItems
      .filter((s) => s.status === 'Stolen' || s.status === 'Lost')
      .reduce((sum, s) => sum + Math.max(1, Number(s.quantity) || 1), 0);
    const sDamaged = siblingItems
      .filter((s) => s.status === 'Damaged')
      .reduce((sum, s) => sum + Math.max(1, Number(s.quantity) || 1), 0);
    const total = Math.max(1, sActive + sSold + sStolen + sDamaged);

    setTotalSplitQty(total);
    setSoldQty(sSold);
    setStolenQty(sStolen);
    setDamagedQty(sDamaged);
    setSplitSoldUnitPrice(
      String(
        item.soldPrice !== null && item.soldPrice !== undefined
          ? item.soldPrice
          : Number(item.resaleValue) || Number(item.msrp) || 0
      )
    );
  }, [item, isOpen, resolvedPallet?.boothNumber, siblingItems]);

  const cashSalePreview = useMemo(() => {
    if (!item) return null;
    return buildDirectCashSalePlan({
      item,
      quantity: cashSellQty,
      unitCollectedPrice: cashUnitPrice,
      includesSalesTax: cashIncludesTax,
      channel: cashChannel,
      saleDate: cashSaleDate,
      notes: cashNotes,
    });
  }, [item, cashSellQty, cashUnitPrice, cashIncludesTax, cashChannel, cashSaleDate, cashNotes]);

  if (!item) return null;

  const parsedImages = parseImageUrls(imageUrl);
  const splitActiveQty = Math.max(0, totalSplitQty - soldQty - stolenQty - damagedQty);

  const handlePhotoUpload = async (files: FileList | null, replaceIdx?: number) => {
    if (!files || files.length === 0) return;
    try {
      let nextUrl = imageUrl;
      for (const f of Array.from(files)) {
        const compressed = await compressFileForIntakeSinglePass(f);
        if (replaceIdx !== undefined && replaceIdx !== null) {
          const currentList = parseImageUrls(nextUrl);
          currentList[replaceIdx] = compressed.persistentDataUrl;
          nextUrl = currentList.join('|||');
        } else {
          nextUrl = appendImageUrlToField(nextUrl, compressed.persistentDataUrl);
        }
      }
      setImageUrl(nextUrl);
      setReplacingLegacyIdx(null);
      setNotice({ tone: 'info', text: 'Photo attached. Click Save Changes to persist.' });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to process photo.',
      });
    }
  };

  const handlePoliceReportUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const id = `att-pr-${Date.now()}`;
      await saveAttachmentRecord({
        id,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        dataUrl,
        category: 'police_report',
        createdAt: new Date().toISOString(),
      });
      setPoliceReportUrl(dataUrl);
      setPoliceReportFileName(file.name);
      setNotice({ tone: 'info', text: `Attached police report "${file.name}".` });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to attach police report.',
      });
    }
  };

  const handleSaveDetails = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const cleanBooth = normalizeBoothNumber(boothNumber);
      if (cleanBooth) {
        await upsertStore({ boothNumber: cleanBooth });
      }
      const nowIso = new Date().toISOString();
      const baseSku = getBaseSku(sku || item.sku);
      const nextSku = `${baseSku}${getStatusSkuSuffix(status)}`;
      const parsedSoldPrice =
        status === 'Sold'
          ? soldPrice.trim() !== ''
            ? Number(soldPrice) || 0
            : Number(resaleValue) || 0
          : null;

      const parsedMsrp = Math.max(0, Number(msrp) || 0);
      const parsedCost = Math.max(0, Number(costBasis) || 0);
      const profitFloor = getCostProfitFloor(parsedCost);
      let parsedResale = Math.max(0, Number(resaleValue) || 0);
      const parsedQty = Math.max(1, Math.round(Number(quantity) || 1));

      if (!allowBelowProfitFloor && profitFloor > 0 && parsedResale + 0.001 < profitFloor) {
        setNotice({
          tone: 'error',
          text: `Hard Floor active: Asking price ($${parsedResale.toFixed(2)}) is below your 2× Cost floor ($${profitFloor.toFixed(2)} = Cost + 100% profit). Raise Asking Price to at least $${profitFloor.toFixed(2)} or check "Allow below 2× floor" to override.`,
        });
        setIsSaving(false);
        return;
      }
      parsedResale = Number(parsedResale.toFixed(2));

      const transitioned = applyStatusCogsTransition(item, status, {
        condition,
        unsalvageable,
      });

      let updated: PalletItem = {
        ...item,
        name: name.trim() || item.name,
        sku: nextSku,
        modelNumber: modelNumber.trim() || undefined,
        description: description.trim(),
        msrp: parsedMsrp,
        resaleValue: parsedResale,
        costBasis: parsedCost,
        quantity: parsedQty,
        status,
        soldPrice: parsedSoldPrice,
        dateSold:
          status === 'Sold'
            ? dateSold.trim()
              ? new Date(`${dateSold.trim()}T12:00:00.000Z`).toISOString()
              : item.dateSold || nowIso
            : undefined,
        condition: transitioned.condition,
        unsalvageable: transitioned.unsalvageable,
        boothNumber: cleanBooth || '',
        fleaMarketNotes: fleaMarketNotes.trim(),
        auditNotes: auditNotes.trim(),
        facebookUrl: facebookUrl.trim() || undefined,
        ebayUrl: ebayUrl.trim() || undefined,
        facebookListing: fbListing,
        ebayListing,
        imageUrl,
        policeReportNumber: policeReportNumber.trim() || undefined,
        policeReportUrl: policeReportUrl || undefined,
        policeReportFileName: policeReportFileName || undefined,
        dateUpdated: nowIso,
      };

      if (updated.status === 'Sold') {
        updated = ensureSoldDate(updated);
      }

      const prevUnsalv = isItemUnsalvageableForCogs(item);
      const nextUnsalv = isItemUnsalvageableForCogs(updated);
      const cogsInputsChanged =
        prevUnsalv !== nextUnsalv ||
        item.status !== updated.status ||
        Number(item.msrp || 0) !== parsedMsrp ||
        Math.max(1, Number(item.quantity) || 1) !== parsedQty ||
        (!nextUnsalv && parsedCost === 0);

      const palletLandedCost = resolvedPallet ? getPalletLandedCost(resolvedPallet) : 0;
      const userManuallyEditedCogs =
        Math.abs(parsedCost - (Number(item.costBasis) || 0)) > 0.005;

      if (resolvedPallet && palletLandedCost > 0 && cogsInputsChanged && !userManuallyEditedCogs) {
        const nextPalletItems = allItems
          .filter((i) => i.palletId === resolvedPallet.id)
          .map((i) => (i.id === updated.id ? updated : i));
        if (!nextPalletItems.some((i) => i.id === updated.id)) {
          nextPalletItems.push(updated);
        }
        const reweighted = calculateWeightedCosts(nextPalletItems, palletLandedCost, {
          zeroWeightDamaged: true,
        });
        await upsertItems(reweighted);
      } else {
        await updateItem(updated);
      }
      onClose();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save item.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRecordDirectCashSale = async () => {
    if (!item || item.status !== 'Active' || isSaving) return;
    if (cashUnitPrice <= 0) {
      setNotice({ tone: 'error', text: 'Enter a cash sale price greater than $0.00.' });
      return;
    }
    setIsSaving(true);
    setNotice(null);
    try {
      const plan = buildDirectCashSalePlan({
        item,
        quantity: cashSellQty,
        unitCollectedPrice: cashUnitPrice,
        includesSalesTax: cashIncludesTax,
        channel: cashChannel,
        saleDate: cashSaleDate,
        notes: cashNotes,
      });

      await commitSalesReconciliation({
        updatedItems: plan.updatedItems,
        newItems: plan.newItems,
        ledgerEntry: plan.ledgerEntry,
        checkpointLabel: `Before Cash Sale: ${item.name} (${plan.soldQty}x)`,
      });

      try {
        const receiptCsv = buildReconciliationReceiptCsv(plan.ledgerEntry, [
          {
            date: cashSaleDate,
            sku: getBaseSku(item.sku),
            itemName: item.name,
            csvDescription: cashChannel,
            qty: plan.soldQty,
            unitPrice: plan.unitGrossExTax,
            grossAmount: plan.grossRevenueExTax,
            netAmount: plan.grossRevenueExTax,
            channelOrNote: cashNotes.trim() || '$0 fees',
          },
        ]);
        await archiveSalesReconciliationHardCopy({
          ledgerEntry: plan.ledgerEntry,
          receiptCsv,
          receiptLines: [plan.receiptLine],
        });
      } catch {
        // Non-fatal: sale is already saved in inventory & salesLedger
      }

      onClose();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to record direct cash sale.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleApplySplitAllocation = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const nowIso = new Date().toISOString();
      const rootId = item.rootId || getItemRootId(item) || item.id;
      const baseSku = getBaseSku(sku || item.sku);
      const cleanBooth = normalizeBoothNumber(boothNumber);
      const unitSold = Math.max(0, Number(splitSoldUnitPrice) || Number(resaleValue) || 0);

      const newRecords: PalletItem[] = [];
      const commonBase: PalletItem = {
        ...item,
        rootId,
        name: name.trim() || item.name,
        description: description.trim(),
        modelNumber: modelNumber.trim() || undefined,
        msrp: Math.max(0, Number(msrp) || 0),
        resaleValue: Math.max(0, Number(resaleValue) || 0),
        costBasis: Math.max(0, Number(costBasis) || 0),
        boothNumber: cleanBooth || '',
        fleaMarketNotes: fleaMarketNotes.trim(),
        auditNotes: auditNotes.trim(),
        imageUrl,
        dateUpdated: nowIso,
      };

      if (splitActiveQty > 0) {
        const existingActive = siblingItems.find((s) => s.status === 'Active');
        const rootIdTakenElsewhere = allItems.some(
          (x) =>
            x.id === rootId &&
            rawNormalizeBoothForKey(x.boothNumber) !== rawNormalizeBoothForKey(cleanBooth)
        );
        const activeId =
          existingActive?.id ||
          (rootIdTakenElsewhere ? `${rootId}-act-${Date.now().toString(36)}` : rootId);
        newRecords.push({
          ...commonBase,
          id: activeId,
          sku: baseSku,
          status: 'Active',
          condition: condition === 'Damaged' ? 'New' : condition,
          unsalvageable: false,
          soldPrice: null,
          dateSold: undefined,
          quantity: splitActiveQty,
        });
      }

      if (soldQty > 0) {
        const existingSold = siblingItems.find((s) => s.status === 'Sold');
        newRecords.push(
          ensureSoldDate(
            {
              ...commonBase,
              id: existingSold?.id || `${rootId}-sold-${Date.now().toString(36)}`,
              sku: `${baseSku}-SOLD`,
              status: 'Sold',
              soldPrice: unitSold,
              quantity: soldQty,
              dateSold: existingSold?.dateSold || nowIso,
            },
            existingSold?.dateSold || nowIso
          )
        );
      }

      if (stolenQty > 0) {
        const existingStolen = siblingItems.find((s) => s.status === 'Stolen');
        newRecords.push({
          ...commonBase,
          id: existingStolen?.id || `${rootId}-stolen-${Date.now().toString(36)}`,
          sku: `${baseSku}-STOLEN`,
          status: 'Stolen',
          soldPrice: null,
          dateSold: undefined,
          quantity: stolenQty,
          policeReportNumber: policeReportNumber.trim() || undefined,
          policeReportUrl: policeReportUrl || undefined,
          policeReportFileName: policeReportFileName || undefined,
        });
      }

      if (damagedQty > 0) {
        const existingDamaged = siblingItems.find((s) => s.status === 'Damaged');
        newRecords.push({
          ...commonBase,
          id: existingDamaged?.id || `${rootId}-damaged-${Date.now().toString(36)}`,
          sku: `${baseSku}-DAMAGED`,
          status: 'Damaged',
          condition: 'Damaged',
          unsalvageable: true,
          soldPrice: null,
          dateSold: undefined,
          quantity: damagedQty,
        });
      }

      const oldIds = siblingItems.map((s) => s.id);
      const keptIds = new Set(newRecords.map((r) => r.id));
      const toRemove = oldIds.filter((id) => !keptIds.has(id));
      if (toRemove.length > 0) {
        await deleteItems(toRemove);
      }
      await splitItem(item.id, newRecords);
      if (resolvedPallet) {
        const landedCost = getPalletLandedCost(resolvedPallet);
        if (landedCost > 0) {
          const removedSet = new Set(toRemove);
          const replacedMap = new Map(newRecords.map((r) => [r.id, r]));
          const nextPalletItems = [
            ...allItems.filter(
              (i) =>
                i.palletId === resolvedPallet.id &&
                !removedSet.has(i.id) &&
                !replacedMap.has(i.id)
            ),
            ...newRecords,
          ];
          const reweighted = calculateWeightedCosts(nextPalletItems, landedCost, {
            zeroWeightDamaged: true,
          });
          await upsertItems(reweighted);
        }
      }
      onClose();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to split quantities.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleGenerateCopy = async () => {
    setIsGeneratingCopy(true);
    setNotice(null);
    try {
      const res = await generateMarketplaceListings(
        {
          name: name || item.name,
          description: description || item.description,
          msrp: Number(msrp) || 0,
          resaleValue: Number(resaleValue) || 0,
          condition,
          modelNumber,
        },
        {
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
        }
      );
      if (!res.ok) {
        setNotice({ tone: 'error', text: res.message });
        return;
      }
      setFbListing(res.facebookListing);
      setEbayListing(res.ebayListing);
      setNotice({ tone: 'info', text: `Listing copy generated (${res.modelUsed}).` });
    } finally {
      setIsGeneratingCopy(false);
    }
  };

  const handlePrintDirectQrLabel = async () => {
    setIsPrintingLabel(true);
    try {
      const payload = buildAuditQrPayload(sku || item.sku, item.id);
      const qrCodeUrl = await QRCode.toDataURL(payload, { width: 280, margin: 1 });
      const brand = extractItemBrand({ name, description, sku });
      const entry: PdfLabelEntry = {
        kind: 'label',
        itemId: item.id,
        brand,
        boothText: boothNumber ? `BOOTH #${boothNumber}` : 'BACKSTOCK',
        descToDisplay: name || item.name,
        fleaMarketNotes,
        msrp: Number(msrp) || 0,
        resaleValue: Number(resaleValue) || 0,
        sku: getBaseSku(sku || item.sku),
        qrCodeUrl,
      };
      const preset = LABEL_SIZE_PRESETS[labelSize] || LABEL_SIZE_PRESETS['3x2'];
      await downloadLabelsPdf({
        entries: [entry],
        mode: settings.preferredTagPrintMode || 'thermal_roll',
        preset,
        fileName: `tag_${getBaseSku(sku || item.sku)}.pdf`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to generate QR PDF label.',
      });
    } finally {
      setIsPrintingLabel(false);
    }
  };

  const copyText = async (val: string, key: 'fb' | 'ebay') => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setNotice({ tone: 'error', text: 'Clipboard copy failed — copy manually.' });
    }
  };

  return (
    <NeonDialog
      isOpen={isOpen}
      onClose={onClose}
      title={name || item.name || 'Item Details'}
      subtitle={`SKU: ${getBaseSku(sku || item.sku)} · ${resolvedPallet?.name || item.palletId}`}
      maxWidthClass="max-w-3xl"
      footer={
        <>
          <button
            type="button"
            onClick={() => {
              if (window.confirm(`Delete "${item.name}"?`)) {
                void deleteItems([item.id]).then(onClose);
              }
            }}
            className="mr-auto px-3 py-2 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Delete</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>

          {activeTab === 'cash_sale' ? (
            <button
              type="button"
              disabled={isSaving || cashUnitPrice <= 0 || item.status !== 'Active'}
              onClick={() => void handleRecordDirectCashSale()}
              className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Banknote size={14} aria-hidden="true" />
              )}
              <span>
                Confirm Cash Sale ($
                {(cashSalePreview?.grossRevenueExTax ?? 0).toFixed(2)})
              </span>
            </button>
          ) : activeTab === 'split' ? (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleApplySplitAllocation}
              className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Apply Quantity Split</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleSaveDetails}
              className="px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>Save Changes</span>
            </button>
          )}
        </>
      }
    >
      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-800 pb-3" role="tablist">
        {(
          [
            { id: 'details', label: 'Item & Photos' },
            ...(item.status === 'Active'
              ? [{ id: 'cash_sale' as const, label: 'Record Cash Sale ($0 Fees)' }]
              : []),
            { id: 'split', label: `Qty Split & Shrinkage (${totalSplitQty})` },
            { id: 'listings', label: 'AI Copy & QR Tag' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-3 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
              activeTab === t.id
                ? t.id === 'cash_sale'
                  ? 'bg-lime-400/20 text-lime-200 border border-lime-400/50'
                  : 'bg-cyan-400/20 text-cyan-300 border border-cyan-400/40'
                : t.id === 'cash_sale'
                  ? 'bg-lime-400/10 text-lime-300 hover:bg-lime-400/20 border border-lime-400/35'
                  : 'bg-slate-800/70 text-slate-300 hover:text-white border border-slate-700/70'
            }`}
          >
            {t.id === 'cash_sale' && <Banknote size={13} aria-hidden="true" />}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {notice && (
        <div
          role="status"
          className={`rounded-xl px-3.5 py-2.5 text-xs border ${
            notice.tone === 'error'
              ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
              : 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {activeTab === 'details' && (
        <div className="space-y-4">
          {/* Multi-photo Gallery */}
          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Photos ({parsedImages.length})
              </span>
              <div className="flex items-center gap-2">
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handlePhotoUpload(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={replaceLegacyInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    void handlePhotoUpload(e.target.files, replacingLegacyIdx ?? undefined);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 text-cyan-300 border border-cyan-400/35 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Camera size={14} aria-hidden="true" />
                  <span>Add Photo</span>
                </button>
              </div>
            </div>

            {parsedImages.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700 py-6 text-center text-xs text-slate-400">
                No photos attached yet.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {parsedImages.map((rawUrl, idx) => {
                  const isLegacy = isLegacyAttachmentUrl(rawUrl);
                  const renderSrc = getRenderableImageSrc(rawUrl);
                  return (
                    <div
                      key={`${rawUrl.slice(0, 32)}-${idx}`}
                      className="relative rounded-xl border border-slate-700 bg-slate-900 overflow-hidden aspect-square flex flex-col items-center justify-center p-2"
                    >
                      {renderSrc ? (
                        <img
                          src={renderSrc}
                          alt={`${name || 'Item'} photo ${idx + 1}`}
                          className="w-full h-full object-cover rounded-lg"
                        />
                      ) : (
                        <div className="text-center space-y-1.5 px-2">
                          <ImageOff size={22} className="mx-auto text-amber-300" aria-hidden="true" />
                          <span className="inline-block px-2 py-0.5 rounded-full bg-amber-400/15 border border-amber-400/35 text-[10px] font-mono text-amber-200">
                            {isLegacy ? 'Legacy Attachment Ref' : 'Unavailable Image'}
                          </span>
                          <p className="text-[10px] font-mono text-slate-400 truncate max-w-full">
                            {rawUrl}
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setReplacingLegacyIdx(idx);
                              replaceLegacyInputRef.current?.click();
                            }}
                            className="px-2 py-1 rounded-lg bg-cyan-400/15 text-cyan-300 text-[11px] font-semibold cursor-pointer"
                          >
                            Re-attach Local Photo
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove photo ${idx + 1}`}
                        onClick={() => setImageUrl((prev) => removeImageUrlFromField(prev, idx))}
                        className="absolute top-1.5 right-1.5 h-7 w-7 rounded-lg bg-slate-950/80 text-rose-300 hover:bg-rose-500 hover:text-white flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Core Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
            <div className="sm:col-span-2">
              <label htmlFor="item-detail-name" className="block text-xs font-semibold text-slate-300 mb-1">
                Product Name
              </label>
              <input
                id="item-detail-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div>
              <label htmlFor="item-detail-sku" className="block text-xs font-semibold text-slate-300 mb-1">
                SKU / Barcode
              </label>
              <input
                id="item-detail-sku"
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div>
              <label htmlFor="item-detail-model" className="block text-xs font-semibold text-slate-300 mb-1">
                Model / MPN
              </label>
              <input
                id="item-detail-model"
                type="text"
                value={modelNumber}
                onChange={(e) => setModelNumber(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div className="grid grid-cols-3 gap-2 sm:col-span-2">
              <div>
                <label htmlFor="item-detail-msrp" className="block text-xs font-semibold text-slate-300 mb-1">
                  MSRP ($)
                </label>
                <NumericInput
                  id="item-detail-msrp"
                  min={0}
                  value={Number(msrp) || 0}
                  onValueChange={(v) => setMsrp(String(v))}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-white focus:border-cyan-400 outline-none"
                />
              </div>
              <div>
                <label htmlFor="item-detail-resale" className="block text-xs font-semibold text-slate-300 mb-1">
                  Asking ($)
                </label>
                <NumericInput
                  id="item-detail-resale"
                  min={0}
                  value={Number(resaleValue) || 0}
                  onValueChange={(v) => setResaleValue(String(v))}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-lime-300 focus:border-cyan-400 outline-none"
                />
              </div>
              <div>
                <label htmlFor="item-detail-cost" className="block text-xs font-semibold text-slate-300 mb-1">
                  COGS / Cost Basis ($)
                </label>
                <NumericInput
                  id="item-detail-cost"
                  min={0}
                  value={Number(costBasis) || 0}
                  onValueChange={(v) => setCostBasis(String(v))}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-cyan-300 focus:border-cyan-400 outline-none"
                />
              </div>
            </div>

            {/* Live Cost Basis vs Current Listed vs New Asking Price Comparison */}
            {(() => {
              const savedListed = Number(item.resaleValue) || 0;
              const liveAsking = Math.max(0, Number(resaleValue) || 0);
              const liveCost = Math.max(0, Number(costBasis) || 0);
              const profitFloor = getCostProfitFloor(liveCost);
              const liveDelta = Number((liveAsking - savedListed).toFixed(2));
              const estProfit = Number((liveAsking - liveCost).toFixed(2));
              const marginPct = liveAsking > 0 ? Math.round((estProfit / liveAsking) * 100) : 0;
              const belowCost = liveCost > 0 && liveAsking < liveCost;
              const belowProfitFloor = profitFloor > 0 && liveAsking + 0.001 < profitFloor;
              const stuckZeroActive =
                status === 'Active' &&
                (unsalvageable || isUnsalvageableCondition(condition));

              return (
                <div className="sm:col-span-2 space-y-2">
                  <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
                    <div>
                      <div className="text-[10px] uppercase text-slate-400">Your Cost Basis</div>
                      <div className="text-sm font-bold text-cyan-300">${liveCost.toFixed(2)}</div>
                      <div className="text-[10px] text-slate-400">
                        {profitFloor > 0 ? `2× Floor: $${profitFloor.toFixed(2)}` : 'Weighted MSRP share'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-slate-400">Current Listed</div>
                      <div className="text-sm font-bold text-slate-200">${savedListed.toFixed(2)}</div>
                      <div className="text-[10px] text-slate-500">Before this edit</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-slate-400">Adjusted Ask</div>
                      <div className="text-sm font-bold text-lime-300 flex items-center gap-1">
                        <span>${liveAsking.toFixed(2)}</span>
                        {Math.abs(liveDelta) >= 0.01 && (
                          <span
                            className={`text-[10px] px-1 rounded ${
                              liveDelta < 0
                                ? 'bg-amber-400/20 text-amber-300'
                                : 'bg-lime-400/20 text-lime-300'
                            }`}
                          >
                            {liveDelta > 0 ? '+' : ''}
                            {liveDelta.toFixed(2)}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {Math.abs(liveDelta) < 0.01 ? 'Unchanged' : 'Live adjustment'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-slate-400">Est. Profit</div>
                      <div
                        className={`text-sm font-bold ${
                          belowCost
                            ? 'text-rose-400'
                            : belowProfitFloor
                              ? 'text-amber-300'
                              : 'text-emerald-300'
                        }`}
                      >
                        {estProfit >= 0 ? '+' : '-'}${Math.abs(estProfit).toFixed(2)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {belowCost
                          ? 'Below cost basis!'
                          : belowProfitFloor
                            ? 'Below 2× floor'
                            : `${marginPct}% margin`}
                      </div>
                    </div>
                  </div>

                  {belowProfitFloor && (
                    <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
                      <span>
                        Below your <strong>2× hard floor (${profitFloor.toFixed(2)})</strong> (Cost + 100% profit).
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setResaleValue(profitFloor.toFixed(2))}
                          className="px-2.5 py-1 rounded-lg bg-lime-400 hover:bg-lime-300 text-slate-950 font-bold cursor-pointer"
                        >
                          Snap to ${profitFloor.toFixed(2)}
                        </button>
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allowBelowProfitFloor}
                            onChange={(e) => setAllowBelowProfitFloor(e.target.checked)}
                            className="accent-amber-400"
                          />
                          <span>Allow below 2× floor</span>
                        </label>
                      </div>
                    </div>
                  )}

                  {stuckZeroActive && (
                    <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
                      <span>
                        This Active item is still flagged Unsalvageable/Damaged ($0 COGS).
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setUnsalvageable(false);
                          if (isUnsalvageableCondition(condition)) {
                            setCondition('Repaired / Good');
                          }
                          if (resolvedPallet) {
                            const landed = getPalletLandedCost(resolvedPallet);
                            if (landed > 0) {
                              const simulated = allItems
                                .filter((i) => i.palletId === resolvedPallet.id)
                                .map((i) =>
                                  i.id === item.id
                                    ? {
                                        ...i,
                                        status: 'Active' as const,
                                        condition: 'Repaired / Good',
                                        unsalvageable: false,
                                        msrp: Math.max(0, Number(msrp) || 0),
                                        quantity: Math.max(1, Number(quantity) || 1),
                                      }
                                    : i
                                );
                              const weighted = calculateWeightedCosts(simulated, landed, {
                                zeroWeightDamaged: true,
                              });
                              const match = weighted.find((w) => w.id === item.id);
                              if (match) setCostBasis(String(match.costBasis));
                            }
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold text-[11px] cursor-pointer"
                      >
                        Restore COGS Eligibility
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}

            <div>
              <label htmlFor="item-detail-status" className="block text-xs font-semibold text-slate-300 mb-1">
                Status
              </label>
              <select
                id="item-detail-status"
                value={status}
                onChange={(e) => {
                  const next = e.target.value as ItemStatus;
                  const prev = status;
                  setStatus(next);
                  if (next === 'Sold' && !dateSold) {
                    setDateSold(new Date().toISOString().slice(0, 10));
                  }
                  if (next === 'Damaged') {
                    setCondition('Damaged');
                    setUnsalvageable(true);
                    setCostBasis('0');
                  } else if (prev === 'Damaged' || unsalvageable || isUnsalvageableCondition(condition)) {
                    const nextCond = isUnsalvageableCondition(condition)
                      ? 'Repaired / Good'
                      : condition;
                    setCondition(nextCond);
                    setUnsalvageable(false);
                    if (resolvedPallet) {
                      const landed = getPalletLandedCost(resolvedPallet);
                      if (landed > 0) {
                        const simulated = allItems
                          .filter((i) => i.palletId === resolvedPallet.id)
                          .map((i) =>
                            i.id === item.id
                              ? {
                                  ...i,
                                  status: next,
                                  condition: nextCond,
                                  unsalvageable: false,
                                  msrp: Math.max(0, Number(msrp) || 0),
                                  quantity: Math.max(1, Number(quantity) || 1),
                                }
                              : i
                          );
                        const weighted = calculateWeightedCosts(simulated, landed, {
                          zeroWeightDamaged: true,
                        });
                        const match = weighted.find((w) => w.id === item.id);
                        if (match) setCostBasis(String(match.costBasis));
                      }
                    }
                  }
                }}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
              >
                <option value="Active">Active</option>
                <option value="Sold">Sold</option>
                <option value="Stolen">Stolen</option>
                <option value="Damaged">Damaged</option>
              </select>
            </div>

            <div>
              <label htmlFor="item-detail-qty" className="block text-xs font-semibold text-slate-300 mb-1">
                Quantity
              </label>
              <NumericInput
                id="item-detail-qty"
                min={1}
                allowDecimal={false}
                value={quantity}
                onValueChange={(v) => setQuantity(Math.max(1, Math.round(v)))}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-white focus:border-cyan-400 outline-none"
              />
            </div>

            {status === 'Sold' && (
              <>
                {item.status === 'Active' && (
                  <div className="sm:col-span-2 rounded-xl border border-lime-400/35 bg-lime-400/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-lime-200">
                    <span>
                      Direct cash / Facebook Marketplace sale? Log it via{' '}
                      <strong>Record Cash Sale</strong> so it updates both Inventory and Tax Hub
                      Statements together.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setStatus(item.status);
                        setActiveTab('cash_sale');
                      }}
                      className="px-2.5 py-1 rounded-lg bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Banknote size={13} aria-hidden="true" />
                      <span>Record Cash Sale</span>
                    </button>
                  </div>
                )}
                <div>
                  <label htmlFor="item-detail-sold-price" className="block text-xs font-semibold text-slate-300 mb-1">
                    Actual Sold Price ($)
                  </label>
                  <input
                    id="item-detail-sold-price"
                    type="number"
                    step="0.01"
                    value={soldPrice}
                    onChange={(e) => setSoldPrice(e.target.value)}
                    placeholder={resaleValue}
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-lime-300 focus:border-cyan-400 outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="item-detail-date-sold" className="block text-xs font-semibold text-slate-300 mb-1">
                    Date Sold (Schedule C)
                  </label>
                  <input
                    id="item-detail-date-sold"
                    type="date"
                    value={dateSold}
                    onChange={(e) => setDateSold(e.target.value)}
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white focus:border-cyan-400 outline-none"
                  />
                </div>
              </>
            )}

            <div className="min-w-0">
              <label htmlFor="item-detail-booth" className="block text-xs font-semibold text-slate-300 mb-1">
                Assigned Booth / Location
              </label>
              {!customBoothMode ? (
                <select
                  id="item-detail-booth"
                  value={boothNumber || '__UNASSIGNED__'}
                  onChange={(e) => {
                    if (e.target.value === '__CUSTOM__') {
                      setCustomBoothMode(true);
                      setBoothNumber('');
                    } else if (e.target.value === '__UNASSIGNED__') {
                      setBoothNumber('');
                    } else {
                      setBoothNumber(e.target.value);
                    }
                  }}
                  className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
                >
                  <option value="__UNASSIGNED__">Unassigned Backstock</option>
                  {stores.map((s) => (
                    <option key={s.boothNumber} value={s.boothNumber}>
                      {formatBoothOptionLabel(s)}
                    </option>
                  ))}
                  {boothNumber &&
                    !stores.some((s) => s.boothNumber.toLowerCase() === boothNumber.toLowerCase()) && (
                      <option value={boothNumber}>Booth #{boothNumber}</option>
                    )}
                  <option value="__CUSTOM__">+ Custom Booth #...</option>
                </select>
              ) : (
                <div className="flex gap-2">
                  <input
                    id="item-detail-booth"
                    type="text"
                    value={boothNumber}
                    onChange={(e) => setBoothNumber(e.target.value)}
                    placeholder="e.g. 713-IND"
                    className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setCustomBoothMode(false)}
                    className="px-3 rounded-xl border border-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    List
                  </button>
                </div>
              )}
            </div>

            <div>
              <label htmlFor="item-detail-condition" className="block text-xs font-semibold text-slate-300 mb-1">
                Condition
              </label>
              <select
                id="item-detail-condition"
                value={condition}
                onChange={(e) => setCondition(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
              >
                <option value="New">New</option>
                <option value="Open Box">Open Box</option>
                <option value="Used - Like New">Used - Like New</option>
                <option value="Used - Good">Used - Good</option>
                <option value="Salvage">Salvage</option>
                <option value="Damaged">Damaged</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={unsalvageable}
                  onChange={(e) => setUnsalvageable(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600"
                />
                <span>Unsalvageable ($0 COGS weight — spread lot cost across sellable units)</span>
              </label>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="item-detail-desc" className="block text-xs font-semibold text-slate-300 mb-1">
                Description
              </label>
              <textarea
                id="item-detail-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div>
              <label htmlFor="item-detail-fm-notes" className="block text-xs font-semibold text-slate-300 mb-1">
                Booth Tag Notes
              </label>
              <input
                id="item-detail-fm-notes"
                type="text"
                value={fleaMarketNotes}
                onChange={(e) => setFleaMarketNotes(e.target.value)}
                placeholder="e.g. Tested Good, Firm"
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div>
              <label htmlFor="item-detail-audit-notes" className="block text-xs font-semibold text-slate-300 mb-1">
                Audit / Shrinkage Notes
              </label>
              <input
                id="item-detail-audit-notes"
                type="text"
                value={auditNotes}
                onChange={(e) => setAuditNotes(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div>
              <label htmlFor="item-detail-fb-url" className="block text-xs font-semibold text-slate-300 mb-1">
                Facebook Listing URL
              </label>
              <div className="flex gap-1.5">
                <input
                  id="item-detail-fb-url"
                  type="url"
                  value={facebookUrl}
                  onChange={(e) => setFacebookUrl(e.target.value)}
                  placeholder="https://facebook.com/marketplace/item/..."
                  className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                />
                {sanitizeExternalUrl(facebookUrl) && (
                  <a
                    href={sanitizeExternalUrl(facebookUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open Facebook Listing"
                    className="px-2.5 rounded-xl border border-slate-700 bg-slate-800 inline-flex items-center text-cyan-300"
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="item-detail-ebay-url" className="block text-xs font-semibold text-slate-300 mb-1">
                eBay Listing URL
              </label>
              <div className="flex gap-1.5">
                <input
                  id="item-detail-ebay-url"
                  type="url"
                  value={ebayUrl}
                  onChange={(e) => setEbayUrl(e.target.value)}
                  placeholder="https://ebay.com/itm/..."
                  className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                />
                {sanitizeExternalUrl(ebayUrl) && (
                  <a
                    href={sanitizeExternalUrl(ebayUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open eBay Listing"
                    className="px-2.5 rounded-xl border border-slate-700 bg-slate-800 inline-flex items-center text-cyan-300"
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>
          </div>

          {/* Police Report / Shrinkage Documentation */}
          {(status === 'Stolen' || status === 'Damaged' || policeReportNumber || policeReportUrl) && (
            <div className="rounded-2xl border border-amber-400/30 bg-amber-500/10 p-3.5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
                <ShieldAlert size={15} aria-hidden="true" />
                <span>Shrinkage &amp; Police Report Documentation</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="item-police-num" className="block text-xs text-amber-100/90 mb-1">
                    Police Case / Report #
                  </label>
                  <input
                    id="item-police-num"
                    type="text"
                    value={policeReportNumber}
                    onChange={(e) => setPoliceReportNumber(e.target.value)}
                    placeholder="e.g. CPD-2026-0842"
                    className="w-full rounded-xl bg-slate-900 border border-amber-400/35 px-3 py-2 text-xs font-mono text-white outline-none"
                  />
                </div>
                <div className="flex flex-col justify-end">
                  <input
                    ref={policeInputRef}
                    type="file"
                    accept="image/*,.pdf"
                    className="hidden"
                    onChange={(e) => {
                      void handlePoliceReportUpload(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => policeInputRef.current?.click()}
                    className="px-3 py-2 rounded-xl bg-amber-400/20 hover:bg-amber-400/30 border border-amber-400/40 text-amber-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Upload size={14} aria-hidden="true" />
                    <span>{policeReportFileName ? `Attached: ${policeReportFileName}` : 'Attach Police Report'}</span>
                  </button>
                  {policeReportUrl && isLegacyAttachmentUrl(policeReportUrl) && (
                    <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-mono text-amber-300">
                      <Paperclip size={11} aria-hidden="true" />
                      Legacy Ref: {policeReportUrl}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'cash_sale' && item.status === 'Active' && cashSalePreview && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-lime-400/35 bg-[#11182c] p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Banknote size={16} className="text-lime-300" aria-hidden="true" />
                  <span>Direct Cash / Off-Booth Sale ($0 Fees)</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Marks {cashSalePreview.soldQty} unit{cashSalePreview.soldQty === 1 ? '' : 's'} as{' '}
                  <strong className="text-white">Sold</strong> (auto-splitting if partial qty) and
                  records a matching <strong className="text-lime-300">$0-fee Cash Sale</strong> in
                  Sales History &amp; Tax Hub Statements simultaneously.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-cyan-400/15 border border-cyan-400/35 text-cyan-200 font-mono text-[11px] font-bold shrink-0">
                {Math.max(1, Number(item.quantity) || 1)} in stock
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="item-cash-qty"
                  className="block text-xs font-semibold text-slate-300 mb-1"
                >
                  Quantity Sold (max {Math.max(1, Number(item.quantity) || 1)})
                </label>
                <NumericInput
                  id="item-cash-qty"
                  min={1}
                  max={Math.max(1, Number(item.quantity) || 1)}
                  allowDecimal={false}
                  value={cashSellQty}
                  onValueChange={(v) =>
                    setCashSellQty(
                      Math.min(Math.max(1, Number(item.quantity) || 1), Math.max(1, Math.round(v)))
                    )
                  }
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-white focus:border-lime-400 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="item-cash-price"
                  className="block text-xs font-semibold text-lime-300 mb-1"
                >
                  Unit Cash Price Received ($)
                </label>
                <NumericInput
                  id="item-cash-price"
                  min={0}
                  value={cashUnitPrice}
                  onValueChange={(v) => setCashUnitPrice(v)}
                  className="w-full rounded-xl bg-slate-900 border border-lime-400/40 px-3 py-2 text-sm font-mono tabular-nums text-lime-300 font-bold focus:border-lime-400 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="item-cash-channel"
                  className="block text-xs font-semibold text-slate-300 mb-1"
                >
                  Sales Channel
                </label>
                <select
                  id="item-cash-channel"
                  value={cashChannel}
                  onChange={(e) => setCashChannel(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
                >
                  <option value="Facebook Marketplace / Cash">Facebook Marketplace / Cash</option>
                  <option value="Local Cash Pickup">Local Cash Pickup</option>
                  <option value="Venmo / Zelle">Venmo / Zelle</option>
                  <option value="OfferUp / Craigslist">OfferUp / Craigslist</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="item-cash-date"
                  className="block text-xs font-semibold text-slate-300 mb-1"
                >
                  Sale Date
                </label>
                <input
                  id="item-cash-date"
                  type="date"
                  value={cashSaleDate}
                  onChange={(e) => setCashSaleDate(e.target.value)}
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white focus:border-cyan-400 outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cashIncludesTax}
                    onChange={(e) => setCashIncludesTax(e.target.checked)}
                    className="accent-cyan-400 w-4 h-4"
                  />
                  <span>
                    Cash price includes {(INDIANA_SALES_TAX_RATE * 100).toFixed(0)}% Indiana sales
                    tax (back out tax so Schedule C logs ex-tax Gross)
                  </span>
                </label>
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="item-cash-notes"
                  className="block text-xs font-semibold text-slate-300 mb-1"
                >
                  Optional Notes (Buyer Name / Pickup Details)
                </label>
                <input
                  id="item-cash-notes"
                  type="text"
                  value={cashNotes}
                  onChange={(e) => setCashNotes(e.target.value)}
                  placeholder="e.g. Paid cash at pickup"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white focus:border-cyan-400 outline-none"
                />
              </div>
            </div>

            {/* Live Cash Sale Financial Preview */}
            <div className="rounded-xl bg-slate-950/75 border border-slate-800 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono tabular-nums text-xs">
              <div>
                <div className="text-[10px] uppercase text-slate-400">
                  {cashIncludesTax ? 'Ex-Tax Gross' : 'Gross Recorded'}
                </div>
                <div className="text-sm font-black text-lime-300">
                  ${cashSalePreview.grossRevenueExTax.toFixed(2)}
                </div>
                {cashIncludesTax && (
                  <div className="text-[10px] text-slate-400">
                    Tax ${cashSalePreview.salesTaxCollected.toFixed(2)}
                  </div>
                )}
              </div>
              <div>
                <div className="text-[10px] uppercase text-slate-400">Sold COGS</div>
                <div className="text-sm font-bold text-cyan-300">
                  ${cashSalePreview.totalCogs.toFixed(2)}
                </div>
                <div className="text-[10px] text-slate-500">
                  ${(Number(item.costBasis) || 0).toFixed(2)}/unit
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase text-slate-400">Net Profit ($0 Fee)</div>
                <div
                  className={`text-sm font-black ${
                    cashSalePreview.estNetProfit >= 0 ? 'text-emerald-300' : 'text-rose-400'
                  }`}
                >
                  {cashSalePreview.estNetProfit >= 0 ? '+' : '-'}$
                  {Math.abs(cashSalePreview.estNetProfit).toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase text-slate-400">After Sale</div>
                <div className="text-sm font-bold text-white">
                  {cashSalePreview.remainingActiveQty} Active
                </div>
                <div className="text-[10px] text-slate-400">
                  {cashSalePreview.soldQty} marked Sold
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'split' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-white">Partial Quantity Allocation</h2>
                <p className="text-xs text-slate-400">
                  Split quantities across Active, Sold, Stolen, and Damaged while preserving rootId &amp; COGS.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400">Total Lot Units:</span>
                <button
                  type="button"
                  onClick={() =>
                    setTotalSplitQty((q) => Math.max(soldQty + stolenQty + damagedQty, q - 1))
                  }
                  aria-label="Decrease total quantity"
                  className="h-8 w-8 rounded-lg bg-slate-800 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                >
                  <Minus size={14} />
                </button>
                <span className="font-mono font-bold text-white w-8 text-center tabular-nums">
                  {totalSplitQty}
                </span>
                <button
                  type="button"
                  onClick={() => setTotalSplitQty((q) => q + 1)}
                  aria-label="Increase total quantity"
                  className="h-8 w-8 rounded-lg bg-slate-800 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              <div className="rounded-xl border border-cyan-400/30 bg-cyan-400/10 p-3">
                <div className="text-[11px] font-semibold text-cyan-200 uppercase">Active</div>
                <div className="text-2xl font-mono font-black text-white tabular-nums mt-1">
                  {splitActiveQty}
                </div>
                <div className="text-[11px] text-slate-400 mt-1">Remaining active stock</div>
              </div>

              <div className="rounded-xl border border-lime-400/30 bg-lime-400/10 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-lime-200 uppercase">Sold</div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSoldQty((v) => Math.max(0, v - 1))}
                    aria-label="Decrease sold quantity"
                    className="h-8 w-8 rounded-lg bg-slate-900 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                  >
                    <Minus size={13} />
                  </button>
                  <span className="font-mono font-bold text-lg text-white tabular-nums">{soldQty}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = soldQty + 1;
                      if (next + stolenQty + damagedQty > totalSplitQty) {
                        setTotalSplitQty(next + stolenQty + damagedQty);
                      }
                      setSoldQty(next);
                    }}
                    aria-label="Increase sold quantity"
                    className="h-8 w-8 rounded-lg bg-slate-900 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                  >
                    <Plus size={13} />
                  </button>
                </div>
                {soldQty > 0 && (
                  <button
                    type="button"
                    onClick={() => setSoldQty((v) => Math.max(0, v - 1))}
                    className="text-[11px] text-lime-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw size={11} /> Return 1 to Active
                  </button>
                )}
              </div>

              <div className="rounded-xl border border-rose-400/30 bg-rose-400/10 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-rose-200 uppercase">Stolen</div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStolenQty((v) => Math.max(0, v - 1))}
                    aria-label="Decrease stolen quantity"
                    className="h-8 w-8 rounded-lg bg-slate-900 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                  >
                    <Minus size={13} />
                  </button>
                  <span className="font-mono font-bold text-lg text-white tabular-nums">{stolenQty}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = stolenQty + 1;
                      if (soldQty + next + damagedQty > totalSplitQty) {
                        setTotalSplitQty(soldQty + next + damagedQty);
                      }
                      setStolenQty(next);
                    }}
                    aria-label="Increase stolen quantity"
                    className="h-8 w-8 rounded-lg bg-slate-900 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                  >
                    <Plus size={13} />
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-amber-200 uppercase">Damaged</div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDamagedQty((v) => Math.max(0, v - 1))}
                    aria-label="Decrease damaged quantity"
                    className="h-8 w-8 rounded-lg bg-slate-900 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                  >
                    <Minus size={13} />
                  </button>
                  <span className="font-mono font-bold text-lg text-white tabular-nums">{damagedQty}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = damagedQty + 1;
                      if (soldQty + stolenQty + next > totalSplitQty) {
                        setTotalSplitQty(soldQty + stolenQty + next);
                      }
                      setDamagedQty(next);
                    }}
                    aria-label="Increase damaged quantity"
                    className="h-8 w-8 rounded-lg bg-slate-900 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                  >
                    <Plus size={13} />
                  </button>
                </div>
              </div>
            </div>

            {soldQty > 0 && (
              <div className="pt-2">
                <label htmlFor="split-sold-unit-price" className="block text-xs font-semibold text-slate-300 mb-1">
                  Sold Unit Price ($)
                </label>
                <input
                  id="split-sold-unit-price"
                  type="number"
                  step="0.01"
                  value={splitSoldUnitPrice}
                  onChange={(e) => setSplitSoldUnitPrice(e.target.value)}
                  className="w-40 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-lime-300 outline-none"
                />
              </div>
            )}

            {stolenQty > 0 && (
              <div className="pt-2 flex items-center gap-2 text-xs text-amber-200">
                <AlertTriangle size={14} className="shrink-0" />
                <span>Add police case # in the Item &amp; Photos tab if reporting theft.</span>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'listings' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-[#11182c] p-3.5">
            <div className="flex items-center gap-2">
              <Tag size={16} className="text-cyan-300" aria-hidden="true" />
              <span className="text-xs font-bold text-white">Direct Thermal QR Label</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <select
                aria-label="Label size preset"
                value={labelSize}
                onChange={(e) => setLabelSize(e.target.value as LabelSizePreset)}
                className="min-w-0 max-w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
              >
                {Object.values(LABEL_SIZE_PRESETS).map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={isPrintingLabel}
                onClick={handlePrintDirectQrLabel}
                className="px-3 py-2 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 text-cyan-300 border border-cyan-400/35 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isPrintingLabel ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                <span>Download QR Tag PDF</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer size={14} />
                <span>Print</span>
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-white">AI Marketplace Copywriter</h2>
                <p className="text-xs text-slate-400">
                  Generate tailored Facebook Marketplace and eBay descriptions using Gemini Flash.
                </p>
              </div>
              <button
                type="button"
                disabled={isGeneratingCopy}
                onClick={handleGenerateCopy}
                className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-400 to-lime-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isGeneratingCopy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                <span>Generate Copy</span>
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="item-fb-copy" className="text-xs font-semibold text-slate-300">
                  Facebook Marketplace Listing
                </label>
                {fbListing && (
                  <button
                    type="button"
                    onClick={() => void copyText(fbListing, 'fb')}
                    className="text-xs text-cyan-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'fb' ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedKey === 'fb' ? 'Copied' : 'Copy'}</span>
                  </button>
                )}
              </div>
              <textarea
                id="item-fb-copy"
                rows={4}
                value={fbListing}
                onChange={(e) => setFbListing(e.target.value)}
                placeholder="Click Generate Copy or write your Facebook Marketplace post..."
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="item-ebay-copy" className="text-xs font-semibold text-slate-300">
                  eBay Listing Description
                </label>
                {ebayListing && (
                  <button
                    type="button"
                    onClick={() => void copyText(ebayListing, 'ebay')}
                    className="text-xs text-cyan-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'ebay' ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedKey === 'ebay' ? 'Copied' : 'Copy'}</span>
                  </button>
                )}
              </div>
              <textarea
                id="item-ebay-copy"
                rows={4}
                value={ebayListing}
                onChange={(e) => setEbayListing(e.target.value)}
                placeholder="Click Generate Copy or write your eBay listing description..."
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
              />
            </div>
          </div>
        </div>
      )}
    </NeonDialog>
  );
}
