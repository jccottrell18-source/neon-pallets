import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';
import jsQR from 'jsqr';

export interface DecodedBarcodeResult {
  rawValue: string;
  format: string;
}

export interface CropBoxRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

const RETAIL_AND_QR_FORMATS = [
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.ITF,
  BarcodeFormat.QR_CODE,
];

let sharedZxingReader: MultiFormatReader | null = null;
function getZxingReader(): MultiFormatReader {
  if (!sharedZxingReader) {
    const hints = new Map();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, RETAIL_AND_QR_FORMATS);
    hints.set(DecodeHintType.TRY_HARDER, true);
    sharedZxingReader = new MultiFormatReader();
    sharedZxingReader.setHints(hints);
  }
  return sharedZxingReader;
}

type NativeBarcodeDetector = {
  detect: (
    source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
  ) => Promise<Array<{ rawValue?: string; format?: string }>>;
};

let cachedNativeDetector: NativeBarcodeDetector | null | undefined = undefined;
function getNativeBarcodeDetector(): NativeBarcodeDetector | null {
  if (cachedNativeDetector !== undefined) return cachedNativeDetector;
  if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
    try {
      const BarcodeDetectorCtor = (
        window as unknown as {
          BarcodeDetector: new (opts?: { formats?: string[] }) => NativeBarcodeDetector;
        }
      ).BarcodeDetector;
      cachedNativeDetector = new BarcodeDetectorCtor({
        formats: ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128', 'code_39', 'itf', 'qr_code'],
      });
      return cachedNativeDetector;
    } catch {
      try {
        const BarcodeDetectorCtor = (
          window as unknown as { BarcodeDetector: new () => NativeBarcodeDetector }
        ).BarcodeDetector;
        cachedNativeDetector = new BarcodeDetectorCtor();
        return cachedNativeDetector;
      } catch {
        cachedNativeDetector = null;
      }
    }
  }
  cachedNativeDetector = null;
  return null;
}

let videoDecodeTickCounter = 0;
let sharedCropCanvas: HTMLCanvasElement | null = null;

export function decodeImageDataWithZxing(
  imageData: ImageData,
  tryInverted = true
): DecodedBarcodeResult | null {
  const { data, width, height } = imageData;
  if (!width || !height) return null;

  const pixelCount = width * height;
  const luminances = new Uint8ClampedArray(pixelCount);
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    luminances[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }

  const reader = getZxingReader();
  try {
    const source = new RGBLuminanceSource(luminances, width, height);
    const bitmap = new BinaryBitmap(new HybridBinarizer(source));
    const result = reader.decodeWithState(bitmap);
    const text = result?.getText?.()?.trim();
    if (text) {
      return {
        rawValue: text,
        format: BarcodeFormat[result.getBarcodeFormat()] || 'BARCODE',
      };
    }
  } catch {
    if (tryInverted) {
      try {
        const inverted = new Uint8ClampedArray(pixelCount);
        for (let i = 0; i < pixelCount; i++) {
          inverted[i] = 255 - luminances[i];
        }
        const invSource = new RGBLuminanceSource(inverted, width, height);
        const invBitmap = new BinaryBitmap(new HybridBinarizer(invSource));
        const invRes = reader.decodeWithState(invBitmap);
        const invText = invRes?.getText?.()?.trim();
        if (invText) {
          return {
            rawValue: invText,
            format: BarcodeFormat[invRes.getBarcodeFormat()] || 'BARCODE',
          };
        }
      } catch {
        // Ignore not found
      }
    }
  } finally {
    reader.reset();
  }
  return null;
}

export function decodeBarcodeFromImageData(
  imageData: ImageData,
  tryInverted = true
): DecodedBarcodeResult | null {
  if (!imageData || !imageData.width || !imageData.height) return null;

  const zxingRes = decodeImageDataWithZxing(imageData, tryInverted);
  if (zxingRes) return zxingRes;

  const qrRes = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: tryInverted ? 'attemptBoth' : 'dontInvert',
  });
  if (qrRes?.data) {
    return {
      rawValue: qrRes.data.trim(),
      format: 'QR_CODE',
    };
  }
  return null;
}

