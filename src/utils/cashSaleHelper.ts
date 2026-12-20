import {
  ensureSoldDate,
  getBaseSku,
  getItemRootId,
  type PalletItem,
  type SalesExpenseEntry,
} from '../types';
import { normalizeBoothNumber } from './storeDirectory';

export const INDIANA_SALES_TAX_RATE = 0.07;

export interface DirectCashSaleInput {
  item: PalletItem;
  quantity: number;
  unitCollectedPrice: number;
  /** When true, backs out sales tax (default Indiana 7%) so Schedule C Gross Receipts excludes sales tax collected. */
  includesSalesTax?: boolean;
  salesTaxRate?: number;
  channel: string;
  saleDate: string; // YYYY-MM-DD
  notes?: string;
  nowIso?: string;
}

export interface DirectCashSalePlan {
  soldQty: number;
  remainingActiveQty: number;
  totalCollected: number;
  salesTaxCollected: number;
  grossRevenueExTax: number;
  unitGrossExTax: number;
  totalCogs: number;
  estNetProfit: number;
  updatedItems: PalletItem[];
  newItems: PalletItem[];
  ledgerEntry: SalesExpenseEntry;
  receiptLine: string;
}

function roundCents(n: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

/**
 * Computes exact inventory updates (full status flip or partial-quantity split) and matching
 * $0-fee Cash Sale SalesExpenseEntry so Sold Items and Tax Hub Statements stay 100% in sync.
 */
export function buildDirectCashSalePlan(input: DirectCashSaleInput): DirectCashSalePlan {
  const { item, channel, saleDate, notes = '' } = input;
  const nowIso = input.nowIso || new Date().toISOString();
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test((saleDate || '').trim())
    ? saleDate.trim()
    : nowIso.slice(0, 10);
  const saleIso = `${safeDate}T12:00:00.000Z`;

  const currentQty = Math.max(1, Math.round(Number(item.quantity) || 1));
  const soldQty = Math.min(currentQty, Math.max(1, Math.round(Number(input.quantity) || 1)));
  const remainingActiveQty = Math.max(0, currentQty - soldQty);

  const unitCollected = Math.max(0, roundCents(Number(input.unitCollectedPrice) || 0));
  const totalCollected = roundCents(unitCollected * soldQty);
  const taxRate =
    input.salesTaxRate !== undefined && Number.isFinite(input.salesTaxRate) && input.salesTaxRate >= 0
      ? input.salesTaxRate
      : INDIANA_SALES_TAX_RATE;

  const grossRevenueExTax = input.includesSalesTax
    ? roundCents(totalCollected / (1 + taxRate))
    : totalCollected;
  const salesTaxCollected = roundCents(totalCollected - grossRevenueExTax);
  const unitGrossExTax = roundCents(grossRevenueExTax / soldQty);

  const unitCost = Math.max(0, roundCents(Number(item.costBasis) || 0));
  const totalCogs = roundCents(unitCost * soldQty);
  const estNetProfit = roundCents(grossRevenueExTax - totalCogs);

  const baseSku = getBaseSku(item.sku);
  const rootId = item.rootId || getItemRootId(item) || item.id;
  const cleanBooth = normalizeBoothNumber(item.boothNumber);
  const cleanChannel = channel.trim() || 'Direct Cash';
  const cleanNotes = notes.trim();

  const taxNoteSuffix = input.includesSalesTax
    ? ` (collected $${totalCollected.toFixed(2)} incl. $${salesTaxCollected.toFixed(2)} ${(taxRate * 100).toFixed(0)}% tax)`
    : '';
  const auditTrail = `${cleanChannel} sale (${soldQty} unit${soldQty === 1 ? '' : 's'}) on ${safeDate} @ $${unitGrossExTax.toFixed(2)}${taxNoteSuffix}${cleanNotes ? ` — ${cleanNotes}` : ''}`;

  const updatedItems: PalletItem[] = [];
  const newItems: PalletItem[] = [];

  if (remainingActiveQty === 0) {
    updatedItems.push(
      ensureSoldDate(
        {
          ...item,
          rootId,
          status: 'Sold',
          sku: `${baseSku}-SOLD`,
          soldPrice: unitGrossExTax,
          dateUpdated: nowIso,
          auditNotes: item.auditNotes ? `${item.auditNotes} | ${auditTrail}` : auditTrail,
        },
        saleIso
      )
    );
  } else {
    updatedItems.push({
      ...item,
      quantity: remainingActiveQty,
      dateUpdated: nowIso,
    });
    newItems.push(
      ensureSoldDate(
        {
          ...item,
          id: `${rootId}-sold-${Date.now().toString(36)}`,
          rootId,
          sku: `${baseSku}-SOLD`,
          quantity: soldQty,
          status: 'Sold',
          soldPrice: unitGrossExTax,
          dateUpdated: nowIso,
          auditNotes: auditTrail,
        },
        saleIso
      )
    );
  }

  const receiptLine = `${soldQty}x [${baseSku}] ${item.name} — $${grossRevenueExTax.toFixed(2)} (${cleanChannel}, $0 fees${taxNoteSuffix})`;
  const ledgerEntry: SalesExpenseEntry = {
    id: `cash-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    batchName: `Cash Sale: ${item.name}`,
    dateReconciled: saleIso,
    sourceType: 'csv_reconciliation',
    ...(cleanBooth ? { boothNumber: cleanBooth } : {}),
    statementMonth: safeDate.slice(0, 7),
    totalGrossSales: grossRevenueExTax,
    totalCcFees: 0,
    totalConsFees: 0,
    totalCommFees: 0,
    totalRentExpenses: 0,
    vipFee: 0,
    suppliesExpense: 0,
    totalOtherExpenses: 0,
    totalNetPayout: grossRevenueExTax,
    itemSalesCount: soldQty,
    matchedCount: 1,
    notes: [receiptLine, cleanNotes].filter(Boolean).join('\n'),
  };

  return {
    soldQty,
    remainingActiveQty,
    totalCollected,
    salesTaxCollected,
    grossRevenueExTax,
    unitGrossExTax,
    totalCogs,
    estNetProfit,
    updatedItems,
    newItems,
    ledgerEntry,
    receiptLine,
  };
}
