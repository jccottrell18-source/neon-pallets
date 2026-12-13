import { resolveBoothFromTextWithDisambiguation } from './storeDirectory';

export function escapeCsvCell(val: unknown): string {
  let s = val === null || val === undefined ? '' : String(val);
  // Neutralize CSV formula injection while preserving valid negative numbers (e.g. -123.45)
  if (/^[=+\-@\t\r]/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildCsvString(
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
): string {
  const lines = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(','));
  return lines.join('\r\n');
}

export function downloadCsvReport(
  fileName: string,
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
): void {
  const csvContent = buildCsvString(headers, rows);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.csv') ? fileName : `${fileName}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export interface PdfReportColumn {
  header: string;
  widthPct: number;
  align?: 'left' | 'right';
}

export async function downloadPdfReport(params: {
  fileName: string;
  title: string;
  subtitle?: string;
  summaryLines?: Array<{ label: string; value: string }>;
  columns: PdfReportColumn[];
  rows: Array<Array<string | number>>;
  orientation?: 'portrait' | 'landscape';
  footerBrand?: string;
}): Promise<void> {
  const {
    fileName,
    title,
    subtitle,
    summaryLines = [],
    columns,
    rows,
    orientation = 'landscape',
    footerBrand = 'Neon Pallets',
  } = params;

  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({
    orientation,
    unit: 'pt',
    format: 'letter',
    compress: true,
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 32;
  const contentW = pageW - margin * 2;

  const drawHeader = (isFirstPage: boolean) => {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, margin, contentW, isFirstPage ? 46 : 30, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(isFirstPage ? 14 : 11);
    doc.text(title.toUpperCase(), margin + 12, margin + (isFirstPage ? 21 : 19));

    doc.setFont('courier', 'normal');
    doc.setFontSize(8.5);
    const stamp = `Generated ${new Date().toLocaleDateString('en-US')}`;
    doc.text(stamp, pageW - margin - 12, margin + (isFirstPage ? 21 : 19), { align: 'right' });

    if (isFirstPage && subtitle) {
      doc.setTextColor(148, 163, 184);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text(subtitle, margin + 12, margin + 37, { maxWidth: contentW - 24 });
    }
  };

  const drawTableHeader = (yPos: number): number => {
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.rect(margin, yPos, contentW, 20, 'FD');
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);

    let xCursor = margin;
    columns.forEach((col) => {
      const colW = (contentW * col.widthPct) / 100;
      const textX = col.align === 'right' ? xCursor + colW - 6 : xCursor + 6;
      doc.text(col.header.toUpperCase(), textX, yPos + 13, {
        align: col.align === 'right' ? 'right' : 'left',
        maxWidth: colW - 12,
      });
      xCursor += colW;
    });
    return yPos + 20;
  };

  drawHeader(true);
  let y = margin + 54;

  if (summaryLines.length > 0) {
    const boxW = contentW / Math.min(4, summaryLines.length);
    const boxH = 34;
    summaryLines.slice(0, 4).forEach((kpi, idx) => {
      const bx = margin + idx * boxW;
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.rect(bx, y, boxW - 4, boxH, 'FD');
      doc.setTextColor(100, 116, 139);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.text(kpi.label.toUpperCase(), bx + 8, y + 12, { maxWidth: boxW - 16 });
      doc.setTextColor(15, 23, 42);
      doc.setFont('courier', 'bold');
      doc.setFontSize(10.5);
      doc.text(kpi.value, bx + 8, y + 26, { maxWidth: boxW - 16 });
    });
    y += boxH + 10;
  }

  y = drawTableHeader(y);

  const rowH = 18;
  rows.forEach((row, idx) => {
    if (y + rowH > pageH - margin - 20) {
      doc.addPage('letter', orientation);
      drawHeader(false);
      y = drawTableHeader(margin + 38);
    }

    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentW, rowH, 'F');
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + rowH, pageW - margin, y + rowH);

    doc.setTextColor(30, 41, 59);
    doc.setFont('courier', 'normal');
    doc.setFontSize(8);

    let xCursor = margin;
    columns.forEach((col, cIdx) => {
      const colW = (contentW * col.widthPct) / 100;
      const rawVal = String(row[cIdx] ?? '');
      const clipped = rawVal.length > 48 ? `${rawVal.slice(0, 45)}...` : rawVal;
      const textX = col.align === 'right' ? xCursor + colW - 6 : xCursor + 6;
      doc.text(clipped, textX, y + 12, {
        align: col.align === 'right' ? 'right' : 'left',
        maxWidth: colW - 12,
      });
      xCursor += colW;
    });

    y += rowH;
  });

  if (rows.length === 0) {
    doc.setTextColor(100, 116, 139);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.text('No records in this view.', margin + 10, y + 18);
  }

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setTextColor(100, 116, 139);
    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.text(`${footerBrand} · Page ${p} of ${totalPages}`, pageW - margin, pageH - 14, {
      align: 'right',
    });
  }

  const finalName = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  doc.save(finalName);
}

