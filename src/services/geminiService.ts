import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { PalletItem, SalesLedgerRow } from '../types';
import {
  normalizeReceiptDateToIso,
  type ParsedReceiptData,
  type ReceiptLotDraft,
} from '../utils/receiptSplitHelper';

export const GEMINI_FALLBACK_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
] as const;

export const DEFAULT_GEMINI_MODEL = 'gemini-3.6-flash';
export const DEFAULT_GEMINI_TIMEOUT_MS = 45_000;

export type GeminiModelId =
  | 'gemini-3.6-flash'
  | 'gemini-3.5-flash-lite'
  | 'gemini-3.8-flash'
  | 'auto'
  | (string & {});

export type GeminiErrorCode = 'MISSING_API_KEY' | 'OFFLINE' | 'TIMEOUT' | 'API_ERROR';

export interface GeminiErrorResult {
  ok: false;
  code: GeminiErrorCode;
  message: string;
}

export interface GeminiClientLike {
  models: {
    generateContent: (params: {
      model: string;
      contents: unknown;
      config?: Record<string, unknown>;
    }) => Promise<{ text?: string | null }>;
  };
}

export interface GeminiConfig {
  apiKey?: string;
  model?: GeminiModelId;
  allowFallback?: boolean;
  timeoutMs?: number;
  thinkingLevel?: 'MINIMAL' | 'LOW';
  isOnline?: () => boolean;
  clientFactory?: (apiKey: string) => GeminiClientLike;
  now?: () => number;
}

export interface ImageInput {
  imageBase64?: string;
  base64Data?: string;
  dataUrl?: string;
  mimeType?: string;
}

export interface GeminiParsedItem {
  name: string;
  sku: string;
  modelNumber?: string;
  description: string;
  msrp: number;
  resaleValue: number;
  fleaMarketNotes: string;
  quantity: number;
  status: 'Active' | 'Damaged';
  condition?: string;
  palletName?: string;
  palletCost?: number;
  sourceImageIndex?: number;
  box2d?: [number, number, number, number];
}

export interface GeminiParsedPallet {
  palletName: string;
  palletCost: number;
  expectedItemCount: number;
}

export type GeminiManifestResult =
  | {
      ok: true;
      hasValidInventory: boolean;
      items: GeminiParsedItem[];
      pallets: GeminiParsedPallet[];
      modelUsed: string;
    }
  | GeminiErrorResult;

export type GeminiVisionResult =
  | {
      ok: true;
      hasValidInventory: boolean;
      rejectionReason?: string;
      item?: GeminiParsedItem;
      items: GeminiParsedItem[];
      modelUsed: string;
    }
  | GeminiErrorResult;

export type GeminiListingResult =
  | {
      ok: true;
      facebookListing: string;
      ebayListing: string;
      modelUsed: string;
    }
  | GeminiErrorResult;

export interface AiSalesMatch {
  saleId: string;
  matchedItemId: string | null;
  confidence: number;
  reasoning: string;
}

export type GeminiSalesMatchResult =
  | {
      ok: true;
      matches: AiSalesMatch[];
      modelUsed: string;
    }
  | GeminiErrorResult;

export type GeminiBarcodeLookupResult =
  | {
      ok: true;
      item: GeminiParsedItem;
      modelUsed: string;
    }
  | GeminiErrorResult;

export type GeminiReceiptResult =
  | {
      ok: true;
      isReceiptOrInvoice: boolean;
      rejectionReason?: string;
      receipt?: ParsedReceiptData;
      modelUsed: string;
    }
  | GeminiErrorResult;

const modelCooldownUntil = new Map<string, number>();

export function resetGeminiCooldownsForTests(): void {
  modelCooldownUntil.clear();
}

export function getModelCooldownUntil(model: string): number {
  return modelCooldownUntil.get(model) || 0;
}

const BOGUS_ITEM_NAME_RE =
  /^(unknown|unidentified|no\s+item|no\s+product|none|n\/a|null|empty|blank|black\s*screen|dark\s*(screen|frame|image)?|blurry|hand|human\s+hand|fingers?|person|arm|palm|skin|table|desk|floor|wall|ceiling|background|shadow|camera\s+lens)\b/i;

function resolveThinkingLevel(
  model: string,
  preferred: 'MINIMAL' | 'LOW' = 'MINIMAL'
): ThinkingLevel {
  if (model === 'gemini-3.8-flash') {
    return ThinkingLevel.LOW;
  }
  return preferred === 'LOW' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL;
}

function resolveModelCandidates(opts: GeminiConfig): string[] {
  const requested = (opts.model || '').trim();
  if (!requested || requested === 'auto') {
    return [...GEMINI_FALLBACK_MODELS];
  }
  if (requested === DEFAULT_GEMINI_MODEL && opts.allowFallback !== false) {
    return [...GEMINI_FALLBACK_MODELS];
  }
  if (opts.allowFallback === true) {
    return [requested, ...GEMINI_FALLBACK_MODELS.filter((m) => m !== requested)];
  }
  return [requested];
}

function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'httpStatus', 'code']) {
    const val = e[key];
    if (typeof val === 'number' && val >= 400 && val < 600) {
      return val;
    }
  }
  const msg = String(e.message || '');
  const match = msg.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  const name = String(e.name || '');
  const msg = String(e.message || '');
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    /timed?\s*out|timeout|aborted/i.test(msg)
  );
}

function isOfflineOrNetworkError(err: unknown, checkOnline: () => boolean): boolean {
  if (!checkOnline()) return true;
  if (!err || typeof err !== 'object') return false;
  const msg = String((err as Record<string, unknown>).message || '');
  return /failed to fetch|networkerror|network request failed|err_internet_disconnected|enotfound|econnrefused|offline/i.test(
    msg
  );
}

function cooldownDurationForStatus(status: number | undefined): number {
  if (status === 429) return 60_000;
  if (status === 503) return 30_000;
  if (status === 404) return 300_000;
  return 0;
}

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
  }
  return trimmed;
}

