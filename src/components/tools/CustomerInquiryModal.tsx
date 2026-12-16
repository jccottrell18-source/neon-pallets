import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  MapPin,
  MessageSquare,
  Package,
  RefreshCw,
  Search,
  Share2,
  Sparkles,
  Store,
  Tag,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import { sanitizeExternalUrl } from '../../utils/imageUtils';
import {
  buildPublicCatalogPayload,
  buildWordPressEmbedHtml,
  compressCatalogImageForWeb,
  DEFAULT_LIVE_CATALOG_WEB_URL,
  DEFAULT_PUBLIC_CATALOG_REPO,
  DEFAULT_STOREFRONT_NAME,
  loadGitHubPublishToken,
  loadPublicCatalogPrefs,
  parsePublishedCatalogJson,
  publishCatalogToGitHub,
  sanitizeItemForPublicCatalog,
  saveGitHubPublishToken,
  savePublicCatalogPrefs,
  type PublicCatalogItem,
  type PublicCatalogPayload,
} from '../../utils/publicCatalog';

export interface CustomerInquiryModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface PublicCustomerCatalogProps {
  onExitCatalog?: () => void;
  embedMode?: boolean;
}

export type FriendlyLocationFilter =
  | 'All Locations'
  | 'Crawfordsville'
  | 'Lafayette'
  | 'Local Pickup';

type CatalogSortMode = 'name' | 'price_asc' | 'price_desc';
type CatalogViewMode = 'list' | 'grid';

