import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  DollarSign,
  Download,
  History,
  Loader2,
  Receipt,
  Search,
  Sparkles,
  Split,
  Store,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import {
  ensureSoldDate,
  getBaseSku,
  getItemRootId,
  type AuditLog,
  type BoothDisambiguationResult,
  type PalletItem,
  type SalesExpenseEntry,
  type SalesMatchItem,
} from '../../types';
import {
  applyConfirmedSalesMatches,
  buildLedgerEntryForCommitMode,
  buildSaleRowFingerprint,
  checkDuplicateStatement,
  computeSalesDiscrepancies,
  detectLedgerBoothWithDisambiguation,
  isHardcopyReceiptCsv,
  matchSalesToInventory,
  parseHardcopyReceiptCsv,
  parseSalesLedgerCSV,
  type ParsedHardcopyReceipt,
  type ParsedSalesLedgerResult,
  type ReconcileCommitMode,
} from '../../utils/salesMatcher';
import {
  archiveSalesReconciliationHardCopy,
  buildReconciliationReceiptCsv,
  downloadArchivedSalesFile,
  fetchSalesArchiveIndex,
} from '../../utils/salesArchiveHelper';
import { downloadCsvReport } from '../../utils/reportExporter';
import {
  formatBoothOptionLabel,
  formatBoothShortLabel,
  normalizeBoothNumber,
} from '../../utils/storeDirectory';
import { matchSalesWithAi } from '../../services/geminiService';
import { getRenderableImageSrc, parseImageUrls } from '../../utils/imageUtils';

interface SalesReconcileModalProps {
  isOpen: boolean;
  initialTab?: 'reconcile' | 'cash_sale' | 'history';
  onClose: () => void;
}