function normalizeParsedItem(raw: Record<string, unknown>): GeminiParsedItem | null {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) {
    return null;
  }

  const msrp = Math.max(0, Number(raw.msrp) || 0);
  const rawResale = Number(raw.resaleValue);
  const resaleValue =
    Number.isFinite(rawResale) && rawResale > 0
      ? Math.round(rawResale * 100) / 100
      : Math.round(msrp * 0.8 * 100) / 100;
  const rawStatus = String(raw.status || 'Active').trim();
  const status: 'Active' | 'Damaged' =
    rawStatus.toLowerCase() === 'damaged' ? 'Damaged' : 'Active';

  let box2d: [number, number, number, number] | undefined;
  if (Array.isArray(raw.box2d) && raw.box2d.length >= 4) {
    const nums = raw.box2d.slice(0, 4).map((n) => Number(n));
    if (nums.every((n) => Number.isFinite(n))) {
      box2d = [nums[0], nums[1], nums[2], nums[3]];
    }
  }

  return {
    name,
    sku: String(raw.sku || raw.modelNumber || '').trim(),
    modelNumber: raw.modelNumber ? String(raw.modelNumber).trim() : undefined,
    description: String(raw.description || '').trim(),
    msrp: Math.round(msrp * 100) / 100,
    resaleValue,
    fleaMarketNotes: String(raw.fleaMarketNotes || '').trim(),
    quantity: Math.max(1, Math.round(Number(raw.quantity) || 1)),
    status,
    condition: raw.condition
      ? String(raw.condition).trim()
      : status === 'Damaged'
        ? 'Damaged'
        : 'New',
    palletName: raw.palletName ? String(raw.palletName).trim() : undefined,
    palletCost:
      raw.palletCost !== undefined && Number.isFinite(Number(raw.palletCost))
        ? Number(raw.palletCost)
        : undefined,
    sourceImageIndex:
      raw.sourceImageIndex !== undefined && Number.isFinite(Number(raw.sourceImageIndex))
        ? Number(raw.sourceImageIndex)
        : undefined,
    box2d,
  };
}

function splitTextManifestIntoChunks(text: string, maxLinesPerChunk = 80): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length <= maxLinesPerChunk) {
    return [text];
  }
  const chunks: string[] = [];
  for (let i = 0; i < lines.length; i += maxLinesPerChunk) {
    chunks.push(lines.slice(i, i + maxLinesPerChunk).join('\n'));
  }
  return chunks;
}

function normalizeImageInputs(
  images: ImageInput[],
  maxImages = 6
): Array<{ data: string; mimeType: string }> {
  const out: Array<{ data: string; mimeType: string }> = [];
  for (const im of images.slice(0, maxImages)) {
    const raw = (im?.imageBase64 || im?.base64Data || im?.dataUrl || '').trim();
    if (!raw) continue;
    const mimeMatch = raw.match(/^data:([^;]+);base64,/i);
    const data = raw.replace(/^data:[^;]+;base64,/i, '').trim();
    if (!data) continue;
    out.push({
      data,
      mimeType: im.mimeType || mimeMatch?.[1] || 'image/jpeg',
    });
  }
  return out;
}

async function runStructuredGeminiCall<T>(
  opts: GeminiConfig,
  params: {
    contents: unknown;
    systemInstruction?: string;
    responseSchema: Record<string, unknown>;
    preferredThinking?: 'MINIMAL' | 'LOW';
  }
): Promise<{ ok: true; data: T; modelUsed: string } | GeminiErrorResult> {
  const apiKey = (opts.apiKey || '').trim();
  if (!apiKey) {
    return {
      ok: false,
      code: 'MISSING_API_KEY',
      message: 'Add a free Gemini API key in Settings to enable AI lookup.',
    };
  }

  const checkOnline =
    opts.isOnline ||
    (() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));
  if (!checkOnline()) {
    return {
      ok: false,
      code: 'OFFLINE',
      message:
        'You are offline. Gemini AI lookup requires an internet connection; manual entry remains available.',
    };
  }

  const nowFn = opts.now || (() => Date.now());
  const timeoutMs = Math.max(100, Number(opts.timeoutMs) || DEFAULT_GEMINI_TIMEOUT_MS);
  const candidates = resolveModelCandidates(opts);

  let client: GeminiClientLike;
  try {
    client = opts.clientFactory
      ? opts.clientFactory(apiKey)
      : (new GoogleGenAI({ apiKey }) as unknown as GeminiClientLike);
  } catch (err: unknown) {
    return {
      ok: false,
      code: 'API_ERROR',
      message:
        err instanceof Error ? err.message : 'Failed to initialize Gemini client.',
    };
  }

  let lastError: GeminiErrorResult | null = null;
  let allCooledDown = true;

  for (const model of candidates) {
    const now = nowFn();
    const cooldown = modelCooldownUntil.get(model) || 0;
    if (cooldown > now && candidates.length > 1) {
      continue;
    }
    allCooledDown = false;

    const controller = new AbortController();
    let timerId: ReturnType<typeof setTimeout> | undefined;

    try {
      const thinkingLevel = resolveThinkingLevel(model, params.preferredThinking);
      const config: Record<string, unknown> = {
        responseMimeType: 'application/json',
        responseSchema: params.responseSchema,
        thinkingConfig: { thinkingLevel },
        abortSignal: controller.signal,
      };
      if (params.systemInstruction) {
        config.systemInstruction = params.systemInstruction;
      }

      const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = setTimeout(() => {
          const timeoutErr = new Error(`Gemini request timed out after ${timeoutMs}ms`);
          timeoutErr.name = 'TimeoutError';
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, timeoutMs);
      });

      const response = await Promise.race([
        client.models.generateContent({
          model,
          contents: params.contents,
          config,
        }),
        timeoutPromise,
      ]);

      const rawText = typeof response?.text === 'string' ? response.text : '';
      if (!rawText.trim()) {
        lastError = {
          ok: false,
          code: 'API_ERROR',
          message: `Gemini model ${model} returned an empty response.`,
        };
        continue;
      }

      const parsed = JSON.parse(stripJsonFence(rawText)) as T;
      return { ok: true, data: parsed, modelUsed: model };
    } catch (err: unknown) {
      const status = extractHttpStatus(err);
      const cooldownMs = cooldownDurationForStatus(status);
      if (cooldownMs > 0) {
        modelCooldownUntil.set(model, nowFn() + cooldownMs);
      }

      if (isTimeoutError(err)) {
        lastError = {
          ok: false,
          code: 'TIMEOUT',
          message: `Gemini request timed out after ${timeoutMs}ms.`,
        };
        // Timeout on one model still allows fallback if chain has more models
        if (candidates.length === 1) {
          return lastError;
        }
        continue;
      }

      if (isOfflineOrNetworkError(err, checkOnline)) {
        return {
          ok: false,
          code: 'OFFLINE',
          message:
            'Network connection lost during Gemini request. Manual entry remains available.',
        };
      }

      const msg =
        err instanceof Error ? err.message : 'Gemini request failed unexpectedly.';
      lastError = {
        ok: false,
        code: 'API_ERROR',
        message: msg,
      };

      // Only retry next model on transient/availability errors (429/503/404) or multi-model chain
      if (status === 429 || status === 503 || status === 404) {
        continue;
      }
      if (status === 401 || status === 403) {
        return lastError;
      }
    } finally {
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    }
  }

  if (allCooledDown && !lastError) {
    return {
      ok: false,
      code: 'API_ERROR',
      message:
        'All Gemini models are temporarily rate-limited or cooling down. Please try again in a moment.',
    };
  }

  return (
    lastError || {
      ok: false,
      code: 'API_ERROR',
      message: 'Gemini request failed across available models.',
    }
  );
}

