import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckSquare,
  Clock,
  Printer,
  RotateCcw,
  Search,
  Square,
  Store,
  Tag,
  TrendingDown,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import type { PalletItem } from '../../types';
import { getCostProfitFloor } from '../../utils/bulkPriceHelper';
import { getRenderableImageSrc, parseImageUrls } from '../../utils/imageUtils';
import NumericInput from '../layout/NumericInput';
import {
  formatBoothOptionLabel,
  isItemInBoothScope,
  normalizeBoothNumber,
} from '../../utils/storeDirectory';

interface MarkdownQueueModalProps {
  isOpen: boolean;
  defaultAgeDays?: number;
  initialBoothFilter?: string;
  onOpenPrintTags?: (itemIds: string[]) => void;
  onClose: () => void;
}

type MarkdownStrategy =
  | 'manual'
  | 'off_15'
  | 'off_25'
  | 'up_10'
  | 'msrp_60'
  | 'msrp_50'
  | 'custom_off'
  | 'custom_msrp';

export function getDaysInStock(item: PalletItem): number {
  const dateStr = item.dateAdded || item.dateUpdated;
  if (!dateStr) return 0;
  const parsed = new Date(dateStr).getTime();
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor((Date.now() - parsed) / (1000 * 60 * 60 * 24)));
}

