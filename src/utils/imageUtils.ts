/**
 * Pure client-side image URL, multi-photo gallery, compression, and legacy attachment helpers.
 * Zero server dependencies: legacy `/api/attachments/...` paths are preserved verbatim for JSON round-trips.
 */

const MAX_IMAGE_FIELD_CHARS = 350000;
const TARGET_SINGLE_PHOTO_MAX_CHARS = 72000;

export function isLegacyAttachmentUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return url.trim().startsWith('/api/attachments/');
}

export function getDisplayImageUrl(url: string | null | undefined): string {
  if (!url || !url.trim()) return '';

  const cleanUrl = url.trim();

  if (cleanUrl === '[Embedded Photo]' || cleanUrl === '[Photo Stored Locally]') {
    return '';
  }

  // Handle Google Sheets =IMAGE("https://...") formulas
  if (cleanUrl.toUpperCase().includes('IMAGE(')) {
    const match = cleanUrl.match(/["']([^"']+)["']/);
    if (match && match[1]) {
      return getDisplayImageUrl(match[1]);
    }
    return '';
  }

  if (cleanUrl.startsWith('data:') || cleanUrl.startsWith('blob:')) {
    return cleanUrl;
  }

  // Extract Google Drive File ID if present
  let fileId: string | null = null;
  const fileDMatch = cleanUrl.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fileDMatch && fileDMatch[1]) {
    fileId = fileDMatch[1];
  }
  if (!fileId) {
    const idParamMatch = cleanUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (idParamMatch && idParamMatch[1]) {
      fileId = idParamMatch[1];
    }
  }
  if (!fileId) {
    const slashDMatch = cleanUrl.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/);
    if (slashDMatch && slashDMatch[1]) {
      fileId = slashDMatch[1];
    }
  }
  if (!fileId) {
    const dPathMatch = cleanUrl.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (dPathMatch && dPathMatch[1]) {
      fileId = dPathMatch[1];
    }
  }

  if (fileId) {
    return `https://drive.google.com/thumbnail?id=${fileId}&sz=w1000`;
  }

  if (
    cleanUrl.startsWith('http://') ||
    cleanUrl.startsWith('https://') ||
    cleanUrl.startsWith('/')
  ) {
    return cleanUrl;
  }

  return '';
}

/**
 * Returns a browser-renderable `<img>` src, returning '' for server-relative `/api/attachments/...`
 * paths so static PWA builds never trigger broken 404 image requests.
 */
export function getRenderableImageSrc(url: string | null | undefined): string {
  const display = getDisplayImageUrl(url);
  if (!display || isLegacyAttachmentUrl(display)) return '';
  return display;
}