export async function decodeBarcodeFromVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement
): Promise<DecodedBarcodeResult | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;

  const nativeDetector = getNativeBarcodeDetector();
  if (nativeDetector) {
    try {
      const detected = await nativeDetector.detect(video);
      if (Array.isArray(detected) && detected.length > 0) {
        const hit = detected.find((d) => d?.rawValue && String(d.rawValue).trim().length >= 4);
        if (hit && hit.rawValue) {
          return {
            rawValue: String(hit.rawValue).trim(),
            format: String(hit.format || 'BARCODE').toUpperCase(),
          };
        }
      }
    } catch {
      // Fall through to ZXing + jsQR
    }
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  videoDecodeTickCounter = (videoDecodeTickCounter + 1) % 10000;
  const runDeepSweep = videoDecodeTickCounter % 3 === 0;

  // Pass 2: Native-resolution center crop
  if (vw >= 480 && vh >= 360) {
    const cropW = Math.min(660, Math.floor(vw * 0.62));
    const cropH = Math.min(350, Math.floor(vh * 0.44));
    const sx = Math.floor((vw - cropW) / 2);
    const sy = Math.floor((vh - cropH) / 2);
    if (canvas.width !== cropW) canvas.width = cropW;
    if (canvas.height !== cropH) canvas.height = cropH;
    ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, cropW, cropH);
    const centerData = ctx.getImageData(0, 0, cropW, cropH);
    const centerRes = decodeBarcodeFromImageData(centerData, runDeepSweep);
    if (centerRes) return centerRes;
  }

  // Pass 3: Full-frame sweep every 3rd tick or on smaller streams
  if (runDeepSweep || vw < 480 || vh < 360) {
    const scale = Math.min(1, 780 / vw);
    const w = Math.max(1, Math.floor(vw * scale));
    const h = Math.max(1, Math.floor(vh * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.drawImage(video, 0, 0, w, h);
    const fullData = ctx.getImageData(0, 0, w, h);
    const fullRes = decodeBarcodeFromImageData(fullData, true);
    if (fullRes) return fullRes;
  }

  return null;
}

export async function decodeBarcodeFromImageUrl(
  srcUrl: string
): Promise<DecodedBarcodeResult | null> {
  if (!srcUrl || typeof Image === 'undefined' || typeof document === 'undefined') {
    return null;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      const nativeDetector = getNativeBarcodeDetector();
      if (nativeDetector) {
        try {
          const hits = await nativeDetector.detect(img);
          if (Array.isArray(hits) && hits.length > 0 && hits[0]?.rawValue) {
            resolve({
              rawValue: String(hits[0].rawValue).trim(),
              format: String(hits[0].format || 'BARCODE').toUpperCase(),
            });
            return;
          }
        } catch {
          // Continue to ZXing + jsQR
        }
      }

      const canvas = document.createElement('canvas');
      const maxDim = 1200;
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      if (!w || !h) {
        resolve(null);
        return;
      }
      if (w > maxDim) {
        h = Math.round((h * maxDim) / w);
        w = maxDim;
      }
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      resolve(decodeBarcodeFromImageData(imageData, true));
    };
    img.onerror = () => resolve(null);
    img.src = srcUrl;
  });
}

/**
 * Pure helper converting Gemini 0-1000 normalized [ymin, xmin, ymax, xmax] bounding box
 * into clamped pixel crop coordinates with 8% padding.
 */
export function computeBox2dCropRect(
  box2d: number[],
  imageWidth: number,
  imageHeight: number
): CropBoxRect | null {
  if (!Array.isArray(box2d) || box2d.length < 4 || imageWidth <= 0 || imageHeight <= 0) {
    return null;
  }
  const [rawYmin, rawXmin, rawYmax, rawXmax] = box2d.map((n) => Number(n));
  if (
    [rawYmin, rawXmin, rawYmax, rawXmax].some((n) => Number.isNaN(n)) ||
    rawYmax - rawYmin < 35 ||
    rawXmax - rawXmin < 35
  ) {
    return null;
  }

  const boxW = rawXmax - rawXmin;
  const boxH = rawYmax - rawYmin;
  const padX = boxW * 0.08;
  const padY = boxH * 0.08;

  const normX1 = Math.max(0, (rawXmin - padX) / 1000);
  const normY1 = Math.max(0, (rawYmin - padY) / 1000);
  const normX2 = Math.min(1, (rawXmax + padX) / 1000);
  const normY2 = Math.min(1, (rawYmax + padY) / 1000);

  const sx = Math.floor(normX1 * imageWidth);
  const sy = Math.floor(normY1 * imageHeight);
  const sw = Math.min(imageWidth - sx, Math.max(1, Math.floor((normX2 - normX1) * imageWidth)));
  const sh = Math.min(imageHeight - sy, Math.max(1, Math.floor((normY2 - normY1) * imageHeight)));

  return { sx, sy, sw, sh };
}