const TEXT_MANIFEST_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: Type.OBJECT,
  properties: {
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          sku: { type: Type.STRING },
          modelNumber: { type: Type.STRING },
          description: { type: Type.STRING },
          msrp: { type: Type.NUMBER },
          resaleValue: { type: Type.NUMBER },
          fleaMarketNotes: { type: Type.STRING },
          quantity: { type: Type.INTEGER },
          status: { type: Type.STRING },
          condition: { type: Type.STRING },
          palletName: { type: Type.STRING },
          palletCost: { type: Type.NUMBER },
        },
        required: ['name', 'msrp', 'resaleValue', 'quantity'],
      },
    },
    pallets: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          palletName: { type: Type.STRING },
          palletCost: { type: Type.NUMBER },
          expectedItemCount: { type: Type.INTEGER },
        },
        required: ['palletName', 'palletCost', 'expectedItemCount'],
      },
    },
  },
  required: ['items'],
};

const TOOL_PHOTO_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: Type.OBJECT,
  properties: {
    hasValidInventory: { type: Type.BOOLEAN },
    rejectionReason: { type: Type.STRING },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          sku: { type: Type.STRING },
          modelNumber: { type: Type.STRING },
          description: { type: Type.STRING },
          msrp: { type: Type.NUMBER },
          resaleValue: { type: Type.NUMBER },
          fleaMarketNotes: { type: Type.STRING },
          quantity: { type: Type.INTEGER },
          status: { type: Type.STRING },
          condition: { type: Type.STRING },
          sourceImageIndex: { type: Type.INTEGER },
          box2d: {
            type: Type.ARRAY,
            items: { type: Type.NUMBER },
          },
        },
        required: ['name', 'msrp', 'resaleValue', 'quantity'],
      },
    },
  },
  required: ['hasValidInventory', 'items'],
};

const SINGLE_PRODUCT_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    sku: { type: Type.STRING },
    modelNumber: { type: Type.STRING },
    description: { type: Type.STRING },
    msrp: { type: Type.NUMBER },
    resaleValue: { type: Type.NUMBER },
    fleaMarketNotes: { type: Type.STRING },
    condition: { type: Type.STRING },
  },
  required: ['name', 'description', 'msrp', 'resaleValue'],
};

export async function analyzeManifestText(
  text: string,
  opts: GeminiConfig
): Promise<GeminiManifestResult> {
  const trimmed = (text || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'Manifest text is empty.',
    };
  }

  const systemInstruction = `Expert wholesale pallet manifest parser & appraiser.
1. Parse EVERY line item accurately across all pages (never copy row 1 onto other rows, and ignore page headers/footers or payment total lines).
2. SINGLE-INVOICE GROUPING RULE: Everything listed on one pickup invoice or auction settlement — even if it spans multiple pages (e.g. 2 to 5+ pages) — belongs to ONE pallet by default unless the manifest explicitly declares distinct pallet sections (e.g. "NP11", "NP15", "Pallet #1", "Pallet #2"). When explicit pallet headers exist, tag each item with its "palletName" & "palletCost".
3. Keep "description" <=8 words and "fleaMarketNotes" <=5 words. Estimate realistic US retail "msrp" if missing; set "resaleValue" = 0.80 * msrp. Map status to 'Active' or 'Damaged' (default 'Active').`;

  const chunks = splitTextManifestIntoChunks(trimmed, 80);
  const mergedItems: GeminiParsedItem[] = [];
  const mergedPalletMap = new Map<string, GeminiParsedPallet>();
  let modelUsed = '';

  for (const chunk of chunks) {
    const res = await runStructuredGeminiCall<{
      items?: Array<Record<string, unknown>>;
      pallets?: Array<Record<string, unknown>>;
    }>(opts, {
      contents: [`Extract all manifest line items and pallets:\n${chunk}`],
      systemInstruction,
      responseSchema: TEXT_MANIFEST_RESPONSE_SCHEMA,
      preferredThinking: opts.thinkingLevel || 'MINIMAL',
    });

    if (!res.ok) {
      return res;
    }
    modelUsed = res.modelUsed;

    const rawItems = Array.isArray(res.data?.items) ? res.data.items : [];
    for (const raw of rawItems) {
      const cleanName = typeof raw?.name === 'string' ? raw.name.trim() : '';
      if (!cleanName || cleanName.length < 2 || BOGUS_ITEM_NAME_RE.test(cleanName)) {
        continue;
      }
      const normalized = normalizeParsedItem(raw);
      if (normalized) {
        mergedItems.push(normalized);
      }
    }

    const rawPallets = Array.isArray(res.data?.pallets) ? res.data.pallets : [];
    for (const p of rawPallets) {
      const pName = String(p?.palletName || '').trim();
      if (!pName) continue;
      const existing = mergedPalletMap.get(pName) || {
        palletName: pName,
        palletCost: Number(p?.palletCost) || 0,
        expectedItemCount: 0,
      };
      if (!existing.palletCost && Number(p?.palletCost) > 0) {
        existing.palletCost = Number(p.palletCost);
      }
      existing.expectedItemCount += Number(p?.expectedItemCount) || 0;
      mergedPalletMap.set(pName, existing);
    }
  }

  if (mergedItems.length > 0 && mergedPalletMap.size === 0) {
    for (const item of mergedItems) {
      if (item.palletName) {
        const existing = mergedPalletMap.get(item.palletName) || {
          palletName: item.palletName,
          palletCost: item.palletCost || 0,
          expectedItemCount: 0,
        };
        existing.expectedItemCount += item.quantity;
        if (!existing.palletCost && item.palletCost) {
          existing.palletCost = item.palletCost;
        }
        mergedPalletMap.set(item.palletName, existing);
      }
    }
  }

  return {
    ok: true,
    hasValidInventory: mergedItems.length > 0,
    items: mergedItems,
    pallets: Array.from(mergedPalletMap.values()),
    modelUsed,
  };
}

