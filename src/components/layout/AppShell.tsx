import { useState, type ReactNode } from 'react';
import {
  ArrowLeftRight,
  Calculator,
  Camera,
  ClipboardCheck,
  LayoutDashboard,
  Loader2,
  Menu,
  MessageSquareText,
  PackagePlus,
  QrCode,
  Receipt,
  RefreshCw,
  Settings,
  Sparkles,
  TrendingDown,
  Wifi,
  WifiOff,
  X,
  FileImage,
} from 'lucide-react';

export type AppPrimaryView = 'dashboard' | 'pallet' | 'intake' | 'lookup' | 'audits' | 'taxes';

export interface AppShellProps {
  activeView: AppPrimaryView;
  onNavigate: (view: AppPrimaryView) => void;
  businessName: string;
  isOnline: boolean;
  hasGeminiKey: boolean;
  isSyncing?: boolean;
  hasUnsyncedChanges?: boolean;
  lastDriveSyncAt?: string;
  onSmartSync?: () => void;
  syncToast?: { tone: 'ok' | 'warn' | 'err'; text: string } | null;
  onDismissSyncToast?: () => void;
  onOpenBoothsTransfer: () => void;
  onOpenSalesReconcile: (tab?: 'reconcile' | 'cash_sale' | 'history') => void;
  onOpenTagPrint: (filter?: 'active' | 'unprinted' | 'recent' | 'all') => void;
  onOpenMarkdownQueue: () => void;
  onOpenPriceSheet: () => void;
  onOpenCustomerInquiry: () => void;
  onOpenSettings: () => void;
  onOpenCatalogView: () => void;
  activeSummaryPill?: string;
  children: ReactNode;
}