export async function cropItemFromGroupToPersistentDataUrl(
  sourceDataUrl: string,
  box2d: number[],
  maxChars = 68000
): Promise<string> {
  if (
    !sourceDataUrl ||
    typeof Image === 'undefined' ||
    typeof document === 'undefined' ||
    !computeBox2dCropRect(box2d, 1000, 1000)
  ) {
    return '';
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        const rect = computeBox2dCropRect(box2d, iw, ih);
        if (!rect) {
          resolve('');
          return;
        }

        if (!sharedCropCanvas) {
          sharedCropCanvas = document.createElement('canvas');
        }
        const canvas = sharedCropCanvas;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve('');
          return;
        }

        const steps = [
          { dim: 640, q: 0.75 },
          { dim: 520, q: 0.68 },
          { dim: 420, q: 0.62 },
        ];
        let lastOut = '';
        for (const step of steps) {
          let outW = rect.sw;
          let outH = rect.sh;
          if (outW > step.dim || outH > step.dim) {
            if (outW > outH) {
              outH = Math.round((outH * step.dim) / outW);
              outW = step.dim;
            } else {
              outW = Math.round((outW * step.dim) / outH);
              outH = step.dim;
            }
          }
          canvas.width = Math.max(1, outW);
          canvas.height = Math.max(1, outH);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(
            img,
            rect.sx,
            rect.sy,
            rect.sw,
            rect.sh,
            0,
            0,
            canvas.width,
            canvas.height
          );
          const dataUrl = canvas.toDataURL('image/jpeg', step.q);
          lastOut = dataUrl;
          if (dataUrl.length <= maxChars) {
            resolve(dataUrl);
            return;
          }
        }
        resolve(lastOut);
      } catch {
        resolve('');
      }
    };
    img.onerror = () => resolve('');
    img.src = sourceDataUrl;
  });
}

export async function cropItemFromGroupDataUrl(
  sourceDataUrl: string,
  box2d: number[],
  fileNamePrefix = 'group-item'
): Promise<File | null> {
  const dataUrl = await cropItemFromGroupToPersistentDataUrl(sourceDataUrl, box2d, 72000);
  if (!dataUrl) return null;
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    return new File([blob], `${fileNamePrefix}-${Date.now()}.jpg`, { type: 'image/jpeg' });
  } catch {
    return null;
  }
}

export function sampleVideoFrameSignature(
  video: HTMLVideoElement,
  sampleCanvas: HTMLCanvasElement
): Uint8Array | null {
  if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return null;
  const w = 64;
  const h = 48;
  if (sampleCanvas.width !== w) sampleCanvas.width = w;
  if (sampleCanvas.height !== h) sampleCanvas.height = h;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const sig = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < sig.length; i++, p += 4) {
    sig[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return sig;
}

export function computeSignatureDifference(a: Uint8Array | null, b: Uint8Array | null): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 999;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.length;
}

export interface InventoryFrameEvaluation {
  isCandidate: boolean;
  reason: 'ok' | 'dark' | 'glare' | 'blank' | 'hand';
  hint: string;
  signature: Uint8Array | null;
}

