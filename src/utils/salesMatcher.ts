import {
  ensureSoldDate,
  getBaseSku,
  getItemRootId,
  type BoothDisambiguationResult,
  type DiscrepancyAmbiguousTie,
  type DiscrepancyQtyShortfall,
  type DiscrepancyReport,
  type DiscrepancyUnitPriceVariance,
  type DiscrepancyUnmatchedRow,
  type DuplicateStatementCheck,
  type PalletItem,
  type SalesExpenseEntry,
  type SalesLedgerRow,
  type SalesMatchCandidate,
  type SalesMatchItem,
  type SalesReconciliationBatch,
  type StoreLocation,
} from '../types';
import {
  areBoothsExplicitlyDifferent,
  DEFAULT_STORE_LOCATIONS,
  getBoothAliasGroup,
  normalizeBoothNumber,
  resolveBoothFromTextWithDisambiguation,
} from './storeDirectory';

const KNOWN_BRANDS = [
  'husky', 'milwaukee', 'makita', 'dewalt', 'stanley', 'ridgid', 'craftsman',
  'ryobi', 'bosch', 'kobalt', 'defiant', 'coast', 'black+decker', 'black & decker',
  'apple', 'samsung', 'anker', 'dremel', 'porter-cable', 'skil', 'irwin', 'klein',
  'channellock', 'gearwrench', 'knipex', 'bostitch', 'hitachi', 'metabo',
  'vevor', 'weller', 'hp',
];

const TYPO_SYNONYMS: Record<string, string> = {
  battewr: 'battery',
  bat: 'battery',
  batt: 'battery',
  luman: 'lumen',
  lumans: 'lumens',
  limans: 'lumens',
  liman: 'lumen',
  lum: 'lumen',
  rechargeabl: 'rechargeable',
  recharge: 'rechargeable',
  rec: 'rechargeable',
  hacksall: 'hackzall',
  hackszall: 'hackzall',
  'hack saw': 'hackzall',
  duel: 'dual',
  comp: 'compressor',
  vac: 'vacuum',
  shopvac: 'vacuum',
  wshop: 'shop',
  milwalkee: 'milwaukee',
  milwakee: 'milwaukee',
  milwa: 'milwaukee',
  ffligh: 'flashlight',
  fflashlight: 'flashlight',
  ligtht: 'light',
  guage: 'gauge',
  osilator: 'oscillating',
  ossillator: 'oscillating',
  ut: 'utility',
  pk: 'pack',
  hose: 'hose',
  bracket: 'bracket',
  grinder: 'grinder',
};

/**
 * Fixes UTF-8-as-Latin-1 / Windows-1252 mojibake (e.g. "â€¦" / "\u00e2\u0080\u00a6" -> "…") before matching and display.
 */
export function normalizeCsvTextEncoding(str: string): string {
  if (!str) return '';
  return str
    .replace(/\u00e2\u20ac\u00a6|\u00e2\u0080\u00a6|â€¦/g, '…')
    .replace(/\u00e2\u20ac\u2122|\u00e2\u0080\u0099|â€™/g, "'")
    .replace(/\u00e2\u20ac\u0153|\u00e2\u0080\u009c|â€œ/g, '"')
    .replace(/\u00e2\u20ac\u009d|\u00e2\u0080\u009d|â€/g, '"')
    .replace(/\u00e2\u20ac\u201c|\u00e2\u0080\u0093|â€“/g, '–')
    .replace(/\u00e2\u20ac\u201d|\u00e2\u0080\u0094|â€”/g, '—')
    .replace(/\u00c2\u00a0/g, ' ')
    .replace(/^\uFEFF/, '');
}

/**
 * Normalizes sale dates like "2026-10-01 0:00:00", "2026-11-04 16:05:54", "2026-11-04", "11/04/2026"
 * into ISO timestamps or YYYY-MM-DD strings.
 */