export interface ParsedStatementCsvTotals {
  rowCount: number;
  grossSales: number;
  ccFees: number;
  consignmentFees: number;
  boothRent: number;
  vipFee: number;
  netPayout?: number;
  statementMonth?: string;
  boothHint?: string;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseMoneyCell(val: string | undefined): number {
  if (!val) return 0;
  let str = String(val).trim();
  if (!str) return 0;
  let isNeg = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    isNeg = true;
    str = str.slice(1, -1);
  }
  if (str.includes('$-') || str.includes('-$') || str.startsWith('-')) {
    isNeg = true;
  }
  const cleaned = str.replace(/[$,\s"']/g, '');
  const num = parseFloat(cleaned);
  if (!Number.isFinite(num)) return 0;
  return isNeg ? -Math.abs(num) : num;
}

function isRepeatedHeaderRow(cells: string[]): boolean {
  const joined = cells.map((c) => c.trim().toLowerCase());
  return joined.includes('date') && joined.includes('type') && joined.includes('description');
}

/**
 * Parses a vendor statement or sales CSV (including Trader Buck's Monthly Vendor Ledger CSVs)
 * to extract Gross Sales, CC Fees, Consignment Fees, Booth Rent, VIP Fee, and Net Payout.
 */
export function parseStatementCsvText(csvText: string): ParsedStatementCsvTotals | null {
  const rawLines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length < 2) return null;

  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase());
  const findCol = (patterns: RegExp[]) =>
    headers.findIndex((h) => patterns.some((p) => p.test(h)));

  const dateCol = findCol([/^date$/]);
  const typeCol = findCol([/^type$/, /^category$/]);
  const descCol = findCol([/desc/, /item/, /memo/, /detail/, /note/]);
  const grossCol = findCol([
    /transaction\s*amount/,
    /gross/,
    /total\s*sales/,
    /sale\s*price/,
    /^price$/,
    /^amount$/,
    /revenue/,
    /subtotal/,
  ]);
  const qtyCol = findCol([/^qty$/, /quantity/, /units/]);
  const ccCol = findCol([/^cc$/, /credit\s*card/, /cc\s*fee/, /card\s*fee/, /processing\s*fee/]);
  const consCol = findCol([/^cons$/, /consign/]);
  const commCol = findCol([/^comm$/, /commission/]);
  const rentCol = findCol([/rent/, /booth\s*fee/]);
  const vipCol = findCol([/vip/]);
  const netCol = findCol([/^net$/, /net\s*payout/, /net\s*total/, /^payout$/]);

  if (grossCol === -1 && netCol === -1) return null;

  let rowCount = 0;
  let grossSales = 0;
  let ccFees = 0;
  let consignmentFees = 0;
  let boothRent = 0;
  let vipFee = 0;
  let statementMonth = '';
  let boothHint = '';

