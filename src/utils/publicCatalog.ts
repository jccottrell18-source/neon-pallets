import type { PalletItem, StoreLocation } from '../types';
import { getRenderableImageSrc, parseImageUrls, sanitizeExternalUrl } from './imageUtils';
import { classifyInventoryItem } from './productTaxonomy';
import { normalizeBoothNumber, parseBoothKey } from './storeDirectory';

export interface PublicCatalogItem {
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
  family: string;
  type: string;
  facebookUrl: string;
}

export interface PublicCatalogPayload {
  version: '1.0';
  publishedAt: string;
  businessName: string;
  totalListings: number;
  totalUnits: number;
  items: PublicCatalogItem[];
}

export interface BuildPublicCatalogOptions {
  businessName?: string;
  hideBackstock?: boolean;
  publishedAt?: string;
  compressImage?: (src: string) => Promise<string>;
}

export const DEFAULT_PUBLIC_CATALOG_REPO = 'jccottrell18-source/neon-pallets';
export const DEFAULT_PUBLIC_CATALOG_BRANCH = 'main';
export const DEFAULT_PUBLIC_CATALOG_PATH = 'public/catalog.json';
export const DEFAULT_PUBLIC_SITE_BASE = 'https://jccottrell18-source.github.io/neon-pallets/';
export const DEFAULT_STOREFRONT_NAME = 'Alpha Assets Indiana';
export const DEFAULT_LIVE_CATALOG_WEB_URL = 'https://alphaassetsindiana.com/tools-inventory-shop/';

const LS_GH_TOKEN_KEY = 'neon_pallets_gh_publish_token';
const LS_CATALOG_PREFS_KEY = 'neon_pallets_public_catalog_prefs';

export interface PublicCatalogPrefs {
  businessName: string;
  hideBackstock: boolean;
  repo: string;
  /** Customer-facing website URL where the catalog is embedded (e.g. https://alphaassetsindiana.com/tools-inventory-shop/) */
  liveCatalogUrl: string;
  lastPublishedAt?: string;
  lastPublishedListings?: number;
  lastPublishedUnits?: number;
}

export function loadPublicCatalogPrefs(fallbackBusinessName?: string): PublicCatalogPrefs {
  const defaultName =
    fallbackBusinessName &&
    fallbackBusinessName.trim() &&
    fallbackBusinessName.trim().toLowerCase() !== 'neon pallets'
      ? fallbackBusinessName.trim()
      : DEFAULT_STOREFRONT_NAME;

  if (typeof window === 'undefined') {
    return {
      businessName: defaultName,
      hideBackstock: false,
      repo: DEFAULT_PUBLIC_CATALOG_REPO,
      liveCatalogUrl: DEFAULT_LIVE_CATALOG_WEB_URL,
    };
  }
  try {
    const raw = window.localStorage.getItem(LS_CATALOG_PREFS_KEY);
    if (!raw) {
      return {
        businessName: defaultName,
        hideBackstock: false,
        repo: DEFAULT_PUBLIC_CATALOG_REPO,
        liveCatalogUrl: DEFAULT_LIVE_CATALOG_WEB_URL,
      };
    }
    const parsed = JSON.parse(raw) as Partial<PublicCatalogPrefs>;
    return {
      businessName: (parsed.businessName || defaultName).trim() || DEFAULT_STOREFRONT_NAME,
      hideBackstock: Boolean(parsed.hideBackstock),
      repo: (parsed.repo || DEFAULT_PUBLIC_CATALOG_REPO).trim() || DEFAULT_PUBLIC_CATALOG_REPO,
      liveCatalogUrl:
        (parsed.liveCatalogUrl || DEFAULT_LIVE_CATALOG_WEB_URL).trim() ||
        DEFAULT_LIVE_CATALOG_WEB_URL,
      lastPublishedAt: parsed.lastPublishedAt,
      lastPublishedListings: parsed.lastPublishedListings,
      lastPublishedUnits: parsed.lastPublishedUnits,
    };
  } catch {
    return {
      businessName: defaultName,
      hideBackstock: false,
      repo: DEFAULT_PUBLIC_CATALOG_REPO,
      liveCatalogUrl: DEFAULT_LIVE_CATALOG_WEB_URL,
    };
  }
}