export function parseSaleDateToIso(rawDate?: string): string {
  const s = String(rawDate || '').trim();
  if (!s) return new Date().toISOString();

  // YYYY-MM-DD H:MM:SS or YYYY-MM-DD HH:MM:SS
  const ymdTime = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (ymdTime) {
    const [, y, m, d, hh, mm, ss = '00'] = ymdTime;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm}:${ss}.000Z`;
  }

  const ymdOnly = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymdOnly) {
    const [, y, m, d] = ymdOnly;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T12:00:00.000Z`;
  }

  const mdy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (mdy) {
    const [, m, d, y, hh = '12', mm = '00', ss = '00'] = mdy;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm}:${ss}.000Z`;
  }

  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

/**
 * Clean and parse currency strings like "$20.00", "$-249.17", "-$506.38", "($155.00)", "$1,200.50".
 */
export function parseCurrencyNumber(val: unknown): number {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;

  let str = String(val).trim();
  if (!str) return 0;

  let isNegative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    isNegative = true;
    str = str.slice(1, -1).trim();
  }
  if (str.includes('$-') || str.includes('-$') || str.startsWith('-')) {
    isNegative = true;
  }

  str = str.replace(/[$,\s"']/g, '');
  const parsed = parseFloat(str);
  if (!Number.isFinite(parsed)) return 0;

  const absVal = Math.abs(parsed);
  return isNegative || parsed < 0 ? -absVal : absVal;
}

/**
 * Robust CSV parser supporting quoted fields, embedded quotes, embedded newlines, and CRLF/LF.
 */
export function parseCsvRows(text: string): string[][] {
  const normalized = normalizeCsvTextEncoding(text || '');
  const lines: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i];
    const nextChar = normalized[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        currentField += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (char === '\r' && nextChar === '\n') {
        i++;
      }
      currentRow.push(currentField.trim());
      currentField = '';
      if (currentRow.length > 0 && currentRow.some((f) => f.length > 0)) {
        lines.push(currentRow);
      }
      currentRow = [];
    } else {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((f) => f.length > 0)) {
      lines.push(currentRow);
    }
  }

  return lines;
}

export interface HardcopyReceiptItemRow {
  saleDate: string;
  sku: string;
  inventoryItem: string;
  registerDescription: string;
  qty: number;
  unitPrice: number;
  grossSale: number;
  netAfterItemFees: number;
  notes: string;
}

export interface ParsedHardcopyReceipt {
  isHardcopyReceipt: true;
  batchName: string;
  dateRecorded: string;
  recordType: string;
  itemsMatchedCount: number;
  grossSales: number;
  ccFees: number;
  consFees: number;
  commFees: number;
  boothRent: number;
  otherFees: number;
  netPayout: number;
  items: HardcopyReceiptItemRow[];
}

/**
 * Detects whether a CSV file is an exported `_hardcopy_receipt.csv` rather than a raw vendor ledger.
 * Hard-copy receipts MUST route strictly to read-only receipt preview / salesArchives and NEVER deduct inventory.
 */
export function isHardcopyReceiptCsv(csvText: string, fileName?: string): boolean {
  const cleanName = (fileName || '').toLowerCase();
  if (cleanName.includes('_hardcopy_receipt')) {
    return true;
  }
  const head = normalizeCsvTextEncoding((csvText || '').slice(0, 600)).toUpperCase();
  return (
    head.includes('SALES RECONCILIATION HARD-COPY RECEIPT') ||
    head.includes('SALES & EXPENSE LEDGER RECEIPT') ||
    (head.includes('DATE RECORDED') &&
      head.includes('REGISTER / CHANNEL DESCRIPTION') &&
      head.includes('NET AFTER ITEM FEES'))
  );
}

/**
 * Parses a `_hardcopy_receipt.csv` into a read-only preview structure.
 */
export function parseHardcopyReceiptCsv(csvText: string): ParsedHardcopyReceipt | null {
  if (!isHardcopyReceiptCsv(csvText)) return null;
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) return null;

  const metaMap = new Map<string, string>();
  let tableHeaderIdx = -1;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const lowerCells = r.map((c) => c.toLowerCase().trim());
    if (
      lowerCells.includes('sale date') &&
      (lowerCells.includes('inventory item') || lowerCells.includes('register / channel description'))
    ) {
      tableHeaderIdx = i;
      break;
    }
    if (r[0]) {
      metaMap.set(r[0].toLowerCase().trim(), (r[1] || '').trim());
    }
  }

  const items: HardcopyReceiptItemRow[] = [];
  if (tableHeaderIdx >= 0) {
    const headers = rows[tableHeaderIdx].map((h) => h.toLowerCase().trim());
    const col = (name: string) => headers.findIndex((h) => h.includes(name));
    const dateIdx = col('sale date');
    const skuIdx = col('sku');
    const itemIdx = col('inventory item');
    const regIdx = col('register');
    const qtyIdx = col('qty');
    const priceIdx = col('unit price');
    const grossIdx = col('gross sale');
    const netIdx = col('net after');
    const notesIdx = col('notes');

    for (let i = tableHeaderIdx + 1; i < rows.length; i++) {
      const c = rows[i];
      if (!c || c.every((cell) => !cell)) continue;
      items.push({
        saleDate: dateIdx >= 0 ? c[dateIdx] || '' : '',
        sku: skuIdx >= 0 ? c[skuIdx] || '' : '',
        inventoryItem: itemIdx >= 0 ? c[itemIdx] || '' : '',
        registerDescription: regIdx >= 0 ? c[regIdx] || '' : '',
        qty: qtyIdx >= 0 ? Math.max(1, parseInt(c[qtyIdx] || '1', 10) || 1) : 1,
        unitPrice: priceIdx >= 0 ? parseCurrencyNumber(c[priceIdx]) : 0,
        grossSale: grossIdx >= 0 ? parseCurrencyNumber(c[grossIdx]) : 0,
        netAfterItemFees: netIdx >= 0 ? parseCurrencyNumber(c[netIdx]) : 0,
        notes: notesIdx >= 0 ? c[notesIdx] || '' : '',
      });
    }
  }

  return {
    isHardcopyReceipt: true,
    batchName:
      metaMap.get('sales reconciliation hard-copy receipt') ||
      metaMap.get('sales & expense ledger receipt') ||
      'Hard-Copy Receipt',
    dateRecorded: metaMap.get('date recorded') || '',
    recordType: metaMap.get('record type') || 'csv_reconciliation',
    itemsMatchedCount: parseInt(metaMap.get('items matched / sold') || '0', 10) || items.length,
    grossSales: parseCurrencyNumber(metaMap.get('gross sales ($)')),
    ccFees: Math.abs(parseCurrencyNumber(metaMap.get('cc fees ($)'))),
    consFees: Math.abs(parseCurrencyNumber(metaMap.get('consignment fees ($)'))),
    commFees: Math.abs(parseCurrencyNumber(metaMap.get('commission fees ($)'))),
    boothRent: Math.abs(parseCurrencyNumber(metaMap.get('booth rent included ($)'))),
    otherFees: Math.abs(parseCurrencyNumber(metaMap.get('other booth fees ($)'))),
    netPayout: parseCurrencyNumber(metaMap.get('net payout ($)')),
    items,
  };
}

export interface ParsedSalesLedgerResult {
  rows: SalesLedgerRow[];
  totalGrossSales: number;
  totalCcFees: number;
  totalConsFees: number;
  totalCommFees: number;
  totalRentExpenses: number;
  totalOtherExpenses: number;
  vipFee: number;
  totalNetPayout: number;
  itemSalesCount: number;
  statementMonth?: string;
  csvTotalRowNet: number | null;
  balanceTransferNet: number;
  hasTotalRow: boolean;
}

function isRepeatedLedgerHeader(cols: string[]): boolean {
  const lower = cols.map((c) => c.toLowerCase().replace(/["']/g, '').trim());
  return lower.includes('date') && lower.includes('type') && lower.includes('description');
}

/**
 * Parses raw Trader Bucks monthly vendor CSV ledgers (Aug/Sep/Oct/Nov formats, quoted or unquoted,
 * repeated mid-file headers, TOTAL/SUMMARY rows, mojibake, Rent Payment balance transfers, VIP Fee).
 */
export function parseSalesLedgerCSV(
  csvText: string,
  _fileName = 'sales_ledger.csv'
): ParsedSalesLedgerResult {
  const rawRows = parseCsvRows(csvText);
  if (rawRows.length === 0) {
    return {
      rows: [],
      totalGrossSales: 0,
      totalCcFees: 0,
      totalConsFees: 0,
      totalCommFees: 0,
      totalRentExpenses: 0,
      totalOtherExpenses: 0,
      vipFee: 0,
      totalNetPayout: 0,
      itemSalesCount: 0,
      csvTotalRowNet: null,
      balanceTransferNet: 0,
      hasTotalRow: false,
    };
  }

  let headerIdx = -1;
  let headers: string[] = [];

  for (let r = 0; r < Math.min(10, rawRows.length); r++) {
    const row = rawRows[r].map((c) => c.toLowerCase().replace(/["']/g, '').trim());
    if (
      row.includes('description') ||
      row.includes('transaction amount') ||
      row.includes('net') ||
      row.includes('type')
    ) {
      headerIdx = r;
      headers = row;
      break;
    }
  }

  const getColIndex = (names: string[]): number => {
    if (!headers.length) return -1;
    for (const name of names) {
      const exactIdx = headers.findIndex((h) => h === name);
      if (exactIdx !== -1) return exactIdx;
    }
    for (const name of names) {
      const idx = headers.findIndex((h) => h.includes(name));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const dateIdx = getColIndex(['date', 'time', 'timestamp']);
  const typeIdx = getColIndex(['type', 'category', 'record']);
  const descIdx = getColIndex(['description', 'item', 'name', 'product', 'desc']);
  const qtyIdx = getColIndex(['qty', 'quantity', 'count']);
  const amountIdx = getColIndex(['transaction amount', 'amount', 'gross', 'price', 'total']);
  const ccIdx = getColIndex(['cc', 'credit card', 'card fee', 'cc fee']);
  const consIdx = getColIndex(['cons', 'consignment', 'booth fee']);
  const commIdx = getColIndex(['comm', 'commission']);
  const netIdx = getColIndex(['net', 'payout', 'subtotal']);

  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
  const parsedRows: SalesLedgerRow[] = [];

  let totalGrossSales = 0;
  let totalCcFees = 0;
  let totalConsFees = 0;
  let totalCommFees = 0;
  let totalRentExpenses = 0;
  let totalOtherExpenses = 0;
  let vipFee = 0;
  let itemSalesCount = 0;
  let statementMonth = '';
  let csvTotalRowNet: number | null = null;
  let balanceTransferNet = 0;
  let hasTotalRow = false;

  for (let i = startRow; i < rawRows.length; i++) {
    const cols = rawRows[i];
    if (!cols || cols.length === 0) continue;

    // Skip repeated mid-file headers (e.g. Nov CSV line 32)
    if (isRepeatedLedgerHeader(cols)) {
      continue;
    }

    const firstCol = (cols[0] || '').trim().toUpperCase();
    if (firstCol === 'TOTAL' || firstCol === 'TOTALS' || firstCol.startsWith('SUMMARY')) {
      hasTotalRow = true;
      if (netIdx >= 0 && cols[netIdx] !== undefined) {
        csvTotalRowNet = parseCurrencyNumber(cols[netIdx]);
      }
      continue;
    }

    const rawDate = dateIdx >= 0 && cols[dateIdx] ? cols[dateIdx].trim() : '';
    const type = typeIdx >= 0 && cols[typeIdx] ? cols[typeIdx].trim() : 'Item Sale';
    const rawDescription =
      descIdx >= 0 && cols[descIdx] ? cols[descIdx].trim() : (cols[1] || '').trim();
    const description = normalizeCsvTextEncoding(rawDescription);

    if (!description && !rawDate) continue;

    if (!statementMonth && rawDate) {
      const m = rawDate.match(/^(\d{4}-\d{2})/);
      if (m) statementMonth = m[1];
    }

    const qty = Math.max(0, parseInt(qtyIdx >= 0 && cols[qtyIdx] ? cols[qtyIdx] : '1', 10) || 0);
    const transactionAmount =
      amountIdx >= 0 && cols[amountIdx] !== undefined ? parseCurrencyNumber(cols[amountIdx]) : 0;
    const ccFee = ccIdx >= 0 && cols[ccIdx] !== undefined ? parseCurrencyNumber(cols[ccIdx]) : 0;
    const consFee =
      consIdx >= 0 && cols[consIdx] !== undefined ? parseCurrencyNumber(cols[consIdx]) : 0;
    const commFee =
      commIdx >= 0 && cols[commIdx] !== undefined ? parseCurrencyNumber(cols[commIdx]) : 0;
    const netAmount =
      netIdx >= 0 && cols[netIdx] !== undefined
        ? parseCurrencyNumber(cols[netIdx])
        : transactionAmount + ccFee + consFee + commFee;

    const lowerType = type.toLowerCase();
    const lowerDesc = description.toLowerCase();

    const isBalanceTransfer =
      lowerType.includes('carryover') ||
      lowerType.includes('balance') ||
      lowerType.includes('check') ||
      lowerType.includes('payout') ||
      lowerType.includes('payment') ||
      lowerDesc.includes('carryover') ||
      lowerDesc.includes('check sent') ||
      lowerDesc.includes('payment made') ||
      lowerDesc.includes('balance forward');

    const isItemSale =
      !isBalanceTransfer &&
      (lowerType.includes('sale') ||
        (!lowerType.includes('rent') &&
          !lowerType.includes('adjustment') &&
          !lowerType.includes('fee') &&
          qty > 0 &&
          transactionAmount > 0));

    const unitPrice = qty > 0 ? Math.round((transactionAmount / qty) * 100) / 100 : transactionAmount;

    const rowObj: SalesLedgerRow = {
      id: `sale-${i}-${rawDate.replace(/[^0-9]/g, '').slice(0, 14) || i}`,
      rawDate,
      type,
      description,
      qty,
      transactionAmount,
      unitPrice,
      ccFee,
      consFee,
      commFee,
      netAmount,
      isItemSale,
      isBalanceTransfer,
    };

    parsedRows.push(rowObj);

    if (isBalanceTransfer) {
      balanceTransferNet += netAmount;
    } else if (isItemSale) {
      itemSalesCount += qty || 1;
      totalGrossSales += transactionAmount;
      totalCcFees += Math.abs(ccFee);
      totalConsFees += Math.abs(consFee);
      totalCommFees += Math.abs(commFee);
    } else {
      const expenseImpact = transactionAmount !== 0 ? transactionAmount : netAmount;
      if (lowerType.includes('rent')) {
        totalRentExpenses +=
          expenseImpact < 0 ? Math.abs(expenseImpact) : Math.max(0, expenseImpact);
      } else if (lowerType.includes('fee')) {
        const feeMag = expenseImpact < 0 ? Math.abs(expenseImpact) : expenseImpact;
        if (lowerDesc.includes('vip')) {
          vipFee += feeMag;
        } else {
          totalOtherExpenses += feeMag;
        }
      } else {
        if (expenseImpact < 0) {
          totalOtherExpenses += Math.abs(expenseImpact);
        } else if (expenseImpact > 0) {
          totalOtherExpenses = Math.max(0, totalOtherExpenses - expenseImpact);
        }
      }
    }
  }

  const totalNetPayout =
    totalGrossSales -
    (totalCcFees +
      totalConsFees +
      totalCommFees +
      totalRentExpenses +
      vipFee +
      totalOtherExpenses);

  return {
    rows: parsedRows,
    totalGrossSales: Math.round(totalGrossSales * 100) / 100,
    totalCcFees: Math.round(totalCcFees * 100) / 100,
    totalConsFees: Math.round(totalConsFees * 100) / 100,
    totalCommFees: Math.round(totalCommFees * 100) / 100,
    totalRentExpenses: Math.round(totalRentExpenses * 100) / 100,
    totalOtherExpenses: Math.round(totalOtherExpenses * 100) / 100,
    vipFee: Math.round(vipFee * 100) / 100,
    totalNetPayout: Math.round(totalNetPayout * 100) / 100,
    itemSalesCount,
    ...(statementMonth ? { statementMonth } : {}),
    csvTotalRowNet: csvTotalRowNet !== null ? Math.round(csvTotalRowNet * 100) / 100 : null,
    balanceTransferNet: Math.round(balanceTransferNet * 100) / 100,
    hasTotalRow,
  };
}

/**
 * Resolves target booth for a Trader Bucks CSV ledger and flags when user disambiguation
 * is required (e.g., "Vendor 713" across 2+ stores with no city hint).
 */
export function detectLedgerBoothWithDisambiguation(
  csvText: string,
  fileName?: string,
  stores: StoreLocation[] = DEFAULT_STORE_LOCATIONS
): BoothDisambiguationResult {
  return resolveBoothFromTextWithDisambiguation(csvText, fileName, stores);
}

/**
 * Checks whether a statement has already been reconciled in `salesLedger`
 * by `(statementMonth, resolvedBoothGroup)` or `statementFileName`.
 */
export function checkDuplicateStatement(
  salesLedger: SalesExpenseEntry[],
  params: {
    statementMonth?: string;
    boothNumber?: string;
    fileName?: string;
  }
): DuplicateStatementCheck {
  const cleanFileName = String(params.fileName || '').trim().toLowerCase();
  const cleanMonth = String(params.statementMonth || '').trim();
  const targetBoothGroup = getBoothAliasGroup(params.boothNumber);

  for (const entry of salesLedger || []) {
    const entryFile = String(entry.statementFileName || '').trim().toLowerCase();
    const entryBatch = String(entry.batchName || '').trim().toLowerCase();
    if (cleanFileName && (entryFile === cleanFileName || entryBatch === cleanFileName)) {
      return {
        isDuplicate: true,
        reason: 'filename',
        existingEntry: entry,
      };
    }

    if (cleanMonth && entry.statementMonth === cleanMonth) {
      const entryBoothGroup = getBoothAliasGroup(entry.boothNumber);
      if (targetBoothGroup && entryBoothGroup && targetBoothGroup === entryBoothGroup) {
        return {
          isDuplicate: true,
          reason: 'month_and_booth',
          existingEntry: entry,
        };
      }
    }
  }

  return { isDuplicate: false };
}

export function normalizeTokens(str: string): string[] {
  if (!str) return [];
  const clean = normalizeCsvTextEncoding(str)
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return clean
    .split(' ')
    .filter(
      (t) =>
        t.length > 1 && !['the', 'and', 'for', 'with', 'in', 'of', 'at', 'by'].includes(t)
    )
    .map((t) => TYPO_SYNONYMS[t] || t);
}

export function calculateMatchScore(
  sale: SalesLedgerRow,
  item: PalletItem,
  aliasMap?: Record<string, string>,
  remainingStock?: number,
  targetBoothNumber?: string,
  options?: { allowLegacy713Alias?: boolean }
): { score: number; reasons: string[] } {
  const normTargetBooth = normalizeBoothNumber(targetBoothNumber);
  const normItemBooth = normalizeBoothNumber(item.boothNumber);

  // Strict multi-booth isolation: bare '713' only matches '713-CRA', NEVER '713-LAF' or '713-<NEW>'
  if (areBoothsExplicitlyDifferent(normTargetBooth, normItemBooth, options)) {
    return {
      score: 0,
      reasons: [`Assigned to different store (Booth #${normItemBooth})`],
    };
  }

  let score = 0;
  const reasons: string[] = [];

  const rawSaleDesc = normalizeCsvTextEncoding(sale.description).trim();
  const lowerSaleDesc = rawSaleDesc.toLowerCase();
  const lowerItemName = (item.name || '').toLowerCase();
  const lowerItemSku = (item.sku || '').toLowerCase();
  const lowerItemModel = (item.modelNumber || '').toLowerCase();
  const lowerItemDesc = (item.description || '').toLowerCase();

  const isSoldPenalty = item.status === 'Sold' ? -25 : 0;

  if (aliasMap) {
    const aliasTarget = aliasMap[lowerSaleDesc];
    if (aliasTarget && (aliasTarget === item.id || aliasTarget.toLowerCase() === lowerItemSku)) {
      return {
        score: Math.max(0, 100 + isSoldPenalty),
        reasons: [
          item.status === 'Sold'
            ? 'Exact Learned Alias Match (Already Sold)'
            : 'Exact Learned Alias Match',
        ],
      };
    }
  }

  if (lowerItemSku && (lowerSaleDesc.includes(lowerItemSku) || lowerSaleDesc === lowerItemSku)) {
    return {
      score: Math.max(0, 100 + isSoldPenalty),
      reasons: [
        `Matched SKU: ${item.sku}${item.status === 'Sold' ? ' (Already Sold)' : ''}`,
      ],
    };
  }
  if (lowerItemModel && lowerItemModel.length >= 4 && lowerSaleDesc.includes(lowerItemModel)) {
    return {
      score: Math.max(0, 96 + isSoldPenalty),
      reasons: [
        `Matched Model #: ${item.modelNumber}${item.status === 'Sold' ? ' (Already Sold)' : ''}`,
      ],
    };
  }

  if (lowerSaleDesc === lowerItemName && lowerItemName) {
    const resalePrice = item.resaleValue || 0;
    const priceAligned =
      sale.unitPrice <= 0 ||
      resalePrice <= 0 ||
      Math.abs(resalePrice - sale.unitPrice) <= Math.max(2, sale.unitPrice * 0.2);
    return {
      score: Math.max(0, (priceAligned ? 98 : 85) + isSoldPenalty),
      reasons: [
        (priceAligned
          ? 'Exact Item Name & Price Match'
          : 'Exact Item Name Match (Price Differs)') +
          (item.status === 'Sold' ? ' (Already Sold)' : ''),
      ],
    };
  }

  const targetPrice = sale.unitPrice;
  const resalePrice = item.resaleValue || 0;
  const msrpPrice = item.msrp || 0;
  let hasExactPriceMatch = false;

  if (targetPrice > 0) {
    const resaleDiff = resalePrice > 0 ? Math.abs(resalePrice - targetPrice) : Infinity;
    const msrpDiff = msrpPrice > 0 ? Math.abs(msrpPrice - targetPrice) : Infinity;

    if (resaleDiff < 0.05) {
      score += 55;
      hasExactPriceMatch = true;
      reasons.push(`Exact Asking Price Match ($${targetPrice.toFixed(2)})`);
    } else if (resaleDiff <= 1.0) {
      score += 42;
      reasons.push(`Close Asking Price ($${resalePrice.toFixed(2)} vs $${targetPrice.toFixed(2)})`);
    } else if (resaleDiff <= Math.max(2.0, targetPrice * 0.15)) {
      score += 30;
      reasons.push(
        `Within 15% Asking Price ($${resalePrice.toFixed(2)} vs $${targetPrice.toFixed(2)})`
      );
    } else if (resaleDiff <= targetPrice * 0.25) {
      score += 18;
      reasons.push(
        `Within 25% Asking Price ($${resalePrice.toFixed(2)} vs $${targetPrice.toFixed(2)})`
      );
    } else if (msrpDiff <= 1.0) {
      score += 20;
      reasons.push(`MSRP Price Match ($${msrpPrice.toFixed(2)})`);
    } else if (resalePrice > 0 && resaleDiff > Math.max(15, targetPrice * 0.6)) {
      score -= 40;
    } else if (resalePrice > 0 && resaleDiff > Math.max(5, targetPrice * 0.35)) {
      score -= 25;
    }
  }

  for (const brand of KNOWN_BRANDS) {
    if (
      lowerSaleDesc.includes(brand) &&
      (lowerItemName.includes(brand) || lowerItemDesc.includes(brand))
    ) {
      score += 10;
      reasons.push(`Brand Verified: ${brand.toUpperCase()}`);
      break;
    }
  }

  const saleTokens = normalizeTokens(lowerSaleDesc);
  const itemTokens = normalizeTokens(`${lowerItemName} ${lowerItemModel} ${lowerItemDesc}`);
  const isTruncated = rawSaleDesc.endsWith('…') || rawSaleDesc.endsWith('...');

  const stemToken = (token: string): string => {
    if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
    if (token.endsWith('ves') && token.length > 4) return `${token.slice(0, -3)}fe`;
    if (token.endsWith('es') && token.length > 4) return token.slice(0, -2);
    if (token.endsWith('s') && token.length > 3) return token.slice(0, -1);
    return token;
  };
  const itemStems = itemTokens.map(stemToken);

  let matchedTokens = 0;
  for (const sToken of saleTokens) {
    const sStem = stemToken(sToken);
    if (itemTokens.includes(sToken) || itemStems.includes(sStem)) {
      matchedTokens++;
    } else if (
      isTruncated &&
      itemTokens.some((it) => it.startsWith(sToken) || sToken.startsWith(it))
    ) {
      matchedTokens += 0.8;
    } else if (
      sToken.length >= 4 &&
      itemTokens.some((it) => it.includes(sToken) || sToken.includes(it))
    ) {
      matchedTokens += 0.6;
    }
  }

  if (saleTokens.length > 0) {
    const tokenOverlapRatio = matchedTokens / saleTokens.length;
    const tokenScore = Math.round(tokenOverlapRatio * 20);
    score += tokenScore;
    if (tokenScore >= 6) {
      reasons.push(`Description Verified (${Math.round(tokenOverlapRatio * 100)}% word match)`);
    }
  }

  if (hasExactPriceMatch && matchedTokens > 0) {
    score += 5;
  }

  if (item.status === 'Active') {
    const availQty = remainingStock !== undefined ? remainingStock : item.quantity || 1;
    if (availQty > 0) {
      score += 8;
      reasons.push(`Active Stock (${availQty} available)`);
    }
    if (
      normTargetBooth &&
      normItemBooth &&
      !areBoothsExplicitlyDifferent(normTargetBooth, normItemBooth, options)
    ) {
      score += 7;
      reasons.push(`In Booth #${normItemBooth}`);
    }
  } else if (item.status === 'Sold') {
    score -= 15;
  }

  return {
    score: Math.min(100, Math.max(0, score)),
    reasons,
  };
}

