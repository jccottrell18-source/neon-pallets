import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Database,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Loader2,
  RotateCcw,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import type { BackupSummary, SafetySnapshotMeta } from '../../types';
import {
  downloadBackupJsonFile,
  parseBackupPayload,
} from '../../db/backupService';
import {
  buildDriveBackupPayload,
  DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
  downloadDriveBackupPayload,
  DriveApiError,
  findLatestDriveBackupEntry,
  isDriveTokenExpired,
  listDriveFolderFiles,
  pushBackupToDrive,
  requestDriveAccessToken,
  type DriveFileEntry,
} from '../../services/googleDriveService';
import { setSavedHomeAddress } from '../../utils/mileageCalculator';
import { formatBoothOptionLabel } from '../../utils/storeDirectory';
import { sanitizeExternalUrl } from '../../utils/imageUtils';

interface SettingsSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function SettingsSyncModal({ isOpen, onClose }: SettingsSyncModalProps) {
  const {
    pallets,
    items,
    auditLogs,
    salesLedger,
    mileageLogs,
    stores,
    settings,
    salesAliases,
    driveToken,
    setDriveToken,
    updateSettings,
    importBackupPayload,
    exportBackupPayload,
    createSnapshot,
    restoreSnapshot,
    listSnapshots,
    clearLocalData,
  } = useInventory();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<'ai_prefs' | 'drive' | 'backups'>('ai_prefs');

  // Preferences form
  const [geminiApiKey, setGeminiApiKey] = useState<string>(settings.geminiApiKey);
  const [showKey, setShowKey] = useState<boolean>(false);
  const [geminiModel, setGeminiModel] = useState<string>(settings.geminiModel || 'gemini-3.6-flash');
  const [businessName, setBusinessName] = useState<string>(settings.businessName || 'Neon Pallets');
  const [homeAddress, setHomeAddress] = useState<string>(settings.homeAddress || '');
  const [preferredBoothNumber, setPreferredBoothNumber] = useState<string>(
    settings.preferredBoothNumber || '713-CRA'
  );
  const [preferredLabelSize, setPreferredLabelSize] = useState<
    '3x2' | '2x3' | '2.25x1.25' | '4x6'
  >(settings.preferredLabelSize || '3x2');
  const [preferredTagPrintMode, setPreferredTagPrintMode] = useState<
    'thermal_roll' | 'letter_sheet'
  >(settings.preferredTagPrintMode || 'thermal_roll');
  const [taxReservePct, setTaxReservePct] = useState<number>(settings.taxReservePct || 28);

  // Google Drive state
  const [googleClientId, setGoogleClientId] = useState<string>(settings.googleClientId || '');
  const [driveFolderId, setDriveFolderId] = useState<string>(
    settings.driveFolderId || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID
  );
  const [fullDriveScope, setFullDriveScope] = useState<boolean>(
    settings.googleDriveFullScope ?? true
  );
  const [driveFiles, setDriveFiles] = useState<DriveFileEntry[]>([]);
  const [isDriveBusy, setIsDriveBusy] = useState<boolean>(false);
  const [driveGuidance, setDriveGuidance] = useState<string>('');

  // Backups & Safety Restore Points
  const [snapshots, setSnapshots] = useState<SafetySnapshotMeta[]>([]);
  const [checkpointLabel, setCheckpointLabel] = useState<string>('');
  const [importedSummary, setImportedSummary] = useState<BackupSummary | null>(null);
  const [confirmClearInput, setConfirmClearInput] = useState<string>('');
  const [showClearConfirm, setShowClearConfirm] = useState<boolean>(false);

  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    else if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  const refreshSnapshots = async () => {
    try {
      const list = await listSnapshots();
      setSnapshots(list);
    } catch {
      setSnapshots([]);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setGeminiApiKey(settings.geminiApiKey);
    setGeminiModel(settings.geminiModel || 'gemini-3.6-flash');
    setBusinessName(settings.businessName || 'Neon Pallets');
    setHomeAddress(settings.homeAddress || '');
    setPreferredBoothNumber(settings.preferredBoothNumber || '713-CRA');
    setPreferredLabelSize(settings.preferredLabelSize || '3x2');
    setPreferredTagPrintMode(settings.preferredTagPrintMode || 'thermal_roll');
    setTaxReservePct(settings.taxReservePct || 28);
    setGoogleClientId(settings.googleClientId || '');
    setDriveFolderId(settings.driveFolderId || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID);
    setNotice(null);
    setDriveGuidance('');
    setShowClearConfirm(false);
    setConfirmClearInput('');
    void refreshSnapshots();
  }, [isOpen, settings]);