export async function analyzeProductImage(
  images: ImageInput[],
  opts: GeminiConfig & { isToolPhotoScan?: boolean; autoScanMode?: boolean }
): Promise<GeminiVisionResult> {
  const normalizedImages = normalizeImageInputs(images || []);
  if (normalizedImages.length === 0) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'At least one product photo is required.',
    };
  }

  const inlineParts = normalizedImages.map((img) => ({
    inlineData: {
      mimeType: img.mimeType,
      data: img.data,
    },
  }));

  if (opts.isToolPhotoScan) {
    const systemInstruction = `Expert power-tool & hardware liquidator with strict anti-false-positive gatekeeper.
0. GATEKEEPER: Inspect if real sellable physical merchandise (power/hand tool, hardware, appliance, electronics, or retail box) is clearly visible.
   - If ONLY a human hand/arm, dark/covered lens, blur, or empty surface/wall/background is visible, set "hasValidInventory": false, brief "rejectionReason", and "items": []. Never guess or invent items.
1. Identify EVERY real physical tool/product across images (0-indexed) using brand colors/housing (Milwaukee M18/M12 Fuel, DeWalt 20V Max XR, Ryobi 18V/40V, Ridgid, Makita 18V LXT, Bosch, Craftsman, Klein, Husky), head geometry, battery shoe, box, and model plate.
2. GROUP PHOTOS: When 2+ spaced-out items appear in one photo, list each item (or combine identical items via "quantity") AND return "box2d" [ymin, xmin, ymax, xmax] (0-1000) tightly around each item.
3. Set "sourceImageIndex" (0-based), ultra-concise "description" (<=8 words), "fleaMarketNotes" (<=5 words), realistic US retail "msrp", "resaleValue" = 0.80 * msrp, and visible model#/UPC in "sku"/"modelNumber" (or clean brand SKU).`;

    const promptText = `Verify real sellable merchandise (reject hands, dark frames, or empty surfaces with hasValidInventory: false, items: []). Identify every single or spaced-out group item across ${normalizedImages.length} photo(s) (0 to ${normalizedImages.length - 1}), with box2d [ymin, xmin, ymax, xmax] (0-1000) when 2+ items appear.`;

    const res = await runStructuredGeminiCall<{
      hasValidInventory?: boolean;
      rejectionReason?: string;
      items?: Array<Record<string, unknown>>;
    }>(opts, {
      contents: [...inlineParts, promptText],
      systemInstruction,
      responseSchema: TOOL_PHOTO_RESPONSE_SCHEMA,
      preferredThinking: opts.thinkingLevel || (opts.autoScanMode ? 'MINIMAL' : 'LOW'),
    });

    if (!res.ok) return res;

    if (res.data?.hasValidInventory === false) {
      return {
        ok: true,
        hasValidInventory: false,
        rejectionReason:
          String(res.data.rejectionReason || '').trim() ||
          'No sellable merchandise detected in frame.',
        items: [],
        modelUsed: res.modelUsed,
      };
    }

    const rawItems = Array.isArray(res.data?.items) ? res.data.items : [];
    const filtered = rawItems
      .filter((it) => {
        const cleanName = typeof it?.name === 'string' ? it.name.trim() : '';
        if (!cleanName || cleanName.length < 2) return false;
        if (BOGUS_ITEM_NAME_RE.test(cleanName)) return false;
        if (opts.autoScanMode && (Number(it?.msrp) || 0) <= 0) return false;
        return true;
      })
      .map((it) => normalizeParsedItem(it))
      .filter((it): it is GeminiParsedItem => Boolean(it));

    return {
      ok: true,
      hasValidInventory: filtered.length > 0,
      rejectionReason:
        filtered.length === 0
          ? String(res.data?.rejectionReason || 'No sellable inventory items detected.')
          : undefined,
      item: filtered[0],
      items: filtered,
      modelUsed: res.modelUsed,
    };
  }

  const systemInstruction = `Expert hardware, power-tool, and wholesale liquidation appraiser.
Identify the pictured item across all provided angles — even bare tools with NO box or barcode — using brand housing colors, battery platform (Milwaukee M18/M12, DeWalt 20V Max, Ryobi 18V/40V, Ridgid, Makita, Craftsman), head geometry, and visible model number.
Keep "description" concise (<=12 words) and "fleaMarketNotes" brief (<=6 words).
Set "resaleValue" to 80% (0.80) of realistic US retail "msrp". Provide visible model # as "sku" or generate a clean brand-prefix SKU.`;

  const promptText =
    normalizedImages.length > 1
      ? `Analyze all ${normalizedImages.length} angles of this item/tool together and return structured JSON.`
      : 'Analyze this product/tool photo and return structured JSON.';

  const res = await runStructuredGeminiCall<Record<string, unknown>>(opts, {
    contents: [...inlineParts, promptText],
    systemInstruction,
    responseSchema: SINGLE_PRODUCT_RESPONSE_SCHEMA,
    preferredThinking: opts.thinkingLevel || 'LOW',
  });

  if (!res.ok) return res;

  const parsedItem = normalizeParsedItem(res.data || {});
  if (!parsedItem) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'Gemini returned an incomplete response without a product name.',
    };
  }

  const isBogus =
    parsedItem.name.length < 2 ||
    BOGUS_ITEM_NAME_RE.test(parsedItem.name);

  if (isBogus) {
    return {
      ok: true,
      hasValidInventory: false,
      rejectionReason: 'No clear product identified in photo.',
      items: [],
      modelUsed: res.modelUsed,
    };
  }

  return {
    ok: true,
    hasValidInventory: true,
    item: parsedItem,
    items: [parsedItem],
    modelUsed: res.modelUsed,
  };
}

