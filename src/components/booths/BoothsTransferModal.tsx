import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeftRight,
  Check,
  Edit3,
  Loader2,
  MapPin,
  Printer,
  RotateCcw,
  Search,
  Send,
  Store,
  Trash2,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  startRearCamera,
  stopMediaStream,
  type CameraSession,
} from '../../services/cameraService';
import { useInventory } from '../../state/InventoryContext';
import { getItemRootId, type PalletItem } from '../../types';
import { decodeBarcodeFromVideoFrame } from '../../utils/barcodeDecoder';
import { extractItemBrand } from '../../utils/brandHelper';
import {
  buildAuditQrPayload,
  downloadLabelsPdf,
  LABEL_SIZE_PRESETS,
  type PdfLabelEntry,
} from '../../utils/labelPdfExporter';
import { findMatchingInventoryItem } from '../../utils/qrParser';
import {
  formatBoothOptionLabel,
  formatBoothShortLabel,
  normalizeBoothNumber,
  suggestUniqueBoothKey,
} from '../../utils/storeDirectory';
import NeonDialog from '../layout/NeonDialog';

export interface BoothsTransferModalProps {
  isOpen: boolean;
  initialTab?: 'transfer' | 'directory';
  onClose: () => void;
}

interface TransferLogEntry {
  id: string;
  sourceItemId: string;
  splitItemId?: string;
  sku: string;
  name: string;
  qty: number;
  fromBooth: string;
  toBooth: string;
  timestamp: string;
  undone?: boolean;
}