export function savePublicCatalogPrefs(prefs: PublicCatalogPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LS_CATALOG_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export function loadGitHubPublishToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(LS_GH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function saveGitHubPublishToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = token.trim();
    if (!clean) window.localStorage.removeItem(LS_GH_TOKEN_KEY);
    else window.localStorage.setItem(LS_GH_TOKEN_KEY, clean);
  } catch {
    // ignore storage errors
  }
}

export function resolvePublicLocation(
  boothNumber: string | undefined,
  stores: StoreLocation[]
): { location: string; storeSubtitle: string; publicBooth: string; isBackstock: boolean } {
  const norm = normalizeBoothNumber(boothNumber);
  const parsed = parseBoothKey(norm);
  const publicBooth = parsed.numericBooth || norm;
  const match = norm
    ? stores.find((s) => normalizeBoothNumber(s.boothNumber).toLowerCase() === norm.toLowerCase())
    : undefined;

  const combined =
    `${norm} ${parsed.locationCode} ${match?.storeName || ''} ${match?.address || ''}`.toLowerCase();

  if (combined.includes('lafayette') || parsed.locationCode === 'LAF') {
    const baseName = match?.storeName || "Trader Buck's — Lafayette";
    return {
      location: 'Lafayette',
      storeSubtitle: publicBooth ? `${baseName} · Booth #${publicBooth}` : baseName,
      publicBooth,
      isBackstock: false,
    };
  }
  if (
    combined.includes('crawfordsville') ||
    parsed.locationCode === 'CRA' ||
    norm === '713-CRA' ||
    norm === '713'
  ) {
    const baseName = match?.storeName || "Trader Buck's — Crawfordsville";
    return {
      location: 'Crawfordsville',
      storeSubtitle: publicBooth ? `${baseName} · Booth #${publicBooth}` : baseName,
      publicBooth,
      isBackstock: false,
    };
  }
  if (match) {
    const label = match.storeName || `Booth #${publicBooth}`;
    return {
      location: label,
      storeSubtitle: match.address
        ? `${label} · ${match.address}`
        : publicBooth
          ? `${label} · Booth #${publicBooth}`
          : label,
      publicBooth,
      isBackstock: false,
    };
  }
  if (norm) {
    return {
      location: `Booth #${publicBooth}`,
      storeSubtitle: `Booth #${publicBooth}`,
      publicBooth,
      isBackstock: false,
    };
  }
  return {
    location: 'Local Pickup',
    storeSubtitle: 'Local Pickup — Message for Availability',
    publicBooth: '',
    isBackstock: true,
  };
}

/**
 * Strictly sanitizes a PalletItem into a public-safe storefront item.
 * Strips Cost Basis, MSRP, Pallet IDs, internal SKUs, Sold/Damaged records, Audit Notes,
 * Flea Market Notes, Police Reports, and Drive IDs.
 */
export function sanitizeItemForPublicCatalog(
  item: PalletItem,
  stores: StoreLocation[],
  options?: { hideBackstock?: boolean }
): PublicCatalogItem | null {
  if (item.status !== 'Active') return null;
  const qty = Math.max(0, Math.round(Number(item.quantity) || 0));
  if (qty <= 0) return null;

  const loc = resolvePublicLocation(item.boothNumber, stores);
  if (options?.hideBackstock && loc.isBackstock) return null;

  const firstRenderableImg =
    parseImageUrls(item.imageUrl)
      .map((u) => getRenderableImageSrc(u))
      .find(Boolean) || '';

  const taxonomy = classifyInventoryItem(item);

  return {
    id: item.id,
    name: String(item.name || '').trim() || 'Tool / Wholesale Item',
    description: String(item.description || '').trim(),
    modelNumber: String(item.modelNumber || '').trim(),
    condition: String(item.condition || 'New').trim() || 'New',
    resaleValue: Math.max(0, Math.round((Number(item.resaleValue) || 0) * 100) / 100),
    quantity: qty,
    imageUrl: firstRenderableImg,
    boothNumber: loc.publicBooth,
    location: loc.location,
    storeSubtitle: loc.storeSubtitle,
    family: taxonomy.family,
    type: taxonomy.type,
    facebookUrl: sanitizeExternalUrl(item.facebookUrl),
  };
}

