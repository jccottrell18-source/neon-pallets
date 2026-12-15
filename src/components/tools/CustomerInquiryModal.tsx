import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  MapPin,
  MessageSquare,
  Package,
  Search,
  Share2,
  Sparkles,
  Store,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import type { PalletItem, StoreLocation } from '../../types';
import { getRenderableImageSrc, parseImageUrls, sanitizeExternalUrl } from '../../utils/imageUtils';
import { normalizeBoothNumber, parseBoothKey } from '../../utils/storeDirectory';

export interface CustomerInquiryModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface PublicCustomerCatalogProps {
  onExitCatalog?: () => void;
}

export type FriendlyLocationFilter =
  | 'All Locations'
  | 'Crawfordsville'
  | 'Lafayette'
  | 'Local Pickup';

interface PublicCatalogItem {
  id: string;
  name: string;
  description: string;
  modelNumber: string;
  condition: string;
  resaleValue: number;
  quantity: number;
  imageUrl: string;
  boothNumber: string;
  location: string;
  storeSubtitle: string;
  facebookUrl: string;
}

const CATALOG_SYNONYM_GROUPS: string[][] = [
  ['knife', 'knives', 'blade', 'blades', 'cutter', 'cutters', 'utility knife'],
  ['sawzall', 'reciprocating', 'recip', 'hackzall'],
  ['skilsaw', 'circular saw'],
  ['dremel', 'rotary'],
  ['sander', 'sanders', 'orbital', 'polisher'],
  ['grinder', 'grinders', 'cut-off', 'cutoff'],
  ['vac', 'vacuum', 'shop vac'],
  ['drill', 'driver', 'impact'],
];

export function expandCatalogSearchToken(rawToken: string): string[] {
  const token = rawToken
    .trim()
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  if (!token) return [];
  const variants = new Set<string>([token]);

  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) {
    variants.add(token.slice(0, -1));
  } else if (!token.endsWith('s') && token.length > 2) {
    variants.add(`${token}s`);
  }
  for (const group of CATALOG_SYNONYM_GROUPS) {
    if (group.some((t) => variants.has(t))) {
      group.forEach((t) => variants.add(t));
    }
  }
  return Array.from(variants);
}

function resolveFriendlyLocation(
  boothNumber: string | undefined,
  stores: StoreLocation[]
): { location: string; storeSubtitle: string } {
  const norm = normalizeBoothNumber(boothNumber);
  const parsed = parseBoothKey(norm);
  const match = norm
    ? stores.find((s) => normalizeBoothNumber(s.boothNumber).toLowerCase() === norm.toLowerCase())
    : undefined;

  const combined = `${norm} ${parsed.locationCode} ${match?.storeName || ''} ${match?.address || ''}`.toLowerCase();
  if (combined.includes('lafayette') || parsed.locationCode === 'LAF') {
    return {
      location: 'Lafayette',
      storeSubtitle: match?.storeName || "Trader Buck's — Lafayette",
    };
  }
  if (
    combined.includes('crawfordsville') ||
    parsed.locationCode === 'CRA' ||
    norm === '713-CRA' ||
    norm === '713'
  ) {
    return {
      location: 'Crawfordsville',
      storeSubtitle: match?.storeName || "Trader Buck's — Crawfordsville",
    };
  }
  if (match) {
    return {
      location: match.storeName || `Booth #${match.boothNumber}`,
      storeSubtitle: match.address || match.storeName || `Booth #${match.boothNumber}`,
    };
  }
  return {
    location: 'Local Pickup',
    storeSubtitle: 'Local Pickup Available',
  };
}

/**
 * Strictly strips private wholesale fields (costBasis, palletId, soldPrice, auditNotes,
 * fleaMarketNotes, policeReport*) so only buyer-safe fields exist.
 */
