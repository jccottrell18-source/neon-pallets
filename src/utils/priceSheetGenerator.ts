import { getBaseSku, type PalletItem } from '../types';

export type PriceSheetLayoutMode = 'single' | 'paged';
export type PriceSheetSortOrder = 'price_desc' | 'price_asc' | 'name_asc' | 'sku_asc';

export interface PriceSheetOptions {
  businessName: string;
  sheetTitle: string;
  locationLine: string;
  layoutMode: PriceSheetLayoutMode;
  sortOrder: PriceSheetSortOrder;
  showMsrpComparison: boolean;
  showSkuTags: boolean;
  showConditionAndQty: boolean;
  pageCount?: number;
  phoneSafeBorder?: boolean;
  itemsPerPage?: number;
}

export interface RenderedPriceSheetPage {
  pageNumber: number;
  totalPages: number;
  dataUrl: string;
  width: number;
  height: number;
  itemCount: number;
}

function formatPrice(val: number): string {
  const safe = Math.max(0, Number(val) || 0);
  if (Math.abs(safe - Math.round(safe)) < 0.005) {
    return `$${Math.round(safe).toLocaleString('en-US')}`;
  }
  return `$${safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function getEffectiveSellingPrice(item: PalletItem): number {
  const resale = Number(item.resaleValue) || 0;
  if (resale > 0) return resale;
  const msrp = Number(item.msrp) || 0;
  if (msrp > 0) return Math.round(msrp * 0.8);
  return 0;
}

export function sortPriceSheetItems(
  items: PalletItem[],
  sortOrder: PriceSheetSortOrder
): PalletItem[] {
  const list = [...items];
  switch (sortOrder) {
    case 'price_asc':
      return list.sort((a, b) => getEffectiveSellingPrice(a) - getEffectiveSellingPrice(b));
    case 'name_asc':
      return list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    case 'sku_asc':
      return list.sort((a, b) =>
        getBaseSku(a.sku).localeCompare(getBaseSku(b.sku), undefined, { numeric: true })
      );
    case 'price_desc':
    default:
      return list.sort((a, b) => getEffectiveSellingPrice(b) - getEffectiveSellingPrice(a));
  }
}

function wrapTextToLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return ['Untitled Item'];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        if (lines.length >= maxLines) {
          let last = lines[maxLines - 1];
          while (last.length > 3 && ctx.measureText(`${last}…`).width > maxWidth) {
            last = last.slice(0, -1).trimEnd();
          }
          lines[maxLines - 1] = `${last}…`;
          return lines;
        }
        current = word;
      } else {
        let truncated = word;
        while (truncated.length > 3 && ctx.measureText(`${truncated}…`).width > maxWidth) {
          truncated = truncated.slice(0, -1);
        }
        lines.push(`${truncated}…`);
        if (lines.length >= maxLines) return lines;
        current = '';
      }
    }
  }

  if (current) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function renderSingleCanvasPage(
  pageItems: PalletItem[],
  options: PriceSheetOptions,
  pageNumber: number,
  totalPages: number,
  summaryTotals: { totalItems: number; totalUnits: number },
  pageStartIndex = 0
): RenderedPriceSheetPage {
  const count = pageItems.length;
  const numColumns = count > 44 ? 3 : count > 14 ? 2 : 1;
  const useSafeBorder = options.phoneSafeBorder !== false;

  const canvasWidth = numColumns >= 2 ? 2048 : 1600;
  const safeMarginX = useSafeBorder ? (numColumns === 1 ? 88 : 96) : 14;
  const safeMarginY = useSafeBorder ? 104 : 14;

  const cardX = safeMarginX;
  const cardWidth = canvasWidth - safeMarginX * 2;

  const cardInnerPad = numColumns === 3 ? 20 : numColumns === 2 ? 24 : 32;
  const colGap = numColumns === 3 ? 18 : numColumns === 2 ? 24 : 0;
  const innerWidth = cardWidth - cardInnerPad * 2;

  const headerHeight = 144;
  const tableTopGap = 14;
  const tableHeaderHeight = 42;
  const tableBottomGap = 14;
  const footerHeight = 68;

  const rowsPerColumn = Math.ceil(count / numColumns);

  const maxBodyFor2048 =
    2048 -
    safeMarginY * 2 -
    headerHeight -
    tableTopGap -
    tableHeaderHeight -
    tableBottomGap -
    footerHeight;

  const idealRowHeight =
    numColumns === 1
      ? count <= 8
        ? 142
        : count <= 11
          ? 122
          : count <= 14
            ? 106
            : 94
      : numColumns === 2
        ? Math.max(70, Math.min(118, Math.floor(maxBodyFor2048 / Math.max(1, rowsPerColumn))))
        : Math.max(52, Math.min(80, Math.floor(maxBodyFor2048 / Math.max(1, rowsPerColumn))));

  const rowHeight = idealRowHeight;
  const tableBodyHeight = Math.max(140, rowsPerColumn * rowHeight);
  const cardHeight =
    headerHeight +
    tableTopGap +
    tableHeaderHeight +
    tableBodyHeight +
    tableBottomGap +
    footerHeight;
  const canvasHeight = Math.max(1080, cardHeight + safeMarginY * 2);
  const resolvedCardY = Math.floor((canvasHeight - cardHeight) / 2);

  if (typeof document === 'undefined') {
    throw new Error('Canvas rendering requires a DOM environment.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas for price sheet rendering.');
  }

  if (useSafeBorder) {
    ctx.fillStyle = '#E4E4E7';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    ctx.strokeStyle = '#D4D4D8';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, canvasWidth - 4, canvasHeight - 4);
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(cardX, resolvedCardY, cardWidth, cardHeight);

  // Header
  ctx.fillStyle = '#09090B';
  ctx.fillRect(cardX, resolvedCardY, cardWidth, headerHeight);
  ctx.fillStyle = '#06B6D4';
  ctx.fillRect(cardX, resolvedCardY + headerHeight, cardWidth, 5);

  const headerTextX = cardX + cardInnerPad;
  const headerRightX = cardX + cardWidth - cardInnerPad;
  const headerLeftMaxW = innerWidth * 0.62;
  const headerRightMaxW = innerWidth * 0.35;

  const businessLabel = (options.businessName || 'NEON PALLETS').toUpperCase();
  ctx.fillStyle = '#22D3EE';
  ctx.font = '800 19px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(businessLabel, headerTextX, resolvedCardY + 38, headerLeftMaxW);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 40px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const titleText = (options.sheetTitle || 'OFFICIAL INVENTORY PRICE LIST').trim();
  ctx.fillText(titleText, headerTextX, resolvedCardY + 84, headerLeftMaxW);

  ctx.fillStyle = '#E4E4E7';
  ctx.font = '700 21px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const locText =
    (options.locationLine || '').trim() || 'In-Stock Verified Inventory · Ready for Pickup';
  ctx.fillText(locText, headerTextX, resolvedCardY + 118, headerLeftMaxW);

  const todayLabel = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 24px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const countTag =
    totalPages > 1
      ? `PAGE ${pageNumber} OF ${totalPages} · ${pageItems.length} ITEMS`
      : `${summaryTotals.totalItems} PRICED ITEMS · ${summaryTotals.totalUnits} UNITS`;
  ctx.fillText(countTag, headerRightX, resolvedCardY + 48, headerRightMaxW);

  ctx.fillStyle = '#D4D4D8';
  ctx.font = '700 18px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(
    `UPDATED ${todayLabel.toUpperCase()}`,
    headerRightX,
    resolvedCardY + 80,
    headerRightMaxW
  );

  if (options.showSkuTags) {
    ctx.fillStyle = '#22D3EE';
    ctx.font = '800 18px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.fillText(
      'MESSAGE WITH #SKU TO CLAIM',
      headerRightX,
      resolvedCardY + 116,
      headerRightMaxW
    );
  }

  const tableStartY = resolvedCardY + headerHeight + tableTopGap;

  const drawColumnSet = (
    colItems: PalletItem[],
    colX: number,
    colWidth: number,
    globalStartIndex: number
  ) => {
    ctx.fillStyle = '#18181B';
    ctx.fillRect(colX, tableStartY, colWidth, tableHeaderHeight);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `800 ${numColumns === 3 ? 16 : 19}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = 'left';
    const itemColX = colX + 12;
    ctx.fillText(
      options.showSkuTags ? '#SKU  ·  ITEM' : 'ITEM DESCRIPTION',
      itemColX,
      tableStartY + 27,
      colWidth * 0.62
    );

    const priceColRightX = colX + colWidth - 12;
    ctx.textAlign = 'right';
    ctx.fillText(
      options.showMsrpComparison ? 'PRICE / MSRP' : 'PRICE',
      priceColRightX,
      tableStartY + 27,
      colWidth * 0.36
    );

    const isDense = numColumns === 3 || rowHeight < 86;
    const priceFontSize =
      numColumns === 3
        ? rowHeight < 64
          ? 26
          : 30
        : numColumns === 2
          ? rowHeight < 90
            ? 33
            : 40
          : rowHeight >= 128
            ? 50
            : 42;

    const msrpFontSize =
      numColumns === 3 ? 15 : numColumns === 2 ? (rowHeight < 90 ? 17 : 19) : 22;

    const titleFontSize =
      numColumns === 3
        ? rowHeight < 64
          ? 19
          : 21
        : numColumns === 2
          ? rowHeight < 90
            ? 23
            : 26
          : rowHeight >= 128
            ? 31
            : 27;

    const skuFontSize =
      numColumns === 3 ? 16 : numColumns === 2 ? (rowHeight < 90 ? 18 : 21) : 23;
    const metaFontSize = numColumns === 3 ? 14 : numColumns === 2 ? 17 : 20;

    colItems.forEach((item, idx) => {
      const y = tableStartY + tableHeaderHeight + idx * rowHeight;
      ctx.fillStyle = idx % 2 === 0 ? '#FFFFFF' : '#F4F4F5';
      ctx.fillRect(colX, y, colWidth, rowHeight);

      ctx.strokeStyle = '#D4D4D8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(colX, y + rowHeight);
      ctx.lineTo(colX + colWidth, y + rowHeight);
      ctx.stroke();

      const sellingPrice = getEffectiveSellingPrice(item);
      const msrp = Number(item.msrp) || 0;
      const qty = Math.max(1, Number(item.quantity) || 1);
      const sku = getBaseSku(item.sku);
      const shortTag =
        sku && sku !== 'ITEM' ? sku : `LOT-${String(globalStartIndex + idx + 1).padStart(2, '0')}`;

      const rightStackWidth = options.showMsrpComparison
        ? numColumns === 3
          ? 162
          : numColumns === 2
            ? 206
            : 256
        : numColumns === 3
          ? 98
          : numColumns === 2
            ? 126
            : 164;

      let textLeftX = colX + 10;
      if (options.showSkuTags) {
        ctx.font = `800 ${skuFontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        const tagLabel = `#${shortTag}`;
        const minTagW = numColumns === 3 ? 72 : numColumns === 2 ? 94 : 124;
        const maxTagW = numColumns === 3 ? 104 : numColumns === 2 ? 136 : 178;
        const tagWidth = Math.min(maxTagW, Math.max(minTagW, ctx.measureText(tagLabel).width + 14));
        const tagH = numColumns === 3 ? 30 : isDense ? 35 : 42;
        const tagY = y + (rowHeight - tagH) / 2;

        ctx.fillStyle = '#FFFFFF';
        drawRoundedRectPath(ctx, textLeftX, tagY, tagWidth, tagH, 4);
        ctx.fill();
        ctx.strokeStyle = '#18181B';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#000000';
        ctx.textAlign = 'center';
        ctx.fillText(
          tagLabel,
          textLeftX + tagWidth / 2,
          tagY + tagH / 2 + skuFontSize * 0.35,
          tagWidth - 8
        );
        textLeftX += tagWidth + (numColumns === 3 ? 10 : 14);
      }

      const priceDividerX = colX + colWidth - rightStackWidth - 10;
      ctx.strokeStyle = '#D4D4D8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(priceDividerX, y + 8);
      ctx.lineTo(priceDividerX, y + rowHeight - 8);
      ctx.stroke();

      const maxTitleWidth = Math.max(60, priceDividerX - textLeftX - 10);
      ctx.font = `800 ${titleFontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      ctx.textAlign = 'left';
      const allowTwoLines = rowHeight >= 64;
      const titleLines = wrapTextToLines(
        ctx,
        item.name || 'Item',
        maxTitleWidth,
        allowTwoLines ? 2 : 1
      );

      const metaParts: string[] = [];
      if (options.showConditionAndQty) {
        if (qty > 1) metaParts.push(`Qty ${qty}`);
        const cond = (item.condition || '').trim();
        if (!isDense && cond && !/^active$/i.test(cond)) metaParts.push(cond);
      }
      const metaLine = metaParts.join(' · ');
      const hasMeta =
        Boolean(metaLine) &&
        ((titleLines.length === 1 && rowHeight >= 76) || rowHeight >= 110);

      const lineSpacing = titleFontSize + (numColumns === 3 ? 3 : 5);
      const totalTextHeight =
        titleLines.length * lineSpacing + (hasMeta ? metaFontSize + 4 : 0);
      let cursorY = y + (rowHeight - totalTextHeight) / 2 + titleFontSize - 2;

      ctx.fillStyle = '#000000';
      for (const line of titleLines) {
        ctx.fillText(line, textLeftX, cursorY, maxTitleWidth);
        cursorY += lineSpacing;
      }

      if (hasMeta) {
        ctx.fillStyle = '#3F3F46';
        ctx.font = `700 ${metaFontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        ctx.fillText(metaLine, textLeftX, cursorY + 1, maxTitleWidth);
      }

      const priceText = formatPrice(sellingPrice);
      const hasMsrp = options.showMsrpComparison && msrp > sellingPrice && msrp > 0;
      const maxRightContentW = rightStackWidth - 6;

      ctx.textAlign = 'right';
      if (hasMsrp) {
        const priceY = y + rowHeight * (isDense ? 0.5 : 0.48);
        ctx.font = `900 ${priceFontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        ctx.fillStyle = '#000000';
        ctx.fillText(priceText, priceColRightX, priceY, maxRightContentW);

        const pctOff = Math.round(((msrp - sellingPrice) / msrp) * 100);
        const pctLabel =
          pctOff > 0 ? (numColumns === 3 ? ` (-${pctOff}%)` : ` · ${pctOff}% OFF`) : '';
        const msrpStr = numColumns === 3 ? `${formatPrice(msrp)}` : `MSRP ${formatPrice(msrp)}`;

        let effMsrpFont = msrpFontSize;
        ctx.font = `900 ${effMsrpFont}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        const pctW0 = pctLabel ? ctx.measureText(pctLabel).width + 3 : 0;
        ctx.font = `700 ${effMsrpFont}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        const msrpW0 = ctx.measureText(msrpStr).width;
        if (pctW0 + msrpW0 > maxRightContentW) {
          const scale = maxRightContentW / Math.max(1, pctW0 + msrpW0);
          effMsrpFont = Math.max(11, Math.floor(effMsrpFont * scale));
        }

        const msrpSubY = priceY + effMsrpFont + (isDense ? 5 : 8);
        let nextRightEdge = priceColRightX;

        if (pctLabel) {
          ctx.font = `900 ${effMsrpFont}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
          ctx.fillStyle = '#047857';
          ctx.fillText(pctLabel, nextRightEdge, msrpSubY);
          nextRightEdge -= ctx.measureText(pctLabel).width + 3;
        }

        ctx.font = `700 ${effMsrpFont}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        ctx.fillStyle = '#3F3F46';
        ctx.fillText(msrpStr, nextRightEdge, msrpSubY);

        const msrpWidth = ctx.measureText(msrpStr).width;
        ctx.strokeStyle = '#3F3F46';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(nextRightEdge - msrpWidth, msrpSubY - effMsrpFont * 0.32);
        ctx.lineTo(nextRightEdge + 1, msrpSubY - effMsrpFont * 0.32);
        ctx.stroke();
      } else {
        ctx.font = `900 ${priceFontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        ctx.fillStyle = '#000000';
        ctx.fillText(
          priceText,
          priceColRightX,
          y + rowHeight / 2 + priceFontSize * 0.35,
          maxRightContentW
        );
      }
    });
  };

  if (numColumns > 1) {
    const colW = Math.floor((innerWidth - colGap * (numColumns - 1)) / numColumns);
    const perCol = Math.ceil(count / numColumns);
    for (let c = 0; c < numColumns; c++) {
      const startIdx = c * perCol;
      const slice = pageItems.slice(startIdx, startIdx + perCol);
      const cx = cardX + cardInnerPad + c * (colW + colGap);
      if (slice.length > 0) {
        drawColumnSet(slice, cx, colW, pageStartIndex + startIdx);
      }
      if (c > 0) {
        const dividerX = cx - colGap / 2;
        ctx.strokeStyle = '#09090B';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(dividerX, tableStartY);
        ctx.lineTo(dividerX, tableStartY + tableHeaderHeight + perCol * rowHeight);
        ctx.stroke();
      }
    }
  } else {
    drawColumnSet(pageItems, cardX + cardInnerPad, innerWidth, pageStartIndex);
  }

  // Footer
  const footerTop = resolvedCardY + cardHeight - footerHeight;
  ctx.fillStyle = '#F4F4F5';
  ctx.fillRect(cardX, footerTop, cardWidth, footerHeight);
  ctx.strokeStyle = '#09090B';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cardX, footerTop);
  ctx.lineTo(cardX + cardWidth, footerTop);
  ctx.stroke();

  const footerLeftMaxW = innerWidth * 0.72;
  const footerRightMaxW = innerWidth * 0.25;

  ctx.textAlign = 'left';
  ctx.fillStyle = '#000000';
  ctx.font = '800 19px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(
    'PRICES VERIFIED · FIRST COME, FIRST SERVED · NO HOLDS WITHOUT PAYMENT',
    headerTextX,
    footerTop + 28,
    footerLeftMaxW
  );

  ctx.fillStyle = '#3F3F46';
  ctx.font = '700 17px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const locFooter = (options.locationLine || '').trim() || 'Local Booth & Pickup';
  ctx.fillText(
    `Available at ${locFooter}${options.showSkuTags ? ' · Message #SKU to check availability' : ''}`,
    headerTextX,
    footerTop + 53,
    footerLeftMaxW
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = '#09090B';
  ctx.font = '800 18px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.fillText(businessLabel, headerRightX, footerTop + 42, footerRightMaxW);

  ctx.strokeStyle = '#09090B';
  ctx.lineWidth = 4;
  ctx.strokeRect(cardX, resolvedCardY, cardWidth, cardHeight);

  return {
    pageNumber,
    totalPages,
    dataUrl: canvas.toDataURL('image/png'),
    width: canvasWidth,
    height: canvasHeight,
    itemCount: pageItems.length,
  };
}

