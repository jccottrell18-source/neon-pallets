import type { Pallet, PalletDocument } from '../types';

export type ReceiptGroupingMode = 'combine_invoice' | 'split_by_lot';

export interface ReceiptLotDraft {
  lotNumber: string;
  title: string;
  description?: string;
  quantity: number;
  hammerPrice: number;
  buyersPremium?: number;
  inboundFreight?: number;
  tax?: number;
  otherFees?: number;
}

export interface ParsedReceiptData {
  supplier: string;
  auctionTitle?: string;
  invoiceNumber?: string;
  purchaseDate: string; // YYYY-MM-DD
  pageCount?: number;
  merchandiseSubtotal: number;
  buyersPremiumTotal: number;
  inboundFreightTotal: number;
  taxTotal: number;
  otherFeesTotal: number;
  settlementTotal: number;
  lots: ReceiptLotDraft[];
}

export interface PlannedPalletFromReceipt {
  tempId: string;
  lotNumbers: string[];
  name: string;
  supplier: string;
  datePurchased: string;
  merchandisePrice: number;
  buyersPremium: number;
  inboundFreight: number;
  otherLandedFees: number;
  purchaseCost: number;
  notes?: string;
}

function roundCents(n: number): number {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

/**
 * Normalizes receipt date strings ("11/5/2026", "2026-11-05", "Nov 5, 2026")
 * into ISO YYYY-MM-DD, falling back to today's date if unparseable.
 */
export function normalizeReceiptDateToIso(raw?: string, fallbackIso?: string): string {
  const clean = String(raw || '').trim();
  const fallback = fallbackIso || new Date().toISOString().slice(0, 10);
  if (!clean) return fallback;

  const isoMatch = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const usMatch = clean.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (usMatch) {
    const month = Number(usMatch[1]);
    const day = Number(usMatch[2]);
    let year = Number(usMatch[3]);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  const parsed = Date.parse(clean);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return fallback;
}

/**
 * Allocates `totalAmount` across `weights` to the exact cent so the returned
 * array always sums to `roundCents(totalAmount)`.
 * Falls back to equal shares if all weights are zero.
 */
export function allocateAmountProRataCents(totalAmount: number, weights: number[]): number[] {
  const count = weights.length;
  if (count === 0) return [];
  const totalCents = Math.max(0, Math.round((Number(totalAmount) || 0) * 100));
  if (totalCents === 0) return weights.map(() => 0);
  if (count === 1) return [totalCents / 100];

  const safeWeights = weights.map((w) => Math.max(0, Number(w) || 0));
  const weightSum = safeWeights.reduce((s, w) => s + w, 0);
  const effectiveWeights = weightSum > 0 ? safeWeights : weights.map(() => 1);
  const effectiveSum = weightSum > 0 ? weightSum : count;

  const rawShares = effectiveWeights.map((w) => (totalCents * w) / effectiveSum);
  const floorCents = rawShares.map((s) => Math.floor(s));
  let remainder = totalCents - floorCents.reduce((s, c) => s + c, 0);

  // Largest-remainder distribution for deterministic penny-exact totals
  const ranked = rawShares
    .map((s, idx) => ({ idx, frac: s - Math.floor(s) }))
    .sort((a, b) => b.frac - a.frac || a.idx - b.idx);

  for (let i = 0; i < ranked.length && remainder > 0; i++) {
    floorCents[ranked[i].idx] += 1;
    remainder -= 1;
  }

  return floorCents.map((c) => Number((c / 100).toFixed(2)));
}

function cleanLotNumberLabel(lotNumber: string): string {
  return String(lotNumber || '')
    .trim()
    .replace(/^lot\s*#?\s*/i, '')
    .trim();
}

function compactLotTitle(title: string, maxLen = 42): string {
  const clean = String(title || '')
    .replace(/\s+/g, ' ')
    .replace(/\.{2,}$/, '')
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trim()}…`;
}

export function buildCombinedInvoicePalletName(receipt: ParsedReceiptData): string {
  const supplier = (receipt.supplier || 'Auction Receipt').trim();
  const lotNums = receipt.lots
    .map((l) => cleanLotNumberLabel(l.lotNumber))
    .filter(Boolean);

  if (lotNums.length === 1) {
    const title = compactLotTitle(receipt.lots[0]?.title || '', 34);
    return title
      ? `${supplier} — Lot ${lotNums[0]} (${title})`
      : `${supplier} — Lot ${lotNums[0]}`;
  }
  if (lotNums.length === 2) {
    return `${supplier} — Lots ${lotNums[0]} & ${lotNums[1]}`;
  }
  if (lotNums.length > 2) {
    const preview = lotNums.slice(0, 3).join(', ');
    const extra = lotNums.length > 3 ? ` +${lotNums.length - 3}` : '';
    return `${supplier} — Lots ${preview}${extra}`;
  }
  if (receipt.invoiceNumber?.trim()) {
    return `${supplier} — Inv #${receipt.invoiceNumber.trim()}`;
  }
  if (receipt.auctionTitle?.trim()) {
    return `${supplier} — ${compactLotTitle(receipt.auctionTitle, 38)}`;
  }
  return `${supplier} (${receipt.purchaseDate})`;
}

export function buildSplitLotPalletName(
  receipt: ParsedReceiptData,
  lot: ReceiptLotDraft,
  index: number
): string {
  const supplier = (receipt.supplier || 'Auction Receipt').trim();
  const lotNum = cleanLotNumberLabel(lot.lotNumber) || String(index + 1);
  const title = compactLotTitle(lot.title || lot.description || '', 36);
  return title ? `${supplier} — Lot ${lotNum}: ${title}` : `${supplier} — Lot ${lotNum}`;
}

/**
 * Computes planned Pallet records from a parsed receipt/invoice.
 *
 * Grouping rules:
 * - `'combine_invoice'` (DEFAULT): Groups the entire pickup invoice — whether 1 page
 *   or 5+ pages, single-lot or multi-lot — into ONE combined Pallet with exact
 *   4-component landed cost (`merchandisePrice + buyersPremium + inboundFreight + otherLandedFees`).
 * - `'split_by_lot'`: Splits each extracted lot into its own Pallet, honoring explicit
 *   per-lot fees when itemized on the receipt, or allocating invoice-level Buyer's Premium,
 *   Inbound Freight, and Tax/Other Landed Fees pro-rata by Hammer Price with penny-exact rounding.
 */
export function buildPlannedPalletsFromReceipt(
  receipt: ParsedReceiptData,
  mode: ReceiptGroupingMode = 'combine_invoice'
): PlannedPalletFromReceipt[] {
  const supplier = (receipt.supplier || 'Wholesale Liquidator').trim();
  const datePurchased = normalizeReceiptDateToIso(receipt.purchaseDate);
  const validLots = (receipt.lots || []).filter(
    (l) => Boolean(l.title?.trim() || l.lotNumber?.trim() || Number(l.hammerPrice) > 0)
  );

  const lotsHammerSum = roundCents(
    validLots.reduce((s, l) => s + Math.max(0, Number(l.hammerPrice) || 0), 0)
  );
  const totalMerchandise =
    Number(receipt.merchandiseSubtotal) > 0
      ? roundCents(receipt.merchandiseSubtotal)
      : lotsHammerSum;
  const totalPremium = Math.max(0, roundCents(receipt.buyersPremiumTotal));
  const totalFreight = Math.max(0, roundCents(receipt.inboundFreightTotal));
  const totalOther = Math.max(
    0,
    roundCents((Number(receipt.taxTotal) || 0) + (Number(receipt.otherFeesTotal) || 0))
  );

  // Reconcile if settlementTotal is provided and merchandise wasn't itemized separately
  const componentSum = roundCents(totalMerchandise + totalPremium + totalFreight + totalOther);
  const effectiveMerchandise =
    componentSum === 0 && Number(receipt.settlementTotal) > 0
      ? roundCents(receipt.settlementTotal)
      : totalMerchandise;
  const effectiveTotal = roundCents(
    effectiveMerchandise + totalPremium + totalFreight + totalOther
  );

  if (mode === 'combine_invoice' || validLots.length <= 1) {
    const lotNumbers = validLots
      .map((l) => cleanLotNumberLabel(l.lotNumber))
      .filter(Boolean);
    const descriptionBits = validLots
      .map((l) => {
        const num = cleanLotNumberLabel(l.lotNumber);
        const desc = [l.title, l.description].filter(Boolean).join(' — ').trim();
        return num ? `Lot ${num}: ${desc}` : desc;
      })
      .filter(Boolean);

    return [
      {
        tempId: 'combined-0',
        lotNumbers,
        name: buildCombinedInvoicePalletName(receipt),
        supplier,
        datePurchased,
        merchandisePrice: effectiveMerchandise,
        buyersPremium: totalPremium,
        inboundFreight: totalFreight,
        otherLandedFees: totalOther,
        purchaseCost: effectiveTotal,
        notes: descriptionBits.join(' | ') || undefined,
      },
    ];
  }

  // SPLIT MODE: 1 Pallet per lot with pro-rata fee allocation (or explicit per-lot fees if present)
  const hammerWeights = validLots.map((l) => Math.max(0, Number(l.hammerPrice) || 0));

  const merchShares =
    lotsHammerSum > 0 && Math.abs(lotsHammerSum - effectiveMerchandise) < 0.02
      ? hammerWeights.map((h) => roundCents(h))
      : allocateAmountProRataCents(effectiveMerchandise, hammerWeights);

  const explicitPremiumSum = roundCents(
    validLots.reduce((s, l) => s + Math.max(0, Number(l.buyersPremium) || 0), 0)
  );
  const premiumShares =
    explicitPremiumSum > 0 &&
    (totalPremium === 0 || Math.abs(explicitPremiumSum - totalPremium) < 0.02)
      ? validLots.map((l) => roundCents(Math.max(0, Number(l.buyersPremium) || 0)))
      : allocateAmountProRataCents(totalPremium, hammerWeights);

  const explicitFreightSum = roundCents(
    validLots.reduce((s, l) => s + Math.max(0, Number(l.inboundFreight) || 0), 0)
  );
  const freightShares =
    explicitFreightSum > 0 &&
    (totalFreight === 0 || Math.abs(explicitFreightSum - totalFreight) < 0.02)
      ? validLots.map((l) => roundCents(Math.max(0, Number(l.inboundFreight) || 0)))
      : allocateAmountProRataCents(totalFreight, hammerWeights);

  const explicitOtherSum = roundCents(
    validLots.reduce(
      (s, l) => s + Math.max(0, Number(l.tax) || 0) + Math.max(0, Number(l.otherFees) || 0),
      0
    )
  );
  const otherShares =
    explicitOtherSum > 0 &&
    (totalOther === 0 || Math.abs(explicitOtherSum - totalOther) < 0.02)
      ? validLots.map((l) =>
          roundCents(Math.max(0, Number(l.tax) || 0) + Math.max(0, Number(l.otherFees) || 0))
        )
      : allocateAmountProRataCents(totalOther, hammerWeights);

  return validLots.map((lot, idx) => {
    const merch = merchShares[idx] ?? 0;
    const prem = premiumShares[idx] ?? 0;
    const freight = freightShares[idx] ?? 0;
    const other = otherShares[idx] ?? 0;
    const landed = roundCents(merch + prem + freight + other);
    const lotNum = cleanLotNumberLabel(lot.lotNumber);

    return {
      tempId: `split-${idx}`,
      lotNumbers: lotNum ? [lotNum] : [],
      name: buildSplitLotPalletName(receipt, lot, idx),
      supplier,
      datePurchased,
      merchandisePrice: merch,
      buyersPremium: prem,
      inboundFreight: freight,
      otherLandedFees: other,
      purchaseCost: landed,
      notes: [lot.title, lot.description].filter(Boolean).join(' — ').trim() || undefined,
    };
  });
}

/**
 * Converts planned receipt pallets into persisted `Pallet` records ready for `addPallet`.
 */
export function materializePalletsFromPlan(
  planned: PlannedPalletFromReceipt[],
  options: {
    boothNumber?: string;
    storeLocation?: string;
    attachedDoc?: PalletDocument;
    nowTs?: number;
  }
): Pallet[] {
  const baseTs = options.nowTs ?? Date.now();
  return planned.map((plan, idx) => {
    const merch = roundCents(Math.max(0, plan.merchandisePrice));
    const prem = roundCents(Math.max(0, plan.buyersPremium));
    const freight = roundCents(Math.max(0, plan.inboundFreight));
    const other = roundCents(Math.max(0, plan.otherLandedFees));
    const total = roundCents(merch + prem + freight + other);

    return {
      id: `pallet-${baseTs}-${idx}`,
      name: plan.name.trim() || `Scanned Lot ${idx + 1}`,
      merchandisePrice: merch,
      buyersPremium: prem,
      inboundFreight: freight,
      otherLandedFees: other,
      purchaseCost: total > 0 ? total : roundCents(Math.max(0, plan.purchaseCost)),
      supplier: plan.supplier.trim() || 'Wholesale Liquidator',
      datePurchased: normalizeReceiptDateToIso(plan.datePurchased),
      boothNumber: options.boothNumber || undefined,
      storeLocation: options.storeLocation || undefined,
      invoiceDocuments: options.attachedDoc ? [options.attachedDoc] : undefined,
      sheetId: null,
      status: 'Active',
    };
  });
}