function sanitizeToPublicCatalogItem(
  item: PalletItem,
  stores: StoreLocation[]
): PublicCatalogItem | null {
  if (item.status !== 'Active') return null;
  const qty = Math.max(0, Number(item.quantity) || 0);
  if (qty <= 0 || !item.name?.trim()) return null;

  const { location, storeSubtitle } = resolveFriendlyLocation(item.boothNumber, stores);
  const firstImg = getRenderableImageSrc(parseImageUrls(item.imageUrl)[0]);

  return {
    id: item.id,
    name: item.name.trim(),
    description: (item.description || '').trim(),
    modelNumber: (item.modelNumber || '').trim(),
    condition: (item.condition || 'New').trim(),
    resaleValue: Math.max(0, Number(item.resaleValue) || 0),
    quantity: qty,
    imageUrl: firstImg,
    boothNumber: normalizeBoothNumber(item.boothNumber),
    location,
    storeSubtitle,
    facebookUrl: (item.facebookUrl || '').trim(),
  };
}

function buildPublicCatalogUrl(storeSlug?: string): string {
  if (typeof window === 'undefined') {
    return storeSlug ? `?catalog=1&store=${storeSlug}` : '?catalog=1';
  }
  const url = new URL(window.location.href);
  url.searchParams.set('catalog', '1');
  if (storeSlug) url.searchParams.set('store', storeSlug);
  else url.searchParams.delete('store');
  return url.toString();
}