export async function generateMarketplaceListings(
  item: Pick<
    PalletItem,
    'name' | 'description' | 'msrp' | 'resaleValue' | 'condition' | 'modelNumber'
  >,
  opts: GeminiConfig
): Promise<GeminiListingResult> {
  if (!item?.name?.trim()) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'Item name is required to generate marketplace listings.',
    };
  }

  const prompt = `You are a professional e-commerce seller and copywriter.
Generate an appealing sales listing for the following liquidation item:
- Name: ${item.name}
- Model #: ${item.modelNumber || 'N/A'}
- Description: ${item.description || 'N/A'}
- Original Retail Price (MSRP): $${item.msrp || 'N/A'}
- Asking Price: $${item.resaleValue || 'N/A'}
- Condition: ${item.condition || 'Like New / Open Box'}

Return structured JSON with:
1. "facebookListing": Optimized for Facebook Marketplace (local pickup, clear bullet highlights, pricing, no spammy hype).
2. "ebayListing": Optimized for eBay (specifications, shipping/returns or as-is clarity, pricing).`;

  const res = await runStructuredGeminiCall<{
    facebookListing?: string;
    ebayListing?: string;
  }>(opts, {
    contents: prompt,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        facebookListing: { type: Type.STRING },
        ebayListing: { type: Type.STRING },
      },
      required: ['facebookListing', 'ebayListing'],
    },
    preferredThinking: opts.thinkingLevel || 'MINIMAL',
  });

  if (!res.ok) return res;

  return {
    ok: true,
    facebookListing: String(res.data?.facebookListing || '').trim(),
    ebayListing: String(res.data?.ebayListing || '').trim(),
    modelUsed: res.modelUsed,
  };
}

export async function matchSalesWithAi(
  sales: SalesLedgerRow[],
  inventory: PalletItem[],
  opts: GeminiConfig
): Promise<GeminiSalesMatchResult> {
  if (!Array.isArray(sales) || sales.length === 0 || !Array.isArray(inventory) || inventory.length === 0) {
    return {
      ok: true,
      matches: [],
      modelUsed: '',
    };
  }

  const salesSubset = sales.slice(0, 30).map((s) => ({
    id: s.id,
    rawDate: s.rawDate,
    description: s.description,
    qty: s.qty,
    unitPrice: s.unitPrice,
    transactionAmount: s.transactionAmount,
  }));

  const activeInventory = inventory.filter((i) => !i?.status || i.status === 'Active');
  const sourceInventory = [...(activeInventory.length > 0 ? activeInventory : inventory)].sort(
    (a, b) => {
      const ta = Date.parse(a?.dateUpdated || a?.dateAdded || '') || 0;
      const tb = Date.parse(b?.dateUpdated || b?.dateAdded || '') || 0;
      return tb - ta;
    }
  );

  const inventorySummary = sourceInventory.slice(0, 200).map((i) => ({
    id: i.id,
    sku: i.sku || '',
    modelNumber: i.modelNumber || '',
    boothNumber: i.boothNumber || '',
    name: i.name || '',
    quantity: i.quantity ?? 1,
    price: i.resaleValue || i.msrp || 0,
    description: String(i.description || '').substring(0, 100),
  }));

  const prompt = `You are an expert wholesale and flea market inventory reconciliation engine.
Match each register sales record to its most likely active inventory item.

Matching Rules (STRICT PRIORITY ORDER):
1. PRIMARY DRIVER — PRICE MATCH: Prioritize matching sale unitPrice to inventory asking price ("price") FIRST — exact matches first, then within ~$1 or a 10-15% booth discount.
2. SECONDARY VERIFICATION — DESCRIPTION & KEYWORDS: Use Description (accounting for brand, model#, singular/plural, and cashier typos) to confirm price matches and break ties.
3. Return "matchedItemId", "confidence" (0-100), and concise 1-sentence "reasoning".
4. If multiple items share the same price and description cannot distinguish them, return the closest candidate with confidence 50-58.
5. If no inventory item matches reasonably on price, set "matchedItemId" to null and confidence to 0.

Sales to match:
${JSON.stringify(salesSubset)}

Active Inventory Catalog:
${JSON.stringify(inventorySummary)}`;

  const res = await runStructuredGeminiCall<{
    matches?: Array<{
      saleId?: string;
      matchedItemId?: string | null;
      confidence?: number;
      reasoning?: string;
    }>;
  }>(opts, {
    contents: prompt,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        matches: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              saleId: { type: Type.STRING },
              matchedItemId: { type: Type.STRING, nullable: true },
              confidence: { type: Type.NUMBER },
              reasoning: { type: Type.STRING },
            },
            required: ['saleId', 'confidence', 'reasoning'],
          },
        },
      },
      required: ['matches'],
    },
    preferredThinking: opts.thinkingLevel || 'MINIMAL',
  });

  if (!res.ok) return res;

  const rawMatches = Array.isArray(res.data?.matches) ? res.data.matches : [];
  const matches: AiSalesMatch[] = rawMatches
    .filter((m) => Boolean(m?.saleId))
    .map((m) => ({
      saleId: String(m.saleId),
      matchedItemId: m.matchedItemId ? String(m.matchedItemId) : null,
      confidence: Math.max(0, Math.min(100, Number(m.confidence) || 0)),
      reasoning: String(m.reasoning || '').trim(),
    }));

  return {
    ok: true,
    matches,
    modelUsed: res.modelUsed,
  };
}

