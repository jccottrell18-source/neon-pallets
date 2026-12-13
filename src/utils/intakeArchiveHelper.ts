import {
  getIntakeArchiveById,
  getIntakeArchives,
  saveIntakeArchive,
} from '../db/indexedDb';
import type {
  IntakeArchiveFull,
  IntakeArchiveMeta,
  IntakeArchiveRow,
  Pallet,
  PalletItem,
} from '../types';
import { escapeCsvCell } from './reportExporter';

const LOCAL_INTAKE_ARCHIVE_KEY = 'neon_pallets_intake_archives_v1';
const MAX_LOCAL_INTAKE_ARCHIVES = 40;

export function buildIntakeHardCopyCsv(
  meta: IntakeArchiveMeta,
  rows: IntakeArchiveRow[]
): string {
  const headerBlock: Array<Array<string | number>> = [
    ['AI INTAKE & TOOL SCAN HARD-COPY RECORD', meta.batchTitle],
    ['Archive ID', meta.id],
    ['Date & Time Saved', meta.createdAt],
    ['Intake Source / Method', meta.sourceMethod],
    ['Target Pallet(s)', meta.palletNames || 'Unassigned'],
    ['Store / Booth #', meta.boothNumber ? `Booth #${meta.boothNumber}` : 'Unassigned Backstock'],
    ['Line Items', meta.lineCount],
    [
      'Total Units (Active / Damaged)',
      `${meta.totalUnits} (${meta.activeUnits} Active / ${meta.damagedUnits} Damaged)`,
    ],
    ['Total Retail MSRP ($)', meta.totalMsrp.toFixed(2)],
    ['Total Allocated Cost Basis ($)', meta.totalCostBasis.toFixed(2)],
    ['Total Asking Resale ($)', meta.totalResaleValue.toFixed(2)],
    [],
    [
      'Intake Date',
      'Pallet',
      'Booth #',
      'SKU',
      'Product / Tool Name',
      'Category',
      'Condition',
      'Qty',
      'Unit MSRP ($)',
      'Extended MSRP ($)',
      'Unit Cost Basis ($)',
      'Extended Cost ($)',
      'Asking Resale ($)',
      'Extended Resale ($)',
      'Est. Margin ($)',
      'Photo Saved',
      'Description',
      'Notes / Tag Tips',
    ],
    ...rows.map((r) => {
      const qty = Math.max(1, Number(r.quantity) || 1);
      const extMsrp = qty * (Number(r.msrp) || 0);
      const extCost = qty * (Number(r.costBasis) || 0);
      const extResale = qty * (Number(r.resaleValue) || 0);
      return [
        meta.createdAt.split('T')[0],
        r.palletName || meta.palletNames || '',
        r.boothNumber ? `Booth #${r.boothNumber}` : '',
        r.sku || '',
        r.name || '',
        r.status || 'Active',
        r.condition || 'New',
        qty,
        (Number(r.msrp) || 0).toFixed(2),
        extMsrp.toFixed(2),
        (Number(r.costBasis) || 0).toFixed(2),
        extCost.toFixed(2),
        (Number(r.resaleValue) || 0).toFixed(2),
        extResale.toFixed(2),
        (extResale - extCost).toFixed(2),
        r.hasPhoto ? 'Yes' : 'No',
        r.description || '',
        r.notes || '',
      ];
    }),
  ];

  return headerBlock.map((line) => line.map(escapeCsvCell).join(',')).join('\n');
}