  for (let i = 1; i < rawLines.length; i++) {
    const cells = parseCsvLine(rawLines[i]);
    if (cells.length === 0) continue;
    if (isRepeatedHeaderRow(cells)) continue;
    const firstLower = (cells[0] || '').toLowerCase();
    if (firstLower === 'total' || firstLower === 'totals' || firstLower.startsWith('summary')) {
      continue;
    }

    if (!statementMonth && dateCol >= 0) {
      const dm = (cells[dateCol] || '').match(/(\d{4}-\d{2})/);
      if (dm) statementMonth = dm[1];
    }

    const rowType = typeCol >= 0 ? (cells[typeCol] || '').trim().toLowerCase() : '';
    const rowDesc = descCol >= 0 ? (cells[descCol] || '').trim().toLowerCase() : '';
    const isNonItemRow =
      typeCol >= 0 &&
      (rowType.includes('rent') ||
        rowType.includes('fee') ||
        rowType.includes('adjustment') ||
        rowType.includes('check') ||
        rowType.includes('payment'));
    if (!boothHint && rowDesc && (isNonItemRow || typeCol < 0)) {
      const dis = resolveBoothFromTextWithDisambiguation(rowDesc);
      if (dis.resolvedBooth && !dis.needsDisambiguation) {
        boothHint = dis.resolvedBooth;
      }
    }

    rowCount++;
    const rawAmt = grossCol >= 0 ? parseMoneyCell(cells[grossCol]) : 0;
    const qty = qtyCol >= 0 ? Math.max(1, parseMoneyCell(cells[qtyCol]) || 1) : 1;

    if (typeCol >= 0) {
      if (
        rowType.includes('payment') ||
        rowType.includes('adjustment') ||
        rowType.includes('check') ||
        rowType.includes('payout') ||
        rowType.includes('carryover')
      ) {
        continue;
      }
      if (rowType.includes('rent')) {
        boothRent += Math.abs(rawAmt);
        continue;
      }
      if (rowType.includes('fee')) {
        if (rowDesc.includes('vip')) {
          vipFee += Math.abs(rawAmt);
        } else {
          consignmentFees += Math.abs(rawAmt);
        }
        continue;
      }
      if (rawAmt > 0) {
        grossSales += rawAmt;
      }
    } else if (grossCol >= 0) {
      const headerLabel = headers[grossCol] || '';
      const addVal =
        /unit|each|price/.test(headerLabel) &&
        !/total|gross|transaction/.test(headerLabel) &&
        qtyCol >= 0
          ? Math.max(0, rawAmt) * qty
          : Math.max(0, rawAmt);
      grossSales += addVal;
    }

    if (ccCol >= 0) ccFees += Math.abs(parseMoneyCell(cells[ccCol]));
    if (consCol >= 0) consignmentFees += Math.abs(parseMoneyCell(cells[consCol]));
    if (commCol >= 0 && commCol !== consCol) {
      consignmentFees += Math.abs(parseMoneyCell(cells[commCol]));
    }
    if (rentCol >= 0) boothRent += Math.abs(parseMoneyCell(cells[rentCol]));
    if (vipCol >= 0) vipFee += Math.abs(parseMoneyCell(cells[vipCol]));
  }

  const expectedNet = Number(
    (grossSales - ccFees - consignmentFees - boothRent - vipFee).toFixed(2)
  );

  return {
    rowCount,
    grossSales: Number(grossSales.toFixed(2)),
    ccFees: Number(ccFees.toFixed(2)),
    consignmentFees: Number(consignmentFees.toFixed(2)),
    boothRent: Number(boothRent.toFixed(2)),
    vipFee: Number(vipFee.toFixed(2)),
    netPayout: expectedNet,
    ...(statementMonth ? { statementMonth } : {}),
    ...(boothHint ? { boothHint } : {}),
  };
}