export async function lookupBarcodeWithGemini(
  barcodeOrName: string,
  opts: GeminiConfig & { userSku?: string }
): Promise<GeminiBarcodeLookupResult> {
  const clean = (barcodeOrName || '').trim();
  if (!clean) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'Barcode or product identifier is required.',
    };
  }

  const prompt = `You are an expert e-commerce and liquidation appraiser.
Analyze the retail barcode, UPC, SKU, or product identifier: "${clean}".
Identify the exact product name, concise description (<=15 words), realistic US retail MSRP in USD, suggested resaleValue (80% of MSRP), brief sales note, and SKU${opts.userSku ? ` (use "${opts.userSku}")` : ''}.
If the barcode is unrecognized or fictional and you cannot identify a real product, return name: "Unknown Product" and msrp: 0.`;

  const res = await runStructuredGeminiCall<Record<string, unknown>>(opts, {
    contents: prompt,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        sku: { type: Type.STRING },
        modelNumber: { type: Type.STRING },
        description: { type: Type.STRING },
        msrp: { type: Type.NUMBER },
        resaleValue: { type: Type.NUMBER },
        fleaMarketNotes: { type: Type.STRING },
      },
      required: ['name', 'description', 'msrp', 'resaleValue', 'sku'],
    },
    preferredThinking: opts.thinkingLevel || 'MINIMAL',
  });

  if (!res.ok) return res;

  const parsed = normalizeParsedItem(res.data || {});
  if (!parsed) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'Gemini returned an incomplete barcode lookup without a product name.',
    };
  }
  if (opts.userSku?.trim()) {
    parsed.sku = opts.userSku.trim();
  } else if (!parsed.sku) {
    parsed.sku = clean;
  }

  return {
    ok: true,
    item: parsed,
    modelUsed: res.modelUsed,
  };
}

const RECEIPT_DOCUMENT_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: Type.OBJECT,
  properties: {
    isReceiptOrInvoice: { type: Type.BOOLEAN },
    rejectionReason: { type: Type.STRING },
    supplier: { type: Type.STRING },
    auctionTitle: { type: Type.STRING },
    invoiceNumber: { type: Type.STRING },
    purchaseDate: { type: Type.STRING },
    merchandiseSubtotal: { type: Type.NUMBER },
    buyersPremiumTotal: { type: Type.NUMBER },
    inboundFreightTotal: { type: Type.NUMBER },
    taxTotal: { type: Type.NUMBER },
    otherFeesTotal: { type: Type.NUMBER },
    settlementTotal: { type: Type.NUMBER },
    lots: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          lotNumber: { type: Type.STRING },
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          quantity: { type: Type.INTEGER },
          hammerPrice: { type: Type.NUMBER },
          buyersPremium: { type: Type.NUMBER },
          inboundFreight: { type: Type.NUMBER },
          tax: { type: Type.NUMBER },
          otherFees: { type: Type.NUMBER },
        },
        required: ['lotNumber', 'title', 'hammerPrice'],
      },
    },
  },
  required: ['isReceiptOrInvoice', 'supplier', 'lots'],
};

function sanitizeNonNegativeMoney(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100) / 100;
}

/**
 * Parses an auction settlement receipt or wholesale pickup invoice from scanned PDF page images,
 * phone camera photos, extracted PDF text, or a combination of both.
 * Works seamlessly across 1-page and multi-page (e.g. 5+ page) invoices, extracting all lots
 * and 4-component landed cost totals (merchandise/hammer, buyer's premium, freight, tax/other).
 */
