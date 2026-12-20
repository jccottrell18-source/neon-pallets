import { useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  Car,
  Download,
  ExternalLink,
  FileText,
  Home,
  Landmark,
  Link2,
  Loader2,
  Navigation,
  Package,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  Trash2,
  Upload,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import type {
  MileageLogEntry,
  Pallet,
  PalletDocument,
  SalesExpenseEntry,
} from '../../types';
import {
  classifySalesLedgerEntry,
  computeScheduleCSummary,
  exportScheduleCToCSV,
  exportWaveTransactionsCSV,
  getIrsMileageRate,
  getStandaloneOpExTotal,
} from '../../utils/taxAccountingHelper';
import {
  calculateMultiStopRouteMiles,
  getSavedHomeAddress,
  setSavedHomeAddress,
} from '../../utils/mileageCalculator';
import {
  downloadPdfReport,
  parseStatementCsvText,
} from '../../utils/reportExporter';
import { getPalletLandedCostBreakdown } from '../../utils/costCalculator';
import { formatBoothOptionLabel, normalizeBoothNumber } from '../../utils/storeDirectory';
import {
  VAULT_DOCUMENT_ACCEPT,
  getDocumentFormatBadge,
  isDownloadPreferredDocument,
  isGoogleWorkspaceShortcutFile,
  isLegacyAttachmentUrl,
  normalizeDocumentDataUrl,
  openOrDownloadVaultDocument,
  parseExternalDocumentLink,
  readFileAsDataUrl,
} from '../../utils/imageUtils';

type TaxHubTab = 'schedule_c' | 'statements' | 'mileage' | 'vault';

interface TaxHubViewProps {
  initialTab?: TaxHubTab;
}

export default function TaxHubView({ initialTab = 'schedule_c' }: TaxHubViewProps) {
  const {
    pallets,
    items,
    salesLedger,
    mileageLogs,
    stores,
    settings,
    updateSettings,
    addSalesExpenseEntry,
    deleteSalesExpenseEntry,
    addMileageLog,
    deleteMileageLog,
    updatePallet,
  } = useInventory();

  const [activeTab, setActiveTab] = useState<TaxHubTab>(initialTab);
  const [taxYear, setTaxYear] = useState<string>('All');
  const [revenueBasis, setRevenueBasis] = useState<'auto' | 'itemized' | 'statements'>('auto');
  const [taxReservePct, setTaxReservePct] = useState<number>(settings.taxReservePct || 28);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  // Statements / OpEx form
  const [entryMode, setEntryMode] = useState<'monthly_statement' | 'standalone_opex'>(
    'monthly_statement'
  );
  const [stmtMonth, setStmtMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [stmtTitle] = useState<string>("Trader Buck's Monthly Vendor Statement");
  const [stmtBooth, setStmtBooth] = useState<string>(settings.preferredBoothNumber || '713-CRA');
  const [stmtGross, setStmtGross] = useState<string>('');
  const [stmtCc, setStmtCc] = useState<string>('');
  const [stmtCons, setStmtCons] = useState<string>('');
  const [stmtRent, setStmtRent] = useState<string>('155.00');
  const [stmtVip, setStmtVip] = useState<string>('5.00');
  const [stmtActualPayout, setStmtActualPayout] = useState<string>('');
  const [stmtNotes, setStmtNotes] = useState<string>('');
  const [stmtFileUrl, setStmtFileUrl] = useState<string>('');
  const [stmtFileName, setStmtFileName] = useState<string>('');

  const [opExDate, setOpExDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [opExTitle, setOpExTitle] = useState<string>('');
  const [opExCategory, setOpExCategory] = useState<
    'supplies' | 'rent_lease' | 'commissions_fees' | 'other'
  >('supplies');
  const [opExAmount, setOpExAmount] = useState<string>('');
  const [opExNotes, setOpExNotes] = useState<string>('');

  // Mileage form
  const [homeBase, setHomeBase] = useState<string>(
    () => settings.homeAddress || getSavedHomeAddress() || ''
  );
  const [tripDate, setTripDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [tripOrigin, setTripOrigin] = useState<string>(
    () => settings.homeAddress || getSavedHomeAddress() || 'Home'
  );
  const [tripStops, setTripStops] = useState<string[]>(['']);
  const [tripReturn, setTripReturn] = useState<boolean>(true);
  const [tripPurpose, setTripPurpose] = useState<string>('Pallet Pickup');
  const [tripPalletIds, setTripPalletIds] = useState<string[]>([]);
  const [tripOdoStart, setTripOdoStart] = useState<string>('');
  const [tripOdoEnd, setTripOdoEnd] = useState<string>('');
  const [tripMiles, setTripMiles] = useState<string>('');
  const [tripRate, setTripRate] = useState<string>(() =>
    getIrsMileageRate(new Date().toISOString().slice(0, 4)).toFixed(3)
  );
  const [tripNotes, setTripNotes] = useState<string>('');
  const [editingTripId, setEditingTripId] = useState<string | null>(null);
  const [isCalcRoute, setIsCalcRoute] = useState<boolean>(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Invoice & Statement Vault controls
  const [linkModalPalletId, setLinkModalPalletId] = useState<string | null>(null);
  const [linkDocName, setLinkDocName] = useState<string>('');
  const [linkDocUrl, setLinkDocUrl] = useState<string>('');
  const [confirmDeleteDocKey, setConfirmDeleteDocKey] = useState<string | null>(null);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editingEntryName, setEditingEntryName] = useState<string>('');

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const rate = getIrsMileageRate(tripDate);
    if (!editingTripId) {
      setTripRate(rate.toFixed(3));
    }
  }, [tripDate, editingTripId]);

  const availableYears = useMemo(() => {
    const yrs = new Set<string>(['2026']);
    pallets.forEach((p) => {
      const m = String(p.datePurchased || '').match(/^(\d{4})/);
      if (m) yrs.add(m[1]);
    });
    items.forEach((it) => {
      const m = String(it.dateSold || it.dateUpdated || it.dateAdded || '').match(/^(\d{4})/);
      if (m) yrs.add(m[1]);
    });
    salesLedger.forEach((e) => {
      const m = String(e.statementMonth || e.dateReconciled || '').match(/^(\d{4})/);
      if (m) yrs.add(m[1]);
    });
    mileageLogs.forEach((t) => {
      const m = String(t.date || '').match(/^(\d{4})/);
      if (m) yrs.add(m[1]);
    });
    return Array.from(yrs).sort((a, b) => b.localeCompare(a));
  }, [pallets, items, salesLedger, mileageLogs]);

  const summary = useMemo(
    () =>
      computeScheduleCSummary({
        pallets,
        items,
        salesLedger,
        mileageLogs,
        taxReservePct,
        revenueBasis,
        taxYear,
      }),
    [pallets, items, salesLedger, mileageLogs, taxReservePct, revenueBasis, taxYear]
  );

  const fmt = (val: number) =>
    `$${Math.abs(val).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

  // Monthly statement reconciliation math
  const parsedGross = Math.max(0, parseFloat(stmtGross) || 0);
  const parsedCc = Math.max(0, parseFloat(stmtCc) || 0);
  const parsedCons = Math.max(0, parseFloat(stmtCons) || 0);
  const parsedRent = Math.max(0, parseFloat(stmtRent) || 0);
  const parsedVip = Math.max(0, parseFloat(stmtVip) || 0);
  const expectedNet = Number((parsedGross - parsedCc - parsedCons - parsedRent - parsedVip).toFixed(2));
  const actualNet =
    stmtActualPayout.trim() !== '' ? parseFloat(stmtActualPayout) || 0 : expectedNet;
  const stmtDiff = Number((actualNet - expectedNet).toFixed(2));

  const handleUploadStatementFile = async (file: File | undefined) => {
    if (!file) return;
    const isCsv = file.name.toLowerCase().endsWith('.csv');
    if (isCsv) {
      const text = await file.text();
      const parsed = parseStatementCsvText(text);
      if (parsed) {
        if (parsed.statementMonth) setStmtMonth(parsed.statementMonth);
        if (parsed.boothHint) setStmtBooth(parsed.boothHint);
        setStmtGross(parsed.grossSales.toFixed(2));
        setStmtCc(parsed.ccFees.toFixed(2));
        setStmtCons(parsed.consignmentFees.toFixed(2));
        setStmtRent(parsed.boothRent.toFixed(2));
        setStmtVip(parsed.vipFee.toFixed(2));
        if (parsed.netPayout !== undefined) setStmtActualPayout(parsed.netPayout.toFixed(2));
        setNotice({
          tone: 'ok',
          text: `Parsed statement CSV (${parsed.rowCount} rows) into form fields.`,
        });
      }
      setStmtFileName(file.name);
      setStmtFileUrl(await readFileAsDataUrl(file));
    } else {
      setStmtFileName(file.name);
      setStmtFileUrl(await readFileAsDataUrl(file));
      setNotice({ tone: 'ok', text: `Attached "${file.name}" to statement.` });
    }
  };

  const handleSaveMonthlyStatement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedGross === 0 && parsedCc === 0 && parsedCons === 0 && parsedRent === 0 && parsedVip === 0) {
      setNotice({ tone: 'warn', text: 'Enter at least one dollar amount before saving.' });
      return;
    }
    const cleanBooth = normalizeBoothNumber(stmtBooth);
    const month = stmtMonth || new Date().toISOString().slice(0, 7);
    const entry: SalesExpenseEntry = {
      id: `stmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      batchName: `${stmtTitle.trim() || 'Monthly Vendor Statement'} (${month})`,
      dateReconciled: `${month}-01T12:00:00.000Z`,
      sourceType: 'monthly_statement',
      ...(cleanBooth ? { boothNumber: cleanBooth } : {}),
      statementMonth: month,
      totalGrossSales: parsedGross,
      totalCcFees: parsedCc,
      totalConsFees: parsedCons,
      totalCommFees: 0,
      totalRentExpenses: parsedRent,
      vipFee: parsedVip,
      suppliesExpense: 0,
      totalOtherExpenses: 0,
      totalNetPayout: actualNet,
      opExCategory: 'rent_lease',
      ...(stmtFileUrl ? { statementFileUrl: stmtFileUrl } : {}),
      ...(stmtFileName ? { statementFileName: stmtFileName } : {}),
      itemSalesCount: 0,
      matchedCount: 0,
      notes: stmtNotes.trim() || undefined,
    };
    await addSalesExpenseEntry(entry);
    setStmtGross('');
    setStmtCc('');
    setStmtCons('');
    setStmtActualPayout('');
    setStmtNotes('');
    setStmtFileName('');
    setStmtFileUrl('');
    setNotice({ tone: 'ok', text: `Saved Monthly Statement (${month}).` });
  };

  const handleSaveOpEx = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Math.max(0, parseFloat(opExAmount) || 0);
    if (!opExTitle.trim() || amt <= 0) {
      setNotice({ tone: 'warn', text: 'Enter expense description and amount > $0.' });
      return;
    }
    const entry: SalesExpenseEntry = {
      id: `opex-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      batchName: opExTitle.trim(),
      dateReconciled: opExDate ? `${opExDate}T12:00:00.000Z` : new Date().toISOString(),
      sourceType: 'manual_expense',
      totalGrossSales: 0,
      totalCcFees: 0,
      totalConsFees: 0,
      totalCommFees: opExCategory === 'commissions_fees' ? amt : 0,
      totalRentExpenses: opExCategory === 'rent_lease' ? amt : 0,
      vipFee: 0,
      suppliesExpense: opExCategory === 'supplies' ? amt : 0,
      totalOtherExpenses: opExCategory === 'other' ? amt : 0,
      totalNetPayout: -amt,
      opExCategory,
      itemSalesCount: 0,
      matchedCount: 0,
      notes: opExNotes.trim() || undefined,
    };
    await addSalesExpenseEntry(entry);
    setOpExTitle('');
    setOpExAmount('');
    setOpExNotes('');
    setNotice({ tone: 'ok', text: `Saved OpEx "${entry.batchName}" ($${amt.toFixed(2)}).` });
  };

  const handleSaveHomeBase = async () => {
    const saved = setSavedHomeAddress(homeBase);
    await updateSettings({ homeAddress: saved });
    if (saved) setTripOrigin(saved);
    setNotice({ tone: 'ok', text: saved ? `Saved Home Base: ${saved}` : 'Cleared Home Base.' });
  };

  const handleAutoCalcRoute = async () => {
    const origin = tripOrigin.trim();
    const stops = tripStops.map((s) => s.trim()).filter(Boolean);
    if (!origin || stops.length === 0) {
      setRouteError('Enter starting origin and at least one stop.');
      return;
    }
    setIsCalcRoute(true);
    setRouteError(null);
    try {
      const waypoints = tripReturn ? [origin, ...stops, origin] : [origin, ...stops];
      const res = await calculateMultiStopRouteMiles(waypoints, { homeAddress: homeBase });
      if (res.miles !== null && res.miles > 0) {
        setTripMiles(res.miles.toFixed(1));
      } else {
        setRouteError(res.error || 'Could not calculate route — enter miles manually.');
      }
    } catch {
      setRouteError('Offline or route service unavailable — enter miles manually.');
    } finally {
      setIsCalcRoute(false);
    }
  };

  const handleSaveMileage = async (e: React.FormEvent) => {
    e.preventDefault();
    const oStart = parseFloat(tripOdoStart);
    const oEnd = parseFloat(tripOdoEnd);
    const odoDiff =
      Number.isFinite(oStart) && Number.isFinite(oEnd) && oEnd > oStart ? oEnd - oStart : 0;
    const miles = Math.max(0, parseFloat(tripMiles) || odoDiff || 0);
    const rate = Math.max(0, parseFloat(tripRate) || getIrsMileageRate(tripDate));
    const cleanedStops = tripStops.map((s) => s.trim()).filter(Boolean);

    if (cleanedStops.length === 0 || miles <= 0) {
      setNotice({ tone: 'warn', text: 'Enter at least one stop and miles > 0.' });
      return;
    }

    const originText = tripOrigin.trim() || 'Home';
    const destText = tripReturn
      ? `${cleanedStops.join(' → ')} → Return to ${originText}`
      : cleanedStops.join(' → ');
    const linkedPallets = pallets.filter((p) => tripPalletIds.includes(p.id));
    const deductionAmount = Number((miles * rate).toFixed(2));

    const entry: MileageLogEntry = {
      id: editingTripId || `trip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date: tripDate,
      origin: originText,
      destination: destText,
      purpose: tripPurpose.trim() || 'Pallet Pickup',
      ...(linkedPallets[0]?.id ? { palletId: linkedPallets[0].id } : {}),
      ...(linkedPallets.length > 0
        ? {
            palletName: linkedPallets.map((p) => p.name).join(', '),
            palletIds: linkedPallets.map((p) => p.id),
            palletNames: linkedPallets.map((p) => p.name),
          }
        : {}),
      roundTripMiles: miles,
      irsRate: rate,
      deductionAmount,
      ...(tripNotes.trim() ? { notes: tripNotes.trim() } : {}),
    };

    if (editingTripId) {
      await deleteMileageLog(editingTripId);
    }
    await addMileageLog(entry);
    setEditingTripId(null);
    setTripStops(['']);
    setTripOdoStart('');
    setTripOdoEnd('');
    setTripMiles('');
    setTripPalletIds([]);
    setTripNotes('');
    setNotice({
      tone: 'ok',
      text: `Logged ${miles.toFixed(1)} mi trip (+$${deductionAmount.toFixed(2)} Line 9 deduction).`,
    });
  };

  const handleUploadVaultDoc = async (
    pallet: Pallet,
    file: File | undefined,
    docType: PalletDocument['docType']
  ) => {
    if (!file) return;
    if (isGoogleWorkspaceShortcutFile(file.name)) {
      setLinkModalPalletId(pallet.id);
      setLinkDocName(file.name.replace(/\.(gsheet|gdoc|gslides|gform)$/i, ''));
      setLinkDocUrl('');
      setNotice({
        tone: 'warn',
        text: `"${file.name}" is a Google Drive cloud shortcut and cannot be read directly by the browser. Paste its Google Sheet share link below, or export it as CSV/XLSX to upload.`,
      });
      return;
    }
    try {
      const rawDataUrl = await readFileAsDataUrl(file);
      const dataUrl = normalizeDocumentDataUrl(rawDataUrl, file.name);
      const newDoc: PalletDocument = {
        id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        url: dataUrl,
        docType,
        uploadedAt: new Date().toISOString(),
      };
      await updatePallet({
        ...pallet,
        invoiceDocuments: [...(pallet.invoiceDocuments || []), newDoc],
      });
      setNotice({ tone: 'ok', text: `Attached "${file.name}" to ${pallet.name}.` });
    } catch {
      setNotice({
        tone: 'err',
        text: `Could not read "${file.name}". If it is a Google Sheet shortcut on Drive, use "Link Google Sheet" instead.`,
      });
    }
  };

  const handleAttachVaultLink = async (pallet: Pallet) => {
    const parsed = parseExternalDocumentLink(linkDocUrl, linkDocName);
    if (!parsed) {
      setNotice({
        tone: 'warn',
        text: 'Enter a valid Google Sheets, Google Drive, or https:// document link.',
      });
      return;
    }
    const newDoc: PalletDocument = {
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: parsed.name,
      url: parsed.url,
      docType: 'invoice',
      uploadedAt: new Date().toISOString(),
    };
    await updatePallet({
      ...pallet,
      invoiceDocuments: [...(pallet.invoiceDocuments || []), newDoc],
    });
    setLinkModalPalletId(null);
    setLinkDocName('');
    setLinkDocUrl('');
    setNotice({ tone: 'ok', text: `Linked "${parsed.name}" to ${pallet.name}.` });
  };

  const handleDeleteVaultDoc = async (pallet: Pallet, doc: PalletDocument) => {
    const nextDocs = (pallet.invoiceDocuments || []).filter((d) => d.id !== doc.id);
    await updatePallet({
      ...pallet,
      invoiceDocuments: nextDocs,
    });
    setConfirmDeleteDocKey(null);
    setNotice({ tone: 'ok', text: `Removed "${doc.name}" from ${pallet.name}.` });
  };

  const legacyVaultDocCount = useMemo(
    () =>
      pallets.reduce(
        (sum, pal) =>
          sum + (pal.invoiceDocuments || []).filter((d) => isLegacyAttachmentUrl(d.url)).length,
        0
      ),
    [pallets]
  );

  const handleRemoveAllLegacyVaultDocs = async () => {
    let removed = 0;
    for (const pal of pallets) {
      const existing = pal.invoiceDocuments || [];
      const kept = existing.filter((d) => !isLegacyAttachmentUrl(d.url));
      if (kept.length !== existing.length) {
        removed += existing.length - kept.length;
        await updatePallet({
          ...pal,
          invoiceDocuments: kept,
        });
      }
    }
    setConfirmDeleteDocKey(null);
    if (removed > 0) {
      setNotice({
        tone: 'ok',
        text: `Removed ${removed} legacy invoice reference${removed === 1 ? '' : 's'} from the Vault.`,
      });
    }
  };

  const statementAndCashEntries = useMemo(
    () => salesLedger.filter((e) => classifySalesLedgerEntry(e) !== 'standalone_opex'),
    [salesLedger]
  );

  const standaloneOpExEntries = useMemo(
    () => salesLedger.filter((e) => classifySalesLedgerEntry(e) === 'standalone_opex'),
    [salesLedger]
  );

  const handleSaveRenamedEntry = async (entry: SalesExpenseEntry) => {
    const cleaned = editingEntryName.trim();
    if (!cleaned) return;
    await addSalesExpenseEntry({ ...entry, batchName: cleaned });
    setEditingEntryId(null);
    setEditingEntryName('');
    setNotice({ tone: 'ok', text: `Renamed entry to "${cleaned}".` });
  };

  const totalDocs =
    pallets.reduce((s, p) => s + (p.invoiceDocuments?.length || 0), 0) +
    salesLedger.filter((e) => Boolean(e.statementFileUrl || e.statementFileName)).length;

  return (
    <div className="space-y-5 pb-8">
      {/* Header */}
      <div className="neon-panel rounded-2xl p-4 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300">
              <Landmark className="w-5 h-5" aria-hidden="true" />
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-white">
              {settings.businessName || 'Neon Pallets'} — Tax &amp; Schedule C Hub
            </h1>
          </div>
          <p className="text-xs text-slate-400">
            Schedule C Part I Gross Receipts · Part III Landed COGS · Part II OpEx &amp; IRS Mileage · Document Vault
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              void downloadPdfReport({
                fileName: `neon_pallets_schedule_c_${new Date().toISOString().split('T')[0]}.pdf`,
                title: `${settings.businessName || 'Neon Pallets'} — IRS Schedule C Summary`,
                subtitle: `Year: ${taxYear} · Basis: ${summary.revenueBasisUsed}`,
                summaryLines: [
                  { label: 'Part I Gross Sales', value: fmt(summary.grossReceiptsLine1) },
                  { label: 'Part III Sold COGS', value: `-${fmt(summary.soldItemsLandedCogs)}` },
                  { label: 'Part II OpEx', value: `-${fmt(summary.totalOperatingExpenses)}` },
                  { label: 'True Net Profit', value: fmt(summary.trueNetProfit) },
                ],
                columns: [
                  { header: 'Schedule C Line', widthPct: 38 },
                  { header: 'Source', widthPct: 42 },
                  { header: 'Amount', widthPct: 20, align: 'right' },
                ],
                rows: [
                  ['Part I Line 1: Gross Receipts', summary.revenueBasisUsed, fmt(summary.grossReceiptsLine1)],
                  ['Part III: Sold COGS', 'Relative MSRP Weighted', `-${fmt(summary.soldItemsLandedCogs)}`],
                  ['Part II Line 9: Mileage', `${summary.totalDeductibleMiles} mi`, `-${fmt(summary.line9CarTruckMileage)}`],
                  ['Part II Line 10: Fees', 'CC + Consignment', `-${fmt(summary.line10CommissionsAndFees)}`],
                  ['Part II Line 20b: Rent & VIP', 'Booth Rent + VIP', `-${fmt(summary.line20bRentAndLease)}`],
                  ['Part II Line 22: Supplies', 'Booth Supplies', `-${fmt(summary.line22Supplies)}`],
                  ['Part II Line 27a: Other', 'Other OpEx', `-${fmt(summary.line27aOtherExpenses)}`],
                  ['Line 31: True Net Profit', `Tax Reserve (${taxReservePct}%): ${fmt(summary.estimatedTaxSetAside)}`, fmt(summary.trueNetProfit)],
                ],
              })
            }
            className="touch-target px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-cyan-300" aria-hidden="true" />
            <span>Schedule C PDF</span>
          </button>

          <button
            type="button"
            onClick={() =>
              exportScheduleCToCSV({
                summary,
                pallets,
                salesLedger,
                mileageLogs,
                businessName: settings.businessName || 'Neon Pallets',
              })
            }
            className="touch-target px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Schedule C CSV</span>
          </button>

          <button
            type="button"
            onClick={() =>
              exportWaveTransactionsCSV({ pallets, salesLedger, mileageLogs })
            }
            className="touch-target px-3 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Wave Accounting CSV</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            notice.tone === 'ok'
              ? 'bg-lime-500/15 border-lime-400/40 text-lime-200'
              : notice.tone === 'warn'
                ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Equation + Tax Reserve */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 min-w-0">
        <div className="xl:col-span-8 neon-panel rounded-2xl p-4 space-y-3 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
            <span className="font-bold text-slate-200 uppercase tracking-wider">
              True Net Profit Equation (Schedule C Line 31)
            </span>
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <select
                aria-label="Tax Year Filter"
                value={taxYear}
                onChange={(e) => setTaxYear(e.target.value)}
                className="min-w-0 max-w-full px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs font-bold text-white"
              >
                <option value="All">All Years</option>
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y} Tax Year
                  </option>
                ))}
              </select>

              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'itemized', label: `Sold Items (${fmt(summary.itemizedGrossSales)})` },
                  { id: 'statements', label: `Statements (${fmt(summary.statementGrossSales)})` },
                ] as const
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setRevenueBasis(b.id)}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-bold cursor-pointer ${
                    revenueBasis === b.id || (b.id !== 'auto' && summary.revenueBasisUsed === b.id && revenueBasis === 'auto')
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <div className="text-[11px] text-slate-400">1. Gross Receipts</div>
              <div className="text-lg font-black text-white tabular-nums">
                {fmt(summary.grossReceiptsLine1)}
              </div>
              <div className="text-[10px] text-slate-500">Part I Line 1</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <div className="text-[11px] text-slate-400">&minus; Sold COGS</div>
              <div className="text-lg font-black text-amber-300 tabular-nums">
                -{fmt(summary.soldItemsLandedCogs)}
              </div>
              <div className="text-[10px] text-slate-500">Part III Landed</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <div className="text-[11px] text-slate-400">&minus; Total OpEx</div>
              <div className="text-lg font-black text-rose-300 tabular-nums">
                -{fmt(summary.totalOperatingExpenses)}
              </div>
              <div className="text-[10px] text-slate-500">Part II + Line 9</div>
            </div>
            <div className="p-3 rounded-xl bg-lime-500/10 border border-lime-400/30">
              <div className="text-[11px] text-lime-200 font-bold">= True Net Profit</div>
              <div
                className={`text-lg font-black tabular-nums ${
                  summary.trueNetProfit >= 0 ? 'text-lime-300' : 'text-rose-400'
                }`}
              >
                {summary.trueNetProfit < 0 ? '-' : ''}
                {fmt(summary.trueNetProfit)}
              </div>
              <div className="text-[10px] text-slate-400">Line 31 Taxable</div>
            </div>
          </div>
        </div>

        <div className="xl:col-span-4 neon-panel rounded-2xl p-4 flex flex-col justify-between space-y-3 border border-amber-400/30">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase text-amber-300">
                Tax Reserve Set-Aside ({taxReservePct}%)
              </div>
              <div className="text-2xl font-black text-white tabular-nums mt-0.5">
                {fmt(summary.estimatedTaxSetAside)}
              </div>
            </div>
            <Calculator className="w-5 h-5 text-amber-300" aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Reserve Rate:</span>
              <div className="flex gap-1">
                {[25, 28, 30].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => {
                      setTaxReservePct(pct);
                      void updateSettings({ taxReservePct: pct });
                    }}
                    className={`px-2 py-0.5 rounded-lg border text-xs font-bold cursor-pointer ${
                      taxReservePct === pct
                        ? 'bg-amber-400 text-slate-950 border-amber-300'
                        : 'bg-slate-900 text-slate-300 border-slate-700'
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>
            <input
              type="range"
              min={15}
              max={35}
              value={taxReservePct}
              onChange={(e) => setTaxReservePct(Number(e.target.value))}
              className="w-full accent-amber-400"
              aria-label="Tax reserve percentage"
            />
          </div>
        </div>
      </div>

      {/* 4 Sub-Tabs */}
      <div
        role="tablist"
        aria-label="Tax Hub Sections"
        className="flex items-center gap-1.5 overflow-x-auto pb-1"
      >
        {(
          [
            { id: 'schedule_c', label: '1. Schedule C', icon: Landmark },
            { id: 'statements', label: `2. Statements & OpEx (${salesLedger.length})`, icon: Receipt },
            { id: 'mileage', label: `3. IRS Mileage (${mileageLogs.length})`, icon: Car },
            { id: 'vault', label: `4. Invoice Vault (${totalDocs})`, icon: Package },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(t.id)}
              className={`flex-none px-4 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                  : 'bg-[#11182c] text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: SCHEDULE C BREAKDOWN */}
      {activeTab === 'schedule_c' && (
        <div className="neon-panel rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900 text-slate-300 uppercase text-[11px]">
                <tr>
                  <th className="p-3.5">IRS Schedule C Bucket</th>
                  <th className="p-3.5">App Source / Notes</th>
                  <th className="p-3.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                <tr>
                  <td className="p-3.5 font-bold text-white">Part I — Line 1: Gross Receipts</td>
                  <td className="p-3.5 text-slate-400">
                    Basis: {summary.revenueBasisUsed === 'statements' ? 'Monthly Vendor Statements' : 'Itemized Sold Inventory'}
                  </td>
                  <td className="p-3.5 text-right font-mono font-bold text-lime-300">
                    {fmt(summary.grossReceiptsLine1)}
                  </td>
                </tr>
                <tr>
                  <td className="p-3.5 font-bold text-white">Part III — Cost of Goods Sold (Sold Tools)</td>
                  <td className="p-3.5 text-slate-400">
                    MSRP-weighted landed cost ({summary.unsalvageableUnitsCount} unsalvageable @ $0)
                  </td>
                  <td className="p-3.5 text-right font-mono font-bold text-amber-300">
                    -{fmt(summary.soldItemsLandedCogs)}
                  </td>
                </tr>
                <tr className="bg-slate-900/40">
                  <td className="p-3.5 pl-6 text-slate-300">↳ Ref: Total Lot Landed Purchases</td>
                  <td className="p-3.5 text-slate-400">{pallets.length} lot(s) landed cost</td>
                  <td className="p-3.5 text-right font-mono text-slate-300">
                    {fmt(summary.totalLotLandedPurchases)}
                  </td>
                </tr>
                <tr className="bg-slate-900/40">
                  <td className="p-3.5 pl-6 text-slate-300">↳ Ref: Ending Active Inventory Cost</td>
                  <td className="p-3.5 text-slate-400">Active stock on hand</td>
                  <td className="p-3.5 text-right font-mono text-slate-300">
                    {fmt(summary.endingActiveInventoryCost)}
                  </td>
                </tr>
                <tr>
                  <td className="p-3.5 font-bold text-white">Part II — Line 9: Car &amp; Truck Mileage</td>
                  <td className="p-3.5 text-slate-400">
                    {summary.totalDeductibleMiles.toFixed(1)} deductible business miles
                  </td>
                  <td className="p-3.5 text-right font-mono font-bold text-rose-300">
                    -{fmt(summary.line9CarTruckMileage)}
                  </td>
                </tr>
                <tr>
                  <td className="p-3.5 font-bold text-white">Part II — Line 10: Commissions &amp; Fees</td>
                  <td className="p-3.5 text-slate-400">Credit card + consignment fees</td>
                  <td className="p-3.5 text-right font-mono font-bold text-rose-300">
                    -{fmt(summary.line10CommissionsAndFees)}
                  </td>
                </tr>
                <tr>
                  <td className="p-3.5 font-bold text-white">Part II — Line 20b: Rent or Lease</td>
                  <td className="p-3.5 text-slate-400">Monthly booth rent + VIP fees</td>
                  <td className="p-3.5 text-right font-mono font-bold text-rose-300">
                    -{fmt(summary.line20bRentAndLease)}
                  </td>
                </tr>
                <tr>
                  <td className="p-3.5 font-bold text-white">Part II — Line 22: Supplies</td>
                  <td className="p-3.5 text-slate-400">Thermal labels, totes, tape, booth supplies</td>
                  <td className="p-3.5 text-right font-mono font-bold text-rose-300">
                    -{fmt(summary.line22Supplies)}
                  </td>
                </tr>
                <tr>
                  <td className="p-3.5 font-bold text-white">Part II — Line 27a: Other Expenses</td>
                  <td className="p-3.5 text-slate-400">Other operating expenses</td>
                  <td className="p-3.5 text-right font-mono font-bold text-rose-300">
                    -{fmt(summary.line27aOtherExpenses)}
                  </td>
                </tr>
                <tr className="bg-lime-500/10">
                  <td className="p-4 font-extrabold text-white">Line 31 — True Net Profit</td>
                  <td className="p-4 text-slate-300">
                    Gross Receipts &minus; Sold COGS &minus; Total OpEx
                  </td>
                  <td className="p-4 text-right font-mono font-extrabold text-lime-300">
                    {summary.trueNetProfit < 0 ? '-' : ''}
                    {fmt(summary.trueNetProfit)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: STATEMENTS & OPEX */}
      {activeTab === 'statements' && (
        <div className="space-y-4">
          <div className="neon-panel rounded-2xl p-4 space-y-4">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setEntryMode('monthly_statement')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                  entryMode === 'monthly_statement'
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
              >
                + Monthly Vendor Statements &amp; Cash Sales ({statementAndCashEntries.length})
              </button>
              <button
                type="button"
                onClick={() => setEntryMode('standalone_opex')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                  entryMode === 'standalone_opex'
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
              >
                + Standalone OpEx / Supplies ({standaloneOpExEntries.length})
              </button>
            </div>

            {entryMode === 'monthly_statement' ? (
              <form onSubmit={handleSaveMonthlyStatement} className="space-y-3 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 min-w-0">
                  <label className="text-slate-300 space-y-1 min-w-0">
                    <span>Statement Month</span>
                    <input
                      type="month"
                      value={stmtMonth}
                      onChange={(e) => setStmtMonth(e.target.value)}
                      className="w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    />
                  </label>
                  <label className="text-slate-300 space-y-1 min-w-0">
                    <span>Booth #</span>
                    <select
                      value={stmtBooth}
                      onChange={(e) => setStmtBooth(e.target.value)}
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      {stores.map((s) => (
                        <option key={s.boothNumber} value={s.boothNumber}>
                          {formatBoothOptionLabel(s)}
                        </option>
                      ))}
                      <option value="">No Specific Booth</option>
                    </select>
                  </label>
                  <div className="text-slate-300 space-y-1">
                    <span>Auto-Fill From CSV / Attach PDF</span>
                    <label className="w-full px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 inline-flex items-center gap-2 cursor-pointer">
                      <Upload className="w-4 h-4 text-cyan-300" aria-hidden="true" />
                      <span className="truncate">{stmtFileName || 'Upload Statement CSV / PDF'}</span>
                      <input
                        type="file"
                        accept=".csv,.pdf,image/*"
                        className="hidden"
                        onChange={(e) => {
                          void handleUploadStatementFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <label className="text-slate-300 space-y-1">
                    <span>Gross Sales ($)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={stmtGross}
                      onChange={(e) => setStmtGross(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-300 space-y-1">
                    <span>CC Fees ($)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={stmtCc}
                      onChange={(e) => setStmtCc(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-300 space-y-1">
                    <span>Consignment ($)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={stmtCons}
                      onChange={(e) => setStmtCons(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-300 space-y-1">
                    <span>Booth Rent ($)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={stmtRent}
                      onChange={(e) => setStmtRent(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-300 space-y-1">
                    <span>VIP Fee ($)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={stmtVip}
                      onChange={(e) => setStmtVip(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                  <div className="text-xs text-slate-300">
                    Expected Net Payout: <strong className="text-lime-300">${expectedNet.toFixed(2)}</strong>
                    {stmtActualPayout && Math.abs(stmtDiff) >= 0.02 && (
                      <span className="ml-2 text-amber-300">
                        (Diff vs Actual: ${stmtDiff.toFixed(2)})
                      </span>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold cursor-pointer"
                  >
                    Save Monthly Statement
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleSaveOpEx} className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs items-end min-w-0">
                <label className="text-slate-300 space-y-1 min-w-0">
                  <span>Date</span>
                  <input
                    type="date"
                    value={opExDate}
                    onChange={(e) => setOpExDate(e.target.value)}
                    className="w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  />
                </label>
                <label className="text-slate-300 space-y-1 min-w-0">
                  <span>Description</span>
                  <input
                    type="text"
                    value={opExTitle}
                    onChange={(e) => setOpExTitle(e.target.value)}
                    placeholder="e.g. Thermal Labels 4x6"
                    className="w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  />
                </label>
                <label className="text-slate-300 space-y-1 min-w-0">
                  <span>Category</span>
                  <select
                    value={opExCategory}
                    onChange={(e) =>
                      setOpExCategory(
                        e.target.value as 'supplies' | 'rent_lease' | 'commissions_fees' | 'other'
                      )
                    }
                    className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  >
                    <option value="supplies">Line 22: Supplies</option>
                    <option value="rent_lease">Line 20b: Rent / Storage</option>
                    <option value="commissions_fees">Line 10: Fees</option>
                    <option value="other">Line 27a: Other</option>
                  </select>
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    step="0.01"
                    value={opExAmount}
                    onChange={(e) => setOpExAmount(e.target.value)}
                    placeholder="$0.00"
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold cursor-pointer shrink-0"
                  >
                    Add
                  </button>
                </div>
              </form>
            )}
          </div>

          {entryMode === 'monthly_statement' ? (
            <div className="neon-panel rounded-2xl divide-y divide-slate-800">
              <div className="px-4 py-2.5 bg-slate-900/60 flex items-center justify-between text-[11px] text-slate-400 rounded-t-2xl">
                <span className="font-bold text-slate-200 uppercase tracking-wider">
                  Monthly Vendor Statements &amp; Direct Cash Sales ({statementAndCashEntries.length})
                </span>
                <span>Gross Sales &amp; Statement Deductions</span>
              </div>
              {statementAndCashEntries.length === 0 ? (
                <div className="p-5 text-xs text-slate-400">
                  No monthly vendor statements or direct cash sales logged yet.
                </div>
              ) : (
                statementAndCashEntries.map((e) => {
                  const kind = classifySalesLedgerEntry(e);
                  const isEditingThis = editingEntryId === e.id;
                  return (
                    <div
                      key={e.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        {isEditingThis ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={editingEntryName}
                              onChange={(ev) => setEditingEntryName(ev.target.value)}
                              aria-label="Edit statement title"
                              className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg bg-slate-900 border border-cyan-400/50 text-white text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveRenamedEntry(e)}
                              className="px-2.5 py-1.5 rounded-lg bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingEntryId(null);
                                setEditingEntryName('');
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-white">{e.batchName}</span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                kind === 'cash_sale'
                                  ? 'bg-lime-500/15 border-lime-400/35 text-lime-200'
                                  : 'bg-cyan-500/15 border-cyan-400/35 text-cyan-200'
                              }`}
                            >
                              {kind === 'cash_sale' ? 'Cash Sale ($0 Fees)' : 'Vendor Statement'}
                            </span>
                            {e.boothNumber && (
                              <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-200 text-[11px]">
                                {e.boothNumber}
                              </span>
                            )}
                            <span className="text-[11px] text-slate-400">
                              {e.statementMonth || e.dateReconciled?.slice(0, 10)}
                            </span>
                          </div>
                        )}
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {kind === 'cash_sale' ? (
                            <>
                              Direct Cash Gross ${e.totalGrossSales.toFixed(2)} · Fees $0.00 · Net{' '}
                              <strong className="text-lime-300">${e.totalNetPayout.toFixed(2)}</strong>
                            </>
                          ) : (
                            <>
                              Gross ${e.totalGrossSales.toFixed(2)} · CC ${e.totalCcFees.toFixed(2)} · Cons $
                              {e.totalConsFees.toFixed(2)} · Rent ${e.totalRentExpenses.toFixed(2)} · VIP $
                              {(e.vipFee || 0).toFixed(2)} · Net{' '}
                              <strong className="text-lime-300">${e.totalNetPayout.toFixed(2)}</strong>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 self-start sm:self-center shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEntryId(e.id);
                            setEditingEntryName(e.batchName);
                          }}
                          className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                          aria-label={`Rename ${e.batchName}`}
                          title="Rename statement"
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteSalesExpenseEntry(e.id)}
                          className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 cursor-pointer"
                          aria-label="Delete statement entry"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="neon-panel rounded-2xl divide-y divide-slate-800">
              <div className="px-4 py-2.5 bg-slate-900/60 flex items-center justify-between text-[11px] text-slate-400 rounded-t-2xl">
                <span className="font-bold text-slate-200 uppercase tracking-wider">
                  Standalone Operating Expenses &amp; Supplies ({standaloneOpExEntries.length})
                </span>
                <span>Schedule C Part II Deductions</span>
              </div>
              {standaloneOpExEntries.length === 0 ? (
                <div className="p-5 text-xs text-slate-400 leading-relaxed">
                  No standalone operating expenses or supplies logged yet. Booth rent, CC fees, and
                  consignment fees from your Trader Buck&apos;s statements are tracked under{' '}
                  <button
                    type="button"
                    onClick={() => setEntryMode('monthly_statement')}
                    className="text-cyan-300 underline font-semibold cursor-pointer"
                  >
                    Monthly Vendor Statements &amp; Cash Sales
                  </button>
                  .
                </div>
              ) : (
                standaloneOpExEntries.map((e) => {
                  const opExAmt = getStandaloneOpExTotal(e);
                  const catLabel =
                    e.opExCategory === 'supplies'
                      ? 'Line 22: Supplies'
                      : e.opExCategory === 'rent_lease'
                        ? 'Line 20b: Rent / Storage'
                        : e.opExCategory === 'commissions_fees'
                          ? 'Line 10: Fees'
                          : 'Line 27a: Other';
                  return (
                    <div
                      key={e.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-white">{e.batchName}</span>
                          <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-400/35 text-rose-200 text-[10px] font-bold">
                            {catLabel}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {e.dateReconciled?.slice(0, 10)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Deductible Expense:{' '}
                          <strong className="text-rose-300">-${opExAmt.toFixed(2)}</strong>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void deleteSalesExpenseEntry(e.id)}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 self-start sm:self-center cursor-pointer"
                        aria-label="Delete expense entry"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: IRS MILEAGE LOG */}
      {activeTab === 'mileage' && (
        <div className="space-y-4">
          <div className="neon-panel rounded-2xl p-4 space-y-4 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <Home className="w-4 h-4 text-cyan-300" aria-hidden="true" />
                <span className="font-bold text-white">Home Base Address</span>
              </div>
              <div className="flex flex-1 min-w-0 max-w-md gap-2">
                <input
                  type="text"
                  value={homeBase}
                  onChange={(e) => setHomeBase(e.target.value)}
                  placeholder="e.g. Crawfordsville, IN"
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveHomeBase()}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-200 font-bold cursor-pointer"
                >
                  Save Home
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveMileage} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="text-slate-300 space-y-1">
                  <span>Date</span>
                  <input
                    type="date"
                    value={tripDate}
                    onChange={(e) => setTripDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  />
                </label>
                <label className="text-slate-300 space-y-1">
                  <span>Starting Origin</span>
                  <input
                    type="text"
                    value={tripOrigin}
                    onChange={(e) => setTripOrigin(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  />
                </label>
                <label className="text-slate-300 space-y-1">
                  <span>Purpose</span>
                  <input
                    type="text"
                    value={tripPurpose}
                    onChange={(e) => setTripPurpose(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  />
                </label>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-300">Destination Stop(s)</span>
                  <button
                    type="button"
                    onClick={() => setTripStops((s) => [...s, ''])}
                    className="text-cyan-300 hover:underline font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add Stop</span>
                  </button>
                </div>
                {tripStops.map((stop, idx) => (
                  <div key={idx} className="flex gap-2 min-w-0">
                    <input
                      type="text"
                      value={stop}
                      onChange={(e) =>
                        setTripStops((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                      }
                      placeholder="e.g. Trader Buck's Lafayette or Brownsburg, IN"
                      className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    />
                    {tripStops.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setTripStops((prev) => prev.filter((_, i) => i !== idx))}
                        className="px-2.5 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tripReturn}
                    onChange={(e) => setTripReturn(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Round-trip (return to origin)</span>
                </label>
                <button
                  type="button"
                  disabled={isCalcRoute}
                  onClick={() => void handleAutoCalcRoute()}
                  className="px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isCalcRoute ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>Auto-Calc Online Route Miles</span>
                </button>
              </div>

              {routeError && (
                <p className="text-amber-300 text-xs">{routeError}</p>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <label className="text-slate-300 space-y-1">
                  <span>Odometer Start (Opt)</span>
                  <input
                    type="number"
                    value={tripOdoStart}
                    onChange={(e) => setTripOdoStart(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                  />
                </label>
                <label className="text-slate-300 space-y-1">
                  <span>Odometer End (Opt)</span>
                  <input
                    type="number"
                    value={tripOdoEnd}
                    onChange={(e) => setTripOdoEnd(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                  />
                </label>
                <label className="text-slate-300 space-y-1">
                  <span>Total Miles</span>
                  <input
                    type="number"
                    step="0.1"
                    value={tripMiles}
                    onChange={(e) => setTripMiles(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                  />
                </label>
                <label className="text-slate-300 space-y-1">
                  <span>IRS Rate ($/mi)</span>
                  <input
                    type="number"
                    step="0.005"
                    value={tripRate}
                    onChange={(e) => setTripRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                  />
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold cursor-pointer"
                >
                  {editingTripId ? 'Update Trip' : 'Log Business Mileage'}
                </button>
              </div>
            </form>
          </div>

          <div className="neon-panel rounded-2xl divide-y divide-slate-800">
            {mileageLogs.map((m) => (
              <div
                key={m.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold text-white">
                    {m.date} · {m.origin} &rarr; {m.destination}
                  </div>
                  <div className="text-slate-400 mt-0.5">
                    {m.purpose} · {Number(m.roundTripMiles || 0).toFixed(1)} mi @ $
                    {Number(m.irsRate || 0).toFixed(3)}/mi ={' '}
                    <strong className="text-lime-300">
                      ${Number(m.deductionAmount || 0).toFixed(2)}
                    </strong>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingTripId(m.id);
                      setTripDate(m.date);
                      setTripOrigin(m.origin);
                      setTripStops([m.destination]);
                      setTripReturn(false);
                      setTripPurpose(m.purpose);
                      setTripMiles(String(m.roundTripMiles));
                      setTripRate(String(m.irsRate));
                    }}
                    className="p-2 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                    aria-label="Edit trip"
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteMileageLog(m.id)}
                    className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 cursor-pointer"
                    aria-label="Delete trip"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: INVOICE & STATEMENT VAULT */}
      {activeTab === 'vault' && (
        <div className="space-y-4">
          <div className="neon-panel rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
            <div className="text-slate-300 leading-relaxed">
              <strong className="text-white">Supported Vault Formats:</strong> PDF, CSV, Excel (
              <span className="font-mono text-cyan-200">.xlsx / .xls</span>), Photos, and direct{' '}
              <span className="text-lime-300 font-semibold">Google Sheets / Drive links</span>.
            </div>
            {legacyVaultDocCount > 0 && (
              <button
                type="button"
                onClick={() => void handleRemoveAllLegacyVaultDocs()}
                className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-bold inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-center shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Remove All Legacy Refs ({legacyVaultDocCount})</span>
              </button>
            )}
          </div>

          {pallets.map((pal) => {
            const breakdown = getPalletLandedCostBreakdown(pal);
            const docs = pal.invoiceDocuments || [];
            const isLinkingThisPallet = linkModalPalletId === pal.id;
            return (
              <div key={pal.id} className="neon-panel rounded-2xl p-4 space-y-3 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white break-words">{pal.name}</div>
                    <div className="text-slate-400">
                      Landed Cost: <strong className="text-cyan-300">${breakdown.totalLandedCost.toFixed(2)}</strong>{' '}
                      (Merch ${breakdown.merchandisePrice.toFixed(2)} + Prem $
                      {breakdown.buyersPremium.toFixed(2)} + Freight $
                      {breakdown.inboundFreight.toFixed(2)})
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <label className="px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 font-bold inline-flex items-center gap-1.5 cursor-pointer">
                      <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Attach PDF / CSV / Excel</span>
                      <input
                        type="file"
                        accept={VAULT_DOCUMENT_ACCEPT}
                        className="hidden"
                        onChange={(e) => {
                          void handleUploadVaultDoc(pal, e.target.files?.[0], 'invoice');
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        if (isLinkingThisPallet) {
                          setLinkModalPalletId(null);
                        } else {
                          setLinkModalPalletId(pal.id);
                          setLinkDocName('');
                          setLinkDocUrl('');
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-lime-500/15 hover:bg-lime-500/25 border border-lime-400/35 text-lime-200 font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Link Google Sheet</span>
                    </button>
                  </div>
                </div>

                {isLinkingThisPallet && (
                  <div className="rounded-xl bg-slate-900/90 border border-lime-400/35 p-3 space-y-2.5">
                    <div className="text-[11px] font-bold text-lime-200">
                      Attach Google Sheet or Drive Invoice Link
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={linkDocName}
                        onChange={(e) => setLinkDocName(e.target.value)}
                        placeholder="Label (optional, e.g. IHO Pallets Ledger)"
                        aria-label="Document label"
                        className="w-full min-w-0 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                      />
                      <input
                        type="url"
                        value={linkDocUrl}
                        onChange={(e) => setLinkDocUrl(e.target.value)}
                        placeholder="Paste Google Sheets or Drive URL (https://docs.google.com/...)"
                        aria-label="Google Sheet or document URL"
                        className="w-full min-w-0 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setLinkModalPalletId(null);
                          setLinkDocName('');
                          setLinkDocUrl('');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAttachVaultLink(pal)}
                        className="px-3.5 py-1.5 rounded-lg bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold cursor-pointer"
                      >
                        Save Link
                      </button>
                    </div>
                  </div>
                )}

                {docs.length === 0 ? (
                  <p className="text-slate-500">No documents attached to this pallet yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-800 border border-slate-800 rounded-xl">
                    {docs.map((doc) => {
                      const legacy = isLegacyAttachmentUrl(doc.url);
                      const docKey = `${pal.id}:${doc.id}`;
                      const isConfirmingDelete = confirmDeleteDocKey === docKey;
                      const badge = legacy ? null : getDocumentFormatBadge(doc.url, doc.name);
                      const preferDownload = !legacy && isDownloadPreferredDocument(doc.url, doc.name);
                      const isExternalHttp = !legacy && /^https?:\/\//i.test((doc.url || '').trim());
                      return (
                        <li
                          key={doc.id}
                          className="p-2.5 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1 flex items-center gap-2">
                            <FileText className="w-4 h-4 text-cyan-300 shrink-0" aria-hidden="true" />
                            <span className="text-white font-semibold truncate">{doc.name}</span>
                            {legacy ? (
                              <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/30 text-amber-200 text-[10px] font-bold shrink-0">
                                Legacy Attachment Reference
                              </span>
                            ) : badge ? (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 border ${
                                  badge === 'GOOGLE SHEET'
                                    ? 'bg-lime-500/15 border-lime-400/35 text-lime-200'
                                    : badge === 'CSV' || badge === 'EXCEL'
                                      ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                                      : 'bg-slate-800 border-slate-700 text-slate-300'
                                }`}
                              >
                                {badge}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!legacy && doc.url && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const ok = openOrDownloadVaultDocument(
                                      doc.url,
                                      doc.name,
                                      preferDownload ? 'download' : 'open'
                                    );
                                    if (!ok) {
                                      setNotice({
                                        tone: 'err',
                                        text: `Unable to open "${doc.name}". Try re-uploading as PDF, CSV, Excel, or a Google Sheet link.`,
                                      });
                                    }
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  {preferDownload ? (
                                    <>
                                      <Download className="w-3 h-3" aria-hidden="true" />
                                      <span>Download</span>
                                    </>
                                  ) : (
                                    <>
                                      <span>Open</span>
                                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                                    </>
                                  )}
                                </button>
                                {!preferDownload && !isExternalHttp && (
                                  <button
                                    type="button"
                                    aria-label={`Download ${doc.name}`}
                                    title={`Download ${doc.name}`}
                                    onClick={() => openOrDownloadVaultDocument(doc.url, doc.name, 'download')}
                                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer"
                                  >
                                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </>
                            )}
                            {isConfirmingDelete ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteVaultDoc(pal, doc)}
                                  className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px] cursor-pointer"
                                >
                                  Remove
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDocKey(null)}
                                  className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-[11px] cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                aria-label={`Delete ${doc.name}`}
                                title={`Delete ${doc.name}`}
                                onClick={() => setConfirmDeleteDocKey(docKey)}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 hover:text-white cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
