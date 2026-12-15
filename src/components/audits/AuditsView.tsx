import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle,
  ClipboardCheck,
  DollarSign,
  Download,
  Edit3,
  FileText,
  Filter,
  Package,
  Paperclip,
  Plus,
  QrCode,
  Search,
  ShieldAlert,
  Store,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import type { AuditLog, PalletItem } from '../../types';
import {
  formatBoothOptionLabel,
  formatBoothShortLabel,
  isItemInBoothScope,
  normalizeBoothNumber,
} from '../../utils/storeDirectory';
import { downloadCsvReport } from '../../utils/reportExporter';
import { readFileAsDataUrl } from '../../utils/imageUtils';
import AuditScannerModal from './AuditScannerModal';

interface AuditsViewProps {
  initialPalletId?: string;
  autoOpenScanner?: boolean;
  onCloseScanner?: () => void;
  onBackToDashboard: () => void;
}

function formatAuditDate(rawDate: string): string {
  if (!rawDate) return 'Unknown Date';
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return rawDate;
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function isMasterAuditPalletId(pid: string | undefined | null): boolean {
  if (!pid) return true;
  const lower = pid.trim().toLowerCase();
  return lower === 'all' || lower === 'master-dashboard';
}

export default function AuditsView({
  initialPalletId,
  autoOpenScanner = false,
  onCloseScanner,
  onBackToDashboard,
}: AuditsViewProps) {
  const {
    pallets,
    items,
    auditLogs,
    stores,
    updateAuditLog,
    deleteAuditLogs,
    createSnapshot,
  } = useInventory();

  const [selectedPalletId, setSelectedPalletId] = useState<string>(initialPalletId || 'all');
  const [selectedBoothFilter, setSelectedBoothFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedLogIds, setSelectedLogIds] = useState<string[]>([]);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [editingLogId, setEditingLogId] = useState<string | null>(null);
  const [editingNotes, setEditingNotes] = useState<string>('');

  // Scanner modal state
  const [scannerOpen, setScannerOpen] = useState<boolean>(Boolean(autoOpenScanner));
  const [scannerAutoCam, setScannerAutoCam] = useState<boolean>(Boolean(autoOpenScanner));

  // Bulk Edit & Delete Confirm native dialogs
  const [bulkEditOpen, setBulkEditOpen] = useState<boolean>(false);
  const [bulkNoteInput, setBulkNoteInput] = useState<string>('');
  const [bulkNoteMode, setBulkNoteMode] = useState<'append' | 'replace'>('append');
  const [logsToDelete, setLogsToDelete] = useState<string[] | null>(null);

  const bulkDialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (autoOpenScanner) {
      setScannerOpen(true);
      setScannerAutoCam(true);
    }
  }, [autoOpenScanner]);

  useEffect(() => {
    const d = bulkDialogRef.current;
    if (!d) return;
    if (bulkEditOpen && !d.open) d.showModal();
    else if (!bulkEditOpen && d.open) d.close();
  }, [bulkEditOpen]);

  useEffect(() => {
    const d = deleteDialogRef.current;
    if (!d) return;
    if (logsToDelete && logsToDelete.length > 0 && !d.open) d.showModal();
    else if ((!logsToDelete || logsToDelete.length === 0) && d.open) d.close();
  }, [logsToDelete]);

  const scopedItems = useMemo(() => {
    return items.filter((item) => {
      if (
        selectedPalletId !== 'all' &&
        !isMasterAuditPalletId(selectedPalletId) &&
        item.palletId !== selectedPalletId
      ) {
        return false;
      }
      if (selectedBoothFilter !== 'All') {
        if (selectedBoothFilter === 'Unassigned') return !normalizeBoothNumber(item.boothNumber);
        return isItemInBoothScope(item.boothNumber, selectedBoothFilter);
      }
      return true;
    });
  }, [items, selectedPalletId, selectedBoothFilter]);

  const metrics = useMemo(() => {
    const sumQty = (list: PalletItem[]) =>
      list.reduce((s, i) => s + Math.max(1, Number(i.quantity) || 1), 0);
    const active = scopedItems.filter((i) => i.status === 'Active');
    const sold = scopedItems.filter((i) => i.status === 'Sold' || i.status === 'Installed');
    const stolen = scopedItems.filter((i) => i.status === 'Stolen' || i.status === 'Lost');
    const damaged = scopedItems.filter((i) => i.status === 'Damaged');

    return {
      activeUnits: sumQty(active),
      activeValue: active.reduce(
        (s, i) =>
          s + (Number(i.resaleValue) || Number(i.msrp) || 0) * Math.max(1, Number(i.quantity) || 1),
        0
      ),
      soldUnits: sumQty(sold),
      soldValue: sold.reduce(
        (s, i) =>
          s +
          Number(i.soldPrice ?? i.resaleValue ?? 0) * Math.max(1, Number(i.quantity) || 1),
        0
      ),
      stolenUnits: sumQty(stolen),
      stolenCost: stolen.reduce(
        (s, i) => s + (Number(i.costBasis) || 0) * Math.max(1, Number(i.quantity) || 1),
        0
      ),
      damagedUnits: sumQty(damaged),
      damagedCost: damaged.reduce(
        (s, i) => s + (Number(i.costBasis) || 0) * Math.max(1, Number(i.quantity) || 1),
        0
      ),
    };
  }, [scopedItems]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (selectedPalletId !== 'all') {
        if (isMasterAuditPalletId(selectedPalletId)) {
          if (!isMasterAuditPalletId(log.palletId)) return false;
        } else if (log.palletId !== selectedPalletId) {
          return false;
        }
      }

      if (selectedBoothFilter !== 'All') {
        const logBooth = normalizeBoothNumber(log.boothNumber);
        if (selectedBoothFilter === 'Unassigned') {
          if (logBooth) return false;
        } else if (logBooth) {
          if (!isItemInBoothScope(logBooth, selectedBoothFilter)) return false;
        } else {
          // Handle logs with missing boothNumber by checking notes or pallet booth
          const palletMatch = pallets.find((p) => p.id === log.palletId);
          const pBooth = normalizeBoothNumber(palletMatch?.boothNumber);
          const notesMatch = (log.notes || '')
            .toLowerCase()
            .includes(selectedBoothFilter.toLowerCase());
          if (!notesMatch && (!pBooth || !isItemInBoothScope(pBooth, selectedBoothFilter))) {
            return false;
          }
        }
      }

      if (q) {
        const pal = pallets.find((p) => p.id === log.palletId);
        const hay = `${pal?.name || 'All / Master Dashboard'} ${log.boothNumber || ''} ${log.notes || ''} ${log.date || ''} ${log.policeReportNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [auditLogs, selectedPalletId, selectedBoothFilter, searchQuery, pallets]);

  const allSelected =
    filteredLogs.length > 0 && filteredLogs.every((l) => selectedLogIds.includes(l.id));

  const handleExportLogsCsv = (subset?: AuditLog[]) => {
    const target = subset && subset.length > 0 ? subset : filteredLogs;
    if (target.length === 0) return;
    downloadCsvReport(
      `neon_pallets_audit_logs_${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Audit ID',
        'Date',
        'Pallet',
        'Booth #',
        'Scanned',
        'Stolen',
        'Damaged',
        'Police Report #',
        'Notes',
      ],
      target.map((l) => {
        const pal = pallets.find((p) => p.id === l.palletId);
        return [
          l.id,
          l.date,
          isMasterAuditPalletId(l.palletId) ? 'Master Dashboard / All' : pal?.name || l.palletId,
          l.boothNumber || 'Unassigned / Mixed',
          l.itemsScanned,
          l.itemsStolen,
          l.itemsDamaged ?? l.itemsLost ?? 0,
          l.policeReportNumber || '',
          l.notes,
        ];
      })
    );
  };

  const handleSaveInlineNotes = async (log: AuditLog) => {
    await updateAuditLog({ ...log, notes: editingNotes });
    setEditingLogId(null);
  };

  const handleAttachPoliceReportToLog = async (log: AuditLog, file: File | undefined) => {
    if (!file) return;
    const dataUrl = await readFileAsDataUrl(file);
    await updateAuditLog({
      ...log,
      policeReportUrl: dataUrl,
      policeReportFileName: file.name,
    });
  };

  const handleBulkSaveNotes = async () => {
    if (!bulkNoteInput.trim() || selectedLogIds.length === 0) return;
    for (const id of selectedLogIds) {
      const log = auditLogs.find((l) => l.id === id);
      if (!log) continue;
      const nextNotes =
        bulkNoteMode === 'replace'
          ? bulkNoteInput.trim()
          : log.notes
            ? `${log.notes} | ${bulkNoteInput.trim()}`
            : bulkNoteInput.trim();
      await updateAuditLog({ ...log, notes: nextNotes });
    }
    setBulkEditOpen(false);
    setBulkNoteInput('');
    setSelectedLogIds([]);
  };

  const handleBulkMarkReviewed = async () => {
    const stamp = new Date().toLocaleDateString();
    for (const id of selectedLogIds) {
      const log = auditLogs.find((l) => l.id === id);
      if (!log) continue;
      const nextNotes = log.notes
        ? `${log.notes} [REVIEWED ${stamp}]`
        : `[REVIEWED ${stamp}]`;
      await updateAuditLog({ ...log, notes: nextNotes });
    }
    setSelectedLogIds([]);
  };

  const handleConfirmDelete = async () => {
    if (!logsToDelete || logsToDelete.length === 0) return;
    await createSnapshot(`Before Deleting ${logsToDelete.length} Audit Log(s)`, false);
    await deleteAuditLogs(logsToDelete);
    const delSet = new Set(logsToDelete);
    setSelectedLogIds((prev) => prev.filter((id) => !delSet.has(id)));
    setLogsToDelete(null);
  };

  const activeScannerPallet =
    selectedPalletId !== 'all' && !isMasterAuditPalletId(selectedPalletId)
      ? pallets.find((p) => p.id === selectedPalletId)
      : undefined;

  return (
    <div className="space-y-5 pb-8">
      {/* Header Banner */}
      <div className="neon-panel rounded-2xl p-4 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onBackToDashboard}
              className="touch-target px-3 py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Dashboard</span>
            </button>
            <div className="p-2 rounded-xl bg-lime-500/15 border border-lime-400/30 text-lime-300">
              <ClipboardCheck className="w-5 h-5" aria-hidden="true" />
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-white truncate">
              Audit History &amp; Booth Scanner
            </h1>
          </div>
          <p className="text-xs text-slate-400">
            Review booth stock takes, shrinkage write-offs, QR camera audits, Smart Tag-Swaps, and CSV audits.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={filteredLogs.length === 0}
            onClick={() => handleExportLogsCsv()}
            className="touch-target px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-xs font-bold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4 text-cyan-300" aria-hidden="true" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setScannerAutoCam(true);
              setScannerOpen(true);
            }}
            className="touch-target px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <QrCode className="w-4 h-4" aria-hidden="true" />
            <span>QR Camera Audit</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setScannerAutoCam(false);
              setScannerOpen(true);
            }}
            className="touch-target px-3.5 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Manual / CSV Audit</span>
          </button>
        </div>
      </div>

      {/* 4-Category Audit Breakdown */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="neon-panel rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Stock</span>
            <Package className="w-4 h-4 text-cyan-300" aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-cyan-300 tabular-nums">{metrics.activeUnits}</div>
          <div className="text-xs text-slate-300 tabular-nums">
            Asking: ${metrics.activeValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>

        <div className="neon-panel rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Sold Units</span>
            <DollarSign className="w-4 h-4 text-lime-300" aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-lime-300 tabular-nums">{metrics.soldUnits}</div>
          <div className="text-xs text-slate-300 tabular-nums">
            Sales: ${metrics.soldValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>

        <div className="neon-panel rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Stolen / Missing</span>
            <ShieldAlert className="w-4 h-4 text-rose-400" aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-rose-400 tabular-nums">{metrics.stolenUnits}</div>
          <div className="text-xs text-slate-300 tabular-nums">
            Cost Write-Off: ${metrics.stolenCost.toFixed(2)}
          </div>
        </div>

        <div className="neon-panel rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Damaged</span>
            <Wrench className="w-4 h-4 text-amber-300" aria-hidden="true" />
          </div>
          <div className="text-2xl font-black text-amber-300 tabular-nums">{metrics.damagedUnits}</div>
          <div className="text-xs text-slate-300 tabular-nums">
            Cost Write-Off: ${metrics.damagedCost.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="neon-panel rounded-2xl p-4 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 min-w-0">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search audit notes, booth #, police case #, or dates..."
            className="w-full min-w-0 pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1 sm:flex-initial">
            <Store className="w-4 h-4 text-cyan-300 shrink-0" aria-hidden="true" />
            <select
              aria-label="Filter by store or booth"
              value={selectedBoothFilter}
              onChange={(e) => setSelectedBoothFilter(e.target.value)}
              className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100"
            >
              <option value="All">All Stores / Booths</option>
              {stores.map((s) => (
                <option key={s.boothNumber} value={s.boothNumber}>
                  {formatBoothOptionLabel(s)}
                </option>
              ))}
              <option value="Unassigned">Unassigned Backstock</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5 min-w-0 flex-1 sm:flex-initial">
            <Filter className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
            <select
              aria-label="Filter by pallet"
              value={selectedPalletId}
              onChange={(e) => setSelectedPalletId(e.target.value)}
              className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100"
            >
              <option value="all">All Pallets &amp; Master</option>
              {pallets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedLogIds.length > 0 && (
        <div className="neon-panel neon-glow-cyan rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
          <span className="text-xs font-bold text-cyan-200">
            {selectedLogIds.length} audit log(s) selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setBulkEditOpen(true)}
              className="px-3 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Bulk Edit Notes</span>
            </button>
            <button
              type="button"
              onClick={handleBulkMarkReviewed}
              className="px-3 py-1.5 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Mark Reviewed</span>
            </button>
            <button
              type="button"
              onClick={() =>
                handleExportLogsCsv(auditLogs.filter((l) => selectedLogIds.includes(l.id)))
              }
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export Selected</span>
            </button>
            <button
              type="button"
              onClick={() => setLogsToDelete(selectedLogIds)}
              className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

      {/* Audit Logs List */}
      <div className="neon-panel rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2.5 text-xs font-bold text-slate-200 cursor-pointer">
            {filteredLogs.length > 0 && (
              <input
                type="checkbox"
                checked={allSelected}
                onChange={() =>
                  setSelectedLogIds(allSelected ? [] : filteredLogs.map((l) => l.id))
                }
                className="accent-cyan-400 w-4 h-4"
              />
            )}
            <FileText className="w-4 h-4 text-cyan-300" aria-hidden="true" />
            <span>Audit History Records ({filteredLogs.length})</span>
          </label>
          <span className="text-[11px] font-mono text-slate-400">Most recent first</span>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <ClipboardCheck className="w-9 h-9 text-slate-500 mx-auto" aria-hidden="true" />
            <p className="text-sm font-bold text-slate-200">No audit records match your filters</p>
            <button
              type="button"
              onClick={() => {
                setScannerAutoCam(false);
                setScannerOpen(true);
              }}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold cursor-pointer"
            >
              Start Booth Audit
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {filteredLogs.map((log) => {
              const pal = pallets.find((p) => p.id === log.palletId);
              const scopeLabel = isMasterAuditPalletId(log.palletId)
                ? 'All Inventory / Master'
                : pal?.name || log.palletId;
              const boothLabel = log.boothNumber
                ? formatBoothShortLabel(log.boothNumber, stores)
                : 'Unassigned / Mixed';
              const isExpanded = expandedLogId === log.id;
              const isEditing = editingLogId === log.id;

              return (
                <div key={log.id} className="p-4 sm:px-5 space-y-2.5 hover:bg-slate-900/40">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-start gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedLogIds.includes(log.id)}
                        onChange={() =>
                          setSelectedLogIds((prev) =>
                            prev.includes(log.id)
                              ? prev.filter((id) => id !== log.id)
                              : [...prev, log.id]
                          )
                        }
                        className="mt-1 accent-cyan-400 w-4 h-4 shrink-0"
                        aria-label={`Select audit log ${log.id}`}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold text-white">
                            {formatAuditDate(log.date)}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-[11px] font-semibold text-cyan-200">
                            {boothLabel}
                          </span>
                          <span className="text-[11px] text-slate-400 truncate">{scopeLabel}</span>
                        </div>
                        <p className="text-xs text-slate-300 mt-1 break-words">{log.notes}</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 pl-7 sm:pl-0">
                      <span className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px] font-mono text-lime-300">
                        {log.itemsScanned} scanned
                      </span>
                      {(log.itemsStolen > 0 || (log.itemsDamaged ?? log.itemsLost) > 0) && (
                        <span className="px-2 py-1 rounded-lg bg-rose-500/15 border border-rose-500/30 text-[11px] font-mono text-rose-300">
                          {log.itemsStolen} stolen · {log.itemsDamaged ?? log.itemsLost ?? 0} dmg
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLogId(log.id);
                          setEditingNotes(log.notes || '');
                          setExpandedLogId(log.id);
                        }}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                        aria-label="Edit audit notes"
                      >
                        <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
                      >
                        {isExpanded ? 'Hide' : 'Details'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setLogsToDelete([log.id])}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 hover:text-white cursor-pointer"
                        aria-label="Delete audit log"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="ml-7 p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
                      {isEditing ? (
                        <div className="space-y-2">
                          <textarea
                            rows={2}
                            value={editingNotes}
                            onChange={(e) => setEditingNotes(e.target.value)}
                            className="w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-xs text-white"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingLogId(null)}
                              className="px-3 py-1 rounded-lg bg-slate-800 text-xs text-slate-300 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveInlineNotes(log)}
                              className="px-3 py-1 rounded-lg bg-cyan-500 text-slate-950 text-xs font-bold cursor-pointer"
                            >
                              Save Notes
                            </button>
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                        <div>
                          Case #: <strong className="text-slate-200">{log.policeReportNumber || 'None'}</strong>
                          {log.policeReportFileName ? ` · File: ${log.policeReportFileName}` : ''}
                        </div>
                        <label className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 inline-flex items-center gap-1.5 cursor-pointer">
                          <Paperclip className="w-3.5 h-3.5 text-cyan-300" aria-hidden="true" />
                          <span>Attach Police Report</span>
                          <input
                            type="file"
                            accept=".pdf,image/*"
                            className="hidden"
                            onChange={(e) => {
                              void handleAttachPoliceReportToLog(log, e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Scanner Modal */}
      <AuditScannerModal
        isOpen={scannerOpen}
        pallet={activeScannerPallet}
        autoStartCamera={scannerAutoCam}
        onClose={() => {
          setScannerOpen(false);
          onCloseScanner?.();
        }}
      />

      {/* Bulk Edit Notes Dialog */}
      <dialog
        ref={bulkDialogRef}
        aria-labelledby="bulk-audit-notes-title"
        onCancel={() => setBulkEditOpen(false)}
        className="m-auto w-[min(100dvw-1rem,28rem)] max-h-[92dvh] overflow-y-auto rounded-2xl border border-slate-700 bg-[#11182c] text-slate-100 p-5 shadow-2xl overscroll-contain backdrop:bg-slate-950/75 backdrop:overflow-hidden backdrop:overscroll-contain"
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h1 id="bulk-audit-notes-title" className="text-base font-bold text-white">
              Bulk Edit Notes ({selectedLogIds.length} logs)
            </h1>
            <button
              type="button"
              onClick={() => setBulkEditOpen(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => setBulkNoteMode('append')}
              className={`flex-1 py-2 rounded-xl border font-bold cursor-pointer ${
                bulkNoteMode === 'append'
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400'
              }`}
            >
              Append to Existing
            </button>
            <button
              type="button"
              onClick={() => setBulkNoteMode('replace')}
              className={`flex-1 py-2 rounded-xl border font-bold cursor-pointer ${
                bulkNoteMode === 'replace'
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400'
              }`}
            >
              Replace Notes
            </button>
          </div>
          <textarea
            rows={3}
            value={bulkNoteInput}
            onChange={(e) => setBulkNoteInput(e.target.value)}
            placeholder="Enter note..."
            className="w-full rounded-xl bg-slate-900 border border-slate-700 p-3 text-xs text-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setBulkEditOpen(false)}
              className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleBulkSaveNotes}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold cursor-pointer"
            >
              Apply Notes
            </button>
          </div>
        </div>
      </dialog>

      {/* Delete Confirmation Dialog */}
      <dialog
        ref={deleteDialogRef}
        aria-labelledby="delete-audit-logs-title"
        onCancel={() => setLogsToDelete(null)}
        className="m-auto w-[min(100dvw-1rem,26rem)] max-h-[92dvh] overflow-y-auto rounded-2xl border border-rose-500/40 bg-[#11182c] text-slate-100 p-5 shadow-2xl overscroll-contain backdrop:bg-slate-950/75 backdrop:overflow-hidden backdrop:overscroll-contain"
      >
        <div className="space-y-4">
          <h1 id="delete-audit-logs-title" className="text-base font-bold text-white">
            Delete {logsToDelete?.length || 0} Audit Log(s)?
          </h1>
          <p className="text-xs text-slate-300">
            An automatic Safety Restore Point will be saved before deleting these audit records.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setLogsToDelete(null)}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmDelete}
              className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-bold text-white cursor-pointer"
            >
              Delete Logs
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
