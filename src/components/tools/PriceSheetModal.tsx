import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileImage,
  FileText,
  Filter,
  Loader2,
  Share2,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import {
  exportOrSharePriceSheetPages,
  generateMarketplaceCaption,
  generatePriceSheetPdf,
  renderPriceSheetPages,
  sortPriceSheetItems,
  type PriceSheetOptions,
  type PriceSheetSortOrder,
  type RenderedPriceSheetPage,
} from '../../utils/priceSheetGenerator';
import { formatBoothOptionLabel, normalizeBoothNumber } from '../../utils/storeDirectory';

interface PriceSheetModalProps {
  isOpen: boolean;
  initialBoothFilter?: string;
  onClose: () => void;
}

type ScopeMode = 'all_active' | 'pallet' | 'booth' | 'fb_tagged';

export default function PriceSheetModal({
  isOpen,
  initialBoothFilter,
  onClose,
}: PriceSheetModalProps) {
  const { items, pallets, stores, settings } = useInventory();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [scopeMode, setScopeMode] = useState<ScopeMode>(
    initialBoothFilter && initialBoothFilter !== 'All' && initialBoothFilter !== 'Unassigned'
      ? 'booth'
      : 'all_active'
  );
  const [selectedPalletId, setSelectedPalletId] = useState<string>(pallets[0]?.id || '');
  const [selectedBoothKey, setSelectedBoothKey] = useState<string>(
    initialBoothFilter && initialBoothFilter !== 'All' && initialBoothFilter !== 'Unassigned'
      ? normalizeBoothNumber(initialBoothFilter)
      : settings.preferredBoothNumber || '713-CRA'
  );
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());

  const [businessName, setBusinessName] = useState<string>(
    settings.businessName || 'Neon Pallets'
  );
  const [sheetTitle, setSheetTitle] = useState<string>('Official Inventory Price List');
  const [locationLine, setLocationLine] = useState<string>(
    "Trader Buck's · Crawfordsville & Lafayette"
  );
  const [sortOrder, setSortOrder] = useState<PriceSheetSortOrder>('price_desc');
  const [pageCount, setPageCount] = useState<number>(1);
  const [phoneSafeBorder, setPhoneSafeBorder] = useState<boolean>(true);
  const [showMsrpComparison, setShowMsrpComparison] = useState<boolean>(true);
  const [showSkuTags, setShowSkuTags] = useState<boolean>(true);
  const [showConditionAndQty, setShowConditionAndQty] = useState<boolean>(true);
  const [captionStyle, setCaptionStyle] = useState<
    'booth_and_fb' | 'direct_pickup' | 'ebay_bundle'
  >('booth_and_fb');

  const [activePageIdx, setActivePageIdx] = useState<number>(0);
  const [showFilterList, setShowFilterList] = useState<boolean>(false);
  const [copiedCaption, setCopiedCaption] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [notice, setNotice] = useState<string>('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setBusinessName(settings.businessName || 'Neon Pallets');
    if (initialBoothFilter && initialBoothFilter !== 'All' && initialBoothFilter !== 'Unassigned') {
      setScopeMode('booth');
      setSelectedBoothKey(normalizeBoothNumber(initialBoothFilter));
    }
    setNotice('');
  }, [isOpen, initialBoothFilter, settings.businessName]);

  const activeItems = useMemo(
    () => items.filter((i) => i.status === 'Active'),
    [items]
  );

  const scopedItems = useMemo(() => {
    let list = activeItems;
    if (scopeMode === 'pallet' && selectedPalletId) {
      list = activeItems.filter((i) => i.palletId === selectedPalletId);
    } else if (scopeMode === 'booth' && selectedBoothKey) {
      list = activeItems.filter((i) => {
        const b = normalizeBoothNumber(
          i.boothNumber || pallets.find((p) => p.id === i.palletId)?.boothNumber
        );
        return b.toLowerCase() === selectedBoothKey.toLowerCase();
      });
    } else if (scopeMode === 'fb_tagged') {
      list = activeItems.filter((i) =>
        Boolean((i.facebookUrl || '').trim() || (i.facebookListing || '').trim())
      );
    }
    return sortPriceSheetItems(list, sortOrder);
  }, [activeItems, scopeMode, selectedPalletId, selectedBoothKey, pallets, sortOrder]);

  const includedItems = useMemo(
    () => scopedItems.filter((i) => !excludedIds.has(i.id)),
    [scopedItems, excludedIds]
  );

  const effectivePages = Math.max(1, Math.min(pageCount, Math.max(1, includedItems.length)));

  const sheetOptions: PriceSheetOptions = useMemo(
    () => ({
      businessName,
      sheetTitle,
      locationLine,
      layoutMode: effectivePages > 1 ? 'paged' : 'single',
      pageCount: effectivePages,
      phoneSafeBorder,
      sortOrder,
      showMsrpComparison,
      showSkuTags,
      showConditionAndQty,
    }),
    [
      businessName,
      sheetTitle,
      locationLine,
      effectivePages,
      phoneSafeBorder,
      sortOrder,
      showMsrpComparison,
      showSkuTags,
      showConditionAndQty,
    ]
  );

  const renderedPages: RenderedPriceSheetPage[] = useMemo(() => {
    if (!isOpen || includedItems.length === 0) return [];
    try {
      return renderPriceSheetPages(includedItems, sheetOptions);
    } catch {
      return [];
    }
  }, [isOpen, includedItems, sheetOptions]);

  useEffect(() => {
    if (activePageIdx >= renderedPages.length) setActivePageIdx(0);
  }, [renderedPages.length, activePageIdx]);

  const caption = useMemo(() => {
    if (includedItems.length === 0) return '';
    return generateMarketplaceCaption({
      items: includedItems,
      options: sheetOptions,
      pageCount: renderedPages.length || 1,
      style: captionStyle,
    });
  }, [includedItems, sheetOptions, renderedPages.length, captionStyle]);

  const handleExportPng = async () => {
    if (renderedPages.length === 0 || isExporting) return;
    setIsExporting(true);
    setNotice('');
    try {
      const outcome = await exportOrSharePriceSheetPages(
        renderedPages,
        sheetTitle || 'neon-pallets-price-sheet'
      );
      setNotice(
        outcome === 'shared_web'
          ? 'Shared price sheet image!'
          : `Downloaded ${renderedPages.length} PNG price sheet page(s).`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportPdf = async () => {
    if (includedItems.length === 0 || isExporting) return;
    setIsExporting(true);
    setNotice('');
    try {
      const { blob } = await generatePriceSheetPdf({
        items: includedItems,
        options: sheetOptions,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `neon-pallets-price-sheet-${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('Downloaded Price Sheet PDF.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyCaption = async () => {
    if (!caption) return;
    await navigator.clipboard.writeText(caption);
    setCopiedCaption(true);
    setTimeout(() => setCopiedCaption(false), 2000);
  };

  if (!isOpen) return null;

  const currentPage = renderedPages[activePageIdx] || renderedPages[0];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="price-sheet-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(100dvw-0.75rem,72rem)] max-h-[94dvh] rounded-2xl border border-cyan-500/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 h-full min-w-0">
        <header className="px-4 sm:px-6 py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-400/30 text-cyan-300 shrink-0">
              <FileImage className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id="price-sheet-modal-title" className="text-base sm:text-lg font-bold text-white truncate">
                Marketplace Photo Price Sheet Studio
              </h1>
              <p className="text-xs text-slate-400 truncate">
                Multi-page canvas PNG &amp; PDF price lists + shareable FB/eBay caption
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="touch-target p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            aria-label="Close Price Sheet Studio"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 min-w-0">
          {/* Controls */}
          <div className="lg:col-span-5 space-y-4 text-xs min-w-0">
            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="font-bold text-slate-200">1. Item Scope ({includedItems.length} included)</div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all_active', label: `All Active (${activeItems.length})` },
                    { id: 'pallet', label: 'By Pallet' },
                    { id: 'booth', label: 'By Booth' },
                    { id: 'fb_tagged', label: 'FB Tagged' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setScopeMode(s.id)}
                    className={`px-3 py-1.5 rounded-xl font-bold border cursor-pointer ${
                      scopeMode === s.id
                        ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {scopeMode === 'pallet' && (
                <select
                  value={selectedPalletId}
                  onChange={(e) => setSelectedPalletId(e.target.value)}
                  className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  {pallets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}

              {scopeMode === 'booth' && (
                <select
                  value={selectedBoothKey}
                  onChange={(e) => setSelectedBoothKey(e.target.value)}
                  className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                >
                  {stores.map((s) => (
                    <option key={s.boothNumber} value={s.boothNumber}>
                      {formatBoothOptionLabel(s)}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => setShowFilterList((v) => !v)}
                className="text-cyan-300 hover:underline font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Filter className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{showFilterList ? 'Hide item checklist' : 'Pick / omit items'}</span>
              </button>

              {showFilterList && (
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-xl">
                  {scopedItems.map((it) => (
                    <label
                      key={it.id}
                      className="flex items-center gap-2 p-2 hover:bg-slate-900 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={!excludedIds.has(it.id)}
                        onChange={() =>
                          setExcludedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(it.id)) next.delete(it.id);
                            else next.add(it.id);
                            return next;
                          })
                        }
                        className="accent-cyan-400"
                      />
                      <span className="truncate text-slate-200">{it.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="grid grid-cols-2 gap-2 min-w-0">
                <label className="text-slate-300 space-y-1 min-w-0">
                  <span>Business Name</span>
                  <input
                    type="text"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="w-full min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                  />
                </label>
                <label className="text-slate-300 space-y-1 min-w-0">
                  <span>Sort Order</span>
                  <select
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value as PriceSheetSortOrder)}
                    className="min-w-0 w-full max-w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                  >
                    <option value="price_desc">Price: High to Low</option>
                    <option value="price_asc">Price: Low to High</option>
                    <option value="name_asc">Name: A to Z</option>
                    <option value="sku_asc">SKU Order</option>
                  </select>
                </label>
              </div>
              <label className="block text-slate-300 space-y-1">
                <span>Sheet Headline</span>
                <input
                  type="text"
                  value={sheetTitle}
                  onChange={(e) => setSheetTitle(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                />
              </label>
              <label className="block text-slate-300 space-y-1">
                <span>Pickup / Booth Line</span>
                <input
                  type="text"
                  value={locationLine}
                  onChange={(e) => setLocationLine(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-slate-300 font-semibold">Pages:</span>
                {[1, 2, 3, 4].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setPageCount(n)}
                    className={`px-2.5 py-1 rounded-lg border font-bold cursor-pointer ${
                      effectivePages === n
                        ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                        : 'bg-slate-900 text-slate-300 border-slate-700'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-1.5 pt-1 text-slate-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showMsrpComparison}
                    onChange={(e) => setShowMsrpComparison(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Show MSRP &amp; % Off</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showSkuTags}
                    onChange={(e) => setShowSkuTags(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Show #SKU Tags</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showConditionAndQty}
                    onChange={(e) => setShowConditionAndQty(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Qty &amp; Condition</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={phoneSafeBorder}
                    onChange={(e) => setPhoneSafeBorder(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Phone Safe Border</span>
                </label>
              </div>
            </div>

            {/* Caption Generator */}
            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                <span className="font-bold text-slate-200">Shareable Marketplace Caption</span>
                <select
                  aria-label="Caption style"
                  value={captionStyle}
                  onChange={(e) =>
                    setCaptionStyle(
                      e.target.value as 'booth_and_fb' | 'direct_pickup' | 'ebay_bundle'
                    )
                  }
                  className="min-w-0 max-w-full px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-white"
                >
                  <option value="booth_and_fb">Booth &amp; FB</option>
                  <option value="direct_pickup">Direct Pickup</option>
                  <option value="ebay_bundle">eBay Bundle</option>
                </select>
              </div>
              <textarea
                rows={5}
                readOnly
                value={caption}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 p-2.5 text-[11px] text-slate-200"
              />
              <button
                type="button"
                disabled={!caption}
                onClick={handleCopyCaption}
                className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-200 font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedCaption ? (
                  <>
                    <Check className="w-4 h-4 text-lime-300" aria-hidden="true" />
                    <span>Copied Caption!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" aria-hidden="true" />
                    <span>Copy FB / eBay Caption</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Live Canvas Preview & Export */}
          <div className="lg:col-span-7 flex flex-col gap-3 min-w-0">
            <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 flex-1 flex flex-col items-center justify-center space-y-3">
              {renderedPages.length > 1 && (
                <div className="flex items-center gap-1.5">
                  {renderedPages.map((p, idx) => (
                    <button
                      key={p.pageNumber}
                      type="button"
                      onClick={() => setActivePageIdx(idx)}
                      className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                        idx === activePageIdx
                          ? 'bg-cyan-500 text-slate-950'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      Page {p.pageNumber}
                    </button>
                  ))}
                </div>
              )}

              {currentPage ? (
                <img
                  src={currentPage.dataUrl}
                  alt={`Price Sheet Page ${currentPage.pageNumber}`}
                  className="max-h-[55dvh] w-auto rounded-lg border border-slate-700 shadow-xl"
                />
              ) : (
                <p className="text-xs text-slate-500 py-12">
                  No Active items in selected scope to render.
                </p>
              )}

              {notice && <p className="text-xs text-lime-300">{notice}</p>}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={includedItems.length === 0 || isExporting}
                onClick={handleExportPdf}
                className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FileText className="w-4 h-4" aria-hidden="true" />
                <span>Download PDF</span>
              </button>
              <button
                type="button"
                disabled={renderedPages.length === 0 || isExporting}
                onClick={handleExportPng}
                className="px-4 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-40 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Share2 className="w-4 h-4" aria-hidden="true" />
                )}
                <span>Download / Share PNG ({renderedPages.length})</span>
              </button>
            </div>
          </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
