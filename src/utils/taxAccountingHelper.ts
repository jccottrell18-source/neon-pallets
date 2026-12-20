import type { MileageLogEntry, Pallet, PalletItem, SalesExpenseEntry } from '../types';
import { getPalletLandedCost, isItemUnsalvageableForCogs } from './costCalculator';
import { escapeCsvCell } from './reportExporter';

export const DEFAULT_IRS_MILEAGE_RATE = 0.7;

export const IRS_MILEAGE_RATES_BY_YEAR: Record<number, number> = {
  2024: 0.67,
  2025: 0.7,
  2026: 0.725,
};

export function getIrsMileageRate(year?: number | string | null): number {
  if (year !== undefined && year !== null && year !== '') {
    const match = String(year).match(/^(\d{4})/);
    const parsedYear = match ? Number(match[1]) : Number(year);
    if (Number.isFinite(parsedYear) && IRS_MILEAGE_RATES_BY_YEAR[parsedYear] !== undefined) {
      return IRS_MILEAGE_RATES_BY_YEAR[parsedYear];
    }
  }
  return DEFAULT_IRS_MILEAGE_RATE;
}

export type SalesLedgerEntryKind = 'vendor_statement' | 'cash_sale' | 'standalone_opex';

/**
 * Classifies a `SalesExpenseEntry` into:
 * - `'standalone_opex'`: Standalone operating expense / supply purchase ($0 gross revenue or `manual_expense`).
 * - `'cash_sale'`: Direct $0-fee cash / Marketplace sale batch or cash sales report.
 * - `'vendor_statement'`: Monthly vendor consignment statement (e.g. Trader Buck's with CC/consignment/rent/VIP).
 */
export function classifySalesLedgerEntry(entry: SalesExpenseEntry): SalesLedgerEntryKind {
  const gross = Math.max(0, Number(entry.totalGrossSales) || 0);
  const cc = Math.max(0, Number(entry.totalCcFees) || 0);
  const cons = Math.max(0, Number(entry.totalConsFees) || 0);
  const comm = Math.max(0, Number(entry.totalCommFees) || 0);
  const rent = Math.max(0, Number(entry.totalRentExpenses) || 0);
  const vip = Math.max(0, Number(entry.vipFee) || 0);
  const supplies = Math.max(0, Number(entry.suppliesExpense) || 0);
  const other = Math.max(0, Number(entry.totalOtherExpenses) || 0);
  const hasAnyExpense = cc + cons + comm + rent + vip + supplies + other > 0;

  if (entry.sourceType === 'manual_expense' || (gross === 0 && hasAnyExpense)) {
    return 'standalone_opex';
  }

  const hasVendorFeesOrRent = cc > 0 || cons > 0 || rent > 0 || vip > 0;
  if (!hasVendorFeesOrRent) {
    const labelText = `${entry.batchName || ''} ${entry.statementFileName || ''}`;
    if (
      String(entry.id || '').startsWith('stmt-cash-') ||
      /\bcash\s*sale/i.test(labelText) ||
      /\bdirect\s*cash/i.test(labelText)
    ) {
      return 'cash_sale';
    }
  }

  return 'vendor_statement';
}

export function getStandaloneOpExTotal(entry: SalesExpenseEntry): number {
  return Number(
    (
      Math.max(0, Number(entry.suppliesExpense) || 0) +
      Math.max(0, Number(entry.totalRentExpenses) || 0) +
      Math.max(0, Number(entry.vipFee) || 0) +
      Math.max(0, Number(entry.totalCommFees) || 0) +
      Math.max(0, Number(entry.totalCcFees) || 0) +
      Math.max(0, Number(entry.totalConsFees) || 0) +
      Math.max(0, Number(entry.totalOtherExpenses) || 0)
    ).toFixed(2)
  );
}

export interface ScheduleCSummary {
  itemizedGrossSales: number;
  statementGrossSales: number;
  grossReceiptsLine1: number;
  revenueBasisUsed: 'itemized' | 'statements';

