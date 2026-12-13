import { getBaseSku, getItemRootId, type PalletItem } from '../types';

export interface ParsedAuditQrCode {
  raw: string;
  itemId?: string;
  sku: string;
  baseSku: string;
  legacyPrefixSku?: string;
  unitNumber?: number;
  uniqueScanKey: string;
}

function stripUnitSuffix(
  skuVal: string
): { baseSku: string; inferredUnit?: number; legacyPrefixSku?: string } {
  const trimmed = getBaseSku(skuVal).trim();
  if (!trimmed || trimmed === 'ITEM') return { baseSku: skuVal.trim() };

  const explicitUnitMatch = trimmed.match(/^(.*?)(?:-U|#)(\d+)$/i);
  if (explicitUnitMatch && explicitUnitMatch[1]) {
    const unit = parseInt(explicitUnitMatch[2], 10);
    return {
      baseSku: explicitUnitMatch[1].trim(),
      inferredUnit: Number.isFinite(unit) && unit > 0 ? unit : undefined,
    };
  }

  const numericTailMatch = trimmed.match(/^(.*?)-(\d+)$/);
  if (numericTailMatch && numericTailMatch[1]) {
    return {
      baseSku: trimmed,
      legacyPrefixSku: numericTailMatch[1].trim(),
    };
  }

  return { baseSku: trimmed };
}

export function buildOfflineAuditQrPayload(params: {
  id: string;
  sku: string;
  unit?: number;
}): string {
  const cleanId = String(params.id || '').trim();
  const cleanSku = getBaseSku(params.sku || '');
  const parts = [`ID:${cleanId}`, `SKU:${cleanSku}`];
  if (params.unit && params.unit > 0) {
    parts.push(`U:${Math.floor(params.unit)}`);
  }
  return parts.join('|');
}

export function parseAuditQrCode(rawCode: string): ParsedAuditQrCode {
  const clean = (rawCode || '').trim();
  if (!clean) {
    return {
      raw: '',
      sku: '',
      baseSku: '',
      uniqueScanKey: '',
    };
  }

  // 1. Structured pipe-delimited offline QR identifier: "ID:abc|SKU:2658-20|U:1"
  if (clean.includes('|') || /^(?:ID|SKU|U):/i.test(clean)) {
    const segments = clean
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
    let itemId: string | undefined;
    let sku = '';
    let unitNumber: number | undefined;

    for (const seg of segments) {
      const colonIdx = seg.indexOf(':');
      if (colonIdx === -1) continue;
      const key = seg.slice(0, colonIdx).trim().toUpperCase();
      const val = seg.slice(colonIdx + 1).trim();
      if (!val) continue;

      if (key === 'ID') {
        itemId = val;
      } else if (key === 'SKU' || key === 'ITEM' || key === 'SERIAL') {
        sku = val;
      } else if (key === 'U' || key === 'UNIT') {
        const parsedU = parseInt(val, 10);
        if (Number.isFinite(parsedU) && parsedU > 0) {
          unitNumber = parsedU;
        }
      }
    }

    if (itemId || sku) {
      const { baseSku, inferredUnit, legacyPrefixSku } = stripUnitSuffix(sku || itemId || '');
      const finalUnit = unitNumber ?? inferredUnit;
      const finalSku = sku || itemId || '';
      const identityBase = (itemId || baseSku || finalSku).toLowerCase();
      const uniqueScanKey = finalUnit ? `${identityBase}#U${finalUnit}` : identityBase;

      return {
        raw: clean,
        itemId,
        sku: finalSku,
        baseSku: baseSku || finalSku,
        legacyPrefixSku,
        unitNumber: finalUnit,
        uniqueScanKey,
      };
    }
  }

  // 2. Legacy URL payload containing ?sku=... or ?item=... or ?id=...
  if (clean.includes('?') || clean.startsWith('http://') || clean.startsWith('https://')) {
    try {
      const queryIndex = clean.indexOf('?');
      if (queryIndex !== -1) {
        const queryPart = clean.substring(queryIndex).split('#')[0];
        const urlParams = new URLSearchParams(queryPart);
        const skuParam =
          urlParams.get('sku') ||
          urlParams.get('SKU') ||
          urlParams.get('item') ||
          urlParams.get('code') ||
          urlParams.get('q');
        const idParam = urlParams.get('id') || urlParams.get('ID') || undefined;
        const unitParam = urlParams.get('unit') || urlParams.get('u') || urlParams.get('U');
        const explicitUrlUnit = unitParam ? parseInt(unitParam, 10) : NaN;
        if (skuParam || idParam) {
          let decodedSku = (skuParam || idParam || '').trim();
          try {
            decodedSku = decodeURIComponent(decodedSku).trim();
          } catch {
            // already decoded
          }
          let decodedId = idParam;
          if (decodedId) {
            try {
              decodedId = decodeURIComponent(decodedId).trim();
            } catch {
              decodedId = decodedId.trim();
            }
          }
          const { baseSku, inferredUnit, legacyPrefixSku } = stripUnitSuffix(decodedSku);
          const finalUnit =
            Number.isFinite(explicitUrlUnit) && explicitUrlUnit > 0
              ? explicitUrlUnit
              : inferredUnit;
          const identityBase = (decodedId || baseSku || decodedSku).toLowerCase();
          return {
            raw: clean,
            itemId: decodedId,
            sku: decodedSku,
            baseSku: baseSku || decodedSku,
            legacyPrefixSku,
            unitNumber: finalUnit,
            uniqueScanKey: finalUnit ? `${identityBase}#U${finalUnit}` : identityBase,
          };
        }
      }
    } catch {
      // fall through
    }
  }

  // 3. Key-value format like "SKU: MA-001" or "sku=MA-001"
  const kvMatch = clean.match(/^(?:sku|serial|item|id)[\s=:]+([A-Za-z0-9\-_#. ()/]+)$/i);
  if (kvMatch && kvMatch[1]) {
    const extracted = kvMatch[1].trim();
    const { baseSku, inferredUnit, legacyPrefixSku } = stripUnitSuffix(extracted);
    const identityBase = (baseSku || extracted).toLowerCase();
    return {
      raw: clean,
      sku: extracted,
      baseSku: baseSku || extracted,
      legacyPrefixSku,
      unitNumber: inferredUnit,
      uniqueScanKey: inferredUnit ? `${identityBase}#U${inferredUnit}` : identityBase,
    };
  }

  // 4. Plain SKU / barcode string
  const { baseSku, inferredUnit, legacyPrefixSku } = stripUnitSuffix(clean);
  const identityBase = (baseSku || clean).toLowerCase();
  return {
    raw: clean,
    sku: clean,
    baseSku: baseSku || clean,
    legacyPrefixSku,
    unitNumber: inferredUnit,
    uniqueScanKey: inferredUnit ? `${identityBase}#U${inferredUnit}` : identityBase,
  };
}

export function extractSkuFromCode(rawCode: string): string {
  const parsed = parseAuditQrCode(rawCode);
  return parsed.baseSku || parsed.sku;
}

export function findMatchingInventoryItem(
  rawCode: string,
  pool: PalletItem[]
): { item?: PalletItem; parsed: ParsedAuditQrCode } {
  const parsed = parseAuditQrCode(rawCode);
  if (!pool || pool.length === 0 || (!parsed.sku && !parsed.itemId)) {
    return { item: undefined, parsed };
  }

  const qId = (parsed.itemId || '').toLowerCase().trim();
  const qRootId = qId ? getItemRootId(qId).toLowerCase().trim() : '';
  const qBaseSku = (parsed.baseSku || '').toLowerCase().trim();
  const qSku = (parsed.sku || '').toLowerCase().trim();
  const qLegacyPrefix = (parsed.legacyPrefixSku || '').toLowerCase().trim();
  const qRaw = (rawCode || '').toLowerCase().trim();

  const pickBest = (candidates: PalletItem[]): PalletItem | undefined => {
    if (candidates.length === 0) return undefined;
    return candidates.find((c) => c.status === 'Active') || candidates[0];
  };

  if (qId) {
    // 1a. Exact item ID match FIRST (so scanning a Sold physical tag returns that exact Sold item for Smart Tag-Swap)
    const exactIdCandidates = pool.filter(
      (item) => (item.id || '').toLowerCase().trim() === qId
    );
    const bestExactById = pickBest(exactIdCandidates);
    if (bestExactById) return { item: bestExactById, parsed };

    // 1b. Root ID fallback for split/reconciled siblings
    if (qRootId) {
      const rootIdCandidates = pool.filter((item) => {
        const iRoot = (item.rootId || getItemRootId(item)).toLowerCase().trim();
        return iRoot === qRootId;
      });
      const bestByRoot = pickBest(rootIdCandidates);
      if (bestByRoot) return { item: bestByRoot, parsed };
    }
  }

  const exactCandidates = pool.filter((item) => {
    const iSku = (item.sku || '').toLowerCase().trim();
    const iBase = getBaseSku(item.sku || '').toLowerCase().trim();
    const iModel = (item.modelNumber || '').toLowerCase().trim();
    return (
      (iSku && (iSku === qBaseSku || iSku === qSku || iSku === qRaw)) ||
      (iBase &&
        iBase !== 'item' &&
        (iBase === qBaseSku ||
          iBase === qSku ||
          (qLegacyPrefix && iBase === qLegacyPrefix))) ||
      (iModel &&
        (iModel === qBaseSku ||
          iModel === qSku ||
          (qLegacyPrefix && iModel === qLegacyPrefix) ||
          iModel
            .split(/[\/,;()]+/)
            .map((s) => s.trim())
            .some(
              (tok) =>
                tok &&
                (tok === qBaseSku || tok === qSku || (qLegacyPrefix && tok === qLegacyPrefix))
            )))
    );
  });
  const bestExact = pickBest(exactCandidates);
  if (bestExact) return { item: bestExact, parsed };

  const normQueries = Array.from(
    new Set(
      [qBaseSku, qSku, qLegacyPrefix]
        .filter(Boolean)
        .map((s) => s!.replace(/[^a-z0-9]/g, ''))
        .filter((s) => s.length >= 3)
    )
  );

  const fuzzyCandidates = pool.filter((item) => {
    const iBase = getBaseSku(item.sku || '').toLowerCase().trim();
    const normSku = iBase === 'item' ? '' : iBase.replace(/[^a-z0-9]/g, '');
    const normModel = (item.modelNumber || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const iId = (item.id || '').toLowerCase().trim();
    const iName = (item.name || '').toLowerCase().trim();

    if (iId && (iId === qSku || iId === qRaw)) return true;
    if (qBaseSku && iName === qBaseSku) return true;

    for (const nq of normQueries) {
      if (normSku && normSku === nq) return true;
      if (normModel && normModel === nq) return true;
      if (nq.length >= 5 && normSku.startsWith(nq)) return true;
      if (nq.length >= 5 && normModel.includes(nq)) return true;
    }
    return false;
  });

  return { item: pickBest(fuzzyCandidates), parsed };
}

let jsQrModulePromise: Promise<typeof import('jsqr')> | null = null;

async function loadJsQR() {
  if (!jsQrModulePromise) {
    jsQrModulePromise = import('jsqr');
  }
  const mod = await jsQrModulePromise;
  return mod.default;
}

export async function decodeQrFromVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement
): Promise<string | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const jsQR = await loadJsQR();

  const scale = Math.min(1, 960 / vw);
  const w = Math.max(1, Math.floor(vw * scale));
  const h = Math.max(1, Math.floor(vh * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  ctx.drawImage(video, 0, 0, w, h);
  const fullData = ctx.getImageData(0, 0, w, h);
  const fullQr = jsQR(fullData.data, w, h, { inversionAttempts: 'attemptBoth' });
  if (fullQr && fullQr.data) {
    return fullQr.data;
  }

  if (vw > 560 && vh > 560) {
    const cropSize = Math.min(560, Math.floor(Math.min(vw, vh) * 0.72));
    const sx = Math.floor((vw - cropSize) / 2);
    const sy = Math.floor((vh - cropSize) / 2);
    if (canvas.width !== cropSize) canvas.width = cropSize;
    if (canvas.height !== cropSize) canvas.height = cropSize;
    ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, cropSize, cropSize);
    const cropData = ctx.getImageData(0, 0, cropSize, cropSize);
    const cropQr = jsQR(cropData.data, cropSize, cropSize, { inversionAttempts: 'attemptBoth' });
    if (cropQr && cropQr.data) {
      return cropQr.data;
    }
  }

  return null;
}

export async function enableContinuousCameraFocus(stream: MediaStream): Promise<void> {
  try {
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return;
    const caps = track.getCapabilities() as { focusMode?: string[] };
    if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
      await track.applyConstraints({
        advanced: [{ focusMode: 'continuous' } as unknown as MediaTrackConstraintSet],
      });
    }
  } catch {
    // Ignore unsupported focus constraints
  }
}