export default function BoothsTransferModal({
  isOpen,
  initialTab = 'transfer',
  onClose,
}: BoothsTransferModalProps) {
  const {
    items,
    stores,
    settings,
    upsertItems,
    deleteItems,
    splitItem,
    upsertStore,
    removeStore,
  } = useInventory();

  const [tab, setTab] = useState<'transfer' | 'directory'>(initialTab);
  const [targetBooth, setTargetBooth] = useState<string>(
    () => stores[1]?.boothNumber || stores[0]?.boothNumber || '713-LAF'
  );
  const [transferMode, setTransferMode] = useState<'instant' | 'queue'>('instant');
  const [sourceBoothFilter, setSourceBoothFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [queuedMap, setQueuedMap] = useState<Record<string, number>>({});
  const [sessionLog, setSessionLog] = useState<TransferLogEntry[]>([]);
  const [lastMovedItems, setLastMovedItems] = useState<PalletItem[]>([]);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Camera Scanner
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionRef = useRef<CameraSession | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  // Store Directory CRUD state
  const [dirBoothNumber, setDirBoothNumber] = useState('');
  const [dirStoreName, setDirStoreName] = useState('');
  const [dirAddress, setDirAddress] = useState('');
  const [dirLocationCode, setDirLocationCode] = useState('');
  const [dirNotes, setDirNotes] = useState('');
  const [editingBoothKey, setEditingBoothKey] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setNotice(null);
    } else {
      stopMediaStream(sessionRef.current?.stream);
      sessionRef.current = null;
      setCameraActive(false);
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    return () => {
      stopMediaStream(sessionRef.current?.stream);
    };
  }, []);

  const executeTransfer = useCallback(
    async (moves: Array<{ item: PalletItem; qty: number }>, destBooth: string) => {
      if (moves.length === 0) return;
      setIsBusy(true);
      try {
        const cleanDest = normalizeBoothNumber(destBooth);
        if (cleanDest) {
          await upsertStore({ boothNumber: cleanDest });
        }
        const nowIso = new Date().toISOString();
        const movedRecords: PalletItem[] = [];
        const logEntries: TransferLogEntry[] = [];

        for (const { item, qty } of moves) {
          const curQty = Math.max(1, Number(item.quantity) || 1);
          const moveQty = Math.min(curQty, Math.max(1, qty));
          const fromBooth = normalizeBoothNumber(item.boothNumber);
          if (fromBooth.toLowerCase() === cleanDest.toLowerCase()) continue;

          if (moveQty >= curQty) {
            const updated: PalletItem = {
              ...item,
              boothNumber: cleanDest,
              dateUpdated: nowIso,
            };
            await upsertItems([updated]);
            movedRecords.push(updated);
            logEntries.push({
              id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              sourceItemId: item.id,
              sku: item.sku,
              name: item.name,
              qty: moveQty,
              fromBooth,
              toBooth: cleanDest,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            });
          } else {
            const rootId = item.rootId || getItemRootId(item) || item.id;
            const splitId = `${rootId}-booth-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
            const remaining: PalletItem = {
              ...item,
              rootId,
              quantity: curQty - moveQty,
              dateUpdated: nowIso,
            };
            const movedSplit: PalletItem = {
              ...item,
              id: splitId,
              rootId,
              quantity: moveQty,
              boothNumber: cleanDest,
              dateUpdated: nowIso,
            };
            await splitItem(item.id, [remaining, movedSplit]);
            movedRecords.push(movedSplit);
            logEntries.push({
              id: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              sourceItemId: item.id,
              splitItemId: splitId,
              sku: item.sku,
              name: item.name,
              qty: moveQty,
              fromBooth,
              toBooth: cleanDest,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            });
          }
        }

        if (logEntries.length > 0) {
          setSessionLog((prev) => [...logEntries, ...prev]);
          setLastMovedItems(movedRecords);
          setNotice({
            tone: 'info',
            text: `Transferred ${logEntries.reduce((s, e) => s + e.qty, 0)} unit(s) to ${
              cleanDest ? `Booth #${cleanDest}` : 'Unassigned Backstock'
            }.`,
          });
        }
      } finally {
        setIsBusy(false);
      }
    },
    [splitItem, upsertItems, upsertStore]
  );

  const handleUndoLog = async (entry: TransferLogEntry) => {
    if (entry.undone) return;
    if (entry.splitItemId) {
      const src = items.find((i) => i.id === entry.sourceItemId);
      const spl = items.find((i) => i.id === entry.splitItemId);
      if (src && spl) {
        await upsertItems([
          {
            ...src,
            quantity: Math.max(1, Number(src.quantity) || 1) + Math.max(1, Number(spl.quantity) || 1),
            dateUpdated: new Date().toISOString(),
          },
        ]);
        await deleteItems([spl.id]);
      }
    } else {
      const moved = items.find((i) => i.id === entry.sourceItemId);
      if (moved) {
        await upsertItems([
          {
            ...moved,
            boothNumber: entry.fromBooth,
            dateUpdated: new Date().toISOString(),
          },
        ]);
      }
    }
    setSessionLog((prev) =>
      prev.map((l) => (l.id === entry.id ? { ...l, undone: true } : l))
    );
    setNotice({ tone: 'info', text: `Undid transfer of ${entry.name}.` });
  };

  const handleScanCode = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;
      const match = findMatchingInventoryItem(code, items);
      if (!match.item) {
        setNotice({ tone: 'error', text: `No matching item found for "${code}".` });
        return;
      }
      if (transferMode === 'instant') {
        await executeTransfer([{ item: match.item, qty: 1 }], targetBooth);
      } else {
        setQueuedMap((prev) => ({
          ...prev,
          [match.item!.id]: Math.min(
            Math.max(1, Number(match.item!.quantity) || 1),
            (prev[match.item!.id] || 0) + 1
          ),
        }));
        setNotice({ tone: 'info', text: `Queued 1 × ${match.item.name}` });
      }
    },
    [executeTransfer, items, targetBooth, transferMode]
  );

  // Camera polling
  useEffect(() => {
    if (!cameraActive || !isOpen || tab !== 'transfer') return;
    let cancelled = false;
    const timer = setInterval(async () => {
      if (cancelled || !videoRef.current || !canvasRef.current) return;
      const decoded = await decodeBarcodeFromVideoFrame(videoRef.current, canvasRef.current);
      if (decoded?.rawValue && !cancelled) {
        const now = Date.now();
        if (
          decoded.rawValue === lastScanRef.current.code &&
          now - lastScanRef.current.at < 2000
        ) {
          return;
        }
        lastScanRef.current = { code: decoded.rawValue, at: now };
        void handleScanCode(decoded.rawValue);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [cameraActive, isOpen, tab, handleScanCode]);

  const startScanner = async () => {
    const res = await startRearCamera(1);
    if (!res.ok) {
      setNotice({ tone: 'error', text: res.message });
      return;
    }
    sessionRef.current = res.session;
    setCameraActive(true);
    setTimeout(() => {
      if (videoRef.current) {
        videoRef.current.srcObject = res.session.stream;
        void videoRef.current.play().catch(() => {});
      }
    }, 50);
  };

  const stopScanner = () => {
    stopMediaStream(sessionRef.current?.stream);
    sessionRef.current = null;
    setCameraActive(false);
  };

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items
      .filter((it) => {
        if (it.status !== 'Active') return false;
        const b = normalizeBoothNumber(it.boothNumber);
        if (sourceBoothFilter === 'Unassigned' && b) return false;
        if (
          sourceBoothFilter !== 'All' &&
          sourceBoothFilter !== 'Unassigned' &&
          b.toLowerCase() !== sourceBoothFilter.toLowerCase()
        ) {
          return false;
        }
        if (!q) return true;
        return (
          it.name.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          (it.modelNumber || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 80);
  }, [items, searchQuery, sourceBoothFilter]);

  const handleSaveDirectoryEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawNum = normalizeBoothNumber(dirBoothNumber);
    if (!rawNum) return;

    let finalKey = rawNum;
    if (!editingBoothKey) {
      const baseCollision = stores.some(
        (s) =>
          s.boothNumber.toLowerCase() === rawNum.toLowerCase() &&
          (dirAddress || dirStoreName)
      );
      if (baseCollision && !rawNum.includes('-')) {
        finalKey = suggestUniqueBoothKey(rawNum, dirStoreName, dirAddress, stores);
      }
    }

    await upsertStore({
      boothNumber: editingBoothKey || finalKey,
      storeName: dirStoreName.trim() || `Booth #${finalKey}`,
      address: dirAddress.trim(),
      locationCode: dirLocationCode.trim().toUpperCase() || undefined,
      notes: dirNotes.trim(),
    });
    setDirBoothNumber('');
    setDirStoreName('');
    setDirAddress('');
    setDirLocationCode('');
    setDirNotes('');
    setEditingBoothKey(null);
    setNotice({ tone: 'info', text: `Saved store location "${editingBoothKey || finalKey}".` });
  };

  const handlePrintMovedTags = async () => {
    if (lastMovedItems.length === 0) return;
    const entries: PdfLabelEntry[] = [];
    for (const it of lastMovedItems) {
      const payload = buildAuditQrPayload(it.sku, it.id);
      const qrCodeUrl = await QRCode.toDataURL(payload, { width: 280, margin: 1 });
      entries.push({
        kind: 'label',
        itemId: it.id,
        brand: extractItemBrand(it),
        boothText: it.boothNumber ? `BOOTH #${it.boothNumber}` : 'BACKSTOCK',
        descToDisplay: it.name,
        fleaMarketNotes: it.fleaMarketNotes,
        msrp: it.msrp,
        resaleValue: it.resaleValue,
        sku: it.sku,
        qrCodeUrl,
      });
    }
    const preset = LABEL_SIZE_PRESETS[settings.preferredLabelSize || '3x2'];
    await downloadLabelsPdf({
      entries,
      mode: settings.preferredTagPrintMode || 'thermal_roll',
      preset,
      fileName: `booth_transfer_tags_${Date.now()}.pdf`,
    });
  };

  return (
    <NeonDialog
      isOpen={isOpen}
      onClose={onClose}
      title="Booths, Store Directory & Stock Transfer"
      subtitle="Manage multi-location booths (713-CRA, 713-LAF, custom) and transfer stock cleanly"
      maxWidthClass="max-w-4xl"
    >
      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => setTab('transfer')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
            tab === 'transfer'
              ? 'bg-cyan-400 text-slate-950 font-bold'
              : 'bg-slate-800 text-slate-200'
          }`}
        >
          <ArrowLeftRight size={14} /> Booth Transfer Scanner
        </button>
        <button
          type="button"
          onClick={() => {
            stopScanner();
            setTab('directory');
          }}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
            tab === 'directory'
              ? 'bg-cyan-400 text-slate-950 font-bold'
              : 'bg-slate-800 text-slate-200'
          }`}
        >
          <Store size={14} /> Store Directory ({stores.length})
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className={`rounded-xl px-3.5 py-2 text-xs border ${
            notice.tone === 'error'
              ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
              : 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {tab === 'transfer' && (
        <div className="space-y-4">
          {/* Destination & Mode */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 min-w-0">
            <div className="min-w-0">
              <label htmlFor="transfer-dest-booth" className="block text-xs font-semibold text-slate-300 mb-1">
                Destination Booth / Backstock
              </label>
              <select
                id="transfer-dest-booth"
                value={targetBooth}
                onChange={(e) => setTargetBooth(e.target.value)}
                className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
              >
                <option value="">Unassigned Backstock</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col justify-between">
              <span className="text-xs font-semibold text-slate-300 mb-1">Transfer Mode</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTransferMode('instant')}
                  className={`flex-1 py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                    transferMode === 'instant'
                      ? 'bg-lime-400 text-slate-950 font-bold'
                      : 'bg-slate-900 text-slate-300 border border-slate-700'
                  }`}
                >
                  Instant Move
                </button>
                <button
                  type="button"
                  onClick={() => setTransferMode('queue')}
                  className={`flex-1 py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                    transferMode === 'queue'
                      ? 'bg-cyan-400 text-slate-950 font-bold'
                      : 'bg-slate-900 text-slate-300 border border-slate-700'
                  }`}
                >
                  Queue ({Object.keys(queuedMap).length})
                </button>
              </div>
            </div>
          </div>

          {/* Scanner & Manual Code */}
          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleScanCode(manualCode);
                  setManualCode('');
                }}
                className="flex-1 flex gap-2 min-w-[220px]"
              >
                <input
                  aria-label="Scan or enter QR/SKU code"
                  type="text"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder="Scan QR / type SKU..."
                  className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
                >
                  Go
                </button>
              </form>

              {!cameraActive ? (
                <button
                  type="button"
                  onClick={() => void startScanner()}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Video size={14} /> QR Camera
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopScanner}
                  className="px-3 py-2 rounded-xl bg-rose-500/20 text-rose-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <VideoOff size={14} /> Stop Camera
                </button>
              )}
            </div>

            {cameraActive && (
              <div className="rounded-xl overflow-hidden bg-black border border-cyan-400/30">
                <video ref={videoRef} playsInline muted className="w-full max-h-52 object-cover" />
                <canvas ref={canvasRef} className="hidden" />
              </div>
            )}
          </div>

          {/* Queue Commit Bar */}
          {transferMode === 'queue' && Object.keys(queuedMap).length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-4 py-2.5 text-xs">
              <span className="font-bold text-cyan-200">
                {Object.keys(queuedMap).length} item(s) queued for{' '}
                {targetBooth ? `Booth #${targetBooth}` : 'Backstock'}
              </span>
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  const moves = Object.entries(queuedMap)
                    .map(([id, qty]) => {
                      const it = items.find((x) => x.id === id);
                      return it ? { item: it, qty } : null;
                    })
                    .filter((x): x is { item: PalletItem; qty: number } => Boolean(x));
                  await executeTransfer(moves, targetBooth);
                  setQueuedMap({});
                }}
                className="px-3.5 py-1.5 rounded-xl bg-lime-400 text-slate-950 font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                <span>Commit Transfer</span>
              </button>
            </div>
          )}

          {/* Active Inventory Picker */}
          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-2.5">
            <div className="flex flex-col sm:flex-row gap-2 min-w-0">
              <div className="relative flex-1 min-w-0">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  aria-label="Filter transferable items"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search active stock to move..."
                  className="w-full min-w-0 pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                />
              </div>
              <select
                aria-label="Filter source booth"
                value={sourceBoothFilter}
                onChange={(e) => setSourceBoothFilter(e.target.value)}
                className="min-w-0 w-full sm:w-auto max-w-full rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="All">All Sources</option>
                <option value="Unassigned">Unassigned Backstock</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothShortLabel(s.boothNumber, stores)}
                  </option>
                ))}
              </select>
            </div>

            <div className="max-h-56 overflow-y-auto divide-y divide-slate-800">
              {visibleItems.map((it) => {
                const maxQty = Math.max(1, Number(it.quantity) || 1);
                const queuedQty = queuedMap[it.id] || 0;
                return (
                  <div key={it.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-white truncate">{it.name}</div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {it.sku} · Qty {maxQty} · {it.boothNumber ? `Booth #${it.boothNumber}` : 'Backstock'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {transferMode === 'instant' ? (
                        <button
                          type="button"
                          onClick={() => void executeTransfer([{ item: it, qty: maxQty }], targetBooth)}
                          className="px-2.5 py-1 rounded-lg bg-cyan-400/15 border border-cyan-400/35 text-cyan-300 font-semibold cursor-pointer"
                        >
                          Move {maxQty > 1 ? `All (${maxQty})` : '1'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setQueuedMap((prev) => ({
                              ...prev,
                              [it.id]: queuedQty > 0 ? 0 : 1,
                            }))
                          }
                          className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer ${
                            queuedQty > 0
                              ? 'bg-lime-400 text-slate-950'
                              : 'bg-slate-800 text-slate-200'
                          }`}
                        >
                          {queuedQty > 0 ? `Queued (${queuedQty})` : '+ Queue'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Session Log + Print Tags */}
          {sessionLog.length > 0 && (
            <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white">
                  Session Transfer Log ({sessionLog.length})
                </span>
                {lastMovedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handlePrintMovedTags()}
                    className="px-2.5 py-1 rounded-lg bg-cyan-400/15 text-cyan-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Printer size={12} /> Print Transferred Tags
                  </button>
                )}
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {sessionLog.map((entry) => (
                  <div
                    key={entry.id}
                    className={`flex items-center justify-between gap-2 text-xs rounded-lg px-2.5 py-1.5 bg-slate-900/80 ${
                      entry.undone ? 'opacity-50 line-through' : ''
                    }`}
                  >
                    <span className="truncate">
                      {entry.qty} × {entry.name} ({entry.fromBooth || 'Backstock'} →{' '}
                      {entry.toBooth || 'Backstock'})
                    </span>
                    {!entry.undone && (
                      <button
                        type="button"
                        onClick={() => void handleUndoLog(entry)}
                        className="text-amber-300 hover:underline inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <RotateCcw size={11} /> Undo
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'directory' && (
        <div className="space-y-4">
          <div className="space-y-2">
            {stores.map((s) => (
              <div
                key={s.boothNumber}
                className="rounded-xl border border-slate-800 bg-[#11182c] p-3 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-cyan-400/15 border border-cyan-400/35 text-xs font-mono font-bold text-cyan-300">
                      {s.boothNumber}
                    </span>
                    <span className="text-sm font-bold text-white truncate">{s.storeName}</span>
                  </div>
                  {(s.address || s.notes) && (
                    <div className="text-xs text-slate-400 mt-1 flex items-center gap-1.5">
                      <MapPin size={12} className="shrink-0" />
                      <span className="truncate">{[s.address, s.notes].filter(Boolean).join(' · ')}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingBoothKey(s.boothNumber);
                      setDirBoothNumber(s.boothNumber);
                      setDirStoreName(s.storeName);
                      setDirAddress(s.address);
                      setDirLocationCode(s.locationCode || '');
                      setDirNotes(s.notes);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-xs text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Edit3 size={12} /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Remove store "${s.boothNumber}" from directory?`)) {
                        void removeStore(s.boothNumber);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-xs text-rose-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <form
            onSubmit={(e) => void handleSaveDirectoryEntry(e)}
            className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3"
          >
            <h2 className="text-sm font-bold text-white">
              {editingBoothKey ? `Edit ${editingBoothKey}` : 'Add New Booth / Store Location'}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="dir-booth-num" className="block text-xs text-slate-300 mb-1">
                  Booth Key * (e.g. 713-IND)
                </label>
                <input
                  id="dir-booth-num"
                  type="text"
                  required
                  disabled={Boolean(editingBoothKey)}
                  value={dirBoothNumber}
                  onChange={(e) => setDirBoothNumber(e.target.value)}
                  placeholder="713-IND"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="dir-store-name" className="block text-xs text-slate-300 mb-1">
                  Store Name
                </label>
                <input
                  id="dir-store-name"
                  type="text"
                  value={dirStoreName}
                  onChange={(e) => setDirStoreName(e.target.value)}
                  placeholder="Trader Buck's — Indianapolis"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label htmlFor="dir-address" className="block text-xs text-slate-300 mb-1">
                  Address / City
                </label>
                <input
                  id="dir-address"
                  type="text"
                  value={dirAddress}
                  onChange={(e) => setDirAddress(e.target.value)}
                  placeholder="Indianapolis, IN"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label htmlFor="dir-loc-code" className="block text-xs text-slate-300 mb-1">
                  Short Code (e.g. IND)
                </label>
                <input
                  id="dir-loc-code"
                  type="text"
                  value={dirLocationCode}
                  onChange={(e) => setDirLocationCode(e.target.value)}
                  placeholder="IND"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="dir-notes" className="block text-xs text-slate-300 mb-1">
                  Notes
                </label>
                <input
                  id="dir-notes"
                  type="text"
                  value={dirNotes}
                  onChange={(e) => setDirNotes(e.target.value)}
                  placeholder="Rent amount, aisle #, booth contact..."
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              {editingBoothKey && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingBoothKey(null);
                    setDirBoothNumber('');
                    setDirStoreName('');
                    setDirAddress('');
                    setDirLocationCode('');
                    setDirNotes('');
                  }}
                  className="px-3 py-2 rounded-xl border border-slate-700 text-xs text-slate-300 cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Check size={14} /> {editingBoothKey ? 'Update Store' : 'Add Store'}
              </button>
            </div>
          </form>
        </div>
      )}
    </NeonDialog>
  );
}