export function renderPriceSheetPages(
  rawItems: PalletItem[],
  options: PriceSheetOptions
): RenderedPriceSheetPage[] {
  const sorted = sortPriceSheetItems(rawItems, options.sortOrder);
  if (sorted.length === 0) return [];

  const summaryTotals = sorted.reduce(
    (acc, item) => {
      const qty = Math.max(1, Number(item.quantity) || 1);
      acc.totalItems += 1;
      acc.totalUnits += qty;
      return acc;
    },
    { totalItems: 0, totalUnits: 0 }
  );

  let totalPages = 1;
  if (typeof options.pageCount === 'number' && options.pageCount >= 1) {
    totalPages = Math.max(1, Math.min(Math.floor(options.pageCount), sorted.length));
  } else if (options.layoutMode === 'paged') {
    const perPage = Math.max(6, Math.min(14, options.itemsPerPage || 12));
    totalPages = Math.max(1, Math.ceil(sorted.length / perPage));
  }

  const baseCount = Math.floor(sorted.length / totalPages);
  const remainder = sorted.length % totalPages;
  const pages: RenderedPriceSheetPage[] = [];
  let offset = 0;

  for (let p = 0; p < totalPages; p++) {
    const sliceLen = baseCount + (p < remainder ? 1 : 0);
    const slice = sorted.slice(offset, offset + sliceLen);
    pages.push(
      renderSingleCanvasPage(slice, options, p + 1, totalPages, summaryTotals, offset)
    );
    offset += sliceLen;
  }
  return pages;
}