  const handleSaveSettings = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanedHome = setSavedHomeAddress(homeAddress);
    await updateSettings({
      geminiApiKey: geminiApiKey.trim(),
      geminiModel,
      businessName: businessName.trim() || 'Neon Pallets',
      homeAddress: cleanedHome,
      preferredBoothNumber,
      preferredLabelSize,
      preferredTagPrintMode,
      taxReservePct,
      googleClientId: googleClientId.trim(),
      driveFolderId: driveFolderId.trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
      googleDriveFullScope: fullDriveScope,
    });
    setNotice({ tone: 'ok', text: 'Settings saved locally in IndexedDB.' });
  };

  const ensureValidDriveToken = async (): Promise<string> => {
    if (driveToken && !isDriveTokenExpired(driveToken.expiresAt)) {
      return driveToken.accessToken;
    }
    const fresh = await requestDriveAccessToken(googleClientId.trim(), {
      fullDriveScope,
    });
    setDriveToken(fresh);
    return fresh.accessToken;
  };

  const handleDriveSignIn = async () => {
    setIsDriveBusy(true);
    setNotice(null);
    setDriveGuidance('');
    try {
      await updateSettings({
        googleClientId: googleClientId.trim(),
        driveFolderId: driveFolderId.trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
        googleDriveFullScope: fullDriveScope,
      });
      const tok = await requestDriveAccessToken(googleClientId.trim(), {
        fullDriveScope,
        prompt: 'consent',
      });
      setDriveToken(tok);
      setNotice({ tone: 'ok', text: 'Connected to Google Drive.' });
    } catch (err) {
      if (err instanceof DriveApiError) {
        setNotice({ tone: 'err', text: err.message });
        if (err.guidance) setDriveGuidance(err.guidance);
      } else {
        setNotice({
          tone: 'err',
          text: err instanceof Error ? err.message : 'Google sign-in failed.',
        });
      }
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handlePushToDrive = async () => {
    setIsDriveBusy(true);
    setNotice(null);
    setDriveGuidance('');
    try {
      const token = await ensureValidDriveToken();
      const targetFolder = driveFolderId.trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID;
      const payload = buildDriveBackupPayload({
        pallets,
        items,
        auditLogs,
        salesLedger,
        mileageLogs,
        salesAliases,
        stores,
      });
      const res = await pushBackupToDrive(token, targetFolder, payload);
      await updateSettings({
        lastDriveSyncAt: new Date().toISOString(),
        lastSyncedRemoteModifiedAt: res.modifiedTime,
        lastSyncedRemoteFileId: res.fileId,
        googleDriveFullScope: fullDriveScope,
      });
      if (res.guidance) setDriveGuidance(res.guidance);
      setNotice({
        tone: 'ok',
        text: `Pushed "${res.fileName}" to Google Drive${res.fallbackUsed ? ' (app-owned folder fallback)' : ''}.`,
      });
    } catch (err) {
      if (err instanceof DriveApiError) {
        if (err.requiresReauth) setDriveToken(null);
        setNotice({ tone: 'err', text: err.message });
        if (err.guidance) setDriveGuidance(err.guidance);
      } else {
        setNotice({
          tone: 'err',
          text: err instanceof Error ? err.message : 'Drive push failed.',
        });
      }
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handlePullFromDrive = async () => {
    setIsDriveBusy(true);
    setNotice(null);
    setDriveGuidance('');
    try {
      const token = await ensureValidDriveToken();
      const targetFolder = driveFolderId.trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID;
      const latestEntry = await findLatestDriveBackupEntry(token, targetFolder);
      if (!latestEntry) {
        setNotice({ tone: 'warn', text: 'No backup JSON file found in that Drive folder.' });
        return;
      }
      const pulled = await downloadDriveBackupPayload(token, latestEntry);
      await createSnapshot('Before Drive Backup Pull', false);
      const { summary } = await importBackupPayload(pulled, { markLocalModified: false });
      setImportedSummary(summary);
      await updateSettings({
        lastDriveSyncAt: new Date().toISOString(),
        lastSyncedRemoteModifiedAt: latestEntry.modifiedTime || new Date().toISOString(),
        lastSyncedRemoteFileId: latestEntry.id,
        googleDriveFullScope: fullDriveScope,
      });
      await refreshSnapshots();
      setNotice({
        tone: 'ok',
        text: `Pulled & imported Drive backup: ${summary.palletCount} pallets, ${summary.activeUnits} active / ${summary.soldUnits} sold units.`,
      });
    } catch (err) {
      if (err instanceof DriveApiError) {
        if (err.requiresReauth) setDriveToken(null);
        setNotice({ tone: 'err', text: err.message });
        if (err.guidance) setDriveGuidance(err.guidance);
      } else {
        setNotice({
          tone: 'err',
          text: err instanceof Error ? err.message : 'Drive pull failed.',
        });
      }
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleListDriveFiles = async () => {
    setIsDriveBusy(true);
    setNotice(null);
    setDriveGuidance('');
    try {
      const token = await ensureValidDriveToken();
      const targetFolder = driveFolderId.trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID;
      const files = await listDriveFolderFiles(token, targetFolder, { recursive: true, maxDepth: 2 });
      setDriveFiles(files);
      setNotice({ tone: 'ok', text: `Listed ${files.length} file(s) in Drive folder.` });
    } catch (err) {
      if (err instanceof DriveApiError) {
        if (err.requiresReauth) setDriveToken(null);
        setNotice({ tone: 'err', text: err.message });
        if (err.guidance) setDriveGuidance(err.guidance);
      } else {
        setNotice({
          tone: 'err',
          text: err instanceof Error ? err.message : 'Could not list Drive files.',
        });
      }
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleExportJson = async () => {
    const payload = exportBackupPayload();
    downloadBackupJsonFile(payload, 'neon_pallets_backup');
    await updateSettings({ lastBackupExportAt: new Date().toISOString() });
    setNotice({ tone: 'ok', text: 'Downloaded full JSON backup.' });
  };

  const handleImportJson = async (file: File | undefined) => {
    if (!file) return;
    setNotice(null);
    try {
      const text = await file.text();
      const parsed = parseBackupPayload(text);
      await createSnapshot(`Before JSON Import (${file.name})`, false);
      const { summary } = await importBackupPayload(parsed);
      setImportedSummary(summary);
      await refreshSnapshots();
      setNotice({
        tone: 'ok',
        text: `Imported "${file.name}": ${summary.palletCount} pallets, ${summary.listingCount} listings (${summary.activeUnits} Active, ${summary.soldUnits} Sold, ${summary.stolenUnits} Stolen, ${summary.damagedUnits} Damaged).`,
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Invalid backup JSON file.',
      });
    }
  };

  const handleCreateManualSnapshot = async () => {
    const label = checkpointLabel.trim() || `Manual Checkpoint (${new Date().toLocaleTimeString()})`;
    await createSnapshot(label, true);
    setCheckpointLabel('');
    await refreshSnapshots();
    setNotice({ tone: 'ok', text: `Created pinned restore point "${label}".` });
  };

  const handleRestoreSnapshot = async (id: string) => {
    const ok = await restoreSnapshot(id);
    if (ok) {
      await refreshSnapshots();
      setNotice({ tone: 'ok', text: 'Restored inventory state from safety checkpoint.' });
    } else {
      setNotice({ tone: 'err', text: 'Snapshot not found.' });
    }
  };

  const handleConfirmClearLocalData = async () => {
    if (confirmClearInput.trim().toUpperCase() !== 'CLEAR') return;
    await clearLocalData();
    setShowClearConfirm(false);
    setConfirmClearInput('');
    await refreshSnapshots();
    setNotice({ tone: 'warn', text: 'Cleared all local operational data from IndexedDB.' });
  };

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="settings-sync-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(100dvw-0.75rem,60rem)] max-h-[94dvh] rounded-2xl border border-cyan-500/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 h-full min-w-0">
        <header className="px-4 sm:px-6 py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-400/30 text-cyan-300 shrink-0">
              <Settings className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id="settings-sync-modal-title" className="text-base sm:text-lg font-bold text-white truncate">
                Settings, Gemini AI, Google Drive &amp; Backups
              </h1>
              <p className="text-xs text-slate-400 truncate">
                100% Free Local-First Configuration · IndexedDB + GIS OAuth + Safety Snapshots
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="touch-target p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            aria-label="Close Settings"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div
          role="tablist"
          aria-label="Settings sections"
          className="px-4 sm:px-6 py-2.5 bg-[#0f172a] border-b border-slate-800 flex gap-1.5 overflow-x-auto shrink-0"
        >
          {(
            [
              { id: 'ai_prefs', label: 'Gemini AI & Preferences', icon: KeyRound },
              { id: 'drive', label: 'Google Drive Sync', icon: Cloud },
              { id: 'backups', label: 'JSON Backups & Restore Points', icon: Database },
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
                onClick={() => setActiveTab(t.id)}
                className={`flex-none px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer whitespace-nowrap ${
                  selected
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4 text-xs">
          {notice && (
            <div
              className={`p-3 rounded-xl border flex items-center justify-between gap-2 ${
                notice.tone === 'ok'
                  ? 'bg-lime-500/15 border-lime-400/40 text-lime-200'
                  : notice.tone === 'warn'
                    ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                    : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
              }`}
            >
              <span>{notice.text}</span>
              <button type="button" onClick={() => setNotice(null)} className="underline cursor-pointer">
                Dismiss
              </button>
            </div>
          )}

          {/* TAB 1: GEMINI AI & PREFERENCES */}
          {activeTab === 'ai_prefs' && (
            <form onSubmit={handleSaveSettings} className="space-y-4">
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold text-white">
                  Free-Tier Gemini AI Lookup (Optional — Stored Locally)
                </h2>
                <p className="text-slate-400">
                  Zero API key is required for offline tracking, barcode scanning, QR audits, or CSV reconciliation. Add a free Gemini API key from Google AI Studio to unlock photo/manifest AI identification.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                  <div className="space-y-1 min-w-0">
                    <label htmlFor="gemini-key-input" className="block font-semibold text-slate-300">
                      Gemini API Key
                    </label>
                    <div className="flex gap-1.5 min-w-0">
                      <input
                        id="gemini-key-input"
                        type={showKey ? 'text' : 'password'}
                        value={geminiApiKey}
                        onChange={(e) => setGeminiApiKey(e.target.value)}
                        placeholder="AIza..."
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowKey((s) => !s)}
                        className="px-3 rounded-xl bg-slate-800 text-slate-300 cursor-pointer shrink-0"
                        aria-label={showKey ? 'Hide API key' : 'Show API key'}
                      >
                        {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <label className="space-y-1 min-w-0">
                    <span className="block font-semibold text-slate-300">Gemini Model</span>
                    <select
                      value={geminiModel}
                      onChange={(e) => setGeminiModel(e.target.value)}
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      <option value="gemini-3.6-flash">gemini-3.6-flash (Default Free-Tier + Fallback)</option>
                      <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Fastest)</option>
                      <option value="gemini-3.8-flash">gemini-3.8-flash (Higher Reasoning)</option>
                      <option value="auto">auto (Automatic Fallback Chain)</option>
                    </select>
                  </label>
                </div>
              </div>

              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold text-white">Business &amp; Default Preferences</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                  <label className="space-y-1 min-w-0">
                    <span className="block text-slate-300">Business Name</span>
                    <input
                      type="text"
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      className="w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    />
                  </label>
                  <label className="space-y-1 min-w-0">
                    <span className="block text-slate-300">Home Base Address (Mileage Origin)</span>
                    <input
                      type="text"
                      value={homeAddress}
                      onChange={(e) => setHomeAddress(e.target.value)}
                      placeholder="e.g. Crawfordsville, IN"
                      className="w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    />
                  </label>
                  <label className="space-y-1 min-w-0">
                    <span className="block text-slate-300">Preferred Booth</span>
                    <select
                      value={preferredBoothNumber}
                      onChange={(e) => setPreferredBoothNumber(e.target.value)}
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      {stores.map((s) => (
                        <option key={s.boothNumber} value={s.boothNumber}>
                          {formatBoothOptionLabel(s)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 min-w-0">
                    <span className="block text-slate-300">Default Tax Reserve %</span>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      value={taxReservePct}
                      onChange={(e) => setTaxReservePct(Number(e.target.value) || 0)}
                      className="w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <label className="space-y-1 min-w-0">
                    <span className="block text-slate-300">Preferred QR Tag Size</span>
                    <select
                      value={preferredLabelSize}
                      onChange={(e) =>
                        setPreferredLabelSize(
                          e.target.value as '3x2' | '2x3' | '2.25x1.25' | '4x6'
                        )
                      }
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      <option value="3x2">3" × 2" Standard</option>
                      <option value="2x3">2" × 3" Portrait</option>
                      <option value="2.25x1.25">2.25" × 1.25" Compact</option>
                      <option value="4x6">4" × 6" Large</option>
                    </select>
                  </label>
                  <label className="space-y-1 min-w-0">
                    <span className="block text-slate-300">Preferred Print Mode</span>
                    <select
                      value={preferredTagPrintMode}
                      onChange={(e) =>
                        setPreferredTagPrintMode(e.target.value as 'thermal_roll' | 'letter_sheet')
                      }
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    >
                      <option value="thermal_roll">Thermal Roll (Exact Label PDF)</option>
                      <option value="letter_sheet">US Letter Sheet (3×7)</option>
                    </select>
                  </label>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-4 h-4" aria-hidden="true" />
                    <span>Save Settings</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* TAB 2: GOOGLE DRIVE SYNC */}
          {activeTab === 'drive' && (
            <div className="space-y-4">
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-white">
                    Google Drive GIS OAuth Sync (Client-Side)
                  </h2>
                  {driveToken && !isDriveTokenExpired(driveToken.expiresAt) ? (
                    <span className="px-2.5 py-1 rounded-full bg-lime-500/15 border border-lime-400/40 text-lime-300 font-bold inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Connected
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full bg-slate-800 text-slate-400 font-bold">
                      Not Signed In
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                  <label className="space-y-1 min-w-0">
                    <span className="block text-slate-300">Google OAuth Client ID</span>
                    <input
                      type="text"
                      value={googleClientId}
                      onChange={(e) => setGoogleClientId(e.target.value)}
                      placeholder="123456-abc.apps.googleusercontent.com"
                      className="w-full min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                    />
                  </label>
                  <div className="space-y-1 min-w-0">
                    <label htmlFor="drive-folder-id" className="block text-slate-300">
                      Target Drive Folder ID ("Neon Pallets")
                    </label>
                    <div className="flex gap-1.5 min-w-0">
                      <input
                        id="drive-folder-id"
                        type="text"
                        value={driveFolderId}
                        onChange={(e) => setDriveFolderId(e.target.value)}
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setDriveFolderId(DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID)}
                        className="px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-200 font-bold cursor-pointer shrink-0"
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fullDriveScope}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setFullDriveScope(next);
                      void updateSettings({ googleDriveFullScope: next });
                    }}
                    className="accent-cyan-400"
                  />
                  <span>
                    Request Full Drive Scope (`drive`) to write directly into pre-existing folder{' '}
                    <code className="text-cyan-300">{DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID}</code>
                  </span>
                </label>

                {driveGuidance && (
                  <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-200">
                    {driveGuidance}
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isDriveBusy}
                    onClick={() => void handleDriveSignIn()}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-600 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isDriveBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Cloud className="w-4 h-4 text-cyan-300" aria-hidden="true" />
                    )}
                    <span>{driveToken ? 'Reconnect Drive' : 'Sign In with Google'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={isDriveBusy}
                    onClick={() => void handlePushToDrive()}
                    className="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-50 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CloudUpload className="w-4 h-4" aria-hidden="true" />
                    <span>Push Backup to Drive</span>
                  </button>

                  <button
                    type="button"
                    disabled={isDriveBusy}
                    onClick={() => void handlePullFromDrive()}
                    className="px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CloudDownload className="w-4 h-4" aria-hidden="true" />
                    <span>Pull Latest Backup</span>
                  </button>

                  <button
                    type="button"
                    disabled={isDriveBusy}
                    onClick={() => void handleListDriveFiles()}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4 text-amber-300" aria-hidden="true" />
                    <span>List Drive Files</span>
                  </button>
                </div>

                {settings.lastDriveSyncAt && (
                  <p className="text-[11px] text-slate-400">
                    Last Drive sync: {new Date(settings.lastDriveSyncAt).toLocaleString()}
                  </p>
                )}
              </div>

              {driveFiles.length > 0 && (
                <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-2">
                  <h3 className="font-bold text-white">Drive Folder Contents ({driveFiles.length})</h3>
                  <ul className="max-h-48 overflow-y-auto divide-y divide-slate-800">
                    {driveFiles.map((f) => {
                      const safeWebViewLink = sanitizeExternalUrl(f.webViewLink);
                      return (
                        <li key={f.id} className="py-1.5 flex items-center justify-between gap-2">
                          <span className="truncate text-slate-200">
                            {f.folderPath ? `${f.folderPath}/` : ''}
                            {f.name}
                          </span>
                          {safeWebViewLink && (
                            <a
                              href={safeWebViewLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-cyan-300 hover:underline shrink-0"
                            >
                              Open
                            </a>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: JSON BACKUPS & SAFETY RESTORE POINTS */}
          {activeTab === 'backups' && (
            <div className="space-y-4">
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold text-white">
                  Full JSON Backup Import &amp; Export
                </h2>
                <p className="text-slate-400">
                  Preserves all pallets, items, audit logs, sales ledger entries, mileage logs, booth tags (`713`, `713-CRA`, `713-LAF`), cost/price fields, and `/api/attachments/...` references verbatim.
                </p>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleExportJson()}
                    className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    <span>Export Backup JSON</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => backupFileRef.current?.click()}
                    className="px-4 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-4 h-4" aria-hidden="true" />
                    <span>Import Backup JSON</span>
                  </button>
                  <input
                    ref={backupFileRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      void handleImportJson(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </div>

                {importedSummary && (
                  <div className="p-3 rounded-xl bg-lime-500/10 border border-lime-400/30 text-lime-200 grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div>Pallets: <strong>{importedSummary.palletCount}</strong></div>
                    <div>Listings: <strong>{importedSummary.listingCount}</strong></div>
                    <div>Active Units: <strong>{importedSummary.activeUnits}</strong></div>
                    <div>Sold Units: <strong>{importedSummary.soldUnits}</strong></div>
                    <div>Stolen Units: <strong>{importedSummary.stolenUnits}</strong></div>
                    <div>Damaged Units: <strong>{importedSummary.damagedUnits}</strong></div>
                    <div>Ledger Entries: <strong>{importedSummary.ledgerCount}</strong></div>
                  </div>
                )}
              </div>

              {/* Safety Restore Points */}
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-lime-300" aria-hidden="true" />
                    <h2 className="text-sm font-bold text-white">
                      Safety Restore Points ({snapshots.length}/8 max)
                    </h2>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={checkpointLabel}
                      onChange={(e) => setCheckpointLabel(e.target.value)}
                      placeholder="Checkpoint label..."
                      className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-white"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreateManualSnapshot()}
                      className="px-3 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-extrabold cursor-pointer shrink-0"
                    >
                      + Checkpoint
                    </button>
                  </div>
                </div>

                {snapshots.length === 0 ? (
                  <p className="text-slate-500">
                    Automatic checkpoints are created before destructive audits, sales syncs, and imports.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-800 border border-slate-800 rounded-xl">
                    {snapshots.map((s) => (
                      <li
                        key={s.id}
                        className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-white">{s.label}</span>
                            {s.manual && (
                              <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-200 text-[10px] font-bold">
                                Pinned Manual
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {new Date(s.createdAt).toLocaleString()} · {s.summary.activeUnits}{' '}
                            Active / {s.summary.soldUnits} Sold
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRestoreSnapshot(s.id)}
                          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-amber-500 hover:text-slate-950 text-amber-300 font-bold inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-center"
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>1-Click Rollback</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Danger Zone */}
              <div className="bg-rose-500/5 border border-rose-500/30 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-rose-300 font-bold">
                    <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                    <span>Danger Zone — Clear Local IndexedDB Data</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowClearConfirm((v) => !v)}
                    className="px-3 py-1.5 rounded-xl bg-rose-600/80 hover:bg-rose-500 text-white font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Clear Local Data</span>
                  </button>
                </div>

                {showClearConfirm && (
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <input
                      type="text"
                      value={confirmClearInput}
                      onChange={(e) => setConfirmClearInput(e.target.value)}
                      placeholder='Type "CLEAR" to confirm'
                      className="px-3 py-1.5 rounded-xl bg-slate-950 border border-rose-500/40 text-white"
                    />
                    <button
                      type="button"
                      disabled={confirmClearInput.trim().toUpperCase() !== 'CLEAR'}
                      onClick={() => void handleConfirmClearLocalData()}
                      className="px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-bold cursor-pointer"
                    >
                      Confirm Erase
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