export default function MarkdownQueueModal({
  isOpen,
  defaultAgeDays = 30,
  initialBoothFilter,
  onOpenPrintTags,
  onClose,
}: MarkdownQueueModalProps) {
  const { items, pallets, stores, upsertItems, createSnapshot } = useInventory();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [boothFilter, setBoothFilter] = useState<string>(initialBoothFilter || 'ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [minAgeDays, setMinAgeDays] = useState<number>(
    initialBoothFilter ? 0 : defaultAgeDays
  );
  const [strategy, setStrategy] = useState<MarkdownStrategy>(
    initialBoothFilter ? 'manual' : 'off_15'
  );
  const [customPercent, setCustomPercent] = useState<string>('20');
  const [respectCostFloor, setRespectCostFloor] = useState<boolean>(true);
  const [appendTagNote, setAppendTagNote] = useState<boolean>(true);
  const [priceOverrides, setPriceOverrides] = useState<Record<string, number>>({});
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isApplying, setIsApplying] = useState<boolean>(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  const activeItems = useMemo(
    () => items.filter((i) => i.status === 'Active'),
    [items]
  );

  const boothScopedItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeItems.filter((i) => {
      if (boothFilter === '__UNASSIGNED__') {
        if (normalizeBoothNumber(i.boothNumber)) return false;
      } else if (boothFilter !== 'ALL') {
        if (!isItemInBoothScope(i.boothNumber, boothFilter)) return false;
      }
      if (q) {
        const palName = pallets.find((p) => p.id === i.palletId)?.name || '';
        return (
          i.name.toLowerCase().includes(q) ||
          i.sku.toLowerCase().includes(q) ||
          palName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [activeItems, boothFilter, searchQuery, pallets]);

  const counts = useMemo(
    () => ({
      all: boothScopedItems.length,
      d14: boothScopedItems.filter((i) => getDaysInStock(i) >= 14).length,
      d30: boothScopedItems.filter((i) => getDaysInStock(i) >= 30).length,
      d60: boothScopedItems.filter((i) => getDaysInStock(i) >= 60).length,
    }),
    [boothScopedItems]
  );

  useEffect(() => {
    if (!isOpen) return;
    setPriceOverrides({});
    setSearchQuery('');
    if (initialBoothFilter) {
      setBoothFilter(initialBoothFilter);
      setMinAgeDays(0);
      setStrategy('manual');
      setAppendTagNote(false);
    } else {
      setBoothFilter('ALL');
      setStrategy('off_15');
      setAppendTagNote(true);
      if (defaultAgeDays >= 30 && counts.d30 === 0 && counts.d14 > 0) {
        setMinAgeDays(14);
      } else if (defaultAgeDays >= 14 && counts.d14 === 0 && counts.d30 === 0) {
        setMinAgeDays(0);
      } else {
        setMinAgeDays(defaultAgeDays);
      }
    }
  }, [isOpen, initialBoothFilter, defaultAgeDays]);

  const qualifyingItems = useMemo(() => {
    return boothScopedItems
      .filter((i) => getDaysInStock(i) >= minAgeDays)
      .sort((a, b) => getDaysInStock(b) - getDaysInStock(a));
  }, [boothScopedItems, minAgeDays]);

  useEffect(() => {
    setSelectedIds(qualifyingItems.map((i) => i.id));
  }, [qualifyingItems]);

  const computeProposedPrice = (item: PalletItem): number => {
    const cost = Number(item.costBasis) || 0;
    const profitFloor = getCostProfitFloor(cost);
    if (priceOverrides[item.id] !== undefined && Number.isFinite(priceOverrides[item.id])) {
      return Math.max(0, Math.round(priceOverrides[item.id] * 100) / 100);
    }

    const current = Number(item.resaleValue) || 0;
    const msrp = Number(item.msrp) || 0;
    const pct = Math.max(0, Math.min(100, parseFloat(customPercent) || 0));

    let next = current;
    if (strategy === 'manual') next = current;
    else if (strategy === 'off_15') next = current * 0.85;
    else if (strategy === 'off_25') next = current * 0.75;
    else if (strategy === 'up_10') next = current * 1.1;
    else if (strategy === 'msrp_60') next = msrp > 0 ? msrp * 0.6 : current * 0.75;
    else if (strategy === 'msrp_50') next = msrp > 0 ? msrp * 0.5 : current * 0.65;
    else if (strategy === 'custom_off') next = current * (1 - pct / 100);
    else if (strategy === 'custom_msrp') next = msrp > 0 ? msrp * (pct / 100) : current;

    if (respectCostFloor && strategy !== 'manual' && profitFloor > 0 && next < profitFloor) {
      next = profitFloor;
    }
    return Math.max(0, Math.round(next * 100) / 100);
  };

  const getNoteText = (): string => {
    const pct = Math.max(0, Math.min(100, parseFloat(customPercent) || 0));
    switch (strategy) {
      case 'manual':
        return 'Price Adjusted';
      case 'off_15':
        return 'Markdown -15%';
      case 'off_25':
        return 'Markdown -25%';
      case 'up_10':
        return 'Price +10%';
      case 'msrp_60':
        return '60% MSRP Clearance';
      case 'msrp_50':
        return '50% MSRP Clearance';
      case 'custom_off':
        return `Markdown -${pct}%`;
      case 'custom_msrp':
        return `${pct}% MSRP Special`;
    }
  };

  const selectedRows = useMemo(() => {
    return qualifyingItems
      .filter((i) => selectedIds.includes(i.id))
      .map((item) => {
        const proposed = computeProposedPrice(item);
        const cost = Number(item.costBasis) || 0;
        const floorPrice = getCostProfitFloor(cost);
        const isManualOverride =
          priceOverrides[item.id] !== undefined && Number.isFinite(priceOverrides[item.id]);
        return {
          item,
          qty: Math.max(1, Number(item.quantity) || 1),
          days: getDaysInStock(item),
          current: Number(item.resaleValue) || 0,
          proposed,
          cost,
          floorPrice,
          isManualOverride,
          belowFloor: floorPrice > 0 && proposed + 0.001 < floorPrice,
          belowCost: cost > 0 && proposed < cost,
        };
      });
  }, [qualifyingItems, selectedIds, strategy, customPercent, respectCostFloor, priceOverrides]);

  const summaryTotals = useMemo(() => {
    let currentTotal = 0;
    let proposedTotal = 0;
    let costTotal = 0;
    let changedCount = 0;
    for (const r of selectedRows) {
      currentTotal += r.current * r.qty;
      proposedTotal += r.proposed * r.qty;
      costTotal += r.cost * r.qty;
      if (Math.abs(r.proposed - r.current) >= 0.01) changedCount += 1;
    }
    return {
      currentTotal,
      proposedTotal,
      costTotal,
      estProfit: proposedTotal - costTotal,
      changedCount,
    };
  }, [selectedRows]);

  const handleApply = async (reprintTags: boolean) => {
    if (selectedRows.length === 0 || isApplying) return;
    const manualBelowFloor = selectedRows.filter((r) => r.isManualOverride && r.belowFloor);
    if (respectCostFloor && manualBelowFloor.length > 0) {
      const examples = manualBelowFloor
        .slice(0, 3)
        .map(
          (r) =>
            `• ${r.item.name}: $${r.proposed.toFixed(2)} (2× floor $${r.floorPrice.toFixed(2)})`
        )
        .join('\n');
      const extraLine =
        manualBelowFloor.length > 3 ? `\n…and ${manualBelowFloor.length - 3} more item(s).` : '';
      const confirmed = window.confirm(
        `${manualBelowFloor.length} manual price override(s) are below your 2× Cost (+100% profit) hard floor:\n\n${examples}${extraLine}\n\nClick OK to explicitly override the 2× floor and save these prices, or Cancel to adjust them.`
      );
      if (!confirmed) return;
    }
    setIsApplying(true);
    try {
      await createSnapshot(`Before Markdown (${selectedRows.length} items)`, false);
      const nowIso = new Date().toISOString();
      const note = appendTagNote ? getNoteText() : '';
      const updated = selectedRows.map((r) => ({
        ...r.item,
        resaleValue: r.proposed,
        fleaMarketNotes: note
          ? r.item.fleaMarketNotes
            ? `${r.item.fleaMarketNotes} · ${note}`
            : note
          : r.item.fleaMarketNotes,
        dateUpdated: nowIso,
      }));
      await upsertItems(updated);
      const ids = updated.map((u) => u.id);
      onClose();
      if (reprintTags && onOpenPrintTags) {
        onOpenPrintTags(ids);
      }
    } finally {
      setIsApplying(false);
    }
  };

  if (!isOpen) return null;

  const allSelected =
    qualifyingItems.length > 0 && qualifyingItems.every((i) => selectedIds.includes(i.id));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="markdown-queue-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(100dvw-0.75rem,68rem)] max-h-[94dvh] rounded-2xl border border-amber-400/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 h-full min-w-0">
        <header className="px-4 sm:px-6 py-3 sm:py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 shrink-0">
              <TrendingDown className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id="markdown-queue-modal-title" className="text-base sm:text-lg font-bold text-white truncate">
                Mass Price Editor &amp; Stale Markdown ({qualifyingItems.length})
              </h1>
              <p className="text-xs text-slate-400 truncate">
                Reprice active inventory by Store / Booth across all pallets · live Cost Basis vs Current vs New comparison
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="touch-target p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            aria-label="Close Markdown Queue"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        {/* Scrollable body (Controls + List scroll together on phones so nothing gets squeezed out) */}
        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain">
        {/* Controls */}
        <div className="p-3 sm:px-6 sm:py-4 bg-[#0f172a] border-b border-slate-800 space-y-2.5 text-xs min-w-0">
          {/* Store / Booth Filter across ALL pallets + Search */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 min-w-0">
            <label className="flex items-center gap-2 text-slate-300 min-w-0">
              <Store className="w-4 h-4 text-cyan-300 shrink-0" aria-hidden="true" />
              <select
                aria-label="Filter active stock by store or booth location"
                value={boothFilter}
                onChange={(e) => {
                  setBoothFilter(e.target.value);
                  setPriceOverrides({});
                }}
                className="flex-1 min-w-0 w-full max-w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-semibold"
              >
                <option value="ALL">All Store Locations &amp; Backstock</option>
                <option value="__UNASSIGNED__">Unassigned Backstock Only</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <div className="relative min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                aria-label="Filter items by SKU, name, or pallet"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by SKU, item name, or pallet..."
                className="w-full min-w-0 pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
              />
            </div>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Clock className="w-4 h-4 text-amber-300 mr-1" aria-hidden="true" />
              {[
                { days: 0, label: `All Active (${counts.all})` },
                { days: 14, label: `14d+ (${counts.d14})` },
                { days: 30, label: `30d+ (${counts.d30})` },
                { days: 60, label: `60d+ (${counts.d60})` },
              ].map((opt) => (
                <button
                  key={opt.days}
                  type="button"
                  onClick={() => setMinAgeDays(opt.days)}
                  className={`px-3 py-1.5 rounded-xl font-bold border cursor-pointer ${
                    minAgeDays === opt.days
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Tag className="w-4 h-4 text-lime-300 mr-1" aria-hidden="true" />
              {[
                { id: 'manual' as const, label: 'Manual / Custom' },
                { id: 'off_15' as const, label: '-15%' },
                { id: 'off_25' as const, label: '-25%' },
                { id: 'up_10' as const, label: '+10%' },
                { id: 'msrp_60' as const, label: '60% MSRP' },
                { id: 'msrp_50' as const, label: '50% MSRP' },
                { id: 'custom_off' as const, label: 'Custom % Off' },
                { id: 'custom_msrp' as const, label: 'Custom % MSRP' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setStrategy(opt.id);
                  }}
                  className={`px-2.5 py-1.5 rounded-xl font-bold border cursor-pointer ${
                    strategy === opt.id
                      ? 'bg-amber-400 text-slate-950 border-amber-300'
                      : 'bg-slate-900 border-slate-700 text-slate-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              {(strategy === 'custom_off' || strategy === 'custom_msrp') && (
                <input
                  type="number"
                  min={1}
                  max={95}
                  value={customPercent}
                  onChange={(e) => setCustomPercent(e.target.value)}
                  className="w-16 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white font-mono text-right"
                  aria-label="Custom markdown percentage"
                />
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={respectCostFloor}
                  onChange={(e) => setRespectCostFloor(e.target.checked)}
                  className="accent-lime-400 w-4 h-4"
                />
                <span>Hard floor: 2× cost (+100% profit minimum)</span>
              </label>
              <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={appendTagNote}
                  onChange={(e) => setAppendTagNote(e.target.checked)}
                  className="accent-cyan-400 w-4 h-4"
                />
                <span>Append tag note ({getNoteText()})</span>
              </label>
              {Object.keys(priceOverrides).length > 0 && (
                <button
                  type="button"
                  onClick={() => setPriceOverrides({})}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-400/15 border border-violet-400/40 text-violet-200 font-mono text-[11px] hover:text-white cursor-pointer"
                  title="Reset all manual price overrides back to the selected rule"
                >
                  <span>{Object.keys(priceOverrides).length} manual</span>
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            {qualifyingItems.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(allSelected ? [] : qualifyingItems.map((i) => i.id))
                }
                className="font-bold text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {allSelected ? (
                  <CheckSquare className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Square className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{allSelected ? 'Deselect All' : 'Select All'}</span>
              </button>
            )}
          </div>
        </div>

        {/* List */}
        <div className="p-3 sm:px-6 sm:py-4 space-y-2 min-w-0">
          {qualifyingItems.map((item) => {
            const checked = selectedIds.includes(item.id);
            const days = getDaysInStock(item);
            const cost = Number(item.costBasis) || 0;
            const floorPrice = getCostProfitFloor(cost);
            const current = Number(item.resaleValue) || 0;
            const hasManualOverride =
              priceOverrides[item.id] !== undefined && Number.isFinite(priceOverrides[item.id]);
            const proposed = computeProposedPrice(item);
            const delta = Number((proposed - current).toFixed(2));
            const margin = proposed - cost;
            const belowCost = cost > 0 && proposed < cost;
            const belowFloor = floorPrice > 0 && proposed + 0.001 < floorPrice;
            const pal = pallets.find((p) => p.id === item.palletId);
            const imgSrc = getRenderableImageSrc(parseImageUrls(item.imageUrl)[0]);
            const boothNorm = normalizeBoothNumber(item.boothNumber);

            return (
              <div
                key={item.id}
                className={`p-3 rounded-xl border flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs ${
                  checked
                    ? 'bg-amber-500/10 border-amber-400/40'
                    : 'bg-[#11182c] border-slate-800 opacity-70'
                }`}
              >
                <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setSelectedIds((prev) =>
                        prev.includes(item.id)
                          ? prev.filter((id) => id !== item.id)
                          : [...prev, item.id]
                      )
                    }
                    className="accent-amber-400 w-4 h-4 shrink-0"
                  />
                  {imgSrc && (
                    <img
                      src={imgSrc}
                      alt={item.name}
                      className="w-10 h-10 rounded-lg object-cover shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-cyan-300 font-bold">{item.sku}</span>
                      <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-200 font-mono text-[10px]">
                        {boothNorm || 'Backstock'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 text-[10px] font-bold">
                        {days}d
                      </span>
                      {pal && <span className="text-slate-400 truncate">{pal.name}</span>}
                    </div>
                    <div className="font-semibold text-white truncate">{item.name}</div>
                  </div>
                </label>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0 font-mono pl-7 lg:pl-0">
                  <span className="text-cyan-300" title="MSRP-weighted Cost Basis paid per unit">
                    COGS ${cost.toFixed(2)}
                  </span>
                  <span className="text-slate-400" title="Currently listed asking price">
                    Now{' '}
                    <span className={Math.abs(delta) >= 0.01 ? 'line-through text-slate-500' : 'text-slate-200'}>
                      ${current.toFixed(2)}
                    </span>
                  </span>
                  <label className="inline-flex items-center gap-1 text-lime-300 font-bold">
                    <span className="text-[10px] uppercase text-slate-400">New $</span>
                    <NumericInput
                      min={0}
                      blurOnEnter
                      aria-label={`New asking price for ${item.name}`}
                      value={proposed}
                      onValueChange={(val) => {
                        setPriceOverrides((prev) => ({ ...prev, [item.id]: val }));
                        setSelectedIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
                      }}
                      onEmptyBlur={() => {
                        setPriceOverrides((prev) => {
                          if (prev[item.id] === undefined) return prev;
                          const next = { ...prev };
                          delete next[item.id];
                          return next;
                        });
                      }}
                      className={`w-24 sm:w-20 px-2 py-1 rounded-lg bg-slate-900 border font-bold text-right outline-none focus:border-cyan-400 ${
                        hasManualOverride && belowFloor
                          ? 'border-amber-400/80 ring-1 ring-amber-400/35 text-amber-200'
                          : hasManualOverride
                            ? 'border-violet-400/80 ring-1 ring-violet-400/35 text-violet-200'
                            : 'border-slate-700 text-lime-300'
                      }`}
                    />
                  </label>
                  {hasManualOverride && (
                    <button
                      type="button"
                      onClick={() => {
                        setPriceOverrides((prev) => {
                          const next = { ...prev };
                          delete next[item.id];
                          return next;
                        });
                      }}
                      aria-label={`Reset manual price for ${item.name}`}
                      title="Manual override active — click to reset back to markdown rule"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/40 text-violet-200 text-[10px] font-bold cursor-pointer"
                    >
                      <span>Manual</span>
                      <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                    </button>
                  )}
                  {hasManualOverride && belowFloor && floorPrice > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-200 text-[10px] font-bold"
                        title={`Below 2× cost floor ($${floorPrice.toFixed(2)})`}
                      >
                        Below 2× (${floorPrice.toFixed(2)})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setPriceOverrides((prev) => ({ ...prev, [item.id]: floorPrice }));
                        }}
                        className="px-1.5 py-0.5 rounded bg-cyan-400/20 hover:bg-cyan-400/30 border border-cyan-400/40 text-cyan-200 text-[10px] font-bold cursor-pointer"
                      >
                        Use 2×
                      </button>
                    </span>
                  )}
                  {Math.abs(delta) >= 0.01 && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        delta < 0
                          ? 'bg-amber-400/20 text-amber-300'
                          : 'bg-lime-400/20 text-lime-300'
                      }`}
                    >
                      {delta > 0 ? '+' : ''}
                      ${delta.toFixed(2)}
                    </span>
                  )}
                  {belowCost ? (
                    <span className="text-rose-400 font-bold inline-flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      -${Math.abs(margin).toFixed(2)}
                    </span>
                  ) : (
                    <span className="text-emerald-300 font-bold" title="Estimated profit above Cost Basis">
                      +${margin.toFixed(2)}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {qualifyingItems.length === 0 && (
            <p className="text-xs text-slate-500 text-center py-10">
              No active items match this store location and age filter.
            </p>
          )}
        </div>
        </div>

        {/* Footer */}
        <footer className="px-4 sm:px-6 py-3 sm:py-4 bg-[#11182c] border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0">
          <div className="text-xs text-slate-300 space-y-0.5">
            <div>
              Selected: <strong className="text-white">{selectedRows.length}</strong> listing(s)
              {summaryTotals.changedCount > 0 && (
                <span className="text-amber-300 font-mono">
                  {' '}
                  · {summaryTotals.changedCount} price change(s)
                </span>
              )}
            </div>
            <div className="text-[11px] font-mono text-slate-400">
              Listed ${summaryTotals.currentTotal.toFixed(2)} →{' '}
              <span className="text-lime-300 font-bold">${summaryTotals.proposedTotal.toFixed(2)}</span>
              {' · '}COGS ${summaryTotals.costTotal.toFixed(2)}
              {' · '}Est. Profit{' '}
              <span className={summaryTotals.estProfit >= 0 ? 'text-emerald-300' : 'text-rose-400'}>
                {summaryTotals.estProfit >= 0 ? '+' : '-'}${Math.abs(summaryTotals.estProfit).toFixed(2)}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedRows.length === 0 || isApplying}
              onClick={() => void handleApply(false)}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-4 h-4" aria-hidden="true" />
              <span>Apply Prices</span>
            </button>
            <button
              type="button"
              disabled={selectedRows.length === 0 || isApplying}
              onClick={() => void handleApply(true)}
              className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-40 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              <span>Apply &amp; Re-Print Tags ({selectedRows.length})</span>
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