export async function generatePriceSheetPdf(params: {
  items: PalletItem[];
  options: PriceSheetOptions;
}): Promise<{ bytes: Uint8Array; blob: Blob; pageCount: number }> {
  const sorted = sortPriceSheetItems(params.items, params.options.sortOrder);
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter',
    compress: true,
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 36;
  const contentW = pageW - margin * 2;
  const perPage = 24;
  const totalPages = Math.max(1, Math.ceil(sorted.length / perPage));

  for (let p = 0; p < totalPages; p++) {
    if (p > 0) doc.addPage('letter', 'portrait');
    const slice = sorted.slice(p * perPage, (p + 1) * perPage);

    doc.setFillColor(9, 9, 11);
    doc.rect(margin, margin, contentW, 56, 'F');
    doc.setTextColor(34, 211, 238);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text((params.options.businessName || 'NEON PALLETS').toUpperCase(), margin + 14, margin + 18);

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(16);
    doc.text(params.options.sheetTitle || 'INVENTORY PRICE SHEET', margin + 14, margin + 38);
    doc.setFontSize(9);
    doc.text(`Page ${p + 1} of ${totalPages}`, pageW - margin - 14, margin + 38, {
      align: 'right',
    });

    let y = margin + 74;
    doc.setFillColor(244, 244, 245);
    doc.rect(margin, y, contentW, 20, 'F');
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('SKU', margin + 8, y + 13);
    doc.text('ITEM', margin + 96, y + 13);
    doc.text('PRICE', pageW - margin - 8, y + 13, { align: 'right' });
    y += 22;

    for (const item of slice) {
      if (y > pageH - margin - 24) break;
      const sku = getBaseSku(item.sku);
      const price = formatPrice(getEffectiveSellingPrice(item));
      const msrp = Number(item.msrp) || 0;
      const msrpNote =
        params.options.showMsrpComparison && msrp > getEffectiveSellingPrice(item)
          ? ` (MSRP ${formatPrice(msrp)})`
          : '';
      doc.setFont('courier', 'bold');
      doc.setFontSize(8.5);
      doc.text(`#${sku}`.slice(0, 14), margin + 8, y + 12);
      doc.setFont('helvetica', 'normal');
      doc.text(String(item.name || 'Item').slice(0, 52), margin + 96, y + 12);
      doc.setFont('courier', 'bold');
      doc.text(`${price}${msrpNote}`, pageW - margin - 8, y + 12, { align: 'right' });
      doc.setDrawColor(228, 228, 231);
      doc.line(margin, y + 18, pageW - margin, y + 18);
      y += 20;
    }
  }

  const bytes = new Uint8Array(doc.output('arraybuffer'));
  const blob = new Blob([bytes], { type: 'application/pdf' });
  return { bytes, blob, pageCount: doc.getNumberOfPages() };
}