export function matchSalesToInventory(
  salesRows: SalesLedgerRow[],
  inventoryItems: PalletItem[],
  aliasMap?: Record<string, string>,
  targetBoothNumber?: string,
  options?: { allowLegacy713Alias?: boolean }
): SalesMatchItem[] {
  const normTargetBooth = normalizeBoothNumber(targetBoothNumber);

  const inventoryQtyMap = new Map<string, number>();
  inventoryItems.forEach((item) => {
    inventoryQtyMap.set(item.id, item.status === 'Active' ? item.quantity || 1 : 0);
  });

  const matchItems: SalesMatchItem[] = [];

  for (const sale of salesRows) {
    if (!sale.isItemSale) {
      continue;
    }

    const candidates: SalesMatchCandidate[] = [];

    for (const item of inventoryItems) {
      const remainingStock = inventoryQtyMap.get(item.id) ?? 0;
      const { score, reasons } = calculateMatchScore(
        sale,
        item,
        aliasMap,
        remainingStock,
        normTargetBooth,
        options
      );
      if (score >= 30) {
        let matchLevel: 'high' | 'medium' | 'low' = 'low';
        if (score >= 80) matchLevel = 'high';
        else if (score >= 50) matchLevel = 'medium';

        candidates.push({
          item,
          confidence: score,
          matchLevel,
          reasons,
        });
      }
    }

    candidates.sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      const aActive = a.item.status === 'Active' ? 1 : 0;
      const bActive = b.item.status === 'Active' ? 1 : 0;
      if (bActive !== aActive) return bActive - aActive;
      if (sale.unitPrice > 0) {
        const aDiff = Math.abs((a.item.resaleValue || 0) - sale.unitPrice);
        const bDiff = Math.abs((b.item.resaleValue || 0) - sale.unitPrice);
        if (Math.abs(aDiff - bDiff) > 0.01) return aDiff - bDiff;
      }
      if (normTargetBooth) {
        const aInBooth = !areBoothsExplicitlyDifferent(
          normTargetBooth,
          a.item.boothNumber,
          options
        )
          ? 1
          : 0;
        const bInBooth = !areBoothsExplicitlyDifferent(
          normTargetBooth,
          b.item.boothNumber,
          options
        )
          ? 1
          : 0;
        if (bInBooth !== aInBooth) return bInBooth - aInBooth;
      }
      return 0;
    });

    const bestCandidate = candidates[0] || null;
    const secondCandidate = candidates[1] || null;
    const isAmbiguousPriceTie = Boolean(
      bestCandidate &&
        secondCandidate &&
        Math.abs(bestCandidate.confidence - secondCandidate.confidence) <= 2 &&
        bestCandidate.confidence < 96
    );

    let matchedItem: PalletItem | null = null;
    let confidence = 0;
    let matchLevel: 'high' | 'medium' | 'low' | 'none' = 'none';
    let matchReason = 'No matching inventory item found';

    if (bestCandidate && bestCandidate.confidence >= 50) {
      matchedItem = bestCandidate.item;
      confidence = bestCandidate.confidence;
      matchLevel = isAmbiguousPriceTie ? 'medium' : bestCandidate.matchLevel;
      matchReason = isAmbiguousPriceTie
        ? `${bestCandidate.reasons.join(', ')} • Multiple items share this price — verify description`
        : bestCandidate.reasons.join(', ');
    } else if (bestCandidate) {
      matchedItem = bestCandidate.item;
      confidence = bestCandidate.confidence;
      matchLevel = 'low';
      matchReason = `Low confidence match (${bestCandidate.reasons.join(', ')})`;
    }

    const shouldAutoConfirm = Boolean(matchedItem && confidence >= 60 && !isAmbiguousPriceTie);
    if (shouldAutoConfirm && matchedItem) {
      const prevRemaining = inventoryQtyMap.get(matchedItem.id) ?? 0;
      inventoryQtyMap.set(matchedItem.id, Math.max(0, prevRemaining - Math.max(1, sale.qty)));
    }

    matchItems.push({
      id: sale.id,
      saleRow: sale,
      matchedItem,
      candidates: candidates.slice(0, 5),
      confidence,
      matchLevel,
      matchReason,
      userDecision: shouldAutoConfirm ? 'confirm' : 'ignore',
      saveAsAlias: Boolean(matchedItem && confidence < 95),
    });
  }

  return matchItems;
}