export default function AppShell({
  activeView,
  onNavigate,
  businessName,
  isOnline,
  hasGeminiKey,
  isSyncing = false,
  hasUnsyncedChanges = false,
  lastDriveSyncAt,
  onSmartSync,
  syncToast,
  onDismissSyncToast,
  onOpenBoothsTransfer,
  onOpenSalesReconcile,
  onOpenTagPrint,
  onOpenMarkdownQueue,
  onOpenPriceSheet,
  onOpenCustomerInquiry,
  onOpenSettings,
  onOpenCatalogView,
  activeSummaryPill,
  children,
}: AppShellProps) {
  const [toolsDrawerOpen, setToolsDrawerOpen] = useState(false);

  const primaryNav: Array<{
    id: AppPrimaryView;
    label: string;
    shortLabel: string;
    icon: typeof LayoutDashboard;
  }> = [
    { id: 'dashboard', label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard },
    { id: 'intake', label: 'Intake', shortLabel: 'Intake', icon: PackagePlus },
    { id: 'lookup', label: 'AI Lookup', shortLabel: 'Lookup', icon: Camera },
    { id: 'audits', label: 'Audits', shortLabel: 'Audits', icon: ClipboardCheck },
    { id: 'taxes', label: 'Tax Hub', shortLabel: 'Taxes', icon: Calculator },
  ];

  const isNavActive = (id: AppPrimaryView) =>
    activeView === id || (id === 'dashboard' && activeView === 'pallet');

  return (
    <div className="min-h-dvh w-full max-w-full overflow-x-clip flex flex-col bg-[#0b1020] text-slate-100">
      {/* Skip Link for keyboard navigation */}
      <a
        href="#neon-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:rounded-xl focus:bg-cyan-400 focus:text-slate-950 focus:font-bold"
      >
        Skip to main content
      </a>

      {/* Top App Bar */}
      <header className="no-print sticky top-0 z-30 border-b border-cyan-400/15 bg-[#0b1020]/95 backdrop-blur-md pt-safe">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2">
          {/* Brand */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="flex items-center gap-2.5 text-left cursor-pointer group min-w-0"
            >
              <span className="h-9 w-9 rounded-xl bg-gradient-to-br from-cyan-400 to-lime-400 text-slate-950 font-black text-sm flex items-center justify-center shadow-lg shadow-cyan-500/20 shrink-0">
                NP
              </span>
              <span className="min-w-0">
                <span className="block text-sm sm:text-base font-extrabold tracking-tight text-white truncate">
                  {businessName || 'Neon Pallets'}
                </span>
                <span className="hidden sm:block text-[11px] font-mono text-cyan-300/80 truncate">
                  {activeSummaryPill || 'Local-First Liquidation & Multi-Booth PWA'}
                </span>
              </span>
            </button>
          </div>

          {/* Desktop Primary Nav */}
          <nav aria-label="Primary" className="hidden lg:flex items-center gap-1">
            {primaryNav.map((item) => {
              const Icon = item.icon;
              const active = isNavActive(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-cyan-400/15 text-cyan-300 border border-cyan-400/40 shadow-sm shadow-cyan-500/10'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800/70 border border-transparent'
                  }`}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Status + Quick Action Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-mono border ${
                isOnline
                  ? 'bg-lime-400/10 text-lime-300 border-lime-400/30'
                  : 'bg-amber-400/15 text-amber-300 border-amber-400/35'
              }`}
              title={isOnline ? 'Online' : 'Offline — local IndexedDB active'}
            >
              {isOnline ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
              <span className="hidden sm:inline">{isOnline ? 'Online' : 'Offline'}</span>
            </span>

            {onSmartSync && (
              <button
                type="button"
                disabled={isSyncing}
                onClick={onSmartSync}
                aria-label="One-Click Smart Sync with Google Drive"
                title={
                  lastDriveSyncAt
                    ? `Smart Sync with Google Drive (last synced ${new Date(lastDriveSyncAt).toLocaleString()})`
                    : 'One-Click Smart Sync with Google Drive'
                }
                className={`touch-target relative inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer whitespace-nowrap disabled:opacity-60 ${
                  hasUnsyncedChanges
                    ? 'bg-cyan-400/20 hover:bg-cyan-400/30 text-cyan-200 border-cyan-400/50'
                    : 'bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 border-slate-700'
                }`}
              >
                {isSyncing ? (
                  <Loader2 size={14} className="animate-spin text-cyan-300" aria-hidden="true" />
                ) : (
                  <RefreshCw size={14} className="text-cyan-300" aria-hidden="true" />
                )}
                <span>{isSyncing ? 'Syncing' : 'Sync'}</span>
                {hasUnsyncedChanges && !isSyncing && (
                  <span
                    className="h-2 w-2 rounded-full bg-lime-400 shrink-0"
                    title="Local changes ready to sync to Drive"
                  />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => onOpenSalesReconcile('reconcile')}
              className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-lime-400/15 hover:bg-lime-400/25 text-lime-300 border border-lime-400/35 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Receipt size={14} aria-hidden="true" />
              <span>Reconcile</span>
            </button>

            <button
              type="button"
              onClick={onOpenBoothsTransfer}
              className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 border border-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <ArrowLeftRight size={14} className="text-cyan-300" aria-hidden="true" />
              <span>Booths</span>
            </button>

            <button
              type="button"
              onClick={() => setToolsDrawerOpen((v) => !v)}
              aria-expanded={toolsDrawerOpen}
              aria-label="Open quick tools menu"
              className="touch-target inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 border border-slate-700 text-xs font-semibold cursor-pointer"
            >
              {toolsDrawerOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
              <span className="hidden sm:inline">Tools</span>
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Settings and Sync"
              className="touch-target inline-flex items-center justify-center px-2.5 py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 text-slate-200 border border-slate-700 cursor-pointer relative"
            >
              <Settings size={16} aria-hidden="true" />
              {!hasGeminiKey && (
                <span
                  className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-400"
                  title="Gemini key not configured yet"
                />
              )}
            </button>
          </div>
        </div>

        {/* Collapsible Quick Tools Strip */}
        {syncToast && (
          <div
            role="status"
            className={`border-t px-3 sm:px-6 py-2 text-xs flex items-center justify-between gap-2 ${
              syncToast.tone === 'err'
                ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
                : syncToast.tone === 'warn'
                  ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                  : 'bg-lime-500/15 border-lime-400/40 text-lime-200'
            }`}
          >
            <span className="max-w-7xl mx-auto flex-1 truncate">{syncToast.text}</span>
            {onDismissSyncToast && (
              <button
                type="button"
                onClick={onDismissSyncToast}
                aria-label="Dismiss sync notification"
                className="p-1 rounded-lg hover:bg-black/20 cursor-pointer shrink-0"
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {toolsDrawerOpen && (
          <div className="border-t border-slate-800 bg-[#11182c] px-3 sm:px-6 py-3">
            <div className="max-w-7xl mx-auto grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenBoothsTransfer();
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <ArrowLeftRight size={15} className="text-cyan-300 shrink-0" aria-hidden="true" />
                <span className="truncate">Booth Transfer</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenSalesReconcile('reconcile');
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <Receipt size={15} className="text-lime-300 shrink-0" aria-hidden="true" />
                <span className="truncate">CSV Sales Sync</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenTagPrint('unprinted');
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <QrCode size={15} className="text-cyan-300 shrink-0" aria-hidden="true" />
                <span className="truncate">Print QR Tags</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenMarkdownQueue();
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <TrendingDown size={15} className="text-amber-300 shrink-0" aria-hidden="true" />
                <span className="truncate">Markdown Queue</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenPriceSheet();
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <FileImage size={15} className="text-violet-300 shrink-0" aria-hidden="true" />
                <span className="truncate">Photo Price Sheet</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenCustomerInquiry();
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <MessageSquareText size={15} className="text-cyan-300 shrink-0" aria-hidden="true" />
                <span className="truncate">Buyer Reply Tool</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenSalesReconcile('cash_sale');
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <Sparkles size={15} className="text-lime-300 shrink-0" aria-hidden="true" />
                <span className="truncate">Cash Self-Checkout</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolsDrawerOpen(false);
                  onOpenCatalogView();
                }}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-100 cursor-pointer text-left"
              >
                <LayoutDashboard size={15} className="text-cyan-300 shrink-0" aria-hidden="true" />
                <span className="truncate">Public Catalog</span>
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main
        id="neon-main-content"
        tabIndex={-1}
        className="flex-1 w-full min-w-0 max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-24 lg:pb-10"
      >
        {children}
      </main>

      {/* Mobile 5-Tab Bottom Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="no-print lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-cyan-400/20 bg-[#0b1020]/95 backdrop-blur-md pb-safe"
      >
        <div className="grid grid-cols-5 gap-1 px-1.5 pt-1.5">
          {primaryNav.map((item) => {
            const Icon = item.icon;
            const active = isNavActive(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                aria-current={active ? 'page' : undefined}
                aria-label={item.id === 'lookup' ? item.label : undefined}
                className={`touch-target flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 px-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-cyan-400/15 text-cyan-300 border border-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                <Icon size={18} aria-hidden="true" />
                <span className="truncate max-w-full">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