export function PublicCustomerCatalog({ onExitCatalog }: PublicCustomerCatalogProps) {
  const { items, stores, settings } = useInventory();
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [locationFilter, setLocationFilter] = useState<string>(() => {
    if (typeof window === 'undefined') return 'All Locations';
    const s = (new URLSearchParams(window.location.search).get('store') || '').toLowerCase();
    if (s === 'crawfordsville' || s === 'cra' || s === '713-cra') return 'Crawfordsville';
    if (s === 'lafayette' || s === 'laf' || s === '713-laf') return 'Lafayette';
    if (s === 'pickup' || s === 'local') return 'Local Pickup';
    return 'All Locations';
  });
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const catalogItems = useMemo(() => {
    const out: PublicCatalogItem[] = [];
    for (const raw of items) {
      const clean = sanitizeToPublicCatalogItem(raw, stores);
      if (clean) out.push(clean);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [items, stores]);

  const locationOptions = useMemo(() => {
    const set = new Set<string>(['All Locations', 'Crawfordsville', 'Lafayette', 'Local Pickup']);
    catalogItems.forEach((it) => set.add(it.location));
    return Array.from(set);
  }, [catalogItems]);

  const filtered = useMemo(() => {
    const tokens = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return catalogItems.filter((it) => {
      if (locationFilter !== 'All Locations' && it.location !== locationFilter) return false;
      if (tokens.length === 0) return true;
      const hay = `${it.name} ${it.modelNumber} ${it.description} ${it.condition} ${it.location}`.toLowerCase();
      return tokens.every((tok) =>
        expandCatalogSearchToken(tok).some((v) => hay.includes(v))
      );
    });
  }, [catalogItems, searchQuery, locationFilter]);

  return (
    <div className="min-h-dvh bg-[#0b1020] text-slate-100">
      <header className="bg-[#11182c] border-b border-slate-800 px-4 sm:px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
              <Store className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{settings.businessName || 'Neon Pallets'} · Live Available Stock</span>
            </div>
            <h1 className="text-2xl font-bold text-white mt-0.5">
              {locationFilter === 'All Locations'
                ? 'Customer Inventory Catalog'
                : `${locationFilter} — Available Stock`}
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="px-3 py-1.5 rounded-full bg-lime-500/15 border border-lime-400/30 text-lime-300 text-xs font-bold">
              {catalogItems.length} Items In Stock
            </span>
            {onExitCatalog && (
              <button
                type="button"
                onClick={onExitCatalog}
                className="touch-target px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Exit Catalog</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="sticky top-0 z-20 bg-[#0b1020]/95 backdrop-blur border-b border-slate-800 px-4 sm:px-6 py-3">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row gap-3 md:items-center justify-between">
          <div className="relative flex-1 max-w-xl">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tools, model #, brand, or condition..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {locationOptions.map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => setLocationFilter(loc)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border cursor-pointer ${
                  locationFilter === loc
                    ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                    : 'bg-slate-900 text-slate-300 border-slate-700'
                }`}
              >
                {loc}
              </button>
            ))}
          </div>
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
        {filtered.length === 0 ? (
          <div className="neon-panel rounded-2xl p-12 text-center space-y-2">
            <Package className="w-10 h-10 text-slate-500 mx-auto" aria-hidden="true" />
            <h2 className="text-base font-bold text-white">No matching items currently in stock</h2>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((item) => {
              const isExp = expandedId === item.id;
              const safeFacebookUrl = sanitizeExternalUrl(item.facebookUrl);
              return (
                <article
                  key={item.id}
                  className="neon-panel rounded-2xl overflow-hidden flex flex-col"
                >
                  <div className="relative aspect-[4/3] bg-slate-900">
                    {item.imageUrl ? (
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 text-xs">
                        <Package className="w-8 h-8 mb-1 opacity-60" aria-hidden="true" />
                        <span>In Stock</span>
                      </div>
                    )}
                    <span className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-slate-950/85 text-cyan-200 text-[11px] font-bold inline-flex items-center gap-1">
                      <MapPin className="w-3 h-3" aria-hidden="true" />
                      {item.location}
                    </span>
                    <span className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-full bg-slate-950/85 text-white text-[11px] font-bold">
                      Qty: {item.quantity}
                    </span>
                  </div>

                  <div className="p-4 flex-1 flex flex-col space-y-2">
                    <h2 className="text-sm font-bold text-white line-clamp-2">{item.name}</h2>
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-400/30">
                        {item.condition}
                      </span>
                      {item.modelNumber && (
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono inline-flex items-center gap-1">
                          <Tag className="w-3 h-3" aria-hidden="true" />
                          {item.modelNumber}
                        </span>
                      )}
                    </div>

                    {item.description && (
                      <div>
                        <p className={`text-xs text-slate-400 ${isExp ? '' : 'line-clamp-2'}`}>
                          {item.description}
                        </p>
                        {item.description.length > 80 && (
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExp ? null : item.id)}
                            className="text-[11px] text-cyan-300 hover:underline mt-0.5 cursor-pointer"
                          >
                            {isExp ? 'Show less' : 'Read more'}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="mt-auto pt-3 border-t border-slate-800 flex items-center justify-between">
                      <div>
                        <div className="text-[10px] uppercase text-slate-400">Asking Price</div>
                        <div className="text-lg font-black text-lime-300">
                          {item.resaleValue > 0 ? `$${item.resaleValue.toFixed(2)}` : 'Message for Price'}
                        </div>
                      </div>
                      {safeFacebookUrl && (
                        <a
                          href={safeFacebookUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-cyan-300 hover:underline inline-flex items-center gap-1"
                        >
                          <span>Listing</span>
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}

export default function CustomerInquiryModal({ isOpen, onClose }: CustomerInquiryModalProps) {
  const { items, stores, settings } = useInventory();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [activeTab, setActiveTab] = useState<'reply' | 'catalog'>('reply');
  const [customerMessage, setCustomerMessage] = useState<string>('');
  const [replyText, setReplyText] = useState<string>('');
  const [matchedItems, setMatchedItems] = useState<PublicCatalogItem[]>([]);
  const [includeCatalogLink, setIncludeCatalogLink] = useState<boolean>(true);
  const [copiedReply, setCopiedReply] = useState<boolean>(false);
  const [copiedUrlKey, setCopiedUrlKey] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  const publicItems = useMemo(() => {
    const out: PublicCatalogItem[] = [];
    for (const it of items) {
      const clean = sanitizeToPublicCatalogItem(it, stores);
      if (clean) out.push(clean);
    }
    return out;
  }, [items, stores]);

  const handleMatchAndDraft = useCallback(() => {
    const raw = customerMessage.trim();
    if (!raw) return;

    const stopWords = new Set([
      'hi', 'hello', 'hey', 'do', 'you', 'still', 'have', 'any', 'the', 'for', 'at', 'in',
      'is', 'this', 'available', 'what', 'are', 'prices', 'price', 'how', 'much', 'or', 'and',
    ]);

    const queryTokens = raw
      .toLowerCase()
      .replace(/[^a-z0-9-\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !stopWords.has(t));

    const scored = publicItems
      .map((item) => {
        const hay = `${item.name} ${item.modelNumber} ${item.description} ${item.location} ${item.boothNumber}`.toLowerCase();
        let hits = 0;
        for (const tok of queryTokens) {
          const variants = expandCatalogSearchToken(tok);
          if (variants.some((v) => hay.includes(v))) hits++;
        }
        return { item, hits };
      })
      .filter((s) => s.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 8)
      .map((s) => s.item);

    setMatchedItems(scored);

    if (scored.length === 0) {
      const lines = [
        `Hi! Thanks for reaching out to ${settings.businessName || 'Neon Pallets'}.`,
        `I checked our current in-stock booth inventory and don't see an exact match for that request right now.`,
      ];
      if (includeCatalogLink) {
        lines.push(`\nFeel free to browse our live available stock anytime:\n${buildPublicCatalogUrl()}`);
      }
      setReplyText(lines.join('\n'));
      return;
    }

    const bullets = scored.map((m) => {
      const priceStr = m.resaleValue > 0 ? `$${m.resaleValue.toFixed(2)}` : 'Message for price';
      const linkNote = m.facebookUrl ? ` (${m.facebookUrl})` : '';
      return `• ${m.name} — ${priceStr} (${m.quantity} avail · ${m.location}${m.boothNumber ? ` Booth #${m.boothNumber}` : ''})${linkNote}`;
    });

    const lines = [
      `Hi! Yes, we currently have these in stock:`,
      '',
      ...bullets,
      '',
      `First come, first served — let me know which one you'd like to grab!`,
    ];
    if (includeCatalogLink) {
      lines.push(`\nBrowse all available stock here: ${buildPublicCatalogUrl()}`);
    }
    setReplyText(lines.join('\n'));
  }, [customerMessage, publicItems, includeCatalogLink, settings.businessName]);

  const handlePaste = async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) setCustomerMessage(txt);
    } catch {
      // Clipboard blocked
    }
  };

  const handleCopyReply = async () => {
    if (!replyText) return;
    await navigator.clipboard.writeText(replyText);
    setCopiedReply(true);
    setTimeout(() => setCopiedReply(false), 2000);
  };

  const handleCopyUrl = async (url: string, key: string) => {
    await navigator.clipboard.writeText(url);
    setCopiedUrlKey(key);
    setTimeout(() => setCopiedUrlKey(null), 2000);
  };

  const handleDownloadSafeJson = () => {
    const blob = new Blob([JSON.stringify(publicItems, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `neon-pallets-public-catalog-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!isOpen) return null;

  const catalogUrls = [
    { key: 'all', label: 'All Locations', url: buildPublicCatalogUrl() },
    { key: 'cra', label: 'Crawfordsville', url: buildPublicCatalogUrl('crawfordsville') },
    { key: 'laf', label: 'Lafayette', url: buildPublicCatalogUrl('lafayette') },
    { key: 'pickup', label: 'Local Pickup', url: buildPublicCatalogUrl('pickup') },
  ];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="customer-inquiry-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(100dvw-0.75rem,56rem)] max-h-[94dvh] rounded-2xl border border-cyan-500/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 h-full min-w-0">
        <header className="px-4 sm:px-6 py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-400/30 text-cyan-300 shrink-0">
              <MessageSquare className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id="customer-inquiry-modal-title" className="text-base sm:text-lg font-bold text-white truncate">
                Customer Inquiry Matcher &amp; Public Catalog
              </h1>
              <p className="text-xs text-slate-400 truncate">
                Searches {publicItems.length} Active items — strictly strips Cost Basis, Pallet ID, &amp; Audit Notes
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="touch-target p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            aria-label="Close Customer Inquiry Tool"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div
          role="tablist"
          aria-label="Inquiry tool tabs"
          className="px-4 sm:px-6 py-2.5 bg-[#0f172a] border-b border-slate-800 flex gap-2 overflow-x-auto shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'reply'}
            onClick={() => setActiveTab('reply')}
            className={`flex-none px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer whitespace-nowrap ${
              activeTab === 'reply'
                ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Buyer Message Matcher</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'catalog'}
            onClick={() => setActiveTab('catalog')}
            className={`flex-none px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer whitespace-nowrap ${
              activeTab === 'catalog'
                ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Shareable Public Catalog</span>
          </button>
        </div>

        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
          {activeTab === 'reply' ? (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="buyer-msg-box" className="text-xs font-bold text-slate-300">
                    Paste Buyer Message
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePaste()}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-cyan-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Paste</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomerMessage('');
                        setReplyText('');
                        setMatchedItems([]);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Clear</span>
                    </button>
                  </div>
                </div>

                <textarea
                  id="buyer-msg-box"
                  rows={3}
                  value={customerMessage}
                  onChange={(e) => setCustomerMessage(e.target.value)}
                  placeholder='e.g. "Hi, do you still have any Milwaukee drills or faucets at Lafayette?"'
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 p-3 text-xs text-white"
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeCatalogLink}
                      onChange={(e) => setIncludeCatalogLink(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>Include shareable catalog link in reply</span>
                  </label>
                  <button
                    type="button"
                    disabled={!customerMessage.trim()}
                    onClick={handleMatchAndDraft}
                    className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-40 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" aria-hidden="true" />
                    <span>Match Stock &amp; Draft Reply</span>
                  </button>
                </div>
              </div>

              {replyText && (
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-lime-300">
                      Buyer-Safe Draft Reply (Editable)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyReply()}
                      className="px-3.5 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {copiedReply ? (
                        <>
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Copy Reply</span>
                        </>
                      )}
                    </button>
                  </div>
                  <textarea
                    rows={6}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 p-3 text-xs text-slate-100"
                  />
                </div>
              )}

              {matchedItems.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {matchedItems.map((m) => (
                    <div
                      key={m.id}
                      className="p-3 rounded-xl bg-[#11182c] border border-slate-800 flex gap-3 items-center"
                    >
                      {m.imageUrl ? (
                        <img
                          src={m.imageUrl}
                          alt={m.name}
                          className="w-12 h-12 rounded-lg object-cover shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-lg bg-slate-900 flex items-center justify-center shrink-0">
                          <Package className="w-5 h-5 text-slate-500" aria-hidden="true" />
                        </div>
                      )}
                      <div className="min-w-0 text-xs">
                        <div className="font-bold text-white truncate">{m.name}</div>
                        <div className="text-lime-300 font-mono">
                          ${m.resaleValue.toFixed(2)} · Qty {m.quantity} · {m.location}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold text-white">
                  Shareable Public-Safe Catalog Links (`?catalog=1`)
                </h2>
                <p className="text-slate-400">
                  Contains only Active items with Asking Price, Condition, Qty, &amp; Booth Location — private Cost Basis, Pallet IDs, &amp; Audit Notes are completely stripped.
                </p>

                <div className="space-y-2">
                  {catalogUrls.map((c) => (
                    <div
                      key={c.key}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-cyan-200">{c.label}</div>
                        <div className="font-mono text-[11px] text-slate-400 truncate">
                          {c.url}
                        </div>
                      </div>
                      <div className="flex gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(c.url, c.key)}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold cursor-pointer"
                        >
                          {copiedUrlKey === c.key ? 'Copied!' : 'Copy'}
                        </button>
                        <button
                          type="button"
                          onClick={() => window.open(c.url, '_blank', 'noopener,noreferrer')}
                          className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold cursor-pointer"
                        >
                          Preview
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={handleDownloadSafeJson}
                    className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold cursor-pointer"
                  >
                    Export Public-Safe Catalog JSON ({publicItems.length} items)
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
