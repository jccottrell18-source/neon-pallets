import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Camera,
  Check,
  Copy,
  ImagePlus,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Upload,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  captureVideoFrameAsJpeg,
  startRearCamera,
  stopMediaStream,
  type CameraSession,
} from '../../services/cameraService';
import {
  analyzeProductImage,
  generateMarketplaceListings,
} from '../../services/geminiService';
import { lookupBarcodeProduct } from '../../services/upcLookupService';
import { useInventory } from '../../state/InventoryContext';
import type { PalletItem } from '../../types';
import { calculateSingleItemWeightedCost, getPalletLandedCost } from '../../utils/costCalculator';
import {
  appendImageUrlToField,
  compressFileForIntakeSinglePass,
  getRenderableImageSrc,
} from '../../utils/imageUtils';
import { formatBoothOptionLabel, normalizeBoothNumber } from '../../utils/storeDirectory';

export interface LookupViewProps {
  onOpenItem: (item: PalletItem) => void;
}

interface LookupResultState {
  name: string;
  sku: string;
  modelNumber?: string;
  description: string;
  msrp: number;
  resaleValue: number;
  fleaMarketNotes: string;
  condition: string;
  imageUrl: string;
}

export default function LookupView({ onOpenItem }: LookupViewProps) {
  const { pallets, items, stores, settings, upsertItems, updateItem, upsertStore } =
    useInventory();

  const [lookupResult, setLookupResult] = useState<LookupResultState | null>(null);
  const [barcodeQuery, setBarcodeQuery] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  // Camera state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraSession, setCameraSession] = useState<CameraSession | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sessionRef = useRef<CameraSession | null>(null);
  sessionRef.current = cameraSession;
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Listing copy
  const [fbCopy, setFbCopy] = useState('');
  const [ebayCopy, setEbayCopy] = useState('');
  const [copiedKey, setCopiedKey] = useState<'fb' | 'ebay' | null>(null);
  const [isGeneratingCopy, setIsGeneratingCopy] = useState(false);

  // Save to Pallet
  const [targetPalletId, setTargetPalletId] = useState<string>(() => pallets[0]?.id || '');
  const [targetBooth, setTargetBooth] = useState<string>(
    () => settings.preferredBoothNumber || '713-CRA'
  );
  const [savedFlag, setSavedFlag] = useState(false);

  const stopCamera = useCallback(() => {
    stopMediaStream(sessionRef.current?.stream);
    sessionRef.current = null;
    setCameraSession(null);
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopMediaStream(sessionRef.current?.stream);
    };
  }, []);

  const startCamera = async () => {
    setNotice(null);
    const res = await startRearCamera(1);
    if (!res.ok) {
      setNotice({ tone: 'error', text: res.message });
      return;
    }
    sessionRef.current = res.session;
    setCameraSession(res.session);
    setCameraActive(true);
    setTimeout(() => {
      if (videoRef.current) {
        videoRef.current.srcObject = res.session.stream;
        void videoRef.current.play().catch(() => {});
      }
    }, 50);
  };

  // Match against existing inventory
  const inventoryMatches = useMemo(() => {
    if (!lookupResult) return [];
    const tokens = [
      lookupResult.name,
      lookupResult.sku,
      lookupResult.modelNumber,
      lookupResult.description,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter(
        (t) =>
          t.length >= 3 &&
          !['the', 'and', 'for', 'with', 'new', 'box', 'tool', 'item'].includes(t)
      );

    if (tokens.length === 0) return [];
    const scored: Array<{ item: PalletItem; score: number }> = [];
    for (const inv of items) {
      const hay =
        `${inv.name || ''} ${inv.sku || ''} ${inv.modelNumber || ''} ${inv.description || ''}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += /\d/.test(tok) ? 4 : 1;
      }
      if (score >= 2) {
        if (inv.status === 'Active') score += 2;
        scored.push({ item: inv, score });
      }
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, 6);
  }, [lookupResult, items]);

  const applyAnalyzedFrame = async (base64Data: string, mimeType: string, persistentDataUrl: string) => {
    setIsBusy(true);
    setNotice(null);
    setSavedFlag(false);
    try {
      const res = await analyzeProductImage(
        [{ base64Data, mimeType }],
        {
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
        }
      );
      if (!res.ok) {
        setNotice({ tone: 'error', text: res.message });
        return;
      }
      if (!res.hasValidInventory || !res.item) {
        setNotice({
          tone: 'error',
          text: res.rejectionReason || 'No clear product identified in photo.',
        });
        return;
      }
      setLookupResult({
        name: res.item.name,
        sku: res.item.sku || res.item.modelNumber || `LK-${Date.now().toString().slice(-4)}`,
        modelNumber: res.item.modelNumber,
        description: res.item.description,
        msrp: res.item.msrp,
        resaleValue: res.item.resaleValue,
        fleaMarketNotes: res.item.fleaMarketNotes,
        condition: res.item.condition || 'New',
        imageUrl: persistentDataUrl,
      });
      setFbCopy('');
      setEbayCopy('');
      setNotice({ tone: 'info', text: `Identified via Gemini (${res.modelUsed}).` });
    } finally {
      setIsBusy(false);
    }
  };

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    const compressed = await compressFileForIntakeSinglePass(file, 840, 0.78);
    await applyAnalyzedFrame(
      compressed.aiBase64Data,
      compressed.mimeType,
      compressed.persistentDataUrl
    );
  };

  const handleSnapLiveCamera = async () => {
    if (!videoRef.current) return;
    const frame = captureVideoFrameAsJpeg(videoRef.current, {
      softwareScale: cameraSession?.softwareScale || 1,
    });
    if (!frame) return;
    stopCamera();
    await applyAnalyzedFrame(frame.base64, frame.mimeType, frame.dataUrl);
  };

  const handleBarcodeSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = barcodeQuery.trim();
    if (!code) return;
    setIsBusy(true);
    setNotice(null);
    setSavedFlag(false);
    try {
      const res = await lookupBarcodeProduct(code, items, {
        apiKey: settings.geminiApiKey,
        model: settings.geminiModel,
      });
      if (!res.found) {
        setNotice({
          tone: 'error',
          text: res.reason || 'No match found. Try taking a photo or entering details manually.',
        });
        setLookupResult({
          name: `Item (${code})`,
          sku: code,
          description: '',
          msrp: 0,
          resaleValue: 0,
          fleaMarketNotes: `UPC ${code}`,
          condition: 'New',
          imageUrl: '',
        });
        return;
      }
      setLookupResult({
        name: res.name || `Item (${code})`,
        sku: res.sku || code,
        modelNumber: res.modelNumber,
        description: res.description || '',
        msrp: res.msrp || 0,
        resaleValue: res.resaleValue || 0,
        fleaMarketNotes: res.fleaMarketNotes || '',
        condition: 'New',
        imageUrl: res.imageUrl || '',
      });
      setNotice({ tone: 'info', text: `Matched via ${res.source}.` });
    } finally {
      setIsBusy(false);
    }
  };

  const handleGenerateCopy = async () => {
    if (!lookupResult) return;
    setIsGeneratingCopy(true);
    setNotice(null);
    try {
      const res = await generateMarketplaceListings(
        {
          name: lookupResult.name,
          description: lookupResult.description,
          msrp: lookupResult.msrp,
          resaleValue: lookupResult.resaleValue,
          condition: lookupResult.condition,
          modelNumber: lookupResult.modelNumber,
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
      setFbCopy(res.facebookListing);
      setEbayCopy(res.ebayListing);
    } finally {
      setIsGeneratingCopy(false);
    }
  };

  const handleSaveToPallet = async () => {
    if (!lookupResult || !targetPalletId) return;
    const pallet = pallets.find((p) => p.id === targetPalletId);
    if (!pallet) return;
    const cleanBooth = normalizeBoothNumber(targetBooth);
    if (cleanBooth) await upsertStore({ boothNumber: cleanBooth });

    const palletItems = items.filter((i) => i.palletId === pallet.id);
    const estCost = calculateSingleItemWeightedCost(
      lookupResult.msrp,
      palletItems,
      getPalletLandedCost(pallet),
      1
    );
    const nowIso = new Date().toISOString();
    const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

    const newItem: PalletItem = {
      id,
      rootId: id,
      palletId: pallet.id,
      sku: lookupResult.sku || `LK-${Date.now().toString().slice(-4)}`,
      modelNumber: lookupResult.modelNumber,
      name: lookupResult.name,
      description: lookupResult.description,
      msrp: lookupResult.msrp,
      costBasis: estCost,
      resaleValue: lookupResult.resaleValue,
      soldPrice: null,
      status: 'Active',
      imageUrl: lookupResult.imageUrl,
      driveFileId: null,
      dateAdded: nowIso,
      dateUpdated: nowIso,
      fleaMarketNotes: lookupResult.fleaMarketNotes,
      boothNumber: cleanBooth || '',
      auditNotes: '',
      ebayListing: ebayCopy,
      facebookListing: fbCopy,
      quantity: 1,
      condition: lookupResult.condition,
    };

    await upsertItems([newItem]);
    setSavedFlag(true);
    setNotice({ tone: 'info', text: `Saved "${newItem.name}" to ${pallet.name}.` });
  };

  const handleAttachPhotoToMatch = async (match: PalletItem) => {
    if (!lookupResult?.imageUrl) return;
    await updateItem({
      ...match,
      imageUrl: appendImageUrlToField(match.imageUrl, lookupResult.imageUrl),
      dateUpdated: new Date().toISOString(),
    });
    setNotice({ tone: 'info', text: `Attached photo to existing item "${match.name}".` });
  };

  return (
    <div className="space-y-5">
      {/* Header & Capture Triggers */}
      <section className="neon-panel rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-white">
              AI Item Lookup &amp; Copywriter
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Snap a bare tool or retail box for instant MSRP valuation, inventory matching, and FB/eBay copy.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void handlePhotoUpload(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => uploadInputRef.current?.click()}
              className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload size={15} /> Upload Photo
            </button>
            {!cameraActive ? (
              <button
                type="button"
                onClick={() => void startCamera()}
                className="px-3.5 py-2.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Video size={15} /> Open Camera
              </button>
            ) : (
              <button
                type="button"
                onClick={stopCamera}
                className="px-3.5 py-2.5 rounded-xl bg-rose-500/20 border border-rose-400/40 text-rose-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <VideoOff size={15} /> Close Camera
              </button>
            )}
          </div>
        </div>

        <form onSubmit={(e) => void handleBarcodeSearch(e)} className="flex gap-2">
          <div className="relative flex-1">
            <Barcode size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="Lookup barcode or SKU"
              type="text"
              value={barcodeQuery}
              onChange={(e) => setBarcodeQuery(e.target.value)}
              placeholder="Or enter UPC / SKU / Model # to look up..."
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono text-white outline-none focus:border-cyan-400"
            />
          </div>
          <button
            type="submit"
            disabled={isBusy}
            className="px-4 py-2.5 rounded-xl bg-lime-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
            <span>Lookup</span>
          </button>
        </form>

        {cameraActive && (
          <div className="relative rounded-2xl overflow-hidden bg-black border border-cyan-400/30 max-h-[340px]">
            <video ref={videoRef} playsInline muted className="w-full max-h-[340px] object-cover" />
            <div className="absolute bottom-3 inset-x-3 flex justify-center">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleSnapLiveCamera()}
                className="px-5 py-2.5 rounded-xl bg-lime-400 text-slate-950 font-extrabold text-xs inline-flex items-center gap-2 shadow-xl cursor-pointer"
              >
                {isBusy ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} />}
                <span>Capture &amp; Identify Item</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {notice && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs border ${
            notice.tone === 'error'
              ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
              : 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {lookupResult && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Result Card & Save to Pallet */}
          <section className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-4">
            <div className="flex items-start gap-3">
              {getRenderableImageSrc(lookupResult.imageUrl) && (
                <img
                  src={getRenderableImageSrc(lookupResult.imageUrl)}
                  alt={lookupResult.name}
                  className="h-20 w-20 rounded-xl object-cover border border-slate-700 shrink-0"
                />
              )}
              <div className="flex-1 min-w-0 space-y-2">
                <input
                  aria-label="Identified product name"
                  type="text"
                  value={lookupResult.name}
                  onChange={(e) =>
                    setLookupResult((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                  }
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-1.5 text-sm font-bold text-white"
                />
                <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                  <input
                    aria-label="Identified SKU"
                    type="text"
                    value={lookupResult.sku}
                    onChange={(e) =>
                      setLookupResult((prev) => (prev ? { ...prev, sku: e.target.value } : prev))
                    }
                    className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                    placeholder="SKU"
                  />
                  <input
                    aria-label="Identified MSRP"
                    type="number"
                    step="0.01"
                    value={lookupResult.msrp}
                    onChange={(e) =>
                      setLookupResult((prev) =>
                        prev ? { ...prev, msrp: Number(e.target.value) || 0 } : prev
                      )
                    }
                    className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                    placeholder="MSRP"
                  />
                  <input
                    aria-label="Identified resale value"
                    type="number"
                    step="0.01"
                    value={lookupResult.resaleValue}
                    onChange={(e) =>
                      setLookupResult((prev) =>
                        prev ? { ...prev, resaleValue: Number(e.target.value) || 0 } : prev
                      )
                    }
                    className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-lime-300"
                    placeholder="Ask $"
                  />
                </div>
              </div>
            </div>

            <textarea
              aria-label="Identified description"
              rows={2}
              value={lookupResult.description}
              onChange={(e) =>
                setLookupResult((prev) =>
                  prev ? { ...prev, description: e.target.value } : prev
                )
              }
              className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
            />

            {/* Save directly to a Pallet */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 space-y-2.5 min-w-0">
              <div className="text-xs font-bold text-cyan-300">Save to Inventory Lot</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
                <select
                  aria-label="Save to pallet"
                  value={targetPalletId}
                  onChange={(e) => setTargetPalletId(e.target.value)}
                  className="min-w-0 w-full max-w-full rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white"
                >
                  {pallets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Save to booth"
                  value={targetBooth}
                  onChange={(e) => setTargetBooth(e.target.value)}
                  className="min-w-0 w-full max-w-full rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-white"
                >
                  <option value="">Unassigned Backstock</option>
                  {stores.map((s) => (
                    <option key={s.boothNumber} value={s.boothNumber}>
                      {formatBoothOptionLabel(s)}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={!targetPalletId || savedFlag}
                onClick={() => void handleSaveToPallet()}
                className="w-full py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savedFlag ? <Check size={14} /> : <Plus size={14} />}
                <span>{savedFlag ? 'Saved to Pallet' : 'Save Item to Pallet'}</span>
              </button>
            </div>

            {/* Matching Existing Inventory */}
            {inventoryMatches.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <div className="text-xs font-bold text-white">
                  Matching Existing Inventory ({inventoryMatches.length})
                </div>
                <div className="space-y-1.5">
                  {inventoryMatches.map(({ item }) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-slate-900/70 border border-slate-800 px-3 py-2 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenItem(item)}
                        className="text-left min-w-0 cursor-pointer"
                      >
                        <div className="font-semibold text-white hover:text-cyan-300 truncate">
                          {item.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {item.sku} · {item.status} · Qty {item.quantity || 1}
                        </div>
                      </button>
                      {lookupResult.imageUrl && (
                        <button
                          type="button"
                          onClick={() => void handleAttachPhotoToMatch(item)}
                          className="px-2 py-1 rounded-lg bg-cyan-400/15 text-cyan-300 text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <ImagePlus size={12} /> Attach Photo
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* AI Listing Copywriter */}
          <section className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-white">Marketplace Listing Copywriter</h2>
              <button
                type="button"
                disabled={isGeneratingCopy}
                onClick={() => void handleGenerateCopy()}
                className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-cyan-400 to-lime-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isGeneratingCopy ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Sparkles size={14} />
                )}
                <span>Generate FB &amp; eBay Copy</span>
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="lookup-fb-copy" className="text-xs font-semibold text-slate-300">
                  Facebook Marketplace
                </label>
                {fbCopy && (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(fbCopy);
                      setCopiedKey('fb');
                      setTimeout(() => setCopiedKey(null), 1500);
                    }}
                    className="text-xs text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'fb' ? <Check size={12} /> : <Copy size={12} />} Copy
                  </button>
                )}
              </div>
              <textarea
                id="lookup-fb-copy"
                rows={5}
                value={fbCopy}
                onChange={(e) => setFbCopy(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="lookup-ebay-copy" className="text-xs font-semibold text-slate-300">
                  eBay Listing
                </label>
                {ebayCopy && (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(ebayCopy);
                      setCopiedKey('ebay');
                      setTimeout(() => setCopiedKey(null), 1500);
                    }}
                    className="text-xs text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'ebay' ? <Check size={12} /> : <Copy size={12} />} Copy
                  </button>
                )}
              </div>
              <textarea
                id="lookup-ebay-copy"
                rows={5}
                value={ebayCopy}
                onChange={(e) => setEbayCopy(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