/**
 * Compresses large inline data:image/* photos to crisp 420px JPEG thumbnails for fast mobile loading
 * in the public WordPress catalog. Non-data URLs and already-small images pass through unchanged.
 */
export async function compressCatalogImageForWeb(
  src: string,
  maxDim = 360,
  quality = 0.68
): Promise<string> {
  if (!src || !src.startsWith('data:image/') || src.length <= 24_000) return src;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return src;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(src);
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const compressed = canvas.toDataURL('image/jpeg', quality);
        resolve(compressed.length < src.length ? compressed : src);
      } catch {
        resolve(src);
      }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

export async function buildPublicCatalogPayload(
  items: PalletItem[],
  stores: StoreLocation[],
  options: BuildPublicCatalogOptions = {}
): Promise<PublicCatalogPayload> {
  const sanitized: PublicCatalogItem[] = [];
  const compressCache = new Map<string, string>();
  const compressor = options.compressImage;

  for (const raw of items) {
    const clean = sanitizeItemForPublicCatalog(raw, stores, {
      hideBackstock: options.hideBackstock,
    });
    if (!clean) continue;

    if (compressor && clean.imageUrl && clean.imageUrl.startsWith('data:image/')) {
      const cached = compressCache.get(clean.imageUrl);
      if (cached !== undefined) {
        clean.imageUrl = cached;
      } else {
        const nextImg = await compressor(clean.imageUrl);
        compressCache.set(clean.imageUrl, nextImg);
        clean.imageUrl = nextImg;
      }
    }
    sanitized.push(clean);
  }

  sanitized.sort((a, b) => a.name.localeCompare(b.name));
  const totalUnits = sanitized.reduce((sum, it) => sum + Math.max(1, it.quantity), 0);

  return {
    version: '1.0',
    publishedAt: options.publishedAt || new Date().toISOString(),
    businessName: (options.businessName || DEFAULT_STOREFRONT_NAME).trim() || DEFAULT_STOREFRONT_NAME,
    totalListings: sanitized.length,
    totalUnits,
    items: sanitized,
  };
}

export function getPublicSiteBaseUrl(): string {
  if (typeof window === 'undefined') return DEFAULT_PUBLIC_SITE_BASE;
  const { origin, pathname } = window.location;
  if (origin.includes('localhost') || origin.includes('127.0.0.1')) {
    return DEFAULT_PUBLIC_SITE_BASE;
  }
  const cleanPath = pathname.endsWith('/') ? pathname : `${pathname.replace(/\/[^/]*$/, '')}/`;
  return `${origin}${cleanPath}`;
}

export function buildPublicEmbedUrl(opts?: {
  baseUrl?: string;
  storeSlug?: string;
  hideBackstock?: boolean;
  feedUrl?: string;
}): string {
  const base = opts?.baseUrl || getPublicSiteBaseUrl();
  const url = new URL(base);
  url.searchParams.set('catalog', '1');
  url.searchParams.set('embed', '1');
  if (opts?.storeSlug) url.searchParams.set('store', opts.storeSlug);
  if (opts?.hideBackstock) url.searchParams.set('hidebackstock', '1');
  if (opts?.feedUrl) url.searchParams.set('feed', opts.feedUrl);
  return url.toString();
}

