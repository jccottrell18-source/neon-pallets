const HOME_ADDRESS_STORAGE_KEY = 'neon_pallets_home_address_v1';
const GEO_CACHE_STORAGE_KEY = 'neon_pallets_geo_cache_v1';

export interface GeoPoint {
  lat: number;
  lon: number;
  displayName?: string;
}

export interface RouteCalculationResult {
  miles: number | null;
  error?: string;
  offline?: boolean;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const memoryGeoCache = new Map<string, GeoPoint>();

export function clearGeoCacheForTests(): void {
  memoryGeoCache.clear();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(GEO_CACHE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

export function getSavedHomeAddress(): string {
  try {
    const stored =
      typeof window !== 'undefined'
        ? window.localStorage.getItem(HOME_ADDRESS_STORAGE_KEY)
        : null;
    if (stored && stored.trim()) return stored.trim();
  } catch {
    // ignore storage errors
  }
  return '';
}

export function setSavedHomeAddress(address: string): string {
  const cleaned = address.trim();
  try {
    if (typeof window !== 'undefined') {
      if (cleaned) {
        window.localStorage.setItem(HOME_ADDRESS_STORAGE_KEY, cleaned);
      } else {
        window.localStorage.removeItem(HOME_ADDRESS_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
  return cleaned;
}

function loadGeoCache(): Record<string, GeoPoint> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(GEO_CACHE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, GeoPoint>) : {};
  } catch {
    return {};
  }
}

function saveGeoCacheEntry(key: string, point: GeoPoint): void {
  memoryGeoCache.set(key, point);
  try {
    if (typeof window === 'undefined') return;
    const current = loadGeoCache();
    current[key] = point;
    window.localStorage.setItem(GEO_CACHE_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

/**
 * Normalizes friendly stop labels into geocodable address/city queries.
 */
export function normalizeWaypointForGeocoding(
  raw: string,
  options?: { homeAddress?: string }
): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^(ai\s*manifest\s*intake|wholesale|general|unknown|n\/a)$/i.test(trimmed)) {
    return '';
  }
  if (/^home$/i.test(trimmed)) {
    return (options?.homeAddress || getSavedHomeAddress() || '').trim();
  }

  if (/trader\s*buck'?s?.*lafayette|\b713[-\s]*laf\b/i.test(trimmed)) {
    return '1400 Teal Rd, Lafayette, IN 47905';
  }
  if (/trader\s*buck'?s?.*crawfordsville|\b713[-\s]*cra\b/i.test(trimmed)) {
    return 'Crawfordsville, IN 47933';
  }

  let candidate = trimmed;
  const parenMatch = trimmed.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    const before = parenMatch[1].trim();
    const inside = parenMatch[2].trim();
    const insideLooksLikeAddress =
      /\d/.test(inside) ||
      /,\s*[A-Z]{2}\b/i.test(inside) ||
      /\b(IN|OH|KY|IL|MI|TN)\b/i.test(inside);
    candidate = insideLooksLikeAddress ? inside : before;
  }

  candidate = candidate
    .replace(/,?\s*\b(?:ste|suite|unit|apt|bldg|building)\s+[a-z0-9-]+/gi, '')
    .replace(/^[^—-]+—\s*/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (
    candidate &&
    !/,\s*[A-Z]{2}\b/i.test(candidate) &&
    /\b(crawfordsville|lafayette|west lafayette|indianapolis|shelbyville|greenwood|lebanon|kokomo|terre haute|bloomington|muncie|anderson|noblesville|westfield|carmel|fishers|zionsville|brownsburg|plainfield|avon|danville|greencastle|frankfort)\b/i.test(
      candidate
    )
  ) {
    candidate = `${candidate}, IN`;
  }

  return candidate;
}

export async function geocodeWaypoint(
  rawWaypoint: string,
  options?: { fetchImpl?: FetchLike; homeAddress?: string }
): Promise<GeoPoint | null> {
  const query = normalizeWaypointForGeocoding(rawWaypoint, {
    homeAddress: options?.homeAddress,
  });
  if (!query) return null;

  const cacheKey = query.toLowerCase();
  const memHit = memoryGeoCache.get(cacheKey);
  if (memHit) return memHit;

  const diskCache = loadGeoCache();
  if (diskCache[cacheKey]) {
    memoryGeoCache.set(cacheKey, diskCache[cacheKey]);
    return diskCache[cacheKey];
  }

  const doFetch: FetchLike | undefined =
    options?.fetchImpl || (typeof fetch === 'function' ? fetch : undefined);
  if (!doFetch) return null;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=${encodeURIComponent(
      query
    )}`;
    const res = await doFetch(url, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;

    const data = (await res.json()) as Array<{
      lat?: string;
      lon?: string;
      display_name?: string;
    }>;
    const first = data?.[0];
    if (!first?.lat || !first?.lon) return null;

    const point: GeoPoint = {
      lat: parseFloat(first.lat),
      lon: parseFloat(first.lon),
      displayName: first.display_name,
    };
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return null;

    saveGeoCacheEntry(cacheKey, point);
    return point;
  } catch {
    return null;
  }
}

/**
 * Calculates total driving distance in miles across an ordered list of waypoints
 * using OpenStreetMap Nominatim + OSRM public driving router, with graceful offline fallback.
 */
export async function calculateMultiStopRouteMiles(
  waypoints: string[],
  options?: { fetchImpl?: FetchLike; homeAddress?: string }
): Promise<RouteCalculationResult> {
  const cleaned = waypoints.map((w) => w.trim()).filter(Boolean);
  if (cleaned.length < 2) {
    return { miles: null, error: 'Add a starting point and at least one destination stop.' };
  }

  for (const wp of cleaned) {
    if (/^home$/i.test(wp) && !(options?.homeAddress || getSavedHomeAddress())) {
      return {
        miles: null,
        error: 'Set your Home Base address in Settings to auto-calculate miles.',
      };
    }
    const norm = normalizeWaypointForGeocoding(wp, { homeAddress: options?.homeAddress });
    if (!norm) {
      return {
        miles: null,
        error: `"${wp}" is not a street address or city — enter a city/state (e.g. Shelbyville, IN) to auto-calculate.`,
      };
    }
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      miles: null,
      offline: true,
      error: 'Offline — enter round-trip miles manually.',
    };
  }

  const doFetch: FetchLike | undefined =
    options?.fetchImpl || (typeof fetch === 'function' ? fetch : undefined);
  if (!doFetch) {
    return {
      miles: null,
      offline: true,
      error: 'Routing unavailable — enter miles manually.',
    };
  }

  const resolvedPoints: GeoPoint[] = [];
  for (const wp of cleaned) {
    const pt = await geocodeWaypoint(wp, options);
    if (!pt) {
      return {
        miles: null,
        error: `Could not locate "${normalizeWaypointForGeocoding(wp, { homeAddress: options?.homeAddress }) || wp}" — enter miles manually or refine the address.`,
      };
    }
    resolvedPoints.push(pt);
  }

  try {
    const coordPath = resolvedPoints.map((p) => `${p.lon},${p.lat}`).join(';');
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coordPath}?overview=false`;
    const res = await doFetch(osrmUrl, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      return {
        miles: null,
        error: 'Routing service temporarily unavailable — enter miles manually.',
      };
    }

    const json = (await res.json()) as {
      code?: string;
      routes?: Array<{ distance?: number }>;
    };
    const meters = json?.routes?.[0]?.distance;
    if (json?.code !== 'Ok' || typeof meters !== 'number' || !Number.isFinite(meters)) {
      return {
        miles: null,
        error: 'Could not compute driving route — enter miles manually.',
      };
    }

    const miles = Number((meters / 1609.344).toFixed(1));
    return { miles };
  } catch {
    return {
      miles: null,
      offline: true,
      error: 'Network error contacting route service — enter miles manually.',
    };
  }
}
