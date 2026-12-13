import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckSquare,
  Clock,
  Printer,
  Square,
  Tag,
  TrendingDown,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import type { PalletItem } from '../../types';
import { getRenderableImageSrc, parseImageUrls } from '../../utils/imageUtils';

interface MarkdownQueueModalProps {
  isOpen: boolean;
  defaultAgeDays?: number;
  onOpenPrintTags?: (itemIds: string[]) => void;
  onClose: () => void;
}

type MarkdownStrategy =
  | 'off_15'
  | 'off_25'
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
  onOpenPrintTags,
  onClose,
}: MarkdownQueueModalProps) {
  const { items, pallets, upsertItems, createSnapshot } = useInventory();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [minAgeDays, setMinAgeDays] = useState<number>(defaultAgeDays);
  const [strategy, setStrategy] = useState<MarkdownStrategy>('off_15');
  const [customPercent, setCustomPercent] = useState<string>('20');
  const [respectCostFloor, setRespectCostFloor] = useState<boolean>(true);
  const [appendTagNote, setAppendTagNote] = useState<boolean>(true);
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

  const counts = useMemo(
    () => ({
      all: activeItems.length,
      d14: activeItems.filter((i) => getDaysInStock(i) >= 14).length,
      d30: activeItems.filter((i) => getDaysInStock(i) >= 30).length,
      d60: activeItems.filter((i) => getDaysInStock(i) >= 60).length,
    }),
    [activeItems]
  );

  useEffect(() => {
    if (!isOpen) return;
    if (defaultAgeDays >= 30 && counts.d30 === 0 && counts.d14 > 0) {
      setMinAgeDays(14);
    } else if (defaultAgeDays >= 14 && counts.d14 === 0 && counts.d30 === 0) {
      setMinAgeDays(0);
    } else {
      setMinAgeDays(defaultAgeDays);
    }
  }, [isOpen, defaultAgeDays, counts.d14, counts.d30]);

  const qualifyingItems = useMemo(() => {
    return activeItems
      .filter((i) => getDaysInStock(i) >= minAgeDays)
      .sort((a, b) => getDaysInStock(b) - getDaysInStock(a));
  }, [activeItems, minAgeDays]);

  useEffect(() => {
    setSelectedIds(qualifyingItems.map((i) => i.id));
  }, [qualifyingItems]);

  const computeProposedPrice = (item: PalletItem): number => {
    const current = Number(item.resaleValue) || 0;
    const msrp = Number(item.msrp) || 0;
    const cost = Number(item.costBasis) || 0;
    const pct = Math.max(0, Math.min(100, parseFloat(customPercent) || 0));

    let next = current;
    if (strategy === 'off_15') next = current * 0.85;
    else if (strategy === 'off_25') next = current * 0.75;
    else if (strategy === 'msrp_60') next = msrp > 0 ? msrp * 0.6 : current * 0.75;
    else if (strategy === 'msrp_50') next = msrp > 0 ? msrp * 0.5 : current * 0.65;
    else if (strategy === 'custom_off') next = current * (1 - pct / 100);
    else if (strategy === 'custom_msrp') next = msrp > 0 ? msrp * (pct / 100) : current;

    if (respectCostFloor && cost > 0 && next < cost) {
      next = cost;
    }
    return Math.max(0, Math.round(next * 100) / 100);
  };

  const getNoteText = (): string => {
    const pct = Math.max(0, Math.min(100, parseFloat(customPercent) || 0));
    switch (strategy) {
      case 'off_15':
        return 'Markdown -15%';
      case 'off_25':
        return 'Markdown -25%';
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
        return {
          item,
          qty: Math.max(1, Number(item.quantity) || 1),
          days: getDaysInStock(item),
          current: Number(item.resaleValue) || 0,
          proposed,
          cost,
          belowCost: cost > 0 && proposed < cost,
        };
      });
  }, [qualifyingItems, selectedIds, strategy, customPercent, respectCostFloor]);

  const handleApply = async (reprintTags: boolean) => {
    if (selectedRows.length === 0 || isApplying) return;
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
      className="m-auto w-[min(100vw-1rem,68rem)] max-h-[92dvh] rounded-2xl border border-amber-400/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col max-h-[92dvh] min-h-0 min-w-0">
        <header className="px-4 sm:px-6 py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 shrink-0">
              <TrendingDown className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id="markdown-queue-modal-title" className="text-base sm:text-lg font-bold text-white truncate">
                Stale Stock &amp; 1-Click Markdown Queue ({qualifyingItems.length})
              </h1>
              <p className="text-xs text-slate-400 truncate">
                Discount aging inventory with cost-floor protection &amp; instant tag re-printing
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

        {/* Controls */}
        <div className="p-4 sm:px-6 bg-[#0f172a] border-b border-slate-800 space-y-3 text-xs shrink-0 min-w-0">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Clock className="w-4 h-4 text-amber-300 mr-1" aria-hidden="true" />
              {[
                { days: 14, label: `14d+ (${counts.d14})` },
                { days: 30, label: `30d+ (${counts.d30})` },
                { days: 60, label: `60d+ (${counts.d60})` },
                { days: 0, label: `All Active (${counts.all})` },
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
                { id: 'off_15' as const, label: '-15%' },
                { id: 'off_25' as const, label: '-25%' },
                { id: 'msrp_60' as const, label: '60% MSRP' },
                { id: 'msrp_50' as const, label: '50% MSRP' },
                { id: 'custom_off' as const, label: 'Custom % Off' },
                { id: 'custom_msrp' as const, label: 'Custom % MSRP' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStrategy(opt.id)}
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
                <span>Cost-floor guard (never price below Cost Basis)</span>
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
        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:px-6 space-y-2">
          {qualifyingItems.map((item) => {
            const checked = selectedIds.includes(item.id);
            const days = getDaysInStock(item);
            const cost = Number(item.costBasis) || 0;
            const current = Number(item.resaleValue) || 0;
            const proposed = computeProposedPrice(item);
            const margin = proposed - cost;
            const belowCost = cost > 0 && proposed < cost;
            const pal = pallets.find((p) => p.id === item.palletId);
            const imgSrc = getRenderableImageSrc(parseImageUrls(item.imageUrl)[0]);

            return (
              <label
                key={item.id}
                className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs cursor-pointer ${
                  checked
                    ? 'bg-amber-500/10 border-amber-400/40'
                    : 'bg-[#11182c] border-slate-800 opacity-70'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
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
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 text-[10px] font-bold">
                        {days}d in stock
                      </span>
                      {pal && <span className="text-slate-400">{pal.name}</span>}
                    </div>
                    <div className="font-semibold text-white truncate">{item.name}</div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0 font-mono pl-7 sm:pl-0">
                  <span className="text-slate-400">Cost ${cost.toFixed(2)}</span>
                  <span className="line-through text-slate-500">${current.toFixed(2)}</span>
                  <span className="text-lime-300 font-bold">${proposed.toFixed(2)}</span>
                  {belowCost ? (
                    <span className="text-rose-400 font-bold inline-flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      -${Math.abs(margin).toFixed(2)}
                    </span>
                  ) : (
                    <span className="text-cyan-300">+${margin.toFixed(2)}</span>
                  )}
                </div>
              </label>
            );
          })}
          {qualifyingItems.length === 0 && (
            <p className="text-xs text-slate-500 text-center py-10">
              No active items aging {minAgeDays}+ days.
            </p>
          )}
        </div>

        {/* Footer */}
        <footer className="px-4 sm:px-6 py-4 bg-[#11182c] border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-300">
            Selected: <strong className="text-white">{selectedRows.length}</strong> listing(s)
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