export function evaluateVideoFrameForInventory(
  video: HTMLVideoElement,
  sampleCanvas: HTMLCanvasElement,
  softwareScale = 1
): InventoryFrameEvaluation {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) {
    return { isCandidate: false, reason: 'blank', hint: 'Starting camera...', signature: null };
  }

  const w = 64;
  const h = 48;
  if (sampleCanvas.width !== w) sampleCanvas.width = w;
  if (sampleCanvas.height !== h) sampleCanvas.height = h;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { isCandidate: false, reason: 'blank', hint: 'Camera initializing...', signature: null };
  }

  const scale = Math.max(1, Math.min(4, Number(softwareScale) || 1));
  const cropW = Math.max(32, Math.floor(vw / scale));
  const cropH = Math.max(24, Math.floor(vh / scale));
  const sx = Math.floor((vw - cropW) / 2);
  const sy = Math.floor((vh - cropH) / 2);

  ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const totalPixels = w * h;
  const luma = new Uint8Array(totalPixels);
  const skinMask = new Uint8Array(totalPixels);

  let lumaSum = 0;
  let darkPixels = 0;
  let brightPixels = 0;

  const roiX1 = 12;
  const roiX2 = 52;
  const roiY1 = 8;
  const roiY2 = 40;
  let roiCount = 0;
  let roiSkinCount = 0;

  for (let y = 0, i = 0, p = 0; y < h; y++) {
    const inRoiY = y >= roiY1 && y < roiY2;
    for (let x = 0; x < w; x++, i++, p += 4) {
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const yVal = (r * 77 + g * 150 + b * 29) >> 8;
      luma[i] = yVal;
      lumaSum += yVal;
      if (yVal < 24) darkPixels++;
      if (yVal > 245) brightPixels++;

      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      const chroma = maxC - minC;
      const isVividToolHousing =
        (r > 155 && r > g * 1.8 && r > b * 1.8) ||
        (r > 165 && g > 130 && b < 65) ||
        g > r + 15 ||
        chroma > 115;

      if (!isVividToolHousing && yVal > 40 && yVal < 235) {
        const cb = 128 + ((-43 * r - 85 * g + 128 * b) >> 8);
        const cr = 128 + ((128 * r - 107 * g - 21 * b) >> 8);
        if (
          r > 85 &&
          g > 38 &&
          b > 20 &&
          r > g &&
          r > b &&
          chroma >= 14 &&
          r - g >= 12 &&
          cb >= 80 &&
          cb <= 127 &&
          cr >= 134 &&
          cr <= 174
        ) {
          skinMask[i] = 1;
        }
      }

      if (inRoiY && x >= roiX1 && x < roiX2) {
        roiCount++;
        if (skinMask[i]) roiSkinCount++;
      }
    }
  }

  const meanLuma = lumaSum / totalPixels;
  const darkRatio = darkPixels / totalPixels;
  const brightRatio = brightPixels / totalPixels;

  if (meanLuma < 28 || darkRatio > 0.72) {
    return {
      isCandidate: false,
      reason: 'dark',
      hint: 'Camera dark — point at a well-lit inventory item',
      signature: luma,
    };
  }

  if (meanLuma > 240 || brightRatio > 0.78) {
    return {
      isCandidate: false,
      reason: 'glare',
      hint: 'Too bright — adjust angle to reduce glare',
      signature: luma,
    };
  }

  let varSum = 0;
  for (let i = 0; i < totalPixels; i++) {
    const diff = luma[i] - meanLuma;
    varSum += diff * diff;
  }
  const lumaStdDev = Math.sqrt(varSum / totalPixels);

  let roiEdgeSum = 0;
  let roiSharpEdges = 0;
  let roiNonSkinSharpEdges = 0;
  let roiInnerSamples = 0;

  for (let y = roiY1; y < roiY2 - 1; y++) {
    for (let x = roiX1; x < roiX2 - 1; x++) {
      const idx = y * w + x;
      const grad = Math.abs(luma[idx + 1] - luma[idx]) + Math.abs(luma[idx + w] - luma[idx]);
      roiEdgeSum += grad;
      roiInnerSamples++;
      if (grad >= 26) {
        roiSharpEdges++;
        if (!skinMask[idx] && !skinMask[idx + 1] && !skinMask[idx + w]) {
          roiNonSkinSharpEdges++;
        }
      }
    }
  }

  const centerEdgeMean = roiInnerSamples > 0 ? roiEdgeSum / roiInnerSamples : 0;
  const sharpEdgeRatio = roiInnerSamples > 0 ? roiSharpEdges / roiInnerSamples : 0;
  const nonSkinSharpEdgeRatio = roiInnerSamples > 0 ? roiNonSkinSharpEdges / roiInnerSamples : 0;
  const roiSkinRatio = roiCount > 0 ? roiSkinCount / roiCount : 0;

  if (roiSkinRatio > 0.32 && nonSkinSharpEdgeRatio < 0.13) {
    return {
      isCandidate: false,
      reason: 'hand',
      hint: 'Hand detected — place tool or box in center of frame',
      signature: luma,
    };
  }

  if (lumaStdDev < 17.5 || centerEdgeMean < 10.5 || sharpEdgeRatio < 0.085) {
    return {
      isCandidate: false,
      reason: 'blank',
      hint: 'Point camera at an inventory item or barcode',
      signature: luma,
    };
  }

  return {
    isCandidate: true,
    reason: 'ok',
    hint: 'Inventory item detected — hold steady to auto-scan...',
    signature: luma,
  };
}
