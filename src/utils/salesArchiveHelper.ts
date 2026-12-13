import {
  getSalesArchiveById,
  getSalesArchives,
  saveSalesArchive,
} from '../db/indexedDb';
import type {
  SalesArchiveFull,
  SalesArchiveMeta,
  SalesExpenseEntry,
} from '../types';
import { escapeCsvCell } from './reportExporter';

const LOCAL_SALES_ARCHIVE_KEY = 'neon_pallets_sales_archives_v1';
const MAX_LOCAL_SALES_ARCHIVES = 25;

export function buildReconciliationReceiptCsv(
  entry: {
    batchName: string;
    dateReconciled: string;
    sourceType: string;
    totalGrossSales: number;
    totalCcFees: number;
    totalConsFees: number;
    totalCommFees: number;
    totalRentExpenses: number;
    vipFee?: number;
    totalOtherExpenses: number;
    totalNetPayout: number;
    matchedCount: number;
    badgeLabel?: string;
  },
  itemRows: Array<{
    date?: string;
    sku?: string;
    itemName: string;
    csvDescription?: string;
    qty: number;
    unitPrice: number;
    grossAmount: number;
    netAmount: number;
    channelOrNote?: string;
  }>
): string {
  const summaryLines: Array<Array<string | number>> = [
    ['SALES RECONCILIATION HARD-COPY RECEIPT', entry.batchName],
    ['Date Recorded', entry.dateReconciled],
    [
      'Record Type',
      entry.badgeLabel ||
        (entry.batchName.toLowerCase().startsWith('cash sale')
          ? 'Direct Cash Sale'
          : entry.sourceType),
    ],
    ['Items Matched / Sold', entry.matchedCount],
    ['Gross Sales ($)', entry.totalGrossSales.toFixed(2)],
    ['CC Fees ($)', (-Math.abs(entry.totalCcFees)).toFixed(2)],
    ['Consignment Fees ($)', (-Math.abs(entry.totalConsFees)).toFixed(2)],
    ['Commission Fees ($)', (-Math.abs(entry.totalCommFees)).toFixed(2)],
    ['Booth Rent Included ($)', (-Math.abs(entry.totalRentExpenses)).toFixed(2)],
    ['VIP Fee ($)', (-Math.abs(entry.vipFee || 0)).toFixed(2)],
    ['Other Booth Fees ($)', (-Math.abs(entry.totalOtherExpenses || 0)).toFixed(2)],
    ['Net Payout ($)', entry.totalNetPayout.toFixed(2)],
    [],
    [
      'Sale Date',
      'SKU',
      'Inventory Item',
      'Register / Channel Description',
      'Qty',
      'Unit Price ($)',
      'Gross Sale ($)',
      'Net After Item Fees ($)',
      'Notes',
    ],
    ...itemRows.map((r) => [
      r.date || entry.dateReconciled.split('T')[0],
      r.sku || '',
      r.itemName,
      r.csvDescription || r.itemName,
      r.qty,
      r.unitPrice.toFixed(2),
      r.grossAmount.toFixed(2),
      r.netAmount.toFixed(2),
      r.channelOrNote || '',
    ]),
  ];

  return summaryLines.map((row) => row.map(escapeCsvCell).join(',')).join('\n');
}

function loadLocalSalesArchives(): SalesArchiveFull[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LOCAL_SALES_ARCHIVE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalSalesArchive(record: SalesArchiveFull): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const existing = loadLocalSalesArchives().filter(
      (a) => a.ledgerEntryId !== record.ledgerEntryId && a.id !== record.id
    );
    const updated = [record, ...existing].slice(0, MAX_LOCAL_SALES_ARCHIVES);
    localStorage.setItem(LOCAL_SALES_ARCHIVE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore localStorage quota issues
  }
}

export async function archiveSalesReconciliationHardCopy(
  params: {
    ledgerEntry: SalesExpenseEntry;
    rawCsv?: string;
    receiptCsv: string;
    receiptLines: string[];
  },
  factory?: IDBFactory
): Promise<SalesArchiveFull> {
  const { ledgerEntry, rawCsv, receiptCsv, receiptLines } = params;
  const archiveRecord: SalesArchiveFull = {
    id: `sarch-${ledgerEntry.id}`,
    ledgerEntryId: ledgerEntry.id,
    batchName: ledgerEntry.batchName,
    dateReconciled: ledgerEntry.dateReconciled,
    sourceType: ledgerEntry.sourceType,
    hasRawCsv: Boolean(rawCsv && rawCsv.trim()),
    hasReceiptCsv: Boolean(receiptCsv && receiptCsv.trim()),
    matchedCount: ledgerEntry.matchedCount || 0,
    totalGrossSales: ledgerEntry.totalGrossSales || 0,
    totalNetPayout: ledgerEntry.totalNetPayout || 0,
    rawCsv: rawCsv || undefined,
    receiptCsv,
    receiptLines,
  };

  saveLocalSalesArchive(archiveRecord);
  try {
    await saveSalesArchive(archiveRecord, factory);
  } catch {
    // Local storage fallback already written
  }

  return archiveRecord;
}

