import type { jsPDF as JsPDFType } from 'jspdf';
import QRCode from 'qrcode';
import { normalizeBoothNumber, parseBoothKey } from './storeDirectory';

/**
 * Formats the black header banner printed at the top of QR price tags.
 * Defaults to universal numeric booth only (e.g. "BOOTH #713") with NO location suffix
 * so tagged items can transfer freely across locations (Crawfordsville, Lafayette, etc.)
 * without re-printing tags.
 */
export function formatTagBoothBanner(options: {
  itemBooth?: string | null;
  fallbackBooth?: string | null;
  includeLocationCode?: boolean;
}): string {
  const normItem = normalizeBoothNumber(options.itemBooth);
  const normFallback = normalizeBoothNumber(options.fallbackBooth) || '713';
  const source = normItem || normFallback;
  const parsed = parseBoothKey(source);
  const baseBooth = parsed.numericBooth || source || '713';

  if (options.includeLocationCode && normItem && parsed.locationCode) {
    return `BOOTH #${baseBooth} · ${parsed.locationCode}`;
  }
  return `BOOTH #${baseBooth}`;
}

export type LabelSizePreset = '3x2' | '2x3' | '2.25x1.25' | '4x6';

export interface PdfLabelDimensions {
  id: LabelSizePreset;
  name?: string;
  widthIn: number;
  heightIn: number;
  badge: string;
}

export const LABEL_SIZE_PRESETS: Record<LabelSizePreset, PdfLabelDimensions> = {
  '3x2': {
    id: '3x2',
    name: '3" × 2" Standard Thermal',
    widthIn: 3,
    heightIn: 2,
    badge: '3×2',
  },
  '2x3': {
    id: '2x3',
    name: '2" × 3" Portrait Thermal',
    widthIn: 2,
    heightIn: 3,
    badge: '2×3',
  },
  '2.25x1.25': {
    id: '2.25x1.25',
    name: '2.25" × 1.25" Compact Tag',
    widthIn: 2.25,
    heightIn: 1.25,
    badge: '2.25×1.25',
  },
  '4x6': {
    id: '4x6',
    name: '4" × 6" Large Bin Label',
    widthIn: 4,
    heightIn: 6,
    badge: '4×6',
  },
};

export interface PdfLabelEntry {
  kind: 'label' | 'divider';
  itemId?: string;
  unitNumber?: number;
  brand?: string;
  boothText?: string;
  tagIndex?: string;
  descToDisplay?: string;
  fleaMarketNotes?: string;
  msrp?: number;
  resaleValue?: number;
  sku?: string;
  qrCodeUrl?: string;
  dividerBrand?: string;
  dividerSummary?: string;
}

/**
 * Generates an offline, plain-text unique identifier payload for QR labels:
 * `ID:<id>|SKU:<sku>|U:<unit>`. Never emits HTTP/HTTPS URLs.
 */
export function buildAuditQrPayload(
  sku: string,
  itemId?: string,
  unitNumber?: number
): string {
  const cleanSku = String(sku || '')
    .replace(/\|/g, '-')
    .trim();
  const cleanId = String(itemId || '')
    .replace(/\|/g, '-')
    .trim();
  const validUnit =
    unitNumber !== undefined && Number.isFinite(unitNumber) && unitNumber > 0
      ? Math.floor(unitNumber)
      : undefined;

  const parts: string[] = [];
  if (cleanId) {
    parts.push(`ID:${cleanId}`);
  }
  if (cleanSku || cleanId) {
    parts.push(`SKU:${cleanSku || cleanId}`);
  }
  if (validUnit !== undefined) {
    parts.push(`U:${validUnit}`);
  }

  return parts.length > 0 ? parts.join('|') : 'SKU:UNKNOWN';
}

function sanitizeNotes(notes?: string): string {
  const raw = (notes || '').trim();
  if (!raw) return '';
  if (/\b(unit|units)\s+lost\b|\bloss\)|\bcost\s+basis\b|\bstolen\b/i.test(raw)) {
    return '';
  }
  return raw;
}