export function parseImageUrls(raw: string | undefined | null): string[] {
  if (!raw || !raw.trim()) return [];

  const text = raw.trim();
  let extracted: string[] = [];

  if (text.includes('|||')) {
    extracted = text
      .split('|||')
      .map((s) => s.trim())
      .filter(Boolean);
  } else if (text.includes('data:image/')) {
    if (text.includes(',data:image/')) {
      const parts = text.split(',data:image/');
      extracted = parts
        .map((part, index) => {
          const trimmed = part.trim();
          return index === 0 ? trimmed : `data:image/${trimmed}`;
        })
        .filter(Boolean);
    } else if (text.startsWith('data:image/')) {
      const nextUrlMatch = text.match(/,(https?:\/\/|\/api\/)/);
      if (nextUrlMatch && typeof nextUrlMatch.index === 'number') {
        const dataUriPart = text.substring(0, nextUrlMatch.index).trim();
        const restPart = text.substring(nextUrlMatch.index + 1).trim();
        extracted = [dataUriPart, ...parseImageUrls(restPart)];
      } else {
        extracted = [text];
      }
    } else {
      const dataIdx = text.indexOf(',data:image/');
      if (dataIdx !== -1) {
        extracted = [
          ...parseImageUrls(text.substring(0, dataIdx)),
          ...parseImageUrls(text.substring(dataIdx + 1)),
        ];
      } else {
        extracted = [text];
      }
    }
  } else {
    extracted = text
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return extracted.map(getDisplayImageUrl).filter(Boolean);
}

export function getPrimaryImageUrl(raw: string | undefined | null): string | null {
  const urls = parseImageUrls(raw);
  return urls.length > 0 ? urls[0] : null;
}

export function joinImageUrls(urls: string[]): string {
  return urls.filter(Boolean).join('|||');
}

export function appendImageUrlToField(
  existing: string | undefined | null,
  newUrl: string
): string {
  const urls = parseImageUrls(existing || '');
  if (!newUrl || !newUrl.trim()) return joinImageUrls(urls);
  const cleanNew = newUrl.trim();
  if (!urls.includes(cleanNew)) {
    const candidateList = [...urls, cleanNew];
    const joined = joinImageUrls(candidateList);
    if (joined.length <= MAX_IMAGE_FIELD_CHARS) {
      return joined;
    }
    if (urls.length >= 1) {
      const twoPhotoJoined = joinImageUrls([urls[0], cleanNew]);
      if (twoPhotoJoined.length <= MAX_IMAGE_FIELD_CHARS) {
        return twoPhotoJoined;
      }
    }
  }
  return joinImageUrls(urls);
}

export function mergeImageUrlFields(
  primaryField: string | undefined | null,
  secondaryField: string | undefined | null
): string {
  const primaryUrls = parseImageUrls(primaryField || '');
  const secondaryUrls = parseImageUrls(secondaryField || '');
  let merged = joinImageUrls(primaryUrls);
  for (const url of secondaryUrls) {
    merged = appendImageUrlToField(merged, url);
  }
  return merged;
}

export function removeImageUrlFromField(
  existing: string | undefined | null,
  targetIndex: number
): string {
  const urls = parseImageUrls(existing || '');
  return joinImageUrls(urls.filter((_, idx) => idx !== targetIndex));
}

/**
 * Sanitizes an external listing/reference URL (Facebook Marketplace, eBay, Drive, etc.)
 * to allow ONLY http:// and https:// URLs, blocking javascript:/vbscript:/data: XSS vectors.
 */
export function sanitizeExternalUrl(url?: string | null): string {
  if (!url) return '';
  const cleaned = String(url).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned)) return '';
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return cleaned;
    }
    return '';
  } catch {
    return '';
  }
}

