import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import BoothsTransferModal from './components/booths/BoothsTransferModal';
import DashboardView from './components/dashboard/DashboardView';
import IntakeView from './components/intake/IntakeView';
import AppShell, { type AppPrimaryView } from './components/layout/AppShell';
import LookupView from './components/lookup/LookupView';
import ItemDetailsModal from './components/pallets/ItemDetailsModal';
import PalletDetailView from './components/pallets/PalletDetailView';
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
  const { isHydrated, pallets, items, settings } = useInventory();

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Query-param routing (?catalog=1 and ?sku=...) — never pathname routes
  const [catalogMode, setCatalogMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return params.get('catalog') === '1';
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
      onOpenMarkdownQueue={() => setMarkdownOpen(true)}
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
          onOpenMarkdownQueue={() => setMarkdownOpen(true)}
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
            onOpenPrintTags={(ids) => {
              setMarkdownOpen(false);
              setTagPrintFilter('all');
              setTagPrintSelectedIds(ids);
              setTagPrintOpen(true);
            }}
            onClose={() => setMarkdownOpen(false)}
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
