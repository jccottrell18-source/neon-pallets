import { getBaseSku, type PalletItem } from '../types';
import { lookupBarcodeWithGemini, type GeminiConfig } from './geminiService';

export type UpcLookupSource = 'local' | 'upcitemdb' | 'gemini' | 'manual';

export interface UpcLookupResult {
  found: boolean;
  source: UpcLookupSource;
  barcode: string;
  item?: PalletItem;
  name?: string;
  sku?: string;
  modelNumber?: string;
  brand?: string;
  description?: string;
  msrp?: number;
  resaleValue?: number;
  fleaMarketNotes?: string;
  imageUrl?: string;
  reason?: string;
}

export interface UpcLookupOptions extends GeminiConfig {
  fetchImpl?: typeof fetch;
  upcTimeoutMs?: number;
}

const MAX_UPC_TIMEOUT_MS = 2000;

function normalizeCodeToken(value: string | undefined | null): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function findLocalBarcodeMatch(code: string, localItems: PalletItem[]): PalletItem | undefined {
  if (!code || !Array.isArray(localItems) || localItems.length === 0) return undefined;

  const rawLower = code.trim().toLowerCase();
  const normQuery = normalizeCodeToken(code);
  const digitsOnly = code.replace(/\D/g, '');

  const candidates = localItems.filter((item) => {
    const skuLower = (item.sku || '').trim().toLowerCase();
    const baseSkuLower = getBaseSku(item.sku || '').trim().toLowerCase();
    const modelLower = (item.modelNumber || '').trim().toLowerCase();
    const idLower = (item.id || '').trim().toLowerCase();

    if (
      (skuLower && skuLower === rawLower) ||
      (baseSkuLower && baseSkuLower !== 'item' && baseSkuLower === rawLower) ||
      (modelLower && modelLower === rawLower) ||
      (idLower && idLower === rawLower)
    ) {
      return true;
    }

    if (normQuery.length >= 4) {
      const normSku = baseSkuLower === 'item' ? '' : normalizeCodeToken(baseSkuLower);
      const normModel = normalizeCodeToken(item.modelNumber);
      if (normSku === normQuery || normModel === normQuery) {
        return true;
      }
    }

    if (digitsOnly.length >= 8) {
      const hay = `${item.fleaMarketNotes || ''} ${item.description || ''} ${item.auditNotes || ''}`;
      if (hay.includes(digitsOnly)) {
        return true;
      }
    }

    return false;
  });

  if (candidates.length === 0) return undefined;
  return candidates.find((c) => c.status === 'Active') || candidates[0];
}

const BAD_IMAGE_URL_RE =
  /(?:favicon|sprite|spacer|pixel|1x1|blank|placeholder|avatar|badge|logo[-_.]|\.svg(?:\?|$))/i;

