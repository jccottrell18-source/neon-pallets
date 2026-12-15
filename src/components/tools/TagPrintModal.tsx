import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckSquare,
  Download,
  Layers,
  Loader2,
  Minus,
  Plus,
  Printer,
  Search,
  Square,
  Store,
  Tag,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import type { PalletItem } from '../../types';
import { extractItemBrand, isItemDamaged, UNBRANDED_LABEL } from '../../utils/brandHelper';
import {
  buildAuditQrPayload,
  downloadLabelsPdf,
  formatTagBoothBanner,
  LABEL_SIZE_PRESETS,
  type LabelSizePreset,
  type PdfLabelEntry,
} from '../../utils/labelPdfExporter';
import {
  isItemInBoothScope,
  normalizeBoothNumber,
  parseBoothKey,
} from '../../utils/storeDirectory';

interface TagPrintModalProps {
  isOpen: boolean;
  initialFilter?: 'active' | 'unprinted' | 'recent' | 'all';
  initialSelectedIds?: string[];
  onClose: () => void;
}

export default function TagPrintModal({
  isOpen,
  initialFilter = 'active',
  initialSelectedIds,
  onClose,
}: TagPrintModalProps) {
  const { items, pallets, stores, settings, updateSettings, upsertItems } = useInventory();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [labelSize, setLabelSize] = useState<LabelSizePreset>(
    settings.preferredLabelSize || '3x2'
  );
  const [printMode, setPrintMode] = useState<'thermal_roll' | 'letter_sheet'>(
    settings.preferredTagPrintMode || 'thermal_roll'
  );
  const [quickFilter, setQuickFilter] = useState<'active' | 'unprinted' | 'recent' | 'all'>(
    initialFilter
  );
  const [palletFilter, setPalletFilter] = useState<string>('ALL');
  const [boothFilter, setBoothFilter] = useState<string>('ALL');
  const [selectedBrand, setSelectedBrand] = useState<string>('ALL');
  const [excludeDamaged, setExcludeDamaged] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [universalBoothNumber, setUniversalBoothNumber] = useState<string>(
    () => parseBoothKey(settings.preferredBoothNumber || '713').numericBooth || '713'
  );
  const [includeLocationOnTag, setIncludeLocationOnTag] = useState<boolean>(false);
  const [expandMultiQty, setExpandMultiQty] = useState<boolean>(true);
  const [includeBrandDividers, setIncludeBrandDividers] = useState<boolean>(false);
  const [prefixSku, setPrefixSku] = useState<boolean>(false);
  const [copyOverrides, setCopyOverrides] = useState<Record<string, number>>({});
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewQrUrl, setPreviewQrUrl] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [notice, setNotice] = useState<string>('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setQuickFilter(initialFilter);
    setNotice('');
    if (initialSelectedIds && initialSelectedIds.length > 0) {
      setSelectedIds(initialSelectedIds);
      setQuickFilter('all');
    } else if (initialFilter === 'unprinted') {
      const unprinted = items
        .filter((i) => i.status === 'Active' && !i.tagPrintedAt && !isItemDamaged(i))
        .map((i) => i.id);
      setSelectedIds(unprinted);
    } else {
      setSelectedIds(
        items
          .filter((i) => i.status === 'Active' && !isItemDamaged(i))
          .slice(0, 25)
          .map((i) => i.id)
      );
    }
  }, [isOpen, initialFilter, initialSelectedIds]);

  const isRecent = (it: PalletItem) => {
    const ts = Date.parse(it.dateUpdated || it.dateAdded || '');
    return Number.isFinite(ts) && Date.now() - ts <= 48 * 60 * 60 * 1000;
  };

  const unprintedCount = useMemo(
    () => items.filter((i) => i.status === 'Active' && !i.tagPrintedAt && !isItemDamaged(i)).length,
    [items]
  );

  const availableBrands = useMemo(() => {
    const set = new Set<string>();
    items.forEach((it) => {
      if (it.status === 'Active') set.add(extractItemBrand(it));
    });
    return Array.from(set).sort((a, b) =>
      a === UNBRANDED_LABEL ? 1 : b === UNBRANDED_LABEL ? -1 : a.localeCompare(b)
    );
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items
      .filter((it) => {
        if (excludeDamaged && isItemDamaged(it)) return false;
        if (palletFilter !== 'ALL' && it.palletId !== palletFilter) return false;
        if (boothFilter === '__UNASSIGNED__') {
          if (normalizeBoothNumber(it.boothNumber)) return false;
        } else if (boothFilter !== 'ALL') {
          if (!isItemInBoothScope(it.boothNumber, boothFilter)) return false;
        }
        if (quickFilter === 'active' && it.status !== 'Active') return false;
        if (quickFilter === 'unprinted' && (it.status !== 'Active' || Boolean(it.tagPrintedAt)))
          return false;
        if (quickFilter === 'recent' && (it.status !== 'Active' || !isRecent(it))) return false;
        if (selectedBrand !== 'ALL' && extractItemBrand(it) !== selectedBrand) return false;
        if (q) {
          return (
            it.name.toLowerCase().includes(q) ||
            it.sku.toLowerCase().includes(q) ||
            (it.boothNumber || '').toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => extractItemBrand(a).localeCompare(extractItemBrand(b)));
  }, [items, excludeDamaged, palletFilter, boothFilter, quickFilter, selectedBrand, searchQuery]);

  const getCopies = (it: PalletItem) => {
    if (copyOverrides[it.id] !== undefined) return Math.max(1, copyOverrides[it.id]);
    return expandMultiQty ? Math.max(1, Number(it.quantity) || 1) : 1;
  };

  const queuedItems = useMemo(() => {
    const idSet = new Set(selectedIds);
    return items
      .filter((i) => idSet.has(i.id))
      .sort((a, b) => extractItemBrand(a).localeCompare(extractItemBrand(b)));
  }, [items, selectedIds]);

  const totalStickers = useMemo(
    () => queuedItems.reduce((s, it) => s + getCopies(it), 0),
    [queuedItems, copyOverrides, expandMultiQty]
  );

  const filteredIdSet = useMemo(() => new Set(filteredItems.map((i) => i.id)), [filteredItems]);
  const previewItem =
    queuedItems.find((i) => filteredIdSet.has(i.id)) ||
    filteredItems[0] ||
    queuedItems[0] ||
    null;
  const previewCopies = previewItem ? getCopies(previewItem) : 1;

  useEffect(() => {
    if (!isOpen || !previewItem) {
      setPreviewQrUrl('');
      return;
    }
    const payload = buildAuditQrPayload(
      previewItem.sku,
      previewItem.id,
      previewCopies > 1 ? 1 : undefined
    );
    QRCode.toDataURL(payload, { width: 180, margin: 1, errorCorrectionLevel: 'M' })
      .then(setPreviewQrUrl)
      .catch(() => setPreviewQrUrl(''));
  }, [isOpen, previewItem?.id, previewItem?.sku, previewCopies]);

  const buildPdfEntries = (): PdfLabelEntry[] => {
    const entries: PdfLabelEntry[] = [];
    let lastBrand = '';

    for (const item of queuedItems) {
      const brand = extractItemBrand(item);
      if (includeBrandDividers && brand !== lastBrand) {
        entries.push({
          kind: 'divider',
          dividerBrand: brand,
          dividerSummary: `Brand Section · ${brand}`,
        });
        lastBrand = brand;
      }

      const copies = getCopies(item);
      const baseDesc = (item.name || item.description || 'Item').trim();
      const descToDisplay =
        prefixSku && item.sku && !baseDesc.toLowerCase().includes(item.sku.toLowerCase())
          ? `[${item.sku}] ${baseDesc}`
          : baseDesc;

      for (let u = 1; u <= copies; u++) {
        entries.push({
          kind: 'label',
          itemId: item.id,
          unitNumber: copies > 1 ? u : undefined,
          brand,
          boothText: formatTagBoothBanner({
            itemBooth: item.boothNumber,
            fallbackBooth: universalBoothNumber,
            includeLocationCode: includeLocationOnTag,
          }),
          tagIndex: copies > 1 ? `${u} of ${copies}` : brand,
          descToDisplay,
          fleaMarketNotes: item.fleaMarketNotes,
          msrp: item.msrp,
          resaleValue: item.resaleValue,
          sku: copies > 1 ? `${item.sku}-U${u}` : item.sku,
        });
      }
    }

    return entries;
  };

  const markPrintedItems = async () => {
    const nowIso = new Date().toISOString();
    const updated = queuedItems.map((it) => ({
      ...it,
      tagPrintedAt: nowIso,
    }));
    if (updated.length > 0) {
      await upsertItems(updated);
    }
  };

  const handleDownloadPdf = async () => {
    if (queuedItems.length === 0 || isGenerating) return;
    setIsGenerating(true);
    setNotice('');
    try {
      const entries = buildPdfEntries();
      await downloadLabelsPdf({
        entries,
        mode: printMode,
        preset: labelSize,
        fileName: `neon-pallets-tags-${labelSize}-${printMode}-${new Date().toISOString().slice(0, 10)}.pdf`,
      });
      await markPrintedItems();
      setNotice(`Generated PDF (${entries.length} pages/labels) & marked items printed.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'PDF generation failed.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleBrowserPrint = async () => {
    if (queuedItems.length === 0 || isGenerating) return;
    setIsGenerating(true);
    setNotice('');
    try {
      const entries = buildPdfEntries();
      const withQr = await Promise.all(
        entries.map(async (e) => {
          if (e.kind === 'divider') return e;
          const payload = buildAuditQrPayload(e.sku || 'ITEM', e.itemId, e.unitNumber);
          const qr = await QRCode.toDataURL(payload, { width: 160, margin: 1 });
          return { ...e, qrCodeUrl: qr };
        })
      );

      const preset = LABEL_SIZE_PRESETS[labelSize];
      const w = window.open('', '_blank', 'width=820,height=700');
      if (!w) {
        setNotice('Popup blocked — use "Download Exact PDF" or allow popups for browser print.');
        return;
      }

      const escapeHtml = (s: string): string =>
        String(s ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');

      const cardsHtml = withQr
        .map((e) => {
          if (e.kind === 'divider') {
            return `<div class="lbl"><strong>BRAND: ${escapeHtml(e.dividerBrand || '')}</strong></div>`;
          }
          return `
            <div class="lbl">
              <div class="hdr"><span>${escapeHtml(e.boothText || '')}</span><span>${escapeHtml(e.tagIndex || e.sku || '')}</span></div>
              <div class="desc">${escapeHtml(e.descToDisplay || '')}</div>
              <div class="bot">
                <div><div class="lbl-p">SALE PRICE</div><div class="price">$${escapeHtml(Number(e.resaleValue || 0).toFixed(2))}</div></div>
                <div class="qr"><img src="${escapeHtml(e.qrCodeUrl || '')}" width="54" height="54"/><div>${escapeHtml(e.sku || '')}</div></div>
              </div>
            </div>`;
        })
        .join('');

      w.document.write(`<!doctype html><html><head><title>Neon Pallets Tags</title><style>
        @page{size:${printMode === 'letter_sheet' ? 'letter' : `${preset.widthIn}in ${preset.heightIn}in`};margin:0.1in;}
        body{font-family:sans-serif;margin:0;padding:8px;display:flex;flex-wrap:wrap;gap:6px;}
        .lbl{width:${preset.widthIn}in;height:${preset.heightIn - 0.04}in;border:2px solid #000;padding:4px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;page-break-inside:avoid;}
        .hdr{background:#000;color:#fff;font-weight:900;font-size:11px;padding:2px 5px;display:flex;justify-content:space-between;}
        .desc{font-weight:800;font-size:11px;text-transform:uppercase;overflow:hidden;flex:1;margin:3px 0;}
        .bot{display:flex;justify-content:space-between;align-items:flex-end;border-top:1.5px solid #000;padding-top:2px;}
        .lbl-p{font-size:7px;font-weight:900;}.price{font-size:20px;font-weight:900;font-family:monospace;}
        .qr{text-align:center;font-size:7px;font-family:monospace;font-weight:900;}
      </style></head><body>${cardsHtml}<script>window.onload=function(){window.print();}</script></body></html>`);
      w.document.close();
      await markPrintedItems();
      setNotice(`Opened print view for ${withQr.length} label(s) & marked items printed.`);
    } finally {
      setIsGenerating(false);
    }
  };

  if (!isOpen) return null;

  const allFilteredSelected =
    filteredItems.length > 0 && filteredItems.every((i) => selectedIds.includes(i.id));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="tag-print-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(100dvw-0.75rem,72rem)] max-h-[94dvh] rounded-2xl border border-cyan-500/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 h-full min-w-0">
        <header className="px-4 sm:px-6 py-3 sm:py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 shrink-0">
              <Tag className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id="tag-print-modal-title" className="text-base sm:text-lg font-bold text-white truncate">
                QR Price &amp; Audit Tag Generator
              </h1>
              <p className="text-xs text-slate-400 truncate">
                Offline QR payload `ID|SKU|U` · Thermal Roll &amp; US Letter Sheet · Needs QR Queue
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="touch-target p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            aria-label="Close Tag Generator"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 min-w-0">
          {/* Left: Configuration & Selection */}
          <div className="lg:col-span-7 space-y-4 min-w-0">
            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-300">Label Size Preset:</span>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(LABEL_SIZE_PRESETS) as LabelSizePreset[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setLabelSize(key);
                        void updateSettings({ preferredLabelSize: key });
                      }}
                      className={`px-2.5 py-1.5 rounded-lg font-mono font-bold border cursor-pointer ${
                        labelSize === key
                          ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                          : 'bg-slate-900 text-slate-300 border-slate-700'
                      }`}
                    >
                      {LABEL_SIZE_PRESETS[key].badge}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-300">Print Sheet Mode:</span>
                <div className="flex gap-1.5">
                  {(
                    [
                      { id: 'thermal_roll', label: 'Thermal Roll (Exact Size)' },
                      { id: 'letter_sheet', label: 'US Letter 3×7 Sheet' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setPrintMode(m.id);
                        void updateSettings({ preferredTagPrintMode: m.id });
                      }}
                      className={`px-2.5 py-1.5 rounded-lg font-bold border cursor-pointer ${
                        printMode === m.id
                          ? 'bg-amber-400 text-slate-950 border-amber-300'
                          : 'bg-slate-900 text-slate-300 border-slate-700'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-800 min-w-0">
                <div className="flex items-center gap-2 text-slate-300 min-w-0">
                  <Store className="w-4 h-4 text-cyan-300 shrink-0" aria-hidden="true" />
                  <label htmlFor="tag-universal-booth" className="text-[11px] font-semibold shrink-0">
                    Tag Booth #:
                  </label>
                  <input
                    id="tag-universal-booth"
                    aria-label="Universal Tag Booth Number"
                    type="text"
                    value={universalBoothNumber}
                    onChange={(e) => setUniversalBoothNumber(e.target.value)}
                    placeholder="713"
                    className="w-20 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 font-mono text-white text-xs"
                  />
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer truncate">
                    <input
                      type="checkbox"
                      checked={includeLocationOnTag}
                      onChange={(e) => setIncludeLocationOnTag(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span className="truncate">Show Location (CRA/LAF)</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={expandMultiQty}
                      onChange={(e) => {
                        setExpandMultiQty(e.target.checked);
                        setCopyOverrides({});
                      }}
                      className="accent-cyan-400"
                    />
                    <span>Expand Multi-Qty (-U1/-U2)</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeBrandDividers}
                      onChange={(e) => setIncludeBrandDividers(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>Brand Dividers</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prefixSku}
                      onChange={(e) => setPrefixSku(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>Prefix SKU</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Quick Filters */}
            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'active', label: 'Active Stock' },
                    { id: 'unprinted', label: `Needs QR (${unprintedCount})` },
                    { id: 'recent', label: 'Recent (48h)' },
                    { id: 'all', label: 'All Items' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setQuickFilter(f.id)}
                    className={`px-3 py-1.5 rounded-xl font-bold border cursor-pointer ${
                      quickFilter === f.id
                        ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                        : 'bg-slate-900 border-slate-800 text-slate-400'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={excludeDamaged}
                    onChange={(e) => setExcludeDamaged(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Hide Damaged</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 min-w-0">
                <div className="relative min-w-0">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search SKU or name..."
                    className="w-full min-w-0 pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
                <select
                  aria-label="Filter by booth"
                  value={boothFilter}
                  onChange={(e) => setBoothFilter(e.target.value)}
                  className="min-w-0 w-full max-w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="ALL">All Booths &amp; Backstock</option>
                  <option value="__UNASSIGNED__">Unassigned Backstock</option>
                  {stores.map((s) => (
                    <option key={s.boothNumber} value={s.boothNumber}>
                      {s.boothNumber} — {s.storeName}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by pallet"
                  value={palletFilter}
                  onChange={(e) => setPalletFilter(e.target.value)}
                  className="min-w-0 w-full max-w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="ALL">All Pallets</option>
                  {pallets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by brand"
                  value={selectedBrand}
                  onChange={(e) => setSelectedBrand(e.target.value)}
                  className="min-w-0 w-full max-w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="ALL">All Brands</option>
                  {availableBrands.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      allFilteredSelected
                        ? selectedIds.filter((id) => !filteredItems.some((i) => i.id === id))
                        : Array.from(new Set([...selectedIds, ...filteredItems.map((i) => i.id)]))
                    )
                  }
                  className="font-bold text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {allFilteredSelected ? (
                    <CheckSquare className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Square className="w-4 h-4" aria-hidden="true" />
                  )}
                  <span>
                    {allFilteredSelected ? 'Deselect Visible' : 'Select All Visible'} (
                    {filteredItems.length})
                  </span>
                </button>
                <span className="text-slate-400 font-mono">
                  Queued: {queuedItems.length} items ({totalStickers} stickers)
                </span>
              </div>

              <div className="max-h-64 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-xl">
                {filteredItems.slice(0, 120).map((it) => {
                  const checked = selectedIds.includes(it.id);
                  const copies = getCopies(it);
                  const brand = extractItemBrand(it);
                  return (
                    <div
                      key={it.id}
                      className="p-2.5 flex items-center justify-between gap-2 hover:bg-slate-900/60"
                    >
                      <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              prev.includes(it.id)
                                ? prev.filter((id) => id !== it.id)
                                : [...prev, it.id]
                            )
                          }
                          className="accent-cyan-400 w-4 h-4 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[11px] text-cyan-300 font-bold">
                              {it.sku}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                              {brand}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                                normalizeBoothNumber(it.boothNumber)
                                  ? 'bg-cyan-500/15 text-cyan-300'
                                  : 'bg-slate-800/90 text-slate-400'
                              }`}
                            >
                              {normalizeBoothNumber(it.boothNumber) || 'Backstock'}
                            </span>
                            {!it.tagPrintedAt && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                                Needs QR
                              </span>
                            )}
                          </div>
                          <div className="text-white truncate">{it.name}</div>
                        </div>
                      </label>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setCopyOverrides((prev) => ({
                              ...prev,
                              [it.id]: Math.max(1, copies - 1),
                            }))
                          }
                          className="p-1 rounded bg-slate-800 text-slate-300 cursor-pointer"
                          aria-label="Decrease label copies"
                        >
                          <Minus className="w-3 h-3" aria-hidden="true" />
                        </button>
                        <span className="font-mono font-bold w-6 text-center">{copies}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setCopyOverrides((prev) => ({
                              ...prev,
                              [it.id]: Math.min(99, copies + 1),
                            }))
                          }
                          className="p-1 rounded bg-slate-800 text-slate-300 cursor-pointer"
                          aria-label="Increase label copies"
                        >
                          <Plus className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: Live Label Preview & Actions */}
          <div className="lg:col-span-5 flex flex-col justify-between gap-4 min-w-0">
            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 flex-1 flex flex-col items-center justify-center space-y-3">
              <div className="text-xs font-mono text-slate-400 uppercase">
                Live Cashier-First Tag Preview ({LABEL_SIZE_PRESETS[labelSize].badge})
              </div>

              {previewItem ? (
                <div className="w-full max-w-[336px] bg-white text-black border-2 border-black p-2.5 shadow-xl space-y-1.5">
                  <div className="bg-black text-white px-2 py-1 text-xs font-black flex justify-between items-center gap-1 min-w-0">
                    <span className="truncate min-w-0">
                      {formatTagBoothBanner({
                        itemBooth: previewItem.boothNumber,
                        fallbackBooth: universalBoothNumber,
                        includeLocationCode: includeLocationOnTag,
                      })}
                    </span>
                    <span className="bg-white text-black px-1.5 py-0.5 text-[10px] font-mono shrink-0">
                      {previewCopies > 1
                        ? `1 of ${previewCopies}`
                        : extractItemBrand(previewItem)}
                    </span>
                  </div>
                  <div className="border border-black p-1.5 min-h-[56px] flex flex-col justify-center">
                    <div className="text-[9px] font-mono text-slate-600 uppercase">
                      {extractItemBrand(previewItem)} · ITEM
                    </div>
                    <div className="text-xs font-black uppercase leading-tight line-clamp-2">
                      {previewItem.name}
                    </div>
                  </div>
                  <div className="flex items-stretch gap-1.5">
                    <div className="flex-1 border-2 border-black px-2 py-1 flex flex-col justify-center">
                      <div className="flex justify-between text-[9px] font-bold">
                        <span>SALE PRICE</span>
                        {previewItem.msrp > previewItem.resaleValue && (
                          <span className="line-through text-slate-500">
                            MSRP ${Number(previewItem.msrp).toFixed(0)}
                          </span>
                        )}
                      </div>
                      <div className="text-xl font-black font-mono">
                        ${Number(previewItem.resaleValue || 0).toFixed(2)}
                      </div>
                    </div>
                    <div className="border border-black p-1 flex flex-col items-center justify-center">
                      {previewQrUrl ? (
                        <img src={previewQrUrl} alt="Preview QR" className="w-12 h-12" />
                      ) : (
                        <div className="w-12 h-12 bg-slate-200" />
                      )}
                      <span className="text-[8px] font-mono font-bold">
                        {previewCopies > 1 ? `${previewItem.sku}-U1` : previewItem.sku}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500 py-10">Select items to preview tags.</p>
              )}

              {notice && (
                <p className="text-xs text-lime-300 text-center">{notice}</p>
              )}
            </div>

            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-cyan-300" aria-hidden="true" />
                  <span>Total Labels to Generate:</span>
                </span>
                <strong className="font-mono text-white">{totalStickers}</strong>
              </div>

              <button
                type="button"
                disabled={queuedItems.length === 0 || isGenerating}
                onClick={handleDownloadPdf}
                className="w-full py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-40 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {isGenerating ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                <span>Download {LABEL_SIZE_PRESETS[labelSize].badge} PDF ({totalStickers})</span>
              </button>

              <button
                type="button"
                disabled={queuedItems.length === 0 || isGenerating}
                onClick={handleBrowserPrint}
                className="w-full py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Printer className="w-4 h-4" aria-hidden="true" />
                <span>Browser Print Sheet</span>
              </button>
            </div>
          </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
