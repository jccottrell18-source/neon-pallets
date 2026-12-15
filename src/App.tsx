import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { CloudDownload, CloudUpload, Loader2 } from 'lucide-react';
import BoothsTransferModal from './components/booths/BoothsTransferModal';
import DashboardView from './components/dashboard/DashboardView';
import IntakeView from './components/intake/IntakeView';
import AppShell, { type AppPrimaryView } from './components/layout/AppShell';
import NeonDialog from './components/layout/NeonDialog';
import LookupView from './components/lookup/LookupView';
import ItemDetailsModal from './components/pallets/ItemDetailsModal';
import PalletDetailView from './components/pallets/PalletDetailView';
import {
  buildDriveBackupPayload,
  decideSmartSyncAction,
  DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
  downloadDriveBackupPayload,
  DriveApiError,
  findLatestDriveBackupEntry,
  isDriveTokenExpired,
  pushBackupToDrive,
  requestDriveAccessToken,
  type DriveFileEntry,
} from './services/googleDriveService';
import { InventoryProvider, useInventory } from './state/InventoryContext';
import type { PalletItem } from './types';
import { findMatchingInventoryItem } from './utils/qrParser';

// Lazy-loaded M4 feature modules (strictly matching SPEC.md §4.5 contracts)
const AuditsView = lazy(() => import('./components/audits/AuditsView'));
const SalesReconcileModal = lazy(() => import('./components/sales/SalesReconcileModal'));
const TaxHubView = lazy(() => import('./components/accounting/TaxHubView'));
const TagPrintModal = lazy(() => import('./components/tools/TagPrintModal'));
const MarkdownQueueModal = lazy(() => import('./components/tools/MarkdownQueueModal'));
const PriceSheetModal = lazy(() => import('./components/tools/PriceSheetModal'));
const CustomerInquiryModal = lazy(() => import('./components/tools/CustomerInquiryModal'));
const PublicCustomerCatalog = lazy(() =>
  import('./components/tools/CustomerInquiryModal').then((m) => ({
    default: m.PublicCustomerCatalog,
  }))
);
const SettingsSyncModal = lazy(() => import('./components/settings/SettingsSyncModal'));

function ViewFallback() {
  return (
    <div className="neon-panel rounded-2xl p-10 flex items-center justify-center gap-2 text-xs font-mono text-cyan-300">
      <Loader2 size={18} className="animate-spin" aria-hidden="true" />
      <span>Loading module...</span>
    </div>
  );
}