/**
 * Computes the 5-part Sales Discrepancy Report:
 * (a) unmatched Item Sale rows
 * (b) ambiguous price ties
 * (c) over-sold quantity shortfalls (sale.qty > active stock at target booth)
 * (d) unit price variance (|sale.unitPrice - item.resaleValue| > 0.01)
 * (e) statement payout math variance (expectedPayout vs CSV TOTAL / balance-transfer implied payout)
 */
export function computeSalesDiscrepancies(params: {
  matchItems: SalesMatchItem[];
  inventoryItems: PalletItem[];
  parsedLedger: Pick<
    ParsedSalesLedgerResult,
    'totalNetPayout' | 'csvTotalRowNet' | 'balanceTransferNet' | 'hasTotalRow'
  >;
  targetBoothNumber?: string;
}): DiscrepancyReport {
  const { matchItems, inventoryItems, parsedLedger, targetBoothNumber } = params;
  const unmatchedRows: DiscrepancyUnmatchedRow[] = [];
  const ambiguousPriceTies: DiscrepancyAmbiguousTie[] = [];
  const oversoldShortfalls: DiscrepancyQtyShortfall[] = [];
  const unitPriceVariances: DiscrepancyUnitPriceVariance[] = [];

  const remainingActiveQty = new Map<string, number>();
  for (const it of inventoryItems) {
    remainingActiveQty.set(
      it.id,
      it.status === 'Active' ? Math.max(1, Number(it.quantity) || 1) : 0
    );
  }
  const itemById = new Map(inventoryItems.map((it) => [it.id, it]));

  for (const m of matchItems) {
    const resolvedItem = m.overrideItemId
      ? itemById.get(m.overrideItemId) || m.matchedItem
      : m.matchedItem;

    // (a) Unmatched Item Sale rows
    if (!resolvedItem || m.userDecision === 'ignore') {
      unmatchedRows.push({
        rowId: m.id,
        rawDate: m.saleRow.rawDate,
        description: m.saleRow.description,
        qty: m.saleRow.qty,
        unitPrice: m.saleRow.unitPrice,
        transactionAmount: m.saleRow.transactionAmount,
        reason: resolvedItem ? 'Marked ignored by user or needs review' : m.matchReason,
      });
    }

    // (b) Ambiguous price ties
    if (
      m.candidates.length >= 2 &&
      Math.abs(m.candidates[0].confidence - m.candidates[1].confidence) <= 2 &&
      m.candidates[0].confidence < 96
    ) {
      const top = m.candidates[0].confidence;
      const tied = m.candidates.filter((c) => Math.abs(c.confidence - top) <= 2);
      ambiguousPriceTies.push({
        rowId: m.id,
        description: m.saleRow.description,
        unitPrice: m.saleRow.unitPrice,
        candidateIds: tied.map((c) => c.item.id),
        candidateNames: tied.map((c) => c.item.name),
        topConfidence: top,
      });
    }

    if (resolvedItem && m.userDecision === 'confirm') {
      const requestedQty = Math.max(1, Number(m.saleRow.qty) || 1);
      const avail = remainingActiveQty.get(resolvedItem.id) ?? 0;

      // (c) Over-sold quantity shortfalls
      if (requestedQty > avail) {
        oversoldShortfalls.push({
          rowId: m.id,
          description: m.saleRow.description,
          requestedQty,
          availableActiveQty: avail,
          shortfallQty: requestedQty - avail,
          targetItemId: resolvedItem.id,
          targetItemName: resolvedItem.name,
          boothNumber: resolvedItem.boothNumber || targetBoothNumber,
        });
      }
      remainingActiveQty.set(resolvedItem.id, Math.max(0, avail - requestedQty));

      // (d) Unit price variance (> $0.01)
      const catalogPrice = Number(resolvedItem.resaleValue) || 0;
      if (catalogPrice > 0 && Math.abs(m.saleRow.unitPrice - catalogPrice) > 0.01) {
        unitPriceVariances.push({
          rowId: m.id,
          description: m.saleRow.description,
          saleUnitPrice: m.saleRow.unitPrice,
          catalogAskingPrice: catalogPrice,
          variance: Math.round((m.saleRow.unitPrice - catalogPrice) * 100) / 100,
          targetItemId: resolvedItem.id,
          targetItemName: resolvedItem.name,
        });
      }
    }
  }

  // (e) Statement payout math variance
  const csvImpliedOperatingPayout =
    parsedLedger.csvTotalRowNet !== null
      ? Math.round((parsedLedger.csvTotalRowNet - parsedLedger.balanceTransferNet) * 100) / 100
      : null;

  const payoutDiff =
    csvImpliedOperatingPayout !== null
      ? Math.round((parsedLedger.totalNetPayout - csvImpliedOperatingPayout) * 100) / 100
      : 0;

  const hasSignificantPayoutVariance =
    csvImpliedOperatingPayout !== null && Math.abs(payoutDiff) > 0.1;

  const totalIssueCount =
    unmatchedRows.length +
    ambiguousPriceTies.length +
    oversoldShortfalls.length +
    unitPriceVariances.length +
    (hasSignificantPayoutVariance ? 1 : 0);

  return {
    unmatchedRows,
    ambiguousPriceTies,
    oversoldShortfalls,
    unitPriceVariances,
    statementPayoutVariance: {
      expectedPayout: parsedLedger.totalNetPayout,
      csvTotalRowNet: parsedLedger.csvTotalRowNet,
      balanceTransferNet: parsedLedger.balanceTransferNet,
      csvImpliedOperatingPayout,
      variance: payoutDiff,
      hasTotalRow: parsedLedger.hasTotalRow,
    },
    totalIssueCount,
  };
}