export async function analyzeReceiptDocument(
  input: {
    images?: ImageInput[];
    text?: string;
    fileName?: string;
    pageCount?: number;
  },
  opts: GeminiConfig
): Promise<GeminiReceiptResult> {
  const normalizedImages = normalizeImageInputs(input.images || [], 10);
  const cleanText = String(input.text || '').trim();

  if (normalizedImages.length === 0 && !cleanText) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'A receipt PDF, photo, or invoice text is required.',
    };
  }

  const inlineParts = normalizedImages.map((img) => ({
    inlineData: {
      mimeType: img.mimeType,
      data: img.data,
    },
  }));

  const systemInstruction = `Expert wholesale liquidation & auction settlement receipt parser (HiBid, B-Stock, Liquidation.com, regional auction houses).
1. Inspect ALL provided pages/images and text together as ONE pickup invoice or settlement receipt.
2. If the input is NOT an invoice, receipt, or auction settlement (e.g. blank page, random photo), set "isReceiptOrInvoice": false with brief "rejectionReason" and "lots": [].
3. Extract:
   - "supplier": Auction house or vendor name (e.g. "Jimenez Mr Discount #5 LLC").
   - "auctionTitle": Auction/event title if shown.
   - "invoiceNumber": Invoice #, Settlement #, or Batch/Receipt #.
   - "purchaseDate": Auction/invoice date in YYYY-MM-DD format (e.g. "2026-11-05").
   - "lots": EVERY purchased lot/line item across all pages (lotNumber, title, description, quantity, hammerPrice). NEVER include payment/credit lines like "Receipt", "Global Payments", "Paid", "Receipts Total", or negative amounts like ($664.47) as lots!
   - Invoice-level totals as positive USD numbers:
     * "merchandiseSubtotal": Sum of lot hammer/merchandise prices ("Lot Total" / "Subtotal").
     * "buyersPremiumTotal": "Buyers Premium Total" / auction fees.
     * "inboundFreightTotal": Shipping / delivery / freight charges (0 if pickup / none).
     * "taxTotal": Sales tax total (0 if tax-exempt / none).
     * "otherFeesTotal": Any other non-payment acquisition fees (0 if none).
     * "settlementTotal": Grand total charged ("Settlement Amount" / "Invoice Total", as positive USD).
   - If buyer's premium, tax, or freight is explicitly itemized per lot, populate those optional lot fields too; otherwise leave them 0 so the app allocates invoice-level totals cleanly.`;

  const promptParts: unknown[] = [...inlineParts];
  const metaHint = [
    input.fileName ? `Source file: "${input.fileName}"` : '',
    input.pageCount ? `Total pages: ${input.pageCount}` : '',
    normalizedImages.length > 0 ? `Attached page image(s): ${normalizedImages.length}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  if (cleanText) {
    promptParts.push(
      `Parse this wholesale auction settlement receipt / pickup invoice (${metaHint || 'text input'}). Return structured JSON:\n${cleanText.slice(0, 24000)}`
    );
  } else {
    promptParts.push(
      `Read every scanned page image (${metaHint || 'image input'}) together as a single settlement receipt / pickup invoice. Extract supplier, date, invoice number, all purchased lots, and exact totals.`
    );
  }

  const res = await runStructuredGeminiCall<{
    isReceiptOrInvoice?: boolean;
    rejectionReason?: string;
    supplier?: string;
    auctionTitle?: string;
    invoiceNumber?: string;
    purchaseDate?: string;
    merchandiseSubtotal?: number;
    buyersPremiumTotal?: number;
    inboundFreightTotal?: number;
    taxTotal?: number;
    otherFeesTotal?: number;
    settlementTotal?: number;
    lots?: Array<Record<string, unknown>>;
  }>(opts, {
    contents: promptParts,
    systemInstruction,
    responseSchema: RECEIPT_DOCUMENT_RESPONSE_SCHEMA,
    preferredThinking: opts.thinkingLevel || 'LOW',
  });

  if (!res.ok) return res;

  if (res.data?.isReceiptOrInvoice === false) {
    return {
      ok: true,
      isReceiptOrInvoice: false,
      rejectionReason:
        String(res.data.rejectionReason || '').trim() ||
        'Document did not look like a readable auction receipt or invoice.',
      modelUsed: res.modelUsed,
    };
  }

  const PAYMENT_LINE_RE = /^(receipt|receipts\s+total|payment|global\s+payments|balance|customer\s+balance|paid\s+in\s+full|total|subtotal)$/i;
  const rawLots = Array.isArray(res.data?.lots) ? res.data.lots : [];
  const lots: ReceiptLotDraft[] = [];

  for (let i = 0; i < rawLots.length; i++) {
    const raw = rawLots[i] || {};
    const lotNumber = String(raw.lotNumber ?? '').trim();
    const title = String(raw.title ?? '').trim();
    const description = String(raw.description ?? '').trim();
    const hammerPrice = sanitizeNonNegativeMoney(raw.hammerPrice);

    if (!title && !lotNumber && hammerPrice <= 0) continue;
    if (PAYMENT_LINE_RE.test(lotNumber) || PAYMENT_LINE_RE.test(title)) continue;

    lots.push({
      lotNumber: lotNumber || String(i + 1),
      title: title || `Lot ${lotNumber || i + 1}`,
      description: description || undefined,
      quantity: Math.max(1, Math.round(Number(raw.quantity) || 1)),
      hammerPrice,
      buyersPremium: sanitizeNonNegativeMoney(raw.buyersPremium) || undefined,
      inboundFreight: sanitizeNonNegativeMoney(raw.inboundFreight) || undefined,
      tax: sanitizeNonNegativeMoney(raw.tax) || undefined,
      otherFees: sanitizeNonNegativeMoney(raw.otherFees) || undefined,
    });
  }

  const lotsHammerSum = Math.round(lots.reduce((s, l) => s + l.hammerPrice, 0) * 100) / 100;
  const merchandiseSubtotal =
    sanitizeNonNegativeMoney(res.data?.merchandiseSubtotal) || lotsHammerSum;
  const buyersPremiumTotal = sanitizeNonNegativeMoney(res.data?.buyersPremiumTotal);
  const inboundFreightTotal = sanitizeNonNegativeMoney(res.data?.inboundFreightTotal);
  const taxTotal = sanitizeNonNegativeMoney(res.data?.taxTotal);
  const otherFeesTotal = sanitizeNonNegativeMoney(res.data?.otherFeesTotal);
  const computedSum =
    Math.round(
      (merchandiseSubtotal +
        buyersPremiumTotal +
        inboundFreightTotal +
        taxTotal +
        otherFeesTotal) *
        100
    ) / 100;
  const settlementTotal =
    sanitizeNonNegativeMoney(res.data?.settlementTotal) || computedSum;

  const receipt: ParsedReceiptData = {
    supplier: String(res.data?.supplier || '').trim() || 'Wholesale Auction / Liquidator',
    auctionTitle: String(res.data?.auctionTitle || '').trim() || undefined,
    invoiceNumber: String(res.data?.invoiceNumber || '').trim() || undefined,
    purchaseDate: normalizeReceiptDateToIso(res.data?.purchaseDate),
    pageCount: input.pageCount || normalizedImages.length || 1,
    merchandiseSubtotal,
    buyersPremiumTotal,
    inboundFreightTotal,
    taxTotal,
    otherFeesTotal,
    settlementTotal,
    lots,
  };

  return {
    ok: true,
    isReceiptOrInvoice: true,
    receipt,
    modelUsed: res.modelUsed,
  };
}

/**
 * Parses scanned image-based PDF manifests or multi-page pickup invoices directly with Gemini Vision.
 * By default (`groupAsSinglePallet !== false`), all items across all pages of a single invoice
 * are grouped into ONE combined pallet entry regardless of page count (e.g. 1 to 10+ pages).
 */
export async function analyzeManifestImages(
  images: ImageInput[],
  opts: GeminiConfig & { fileName?: string; groupAsSinglePallet?: boolean }
): Promise<GeminiManifestResult> {
  const normalizedImages = normalizeImageInputs(images || [], 25);
  if (normalizedImages.length === 0) {
    return {
      ok: false,
      code: 'API_ERROR',
      message: 'At least one rendered PDF page image is required.',
    };
  }

  const groupAsSingle = opts.groupAsSinglePallet !== false;
  const systemInstruction = `Expert wholesale pallet manifest & scanned invoice OCR parser.
1. Inspect ALL provided scanned pages together and extract EVERY real sellable item or lot across every page (ignore page headers/footers, buyer address blocks, payment receipts, and grand total summary lines).
2. ${
    groupAsSingle
      ? 'SINGLE-INVOICE GROUPING RULE: Treat ALL pages of this document as ONE pickup invoice belonging to ONE single pallet (even if it spans 2, 5, or more pages or lists multiple lots). Return ONE combined entry in "pallets" with the full invoice landed total as "palletCost" and tag all items with that same "palletName".'
      : 'Detect distinct pallet/lot sections and tag each item with its "palletName" and "palletCost".'
  }
3. Keep "description" <=8 words and "fleaMarketNotes" <=5 words. Preserve SKU/lot numbers in "sku". Estimate realistic US retail "msrp" if missing; set "resaleValue" = 0.80 * msrp. Map status to 'Active' or 'Damaged' (default 'Active').`;

  // Process up to 6 page images per Gemini call so large multi-page scans stay crisp & reliable
  const batchSize = 6;
  const mergedItems: GeminiParsedItem[] = [];
  const mergedPalletMap = new Map<string, GeminiParsedPallet>();
  let modelUsed = '';

  for (let start = 0; start < normalizedImages.length; start += batchSize) {
    const batch = normalizedImages.slice(start, start + batchSize);
    const inlineParts = batch.map((img) => ({
      inlineData: {
        mimeType: img.mimeType,
        data: img.data,
      },
    }));

    const pageLabel = `pages ${start + 1}-${start + batch.length} of ${normalizedImages.length}`;
    const res = await runStructuredGeminiCall<{
      items?: Array<Record<string, unknown>>;
      pallets?: Array<Record<string, unknown>>;
    }>(opts, {
      contents: [
        ...inlineParts,
        `Extract all manifest/invoice line items and pallet info from ${pageLabel}${opts.fileName ? ` of "${opts.fileName}"` : ''}.`,
      ],
      systemInstruction,
      responseSchema: TEXT_MANIFEST_RESPONSE_SCHEMA,
      preferredThinking: opts.thinkingLevel || 'LOW',
    });

    if (!res.ok) return res;
    modelUsed = res.modelUsed;

    const rawItems = Array.isArray(res.data?.items) ? res.data.items : [];
    for (const raw of rawItems) {
      const cleanName = typeof raw?.name === 'string' ? raw.name.trim() : '';
      if (!cleanName || cleanName.length < 2 || BOGUS_ITEM_NAME_RE.test(cleanName)) {
        continue;
      }
      const normalized = normalizeParsedItem(raw);
      if (normalized) {
        mergedItems.push(normalized);
      }
    }

    const rawPallets = Array.isArray(res.data?.pallets) ? res.data.pallets : [];
    for (const p of rawPallets) {
      const pName = String(p?.palletName || '').trim();
      if (!pName) continue;
      const existing = mergedPalletMap.get(pName) || {
        palletName: pName,
        palletCost: Number(p?.palletCost) || 0,
        expectedItemCount: 0,
      };
      if (!existing.palletCost && Number(p?.palletCost) > 0) {
        existing.palletCost = Number(p.palletCost);
      }
      existing.expectedItemCount += Number(p?.expectedItemCount) || 0;
      mergedPalletMap.set(pName, existing);
    }
  }

  let finalPallets = Array.from(mergedPalletMap.values());
  if (groupAsSingle && finalPallets.length > 1) {
    // Collapse multi-batch or multi-lot headers into ONE invoice pallet when single-invoice mode is active
    const primaryName =
      finalPallets[0]?.palletName ||
      (opts.fileName ? opts.fileName.replace(/\.pdf$/i, '') : 'Scanned Invoice Pallet');
    const maxOrSumCost = Math.max(
      ...finalPallets.map((p) => p.palletCost || 0),
      0
    );
    const totalExpected = mergedItems.reduce((s, it) => s + it.quantity, 0);
    finalPallets = [
      {
        palletName: primaryName,
        palletCost: maxOrSumCost,
        expectedItemCount: totalExpected,
      },
    ];
    for (const it of mergedItems) {
      it.palletName = primaryName;
      if (maxOrSumCost > 0) it.palletCost = maxOrSumCost;
    }
  } else if (groupAsSingle && finalPallets.length === 0 && mergedItems.length > 0) {
    const fallbackName = opts.fileName
      ? opts.fileName.replace(/\.pdf$/i, '')
      : 'Scanned Invoice Pallet';
    finalPallets = [
      {
        palletName: fallbackName,
        palletCost: 0,
        expectedItemCount: mergedItems.reduce((s, it) => s + it.quantity, 0),
      },
    ];
  }

  return {
    ok: true,
    hasValidInventory: mergedItems.length > 0,
    items: mergedItems,
    pallets: finalPallets,
    modelUsed,
  };
}