export async function exportIntakeToExcelWorkbook(
  meta: IntakeArchiveMeta,
  rows: IntakeArchiveRow[],
  opts?: { download?: boolean }
): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const dateShort = (meta.createdAt || new Date().toISOString()).split('T')[0];

  const itemSheetData: Array<Record<string, string | number>> = rows.map((r, idx) => {
    const qty = Math.max(1, Number(r.quantity) || 1);
    const unitMsrp = Math.round((Number(r.msrp) || 0) * 100) / 100;
    const unitCost = Math.round((Number(r.costBasis) || 0) * 100) / 100;
    const unitResale = Math.round((Number(r.resaleValue) || 0) * 100) / 100;
    const extMsrp = Math.round(qty * unitMsrp * 100) / 100;
    const extCost = Math.round(qty * unitCost * 100) / 100;
    const extResale = Math.round(qty * unitResale * 100) / 100;
    const estMargin = Math.round((extResale - extCost) * 100) / 100;

    return {
      'Line #': idx + 1,
      'Intake Date': dateShort,
      Pallet: r.palletName || meta.palletNames || 'Staged',
      'Booth #': r.boothNumber ? `Booth #${r.boothNumber}` : 'Unassigned',
      SKU: r.sku || '',
      'Item / Tool Name': r.name || '',
      Category: r.status || 'Active',
      Condition: r.condition || 'New',
      Qty: qty,
      'Unit MSRP ($)': unitMsrp,
      'Total MSRP ($)': extMsrp,
      'Unit Cost Basis ($)': unitCost,
      'Total Cost Basis ($)': extCost,
      'Asking Resale ($)': unitResale,
      'Total Resale ($)': extResale,
      'Est. Gross Margin ($)': estMargin,
      'Photo Attached': r.hasPhoto ? 'Yes' : 'No',
      Description: r.description || '',
      'Notes / Tips': r.notes || '',
    };
  });

  itemSheetData.push({
    'Line #': '',
    'Intake Date': '',
    Pallet: '',
    'Booth #': '',
    SKU: '',
    'Item / Tool Name': 'TOTALS',
    Category: `${meta.activeUnits} Active / ${meta.damagedUnits} Damaged`,
    Condition: '',
    Qty: meta.totalUnits,
    'Unit MSRP ($)': '',
    'Total MSRP ($)': Math.round(meta.totalMsrp * 100) / 100,
    'Unit Cost Basis ($)': '',
    'Total Cost Basis ($)': Math.round(meta.totalCostBasis * 100) / 100,
    'Asking Resale ($)': '',
    'Total Resale ($)': Math.round(meta.totalResaleValue * 100) / 100,
    'Est. Gross Margin ($)': Math.round((meta.totalResaleValue - meta.totalCostBasis) * 100) / 100,
    'Photo Attached': '',
    Description: '',
    'Notes / Tips': '',
  });

  const wsItems = XLSX.utils.json_to_sheet(itemSheetData);
  wsItems['!cols'] = [
    { wch: 7 },
    { wch: 12 },
    { wch: 20 },
    { wch: 13 },
    { wch: 16 },
    { wch: 38 },
    { wch: 11 },
    { wch: 11 },
    { wch: 6 },
    { wch: 13 },
    { wch: 14 },
    { wch: 16 },
    { wch: 16 },
    { wch: 15 },
    { wch: 15 },
    { wch: 18 },
    { wch: 13 },
    { wch: 34 },
    { wch: 28 },
  ];

  const summarySheetData = [
    { Field: 'Batch Title', Value: meta.batchTitle },
    { Field: 'Archive ID', Value: meta.id },
    { Field: 'Saved Timestamp', Value: meta.createdAt },
    { Field: 'Intake Method', Value: meta.sourceMethod },
    { Field: 'Target Pallet(s)', Value: meta.palletNames || 'Unassigned' },
    {
      Field: 'Store / Booth #',
      Value: meta.boothNumber ? `Booth #${meta.boothNumber}` : 'Unassigned Backstock',
    },
    { Field: 'Total Line Items', Value: meta.lineCount },
    { Field: 'Total Physical Units', Value: meta.totalUnits },
    { Field: 'Active Sellable Units', Value: meta.activeUnits },
    { Field: 'Damaged Baseline Units', Value: meta.damagedUnits },
    { Field: 'Total Retail MSRP ($)', Value: Math.round(meta.totalMsrp * 100) / 100 },
    { Field: 'Total Cost Basis ($)', Value: Math.round(meta.totalCostBasis * 100) / 100 },
    { Field: 'Total Asking Resale ($)', Value: Math.round(meta.totalResaleValue * 100) / 100 },
    {
      Field: 'Projected Gross Margin ($)',
      Value: Math.round((meta.totalResaleValue - meta.totalCostBasis) * 100) / 100,
    },
  ];

  const wsSummary = XLSX.utils.json_to_sheet(summarySheetData);
  wsSummary['!cols'] = [{ wch: 28 }, { wch: 48 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsItems, 'Intake Items');
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Batch Summary');

  const safeSlug = (meta.batchTitle || 'intake_hardcopy')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 52);

  const outArray = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const bytes = new Uint8Array(outArray);

  if (opts?.download !== false && typeof document !== 'undefined') {
    XLSX.writeFile(wb, `${dateShort}_${safeSlug}.xlsx`);
  }

  return bytes;
}