/**
 * Builds a complete `SalesReconciliationBatch` including parsed totals, matches,
 * booth detection, and the 5-part `DiscrepancyReport`.
 */
export function buildSalesReconciliationBatch(params: {
  csvText: string;
  fileName: string;
  inventoryItems: PalletItem[];
  aliasMap?: Record<string, string>;
  targetBoothNumber?: string;
  stores?: StoreLocation[];
  allowLegacy713Alias?: boolean;
}): SalesReconciliationBatch {
  const {
    csvText,
    fileName,
    inventoryItems,
    aliasMap,
    targetBoothNumber,
    stores = DEFAULT_STORE_LOCATIONS,
    allowLegacy713Alias = true,
  } = params;

  const parsed = parseSalesLedgerCSV(csvText, fileName);
  const disambig = detectLedgerBoothWithDisambiguation(csvText, fileName, stores);
  const resolvedBooth = normalizeBoothNumber(targetBoothNumber) || disambig.resolvedBooth;

  const matchItems = matchSalesToInventory(
    parsed.rows,
    inventoryItems,
    aliasMap,
    resolvedBooth,
    { allowLegacy713Alias }
  );

  const discrepancies = computeSalesDiscrepancies({
    matchItems,
    inventoryItems,
    parsedLedger: parsed,
    targetBoothNumber: resolvedBooth,
  });

  const matchedCount = matchItems.filter(
    (m) => m.userDecision === 'confirm' && m.matchedItem !== null
  ).length;
  const highConfidenceCount = matchItems.filter(
    (m) => m.matchLevel === 'high'
  ).length;

  return {
    fileName,
    fileDate: parsed.rows[0]?.rawDate,
    statementMonth: parsed.statementMonth,
    detectedBooth: resolvedBooth || undefined,
    rows: parsed.rows,
    matchItems,
    totalGrossSales: parsed.totalGrossSales,
    totalCcFees: parsed.totalCcFees,
    totalConsFees: parsed.totalConsFees,
    totalCommFees: parsed.totalCommFees,
    totalRentExpenses: parsed.totalRentExpenses,
    totalOtherExpenses: parsed.totalOtherExpenses,
    vipFee: parsed.vipFee,
    totalNetPayout: parsed.totalNetPayout,
    itemSalesCount: parsed.itemSalesCount,
    matchedCount,
    highConfidenceCount,
    discrepancies,
  };
}