export function resolveViewableDocumentUrl(rawUrl: string): string {
  const url = (rawUrl || '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!url) return '';

  // Allow ONLY http(s), blob:, and safe image/PDF data URIs (never javascript:, vbscript:, data:text/html, data:image/svg+xml)
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? url : '';
    } catch {
      return '';
    }
  }
  if (/^blob:/i.test(url)) {
    return url;
  }
  if (!/^data:/i.test(url)) {
    return '';
  }

  try {
    const commaIdx = url.indexOf(',');
    if (commaIdx === -1) return '';
    const header = url.slice(5, commaIdx);
    const mime = (header.split(';')[0] || '').trim().toLowerCase();
    const ALLOWED_DATA_MIMES = new Set([
      'image/png',
      'image/jpeg',
      'image/jpg',
      'image/webp',
      'image/gif',
      'application/pdf',
    ]);
    if (!ALLOWED_DATA_MIMES.has(mime)) {
      return '';
    }
    const isBase64 = /;base64/i.test(header);
    const dataPart = url.slice(commaIdx + 1);
    const byteString = isBase64 ? atob(dataPart) : decodeURIComponent(dataPart);
    const bytes = new Uint8Array(byteString.length);
    for (let i = 0; i < byteString.length; i++) {
      bytes[i] = byteString.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mime });
    return URL.createObjectURL(blob);
  } catch {
    return '';
  }
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function renderImageElementToJpegDataUrl(
  img: HTMLImageElement,
  maxDimension: number,
  quality: number
): string {
  let width = img.naturalWidth || img.width || 1;
  let height = img.naturalHeight || img.height || 1;
  if (width > maxDimension || height > maxDimension) {
    if (width > height) {
      height = Math.round((height * maxDimension) / width);
      width = maxDimension;
    } else {
      width = Math.round((width * maxDimension) / height);
      height = maxDimension;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

let sharedThumbCanvas: HTMLCanvasElement | null = null;

function getSharedThumbCanvas(): HTMLCanvasElement {
  if (!sharedThumbCanvas) {
    sharedThumbCanvas = document.createElement('canvas');
  }
  return sharedThumbCanvas;
}

export function compressCanvasToPersistentDataUrl(
  sourceCanvas: HTMLCanvasElement,
  maxDimension = 660,
  initialQuality = 0.75,
  maxChars = TARGET_SINGLE_PHOTO_MAX_CHARS
): string {
  const sw = sourceCanvas.width || 1;
  const sh = sourceCanvas.height || 1;
  const thumbCanvas = getSharedThumbCanvas();
  const ctx = thumbCanvas.getContext('2d');
  if (!ctx) return sourceCanvas.toDataURL('image/jpeg', initialQuality);

  const steps: Array<{ dim: number; q: number }> = [
    { dim: maxDimension, q: initialQuality },
    { dim: Math.min(540, maxDimension), q: Math.min(0.68, initialQuality) },
    { dim: Math.min(440, maxDimension), q: Math.min(0.62, initialQuality) },
  ];

  let lastOut = '';
  for (const step of steps) {
    let w = sw;
    let h = sh;
    if (w > step.dim || h > step.dim) {
      if (w > h) {
        h = Math.round((h * step.dim) / w);
        w = step.dim;
      } else {
        w = Math.round((w * step.dim) / h);
        h = step.dim;
      }
    }
    thumbCanvas.width = Math.max(1, w);
    thumbCanvas.height = Math.max(1, h);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
    ctx.drawImage(sourceCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
    const out = thumbCanvas.toDataURL('image/jpeg', step.q);
    lastOut = out;
    if (out.length <= maxChars) {
      return out;
    }
  }
  return lastOut;
}

export function compressFileForIntakeSinglePass(
  file: File,
  maxAiDimension = 840,
  aiQuality = 0.75
): Promise<{
  aiDataUrl: string;
  aiBase64Data: string;
  persistentDataUrl: string;
  mimeType: string;
}> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const aiDataUrl = renderImageElementToJpegDataUrl(img, maxAiDimension, aiQuality);
      const aiBase64Data = aiDataUrl.includes(',') ? aiDataUrl.split(',')[1] : aiDataUrl;

      let persistentDataUrl = '';
      if (aiDataUrl.length <= TARGET_SINGLE_PHOTO_MAX_CHARS) {
        persistentDataUrl = aiDataUrl;
      } else {
        const steps = [
          { dim: 660, q: 0.75 },
          { dim: 540, q: 0.68 },
          { dim: 440, q: 0.62 },
        ];
        for (const step of steps) {
          const cand = renderImageElementToJpegDataUrl(img, step.dim, step.q);
          persistentDataUrl = cand;
          if (cand.length <= TARGET_SINGLE_PHOTO_MAX_CHARS) break;
        }
      }

      resolve({
        aiDataUrl,
        aiBase64Data,
        persistentDataUrl,
        mimeType: 'image/jpeg',
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      readFileAsDataUrl(file)
        .then((rawDataUrl) => {
          resolve({
            aiDataUrl: rawDataUrl,
            aiBase64Data: rawDataUrl.split(',')[1] || '',
            persistentDataUrl: rawDataUrl,
            mimeType: file.type || 'image/jpeg',
          });
        })
        .catch(reject);
    };
    img.src = objectUrl;
  });
}

export async function compressImageSourceToPersistentDataUrl(
  sourceUrl: string,
  maxChars = TARGET_SINGLE_PHOTO_MAX_CHARS
): Promise<string> {
  if (!sourceUrl || !sourceUrl.trim()) return '';
  const clean = sourceUrl.trim();
  if (isLegacyAttachmentUrl(clean)) return clean;

  if (clean.startsWith('data:image/')) {
    if (clean.length <= maxChars && clean.startsWith('data:image/jpeg')) {
      return clean;
    }
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const steps = [
          { dim: 680, q: 0.76 },
          { dim: 560, q: 0.68 },
          { dim: 440, q: 0.62 },
        ];
        let best = '';
        for (const s of steps) {
          const out = renderImageElementToJpegDataUrl(img, s.dim, s.q);
          if (out) {
            best = out;
            if (out.length <= maxChars) {
              resolve(out);
              return;
            }
          }
        }
        resolve(best || clean);
      };
      img.onerror = () => resolve(clean);
      img.src = clean;
    });
  }

  return clean;
}