export async function fetchSalesArchiveIndex(
  factory?: IDBFactory
): Promise<Record<string, SalesArchiveMeta>> {
  const index: Record<string, SalesArchiveMeta> = {};

  for (const loc of loadLocalSalesArchives()) {
    index[loc.ledgerEntryId] = {
      id: loc.id,
      ledgerEntryId: loc.ledgerEntryId,
      batchName: loc.batchName,
      dateReconciled: loc.dateReconciled,
      sourceType: loc.sourceType,
      hasRawCsv: Boolean(loc.rawCsv),
      hasReceiptCsv: Boolean(loc.receiptCsv),
      matchedCount: loc.matchedCount,
      totalGrossSales: loc.totalGrossSales,
      totalNetPayout: loc.totalNetPayout,
    };
  }

  try {
    const dbArchives = await getSalesArchives(factory);
    for (const item of dbArchives) {
      if (item.ledgerEntryId) {
        index[item.ledgerEntryId] = {
          id: item.id,
          ledgerEntryId: item.ledgerEntryId,
          batchName: item.batchName,
          dateReconciled: item.dateReconciled,
          sourceType: item.sourceType,
          hasRawCsv: Boolean(item.rawCsv),
          hasReceiptCsv: Boolean(item.receiptCsv),
          matchedCount: item.matchedCount,
          totalGrossSales: item.totalGrossSales,
          totalNetPayout: item.totalNetPayout,
        };
      }
    }
  } catch {
    // Ignore IndexedDB unavailability
  }

  return index;
}

export async function loadFullSalesArchive(
  ledgerEntryId: string,
  factory?: IDBFactory
): Promise<SalesArchiveFull | null> {
  try {
    const byId = await getSalesArchiveById(`sarch-${ledgerEntryId}`, factory);
    if (byId) return byId;
    const all = await getSalesArchives(factory);
    const match = all.find((a) => a.ledgerEntryId === ledgerEntryId);
    if (match) return match;
  } catch {
    // Fall back to localStorage
  }

  return loadLocalSalesArchives().find((a) => a.ledgerEntryId === ledgerEntryId) || null;
}

export async function downloadArchivedSalesFile(
  entry: SalesExpenseEntry,
  mode: 'receipt' | 'raw_csv',
  fallbackItemLines: string[] = [],
  factory?: IDBFactory
): Promise<{ ok: boolean; csvText: string }> {
  let fullArchive = await loadFullSalesArchive(entry.id, factory);
  if (!fullArchive) {
    fullArchive =
      loadLocalSalesArchives().find(
        (a) => a.ledgerEntryId === entry.id || a.batchName === entry.batchName
      ) || null;
  }

  let csvText = '';
  const safeBaseName = (entry.batchName || 'sales-record')
    .replace(/\.csv$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 60);

  if (mode === 'raw_csv') {
    if (!fullArchive?.rawCsv) return { ok: false, csvText: '' };
    csvText = fullArchive.rawCsv;
  } else if (fullArchive?.receiptCsv) {
    csvText = fullArchive.receiptCsv;
  } else {
    const lines =
      fallbackItemLines.length > 0
        ? fallbackItemLines
        : (entry.notes || '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
    const headerBlock: Array<Array<string | number>> = [
      ['SALES & EXPENSE LEDGER RECEIPT', entry.batchName],
      ['Date Recorded', entry.dateReconciled],
      ['Gross Sales ($)', (Number(entry.totalGrossSales) || 0).toFixed(2)],
      ['CC Fees ($)', (-(Number(entry.totalCcFees) || 0)).toFixed(2)],
      ['Consignment Fees ($)', (-(Number(entry.totalConsFees) || 0)).toFixed(2)],
      ['Commission Fees ($)', (-(Number(entry.totalCommFees) || 0)).toFixed(2)],
      ['Booth Rent ($)', (-(Number(entry.totalRentExpenses) || 0)).toFixed(2)],
      ['VIP Fee ($)', (-(Number(entry.vipFee) || 0)).toFixed(2)],
      ['Other Expenses ($)', (-(Number(entry.totalOtherExpenses) || 0)).toFixed(2)],
      ['Net Payout ($)', (Number(entry.totalNetPayout) || 0).toFixed(2)],
      [],
      ['Line #', 'Itemized Receipt / Notes'],
      ...lines.map((line, i) => [i + 1, line]),
    ];
    csvText = headerBlock.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
  }

  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download =
      mode === 'raw_csv'
        ? `${safeBaseName}_original.csv`
        : `${safeBaseName}_hardcopy_receipt.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return { ok: true, csvText };
}