export function generateMarketplaceCaption(params: {
  items: PalletItem[];
  options: PriceSheetOptions;
  pageCount: number;
  style: 'booth_and_fb' | 'direct_pickup' | 'ebay_bundle';
}): string {
  const sorted = sortPriceSheetItems(params.items, params.options.sortOrder);
  const totalUnits = sorted.reduce((s, it) => s + Math.max(1, Number(it.quantity) || 1), 0);
  const highlights = sorted.slice(0, 4).map((it) => {
    const price = formatPrice(getEffectiveSellingPrice(it));
    const msrp = Number(it.msrp) || 0;
    const sku = getBaseSku(it.sku);
    const tag = params.options.showSkuTags && sku && sku !== 'ITEM' ? ` [#${sku}]` : '';
    const shortName =
      it.name.length > 38 ? `${it.name.slice(0, 35).trimEnd()}...` : it.name.trim();
    const retailNote =
      params.options.showMsrpComparison && msrp > getEffectiveSellingPrice(it)
        ? ` (Retail ${formatPrice(msrp)})`
        : '';
    return `• ${shortName}${tag} — ${price}${retailNote}`;
  });

  const locationText =
    (params.options.locationLine || '').trim() || "Trader Buck's Booth #713-CRA";
  const photoCallout =
    params.pageCount > 1
      ? `SEE PHOTOS (${params.pageCount} price sheets) for every item, #Tag, and price.`
      : `SEE THE PRICE SHEET PHOTO for the full ${sorted.length}-item (${totalUnits} units) priced manifest!`;

  const lines: string[] = [
    `${params.options.sheetTitle || 'Priced Liquidation Inventory'} — ${sorted.length} Items Available`,
    '',
    photoCallout,
    '',
    'Highlights:',
    ...highlights,
  ];

  if (sorted.length > highlights.length) {
    lines.push(`...plus ${sorted.length - highlights.length} more priced items in the photo!`);
  }

  lines.push('');
  if (params.style === 'booth_and_fb') {
    lines.push(`Pickup / Shop in person: ${locationText}.`);
    lines.push(
      params.options.showSkuTags
        ? 'Message with the #Tag number to verify availability before heading over. First come, first served.'
        : 'Message to verify availability before heading over. First come, first served.'
    );
  } else if (params.style === 'ebay_bundle') {
    lines.push(`Itemized wholesale lot (${sorted.length} SKUs / ${totalUnits} units).`);
    lines.push('Ships promptly or available for local pickup. Sold as pictured.');
  } else {
    lines.push(`Local pickup: ${locationText}. Bundle deals considered on multiple items.`);
    lines.push(
      params.options.showSkuTags
        ? 'Message with the #Tag number you want. Cash / Venmo / CashApp accepted. First come, first served.'
        : 'Message with the item you want. First come, first served.'
    );
  }

  return lines.join('\n');
}

export async function exportOrSharePriceSheetPages(
  pages: RenderedPriceSheetPage[],
  fileStem: string
): Promise<'shared_web' | 'downloaded'> {
  if (pages.length === 0) {
    throw new Error('No price sheet image rendered to export.');
  }

  const cleanStem =
    fileStem
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'marketplace-price-sheet';

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  ) {
    try {
      const files = await Promise.all(
        pages.map(async (page) => {
          const res = await fetch(page.dataUrl);
          const blob = await res.blob();
          const suffix = pages.length > 1 ? `-p${page.pageNumber}` : '';
          return new File([blob], `${cleanStem}${suffix}.png`, { type: 'image/png' });
        })
      );
      if (navigator.canShare({ files })) {
        await navigator.share({
          title: 'Official Marketplace Price Sheet',
          text: 'Priced Inventory Sheet ready for Facebook Marketplace',
          files,
        });
        return 'shared_web';
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        throw err;
      }
    }
  }

  if (typeof document !== 'undefined') {
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const suffix = pages.length > 1 ? `-page-${page.pageNumber}` : '';
      const link = document.createElement('a');
      link.href = page.dataUrl;
      link.download = `${cleanStem}${suffix}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      if (i < pages.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
    }
  }
  return 'downloaded';
}