function resolvePreset(preset: PdfLabelDimensions | LabelSizePreset): PdfLabelDimensions {
  if (typeof preset === 'string') {
    return LABEL_SIZE_PRESETS[preset] || LABEL_SIZE_PRESETS['3x2'];
  }
  return preset;
}

function drawThermalLabelPage(
  doc: JsPDFType,
  entry: PdfLabelEntry,
  w: number,
  h: number
): void {
  const pad = Math.min(0.06, w * 0.025);
  const innerX = pad;
  const innerY = pad;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.02);
  doc.setFillColor(255, 255, 255);
  doc.rect(innerX, innerY, innerW, innerH, 'FD');

  if (entry.kind === 'divider') {
    const bannerH = innerH * 0.34;
    doc.setFillColor(0, 0, 0);
    doc.rect(innerX, innerY, innerW, bannerH, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.min(11, h * 5.2));
    doc.text('BRAND SECTION DIVIDER', innerX + innerW / 2, innerY + bannerH * 0.62, {
      align: 'center',
    });

    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    const brandName = (entry.dividerBrand || entry.brand || 'BRAND').toUpperCase();
    const brandFontSize =
      brandName.length > 16 ? Math.min(14, w * 4.5) : Math.min(20, w * 6.5);
    doc.setFontSize(brandFontSize);
    doc.text(brandName, innerX + innerW / 2, innerY + innerH * 0.65, {
      align: 'center',
      maxWidth: innerW - 0.14,
    });

    if (entry.dividerSummary) {
      doc.setFont('courier', 'bold');
      doc.setFontSize(Math.min(9.5, h * 4.6));
      doc.text(entry.dividerSummary, innerX + innerW / 2, innerY + innerH * 0.86, {
        align: 'center',
        maxWidth: innerW - 0.14,
      });
    }
    return;
  }

  const isCompact = w <= 2.3 || h <= 1.4;
  const isLarge = w >= 4;
  const contentPad = isCompact ? 0.04 : 0.06;
  const cx = innerX + contentPad;
  const cw = innerW - contentPad * 2;

  // 1. Top Booth Banner Bar
  const headerH = isCompact ? 0.22 : isLarge ? 0.48 : 0.32;
  const headerY = innerY + contentPad;
  doc.setFillColor(0, 0, 0);
  doc.rect(cx, headerY, cw, headerH, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isCompact ? 9.5 : isLarge ? 20 : 13.5);
  doc.text((entry.boothText || 'BOOTH #713').toUpperCase(), cx + 0.06, headerY + headerH * 0.68);

  const rightBadgeText = (entry.tagIndex || entry.brand || '').trim().toUpperCase();
  if (rightBadgeText) {
    doc.setFont('courier', 'bold');
    doc.setFontSize(isCompact ? 6.2 : isLarge ? 11 : 7.5);
    const badgeW = Math.min(cw * 0.42, doc.getTextWidth(rightBadgeText) + 0.1);
    const badgeH = headerH * 0.72;
    const badgeX = cx + cw - badgeW - 0.04;
    const badgeY = headerY + (headerH - badgeH) / 2;
    doc.setFillColor(255, 255, 255);
    doc.rect(badgeX, badgeY, badgeW, badgeH, 'F');
    doc.setTextColor(0, 0, 0);
    doc.text(rightBadgeText, badgeX + badgeW / 2, badgeY + badgeH * 0.72, {
      align: 'center',
      maxWidth: badgeW - 0.04,
    });
  }

  // 2. Bottom Row geometry
  const gap = isCompact ? 0.035 : 0.05;
  const qrSize = isCompact ? 0.46 : isLarge ? 1.35 : Math.min(0.72, innerH * 0.38);
  const bottomH = qrSize + (isCompact ? 0.12 : isLarge ? 0.24 : 0.17);
  const bottomY = innerY + innerH - contentPad - bottomH;

  // 3. Description Box
  const descY = headerY + headerH + gap;
  const descH = Math.max(0.32, bottomY - descY - gap);
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.015);
  doc.setFillColor(255, 255, 255);
  doc.rect(cx, descY, cw, descH, 'FD');

  const descPadX = 0.05;
  let textTop = descY + (isCompact ? 0.1 : 0.12);

  if (!isCompact) {
    doc.setTextColor(71, 85, 105);
    doc.setFont('courier', 'bold');
    doc.setFontSize(isLarge ? 9 : 6.2);
    const headerLabel = entry.brand ? `${entry.brand.toUpperCase()} · ITEM` : 'ITEM DESCRIPTION';
    doc.text(headerLabel, cx + descPadX, textTop);
    textTop += isLarge ? 0.16 : 0.115;
  }

  const cleanDesc = (entry.descToDisplay || 'UNNAMED ITEM').trim().toUpperCase();
  const descFontSize = isCompact
    ? cleanDesc.length > 48
      ? 6.5
      : 7.5
    : isLarge
      ? cleanDesc.length > 60
        ? 13
        : 15
      : cleanDesc.length > 75
        ? 7.8
        : cleanDesc.length > 45
          ? 8.8
          : 10;

  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(descFontSize);
  const maxLines = isCompact ? 2 : 3;
  const wrapped = doc.splitTextToSize(cleanDesc, cw - descPadX * 2) as string[];
  const clippedLines = wrapped.slice(0, maxLines);
  if (wrapped.length > maxLines && clippedLines.length > 0) {
    const lastIdx = clippedLines.length - 1;
    clippedLines[lastIdx] = clippedLines[lastIdx].replace(/.{0,3}$/, '...');
  }
  const lineHeightIn = (descFontSize * 1.18) / 72;
  clippedLines.forEach((line, idx) => {
    doc.text(line, cx + descPadX, textTop + idx * lineHeightIn);
  });

  const safeNotes = sanitizeNotes(entry.fleaMarketNotes);
  if (safeNotes && !isCompact) {
    const notesY = descY + descH - 0.055;
    if (notesY > textTop + (clippedLines.length - 1) * lineHeightIn + 0.06) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(isLarge ? 9.5 : 6.5);
      doc.text(`NOTE: ${safeNotes}`.slice(0, 56), cx + descPadX, notesY, {
        maxWidth: cw - descPadX * 2,
      });
    }
  }

  // 4. Sale Price Box
  const qrColW = qrSize + (isCompact ? 0.06 : 0.1);
  const priceW = cw - qrColW - gap;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.02);
  doc.rect(cx, bottomY, priceW, bottomH, 'D');

  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(isCompact ? 6.2 : isLarge ? 10 : 7);
  doc.text('SALE PRICE', cx + 0.06, bottomY + (isCompact ? 0.11 : isLarge ? 0.22 : 0.14));

  const msrp = Number(entry.msrp) || 0;
  const sale = Number(entry.resaleValue) || 0;
  if (msrp > 0 && msrp > sale) {
    const msrpStr = `MSRP $${msrp.toFixed(0)}`;
    doc.setTextColor(71, 85, 105);
    doc.setFont('courier', 'bold');
    doc.setFontSize(isCompact ? 6 : isLarge ? 9.5 : 6.8);
    const msrpX = cx + priceW - 0.06;
    const msrpY = bottomY + (isCompact ? 0.11 : isLarge ? 0.22 : 0.14);
    doc.text(msrpStr, msrpX, msrpY, { align: 'right' });
    const msrpW = doc.getTextWidth(msrpStr);
    doc.setDrawColor(71, 85, 105);
    doc.setLineWidth(0.008);
    doc.line(msrpX - msrpW, msrpY - 0.025, msrpX, msrpY - 0.025);
  }

  const priceStr = `$${sale.toFixed(2)}`;
  doc.setTextColor(0, 0, 0);
  doc.setFont('courier', 'bold');
  const priceFontSize = isCompact
    ? priceStr.length > 7
      ? 14
      : 16
    : isLarge
      ? 34
      : priceStr.length > 7
        ? 19
        : 23;
  doc.setFontSize(priceFontSize);
  doc.text(priceStr, cx + 0.06, bottomY + bottomH - (isCompact ? 0.1 : isLarge ? 0.22 : 0.13));

  // 5. Offline Audit QR Box + SKU
  const qrBoxX = cx + priceW + gap;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.012);
  doc.rect(qrBoxX, bottomY, qrColW, bottomH, 'D');

  if (entry.qrCodeUrl) {
    const imgX = qrBoxX + (qrColW - qrSize) / 2;
    const imgY = bottomY + 0.03;
    try {
      doc.addImage(entry.qrCodeUrl, 'PNG', imgX, imgY, qrSize, qrSize);
    } catch {
      // Ignore invalid image data in headless contexts
    }
  }

  if (entry.sku) {
    doc.setTextColor(0, 0, 0);
    doc.setFont('courier', 'bold');
    doc.setFontSize(isCompact ? 5.2 : isLarge ? 8 : 5.8);
    const shortSku = entry.sku.length > 14 ? entry.sku.slice(0, 14) : entry.sku;
    doc.text(shortSku, qrBoxX + qrColW / 2, bottomY + bottomH - 0.035, {
      align: 'center',
      maxWidth: qrColW - 0.04,
    });
  }
}