const CATALOG_SYNONYM_GROUPS: string[][] = [
  ['knife', 'knives', 'blade', 'blades', 'cutter', 'cutters', 'utility knife'],
  ['sawzall', 'reciprocating', 'recip', 'hackzall'],
  ['skilsaw', 'circular saw'],
  ['dremel', 'rotary'],
  ['sander', 'sanders', 'orbital', 'polisher'],
  ['grinder', 'grinders', 'cut-off', 'cutoff'],
  ['vac', 'vacuum', 'shop vac'],
  ['drill', 'driver', 'impact'],
  ['chainsaw', 'chain saw', 'pole saw'],
  ['mower', 'lawn mower', 'trimmer', 'weed eater', 'edger'],
  ['battery', 'batteries', 'charger', 'pack'],
  ['light', 'flashlight', 'lantern', 'work light', 'floodlight'],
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

function getSafeFeedUrlFromQuery(): string {
  if (typeof window === 'undefined') return '';
  const raw = (new URLSearchParams(window.location.search).get('feed') || '').trim();
  if (!raw) return '';
  if (raw.startsWith('./') || raw.startsWith('/')) return raw;
  const safe = sanitizeExternalUrl(raw);
  return safe && safe.startsWith('https://') ? safe : '';
}

function formatUpdatedDate(iso: string | undefined): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function PublicCustomerCatalog({
  onExitCatalog,
  embedMode = false,
}: PublicCustomerCatalogProps) {
  const { items, stores, settings, isHydrated } = useInventory();
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<CatalogSortMode>('name');
  const [viewMode, setViewMode] = useState<CatalogViewMode>(() => {
    if (typeof window === 'undefined') return 'grid';
    const param = (new URLSearchParams(window.location.search).get('view') || '').toLowerCase();
    if (param === 'list') return 'list';
    if (param === 'grid') return 'grid';
    return window.innerWidth < 640 ? 'list' : 'grid';
  });
  const [familyFilter, setFamilyFilter] = useState<string>('All Categories');
  const [locationFilter, setLocationFilter] = useState<string>(() => {
    if (typeof window === 'undefined') return 'All Locations';
    const s = (new URLSearchParams(window.location.search).get('store') || '').toLowerCase();
    if (s === 'crawfordsville' || s === 'cra' || s === '713-cra') return 'Crawfordsville';
    if (s === 'lafayette' || s === 'laf' || s === '713-laf') return 'Lafayette';
    if (s === 'pickup' || s === 'local') return 'Local Pickup';
    return 'All Locations';
  });
  const [hideBackstockFromUrl] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('hidebackstock') === '1';
  });
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Remote published catalog feed (loaded automatically in WordPress embed mode OR on customers' browsers)
  const [remotePayload, setRemotePayload] = useState<PublicCatalogPayload | null>(null);
  const [remoteLoading, setRemoteLoading] = useState<boolean>(embedMode);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  const localCatalogItems = useMemo(() => {
    const out: PublicCatalogItem[] = [];
    for (const raw of items) {
      const clean = sanitizeItemForPublicCatalog(raw, stores, {
        hideBackstock: hideBackstockFromUrl,
      });
      if (clean) out.push(clean);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [items, stores, hideBackstockFromUrl]);

  const explicitFeedUrl = useMemo(() => getSafeFeedUrlFromQuery(), []);
  const shouldUseRemoteFeed =
    embedMode || Boolean(explicitFeedUrl) || (isHydrated && localCatalogItems.length === 0);

  const fetchPublishedFeed = useCallback(async () => {
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const baseFeed = explicitFeedUrl || './catalog.json';
      const sep = baseFeed.includes('?') ? '&' : '?';
      // 1-minute cache bucket so shoppers get fast loads and fresh publishes within ~60s
      const res = await fetch(`${baseFeed}${sep}v=${Math.floor(Date.now() / 60_000)}`, {
        cache: 'no-cache',
      });
      if (!res.ok) {
        throw new Error(`Catalog feed unavailable (${res.status})`);
      }
      const json = (await res.json()) as unknown;
      const parsed = parsePublishedCatalogJson(json);
      if (!parsed) {
        throw new Error('Published catalog file is invalid.');
      }
      setRemotePayload(parsed);
    } catch (err) {
      setRemoteError(
        err instanceof Error ? err.message : 'Unable to load published inventory catalog right now.'
      );
    } finally {
      setRemoteLoading(false);
    }
  }, [explicitFeedUrl]);

  useEffect(() => {
    if (!shouldUseRemoteFeed) return;
    void fetchPublishedFeed();
  }, [shouldUseRemoteFeed, fetchPublishedFeed]);

  const catalogItems = useMemo(() => {
    const source = shouldUseRemoteFeed ? remotePayload?.items || [] : localCatalogItems;
    if (!hideBackstockFromUrl) return source;
    return source.filter((it) => it.location !== 'Local Pickup');
  }, [shouldUseRemoteFeed, remotePayload, localCatalogItems, hideBackstockFromUrl]);

  const storefrontName = useMemo(() => {
    if (shouldUseRemoteFeed && remotePayload?.businessName) {
      return remotePayload.businessName;
    }
    const name = settings.businessName?.trim();
    if (name && name.toLowerCase() !== 'neon pallets') return name;
    return DEFAULT_STOREFRONT_NAME;
  }, [shouldUseRemoteFeed, remotePayload?.businessName, settings.businessName]);

  const totalAvailableUnits = useMemo(
    () => catalogItems.reduce((sum, it) => sum + Math.max(1, it.quantity), 0),
    [catalogItems]
  );

  const locationOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of catalogItems) {
      counts.set(it.location, (counts.get(it.location) || 0) + 1);
    }
    const ordered: Array<{ label: string; count: number }> = [
      { label: 'All Locations', count: catalogItems.length },
    ];
    for (const preferred of ['Crawfordsville', 'Lafayette', 'Local Pickup']) {
      const c = counts.get(preferred) || 0;
      if (c > 0 || locationFilter === preferred) {
        ordered.push({ label: preferred, count: c });
        counts.delete(preferred);
      }
    }
    for (const [loc, c] of Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      ordered.push({ label: loc, count: c });
    }
    return ordered;
  }, [catalogItems, locationFilter]);

  const familyOptions = useMemo(() => {
    const scoped =
      locationFilter === 'All Locations'
        ? catalogItems
        : catalogItems.filter((it) => it.location === locationFilter);
    const counts = new Map<string, number>();
    for (const it of scoped) {
      const fam = it.family || 'Other / General';
      counts.set(fam, (counts.get(fam) || 0) + 1);
    }
    return [
      { label: 'All Categories', count: scoped.length },
      ...Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([label, count]) => ({ label, count })),
    ];
  }, [catalogItems, locationFilter]);

  const filtered = useMemo(() => {
    const tokens = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matched = catalogItems.filter((it) => {
      if (locationFilter !== 'All Locations' && it.location !== locationFilter) return false;
      if (familyFilter !== 'All Categories' && (it.family || 'Other / General') !== familyFilter) {
        return false;
      }
      if (tokens.length === 0) return true;
      const hay =
        `${it.name} ${it.modelNumber} ${it.description} ${it.condition} ${it.location} ${it.storeSubtitle} ${it.family} ${it.type}`.toLowerCase();
      return tokens.every((tok) => expandCatalogSearchToken(tok).some((v) => hay.includes(v)));
    });

    if (sortBy === 'price_asc') {
      return [...matched].sort((a, b) => {
        const pa = a.resaleValue > 0 ? a.resaleValue : Number.MAX_SAFE_INTEGER;
        const pb = b.resaleValue > 0 ? b.resaleValue : Number.MAX_SAFE_INTEGER;
        return pa - pb || a.name.localeCompare(b.name);
      });
    }
    if (sortBy === 'price_desc') {
      return [...matched].sort((a, b) => b.resaleValue - a.resaleValue || a.name.localeCompare(b.name));
    }
    return [...matched].sort((a, b) => a.name.localeCompare(b.name));
  }, [catalogItems, searchQuery, locationFilter, familyFilter, sortBy]);

  // Never expose an Exit button into the admin app when embedded or viewing published public feed
  const showExitButton = Boolean(onExitCatalog) && !embedMode && !shouldUseRemoteFeed;
  const updatedLabel = formatUpdatedDate(remotePayload?.publishedAt);

  return (
    <div className="min-h-dvh bg-[#0b1020] text-slate-100">
      <header className="bg-[#11182c] border-b border-slate-800 px-4 sm:px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex flex-wrap items-center gap-1.5">
              <Store className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{storefrontName} · In-Stock Inventory</span>
              {updatedLabel && (
                <span className="text-[11px] font-normal normal-case text-slate-400">
                  · Updated {updatedLabel}
                </span>
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-white mt-0.5 truncate">
              {locationFilter === 'All Locations'
                ? 'Available Tools & Wholesale Stock'
                : `${locationFilter} — Available Stock`}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="px-3 py-1.5 rounded-full bg-lime-500/15 border border-lime-400/30 text-lime-300 text-xs font-bold">
              {catalogItems.length} Active Item{catalogItems.length === 1 ? '' : 's'} ·{' '}
              {totalAvailableUnits} Units
            </span>
            {showExitButton && (
              <button
                type="button"
                onClick={onExitCatalog}
                className="touch-target px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Exit Preview</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="sticky top-0 z-20 bg-[#0b1020]/95 backdrop-blur border-b border-slate-800 px-4 sm:px-6 py-3 space-y-2.5">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row gap-2.5 md:items-center justify-between">
          <div className="relative flex-1 max-w-xl">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tools, brand, model #, category, or store..."
              aria-label="Search available inventory"
              className="w-full pl-9 pr-9 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white placeholder:text-slate-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by store location">
              {locationOptions.map((loc) => (
                <button
                  key={loc.label}
                  type="button"
                  onClick={() => {
                    setLocationFilter(loc.label);
                    setFamilyFilter('All Categories');
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold border cursor-pointer transition-colors ${
                    locationFilter === loc.label
                      ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                      : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  {loc.label} <span className="opacity-75">({loc.count})</span>
                </button>
              ))}
            </div>

            <select
              aria-label="Sort inventory"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as CatalogSortMode)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              <option value="name">Sort: A–Z</option>
              <option value="price_asc">Price: Low → High</option>
              <option value="price_desc">Price: High → Low</option>
            </select>

            <div
              role="group"
              aria-label="Catalog view mode"
              className="inline-flex items-center rounded-xl bg-slate-900 border border-slate-700 p-0.5 shrink-0"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  viewMode === 'list'
                    ? 'bg-cyan-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <List className="w-3.5 h-3.5" aria-hidden="true" />
                <span>List</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-cyan-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Grid</span>
              </button>
            </div>
          </div>
        </div>

        {/* Category / Product Family Filter Bar */}
        {familyOptions.length > 2 && (
          <div className="max-w-7xl mx-auto flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0 mr-0.5" aria-hidden="true" />
            {familyOptions.map((fam) => (
              <button
                key={fam.label}
                type="button"
                onClick={() => setFamilyFilter(fam.label)}
                className={`flex-none px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer whitespace-nowrap ${
                  familyFilter === fam.label
                    ? 'bg-violet-500/25 border-violet-400 text-violet-100'
                    : 'bg-slate-900/80 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {fam.label} ({fam.count})
              </button>
            ))}
          </div>
        )}
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-5">
        {remoteLoading && catalogItems.length === 0 ? (
          <div className="neon-panel rounded-2xl p-12 text-center space-y-2">
            <Loader2 className="w-8 h-8 text-cyan-400 animate-spin mx-auto" aria-hidden="true" />
            <h2 className="text-sm font-bold text-white">Loading available inventory...</h2>
          </div>
        ) : remoteError && catalogItems.length === 0 ? (
          <div className="neon-panel rounded-2xl p-10 text-center space-y-3">
            <Package className="w-10 h-10 text-amber-400 mx-auto" aria-hidden="true" />
            <h2 className="text-base font-bold text-white">Inventory catalog is updating</h2>
            <p className="text-xs text-slate-400 max-w-md mx-auto">{remoteError}</p>
            <button
              type="button"
              onClick={() => void fetchPublishedFeed()}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="neon-panel rounded-2xl p-12 text-center space-y-3">
            <Package className="w-10 h-10 text-slate-500 mx-auto" aria-hidden="true" />
            <h2 className="text-base font-bold text-white">No matching items currently in stock</h2>
            {(searchQuery || locationFilter !== 'All Locations' || familyFilter !== 'All Categories') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setLocationFilter('All Locations');
                  setFamilyFilter('All Categories');
                }}
                className="px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-200 text-xs font-bold cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span>
                Showing <strong className="text-white">{filtered.length}</strong> of{' '}
                {catalogItems.length} active item{catalogItems.length === 1 ? '' : 's'}
                {viewMode === 'list' && (
                  <span className="text-cyan-300/90"> · Tap any item to view photo &amp; details</span>
                )}
              </span>
              <span>First come, first served · Prices reflect in-store asking price</span>
            </div>

            {viewMode === 'list' ? (
              <div className="neon-panel rounded-2xl overflow-hidden divide-y divide-slate-800/80">
                {filtered.map((item) => {
                  const isExp = expandedId === item.id;
                  const safeFacebookUrl = sanitizeExternalUrl(item.facebookUrl);
                  return (
                    <article key={item.id} className={isExp ? 'bg-slate-900/60' : 'hover:bg-slate-800/35 transition-colors'}>
                      <button
                        type="button"
                        aria-expanded={isExp}
                        onClick={() => setExpandedId(isExp ? null : item.id)}
                        className="w-full px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-bold text-white leading-snug line-clamp-2">
                            {item.name}
                          </div>
                          {!isExp && item.description && (
                            <p className="text-xs text-slate-400 truncate mt-0.5">
                              {item.description}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] mt-1">
                            <span className="text-cyan-300 font-semibold inline-flex items-center gap-0.5">
                              <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                              {item.location}
                            </span>
                            <span className="text-slate-500">·</span>
                            <span className="text-slate-300 font-mono">Qty {item.quantity}</span>
                            <span className="text-slate-500">·</span>
                            <span className="text-amber-200/90">{item.condition}</span>
                            {item.imageUrl && (
                              <>
                                <span className="text-slate-500">·</span>
                                <span className="text-violet-300 inline-flex items-center gap-0.5 font-semibold">
                                  <Camera className="w-3 h-3 shrink-0" aria-hidden="true" />
                                  Photo
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0 flex items-center gap-2">
                          <div className="text-right">
                            <div className="text-base sm:text-lg font-black text-lime-300 tabular-nums">
                              {item.resaleValue > 0 ? `$${item.resaleValue.toFixed(2)}` : 'Message'}
                            </div>
                          </div>
                          {isExp ? (
                            <ChevronUp className="w-4 h-4 text-cyan-300 shrink-0" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                          )}
                        </div>
                      </button>

                      {isExp && (
                        <div className="px-3.5 sm:px-4 pb-4 pt-3 bg-slate-950/60 border-t border-slate-800/80 flex flex-col sm:flex-row gap-3.5">
                          <div className="w-full sm:w-52 shrink-0 rounded-xl overflow-hidden bg-slate-900 border border-slate-800 aspect-[4/3]">
                            {item.imageUrl ? (
                              <img
                                src={item.imageUrl}
                                alt={item.name}
                                loading="lazy"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 text-xs gap-1">
                                <Package className="w-7 h-7 opacity-60" aria-hidden="true" />
                                <span>No photo uploaded yet</span>
                              </div>
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-2 text-xs">
                            <div className="flex flex-wrap gap-1.5 text-[11px]">
                              <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-400/30">
                                {item.condition}
                              </span>
                              {item.type && (
                                <span className="px-2 py-0.5 rounded bg-violet-500/15 text-violet-200 border border-violet-400/30">
                                  {item.type}
                                </span>
                              )}
                              {item.modelNumber && (
                                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono inline-flex items-center gap-1">
                                  <Tag className="w-3 h-3" aria-hidden="true" />
                                  {item.modelNumber}
                                </span>
                              )}
                            </div>

                            <div className="text-cyan-200 flex items-center gap-1.5 font-semibold">
                              <Store className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>{item.storeSubtitle}</span>
                              <span className="text-slate-500">·</span>
                              <span className="text-white font-mono">Qty {item.quantity} avail</span>
                            </div>

                            {item.description && (
                              <p className="text-slate-300 leading-relaxed whitespace-pre-line">
                                {item.description}
                              </p>
                            )}

                            <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                              <span className="text-slate-400">
                                Sale Price:{' '}
                                <strong className="text-lime-300 text-sm font-black tabular-nums">
                                  {item.resaleValue > 0
                                    ? `$${item.resaleValue.toFixed(2)}`
                                    : 'Message for Price'}
                                </strong>
                              </span>
                              {safeFacebookUrl && (
                                <a
                                  href={safeFacebookUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-3 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/25 font-bold inline-flex items-center gap-1"
                                >
                                  <span>View Listing</span>
                                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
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
                          <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 text-xs gap-1">
                            <Package className="w-8 h-8 opacity-60" aria-hidden="true" />
                            <span>{item.type || 'In Stock'}</span>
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
                          {item.type && (
                            <span className="px-2 py-0.5 rounded bg-violet-500/15 text-violet-200 border border-violet-400/30">
                              {item.type}
                            </span>
                          )}
                          {item.modelNumber && (
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono inline-flex items-center gap-1">
                              <Tag className="w-3 h-3" aria-hidden="true" />
                              {item.modelNumber}
                            </span>
                          )}
                        </div>

                        <div className="text-[11px] text-cyan-200/85 flex items-center gap-1">
                          <Store className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{item.storeSubtitle}</span>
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

                        <div className="mt-auto pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                          <div>
                            <div className="text-[10px] uppercase text-slate-400">Sale Price</div>
                            <div className="text-lg font-black text-lime-300 tabular-nums">
                              {item.resaleValue > 0
                                ? `$${item.resaleValue.toFixed(2)}`
                                : 'Message for Price'}
                            </div>
                          </div>
                          {safeFacebookUrl && (
                            <a
                              href={safeFacebookUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs text-cyan-300 hover:underline inline-flex items-center gap-1 shrink-0"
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
          </>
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

  // Public Catalog & WordPress Embed state
  const initialPrefs = useMemo(
    () => loadPublicCatalogPrefs(settings.businessName),
    [settings.businessName]
  );
  const [storefrontName, setStorefrontName] = useState<string>(initialPrefs.businessName);
  const [liveCatalogUrl, setLiveCatalogUrl] = useState<string>(initialPrefs.liveCatalogUrl);
  const [hideBackstock, setHideBackstock] = useState<boolean>(initialPrefs.hideBackstock);
  const [publishRepo, setPublishRepo] = useState<string>(initialPrefs.repo);
  const [githubToken, setGithubToken] = useState<string>(() => loadGitHubPublishToken());
  const [showTokenSetup, setShowTokenSetup] = useState<boolean>(false);
  const [lastPublishedAt, setLastPublishedAt] = useState<string | undefined>(
    initialPrefs.lastPublishedAt
  );
  const [embedStoreScope, setEmbedStoreScope] = useState<string>('');
  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [publishNotice, setPublishNotice] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  const publicItems = useMemo(() => {
    const out: PublicCatalogItem[] = [];
    for (const it of items) {
      const clean = sanitizeItemForPublicCatalog(it, stores, { hideBackstock });
      if (clean) out.push(clean);
    }
    return out;
  }, [items, stores, hideBackstock]);

  const publicUnitCount = useMemo(
    () => publicItems.reduce((sum, it) => sum + Math.max(1, it.quantity), 0),
    [publicItems]
  );

  const persistPrefs = useCallback(
    (
      overrides?: Partial<{
        businessName: string;
        liveCatalogUrl: string;
        hideBackstock: boolean;
        repo: string;
        lastPublishedAt: string;
        lastPublishedListings: number;
        lastPublishedUnits: number;
      }>
    ) => {
      savePublicCatalogPrefs({
        businessName: overrides?.businessName ?? storefrontName,
        liveCatalogUrl: overrides?.liveCatalogUrl ?? liveCatalogUrl,
        hideBackstock: overrides?.hideBackstock ?? hideBackstock,
        repo: overrides?.repo ?? publishRepo,
        lastPublishedAt: overrides?.lastPublishedAt ?? lastPublishedAt,
        lastPublishedListings: overrides?.lastPublishedListings,
        lastPublishedUnits: overrides?.lastPublishedUnits,
      });
    },
    [storefrontName, liveCatalogUrl, hideBackstock, publishRepo, lastPublishedAt]
  );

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
        const hay =
          `${item.name} ${item.modelNumber} ${item.description} ${item.location} ${item.boothNumber} ${item.family} ${item.type}`.toLowerCase();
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
    const liveLink = sanitizeExternalUrl(liveCatalogUrl) || DEFAULT_LIVE_CATALOG_WEB_URL;

    if (scored.length === 0) {
      const lines = [
        `Hi! Thanks for reaching out to ${storefrontName || DEFAULT_STOREFRONT_NAME}.`,
        `I checked our current in-stock booth inventory and don't see an exact match for that request right now.`,
      ];
      if (includeCatalogLink) {
        lines.push(`\nFeel free to browse our live available stock anytime:\n${liveLink}`);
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
      lines.push(`\nBrowse all available stock here: ${liveLink}`);
    }
    setReplyText(lines.join('\n'));
  }, [customerMessage, publicItems, includeCatalogLink, storefrontName, liveCatalogUrl]);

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

  const handleCopyText = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedUrlKey(key);
    setTimeout(() => setCopiedUrlKey(null), 2000);
  };

  const handlePublishLiveCatalog = async () => {
    if (!githubToken.trim()) {
      setShowTokenSetup(true);
      setPublishNotice({
        tone: 'error',
        text: 'Paste your 1-time GitHub Fine-Grained Token below (Contents: Read & Write on neon-pallets) to enable 1-click live publishing.',
      });
      return;
    }

    setIsPublishing(true);
    setPublishNotice(null);
    try {
      saveGitHubPublishToken(githubToken);
      const payload = await buildPublicCatalogPayload(items, stores, {
        businessName: storefrontName,
        hideBackstock,
        compressImage: compressCatalogImageForWeb,
      });

      const res = await publishCatalogToGitHub({
        token: githubToken,
        payload,
        repo: publishRepo || DEFAULT_PUBLIC_CATALOG_REPO,
      });

      const nowIso = payload.publishedAt;
      setLastPublishedAt(nowIso);
      persistPrefs({
        lastPublishedAt: nowIso,
        lastPublishedListings: payload.totalListings,
        lastPublishedUnits: payload.totalUnits,
      });
      setPublishNotice({
        tone: 'ok',
        text: `Published ${payload.totalListings} active listings (${payload.totalUnits} units) to your live storefront! Your WordPress page on alphaassetsindiana.com will show the new stock within ~1 minute (${res.commitSha.slice(0, 7)}).`,
      });
    } catch (err) {
      setPublishNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to publish public catalog.',
      });
    } finally {
      setIsPublishing(false);
    }
  };

  const handleDownloadSafeJson = async () => {
    const payload = await buildPublicCatalogPayload(items, stores, {
      businessName: storefrontName,
      hideBackstock,
      compressImage: compressCatalogImageForWeb,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `catalog.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!isOpen) return null;

  const wpEmbedHtml = buildWordPressEmbedHtml({
    storeSlug: embedStoreScope || undefined,
    hideBackstock,
    businessName: storefrontName,
  });

  const resolvedLiveSiteUrl =
    sanitizeExternalUrl(liveCatalogUrl) || DEFAULT_LIVE_CATALOG_WEB_URL;

  const catalogUrls = [
    {
      key: 'live-site',
      label: 'Your Live Website Storefront (Share with Customers)',
      url: resolvedLiveSiteUrl,
    },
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
              <h1
                id="customer-inquiry-modal-title"
                className="text-base sm:text-lg font-bold text-white truncate"
              >
                Customer Inquiry &amp; WordPress Catalog
              </h1>
              <p className="text-xs text-slate-400 truncate">
                {publicItems.length} Active items ({publicUnitCount} units) — Cost Basis, Pallet IDs, &amp; Notes strictly stripped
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
            <Globe className="w-3.5 h-3.5" aria-hidden="true" />
            <span>WordPress Embed &amp; Publish</span>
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
              {/* 1. Publish Live Catalog Panel */}
              <div className="bg-[#11182c] border border-cyan-500/30 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                      <UploadCloud className="w-4 h-4 text-lime-300" aria-hidden="true" />
                      <span>Publish Live Storefront Catalog</span>
                    </h2>
                    <p className="text-slate-400 mt-0.5">
                      Publishes only <strong className="text-white">Active</strong> items with photo, condition, qty, store location, &amp; sale price. Cost basis, MSRP, pallet IDs, SKUs, &amp; notes are never included.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-lime-400/15 border border-lime-400/35 text-lime-300 font-mono text-[11px] font-bold shrink-0">
                    {publicItems.length} items · {publicUnitCount} units
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="catalog-storefront-name"
                      className="block text-[11px] font-bold text-slate-300 mb-1"
                    >
                      Storefront Display Name
                    </label>
                    <input
                      id="catalog-storefront-name"
                      type="text"
                      value={storefrontName}
                      onChange={(e) => {
                        setStorefrontName(e.target.value);
                        persistPrefs({ businessName: e.target.value });
                      }}
                      placeholder={DEFAULT_STOREFRONT_NAME}
                      className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
                    />
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={hideBackstock}
                        onChange={(e) => {
                          setHideBackstock(e.target.checked);
                          persistPrefs({ hideBackstock: e.target.checked });
                        }}
                        className="accent-cyan-400 w-4 h-4"
                      />
                      <span>Hide Unassigned Backstock (only show store booths)</span>
                    </label>
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="catalog-live-web-url"
                      className="block text-[11px] font-bold text-slate-300 mb-1"
                    >
                      Your Live Website Catalog Link (used for Copy &amp; Buyer Replies)
                    </label>
                    <div className="flex flex-wrap sm:flex-nowrap gap-2">
                      <input
                        id="catalog-live-web-url"
                        type="url"
                        value={liveCatalogUrl}
                        onChange={(e) => {
                          setLiveCatalogUrl(e.target.value);
                          persistPrefs({ liveCatalogUrl: e.target.value });
                        }}
                        placeholder={DEFAULT_LIVE_CATALOG_WEB_URL}
                        className="flex-1 min-w-0 rounded-xl bg-slate-900 border border-cyan-500/40 px-3 py-2 text-xs text-cyan-200 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCopyText(resolvedLiveSiteUrl, 'live-url-top')}
                        className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        {copiedUrlKey === 'live-url-top' ? (
                          <>
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Copy Link</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          window.open(resolvedLiveSiteUrl, '_blank', 'noopener,noreferrer')
                        }
                        className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Open</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Optional 1-Time GitHub Publish Token Setup */}
                <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-slate-200 font-semibold">
                      <KeyRound className="w-3.5 h-3.5 text-cyan-300" aria-hidden="true" />
                      <span>
                        1-Click Publish Token:{' '}
                        {githubToken.trim() ? (
                          <span className="text-lime-300">Saved on this device</span>
                        ) : (
                          <span className="text-amber-300">Not set yet (1-time 30s setup)</span>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowTokenSetup((v) => !v)}
                      className="text-cyan-300 hover:underline font-bold cursor-pointer"
                    >
                      {showTokenSetup ? 'Hide Token Settings' : 'Configure Token'}
                    </button>
                  </div>

                  {showTokenSetup && (
                    <div className="space-y-2 pt-1.5 border-t border-slate-800">
                      <p className="text-[11px] text-slate-400">
                        Stored strictly locally in this browser (never exported in Drive backups or public catalog). Create a free{' '}
                        <a
                          href="https://github.com/settings/personal-access-tokens/new"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-cyan-300 underline"
                        >
                          GitHub Fine-Grained Token
                        </a>{' '}
                        scoped ONLY to repository <code className="text-slate-200">{publishRepo}</code> with{' '}
                        <strong className="text-white">Contents: Read and write</strong>.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="password"
                          value={githubToken}
                          onChange={(e) => {
                            setGithubToken(e.target.value);
                            saveGitHubPublishToken(e.target.value);
                          }}
                          placeholder="github_pat_..."
                          aria-label="GitHub Fine-Grained Publish Token"
                          className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white font-mono"
                        />
                        <input
                          type="text"
                          value={publishRepo}
                          onChange={(e) => {
                            setPublishRepo(e.target.value);
                            persistPrefs({ repo: e.target.value });
                          }}
                          placeholder={DEFAULT_PUBLIC_CATALOG_REPO}
                          aria-label="GitHub repository for catalog publishing"
                          className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-slate-300 font-mono"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {publishNotice && (
                  <div
                    className={`rounded-xl px-3 py-2 text-xs border ${
                      publishNotice.tone === 'ok'
                        ? 'bg-lime-500/10 border-lime-400/40 text-lime-200'
                        : 'bg-rose-500/10 border-rose-400/40 text-rose-200'
                    }`}
                  >
                    {publishNotice.text}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isPublishing || publicItems.length === 0}
                      onClick={() => void handlePublishLiveCatalog()}
                      className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-40 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {isPublishing ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <UploadCloud className="w-4 h-4" aria-hidden="true" />
                      )}
                      <span>{isPublishing ? 'Publishing...' : 'Publish Live Catalog'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        window.open(resolvedLiveSiteUrl, '_blank', 'noopener,noreferrer')
                      }
                      className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Open Live Website</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDownloadSafeJson()}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download catalog.json</span>
                  </button>
                </div>

                {lastPublishedAt && (
                  <p className="text-[11px] text-slate-400">
                    Last published from this device: {new Date(lastPublishedAt).toLocaleString()}
                  </p>
                )}
              </div>

              {/* 2. WordPress Embed Snippet Panel */}
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                      <Code2 className="w-4 h-4 text-cyan-300" aria-hidden="true" />
                      <span>WordPress Embed Code (alphaassetsindiana.com)</span>
                    </h2>
                    <p className="text-slate-400 mt-0.5">
                      Keeps shoppers on your own domain with zero GitHub branding and no access to your private admin app.
                    </p>
                  </div>

                  <select
                    aria-label="WordPress embed store filter"
                    value={embedStoreScope}
                    onChange={(e) => setEmbedStoreScope(e.target.value)}
                    className="rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="">Default: All Stores</option>
                    <option value="crawfordsville">Pre-filter: Crawfordsville</option>
                    <option value="lafayette">Pre-filter: Lafayette</option>
                  </select>
                </div>

                <pre className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-[11px] font-mono text-cyan-200 overflow-x-auto whitespace-pre-wrap break-all">
                  {wpEmbedHtml}
                </pre>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyText(wpEmbedHtml, 'wp-embed')}
                    className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedUrlKey === 'wp-embed' ? (
                      <>
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copied WordPress Code!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copy WordPress Embed Code</span>
                      </>
                    )}
                  </button>
                  <span className="text-[11px] text-slate-400">
                    WordPress → Pages → Add New → <strong>+ Custom HTML</strong> block → Paste → Publish
                  </span>
                </div>
              </div>

              {/* 3. Direct Shareable Public Link */}
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-2.5">
                <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                  <Share2 className="w-4 h-4 text-cyan-300" aria-hidden="true" />
                  <span>Direct Shareable Storefront Link</span>
                </h2>
                <p className="text-slate-400">
                  Always uses your website address — zero GitHub links are shared with shoppers or inserted into Buyer Replies.
                </p>
                <div className="space-y-2">
                  {catalogUrls.map((c) => (
                    <div
                      key={c.key}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-cyan-200">{c.label}</div>
                        <div className="font-mono text-[11px] text-slate-300 truncate">
                          {c.url}
                        </div>
                      </div>
                      <div className="flex gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleCopyText(c.url, c.key)}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold cursor-pointer"
                        >
                          {copiedUrlKey === c.key ? 'Copied!' : 'Copy'}
                        </button>
                        <button
                          type="button"
                          onClick={() => window.open(c.url, '_blank', 'noopener,noreferrer')}
                          className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold cursor-pointer"
                        >
                          Open
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