function formatTs(iso?: string): string {
  if (!iso) return 'Unknown date';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function SalesReconcileModal({
  isOpen,
  initialTab = 'reconcile',
  onClose,
}: SalesReconcileModalProps) {
  const {
    items,
    salesLedger,
    stores,
    settings,
    salesAliases,
    reconciledFingerprints,
    commitSalesReconciliation,
    deleteSalesExpenseEntry,
    upsertStore,
    createSnapshot,
  } = useInventory();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<'reconcile' | 'cash_sale' | 'history'>(initialTab);
  const [step, setStep] = useState<'upload' | 'disambiguate' | 'receipt_preview' | 'review' | 'success'>('upload');

  const [fileName, setFileName] = useState<string>('');
  const [rawCsvText, setRawCsvText] = useState<string>('');
  const [parsedLedger, setParsedLedger] = useState<ParsedSalesLedgerResult | null>(null);
  const [disambigResult, setDisambigResult] = useState<BoothDisambiguationResult | null>(null);
  const [hardcopyReceipt, setHardcopyReceipt] = useState<ParsedHardcopyReceipt | null>(null);

  const [selectedBooth, setSelectedBooth] = useState<string>(
    settings.preferredBoothNumber || '713-CRA'
  );
  const [customBooth, setCustomBooth] = useState<string>('');
  const [allowLegacy713Alias, setAllowLegacy713Alias] = useState<boolean>(true);
  const [includeCsvRent, setIncludeCsvRent] = useState<boolean>(true);
  const [commitMode, setCommitMode] = useState<ReconcileCommitMode>('full');

  const [matchItems, setMatchItems] = useState<SalesMatchItem[]>([]);
  const [filterStatus, setFilterStatus] = useState<'all' | 'high' | 'review' | 'unmatched'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showDiscrepancies, setShowDiscrepancies] = useState<boolean>(true);
  const [editingSaleId, setEditingSaleId] = useState<string | null>(null);
  const [pickerSearch, setPickerSearch] = useState<string>('');

  const [isAiMatching, setIsAiMatching] = useState<boolean>(false);
  const [isCommitting, setIsCommitting] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'ok' | 'err'; text: string } | null>(null);
  const [committedResult, setCommittedResult] = useState<{
    entry: SalesExpenseEntry;
    receiptCsv: string;
    soldUnits: number;
    mode: ReconcileCommitMode;
  } | null>(null);

  // Direct Cash Sale state
  const [cashMode, setCashMode] = useState<'active_stock' | 'memo'>('active_stock');
  const [cashSearch, setCashSearch] = useState<string>('');
  const [selectedCashItemId, setSelectedCashItemId] = useState<string>('');
  const [cashCustomName, setCashCustomName] = useState<string>('');
  const [cashQty, setCashQty] = useState<string>('1');
  const [cashUnitPrice, setCashUnitPrice] = useState<string>('');
  const [cashChannel, setCashChannel] = useState<string>('Direct Cash');
  const [cashDate, setCashDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [cashBooth, setCashBooth] = useState<string>(settings.preferredBoothNumber || '713-CRA');
  const [cashNotes, setCashNotes] = useState<string>('');

  // History state
  const [historyFilter, setHistoryFilter] = useState<
    'all' | 'csv_reconciliation' | 'cash_sale' | 'monthly_statement' | 'manual_expense'
  >('all');
  const [historyBoothFilter, setHistoryBoothFilter] = useState<string>('ALL');
  const [historySearch, setHistorySearch] = useState<string>('');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [archiveIds, setArchiveIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setNotice(null);
    setConfirmDeleteId(null);
    void fetchSalesArchiveIndex().then((idx) => {
      const map: Record<string, boolean> = {};
      Object.keys(idx).forEach((k) => {
        map[k] = true;
      });
      setArchiveIds(map);
    });
  }, [isOpen, initialTab]);

  const resolvedBooth = useMemo(() => {
    if (selectedBooth === '__CUSTOM__') return normalizeBoothNumber(customBooth);
    if (selectedBooth === 'UNASSIGNED') return '';
    return normalizeBoothNumber(selectedBooth);
  }, [selectedBooth, customBooth]);

  const duplicateCheck = useMemo(() => {
    if (step !== 'review' || !parsedLedger) return { isDuplicate: false as const };
    return checkDuplicateStatement(salesLedger, {
      statementMonth: parsedLedger.statementMonth,
      boothNumber: resolvedBooth || undefined,
      fileName,
    });
  }, [step, parsedLedger, salesLedger, resolvedBooth, fileName]);

  const effectiveTotals = useMemo(() => {
    if (!parsedLedger) {
      return {
        totalGrossSales: 0,
        totalCcFees: 0,
        totalConsFees: 0,
        totalCommFees: 0,
        totalRentExpenses: 0,
        totalOtherExpenses: 0,
        vipFee: 0,
        totalNetPayout: 0,
        itemSalesCount: 0,
      };
    }
    const rent = includeCsvRent ? parsedLedger.totalRentExpenses : 0;
    const net =
      parsedLedger.totalGrossSales -
      (parsedLedger.totalCcFees +
        parsedLedger.totalConsFees +
        parsedLedger.totalCommFees +
        rent +
        parsedLedger.vipFee +
        parsedLedger.totalOtherExpenses);
    return {
      totalGrossSales: parsedLedger.totalGrossSales,
      totalCcFees: parsedLedger.totalCcFees,
      totalConsFees: parsedLedger.totalConsFees,
      totalCommFees: parsedLedger.totalCommFees,
      totalRentExpenses: rent,
      totalOtherExpenses: parsedLedger.totalOtherExpenses,
      vipFee: parsedLedger.vipFee,
      totalNetPayout: Math.round(net * 100) / 100,
      itemSalesCount: parsedLedger.itemSalesCount,
    };
  }, [parsedLedger, includeCsvRent]);

  const discrepancies = useMemo(() => {
    if (!parsedLedger) return null;
    return computeSalesDiscrepancies({
      matchItems,
      inventoryItems: items,
      parsedLedger: {
        ...parsedLedger,
        totalNetPayout: effectiveTotals.totalNetPayout,
      },
      targetBoothNumber: resolvedBooth || undefined,
    });
  }, [parsedLedger, matchItems, items, effectiveTotals.totalNetPayout, resolvedBooth]);

  const runMatchingForBooth = (
    ledger: ParsedSalesLedgerResult,
    targetBooth: string,
    legacyAlias: boolean
  ) => {
    const rawMatches = matchSalesToInventory(
      ledger.rows,
      items,
      salesAliases,
      targetBooth || undefined,
      { allowLegacy713Alias: legacyAlias }
    );

    const remainingFp: Record<string, number> = { ...reconciledFingerprints };
    let skipped = 0;
    const annotated = rawMatches.map((m) => {
      const fp = buildSaleRowFingerprint(m.saleRow, targetBooth || undefined);
      if ((remainingFp[fp] || 0) > 0) {
        remainingFp[fp] -= 1;
        skipped += 1;
        return {
          ...m,
          userDecision: 'ignore' as const,
          matchReason: `Already reconciled in prior upload — auto-skipped (${m.matchReason})`,
        };
      }
      return m;
    });

    setMatchItems(annotated);
    if (skipped > 0) {
      setNotice({
        tone: 'info',
        text: `Auto-skipped ${skipped} row(s) matching prior reconciled fingerprints to prevent double-deduction.`,
      });
    }
  };

  const processCsvText = (csvText: string, name: string) => {
    setFileName(name);
    setRawCsvText(csvText);
    setNotice(null);
    setCommitMode('full');
    setIncludeCsvRent(true);
    setHardcopyReceipt(null);

    // 1. Hard-copy receipt guard: strictly read-only preview, never deducts inventory
    if (isHardcopyReceiptCsv(csvText, name)) {
      const parsedReceipt = parseHardcopyReceiptCsv(csvText);
      setHardcopyReceipt(parsedReceipt);
      setStep('receipt_preview');
      return;
    }

    // 2. Parse Trader Bucks CSV ledger
    const parsed = parseSalesLedgerCSV(csvText, name);
    setParsedLedger(parsed);

    // 3. Detect booth + multi-location disambiguation
    const disamb = detectLedgerBoothWithDisambiguation(csvText, name, stores);
    setDisambigResult(disamb);

    if (disamb.needsDisambiguation) {
      setSelectedBooth(disamb.candidateBooths[0] || '713-CRA');
      setStep('disambiguate');
      return;
    }

    const initialBooth =
      normalizeBoothNumber(disamb.resolvedBooth) ||
      settings.preferredBoothNumber ||
      '713-CRA';
    setSelectedBooth(initialBooth);
    const defaultLegacy = initialBooth.toLowerCase() === '713-cra' || initialBooth === '713';
    setAllowLegacy713Alias(defaultLegacy);
    runMatchingForBooth(parsed, initialBooth, defaultLegacy);
    setStep('review');
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    processCsvText(text, file.name);
  };

  const handleConfirmDisambiguation = () => {
    if (!parsedLedger) return;
    const target = resolvedBooth;
    const isCra = target.toLowerCase() === '713-cra' || target === '713';
    setAllowLegacy713Alias(isCra);
    runMatchingForBooth(parsedLedger, target, isCra);
    setStep('review');
  };

  const handleBoothChangeInReview = (nextBoothVal: string, nextLegacy?: boolean) => {
    setSelectedBooth(nextBoothVal);
    if (!parsedLedger) return;
    const target =
      nextBoothVal === '__CUSTOM__'
        ? normalizeBoothNumber(customBooth)
        : nextBoothVal === 'UNASSIGNED'
          ? ''
          : normalizeBoothNumber(nextBoothVal);
    const legacy = nextLegacy ?? allowLegacy713Alias;
    runMatchingForBooth(parsedLedger, target, legacy);
  };

  const handleRunGeminiAiMatch = async () => {
    if (!settings.geminiApiKey?.trim()) {
      setNotice({
        tone: 'info',
        text: 'Add a free Gemini API key in Settings to enable optional AI match boost.',
      });
      return;
    }
    const candidates = matchItems.filter(
      (m) =>
        m.confidence < 75 &&
        !(m.userDecision === 'ignore' && m.matchReason.includes('Already reconciled'))
    );
    if (candidates.length === 0) {
      setNotice({ tone: 'info', text: 'All sale rows are already matched cleanly.' });
      return;
    }

    setIsAiMatching(true);
    setNotice(null);
    try {
      const scopedPool = items.filter((it) => {
        if (it.status !== 'Active') return false;
        if (!resolvedBooth) return true;
        const b = normalizeBoothNumber(it.boothNumber);
        if (!b) return true;
        return resolvedBooth.toLowerCase() === b.toLowerCase() || (allowLegacy713Alias && b === '713' && resolvedBooth.toLowerCase() === '713-cra');
      });

      const res = await matchSalesWithAi(
        candidates.map((c) => c.saleRow),
        scopedPool,
        {
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
        }
      );
      if (!res.ok) {
        setNotice({ tone: 'err', text: res.message });
        return;
      }

      const bySaleId = new Map(res.matches.map((m) => [m.saleId, m]));
      const byItemId = new Map(scopedPool.map((it) => [it.id, it]));
      let boosted = 0;

      setMatchItems((prev) =>
        prev.map((m) => {
          const hit = bySaleId.get(m.id);
          if (hit?.matchedItemId && byItemId.has(hit.matchedItemId)) {
            boosted++;
            const item = byItemId.get(hit.matchedItemId)!;
            return {
              ...m,
              matchedItem: item,
              confidence: hit.confidence,
              matchLevel: hit.confidence >= 80 ? 'high' : 'medium',
              matchReason: `Gemini AI (${res.modelUsed}): ${hit.reasoning}`,
              userDecision: hit.confidence >= 60 ? 'confirm' : 'ignore',
              saveAsAlias: true,
            };
          }
          return m;
        })
      );

      setNotice({
        tone: 'ok',
        text: `Gemini AI boosted ${boosted} sale row match(es).`,
      });
    } finally {
      setIsAiMatching(false);
    }
  };

  const handleAssignItem = (saleId: string, item: PalletItem | null) => {
    setMatchItems((prev) =>
      prev.map((m) =>
        m.id === saleId
          ? {
              ...m,
              matchedItem: item,
              overrideItemId: item?.id,
              confidence: item ? 100 : 0,
              matchLevel: item ? 'high' : 'none',
              matchReason: item ? 'Manually Assigned' : 'Unassigned',
              userDecision: item ? 'confirm' : 'ignore',
              saveAsAlias: Boolean(item),
            }
          : m
      )
    );
    setEditingSaleId(null);
  };

  const handleSplitSaleRow = (saleId: string) => {
    setMatchItems((prev) => {
      const idx = prev.findIndex((m) => m.id === saleId);
      if (idx === -1) return prev;
      const target = prev[idx];
      const count = Math.min(25, Math.max(1, Math.floor(target.saleRow.qty || 1)));
      if (count <= 1) return prev;

      const splitAmt = (total: number, i: number) => {
        const base = Math.round((total / count) * 100) / 100;
        return i === count - 1
          ? Math.round((total - base * (count - 1)) * 100) / 100
          : base;
      };

      const splits: SalesMatchItem[] = Array.from({ length: count }, (_, i) => ({
        ...target,
        id: `${target.id}-unit-${i + 1}`,
        saleRow: {
          ...target.saleRow,
          id: `${target.saleRow.id}-unit-${i + 1}`,
          qty: 1,
          transactionAmount: splitAmt(target.saleRow.transactionAmount, i),
          ccFee: splitAmt(target.saleRow.ccFee, i),
          consFee: splitAmt(target.saleRow.consFee, i),
          commFee: splitAmt(target.saleRow.commFee, i),
          netAmount: splitAmt(target.saleRow.netAmount, i),
        },
        matchedItem: i === 0 ? target.matchedItem : null,
        confidence: i === 0 ? target.confidence : 0,
        matchLevel: i === 0 ? target.matchLevel : 'none',
        matchReason: i === 0 ? target.matchReason : `Split unit ${i + 1} of ${count}`,
        userDecision: i === 0 && target.matchedItem ? target.userDecision : 'ignore',
      }));

      const next = [...prev];
      next.splice(idx, 1, ...splits);
      return next;
    });
  };

  const handleCommitReconciliation = async () => {
    if (!parsedLedger) return;
    const confirmed = matchItems.filter(
      (m) => m.userDecision === 'confirm' && (m.overrideItemId || m.matchedItem)
    );
    const shouldDeductInventory = commitMode !== 'totals_only';
    if (shouldDeductInventory && confirmed.length === 0) {
      setNotice({
        tone: 'err',
        text: 'Confirm at least one matched item (or switch to Financials Only if stock is already deducted).',
      });
      return;
    }

    setIsCommitting(true);
    setNotice(null);
    try {
      await createSnapshot(`Before Sales Reconcile (${fileName || 'CSV'})`, false);
      const nowIso = new Date().toISOString();

      if (resolvedBooth) {
        await upsertStore({ boothNumber: resolvedBooth });
      }

      const applied = shouldDeductInventory
        ? applyConfirmedSalesMatches({
            inventoryItems: items,
            matchItems: confirmed,
            batchName: fileName || 'Trader Bucks CSV',
            targetBoothNumber: resolvedBooth || undefined,
            nowIso,
          })
        : { updatedItems: [], newItems: [], soldUnitsCommitted: 0 };

      const newAliases: Record<string, string> = {};
      const receiptItemRows = confirmed.map((m) => {
        const item =
          items.find((it) => it.id === (m.overrideItemId || m.matchedItem?.id)) ||
          m.matchedItem!;
        if (m.saveAsAlias && m.saleRow.description) {
          newAliases[m.saleRow.description.trim().toLowerCase()] = item.id;
        }
        return {
          date: m.saleRow.rawDate,
          sku: item.sku,
          itemName: item.name,
          csvDescription: m.saleRow.description,
          qty: m.saleRow.qty,
          unitPrice: m.saleRow.unitPrice,
          grossAmount: m.saleRow.transactionAmount,
          netAmount: m.saleRow.netAmount,
          channelOrNote: resolvedBooth ? `Booth #${resolvedBooth}` : '',
        };
      });

      const receiptLines = receiptItemRows.map(
        (r) => `${r.qty}x [${r.sku}] ${r.itemName} — $${r.grossAmount.toFixed(2)}`
      );

      const candidateLedgerEntry: SalesExpenseEntry = {
        id: `recon-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        batchName: fileName || 'Trader Bucks Sales Ledger',
        dateReconciled: nowIso,
        sourceType: 'csv_reconciliation',
        ...(resolvedBooth ? { boothNumber: resolvedBooth } : {}),
        ...(parsedLedger.statementMonth ? { statementMonth: parsedLedger.statementMonth } : {}),
        totalGrossSales: effectiveTotals.totalGrossSales,
        totalCcFees: effectiveTotals.totalCcFees,
        totalConsFees: effectiveTotals.totalConsFees,
        totalCommFees: effectiveTotals.totalCommFees,
        totalRentExpenses: effectiveTotals.totalRentExpenses,
        vipFee: effectiveTotals.vipFee,
        totalOtherExpenses: effectiveTotals.totalOtherExpenses,
        totalNetPayout: effectiveTotals.totalNetPayout,
        statementFileName: fileName || undefined,
        itemSalesCount: effectiveTotals.itemSalesCount,
        matchedCount: confirmed.length,
        notes: receiptLines.join('\n'),
      };

      const ledgerEntryToSave = buildLedgerEntryForCommitMode({
        mode: commitMode,
        candidateEntry: candidateLedgerEntry,
        existingEntry: duplicateCheck.isDuplicate ? duplicateCheck.existingEntry : undefined,
        confirmedCount: confirmed.length,
        receiptLines,
      });

      const receiptTargetEntry = ledgerEntryToSave || candidateLedgerEntry;

      const changedOriginalItems = applied.updatedItems.filter((u) => {
        const orig = items.find((o) => o.id === u.id);
        return !orig || JSON.stringify(orig) !== JSON.stringify(u);
      });

      const auditLog: AuditLog | undefined =
        applied.soldUnitsCommitted > 0
          ? {
              id: `audit-sales-${Date.now()}`,
              palletId: 'master-dashboard',
              date: nowIso,
              itemsScanned: confirmed.length,
              itemsLost: 0,
              itemsStolen: 0,
              ...(resolvedBooth ? { boothNumber: resolvedBooth } : {}),
              notes:
                commitMode === 'inventory_only'
                  ? `Inventory-only reconciliation "${receiptTargetEntry.batchName}": ${applied.soldUnitsCommitted} unit(s) marked Sold (financials untouched).`
                  : `Sales reconciliation "${receiptTargetEntry.batchName}": ${applied.soldUnitsCommitted} unit(s) marked Sold ($${effectiveTotals.totalGrossSales.toFixed(2)} gross, $${effectiveTotals.totalNetPayout.toFixed(2)} net).`,
            }
          : undefined;

      await commitSalesReconciliation({
        updatedItems: changedOriginalItems,
        newItems: applied.newItems,
        ledgerEntry: ledgerEntryToSave,
        checkpointLabel: receiptTargetEntry.batchName,
        newAliases,
        reconciledRows: shouldDeductInventory
          ? {
              rows: confirmed.map((m) => m.saleRow),
              boothNumber: resolvedBooth,
            }
          : undefined,
        auditLog,
      });

      const receiptCsv = buildReconciliationReceiptCsv(receiptTargetEntry, receiptItemRows);
      await archiveSalesReconciliationHardCopy({
        ledgerEntry: receiptTargetEntry,
        rawCsv: rawCsvText,
        receiptCsv,
        receiptLines,
      });

      setCommittedResult({
        entry: receiptTargetEntry,
        receiptCsv,
        soldUnits: applied.soldUnitsCommitted,
        mode: commitMode,
      });
      setStep('success');
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to save reconciliation.',
      });
    } finally {
      setIsCommitting(false);
    }
  };

  // Direct Cash Sale handler ($0 fees)
  const activeCashItems = useMemo(() => {
    const q = cashSearch.trim().toLowerCase();
    return items
      .filter((i) => i.status === 'Active' && (Number(i.quantity) || 1) > 0)
      .filter((i) => {
        if (!q) return true;
        return (
          i.name.toLowerCase().includes(q) ||
          i.sku.toLowerCase().includes(q) ||
          (i.boothNumber || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 40);
  }, [items, cashSearch]);

  const selectedCashItem = useMemo(
    () => items.find((i) => i.id === selectedCashItemId) || null,
    [items, selectedCashItemId]
  );

  const handleCommitCashSale = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Math.max(1, parseInt(cashQty || '1', 10) || 1);
    const unitPrice = Math.max(0, parseFloat(cashUnitPrice || '0') || 0);
    if (cashMode === 'active_stock' && !selectedCashItem) {
      setNotice({ tone: 'err', text: 'Select an Active inventory item first.' });
      return;
    }
    if (cashMode === 'memo' && !cashCustomName.trim()) {
      setNotice({ tone: 'err', text: 'Enter an item description.' });
      return;
    }
    if (unitPrice <= 0) {
      setNotice({ tone: 'err', text: 'Enter a unit cash price greater than $0.' });
      return;
    }

    setIsCommitting(true);
    setNotice(null);
    try {
      const nowIso = new Date().toISOString();
      const saleIso = cashDate ? `${cashDate}T12:00:00.000Z` : nowIso;
      const cleanBooth = normalizeBoothNumber(cashBooth);
      if (cleanBooth) await upsertStore({ boothNumber: cleanBooth });

      const gross = Math.round(qty * unitPrice * 100) / 100;
      const itemLabel =
        cashMode === 'active_stock' ? selectedCashItem!.name : cashCustomName.trim();

      const updatedItems: PalletItem[] = [];
      const newItems: PalletItem[] = [];

      if (cashMode === 'active_stock' && selectedCashItem) {
        const curQty = Math.max(1, Number(selectedCashItem.quantity) || 1);
        const soldQty = Math.min(qty, curQty);
        const baseSku = getBaseSku(selectedCashItem.sku);
        const rootId =
          selectedCashItem.rootId || getItemRootId(selectedCashItem) || selectedCashItem.id;

        if (curQty <= soldQty) {
          updatedItems.push(
            ensureSoldDate(
              {
                ...selectedCashItem,
                rootId,
                status: 'Sold',
                sku: `${baseSku}-SOLD`,
                soldPrice: unitPrice,
                dateUpdated: nowIso,
                auditNotes: `${selectedCashItem.auditNotes ? `${selectedCashItem.auditNotes} | ` : ''}${cashChannel} sale on ${cashDate} @ $${unitPrice.toFixed(2)}`,
              },
              saleIso
            )
          );
        } else {
          updatedItems.push({
            ...selectedCashItem,
            quantity: curQty - soldQty,
            dateUpdated: nowIso,
          });
          newItems.push(
            ensureSoldDate(
              {
                ...selectedCashItem,
                id: `${rootId}-sold-${Date.now().toString(36)}`,
                rootId,
                sku: `${baseSku}-SOLD`,
                quantity: soldQty,
                status: 'Sold',
                soldPrice: unitPrice,
                dateUpdated: nowIso,
                auditNotes: `${cashChannel} sale (${soldQty} unit) on ${cashDate} @ $${unitPrice.toFixed(2)}`,
              },
              saleIso
            )
          );
        }
      }

      const ledgerEntry: SalesExpenseEntry = {
        id: `cash-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        batchName: `Cash Sale: ${itemLabel}`,
        dateReconciled: saleIso,
        sourceType: 'csv_reconciliation',
        ...(cleanBooth ? { boothNumber: cleanBooth } : {}),
        statementMonth: saleIso.slice(0, 7),
        totalGrossSales: gross,
        totalCcFees: 0,
        totalConsFees: 0,
        totalCommFees: 0,
        totalRentExpenses: 0,
        vipFee: 0,
        totalOtherExpenses: 0,
        totalNetPayout: gross,
        itemSalesCount: qty,
        matchedCount: cashMode === 'active_stock' ? 1 : 0,
        notes: [
          `${qty}x ${selectedCashItem ? `[${selectedCashItem.sku}] ` : ''}${itemLabel} — $${gross.toFixed(2)} (${cashChannel}, $0 fees)`,
          cashNotes.trim(),
        ]
          .filter(Boolean)
          .join('\n'),
      };

      await commitSalesReconciliation({
        updatedItems,
        newItems,
        ledgerEntry,
      });

      const receiptCsv = buildReconciliationReceiptCsv(ledgerEntry, [
        {
          date: cashDate,
          sku: selectedCashItem?.sku || '',
          itemName: itemLabel,
          csvDescription: cashChannel,
          qty,
          unitPrice,
          grossAmount: gross,
          netAmount: gross,
          channelOrNote: cashNotes.trim() || '$0 fees',
        },
      ]);
      await archiveSalesReconciliationHardCopy({
        ledgerEntry,
        receiptCsv,
        receiptLines: [ledgerEntry.notes || itemLabel],
      });

      setSelectedCashItemId('');
      setCashCustomName('');
      setCashQty('1');
      setCashUnitPrice('');
      setCashNotes('');
      setNotice({
        tone: 'ok',
        text: `Recorded ${cashChannel} sale: ${qty}x "${itemLabel}" ($${gross.toFixed(2)} net, $0 fees).`,
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to record cash sale.',
      });
    } finally {
      setIsCommitting(false);
    }
  };

  // Filtered matches in Review
  const filteredMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return matchItems.filter((m) => {
      if (filterStatus === 'high' && m.matchLevel !== 'high') return false;
      if (filterStatus === 'review' && m.matchLevel !== 'medium') return false;
      if (
        filterStatus === 'unmatched' &&
        (m.matchLevel === 'high' || m.matchLevel === 'medium')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        m.saleRow.description.toLowerCase().includes(q) ||
        (m.matchedItem?.name || '').toLowerCase().includes(q) ||
        (m.matchedItem?.sku || '').toLowerCase().includes(q)
      );
    });
  }, [matchItems, filterStatus, searchQuery]);

  // History list
  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return salesLedger.filter((e) => {
      const isCash = /^cash sale:/i.test((e.batchName || '').trim());
      if (historyFilter === 'cash_sale' && !isCash) return false;
      if (
        historyFilter === 'csv_reconciliation' &&
        (e.sourceType !== 'csv_reconciliation' || isCash)
      ) {
        return false;
      }
      if (historyFilter === 'monthly_statement' && e.sourceType !== 'monthly_statement') {
        return false;
      }
      if (historyFilter === 'manual_expense' && e.sourceType !== 'manual_expense') return false;

      if (historyBoothFilter !== 'ALL') {
        const b = normalizeBoothNumber(e.boothNumber);
        if (historyBoothFilter === 'UNASSIGNED') {
          if (b) return false;
        } else if (!b || b.toLowerCase() !== historyBoothFilter.toLowerCase()) {
          return false;
        }
      }

      if (q) {
        const hay = `${e.batchName || ''} ${e.boothNumber || ''} ${e.statementMonth || ''} ${e.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [salesLedger, historyFilter, historyBoothFilter, historySearch]);

  const pickerCandidates = useMemo(() => {
    if (!editingSaleId) return [];
    const target = matchItems.find((m) => m.id === editingSaleId);
    const targetPrice = target?.saleRow.unitPrice || 0;
    const q = pickerSearch.trim().toLowerCase();

    return [...items]
      .filter((it) => {
        if (!q) return true;
        return (
          it.name.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          (it.modelNumber || '').toLowerCase().includes(q) ||
          String(it.resaleValue || '').includes(q.replace(/^\$/, ''))
        );
      })
      .sort((a, b) => {
        if (a.status === 'Active' && b.status !== 'Active') return -1;
        if (b.status === 'Active' && a.status !== 'Active') return 1;
        return (
          Math.abs((a.resaleValue || 0) - targetPrice) -
          Math.abs((b.resaleValue || 0) - targetPrice)
        );
      })
      .slice(0, 30);
  }, [editingSaleId, matchItems, items, pickerSearch]);

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="sales-reconcile-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => {
        if (e.target === dialogRef.current) {
          const rect = dialogRef.current.getBoundingClientRect();
          if (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          ) {
            onClose();
          }
        }
      }}
      className="m-auto w-[min(100dvw-0.75rem,72rem)] max-h-[94dvh] rounded-2xl border border-cyan-500/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 h-full min-w-0">
        {/* Modal Header */}
        <header className="px-4 sm:px-6 py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-lime-500/15 border border-lime-400/30 text-lime-300 shrink-0">
              <DollarSign className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1
                id="sales-reconcile-modal-title"
                className="text-base sm:text-lg font-bold text-white truncate"
              >
                Sales Reconciliation &amp; Cash Checkout
              </h1>
              <p className="text-xs text-slate-400 truncate">
                Trader Bucks CSV ledger matching, discrepancy checks, $0-fee cash sales, &amp; hard-copy receipts
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="touch-target p-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Close Sales Reconciliation"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        {/* 3 Primary Tabs */}
        <div
          role="tablist"
          aria-label="Sales reconciliation modes"
          className="px-4 sm:px-6 py-2.5 bg-[#0f172a] border-b border-slate-800 flex items-center gap-1.5 overflow-x-auto shrink-0"
        >
          {(
            [
              { id: 'reconcile', label: 'Trader Bucks CSV Reconcile', icon: UploadCloud },
              { id: 'cash_sale', label: 'Direct Cash / Off-Booth ($0 Fees)', icon: Banknote },
              { id: 'history', label: `Sales History (${salesLedger.length})`, icon: History },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const selected = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setNotice(null);
                  setActiveTab(t.id);
                }}
                className={`flex-none px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer whitespace-nowrap ${
                  selected
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                    : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
          {notice && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                notice.tone === 'err'
                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                  : notice.tone === 'ok'
                    ? 'bg-lime-500/15 border-lime-400/40 text-lime-200'
                    : 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
              }`}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="p-1 text-current cursor-pointer"
                aria-label="Dismiss notice"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* TAB 1: TRADER BUCKS CSV RECONCILE */}
          {activeTab === 'reconcile' && (
            <>
              {step === 'upload' && (
                <div className="space-y-4">
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      void handleFileChange(e.dataTransfer.files?.[0]);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className="border-2 border-dashed border-cyan-500/40 hover:border-cyan-400 bg-[#11182c] rounded-2xl p-8 sm:p-10 text-center space-y-3 cursor-pointer transition-colors"
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.txt"
                      className="hidden"
                      onChange={(e) => {
                        void handleFileChange(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <div className="inline-flex p-3 rounded-2xl bg-cyan-500/15 text-cyan-300 border border-cyan-400/30">
                      <UploadCloud className="w-8 h-8" aria-hidden="true" />
                    </div>
                    <div className="text-sm font-bold text-white">
                      Drop Trader Bucks Monthly Vendor CSV here or{' '}
                      <span className="text-cyan-300 underline">browse files</span>
                    </div>
                    <p className="text-xs text-slate-400 max-w-lg mx-auto">
                      Handles repeated mid-file headers, mojibake, negative currency formats, Rent
                      Payments, VIP Fees, and routes `_hardcopy_receipt.csv` files safely to
                      read-only preview.
                    </p>
                  </div>
                </div>
              )}

              {/* HARD-COPY RECEIPT READ-ONLY PREVIEW */}
              {step === 'receipt_preview' && hardcopyReceipt && (
                <div className="bg-[#11182c] border border-amber-400/40 rounded-2xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-200 text-[11px] font-bold uppercase">
                        Read-Only Hard-Copy Receipt Preview (Zero Stock Deduction)
                      </span>
                      <h2 className="text-base font-bold text-white mt-1">
                        {hardcopyReceipt.batchName}
                      </h2>
                      <p className="text-xs text-slate-400">
                        Recorded: {hardcopyReceipt.dateRecorded || 'N/A'} · Type:{' '}
                        {hardcopyReceipt.recordType}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStep('upload')}
                      className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
                    >
                      Upload Different CSV
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Gross Sales</div>
                      <div className="text-base font-bold text-white">
                        ${hardcopyReceipt.grossSales.toFixed(2)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">CC + Cons Fees</div>
                      <div className="text-base font-bold text-rose-300">
                        -${(hardcopyReceipt.ccFees + hardcopyReceipt.consFees + hardcopyReceipt.commFees).toFixed(2)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Rent + Other</div>
                      <div className="text-base font-bold text-amber-300">
                        -${(hardcopyReceipt.boothRent + hardcopyReceipt.otherFees).toFixed(2)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Net Payout</div>
                      <div className="text-base font-bold text-lime-300">
                        ${hardcopyReceipt.netPayout.toFixed(2)}
                      </div>
                    </div>
                  </div>

                  <div className="overflow-x-auto border border-slate-800 rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-900 text-slate-300">
                        <tr>
                          <th className="p-2.5">Date</th>
                          <th className="p-2.5">SKU</th>
                          <th className="p-2.5">Item</th>
                          <th className="p-2.5 text-right">Qty</th>
                          <th className="p-2.5 text-right">Gross</th>
                          <th className="p-2.5 text-right">Net</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {hardcopyReceipt.items.map((row, idx) => (
                          <tr key={idx}>
                            <td className="p-2.5 text-slate-400 whitespace-nowrap">{row.saleDate}</td>
                            <td className="p-2.5 font-mono text-cyan-300">{row.sku || '—'}</td>
                            <td className="p-2.5 text-white">{row.inventoryItem || row.registerDescription}</td>
                            <td className="p-2.5 text-right">{row.qty}</td>
                            <td className="p-2.5 text-right">${row.grossSale.toFixed(2)}</td>
                            <td className="p-2.5 text-right text-lime-300">${row.netAfterItemFees.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* MULTI-LOCATION BOOTH DISAMBIGUATION PROMPT */}
              {step === 'disambiguate' && disambigResult && (
                <div className="bg-[#11182c] border border-amber-400/50 rounded-2xl p-5 space-y-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-6 h-6 text-amber-300 shrink-0" aria-hidden="true" />
                    <div>
                      <h2 className="text-base font-bold text-white">
                        Select Target Store / Booth Location
                      </h2>
                      <p className="text-xs text-slate-300 mt-1">{disambigResult.reason}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(disambigResult.candidateBooths.length > 0
                      ? disambigResult.candidateBooths
                      : stores.map((s) => s.boothNumber)
                    ).map((boothCode) => (
                      <button
                        key={boothCode}
                        type="button"
                        onClick={() => setSelectedBooth(boothCode)}
                        className={`p-3 rounded-xl border text-left text-xs font-bold cursor-pointer ${
                          selectedBooth === boothCode
                            ? 'bg-cyan-500/20 border-cyan-400 text-cyan-100'
                            : 'bg-slate-900 border-slate-700 text-slate-300'
                        }`}
                      >
                        {formatBoothOptionLabel(boothCode, stores)}
                      </button>
                    ))}
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setStep('upload')}
                      className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmDisambiguation}
                      className="px-5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold cursor-pointer"
                    >
                      Continue to Match Review
                    </button>
                  </div>
                </div>
              )}

              {/* REVIEW STEP */}
              {step === 'review' && parsedLedger && (
                <div className="space-y-4">
                  {/* Duplicate Statement Guard */}
                  {duplicateCheck.isDuplicate && (
                    <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-400/50 flex flex-col gap-2.5 text-xs">
                      <div className="flex items-start gap-2 text-amber-100">
                        <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
                        <div className="space-y-0.5">
                          <div>
                            <strong>Possible Duplicate Statement:</strong>{' '}
                            {duplicateCheck.reason === 'month_and_booth'
                              ? `${parsedLedger.statementMonth} for Booth #${resolvedBooth} is already recorded.`
                              : `"${fileName}" matches an existing ledger entry.`}{' '}
                            ({duplicateCheck.existingEntry?.batchName})
                          </div>
                          {(duplicateCheck.existingEntry?.matchedCount || 0) === 0 && (
                            <p className="text-[11px] text-cyan-200">
                              The existing record has <strong>0 matched items</strong>. Choose{' '}
                              <strong>Deduct Inventory Only</strong> below to mark your sold items
                              without double-counting revenue, fees, or rent.
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setExpandedHistoryId(duplicateCheck.existingEntry?.id || null);
                            setActiveTab('history');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-900 border border-amber-400/40 text-amber-200 font-bold cursor-pointer"
                        >
                          View Existing
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCommitMode((m) => (m === 'inventory_only' ? 'full' : 'inventory_only'))
                          }
                          className={`px-3 py-1.5 rounded-lg font-bold border cursor-pointer ${
                            commitMode === 'inventory_only'
                              ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                              : 'bg-cyan-500/15 text-cyan-200 border-cyan-400/40 hover:bg-cyan-500/25'
                          }`}
                        >
                          {commitMode === 'inventory_only'
                            ? 'Inventory-Only Mode Active (Keep Financials)'
                            : 'Deduct Inventory Only (Keep Financials)'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCommitMode((m) => (m === 'totals_only' ? 'full' : 'totals_only'))
                          }
                          className={`px-3 py-1.5 rounded-lg font-bold border cursor-pointer ${
                            commitMode === 'totals_only'
                              ? 'bg-amber-400 text-slate-950 border-amber-300'
                              : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
                          }`}
                        >
                          {commitMode === 'totals_only'
                            ? 'Financials-Only Mode Active'
                            : 'Update Financials Only (No Stock Deduction)'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Booth Scope + Legacy 713 Toggle + AI Match Boost */}
                  <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0 w-full lg:w-auto">
                      <Store className="w-4 h-4 text-cyan-300 shrink-0" aria-hidden="true" />
                      <select
                        aria-label="Target booth for reconciliation"
                        value={selectedBooth}
                        onChange={(e) => handleBoothChangeInReview(e.target.value)}
                        className="min-w-0 w-full sm:w-auto max-w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white font-semibold"
                      >
                        {stores.map((s) => (
                          <option key={s.boothNumber} value={s.boothNumber}>
                            {formatBoothOptionLabel(s)}
                          </option>
                        ))}
                        <option value="UNASSIGNED">All / Unscoped</option>
                        <option value="__CUSTOM__">Custom Booth #...</option>
                      </select>

                      {selectedBooth === '__CUSTOM__' && (
                        <input
                          type="text"
                          value={customBooth}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCustomBooth(val);
                            if (parsedLedger) {
                              runMatchingForBooth(parsedLedger, normalizeBoothNumber(val), false);
                            }
                          }}
                          placeholder="e.g. 713-IND"
                          className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white w-28"
                        />
                      )}

                      {(resolvedBooth.toLowerCase() === '713-cra' || resolvedBooth === '713') && (
                        <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-[11px] font-semibold text-cyan-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allowLegacy713Alias}
                            onChange={(e) => {
                              setAllowLegacy713Alias(e.target.checked);
                              handleBoothChangeInReview(selectedBooth, e.target.checked);
                            }}
                            className="accent-cyan-400"
                          />
                          <span>713-CRA includes legacy &apos;713&apos;</span>
                        </label>
                      )}

                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeCsvRent}
                          onChange={(e) => setIncludeCsvRent(e.target.checked)}
                          className="accent-cyan-400"
                        />
                        <span>Include Rent (${parsedLedger.totalRentExpenses.toFixed(2)})</span>
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isAiMatching}
                        onClick={handleRunGeminiAiMatch}
                        className="px-3.5 py-2 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/40 text-violet-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {isAiMatching ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>Boost Matches with Gemini AI</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setStep('upload')}
                        className="px-3 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
                      >
                        Change File
                      </button>
                    </div>
                  </div>

                  {/* Financial Summary */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                    <div className="p-3 rounded-xl bg-[#11182c] border border-slate-800">
                      <div className="text-slate-400">Gross Sales</div>
                      <div className="text-base font-bold text-white">
                        ${effectiveTotals.totalGrossSales.toFixed(2)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#11182c] border border-slate-800">
                      <div className="text-slate-400">CC + Cons Fees</div>
                      <div className="text-base font-bold text-rose-300">
                        -$
                        {(
                          effectiveTotals.totalCcFees +
                          effectiveTotals.totalConsFees +
                          effectiveTotals.totalCommFees
                        ).toFixed(2)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#11182c] border border-slate-800">
                      <div className="text-slate-400">Rent + VIP</div>
                      <div className="text-base font-bold text-amber-300">
                        -$
                        {(
                          effectiveTotals.totalRentExpenses +
                          effectiveTotals.vipFee +
                          effectiveTotals.totalOtherExpenses
                        ).toFixed(2)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#11182c] border border-slate-800">
                      <div className="text-slate-400">Expected Payout</div>
                      <div className="text-base font-bold text-lime-300">
                        ${effectiveTotals.totalNetPayout.toFixed(2)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#11182c] border border-slate-800">
                      <div className="text-slate-400">Matched Rows</div>
                      <div className="text-base font-bold text-cyan-300">
                        {
                          matchItems.filter(
                            (m) => m.userDecision === 'confirm' && m.matchedItem !== null
                          ).length
                        }{' '}
                        / {matchItems.length}
                      </div>
                    </div>
                  </div>

                  {/* 5-PART DISCREPANCY REPORT */}
                  {discrepancies && (
                    <div className="bg-[#11182c] border border-slate-800 rounded-2xl overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowDiscrepancies((s) => !s)}
                        className="w-full px-4 py-3 flex items-center justify-between text-xs font-bold text-white bg-slate-900/60 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2">
                          <AlertCircle
                            className={`w-4 h-4 ${
                              discrepancies.totalIssueCount > 0
                                ? 'text-amber-300'
                                : 'text-lime-300'
                            }`}
                            aria-hidden="true"
                          />
                          <span>
                            5-Part Discrepancy Report ({discrepancies.totalIssueCount} flag
                            {discrepancies.totalIssueCount === 1 ? '' : 's'})
                          </span>
                        </span>
                        {showDiscrepancies ? (
                          <ChevronUp className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="w-4 h-4" aria-hidden="true" />
                        )}
                      </button>

                      {showDiscrepancies && (
                        <div className="p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                            <div className="font-bold text-amber-300">
                              (a) Unmatched / Ignored ({discrepancies.unmatchedRows.length})
                            </div>
                            <p className="text-slate-400">
                              {discrepancies.unmatchedRows.length === 0
                                ? 'All item sales matched.'
                                : discrepancies.unmatchedRows
                                    .slice(0, 3)
                                    .map((u) => `${u.description} ($${u.unitPrice.toFixed(2)})`)
                                    .join(' · ')}
                            </p>
                          </div>

                          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                            <div className="font-bold text-cyan-300">
                              (b) Ambiguous Price Ties ({discrepancies.ambiguousPriceTies.length})
                            </div>
                            <p className="text-slate-400">
                              {discrepancies.ambiguousPriceTies.length === 0
                                ? 'No price tie ambiguities.'
                                : discrepancies.ambiguousPriceTies
                                    .slice(0, 2)
                                    .map((t) => `${t.description} (${t.candidateNames.length} items)`)
                                    .join(' · ')}
                            </p>
                          </div>

                          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                            <div className="font-bold text-rose-300">
                              (c) Over-Sold Shortfalls ({discrepancies.oversoldShortfalls.length})
                            </div>
                            <p className="text-slate-400">
                              {discrepancies.oversoldShortfalls.length === 0
                                ? 'Sufficient active stock for all matches.'
                                : discrepancies.oversoldShortfalls
                                    .slice(0, 2)
                                    .map(
                                      (s) =>
                                        `${s.targetItemName}: need ${s.requestedQty}, have ${s.availableActiveQty}`
                                    )
                                    .join(' · ')}
                            </p>
                          </div>

                          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                            <div className="font-bold text-violet-300">
                              (d) Unit Price Variances ({discrepancies.unitPriceVariances.length})
                            </div>
                            <p className="text-slate-400">
                              {discrepancies.unitPriceVariances.length === 0
                                ? 'All unit prices match asking price.'
                                : discrepancies.unitPriceVariances
                                    .slice(0, 2)
                                    .map(
                                      (v) =>
                                        `${v.targetItemName}: $${v.saleUnitPrice.toFixed(2)} vs $${v.catalogAskingPrice.toFixed(2)}`
                                    )
                                    .join(' · ')}
                            </p>
                          </div>

                          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1 md:col-span-2">
                            <div className="font-bold text-lime-300">
                              (e) Statement Payout Math Check
                            </div>
                            <p className="text-slate-300">
                              Expected Operating Payout:{' '}
                              <strong>
                                ${discrepancies.statementPayoutVariance.expectedPayout.toFixed(2)}
                              </strong>
                              {discrepancies.statementPayoutVariance.hasTotalRow &&
                              discrepancies.statementPayoutVariance.csvImpliedOperatingPayout !==
                                null
                                ? ` · CSV Implied Operating Payout: $${discrepancies.statementPayoutVariance.csvImpliedOperatingPayout.toFixed(2)} (Variance: $${discrepancies.statementPayoutVariance.variance.toFixed(2)})`
                                : ' · No TOTAL row in CSV'}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Match Review Filters */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { id: 'all', label: `All (${matchItems.length})` },
                          {
                            id: 'high',
                            label: `High (${matchItems.filter((m) => m.matchLevel === 'high').length})`,
                          },
                          {
                            id: 'review',
                            label: `Needs Review (${matchItems.filter((m) => m.matchLevel === 'medium').length})`,
                          },
                          {
                            id: 'unmatched',
                            label: `Unmatched (${matchItems.filter((m) => m.matchLevel !== 'high' && m.matchLevel !== 'medium').length})`,
                          },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setFilterStatus(f.id)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
                            filterStatus === f.id
                              ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                              : 'bg-slate-900 border-slate-800 text-slate-400'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>

                    <div className="relative sm:w-64">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search sales rows..."
                        className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                    </div>
                  </div>

                  {/* Match Rows */}
                  <div className="space-y-2">
                    {filteredMatches.map((m) => (
                      <div
                        key={m.id}
                        className={`p-3 rounded-xl border text-xs flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                          m.userDecision === 'confirm'
                            ? 'bg-lime-500/5 border-lime-500/30'
                            : 'bg-[#11182c] border-slate-800'
                        }`}
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11px] text-slate-400">
                              {m.saleRow.rawDate}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-white font-bold">
                              Qty {m.saleRow.qty} × ${m.saleRow.unitPrice.toFixed(2)}
                            </span>
                            <span className="font-bold text-cyan-300">
                              {m.saleRow.description}
                            </span>
                          </div>

                          <div className="text-[11px] text-slate-400">
                            {m.matchedItem ? (
                              <span>
                                Matched:{' '}
                                <strong className="text-lime-300">
                                  [{m.matchedItem.sku}] {m.matchedItem.name}
                                </strong>{' '}
                                (Asking ${Number(m.matchedItem.resaleValue || 0).toFixed(2)} ·{' '}
                                {m.confidence}%) — {m.matchReason}
                              </span>
                            ) : (
                              <span className="text-amber-300">{m.matchReason}</span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {m.saleRow.qty > 1 && (
                            <button
                              type="button"
                              onClick={() => handleSplitSaleRow(m.id)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Split className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Split</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setEditingSaleId(m.id);
                              setPickerSearch('');
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-200 font-semibold cursor-pointer"
                          >
                            {m.matchedItem ? 'Reassign' : 'Pick Item'}
                          </button>

                          {m.matchedItem && (
                            <button
                              type="button"
                              onClick={() =>
                                setMatchItems((prev) =>
                                  prev.map((row) =>
                                    row.id === m.id
                                      ? {
                                          ...row,
                                          userDecision:
                                            row.userDecision === 'confirm' ? 'ignore' : 'confirm',
                                        }
                                      : row
                                  )
                                )
                              }
                              className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 cursor-pointer ${
                                m.userDecision === 'confirm'
                                  ? 'bg-lime-400 text-slate-950'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>{m.userDecision === 'confirm' ? 'Confirmed' : 'Ignored'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Manual Item Picker Inline Drawer */}
                  {editingSaleId && (
                    <div className="bg-slate-900 border border-cyan-500/40 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-bold text-cyan-200 uppercase">
                          Assign Inventory Item
                        </h3>
                        <button
                          type="button"
                          onClick={() => setEditingSaleId(null)}
                          className="text-xs text-slate-400 hover:text-white cursor-pointer"
                        >
                          Close
                        </button>
                      </div>
                      <input
                        type="text"
                        value={pickerSearch}
                        onChange={(e) => setPickerSearch(e.target.value)}
                        placeholder="Search by SKU, item name, or price..."
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                      />
                      <div className="max-h-56 overflow-y-auto divide-y divide-slate-800">
                        {pickerCandidates.map((cand) => (
                          <button
                            key={cand.id}
                            type="button"
                            onClick={() => handleAssignItem(editingSaleId, cand)}
                            className="w-full py-2 px-2 text-left hover:bg-slate-800 flex items-center justify-between gap-2 text-xs cursor-pointer"
                          >
                            <div className="min-w-0">
                              <span className="font-mono text-cyan-300 mr-2">{cand.sku}</span>
                              <span className="text-white">{cand.name}</span>
                            </div>
                            <span className="font-mono text-lime-300 shrink-0">
                              ${Number(cand.resaleValue || 0).toFixed(2)} ({cand.status})
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Commit Mode Selector + Commit Button */}
                  <div className="pt-2 border-t border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-slate-400 font-semibold mr-1">Save Mode:</span>
                      {(
                        [
                          { id: 'full', label: 'Stock + Financials' },
                          { id: 'inventory_only', label: 'Deduct Inventory Only' },
                          { id: 'totals_only', label: 'Financials Only' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setCommitMode(opt.id)}
                          className={`px-2.5 py-1.5 rounded-xl font-bold border cursor-pointer ${
                            commitMode === opt.id
                              ? opt.id === 'inventory_only'
                                ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                                : opt.id === 'totals_only'
                                  ? 'bg-amber-400 text-slate-950 border-amber-300'
                                  : 'bg-lime-400/20 text-lime-200 border-lime-400/50'
                              : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      disabled={isCommitting}
                      onClick={handleCommitReconciliation}
                      className="px-5 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-50 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {isCommitting ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      )}
                      <span>
                        {commitMode === 'inventory_only'
                          ? 'Deduct Inventory Only (Keep Financials)'
                          : commitMode === 'totals_only'
                            ? 'Save Financial Totals Only'
                            : 'Commit Sales Reconciliation & Generate Receipt'}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {/* SUCCESS STEP */}
              {step === 'success' && committedResult && (
                <div className="bg-[#11182c] border border-lime-400/40 rounded-2xl p-6 text-center space-y-4">
                  <CheckCircle2 className="w-12 h-12 text-lime-300 mx-auto" aria-hidden="true" />
                  <div>
                    <h2 className="text-lg font-bold text-white">
                      {committedResult.mode === 'inventory_only'
                        ? 'Inventory Deducted (Financials Preserved)!'
                        : committedResult.mode === 'totals_only'
                          ? 'Financial Totals Updated!'
                          : 'Reconciliation Committed!'}
                    </h2>
                    <p className="text-xs text-slate-300 mt-1">
                      {committedResult.mode === 'inventory_only'
                        ? `${committedResult.soldUnits} unit(s) marked Sold with dateSold populated · Existing financial totals left unchanged (no double-counting).`
                        : committedResult.mode === 'totals_only'
                          ? `Financial totals saved (Gross $${committedResult.entry.totalGrossSales.toFixed(2)} · Net Payout $${committedResult.entry.totalNetPayout.toFixed(2)}) with zero inventory deducted.`
                          : `${committedResult.soldUnits} unit(s) marked Sold with dateSold populated · Gross $${committedResult.entry.totalGrossSales.toFixed(2)} · Net Payout $${committedResult.entry.totalNetPayout.toFixed(2)}.`}
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        void downloadArchivedSalesFile(committedResult.entry, 'receipt')
                      }
                      className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-4 h-4" aria-hidden="true" />
                      <span>Download Hard-Copy Receipt CSV</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStep('upload');
                        setCommittedResult(null);
                      }}
                      className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
                    >
                      Reconcile Another CSV
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* TAB 2: DIRECT CASH / OFF-BOOTH SALE ($0 FEES) */}
          {activeTab === 'cash_sale' && (
            <form onSubmit={handleCommitCashSale} className="space-y-4">
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-white">
                    Direct Cash / Facebook / Venmo Sale ($0 Booth Fees)
                  </h2>
                  <div className="flex gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setCashMode('active_stock')}
                      className={`px-3 py-1.5 rounded-xl font-bold border cursor-pointer ${
                        cashMode === 'active_stock'
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                          : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                    >
                      Deduct Active Stock
                    </button>
                    <button
                      type="button"
                      onClick={() => setCashMode('memo')}
                      className={`px-3 py-1.5 rounded-xl font-bold border cursor-pointer ${
                        cashMode === 'memo'
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                          : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                    >
                      Unlisted Cash Memo
                    </button>
                  </div>
                </div>

                {cashMode === 'active_stock' ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={cashSearch}
                      onChange={(e) => setCashSearch(e.target.value)}
                      placeholder="Search Active inventory by SKU, name, or booth..."
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                    <div className="max-h-48 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-xl">
                      {activeCashItems.map((it) => {
                        const imgSrc = getRenderableImageSrc(parseImageUrls(it.imageUrl)[0]);
                        const selected = selectedCashItemId === it.id;
                        return (
                          <button
                            key={it.id}
                            type="button"
                            onClick={() => {
                              setSelectedCashItemId(it.id);
                              if (!cashUnitPrice && it.resaleValue > 0) {
                                setCashUnitPrice(it.resaleValue.toFixed(2));
                              }
                              if (it.boothNumber) setCashBooth(it.boothNumber);
                            }}
                            className={`w-full p-2.5 text-left flex items-center justify-between gap-2 text-xs cursor-pointer ${
                              selected ? 'bg-cyan-500/15' : 'hover:bg-slate-900'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {imgSrc && (
                                <img
                                  src={imgSrc}
                                  alt={it.name}
                                  className="w-9 h-9 rounded-lg object-cover shrink-0"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="font-mono text-cyan-300">{it.sku}</div>
                                <div className="text-white truncate">{it.name}</div>
                              </div>
                            </div>
                            <span className="font-mono text-lime-300 shrink-0">
                              ${Number(it.resaleValue || 0).toFixed(2)} · Qty {it.quantity || 1}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <label className="block text-xs text-slate-300 space-y-1">
                    <span>Item Description</span>
                    <input
                      type="text"
                      value={cashCustomName}
                      onChange={(e) => setCashCustomName(e.target.value)}
                      placeholder="e.g. Milwaukee M18 Charger"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                  </label>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <label className="text-slate-300 space-y-1">
                    <span>Qty</span>
                    <input
                      type="number"
                      min={1}
                      value={cashQty}
                      onChange={(e) => setCashQty(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-300 space-y-1">
                    <span>Unit Cash Price ($)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={cashUnitPrice}
                      onChange={(e) => setCashUnitPrice(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <label className="text-slate-300 space-y-1 min-w-0">
                    <span>Channel</span>
                    <select
                      value={cashChannel}
                      onChange={(e) => setCashChannel(e.target.value)}
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      <option value="Direct Cash">Direct Cash</option>
                      <option value="Facebook Marketplace">Facebook Marketplace</option>
                      <option value="Venmo / CashApp">Venmo / CashApp</option>
                    </select>
                  </label>
                  <label className="text-slate-300 space-y-1">
                    <span>Sale Date</span>
                    <input
                      type="date"
                      value={cashDate}
                      onChange={(e) => setCashDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs min-w-0">
                  <label className="text-slate-300 space-y-1 min-w-0">
                    <span>Booth / Origin</span>
                    <select
                      value={cashBooth}
                      onChange={(e) => setCashBooth(e.target.value)}
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      {stores.map((s) => (
                        <option key={s.boothNumber} value={s.boothNumber}>
                          {formatBoothOptionLabel(s)}
                        </option>
                      ))}
                      <option value="">Direct / Warehouse</option>
                    </select>
                  </label>
                  <label className="text-slate-300 space-y-1">
                    <span>Notes (Optional)</span>
                    <input
                      type="text"
                      value={cashNotes}
                      onChange={(e) => setCashNotes(e.target.value)}
                      placeholder="Buyer name or pickup note"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    />
                  </label>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isCommitting}
                    className="px-5 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-50 text-slate-950 text-xs font-extrabold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Banknote className="w-4 h-4" aria-hidden="true" />
                    <span>Record $0-Fee Cash Sale</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* TAB 3: SALES HISTORY */}
          {activeTab === 'history' && (
            <div className="space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'csv_reconciliation', label: 'CSV Reconcile' },
                      { id: 'cash_sale', label: 'Cash Sales' },
                      { id: 'monthly_statement', label: 'Statements' },
                      { id: 'manual_expense', label: 'OpEx' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setHistoryFilter(f.id)}
                      className={`px-3 py-1.5 rounded-xl font-bold border cursor-pointer ${
                        historyFilter === f.id
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                          : 'bg-slate-900 border-slate-800 text-slate-400'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <select
                    aria-label="Filter history by booth"
                    value={historyBoothFilter}
                    onChange={(e) => setHistoryBoothFilter(e.target.value)}
                    className="min-w-0 w-full sm:w-auto max-w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  >
                    <option value="ALL">All Booths</option>
                    {stores.map((s) => (
                      <option key={s.boothNumber} value={s.boothNumber}>
                        {formatBoothOptionLabel(s)}
                      </option>
                    ))}
                    <option value="UNASSIGNED">No Booth Listed</option>
                  </select>

                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Search ledger..."
                    className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  />

                  <button
                    type="button"
                    disabled={salesLedger.length === 0}
                    onClick={() =>
                      downloadCsvReport(
                        `neon_pallets_sales_history_${new Date().toISOString().slice(0, 10)}.csv`,
                        ['Date', 'Batch', 'Type', 'Booth', 'Gross', 'CC', 'Cons', 'Rent', 'VIP', 'Net Payout'],
                        salesLedger.map((e) => [
                          e.dateReconciled,
                          e.batchName,
                          e.sourceType,
                          e.boothNumber || 'Unassigned',
                          e.totalGrossSales.toFixed(2),
                          e.totalCcFees.toFixed(2),
                          e.totalConsFees.toFixed(2),
                          e.totalRentExpenses.toFixed(2),
                          (e.vipFee || 0).toFixed(2),
                          e.totalNetPayout.toFixed(2),
                        ])
                      )
                    }
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-bold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Export CSV</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {filteredHistory.map((entry) => {
                  const isExpanded = expandedHistoryId === entry.id;
                  const boothLabel = entry.boothNumber
                    ? formatBoothShortLabel(entry.boothNumber, stores)
                    : 'No Booth Listed';
                  return (
                    <div
                      key={entry.id}
                      className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-2.5"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold text-white">{entry.batchName}</span>
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-200 text-[11px] font-semibold">
                              {boothLabel}
                            </span>
                            <span className="text-[11px] text-slate-400">
                              {formatTs(entry.dateReconciled)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            Gross: ${Number(entry.totalGrossSales || 0).toFixed(2)} · Net Payout:{' '}
                            <strong className="text-lime-300">
                              ${Number(entry.totalNetPayout || 0).toFixed(2)}
                            </strong>{' '}
                            · Matched: {entry.matchedCount || 0} / {entry.itemSalesCount || 0}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void downloadArchivedSalesFile(entry, 'receipt')}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Receipt className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Receipt CSV</span>
                          </button>
                          {archiveIds[entry.id] && (
                            <button
                              type="button"
                              onClick={() => void downloadArchivedSalesFile(entry, 'raw_csv')}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                            >
                              Raw CSV
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedHistoryId(isExpanded ? null : entry.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-xs text-slate-300 cursor-pointer"
                          >
                            {isExpanded ? 'Hide' : 'Details'}
                          </button>
                          {confirmDeleteId === entry.id ? (
                            <button
                              type="button"
                              onClick={() => {
                                void deleteSalesExpenseEntry(entry.id);
                                setConfirmDeleteId(null);
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer"
                            >
                              Confirm Delete
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(entry.id)}
                              className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 cursor-pointer"
                              aria-label="Delete ledger entry"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      {isExpanded && entry.notes && (
                        <pre className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 whitespace-pre-wrap">
                          {entry.notes}
                        </pre>
                      )}
                    </div>
                  );
                })}
                {filteredHistory.length === 0 && (
                  <p className="text-xs text-slate-500 text-center py-8">
                    No sales ledger entries match your filters.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