export async function generateLabelsPdf(params: {
  entries: PdfLabelEntry[];
  mode: 'thermal_roll' | 'letter_sheet';
  preset: PdfLabelDimensions | LabelSizePreset;
}): Promise<{ doc: JsPDFType; bytes: Uint8Array; blob: Blob; pageCount: number }> {
  const { entries: rawEntries, mode } = params;
  const preset = resolvePreset(params.preset);

  const { jsPDF } = await import('jspdf');

  const entries = await Promise.all(
    rawEntries.map(async (entry) => {
      if (entry.kind === 'divider' || entry.qrCodeUrl) return entry;
      const payload = buildAuditQrPayload(
        entry.sku || entry.tagIndex || 'ITEM',
        entry.itemId,
        entry.unitNumber
      );
      try {
        const qrCodeUrl = await QRCode.toDataURL(payload, {
          width: 240,
          margin: 1,
          errorCorrectionLevel: 'M',
        });
        return { ...entry, qrCodeUrl };
      } catch {
        return entry;
      }
    })
  );

  if (mode === 'letter_sheet') {
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'in',
      format: 'letter',
      compress: true,
    });

    const cols = 3;
    const rows = 7;
    const perPage = cols * rows;
    const marginX = 0.25;
    const marginY = 0.35;
    const gap = 0.08;
    const cellW = (8.5 - marginX * 2 - gap * (cols - 1)) / cols;
    const cellH = 1.4;

    entries.forEach((entry, index) => {
      if (index > 0 && index % perPage === 0) {
        doc.addPage('letter', 'portrait');
      }
      const pos = index % perPage;
      const col = pos % cols;
      const row = Math.floor(pos / cols);
      const x = marginX + col * (cellW + gap);
      const y = marginY + row * (cellH + gap);

      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.015);
      doc.setFillColor(255, 255, 255);
      doc.rect(x, y, cellW, cellH, 'FD');

      if (entry.kind === 'divider') {
        doc.setFillColor(0, 0, 0);
        doc.rect(x, y, cellW, 0.32, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.text('BRAND SECTION', x + cellW / 2, y + 0.21, { align: 'center' });
        doc.setTextColor(0, 0, 0);
        doc.setFontSize(13);
        doc.text((entry.dividerBrand || entry.brand || '').toUpperCase(), x + cellW / 2, y + 0.82, {
          align: 'center',
          maxWidth: cellW - 0.14,
        });
        if (entry.dividerSummary) {
          doc.setFont('courier', 'bold');
          doc.setFontSize(7.5);
          doc.text(entry.dividerSummary, x + cellW / 2, y + 1.15, { align: 'center' });
        }
        return;
      }

      doc.setFillColor(0, 0, 0);
      doc.rect(x, y, cellW, 0.22, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text((entry.boothText || 'BOOTH #713-CRA').toUpperCase(), x + 0.06, y + 0.15);

      const badge = (entry.tagIndex || entry.brand || entry.sku || '').trim();
      if (badge) {
        doc.setFont('courier', 'bold');
        doc.setFontSize(6.2);
        const bw = Math.min(cellW * 0.42, doc.getTextWidth(badge) + 0.08);
        doc.setFillColor(255, 255, 255);
        doc.rect(x + cellW - bw - 0.04, y + 0.035, bw, 0.15, 'F');
        doc.setTextColor(0, 0, 0);
        doc.text(badge.slice(0, 14), x + cellW - bw / 2 - 0.04, y + 0.135, { align: 'center' });
      }

      const qrSize = 0.72;
      const bodyY = y + 0.27;
      const leftW = cellW - qrSize - 0.16;

      doc.setTextColor(0, 0, 0);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      const wrapped = doc.splitTextToSize((entry.descToDisplay || '').toUpperCase(), leftW) as string[];
      wrapped.slice(0, 3).forEach((line, idx) => {
        doc.text(line, x + 0.06, bodyY + 0.11 + idx * 0.125);
      });

      const priceLineY = y + cellH - 0.34;
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.012);
      doc.line(x + 0.06, priceLineY, x + 0.06 + leftW, priceLineY);

      const sale = Number(entry.resaleValue) || 0;
      const msrp = Number(entry.msrp) || 0;
      doc.setTextColor(0, 0, 0);
      doc.setFont('courier', 'bold');
      doc.setFontSize(13.5);
      doc.text(`$${sale.toFixed(2)}`, x + 0.06, y + cellH - 0.11);

      if (msrp > 0 && msrp > sale) {
        doc.setFontSize(6.2);
        doc.setTextColor(71, 85, 105);
        doc.text(`MSRP $${msrp.toFixed(0)}`, x + 0.06 + leftW, y + cellH - 0.12, {
          align: 'right',
        });
      }

      if (entry.qrCodeUrl) {
        const qx = x + cellW - qrSize - 0.06;
        const qy = y + 0.22 + (cellH - 0.22 - qrSize) / 2;
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.01);
        doc.rect(qx - 0.02, qy - 0.02, qrSize + 0.04, qrSize + 0.04, 'D');
        try {
          doc.addImage(entry.qrCodeUrl, 'PNG', qx, qy, qrSize, qrSize);
        } catch {
          // Ignore image draw failure
        }
      }
    });

    const bytes = new Uint8Array(doc.output('arraybuffer'));
    const blob = new Blob([bytes], { type: 'application/pdf' });
    return { doc, bytes, blob, pageCount: doc.getNumberOfPages() };
  }

  // Exact Thermal Roll PDF: MediaBox = widthIn x heightIn
  const orientation = preset.widthIn >= preset.heightIn ? 'landscape' : 'portrait';
  const doc = new jsPDF({
    orientation,
    unit: 'in',
    format: [preset.widthIn, preset.heightIn],
    compress: true,
  });

  entries.forEach((entry, idx) => {
    if (idx > 0) {
      doc.addPage([preset.widthIn, preset.heightIn], orientation);
    }
    drawThermalLabelPage(doc, entry, preset.widthIn, preset.heightIn);
  });

  const bytes = new Uint8Array(doc.output('arraybuffer'));
  const blob = new Blob([bytes], { type: 'application/pdf' });
  return { doc, bytes, blob, pageCount: doc.getNumberOfPages() };
}

export async function downloadLabelsPdf(params: {
  entries: PdfLabelEntry[];
  mode: 'thermal_roll' | 'letter_sheet';
  preset: PdfLabelDimensions | LabelSizePreset;
  fileName: string;
}): Promise<string | null> {
  if (!params.entries || params.entries.length === 0) return null;

  const { blob } = await generateLabelsPdf(params);

  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }

  const blobUrl = URL.createObjectURL(blob);
  if (typeof document !== 'undefined') {
    try {
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = params.fileName.endsWith('.pdf')
        ? params.fileName
        : `${params.fileName}.pdf`;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch {
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(blobUrl, '_blank', 'noopener');
      }
    }
  }
  return blobUrl;
}