export function buildWordPressEmbedHtml(opts?: {
  baseUrl?: string;
  storeSlug?: string;
  hideBackstock?: boolean;
  businessName?: string;
  heightPx?: number;
}): string {
  const title = `${(opts?.businessName || DEFAULT_STOREFRONT_NAME).trim()} — Live Available Inventory`;
  const iframeSrc = buildPublicEmbedUrl({
    baseUrl: opts?.baseUrl,
    storeSlug: opts?.storeSlug,
    hideBackstock: opts?.hideBackstock,
  }).replace(/&/g, '&amp;');
  const minHeight = opts?.heightPx || 780;

  return [
    `<!-- ${title} -->`,
    `<div style="width:100%;max-width:1400px;margin:0 auto;">`,
    `  <iframe`,
    `    src="${iframeSrc}"`,
    `    title="${title.replace(/"/g, '&quot;')}"`,
    `    loading="lazy"`,
    `    style="width:100%;height:85vh;min-height:${minHeight}px;border:0;border-radius:16px;background:#0b1020;"`,
    `  ></iframe>`,
    `</div>`,
  ].join('\n');
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function publishCatalogToGitHub(params: {
  token: string;
  payload: PublicCatalogPayload;
  repo?: string;
  branch?: string;
  path?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ commitSha: string; commitUrl: string; liveCatalogUrl: string }> {
  const token = params.token.trim();
  if (!token) {
    throw new Error('Enter your GitHub Fine-Grained Token (Contents: Read & Write) to publish.');
  }

  const repo = (params.repo || DEFAULT_PUBLIC_CATALOG_REPO).trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('Repository must be in "owner/repo" format (e.g. jccottrell18-source/neon-pallets).');
  }
  const branch = (params.branch || DEFAULT_PUBLIC_CATALOG_BRANCH).trim();
  const filePath = (params.path || DEFAULT_PUBLIC_CATALOG_PATH).replace(/^\/+/, '');
  const fetchFn = params.fetchImpl || fetch;

  const apiBase = `https://api.github.com/repos/${repo}/contents/${filePath}`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };

  // Fetch existing file SHA if present (required by GitHub Contents API for updates)
  let existingSha: string | undefined;
  const getRes = await fetchFn(`${apiBase}?ref=${encodeURIComponent(branch)}`, {
    method: 'GET',
    headers,
  });
  if (getRes.ok) {
    const existing = (await getRes.json()) as { sha?: string };
    existingSha = existing.sha;
  } else if (getRes.status !== 404) {
    const errText = await getRes.text().catch(() => '');
    throw new Error(
      `GitHub check failed (${getRes.status}). Verify your token has Contents Read & Write access to ${repo}. ${errText.slice(0, 140)}`
    );
  }

  const jsonBody = JSON.stringify(params.payload);
  const putRes = await fetchFn(apiBase, {
    method: 'PUT',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: `Publish public catalog (${params.payload.totalListings} active listings, ${params.payload.totalUnits} units)`,
      content: encodeUtf8ToBase64(jsonBody),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  });

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    throw new Error(
      `GitHub publish failed (${putRes.status}). Check token permissions (Contents: Read & Write on ${repo}). ${errText.slice(0, 160)}`
    );
  }

  const result = (await putRes.json()) as {
    commit?: { sha?: string; html_url?: string };
  };
  const [owner, repoName] = repo.split('/');
  const liveCatalogUrl = `https://${owner}.github.io/${repoName}/catalog.json`;

  return {
    commitSha: result.commit?.sha || '',
    commitUrl: result.commit?.html_url || `https://github.com/${repo}`,
    liveCatalogUrl,
  };
}

export function parsePublishedCatalogJson(raw: unknown): PublicCatalogPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<PublicCatalogPayload>;
  if (!Array.isArray(obj.items)) return null;

  const cleanItems: PublicCatalogItem[] = [];
  for (const row of obj.items) {
    if (!row || typeof row !== 'object') continue;
    const it = row as Partial<PublicCatalogItem>;
    const qty = Math.max(0, Math.round(Number(it.quantity) || 0));
    if (qty <= 0) continue;
    cleanItems.push({
      id: String(it.id || `pub-${cleanItems.length}`),
      name: String(it.name || 'Item').trim(),
      description: String(it.description || '').trim(),
      modelNumber: String(it.modelNumber || '').trim(),
      condition: String(it.condition || 'New').trim() || 'New',
      resaleValue: Math.max(0, Math.round((Number(it.resaleValue) || 0) * 100) / 100),
      quantity: qty,
      imageUrl: getRenderableImageSrc(it.imageUrl),
      boothNumber: String(it.boothNumber || '').trim(),
      location: String(it.location || 'Local Pickup').trim(),
      storeSubtitle: String(it.storeSubtitle || it.location || 'Local Pickup').trim(),
      family: String(it.family || 'Other / General').trim(),
      type: String(it.type || 'Item').trim(),
      facebookUrl: sanitizeExternalUrl(it.facebookUrl),
    });
  }

  return {
    version: '1.0',
    publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : '',
    businessName:
      typeof obj.businessName === 'string' && obj.businessName.trim()
        ? obj.businessName.trim()
        : DEFAULT_STOREFRONT_NAME,
    totalListings: cleanItems.length,
    totalUnits: cleanItems.reduce((sum, it) => sum + it.quantity, 0),
    items: cleanItems,
  };
}