/**
 * Applies confirmed sales matches to inventory items, cleanly splitting partial quantities
 * and ALWAYS populating `dateSold` on every Sold transition.
 */
export function applyConfirmedSalesMatches(params: {
  inventoryItems: PalletItem[];
  matchItems: SalesMatchItem[];
  batchName: string;
  targetBoothNumber?: string;
  nowIso?: string;
}): {
  updatedItems: PalletItem[];
  newItems: PalletItem[];
  soldUnitsCommitted: number;
} {
  const { inventoryItems, matchItems, batchName, targetBoothNumber, nowIso } = params;
  const commitIso = nowIso || new Date().toISOString();
  const working = new Map<string, PalletItem>(inventoryItems.map((it) => [it.id, { ...it }]));
  const newItems: PalletItem[] = [];
  let soldUnitsCommitted = 0;

  for (const m of matchItems) {
    if (m.userDecision !== 'confirm') continue;
    const targetId = m.overrideItemId || m.matchedItem?.id;
    if (!targetId) continue;

    const current = working.get(targetId);
    if (!current || current.status !== 'Active') continue;

    const saleDateIso = parseSaleDateToIso(m.saleRow.rawDate);
    const saleQty = Math.max(1, Number(m.saleRow.qty) || 1);
    const currentQty = Math.max(1, Number(current.quantity) || 1);
    const soldQty = Math.min(saleQty, currentQty);
    const baseSku = getBaseSku(current.sku);
    const rootId = current.rootId || getItemRootId(current) || current.id;
    const resolvedBooth =
      normalizeBoothNumber(current.boothNumber) || normalizeBoothNumber(targetBoothNumber);

    soldUnitsCommitted += soldQty;

    if (currentQty <= soldQty) {
      const updated = ensureSoldDate(
        {
          ...current,
          rootId,
          status: 'Sold',
          sku: `${baseSku}-SOLD`,
          soldPrice: m.saleRow.unitPrice,
          dateUpdated: commitIso,
          ...(resolvedBooth ? { boothNumber: resolvedBooth } : {}),
          auditNotes: `${current.auditNotes ? `${current.auditNotes} | ` : ''}Sold via ${batchName} (${m.saleRow.rawDate}) @ $${m.saleRow.unitPrice.toFixed(2)}`,
        },
        saleDateIso
      );
      working.set(current.id, updated);
    } else {
      working.set(current.id, {
        ...current,
        quantity: currentQty - soldQty,
        dateUpdated: commitIso,
      });

      const soldSplit = ensureSoldDate(
        {
          ...current,
          id: `${rootId}-sold-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          rootId,
          sku: `${baseSku}-SOLD`,
          quantity: soldQty,
          status: 'Sold',
          soldPrice: m.saleRow.unitPrice,
          dateUpdated: commitIso,
          ...(resolvedBooth ? { boothNumber: resolvedBooth } : {}),
          auditNotes: `Sold ${soldQty} unit(s) via ${batchName} (${m.saleRow.rawDate}) @ $${m.saleRow.unitPrice.toFixed(2)}`,
        },
        saleDateIso
      );
      newItems.push(soldSplit);
    }
  }

  return {
    updatedItems: Array.from(working.values()),
    newItems,
    soldUnitsCommitted,
  };
}

// ============================================================================
// Learned Aliases & Row Fingerprints (Storage-Safe in Browser & Node)
// ============================================================================

const ALIAS_STORAGE_KEY = 'neon_pallets_sales_aliases_v1';
const RECONCILED_ROWS_STORAGE_KEY = 'neon_pallets_reconciled_sale_rows_v1';

export function loadSavedSalesAliases(): Record<string, string> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ALIAS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function saveSalesAlias(rawDescription: string, itemId: string): void {
  if (!rawDescription || !itemId || typeof localStorage === 'undefined') return;
  try {
    const existing = loadSavedSalesAliases();
    const cleanKey = normalizeCsvTextEncoding(rawDescription).trim().toLowerCase();
    existing[cleanKey] = itemId;
    localStorage.setItem(ALIAS_STORAGE_KEY, JSON.stringify(existing));
  } catch {
    // ignore storage errors
  }
}

export function buildSaleRowFingerprint(row: SalesLedgerRow, boothNumber?: string): string {
  const boothGroup = getBoothAliasGroup(boothNumber);
  const datePart = String(row.rawDate || '').trim().toLowerCase();
  const descPart = normalizeCsvTextEncoding(String(row.description || ''))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const pricePart = Number(row.unitPrice || 0).toFixed(2);
  const qtyPart = String(Math.max(1, Number(row.qty) || 1));
  return `${boothGroup}|${datePart}|${descPart}|${pricePart}|${qtyPart}`;
}

export function loadReconciledRowFingerprints(): Record<string, number> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(RECONCILED_ROWS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function recordReconciledRowFingerprints(
  rows: SalesLedgerRow[],
  boothNumber?: string,
  existingMap?: Record<string, number>
): Record<string, number> {
  const existing = existingMap ? { ...existingMap } : loadReconciledRowFingerprints();
  if (!rows || rows.length === 0) return existing;

  for (const row of rows) {
    const fp = buildSaleRowFingerprint(row, boothNumber);
    existing[fp] = (existing[fp] || 0) + 1;
  }

  const keys = Object.keys(existing);
  const bounded: Record<string, number> = {};
  const sliceStart = Math.max(0, keys.length - 5000);
  for (let i = sliceStart; i < keys.length; i++) {
    bounded[keys[i]] = existing[keys[i]];
  }

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(RECONCILED_ROWS_STORAGE_KEY, JSON.stringify(bounded));
    } catch {
      // ignore storage errors
    }
  }
  return bounded;
}

export type ReconcileCommitMode = 'full' | 'inventory_only' | 'totals_only';

/**
 * Resolves the `SalesExpenseEntry` to save (or skip) based on the chosen reconciliation commit mode:
 * - `'full'`: Creates a fresh ledger entry with financial totals and matched counts.
 * - `'inventory_only'`: Preserves existing financial figures untouched (updates `matchedCount`,
 *   `itemSalesCount`, and appended `notes` in-place when `existingEntry` exists; returns `undefined`
 *   when no existing entry is matched so zero financial entry is added).
 * - `'totals_only'`: Updates financial totals without deducting inventory (reuses `existingEntry.id`
 *   when present so totals are updated in-place instead of creating a duplicate entry).
 */
export function buildLedgerEntryForCommitMode(params: {
  mode: ReconcileCommitMode;
  candidateEntry: SalesExpenseEntry;
  existingEntry?: SalesExpenseEntry;
  confirmedCount: number;
  receiptLines: string[];
}): SalesExpenseEntry | undefined {
  const { mode, candidateEntry, existingEntry, confirmedCount, receiptLines } = params;

  if (mode === 'inventory_only') {
    if (!existingEntry) return undefined;
    const prevNotes = String(existingEntry.notes || '').trim();
    const addedNotes = receiptLines.join('\n').trim();
    const mergedNotes = [
      prevNotes,
      addedNotes
        ? `--- Reconciled Sold Items (+${confirmedCount} row${confirmedCount === 1 ? '' : 's'}) ---\n${addedNotes}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      ...existingEntry,
      sourceType: 'csv_reconciliation',
      itemSalesCount: Math.max(
        Number(existingEntry.itemSalesCount) || 0,
        Number(candidateEntry.itemSalesCount) || 0
      ),
      matchedCount: (Number(existingEntry.matchedCount) || 0) + confirmedCount,
      notes: mergedNotes,
    };
  }

  if (mode === 'totals_only' && existingEntry) {
    return {
      ...candidateEntry,
      id: existingEntry.id,
      matchedCount: Number(existingEntry.matchedCount) || 0,
      notes: candidateEntry.notes || existingEntry.notes,
    };
  }

  return candidateEntry;
}