function NeonPalletsRoot() {
  const {
    isHydrated,
    pallets,
    items,
    auditLogs,
    salesLedger,
    mileageLogs,
    stores,
    salesAliases,
    settings,
    driveToken,
    setDriveToken,
    hasUnsyncedLocalChanges,
    updateSettings,
    importBackupPayload,
    createSnapshot,
  } = useInventory();

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncToast, setSyncToast] = useState<{
    tone: 'ok' | 'warn' | 'err';
    text: string;
  } | null>(null);
  const [syncConflict, setSyncConflict] = useState<{
    remoteEntry: DriveFileEntry;
    accessToken: string;
    targetFolder: string;
    reason: string;
  } | null>(null);

  // Query-param routing (?catalog=1, ?embed=1, and ?sku=...) — never pathname routes
  const [embedMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('embed') === '1' || params.get('public') === '1';
  });
  const [catalogMode, setCatalogMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('catalog') === '1' || params.get('embed') === '1';
  });

  const [activeView, setActiveView] = useState<AppPrimaryView>('dashboard');
  const [selectedPalletId, setSelectedPalletId] = useState<string>('');
  const [intakePalletId, setIntakePalletId] = useState<string | undefined>(undefined);
  const [auditInitialPalletId, setAuditInitialPalletId] = useState<string | undefined>(undefined);
  const [auditAutoOpenScanner, setAuditAutoOpenScanner] = useState<boolean>(false);

  // Selected Item modal
  const [activeItem, setActiveItem] = useState<PalletItem | null>(null);
  const [handledSkuQuery, setHandledSkuQuery] = useState(false);

  // Modals
  const [boothsModalOpen, setBoothsModalOpen] = useState(false);
  const [salesModalOpen, setSalesModalOpen] = useState(false);
  const [salesInitialTab, setSalesInitialTab] = useState<'reconcile' | 'cash_sale' | 'history'>(
    'reconcile'
  );
  const [tagPrintOpen, setTagPrintOpen] = useState(false);
  const [tagPrintFilter, setTagPrintFilter] = useState<'active' | 'unprinted' | 'recent' | 'all'>(
    'unprinted'
  );
  const [tagPrintSelectedIds, setTagPrintSelectedIds] = useState<string[] | undefined>(undefined);
  const [markdownOpen, setMarkdownOpen] = useState(false);
  const [markdownBoothFilter, setMarkdownBoothFilter] = useState<string | undefined>(undefined);
  const [priceSheetOpen, setPriceSheetOpen] = useState(false);
  const [inquiryOpen, setInquiryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Auto-open matching item when ?sku=... is present in URL
  useEffect(() => {
    if (!isHydrated || handledSkuQuery || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const skuParam = params.get('sku') || params.get('SKU');
    if (!skuParam) {
      setHandledSkuQuery(true);
      return;
    }
    if (items.length > 0) {
      const match = findMatchingInventoryItem(skuParam, items);
      if (match.item) {
        setActiveItem(match.item);
        if (match.item.palletId) {
          setSelectedPalletId(match.item.palletId);
        }
      }
      setHandledSkuQuery(true);
    }
  }, [isHydrated, handledSkuQuery, items]);

  // Keep activeItem fresh when items array updates
  const resolvedActiveItem = useMemo(() => {
    if (!activeItem) return null;
    return items.find((i) => i.id === activeItem.id) || activeItem;
  }, [activeItem, items]);

  const activeSummaryPill = useMemo(() => {
    const activeCount = items
      .filter((i) => i.status === 'Active')
      .reduce((s, i) => s + Math.max(1, Number(i.quantity) || 1), 0);
    return `${pallets.length} Lots · ${activeCount} Active Units`;
  }, [pallets.length, items]);

  const enterCatalogMode = () => {
    setCatalogMode(true);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('catalog', '1');
      window.history.replaceState({}, '', url.toString());
    }
  };

  const exitCatalogMode = () => {
    setCatalogMode(false);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('catalog');
      window.history.replaceState({}, '', url.toString());
    }
  };

  // Auto-dismiss success sync toast after 6 seconds
  useEffect(() => {
    if (!syncToast || syncToast.tone !== 'ok') return;
    const t = setTimeout(() => setSyncToast(null), 6000);
    return () => clearTimeout(t);
  }, [syncToast]);

  const executePushToDrive = useCallback(
    async (accessToken: string, targetFolder: string) => {
      const payload = buildDriveBackupPayload({
        pallets,
        items,
        auditLogs,
        salesLedger,
        mileageLogs,
        salesAliases,
        stores,
      });
      const res = await pushBackupToDrive(accessToken, targetFolder, payload);
      await updateSettings({
        lastDriveSyncAt: new Date().toISOString(),
        lastSyncedRemoteModifiedAt: res.modifiedTime,
        lastSyncedRemoteFileId: res.fileId,
      });
      setSyncToast({
        tone: 'ok',
        text: `Synced to Drive: saved "${res.fileName}" in Neon Pallets / Backups.`,
      });
    },
    [pallets, items, auditLogs, salesLedger, mileageLogs, salesAliases, stores, updateSettings]
  );

  const executePullFromDrive = useCallback(
    async (accessToken: string, remoteEntry: DriveFileEntry) => {
      await createSnapshot('Before Smart Sync Pull', false);
      const pulled = await downloadDriveBackupPayload(accessToken, remoteEntry);
      const { summary } = await importBackupPayload(pulled, { markLocalModified: false });
      await updateSettings({
        lastDriveSyncAt: new Date().toISOString(),
        lastSyncedRemoteModifiedAt: remoteEntry.modifiedTime || new Date().toISOString(),
        lastSyncedRemoteFileId: remoteEntry.id,
      });
      setSyncToast({
        tone: 'ok',
        text: `Synced from Drive: loaded ${summary.palletCount} pallet(s), ${summary.activeUnits} active / ${summary.soldUnits} sold (local Safety Snapshot saved first).`,
      });
    },
    [createSnapshot, importBackupPayload, updateSettings]
  );

  const handleSmartSync = useCallback(async () => {
    if (isSyncing) return;
    if (!isOnline) {
      setSyncToast({
        tone: 'warn',
        text: 'You are offline — changes stay safely saved on this device until you reconnect.',
      });
      return;
    }
    const clientId = (settings.googleClientId || '').trim();
    if (!clientId) {
      setSyncToast({
        tone: 'warn',
        text: 'Add your Google OAuth Client ID in Settings → Google Drive Sync to enable 1-click Sync.',
      });
      setSettingsOpen(true);
      return;
    }

    setIsSyncing(true);
    setSyncToast(null);
    setSyncConflict(null);
    try {
      let tokenStr: string;
      if (driveToken && !isDriveTokenExpired(driveToken.expiresAt)) {
        tokenStr = driveToken.accessToken;
      } else {
        const fresh = await requestDriveAccessToken(clientId, {
          fullDriveScope: settings.googleDriveFullScope ?? true,
        });
        setDriveToken(fresh);
        tokenStr = fresh.accessToken;
      }

      const targetFolder =
        (settings.driveFolderId || '').trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID;
      const remoteLatest = await findLatestDriveBackupEntry(tokenStr, targetFolder);
      const decision = decideSmartSyncAction({
        hasLocalData: pallets.length > 0 || items.length > 0,
        lastLocalModifiedAt: settings.lastLocalModifiedAt,
        lastDriveSyncAt: settings.lastDriveSyncAt,
        lastSyncedRemoteModifiedAt: settings.lastSyncedRemoteModifiedAt,
        lastSyncedRemoteFileId: settings.lastSyncedRemoteFileId,
        remoteLatest,
      });

      if (decision.action === 'push') {
        await executePushToDrive(tokenStr, targetFolder);
      } else if (decision.action === 'pull' && remoteLatest) {
        await executePullFromDrive(tokenStr, remoteLatest);
      } else if (decision.action === 'conflict' && remoteLatest) {
        setSyncConflict({
          remoteEntry: remoteLatest,
          accessToken: tokenStr,
          targetFolder,
          reason: decision.reason,
        });
      } else {
        await updateSettings({
          lastDriveSyncAt: new Date().toISOString(),
          ...(remoteLatest
            ? {
                lastSyncedRemoteModifiedAt: remoteLatest.modifiedTime,
                lastSyncedRemoteFileId: remoteLatest.id,
              }
            : {}),
        });
        setSyncToast({
          tone: 'ok',
          text: 'Already up to date with Google Drive.',
        });
      }
    } catch (err) {
      if (err instanceof DriveApiError) {
        if (err.requiresReauth) setDriveToken(null);
        setSyncToast({ tone: 'err', text: err.message });
      } else {
        setSyncToast({
          tone: 'err',
          text: err instanceof Error ? err.message : 'Smart Sync failed.',
        });
      }
    } finally {
      setIsSyncing(false);
    }
  }, [
    isSyncing,
    isOnline,
    settings,
    driveToken,
    setDriveToken,
    pallets.length,
    items.length,
    executePushToDrive,
    executePullFromDrive,
    updateSettings,
  ]);

  const handleResolveSyncConflict = async (choice: 'pull' | 'push') => {
    if (!syncConflict) return;
    const { accessToken, remoteEntry, targetFolder } = syncConflict;
    setSyncConflict(null);
    setIsSyncing(true);
    try {
      if (choice === 'pull') {
        await executePullFromDrive(accessToken, remoteEntry);
      } else {
        await executePushToDrive(accessToken, targetFolder);
      }
    } catch (err) {
      setSyncToast({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Conflict resolution failed.',
      });
    } finally {
      setIsSyncing(false);
    }
  };

  if (catalogMode && embedMode) {
    return (
      <Suspense fallback={<ViewFallback />}>
        <PublicCustomerCatalog embedMode />
      </Suspense>
    );
  }

  if (!isHydrated) {
    return (
      <div className="min-h-dvh bg-[#0b1020] text-slate-100 flex items-center justify-center p-6">
        <div className="neon-panel rounded-2xl px-6 py-5 flex items-center gap-3 text-sm font-mono text-cyan-300">
          <Loader2 size={20} className="animate-spin" aria-hidden="true" />
          <span>Hydrating Neon Pallets from IndexedDB...</span>
        </div>
      </div>
    );
  }

  if (catalogMode) {
    return (
      <Suspense fallback={<ViewFallback />}>
        <PublicCustomerCatalog onExitCatalog={exitCatalogMode} />
      </Suspense>
    );
  }

  return (
    <AppShell
      activeView={activeView}
      onNavigate={(view) => {
        if (view === 'audits') {
          setAuditInitialPalletId(undefined);
          setAuditAutoOpenScanner(false);
        }
        setActiveView(view);
      }}
      businessName={settings.businessName}
      isOnline={isOnline}
      hasGeminiKey={Boolean(settings.geminiApiKey.trim())}
      isSyncing={isSyncing}
      hasUnsyncedChanges={hasUnsyncedLocalChanges}
      lastDriveSyncAt={settings.lastDriveSyncAt}
      onSmartSync={() => void handleSmartSync()}
      syncToast={syncToast}
      onDismissSyncToast={() => setSyncToast(null)}
      activeSummaryPill={activeSummaryPill}
      onOpenBoothsTransfer={() => setBoothsModalOpen(true)}
      onOpenSalesReconcile={(tab = 'reconcile') => {
        setSalesInitialTab(tab);
        setSalesModalOpen(true);
      }}
      onOpenTagPrint={(filter = 'unprinted') => {
        setTagPrintFilter(filter);
        setTagPrintSelectedIds(undefined);
        setTagPrintOpen(true);
      }}
      onOpenMarkdownQueue={() => {
        setMarkdownBoothFilter(undefined);
        setMarkdownOpen(true);
      }}
      onOpenPriceSheet={() => setPriceSheetOpen(true)}
      onOpenCustomerInquiry={() => setInquiryOpen(true)}
      onOpenSettings={() => setSettingsOpen(true)}
      onOpenCatalogView={enterCatalogMode}
    >
      {activeView === 'dashboard' && (
        <DashboardView
          onSelectPallet={(pid) => {
            setSelectedPalletId(pid);
            setActiveView('pallet');
          }}
          onOpenIntake={(pid) => {
            setIntakePalletId(pid);
            setActiveView('intake');
          }}
          onOpenItem={(item) => setActiveItem(item)}
          onOpenBoothsTransfer={() => setBoothsModalOpen(true)}
          onOpenSalesReconcile={(tab = 'reconcile') => {
            setSalesInitialTab(tab);
            setSalesModalOpen(true);
          }}
          onOpenTagPrint={(filter = 'unprinted', selectedIds) => {
            setTagPrintFilter(filter);
            setTagPrintSelectedIds(selectedIds);
            setTagPrintOpen(true);
          }}
          onOpenMarkdownQueue={(boothFilter) => {
            setMarkdownBoothFilter(boothFilter);
            setMarkdownOpen(true);
          }}
          onOpenAudits={() => {
            setAuditInitialPalletId(undefined);
            setAuditAutoOpenScanner(false);
            setActiveView('audits');
          }}
        />
      )}

      {activeView === 'pallet' && (
        <PalletDetailView
          palletId={selectedPalletId}
          onBack={() => setActiveView('dashboard')}
          onOpenIntake={(pid) => {
            setIntakePalletId(pid);
            setActiveView('intake');
          }}
          onOpenItem={(item) => setActiveItem(item)}
          onOpenTagPrint={(selectedIds) => {
            setTagPrintFilter('all');
            setTagPrintSelectedIds(selectedIds);
            setTagPrintOpen(true);
          }}
          onOpenAudit={(pid) => {
            setAuditInitialPalletId(pid);
            setAuditAutoOpenScanner(true);
            setActiveView('audits');
          }}
        />
      )}

      {activeView === 'intake' && (
        <IntakeView
          initialPalletId={intakePalletId}
          onCommittedToPallet={(pid) => {
            setSelectedPalletId(pid);
            setActiveView('pallet');
          }}
        />
      )}

      {activeView === 'lookup' && <LookupView onOpenItem={(item) => setActiveItem(item)} />}

      {activeView === 'audits' && (
        <Suspense fallback={<ViewFallback />}>
          <AuditsView
            initialPalletId={auditInitialPalletId}
            autoOpenScanner={auditAutoOpenScanner}
            onCloseScanner={() => setAuditAutoOpenScanner(false)}
            onBackToDashboard={() => setActiveView('dashboard')}
          />
        </Suspense>
      )}

      {activeView === 'taxes' && (
        <Suspense fallback={<ViewFallback />}>
          <TaxHubView initialTab="schedule_c" />
        </Suspense>
      )}

      {/* M3 Modals */}
      <ItemDetailsModal
        isOpen={Boolean(resolvedActiveItem)}
        item={resolvedActiveItem}
        onClose={() => setActiveItem(null)}
      />

      <BoothsTransferModal
        isOpen={boothsModalOpen}
        onClose={() => setBoothsModalOpen(false)}
      />

      {/* Smart Sync Conflict Protection Dialog */}
      <NeonDialog
        isOpen={Boolean(syncConflict)}
        onClose={() => setSyncConflict(null)}
        title="Sync Conflict Protection"
        subtitle="Both this device and Google Drive changed since your last sync"
        maxWidthClass="max-w-lg"
        footer={
          <button
            type="button"
            onClick={() => setSyncConflict(null)}
            className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
          >
            Cancel
          </button>
        }
      >
        {syncConflict && (
          <div className="space-y-3 text-xs">
            <p className="text-slate-300">{syncConflict.reason}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Left Card: Local Device (Green / Push) */}
              <div className="min-w-0 rounded-xl border border-lime-400/40 bg-slate-900 p-3.5 flex flex-col justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="font-bold text-lime-300">This Device (Local)</div>
                  <div className="font-mono text-white">
                    {pallets.length} pallet(s) · {items.length} listing(s)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Edited:{' '}
                    {settings.lastLocalModifiedAt
                      ? new Date(settings.lastLocalModifiedAt).toLocaleString()
                      : 'Unsynced changes'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleResolveSyncConflict('push')}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 text-slate-950 font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CloudUpload size={15} aria-hidden="true" />
                  <span>Push This Device</span>
                </button>
              </div>

              {/* Right Card: Google Drive Latest (Blue / Pull) */}
              <div className="min-w-0 rounded-xl border border-cyan-400/40 bg-slate-900 p-3.5 flex flex-col justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="font-bold text-cyan-300">Google Drive Latest</div>
                  <div
                    className="font-mono text-white break-all text-[11px] leading-snug"
                    title={syncConflict.remoteEntry.name}
                  >
                    {syncConflict.remoteEntry.name}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Updated:{' '}
                    {syncConflict.remoteEntry.modifiedTime
                      ? new Date(syncConflict.remoteEntry.modifiedTime).toLocaleString()
                      : 'Newer backup'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleResolveSyncConflict('pull')}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CloudDownload size={15} aria-hidden="true" />
                  <span>Pull from Drive</span>
                </button>
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              Safe either way: <strong>Push This Device</strong> (green) uploads your local copy as a new timestamped file in Drive, and <strong>Pull from Drive</strong> (blue) saves a local Safety Snapshot in Settings → Backups before loading Drive&apos;s copy.
            </p>
          </div>
        )}
      </NeonDialog>

      {/* Lazy M4 Modals */}
      <Suspense fallback={null}>
        {salesModalOpen && (
          <SalesReconcileModal
            isOpen={salesModalOpen}
            initialTab={salesInitialTab}
            onClose={() => setSalesModalOpen(false)}
          />
        )}
        {tagPrintOpen && (
          <TagPrintModal
            isOpen={tagPrintOpen}
            initialFilter={tagPrintFilter}
            initialSelectedIds={tagPrintSelectedIds}
            onClose={() => setTagPrintOpen(false)}
          />
        )}
        {markdownOpen && (
          <MarkdownQueueModal
            isOpen={markdownOpen}
            defaultAgeDays={30}
            initialBoothFilter={markdownBoothFilter}
            onOpenPrintTags={(ids) => {
              setMarkdownOpen(false);
              setTagPrintFilter('all');
              setTagPrintSelectedIds(ids);
              setTagPrintOpen(true);
            }}
            onClose={() => {
              setMarkdownOpen(false);
              setMarkdownBoothFilter(undefined);
            }}
          />
        )}
        {priceSheetOpen && (
          <PriceSheetModal
            isOpen={priceSheetOpen}
            onClose={() => setPriceSheetOpen(false)}
          />
        )}
        {inquiryOpen && (
          <CustomerInquiryModal
            isOpen={inquiryOpen}
            onClose={() => setInquiryOpen(false)}
          />
        )}
        {settingsOpen && (
          <SettingsSyncModal
            isOpen={settingsOpen}
            onClose={() => setSettingsOpen(false)}
          />
        )}
      </Suspense>
    </AppShell>
  );
}

export default function App() {
  return (
    <InventoryProvider>
      <NeonPalletsRoot />
    </InventoryProvider>
  );
}