function loadLocalIntakeArchives(): IntakeArchiveFull[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LOCAL_INTAKE_ARCHIVE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalIntakeArchive(record: IntakeArchiveFull): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const existing = loadLocalIntakeArchives().filter((a) => a.id !== record.id);
    const updated = [record, ...existing].slice(0, MAX_LOCAL_INTAKE_ARCHIVES);
    localStorage.setItem(LOCAL_INTAKE_ARCHIVE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore localStorage quota failures
  }
}

export function buildArchiveFromCreatedItems(params: {
  batchTitle: string;
  sourceMethod: string;
  items: PalletItem[];
  pallets: Pallet[];
  boothNumber?: string;
}): IntakeArchiveFull {
  const createdAt = new Date().toISOString();
  const id = `iarch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const palletNameMap = new Map(params.pallets.map((p) => [p.id, p.name]));
  const distinctPallets = new Set<string>();

  let totalUnits = 0;
  let activeUnits = 0;
  let damagedUnits = 0;
  let totalMsrp = 0;
  let totalCostBasis = 0;
  let totalResaleValue = 0;

  const rows: IntakeArchiveRow[] = params.items.map((item) => {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const msrp = Number(item.msrp) || 0;
    const cost = Number(item.costBasis) || 0;
    const resale = Number(item.resaleValue) || 0;
    const pName = palletNameMap.get(item.palletId) || item.palletId || 'Pallet';
    distinctPallets.add(pName);

    totalUnits += qty;
    if (item.status === 'Damaged') damagedUnits += qty;
    else activeUnits += qty;

    totalMsrp += qty * msrp;
    totalCostBasis += qty * cost;
    totalResaleValue += qty * resale;

    return {
      sku: item.sku || '',
      name: item.name || 'Cataloged Item',
      status: item.status || 'Active',
      condition: item.condition || (item.status === 'Damaged' ? 'Damaged' : 'New'),
      quantity: qty,
      msrp,
      resaleValue: resale,
      costBasis: cost,
      palletName: pName,
      boothNumber: item.boothNumber || params.boothNumber || '',
      description: item.description || '',
      notes: item.fleaMarketNotes || '',
      hasPhoto: Boolean(item.imageUrl && item.imageUrl.trim()),
    };
  });

  const meta: IntakeArchiveMeta = {
    id,
    batchTitle: params.batchTitle.slice(0, 160),
    createdAt,
    sourceMethod: params.sourceMethod,
    palletNames: Array.from(distinctPallets).join(', '),
    boothNumber: params.boothNumber || rows.find((r) => r.boothNumber)?.boothNumber || '',
    lineCount: rows.length,
    totalUnits,
    activeUnits,
    damagedUnits,
    totalMsrp: Math.round(totalMsrp * 100) / 100,
    totalCostBasis: Math.round(totalCostBasis * 100) / 100,
    totalResaleValue: Math.round(totalResaleValue * 100) / 100,
  };

  const csvContent = buildIntakeHardCopyCsv(meta, rows);
  return {
    ...meta,
    rows,
    csvContent,
  };
}

export async function archiveIntakeHardCopy(
  record: IntakeArchiveFull,
  factory?: IDBFactory
): Promise<IntakeArchiveMeta> {
  saveLocalIntakeArchive(record);
  try {
    await saveIntakeArchive(record, factory);
  } catch {
    // Fallback already saved in localStorage
  }

  const { rows: _rows, csvContent: _csv, ...meta } = record;
  return meta;
}

export async function fetchIntakeArchiveList(
  factory?: IDBFactory
): Promise<IntakeArchiveMeta[]> {
  const byId = new Map<string, IntakeArchiveMeta>();

  for (const loc of loadLocalIntakeArchives()) {
    const { rows: _r, csvContent: _c, ...meta } = loc;
    byId.set(loc.id, meta);
  }

  try {
    const stored = await getIntakeArchives(factory);
    for (const rec of stored) {
      const { rows: _r, csvContent: _c, ...meta } = rec;
      byId.set(rec.id, meta);
    }
  } catch {
    // Ignore IndexedDB error if unavailable
  }

  return Array.from(byId.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function loadFullIntakeArchive(
  archiveId: string,
  factory?: IDBFactory
): Promise<IntakeArchiveFull | null> {
  try {
    const fromDb = await getIntakeArchiveById(archiveId, factory);
    if (fromDb) return fromDb;
  } catch {
    // Fall back to localStorage
  }

  return loadLocalIntakeArchives().find((a) => a.id === archiveId) || null;
}

export async function downloadArchivedIntakeExcel(
  archiveId: string,
  factory?: IDBFactory
): Promise<boolean> {
  const full = await loadFullIntakeArchive(archiveId, factory);
  if (!full || !Array.isArray(full.rows)) return false;
  await exportIntakeToExcelWorkbook(full, full.rows);
  return true;
}

export async function downloadArchivedIntakeCsv(
  archiveId: string,
  factory?: IDBFactory
): Promise<boolean> {
  const full = await loadFullIntakeArchive(archiveId, factory);
  if (!full) return false;
  const csv = full.csvContent || buildIntakeHardCopyCsv(full, full.rows || []);
  const dateShort = (full.createdAt || new Date().toISOString()).split('T')[0];
  const safeSlug = (full.batchTitle || 'intake_hardcopy')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 52);

  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${dateShort}_${safeSlug}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
  return true;
}

export interface StagedIntakeExportItem {
  sku?: string;
  name?: string;
  status?: string;
  condition?: string;
  quantity?: number;
  msrp?: number;
  resaleValue?: number;
  customCostBasis?: number;
  targetPalletId?: string;
  palletName?: string;
  palletCost?: number;
  description?: string;
  fleaMarketNotes?: string;
  imageUrl?: string;
}

export async function exportStagedItemsToExcel(
  stagedItems: StagedIntakeExportItem[],
  pallets: Pallet[],
  defaultPalletId: string,
  boothNumber: string,
  opts?: { download?: boolean }
): Promise<Uint8Array | null> {
  if (!stagedItems || stagedItems.length === 0) return null;
  const palletMap = new Map(pallets.map((p) => [p.id, p]));
  const defaultPallet = defaultPalletId ? palletMap.get(defaultPalletId) : undefined;

  let totalUnits = 0;
  let activeUnits = 0;
  let damagedUnits = 0;
  let totalMsrp = 0;
  let totalCostBasis = 0;
  let totalResaleValue = 0;

  const totalStagedMsrp = stagedItems.reduce(
    (sum, it) => sum + (Number(it.msrp) || 0) * Math.max(1, Number(it.quantity) || 1),
    0
  );

  const rows: IntakeArchiveRow[] = stagedItems.map((it, idx) => {
    const qty = Math.max(1, Number(it.quantity) || 1);
    const msrp = Number(it.msrp) || 0;
    const resale = Number(it.resaleValue) || 0;
    const assignedPallet = it.targetPalletId ? palletMap.get(it.targetPalletId) : defaultPallet;
    const pName = it.palletName || assignedPallet?.name || 'Staged Intake';
    const pCost = Number(it.palletCost) || assignedPallet?.purchaseCost || 0;

    let unitCost = 0;
    if (it.customCostBasis !== undefined && Number(it.customCostBasis) > 0) {
      unitCost = Number(it.customCostBasis);
    } else if (pCost > 0 && totalStagedMsrp > 0) {
      unitCost = Math.round((msrp / totalStagedMsrp) * pCost * 100) / 100;
    }

    const status = it.status === 'Damaged' ? 'Damaged' : 'Active';
    totalUnits += qty;
    if (status === 'Damaged') damagedUnits += qty;
    else activeUnits += qty;
    totalMsrp += qty * msrp;
    totalCostBasis += qty * unitCost;
    totalResaleValue += qty * resale;

    return {
      sku: it.sku || `STAGED-${String(idx + 1).padStart(3, '0')}`,
      name: it.name || 'Staged Item',
      status,
      condition: status === 'Damaged' ? 'Damaged' : it.condition || 'New',
      quantity: qty,
      msrp,
      resaleValue: resale,
      costBasis: unitCost,
      palletName: pName,
      boothNumber: boothNumber || assignedPallet?.boothNumber || '',
      description: it.description || '',
      notes: it.fleaMarketNotes || '',
      hasPhoto: Boolean(it.imageUrl && String(it.imageUrl).trim()),
    };
  });

  const meta: IntakeArchiveMeta = {
    id: `staged-${Date.now()}`,
    batchTitle: `Staged_AI_Intake_${rows.length}_Items`,
    createdAt: new Date().toISOString(),
    sourceMethod: 'Staged AI / Tool Scan Preview',
    palletNames: defaultPallet?.name || 'Staged Queue',
    boothNumber,
    lineCount: rows.length,
    totalUnits,
    activeUnits,
    damagedUnits,
    totalMsrp,
    totalCostBasis,
    totalResaleValue,
  };

  return exportIntakeToExcelWorkbook(meta, rows, opts);
}