  totalLotLandedPurchases: number;
  soldItemsLandedCogs: number;
  endingActiveInventoryCost: number;
  stolenShrinkageCost: number;
  unsalvageableUnitsCount: number;
  grossProfit: number;

  line9CarTruckMileage: number;
  totalDeductibleMiles: number;
  line10CommissionsAndFees: number;
  line20bRentAndLease: number;
  line22Supplies: number;
  line27aOtherExpenses: number;
  totalOperatingExpenses: number;

  trueNetProfit: number;
  taxReservePct: number;
  estimatedTaxSetAside: number;
}

export function computeScheduleCSummary(params: {
  pallets: Pallet[];
  items: PalletItem[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs: MileageLogEntry[];
  taxReservePct?: number;
  revenueBasis?: 'auto' | 'itemized' | 'statements';
  taxYear?: string;
}): ScheduleCSummary {
  const {
    pallets: rawPallets,
    items: rawItems,
    salesLedger: rawSalesLedger,
    mileageLogs: rawMileageLogs,
    taxReservePct = 28,
    revenueBasis = 'auto',
    taxYear = 'All',
  } = params;

  const matchesYear = (dateStr?: string | null) => {
    if (!taxYear || taxYear === 'All') return true;
    const m = String(dateStr || '').match(/^(\d{4})/);
    return m ? m[1] === taxYear : false;
  };

  const pallets =
    taxYear === 'All' ? rawPallets : rawPallets.filter((p) => matchesYear(p.datePurchased));

  const items =
    taxYear === 'All'
      ? rawItems
      : rawItems.filter((it) =>
          matchesYear(
            it.status === 'Sold' || it.status === 'Installed'
              ? it.dateSold || it.dateUpdated || it.dateAdded
              : it.dateUpdated || it.dateAdded
          )
        );

  const salesLedger =
    taxYear === 'All'
      ? rawSalesLedger
      : rawSalesLedger.filter((e) => matchesYear(e.statementMonth || e.dateReconciled));

  const mileageLogs =
    taxYear === 'All' ? rawMileageLogs : rawMileageLogs.filter((m) => matchesYear(m.date));

  const soldItems = items.filter((it) => it.status === 'Sold' || it.status === 'Installed');
  const itemizedGrossSales = soldItems.reduce((sum, item) => {
    const unitPrice =
      item.soldPrice !== null && item.soldPrice !== undefined && item.soldPrice >= 0
        ? Number(item.soldPrice)
        : Number(item.resaleValue) || 0;
    const qty = Math.max(1, Number(item.quantity) || 1);
    return sum + unitPrice * qty;
  }, 0);

  const statementGrossSales = salesLedger.reduce(
    (sum, entry) => sum + Math.max(0, Number(entry.totalGrossSales) || 0),
    0
  );

  let revenueBasisUsed: 'itemized' | 'statements';
  if (revenueBasis === 'itemized') {
    revenueBasisUsed = 'itemized';
  } else if (revenueBasis === 'statements') {
    revenueBasisUsed = 'statements';
  } else {
    revenueBasisUsed = statementGrossSales > 0 ? 'statements' : 'itemized';
  }

  const grossReceiptsLine1 =
    revenueBasisUsed === 'statements' ? statementGrossSales : itemizedGrossSales;

  const totalLotLandedPurchases = pallets.reduce((sum, p) => sum + getPalletLandedCost(p), 0);

  const soldItemsLandedCogs = soldItems.reduce((sum, item) => {
    const qty = Math.max(1, Number(item.quantity) || 1);
    return sum + (Number(item.costBasis) || 0) * qty;
  }, 0);

  const endingActiveInventoryCost = items
    .filter((it) => it.status === 'Active')
    .reduce((sum, item) => {
      const qty = Math.max(1, Number(item.quantity) || 1);
      return sum + (Number(item.costBasis) || 0) * qty;
    }, 0);

  const stolenShrinkageCost = items
    .filter((it) => it.status === 'Stolen' || it.status === 'Lost')
    .reduce((sum, item) => {
      const qty = Math.max(1, Number(item.quantity) || 1);
      return sum + (Number(item.costBasis) || 0) * qty;
    }, 0);

  const unsalvageableUnitsCount = items
    .filter((it) => isItemUnsalvageableForCogs(it))
    .reduce((sum, item) => sum + Math.max(1, Number(item.quantity) || 1), 0);

  const grossProfit = grossReceiptsLine1 - soldItemsLandedCogs;

  const totalDeductibleMiles = mileageLogs.reduce(
    (sum, m) => sum + Math.max(0, Number(m.roundTripMiles) || 0),
    0
  );

  const line9CarTruckMileage = mileageLogs.reduce((sum, m) => {
    const explicit = Number(m.deductionAmount);
    if (Number.isFinite(explicit) && explicit >= 0) return sum + explicit;
    return (
      sum +
      Math.max(0, Number(m.roundTripMiles) || 0) *
        (Number(m.irsRate) || getIrsMileageRate(m.date))
    );
  }, 0);

  let line10CommissionsAndFees = 0;
  let line20bRentAndLease = 0;
  let line22Supplies = 0;
  let line27aOtherExpenses = 0;

  for (const entry of salesLedger) {
    const cc = Math.max(0, Number(entry.totalCcFees) || 0);
    const cons = Math.max(0, Number(entry.totalConsFees) || 0);
    const comm = Math.max(0, Number(entry.totalCommFees) || 0);
    const rent = Math.max(0, Number(entry.totalRentExpenses) || 0);
    const vip = Math.max(0, Number(entry.vipFee) || 0);
    const supplies = Math.max(0, Number(entry.suppliesExpense) || 0);
    const other = Math.max(0, Number(entry.totalOtherExpenses) || 0);

    line10CommissionsAndFees += cc + cons + comm;
    line20bRentAndLease += rent + vip;
    line22Supplies += supplies;

    if (other > 0) {
      if (entry.opExCategory === 'supplies') {
        line22Supplies += other;
      } else if (entry.opExCategory === 'rent_lease') {
        line20bRentAndLease += other;
      } else if (entry.opExCategory === 'commissions_fees') {
        line10CommissionsAndFees += other;
      } else {
        line27aOtherExpenses += other;
      }
    }
  }

  const totalOperatingExpenses =
    line9CarTruckMileage +
    line10CommissionsAndFees +
    line20bRentAndLease +
    line22Supplies +
    line27aOtherExpenses;

  const trueNetProfit = grossReceiptsLine1 - soldItemsLandedCogs - totalOperatingExpenses;
  const clampedReserve = Math.min(50, Math.max(0, Number(taxReservePct) || 0));
  const estimatedTaxSetAside =
    trueNetProfit > 0 ? Number(((trueNetProfit * clampedReserve) / 100).toFixed(2)) : 0;

  return {
    itemizedGrossSales: Math.round(itemizedGrossSales * 100) / 100,
    statementGrossSales: Math.round(statementGrossSales * 100) / 100,
    grossReceiptsLine1: Math.round(grossReceiptsLine1 * 100) / 100,
    revenueBasisUsed,
    totalLotLandedPurchases: Math.round(totalLotLandedPurchases * 100) / 100,
    soldItemsLandedCogs: Math.round(soldItemsLandedCogs * 100) / 100,
    endingActiveInventoryCost: Math.round(endingActiveInventoryCost * 100) / 100,
    stolenShrinkageCost: Math.round(stolenShrinkageCost * 100) / 100,
    unsalvageableUnitsCount,
    grossProfit: Math.round(grossProfit * 100) / 100,
    line9CarTruckMileage: Math.round(line9CarTruckMileage * 100) / 100,
    totalDeductibleMiles: Math.round(totalDeductibleMiles * 10) / 10,
    line10CommissionsAndFees: Math.round(line10CommissionsAndFees * 100) / 100,
    line20bRentAndLease: Math.round(line20bRentAndLease * 100) / 100,
    line22Supplies: Math.round(line22Supplies * 100) / 100,
    line27aOtherExpenses: Math.round(line27aOtherExpenses * 100) / 100,
    totalOperatingExpenses: Math.round(totalOperatingExpenses * 100) / 100,
    trueNetProfit: Math.round(trueNetProfit * 100) / 100,
    taxReservePct: clampedReserve,
    estimatedTaxSetAside,
  };
}

export function buildScheduleCCsvString(params: {
  summary: ScheduleCSummary;
  pallets: Pallet[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs: MileageLogEntry[];
  businessName?: string;
}): string {
  const { summary, pallets, salesLedger, mileageLogs, businessName = 'Neon Pallets' } = params;
  const today = new Date().toISOString().split('T')[0];

  const rows: Array<Array<string | number>> = [
    [`${businessName} - Wholesale Schedule C Tax Summary`, `Generated ${today}`],
    [],
    ['Schedule C Section', 'IRS Line / Bucket', 'Amount (USD)', 'Notes'],
    [
      'Part I - Income',
      'Line 1: Gross Receipts / Sales',
      summary.grossReceiptsLine1.toFixed(2),
      `Basis: ${summary.revenueBasisUsed === 'statements' ? 'Monthly Vendor Statements' : 'Itemized Sold Inventory'}`,
    ],
    [
      'Part III - COGS',
      'Total Lot Landed Purchases (Merch + Premium + Freight)',
      summary.totalLotLandedPurchases.toFixed(2),
      `${pallets.length} wholesale lot(s)`,
    ],
    [
      'Part III - COGS',
      'Cost of Goods Sold (Sold Items Landed Cost)',
      summary.soldItemsLandedCogs.toFixed(2),
      'Allocated by Relative MSRP ($0 unsalvageable weight)',
    ],
    [
      'Part III - COGS',
      'Ending Active Inventory Landed Cost',
      summary.endingActiveInventoryCost.toFixed(2),
      'Remaining unsold active stock',
    ],
    [
      'Part I - Gross Profit',
      'Line 7: Gross Profit',
      summary.grossProfit.toFixed(2),
      'Gross Receipts minus Sold Items COGS',
    ],
    [
      'Part II - OpEx',
      'Line 9: Car & Truck Expenses (Standard Mileage)',
      summary.line9CarTruckMileage.toFixed(2),
      `${summary.totalDeductibleMiles.toFixed(1)} deductible business miles`,
    ],
    [
      'Part II - OpEx',
      'Line 10: Commissions & Fees (CC + Consignment)',
      summary.line10CommissionsAndFees.toFixed(2),
      'Trader Bucks / merchant card & consignment fees',
    ],
    [
      'Part II - OpEx',
      'Line 20b: Rent or Lease (Booth Rent + VIP Fee)',
      summary.line20bRentAndLease.toFixed(2),
      'Monthly booth rent & VIP lease fees',
    ],
    [
      'Part II - OpEx',
      'Line 22: Supplies',
      summary.line22Supplies.toFixed(2),
      'Thermal labels, totes, tape, booth supplies',
    ],
    [
      'Part II - OpEx',
      'Line 27a: Other Operating Expenses',
      summary.line27aOtherExpenses.toFixed(2),
      'Other operating expenses',
    ],
    [
      'Part II - Total OpEx',
      'Total Operating Expenses',
      summary.totalOperatingExpenses.toFixed(2),
      'Strictly separated from COGS',
    ],
    [
      'Net Profit',
      'Line 31: True Net Profit',
      summary.trueNetProfit.toFixed(2),
      'Gross Receipts - Sold COGS - Total OpEx',
    ],
    [
      'Tax Reserve',
      `Estimated Tax Set-Aside (${summary.taxReservePct}%)`,
      summary.estimatedTaxSetAside.toFixed(2),
      'Suggested transfer to tax savings account',
    ],
    [],
    ['=== LOT / PALLET LANDED COST REGISTER (PART III COGS) ==='],
    [
      'Lot Name',
      'Date Purchased',
      'Supplier',
      'Merchandise Price',
      'Buyers Premium',
      'Inbound Freight',
      'Other Fees',
      'Total Landed Cost',
      'Attached Documents',
    ],
    ...pallets.map((p) => {
      const merch = p.merchandisePrice ?? p.purchaseCost ?? 0;
      const prem = p.buyersPremium ?? 0;
      const freight = p.inboundFreight ?? 0;
      const other = p.otherLandedFees ?? 0;
      const total = getPalletLandedCost(p);
      const docs = (p.invoiceDocuments || []).map((d) => d.name).join(' | ');
      return [
        p.name,
        p.datePurchased || '',
        p.supplier || '',
        merch.toFixed(2),
        prem.toFixed(2),
        freight.toFixed(2),
        other.toFixed(2),
        total.toFixed(2),
        docs,
      ];
    }),
    [],
    ['=== SALES STATEMENTS & OPERATING EXPENSES LEDGER (PART I & PART II) ==='],
    [
      'Date',
      'Entry / Statement',
      'Type',
      'Booth #',
      'Gross Sales',
      'CC Fees',
      'Consignment / Comm',
      'Booth Rent',
      'VIP Fee',
      'Supplies',
      'Other OpEx',
      'Net Payout',
      'Attachment',
    ],
    ...salesLedger.map((e) => [
      e.dateReconciled ? e.dateReconciled.split('T')[0] : '',
      e.batchName,
      e.sourceType,
      e.boothNumber || '',
      (e.totalGrossSales || 0).toFixed(2),
      (e.totalCcFees || 0).toFixed(2),
      ((e.totalConsFees || 0) + (e.totalCommFees || 0)).toFixed(2),
      (e.totalRentExpenses || 0).toFixed(2),
      (e.vipFee || 0).toFixed(2),
      (e.suppliesExpense || 0).toFixed(2),
      (e.totalOtherExpenses || 0).toFixed(2),
      (e.totalNetPayout || 0).toFixed(2),
      e.statementFileName || '',
    ]),
    [],
    ['=== MILEAGE / VEHICLE LOG (SCHEDULE C LINE 9 - EXCLUDED FROM COGS) ==='],
    [
      'Date',
      'Origin',
      'Destination',
      'Purpose',
      'Linked Lot (Audit Ref)',
      'Round-Trip Miles',
      'IRS Rate ($/mi)',
      'Deduction ($)',
      'Notes',
    ],
    ...mileageLogs.map((m) => [
      m.date,
      m.origin,
      m.destination,
      m.purpose,
      m.palletNames && m.palletNames.length > 0 ? m.palletNames.join(', ') : m.palletName || '',
      (Number(m.roundTripMiles) || 0).toFixed(1),
      (Number(m.irsRate) || getIrsMileageRate(m.date)).toFixed(3),
      (Number(m.deductionAmount) || 0).toFixed(2),
      m.notes || '',
    ]),
  ];

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

export function buildWaveTransactionsCsvString(params: {
  pallets: Pallet[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs: MileageLogEntry[];
}): string {
  const { pallets, salesLedger, mileageLogs } = params;
  const today = new Date().toISOString().split('T')[0];

  const rows: Array<Array<string | number>> = [
    ['Date', 'Description', 'Amount', 'Account / Category', 'Schedule C Line', 'Reference'],
  ];

  for (const p of pallets) {
    const landed = getPalletLandedCost(p);
    if (landed > 0) {
      rows.push([
        p.datePurchased || today,
        `Inventory Lot Purchase - ${p.name} (${p.supplier || 'Wholesale'})`,
        (-landed).toFixed(2),
        'Inventory / Purchases (COGS)',
        'Part III - COGS',
        p.id,
      ]);
    }
  }

  for (const e of salesLedger) {
    const d = e.dateReconciled ? e.dateReconciled.split('T')[0] : today;
    if ((e.totalGrossSales || 0) > 0) {
      rows.push([
        d,
        `${e.batchName} - Gross Sales`,
        Number(e.totalGrossSales).toFixed(2),
        'Sales Revenue',
        'Part I - Line 1',
        e.boothNumber || '',
      ]);
    }
    const otherRaw = Math.max(0, Number(e.totalOtherExpenses) || 0);
    const fees =
      Math.max(0, Number(e.totalCcFees) || 0) +
      Math.max(0, Number(e.totalConsFees) || 0) +
      Math.max(0, Number(e.totalCommFees) || 0) +
      (e.opExCategory === 'commissions_fees' ? otherRaw : 0);
    if (fees > 0) {
      rows.push([
        d,
        `${e.batchName} - Merchant & Consignment Fees`,
        (-fees).toFixed(2),
        'Merchant & Marketplace Fees',
        'Part II - Line 10',
        e.boothNumber || '',
      ]);
    }
    const rent =
      Math.max(0, Number(e.totalRentExpenses) || 0) +
      Math.max(0, Number(e.vipFee) || 0) +
      (e.opExCategory === 'rent_lease' ? otherRaw : 0);
    if (rent > 0) {
      rows.push([
        d,
        `${e.batchName} - Booth Rent & VIP Fee`,
        (-rent).toFixed(2),
        'Booth Rent & Lease',
        'Part II - Line 20b',
        e.boothNumber || '',
      ]);
    }
    const supplies =
      Math.max(0, Number(e.suppliesExpense) || 0) +
      (e.opExCategory === 'supplies' ? otherRaw : 0);
    if (supplies > 0) {
      rows.push([
        d,
        `${e.batchName} - Supplies`,
        (-supplies).toFixed(2),
        'Operating Supplies',
        'Part II - Line 22',
        e.boothNumber || '',
      ]);
    }
    const other =
      e.opExCategory === 'supplies' ||
      e.opExCategory === 'rent_lease' ||
      e.opExCategory === 'commissions_fees'
        ? 0
        : otherRaw;
    if (other > 0) {
      rows.push([
        d,
        `${e.batchName} - Other Operating Expense`,
        (-other).toFixed(2),
        'Other Operating Expenses',
        'Part II - Line 27a',
        e.boothNumber || '',
      ]);
    }
  }

  for (const m of mileageLogs) {
    if ((Number(m.deductionAmount) || 0) > 0) {
      rows.push([
        m.date,
        `Business Mileage: ${m.origin} to ${m.destination} (${m.roundTripMiles} mi @ $${m.irsRate}/mi)`,
        (-Number(m.deductionAmount)).toFixed(2),
        'Vehicle / Standard Mileage Deduction',
        'Part II - Line 9',
        (m.palletNames && m.palletNames.length > 0 ? m.palletNames.join(', ') : m.palletName) ||
          m.purpose,
      ]);
    }
  }

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

function triggerCsvDownload(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportScheduleCToCSV(params: {
  summary: ScheduleCSummary;
  pallets: Pallet[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs: MileageLogEntry[];
  businessName?: string;
}): void {
  const today = new Date().toISOString().split('T')[0];
  const csv = buildScheduleCCsvString(params);
  triggerCsvDownload(`neon_pallets_schedule_c_${today}.csv`, csv);
}

export function exportWaveTransactionsCSV(params: {
  pallets: Pallet[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs: MileageLogEntry[];
}): void {
  const today = new Date().toISOString().split('T')[0];
  const csv = buildWaveTransactionsCsvString(params);
  triggerCsvDownload(`neon_pallets_wave_accounting_${today}.csv`, csv);
}