export async function lookupBarcodeProduct(
  code: string,
  localItems: PalletItem[],
  opts?: UpcLookupOptions
): Promise<UpcLookupResult> {
  const rawBarcode = String(code || '').trim();
  if (!rawBarcode) {
    return {
      found: false,
      source: 'manual',
      barcode: '',
      reason: 'Empty barcode provided.',
    };
  }

  // Step 1: 100% offline, instant local inventory lookup
  const localMatch = findLocalBarcodeMatch(rawBarcode, localItems);
  if (localMatch) {
    return {
      found: true,
      source: 'local',
      barcode: rawBarcode,
      item: localMatch,
      name: localMatch.name,
      sku: localMatch.sku,
      modelNumber: localMatch.modelNumber,
      description: localMatch.description,
      msrp: localMatch.msrp,
      resaleValue: localMatch.resaleValue,
      fleaMarketNotes: localMatch.fleaMarketNotes,
      imageUrl: localMatch.imageUrl,
    };
  }

  const checkOnline =
    opts?.isOnline ||
    (() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));

  if (!checkOnline()) {
    return {
      found: false,
      source: 'manual',
      barcode: rawBarcode,
      reason: 'Offline — no local inventory match found. Enter item details manually.',
    };
  }

  // Step 2: Best-effort external public UPC lookup (<= 2000ms timeout, silent catch on CORS/network)
  const digitsOnly = rawBarcode.replace(/\D/g, '');
  const isNumericUpc = /^\d{8,14}$/.test(digitsOnly);
  const fetchFn = opts?.fetchImpl || (typeof fetch !== 'undefined' ? fetch : undefined);

  let upcTitle = '';
  let upcBrand = '';
  let upcModel = '';
  let upcDescription = '';
  let upcMsrp = 0;
  let upcImage = '';

  if (isNumericUpc && fetchFn) {
    const timeoutMs = Math.min(
      MAX_UPC_TIMEOUT_MS,
      Math.max(100, Number(opts?.upcTimeoutMs) || 1900)
    );
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort(new DOMException('UPC lookup timed out', 'TimeoutError'));
      } catch {
        controller.abort();
      }
    }, timeoutMs);

    try {
      const url = `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(digitsOnly)}`;
      const res = await fetchFn(url, {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (res && res.ok) {
        const json = (await res.json()) as {
          items?: Array<{
            title?: string;
            brand?: string;
            model?: string;
            description?: string;
            highest_recorded_price?: number;
            lowest_recorded_price?: number;
            images?: string[];
          }>;
        };
        const first = Array.isArray(json?.items) ? json.items[0] : undefined;
        if (first && first.title) {
          upcTitle = String(first.title || '').trim();
          upcBrand = String(first.brand || '').trim();
          upcModel = String(first.model || '').trim();
          upcDescription = String(first.description || '').trim();
          const high = Number(first.highest_recorded_price) || 0;
          const low = Number(first.lowest_recorded_price) || 0;
          upcMsrp = high > 0 ? high : low;
          if (Array.isArray(first.images)) {
            const goodImg = first.images.find(
              (u) => typeof u === 'string' && u.startsWith('http') && !BAD_IMAGE_URL_RE.test(u)
            );
            if (goodImg) upcImage = goodImg;
          }
        }
      }
    } catch {
      // Silent catch for CORS, network failure, or abort timeout
    } finally {
      clearTimeout(timer);
    }
  }

  if (upcTitle && upcMsrp > 0) {
    const formattedName =
      upcBrand && !upcTitle.toLowerCase().includes(upcBrand.toLowerCase())
        ? `${upcBrand} ${upcTitle}`.trim()
        : upcTitle;
    return {
      found: true,
      source: 'upcitemdb',
      barcode: rawBarcode,
      name: formattedName,
      sku: upcModel || rawBarcode,
      modelNumber: upcModel || undefined,
      brand: upcBrand || undefined,
      description: (upcDescription || upcTitle).slice(0, 180).trim(),
      msrp: Math.round(upcMsrp * 100) / 100,
      resaleValue: Math.round(upcMsrp * 0.8 * 100) / 100,
      fleaMarketNotes: `UPC ${rawBarcode}`,
      imageUrl: upcImage || undefined,
    };
  }

  // Step 3: Gemini barcode fallback if API key is present & online
  if (opts?.apiKey?.trim() && checkOnline()) {
    const queryLabel = upcTitle ? `${upcTitle} (UPC ${rawBarcode})` : rawBarcode;
    const gemRes = await lookupBarcodeWithGemini(queryLabel, {
      ...opts,
      userSku: upcModel || undefined,
    });
    if (gemRes.ok && gemRes.item.name && !/^unknown\b/i.test(gemRes.item.name)) {
      return {
        found: true,
        source: 'gemini',
        barcode: rawBarcode,
        name: gemRes.item.name,
        sku: gemRes.item.sku || upcModel || rawBarcode,
        modelNumber: gemRes.item.modelNumber || upcModel || undefined,
        brand: upcBrand || undefined,
        description: gemRes.item.description || upcDescription || gemRes.item.name,
        msrp: gemRes.item.msrp,
        resaleValue: gemRes.item.resaleValue,
        fleaMarketNotes: gemRes.item.fleaMarketNotes || `UPC ${rawBarcode}`,
        imageUrl: upcImage || undefined,
      };
    }
  }

  if (upcTitle) {
    const formattedName =
      upcBrand && !upcTitle.toLowerCase().includes(upcBrand.toLowerCase())
        ? `${upcBrand} ${upcTitle}`.trim()
        : upcTitle;
    return {
      found: true,
      source: 'upcitemdb',
      barcode: rawBarcode,
      name: formattedName,
      sku: upcModel || rawBarcode,
      modelNumber: upcModel || undefined,
      brand: upcBrand || undefined,
      description: (upcDescription || upcTitle).slice(0, 180).trim(),
      msrp: 0,
      resaleValue: 0,
      fleaMarketNotes: `UPC ${rawBarcode}`,
      imageUrl: upcImage || undefined,
    };
  }

  return {
    found: false,
    source: 'manual',
    barcode: rawBarcode,
    reason: 'No match found online. Enter product details manually.',
  };
}
