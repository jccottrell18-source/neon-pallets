import { useMemo, useState } from 'react';
import {
  Archive,
  ArrowRight,
  ArrowUpRight,
  CheckSquare,
  ExternalLink,
  Layers,
  MapPin,
  Package,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  Search,
  Square,
  Store,
  Trash2,
  TrendingUp,
  AlertTriangle,
  Clock,
  Sparkles,
} from 'lucide-react';
import { useInventory } from '../../state/InventoryContext';
import { getItemRootId, type Pallet, type PalletItem } from '../../types';
import { getPalletLandedCost } from '../../utils/costCalculator';
import {
  formatBoothOptionLabel,
  formatBoothShortLabel,
  normalizeBoothNumber,
} from '../../utils/storeDirectory';
import { getRenderableImageSrc, parseImageUrls, sanitizeExternalUrl } from '../../utils/imageUtils';
import NeonDialog from '../layout/NeonDialog';

export interface DashboardViewProps {
  onSelectPallet: (palletId: string) => void;
  onOpenIntake: (palletId?: string) => void;
  onOpenItem: (item: PalletItem) => void;
  onOpenBoothsTransfer: () => void;
  onOpenSalesReconcile: (tab?: 'reconcile' | 'cash_sale' | 'history') => void;
  onOpenTagPrint: (filter?: 'active' | 'unprinted' | 'recent' | 'all', selectedIds?: string[]) => void;
  onOpenMarkdownQueue: () => void;
  onOpenAudits: () => void;
}

function daysSince(iso?: string): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
}

export default function DashboardView({
  onSelectPallet,
  onOpenIntake,
  onOpenItem,
  onOpenBoothsTransfer,
  onOpenSalesReconcile,
  onOpenTagPrint,
  onOpenMarkdownQueue,
  onOpenAudits,
}: DashboardViewProps) {
  const {
    pallets,
    items,
    salesLedger,
    stores,
    settings,
    addPallet,
    updatePallet,
    deletePallets,
    upsertItems,
    upsertStore,
  } = useInventory();

  const [sectionTab, setSectionTab] = useState<'pallets' | 'inventory' | 'restock' | 'listings'>('pallets');
  const [palletSearch, setPalletSearch] = useState('');
  const [palletStatusTab, setPalletStatusTab] = useState<'Active' | 'Archived' | 'All'>('Active');
  const [palletBoothFilter, setPalletBoothFilter] = useState<string>('All');
  const [selectedPalletIds, setSelectedPalletIds] = useState<string[]>([]);

  // Master Inventory quick search state
  const [invSearch, setInvSearch] = useState('');
  const [invStatus, setInvStatus] = useState<'All' | 'Active' | 'Sold' | 'Stolen' | 'Damaged' | 'Stale'>('All');
  const [invBooth, setInvBooth] = useState<string>('All');

  // Create Pallet Modal (single or bulk multi-line)
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createMode, setCreateMode] = useState<'single' | 'bulk'>('single');
  const [newName, setNewName] = useState('');
  const [newMerchPrice, setNewMerchPrice] = useState('');
  const [newPremium, setNewPremium] = useState('');
  const [newFreight, setNewFreight] = useState('');
  const [newOtherFees, setNewOtherFees] = useState('');
  const [newSupplier, setNewSupplier] = useState('');
  const [newDatePurchased, setNewDatePurchased] = useState(() => new Date().toISOString().slice(0, 10));
  const [newBooth, setNewBooth] = useState(() => settings.preferredBoothNumber || '713-CRA');
  const [newLocationNote, setNewLocationNote] = useState('');
  const [bulkLinesText, setBulkLinesText] = useState('');

  // Quick assign unassigned items
  const [quickAssignTarget, setQuickAssignTarget] = useState(() => settings.preferredBoothNumber || '713-CRA');

  // KPI Metrics
  const kpis = useMemo(() => {
    const totalInvested = pallets.reduce((s, p) => s + getPalletLandedCost(p), 0);
    let grossRevenue = 0;
    let soldCogs = 0;
    let projectedActiveValue = 0;
    let activeUnits = 0;
    let soldUnits = 0;
    let stolenUnits = 0;
    let damagedUnits = 0;
    let shrinkageLoss = 0;
    let staleUnits = 0;

    for (const item of items) {
      const qty = Math.max(1, Number(item.quantity) || 1);
      const cogs = Number(item.costBasis) || 0;
      const resale = Number(item.resaleValue) || 0;
      if (item.status === 'Sold' || item.status === 'Installed') {
        const unitSale =
          item.soldPrice !== null && item.soldPrice !== undefined
            ? Number(item.soldPrice)
            : resale;
        grossRevenue += unitSale * qty;
        soldCogs += cogs * qty;
        soldUnits += qty;
      } else if (item.status === 'Active') {
        projectedActiveValue += resale * qty;
        activeUnits += qty;
        if (daysSince(item.dateAdded) >= 30) staleUnits += qty;
      } else if (item.status === 'Stolen' || item.status === 'Lost') {
        stolenUnits += qty;
        shrinkageLoss += cogs * qty;
      } else if (item.status === 'Damaged') {
        damagedUnits += qty;
        shrinkageLoss += cogs * qty;
      }
    }

    const totalOpEx = salesLedger.reduce(
      (sum, e) =>
        sum +
        (Number(e.totalCcFees) || 0) +
        (Number(e.totalConsFees) || 0) +
        (Number(e.totalCommFees) || 0) +
        (Number(e.totalRentExpenses) || 0) +
        (Number(e.vipFee) || 0) +
        (Number(e.suppliesExpense) || 0) +
        (Number(e.totalOtherExpenses) || 0),
      0
    );

    const trueNetProfit = grossRevenue - soldCogs - totalOpEx;

    return {
      totalInvested,
      grossRevenue,
      soldCogs,
      totalOpEx,
      trueNetProfit,
      projectedActiveValue,
      activeUnits,
      soldUnits,
      stolenUnits,
      damagedUnits,
      shrinkageLoss,
      staleUnits,
    };
  }, [pallets, items, salesLedger]);

  // Per-booth breakdown preserving exact booth tags ('713', '713-CRA', '713-LAF', custom, and Unassigned)
  const boothBreakdown = useMemo(() => {
    const map = new Map<
      string,
      {
        boothKey: string;
        label: string;
        activeUnits: number;
        soldUnits: number;
        activeValue: number;
        soldRevenue: number;
      }
    >();

    const ensureBucket = (rawBooth?: string) => {
      const norm = normalizeBoothNumber(rawBooth);
      const key = norm || '__UNASSIGNED__';
      let bucket = map.get(key);
      if (!bucket) {
        bucket = {
          boothKey: norm,
          label: norm ? formatBoothShortLabel(norm, stores) : 'Unassigned Backstock',
          activeUnits: 0,
          soldUnits: 0,
          activeValue: 0,
          soldRevenue: 0,
        };
        map.set(key, bucket);
      }
      return bucket;
    };

    for (const s of stores) {
      ensureBucket(s.boothNumber);
    }

    for (const item of items) {
      const bucket = ensureBucket(item.boothNumber);
      const qty = Math.max(1, Number(item.quantity) || 1);
      if (item.status === 'Active') {
        bucket.activeUnits += qty;
        bucket.activeValue += (Number(item.resaleValue) || 0) * qty;
      } else if (item.status === 'Sold' || item.status === 'Installed') {
        bucket.soldUnits += qty;
        const unitSale =
          item.soldPrice !== null && item.soldPrice !== undefined
            ? Number(item.soldPrice)
            : Number(item.resaleValue) || 0;
        bucket.soldRevenue += unitSale * qty;
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (!a.boothKey) return 1;
      if (!b.boothKey) return -1;
      return b.activeUnits + b.soldUnits - (a.activeUnits + a.soldUnits);
    });
  }, [items, stores]);

  // Booth Restock Checklist: sold in a booth + active sibling in backstock or another booth
  const restockSuggestions = useMemo(() => {
    const soldByRoot = new Map<string, PalletItem[]>();
    const backstockByRoot = new Map<string, PalletItem[]>();

    for (const item of items) {
      const root = item.rootId || getItemRootId(item) || item.id;
      if (item.status === 'Sold') {
        const list = soldByRoot.get(root) || [];
        list.push(item);
        soldByRoot.set(root, list);
      } else if (item.status === 'Active' && !normalizeBoothNumber(item.boothNumber)) {
        const list = backstockByRoot.get(root) || [];
        list.push(item);
        backstockByRoot.set(root, list);
      }
    }

    const suggestions: Array<{
      soldItem: PalletItem;
      backstockItem: PalletItem;
      targetBooth: string;
    }> = [];

    for (const [root, soldList] of soldByRoot.entries()) {
      const backstockList = backstockByRoot.get(root);
      if (!backstockList || backstockList.length === 0) continue;
      for (const s of soldList) {
        const b = normalizeBoothNumber(s.boothNumber);
        if (b) {
          suggestions.push({
            soldItem: s,
            backstockItem: backstockList[0],
            targetBooth: b,
          });
          break;
        }
      }
    }
    return suggestions;
  }, [items]);

  // Live Listings Feed
  const liveListings = useMemo(
    () =>
      items.filter(
        (it) =>
          it.status === 'Active' &&
          (Boolean(sanitizeExternalUrl(it.facebookUrl)) || Boolean(sanitizeExternalUrl(it.ebayUrl)))
      ),
    [items]
  );

  // Pallet Stats Map
  const palletStatsMap = useMemo(() => {
    const stats = new Map<
      string,
      { activeUnits: number; soldUnits: number; projectedValue: number; revenue: number; count: number }
    >();
    for (const it of items) {
      const cur = stats.get(it.palletId) || {
        activeUnits: 0,
        soldUnits: 0,
        projectedValue: 0,
        revenue: 0,
        count: 0,
      };
      const qty = Math.max(1, Number(it.quantity) || 1);
      cur.count += 1;
      if (it.status === 'Active') {
        cur.activeUnits += qty;
        cur.projectedValue += (Number(it.resaleValue) || 0) * qty;
      } else if (it.status === 'Sold' || it.status === 'Installed') {
        cur.soldUnits += qty;
        cur.revenue +=
          (it.soldPrice !== null && it.soldPrice !== undefined
            ? Number(it.soldPrice)
            : Number(it.resaleValue) || 0) * qty;
      }
      stats.set(it.palletId, cur);
    }
    return stats;
  }, [items]);

  const filteredPallets = useMemo(() => {
    const q = palletSearch.trim().toLowerCase();
    return pallets.filter((p) => {
      const status = p.status || 'Active';
      if (palletStatusTab !== 'All' && status !== palletStatusTab) return false;
      const pBooth = normalizeBoothNumber(p.boothNumber);
      if (palletBoothFilter === 'Unassigned' && pBooth) return false;
      if (
        palletBoothFilter !== 'All' &&
        palletBoothFilter !== 'Unassigned' &&
        pBooth.toLowerCase() !== palletBoothFilter.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.supplier || '').toLowerCase().includes(q) ||
        (p.boothNumber || '').toLowerCase().includes(q) ||
        (p.storeLocation || '').toLowerCase().includes(q)
      );
    });
  }, [pallets, palletSearch, palletStatusTab, palletBoothFilter]);

  const filteredInventory = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    return items.filter((it) => {
      if (invStatus === 'Stale') {
        if (it.status !== 'Active' || daysSince(it.dateAdded) < 30) return false;
      } else if (invStatus !== 'All' && it.status !== invStatus) {
        return false;
      }
      const b = normalizeBoothNumber(it.boothNumber);
      if (invBooth === 'Unassigned' && b) return false;
      if (invBooth !== 'All' && invBooth !== 'Unassigned' && b.toLowerCase() !== invBooth.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.sku.toLowerCase().includes(q) ||
        (it.modelNumber || '').toLowerCase().includes(q) ||
        (it.description || '').toLowerCase().includes(q)
      );
    });
  }, [items, invSearch, invStatus, invBooth]);

  const unassignedActiveItems = useMemo(
    () => items.filter((i) => i.status === 'Active' && !normalizeBoothNumber(i.boothNumber)),
    [items]
  );

  const handleCreatePallet = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanBooth = normalizeBoothNumber(newBooth);
    if (cleanBooth) {
      await upsertStore({
        boothNumber: cleanBooth,
        ...(newLocationNote.trim() ? { address: newLocationNote.trim() } : {}),
      });
    }

    if (createMode === 'single') {
      if (!newName.trim()) return;
      const merch = Math.max(0, Number(newMerchPrice) || 0);
      const prem = Math.max(0, Number(newPremium) || 0);
      const freight = Math.max(0, Number(newFreight) || 0);
      const other = Math.max(0, Number(newOtherFees) || 0);
      const total = Number((merch + prem + freight + other).toFixed(2));
      const newPallet: Pallet = {
        id: `pallet-${Date.now()}`,
        name: newName.trim(),
        merchandisePrice: merch,
        buyersPremium: prem,
        inboundFreight: freight,
        otherLandedFees: other,
        purchaseCost: total,
        supplier: newSupplier.trim() || 'Wholesale Liquidator',
        datePurchased: newDatePurchased || new Date().toISOString().slice(0, 10),
        boothNumber: cleanBooth || undefined,
        storeLocation: newLocationNote.trim() || undefined,
        sheetId: null,
        status: 'Active',
      };
      await addPallet(newPallet);
      setNewName('');
      setNewMerchPrice('');
      setNewPremium('');
      setNewFreight('');
      setNewOtherFees('');
      setNewSupplier('');
      setShowCreateModal(false);
      onSelectPallet(newPallet.id);
      return;
    }

    // Bulk multi-line creation: "Pallet Name, Cost, Supplier"
    const lines = bulkLinesText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(/[,\t|]+/).map((s) => s.trim());
      const pName = parts[0];
      if (!pName) continue;
      const pCost = Math.max(0, Number(String(parts[1] || '0').replace(/[^0-9.]/g, '')) || 0);
      const pSupplier = parts[2] || newSupplier.trim() || 'Wholesale Liquidator';
      await addPallet({
        id: `pallet-${Date.now()}-${i}`,
        name: pName,
        merchandisePrice: pCost,
        purchaseCost: pCost,
        supplier: pSupplier,
        datePurchased: newDatePurchased || new Date().toISOString().slice(0, 10),
        boothNumber: cleanBooth || undefined,
        storeLocation: newLocationNote.trim() || undefined,
        sheetId: null,
        status: 'Active',
      });
    }
    setBulkLinesText('');
    setShowCreateModal(false);
  };

  const handleBulkToggleArchive = async (nextStatus: 'Active' | 'Archived') => {
    for (const id of selectedPalletIds) {
      const p = pallets.find((x) => x.id === id);
      if (p) {
        await updatePallet({ ...p, status: nextStatus });
      }
    }
    setSelectedPalletIds([]);
  };

  const handleBulkDeletePallets = async () => {
    if (selectedPalletIds.length === 0) return;
    if (
      !window.confirm(
        `Delete ${selectedPalletIds.length} pallet(s) and all their items? A Safety Restore Point will be saved automatically.`
      )
    ) {
      return;
    }
    await deletePallets(selectedPalletIds);
    setSelectedPalletIds([]);
  };

  const handleQuickAssignBackstock = async () => {
    const cleanBooth = normalizeBoothNumber(quickAssignTarget);
    if (!cleanBooth || unassignedActiveItems.length === 0) return;
    const now = new Date().toISOString();
    await upsertStore({ boothNumber: cleanBooth });
    await upsertItems(
      unassignedActiveItems.map((it) => ({
        ...it,
        boothNumber: cleanBooth,
        dateUpdated: now,
      }))
    );
  };

  const handleRestockMove = async (backstockItem: PalletItem, targetBooth: string) => {
    const now = new Date().toISOString();
    await upsertItems([
      {
        ...backstockItem,
        boothNumber: targetBooth,
        dateUpdated: now,
      },
    ]);
  };

  const fmtUsd = (n: number) =>
    n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

  return (
    <div className="space-y-6">
      {/* Hero Header & Quick Actions */}
      <section className="neon-panel rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-400/10 border border-cyan-400/30 text-cyan-300 text-[11px] font-mono">
            <Sparkles size={12} aria-hidden="true" />
            <span>{pallets.length} Lots · {kpis.activeUnits} Active Units · {kpis.soldUnits} Sold</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white mt-1.5">
            Liquidation Command Center
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Track pallet landed costs, multi-booth inventory ({stores.map((s) => s.boothNumber).join(', ')}), and net profit offline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-3.5 py-2.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 shadow-lg shadow-cyan-500/15 cursor-pointer"
          >
            <Plus size={15} aria-hidden="true" />
            <span>Buy / Add Pallet</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenIntake()}
            className="px-3.5 py-2.5 rounded-xl bg-lime-400/15 hover:bg-lime-400/25 text-lime-300 border border-lime-400/35 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Layers size={15} aria-hidden="true" />
            <span>AI Intake</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenSalesReconcile('reconcile')}
            className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Receipt size={15} className="text-lime-300" aria-hidden="true" />
            <span>Sales Sync</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenTagPrint('unprinted')}
            className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <QrCode size={15} className="text-cyan-300" aria-hidden="true" />
            <span>QR Tags</span>
          </button>
          <button
            type="button"
            onClick={onOpenAudits}
            className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Store size={15} className="text-amber-300" aria-hidden="true" />
            <span>Booth Audit</span>
          </button>
        </div>
      </section>

      {/* P&L KPI Cards */}
      <section aria-label="Profit and Loss KPIs" className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Total Invested
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-white tabular-nums mt-1">
            {fmtUsd(kpis.totalInvested)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{pallets.length} lot(s) landed</div>
        </div>

        <div className="rounded-2xl border border-lime-400/25 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-lime-300">
            Gross Revenue
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-lime-300 tabular-nums mt-1">
            {fmtUsd(kpis.grossRevenue)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{kpis.soldUnits} units sold</div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Sold COGS
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-slate-100 tabular-nums mt-1">
            {fmtUsd(kpis.soldCogs)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">MSRP-weighted basis</div>
        </div>

        <div
          className={`rounded-2xl border p-3.5 ${
            kpis.trueNetProfit >= 0
              ? 'border-cyan-400/35 bg-cyan-400/10'
              : 'border-rose-400/35 bg-rose-400/10'
          }`}
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-200 flex items-center gap-1">
            <TrendingUp size={12} aria-hidden="true" />
            <span>True Net Profit</span>
          </div>
          <div className="text-lg sm:text-xl font-mono font-black text-white tabular-nums mt-1">
            {fmtUsd(kpis.trueNetProfit)}
          </div>
          <div className="text-[11px] text-slate-300 mt-0.5">
            After {fmtUsd(kpis.totalOpEx)} OpEx
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
            Active Retail Value
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-cyan-300 tabular-nums mt-1">
            {fmtUsd(kpis.projectedActiveValue)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{kpis.activeUnits} active units</div>
        </div>

        <button
          type="button"
          onClick={onOpenMarkdownQueue}
          className="rounded-2xl border border-amber-400/25 bg-[#11182c] hover:border-amber-400/50 p-3.5 text-left transition-colors cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center justify-between">
            <span>Stale 30d+ / Loss</span>
            <Clock size={12} aria-hidden="true" />
          </div>
          <div className="text-lg sm:text-xl font-mono font-bold text-amber-200 tabular-nums mt-1">
            {kpis.staleUnits} stale
          </div>
          <div className="text-[11px] text-rose-300 mt-0.5">
            {kpis.stolenUnits + kpis.damagedUnits} shrink ({fmtUsd(kpis.shrinkageLoss)})
          </div>
        </button>
      </section>

      {/* Per-Booth Breakdown Strip */}
      <section className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MapPin size={16} className="text-cyan-300" aria-hidden="true" />
            <h2 className="text-sm font-bold text-white">Multi-Booth Inventory &amp; Sales Breakdown</h2>
          </div>
          <button
            type="button"
            onClick={onOpenBoothsTransfer}
            className="text-xs font-semibold text-cyan-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Manage Stores &amp; Transfer Stock</span>
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {boothBreakdown.map((b) => (
            <button
              key={b.boothKey || 'unassigned'}
              type="button"
              onClick={() => {
                setInvBooth(b.boothKey || 'Unassigned');
                setSectionTab('inventory');
              }}
              className="rounded-xl border border-slate-800 bg-slate-900/70 hover:border-cyan-400/40 p-3 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white truncate">{b.label}</span>
                {b.boothKey && (
                  <span className="px-2 py-0.5 rounded-full bg-cyan-400/10 border border-cyan-400/30 text-[10px] font-mono text-cyan-300 shrink-0">
                    {b.boothKey}
                  </span>
                )}
              </div>
              <div className="mt-2 flex items-baseline justify-between text-xs font-mono tabular-nums">
                <span className="text-cyan-300">{b.activeUnits} active ({fmtUsd(b.activeValue)})</span>
                <span className="text-lime-300">{b.soldUnits} sold</span>
              </div>
            </button>
          ))}
        </div>

        {unassignedActiveItems.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs min-w-0">
            <span className="text-amber-200 flex items-center gap-1.5 min-w-0">
              <AlertTriangle size={14} className="shrink-0" />
              <span>
                {unassignedActiveItems.length} active listing(s) in Unassigned Backstock.
              </span>
            </span>
            <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
              <select
                aria-label="Assign unassigned backstock to booth"
                value={quickAssignTarget}
                onChange={(e) => setQuickAssignTarget(e.target.value)}
                className="min-w-0 flex-1 sm:flex-initial w-full max-w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-white"
              >
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleQuickAssignBackstock()}
                className="px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                Assign All
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Section Tabs: Pallets | Master Register | Restock Checklist | Live Listings */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 pb-2">
        {(
          [
            { id: 'pallets', label: `Pallets (${pallets.length})` },
            { id: 'inventory', label: `Master Register (${items.length})` },
            { id: 'restock', label: `Booth Restock (${restockSuggestions.length})` },
            { id: 'listings', label: `Live Listings (${liveListings.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSectionTab(tab.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
              sectionTab === tab.id
                ? 'bg-cyan-400/20 text-cyan-300 border border-cyan-400/40'
                : 'bg-slate-800/70 text-slate-300 hover:text-white border border-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Pallets Grid */}
      {sectionTab === 'pallets' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row gap-2.5 items-stretch md:items-center justify-between min-w-0">
            <div className="relative flex-1 min-w-0">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="Search pallets"
                value={palletSearch}
                onChange={(e) => setPalletSearch(e.target.value)}
                placeholder="Search pallets by name, supplier, or booth..."
                className="w-full min-w-0 pl-9 pr-3 py-2.5 rounded-xl bg-[#11182c] border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400 outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 min-w-0 w-full md:w-auto">
              <select
                aria-label="Filter pallets by booth"
                value={palletBoothFilter}
                onChange={(e) => setPalletBoothFilter(e.target.value)}
                className="min-w-0 w-full sm:w-auto max-w-full rounded-xl bg-[#11182c] border border-slate-700 px-3 py-2 text-xs text-white"
              >
                <option value="All">All Booths</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
                <option value="Unassigned">Unassigned</option>
              </select>

              <div className="flex rounded-xl bg-[#11182c] border border-slate-700 p-1">
                {(['Active', 'Archived', 'All'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setPalletStatusTab(st)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                      palletStatusTab === st
                        ? 'bg-cyan-400 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {selectedPalletIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/40 bg-cyan-400/10 px-4 py-2.5 text-xs">
              <span className="font-bold text-cyan-200">
                {selectedPalletIds.length} pallet(s) selected
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleBulkToggleArchive('Archived')}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Archive size={13} /> Archive
                </button>
                <button
                  type="button"
                  onClick={() => void handleBulkToggleArchive('Active')}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw size={13} /> Activate
                </button>
                <button
                  type="button"
                  onClick={() => void handleBulkDeletePallets()}
                  className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 size={13} /> Delete
                </button>
              </div>
            </div>
          )}

          {filteredPallets.length === 0 ? (
            <div className="neon-panel rounded-2xl p-8 text-center space-y-3">
              <Package size={36} className="mx-auto text-cyan-300/70" aria-hidden="true" />
              <h3 className="text-base font-bold text-white">No Pallets Found</h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Add your first wholesale pallet or import an existing backup JSON in Settings.
              </p>
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer"
              >
                + Add First Pallet
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {filteredPallets.map((pallet) => {
                const st = palletStatsMap.get(pallet.id) || {
                  activeUnits: 0,
                  soldUnits: 0,
                  projectedValue: 0,
                  revenue: 0,
                  count: 0,
                };
                const landedCost = getPalletLandedCost(pallet);
                const isSelected = selectedPalletIds.includes(pallet.id);

                return (
                  <article
                    key={pallet.id}
                    className={`neon-panel rounded-2xl p-4 flex flex-col justify-between gap-3 transition-all ${
                      isSelected ? 'ring-2 ring-cyan-400' : 'hover:border-cyan-400/40'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectPallet(pallet.id)}
                          className="text-left group cursor-pointer min-w-0 flex-1"
                        >
                          <h3 className="text-base font-bold text-white group-hover:text-cyan-300 transition-colors truncate">
                            {pallet.name}
                          </h3>
                          <p className="text-xs text-slate-400 truncate">
                            {pallet.supplier || 'Wholesale Lot'} · {pallet.datePurchased || 'No date'}
                          </p>
                        </button>
                        <button
                          type="button"
                          aria-label={`Select ${pallet.name}`}
                          onClick={() =>
                            setSelectedPalletIds((prev) =>
                              prev.includes(pallet.id)
                                ? prev.filter((id) => id !== pallet.id)
                                : [...prev, pallet.id]
                            )
                          }
                          className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 cursor-pointer"
                        >
                          {isSelected ? <CheckSquare size={18} className="text-cyan-300" /> : <Square size={18} />}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-200">
                          {pallet.boothNumber ? `Booth #${pallet.boothNumber}` : 'Unassigned'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full border ${
                            pallet.status === 'Archived'
                              ? 'bg-slate-800 text-slate-400 border-slate-700'
                              : 'bg-lime-400/10 text-lime-300 border-lime-400/30'
                          }`}
                        >
                          {pallet.status || 'Active'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-cyan-400/10 border border-cyan-400/25 text-cyan-300">
                          {st.activeUnits} active / {st.soldUnits} sold
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-1 text-xs font-mono tabular-nums">
                        <div className="rounded-xl bg-slate-900/80 p-2 border border-slate-800">
                          <div className="text-[10px] text-slate-400">Landed</div>
                          <div className="font-bold text-white">{fmtUsd(landedCost)}</div>
                        </div>
                        <div className="rounded-xl bg-slate-900/80 p-2 border border-slate-800">
                          <div className="text-[10px] text-slate-400">Active Val</div>
                          <div className="font-bold text-cyan-300">{fmtUsd(st.projectedValue)}</div>
                        </div>
                        <div className="rounded-xl bg-slate-900/80 p-2 border border-slate-800">
                          <div className="text-[10px] text-slate-400">Sold Rev</div>
                          <div className="font-bold text-lime-300">{fmtUsd(st.revenue)}</div>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                      <button
                        type="button"
                        onClick={() => onOpenIntake(pallet.id)}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-lime-300 cursor-pointer"
                      >
                        + Break Down Items
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectPallet(pallet.id)}
                        className="px-3 py-1.5 rounded-xl bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-400/35 text-xs font-bold text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>Open Lot</span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Master Inventory Register */}
      {sectionTab === 'inventory' && (
        <div className="space-y-3">
          <div className="flex flex-col md:flex-row gap-2.5 min-w-0">
            <div className="relative flex-1 min-w-0">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="Search master inventory"
                value={invSearch}
                onChange={(e) => setInvSearch(e.target.value)}
                placeholder="Search SKU, name, model #, description..."
                className="w-full min-w-0 pl-9 pr-3 py-2.5 rounded-xl bg-[#11182c] border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400 outline-none"
              />
            </div>
            <select
              aria-label="Filter inventory by status"
              value={invStatus}
              onChange={(e) => setInvStatus(e.target.value as typeof invStatus)}
              className="min-w-0 w-full md:w-auto max-w-full rounded-xl bg-[#11182c] border border-slate-700 px-3 py-2 text-xs text-white"
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Sold">Sold</option>
              <option value="Stolen">Stolen</option>
              <option value="Damaged">Damaged</option>
              <option value="Stale">Stale (30d+)</option>
            </select>
            <select
              aria-label="Filter inventory by booth"
              value={invBooth}
              onChange={(e) => setInvBooth(e.target.value)}
              className="min-w-0 w-full md:w-auto max-w-full rounded-xl bg-[#11182c] border border-slate-700 px-3 py-2 text-xs text-white"
            >
              <option value="All">All Booths</option>
              {stores.map((s) => (
                <option key={s.boothNumber} value={s.boothNumber}>
                  {formatBoothOptionLabel(s)}
                </option>
              ))}
              <option value="Unassigned">Unassigned Backstock</option>
            </select>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#11182c] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-800 text-xs text-slate-400 flex items-center justify-between">
              <span>Showing {Math.min(120, filteredInventory.length)} of {filteredInventory.length} item(s)</span>
            </div>
            <div className="divide-y divide-slate-800/80">
              {filteredInventory.slice(0, 120).map((item) => {
                const thumb = getRenderableImageSrc(parseImageUrls(item.imageUrl)[0]);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenItem(item)}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-800/50 text-left transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-10 w-10 rounded-xl bg-slate-900 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                        {thumb ? (
                          <img src={thumb} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <Package size={16} className="text-slate-500" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">{item.name}</div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {item.sku} · Qty {item.quantity || 1} ·{' '}
                          {item.boothNumber ? `Booth #${item.boothNumber}` : 'Backstock'}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 font-mono tabular-nums">
                      <div className="text-xs font-bold text-lime-300">
                        {fmtUsd(Number(item.resaleValue) || 0)}
                      </div>
                      <div className="text-[11px] text-slate-400">{item.status}</div>
                    </div>
                  </button>
                );
              })}
              {filteredInventory.length === 0 && (
                <div className="p-8 text-center text-xs text-slate-400">
                  No matching inventory records.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Booth Restock Checklist */}
      {sectionTab === 'restock' && (
        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-white">Booth Restock Checklist</h2>
            <p className="text-xs text-slate-400">
              Items that sold at a booth while identical sibling stock is sitting in Unassigned Backstock.
            </p>
          </div>
          {restockSuggestions.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              All sold booth items with backstock siblings are currently restocked.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {restockSuggestions.map(({ soldItem, backstockItem, targetBooth }) => (
                <div
                  key={`${soldItem.id}-${backstockItem.id}`}
                  className="py-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">
                      {backstockItem.name}
                    </div>
                    <div className="text-xs font-mono text-slate-400">
                      Sold at Booth #{targetBooth} · {backstockItem.quantity || 1} unit(s) ready in backstock
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRestockMove(backstockItem, targetBooth)}
                    className="px-3 py-1.5 rounded-xl bg-lime-400 text-slate-950 text-xs font-bold cursor-pointer"
                  >
                    Restock to #{targetBooth}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Live Listings Feed */}
      {sectionTab === 'listings' && (
        <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
          <h2 className="text-sm font-bold text-white">Live Marketplace Listings</h2>
          {liveListings.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              No active items have Facebook or eBay listing URLs attached yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {liveListings.map((item) => (
                <div key={item.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenItem(item)}
                    className="text-left min-w-0 cursor-pointer"
                  >
                    <div className="text-sm font-semibold text-white hover:text-cyan-300 truncate">
                      {item.name}
                    </div>
                    <div className="text-xs font-mono text-slate-400">
                      {item.sku} · {fmtUsd(Number(item.resaleValue) || 0)}
                    </div>
                  </button>
                  <div className="flex items-center gap-2">
                    {sanitizeExternalUrl(item.facebookUrl) && (
                      <a
                        href={sanitizeExternalUrl(item.facebookUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-lg bg-cyan-400/15 border border-cyan-400/30 text-xs text-cyan-300 inline-flex items-center gap-1"
                      >
                        Facebook <ExternalLink size={12} />
                      </a>
                    )}
                    {sanitizeExternalUrl(item.ebayUrl) && (
                      <a
                        href={sanitizeExternalUrl(item.ebayUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-lg bg-lime-400/15 border border-lime-400/30 text-xs text-lime-300 inline-flex items-center gap-1"
                      >
                        eBay <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Single or Bulk Pallet Dialog */}
      <NeonDialog
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Add Wholesale Pallet"
        subtitle="Log landed acquisition cost and assign default booth"
        maxWidthClass="max-w-xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="create-pallet-form"
              className="px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold cursor-pointer"
            >
              {createMode === 'single' ? 'Create Pallet' : 'Create All Pallets'}
            </button>
          </>
        }
      >
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setCreateMode('single')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              createMode === 'single'
                ? 'bg-cyan-400/20 text-cyan-300 border border-cyan-400/40'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            Single Pallet (4-Part Cost)
          </button>
          <button
            type="button"
            onClick={() => setCreateMode('bulk')}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
              createMode === 'bulk'
                ? 'bg-cyan-400/20 text-cyan-300 border border-cyan-400/40'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            Bulk Add Multiple
          </button>
        </div>

        <form id="create-pallet-form" onSubmit={(e) => void handleCreatePallet(e)} className="space-y-3 min-w-0">
          {createMode === 'single' ? (
            <>
              <div>
                <label htmlFor="new-pallet-name" className="block text-xs font-semibold text-slate-300 mb-1">
                  Pallet / Lot Name *
                </label>
                <input
                  id="new-pallet-name"
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Milwaukee M18 Return Lot #14"
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="new-pallet-merch" className="block text-xs font-semibold text-slate-300 mb-1">
                    Merchandise / Hammer ($)
                  </label>
                  <input
                    id="new-pallet-merch"
                    type="number"
                    step="0.01"
                    value={newMerchPrice}
                    onChange={(e) => setNewMerchPrice(e.target.value)}
                    placeholder="1200.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label htmlFor="new-pallet-premium" className="block text-xs font-semibold text-slate-300 mb-1">
                    Buyer&apos;s Premium ($)
                  </label>
                  <input
                    id="new-pallet-premium"
                    type="number"
                    step="0.01"
                    value={newPremium}
                    onChange={(e) => setNewPremium(e.target.value)}
                    placeholder="180.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label htmlFor="new-pallet-freight" className="block text-xs font-semibold text-slate-300 mb-1">
                    Inbound Freight ($)
                  </label>
                  <input
                    id="new-pallet-freight"
                    type="number"
                    step="0.01"
                    value={newFreight}
                    onChange={(e) => setNewFreight(e.target.value)}
                    placeholder="150.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label htmlFor="new-pallet-other" className="block text-xs font-semibold text-slate-300 mb-1">
                    Other Landed Fees ($)
                  </label>
                  <input
                    id="new-pallet-other"
                    type="number"
                    step="0.01"
                    value={newOtherFees}
                    onChange={(e) => setNewOtherFees(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
                  />
                </div>
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="bulk-pallets-input" className="block text-xs font-semibold text-slate-300 mb-1">
                One pallet per line: Name, Total Landed Cost, Supplier
              </label>
              <textarea
                id="bulk-pallets-input"
                rows={5}
                required
                value={bulkLinesText}
                onChange={(e) => setBulkLinesText(e.target.value)}
                placeholder={'Milwaukee Tools Lot A, 1600, B-Stock\nDeWalt Return Pallet B, 1420, Brownsburg Auction'}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-white outline-none focus:border-cyan-400"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="new-pallet-supplier" className="block text-xs font-semibold text-slate-300 mb-1">
                Supplier / Auction Source
              </label>
              <input
                id="new-pallet-supplier"
                type="text"
                value={newSupplier}
                onChange={(e) => setNewSupplier(e.target.value)}
                placeholder="B-Stock / Brownsburg / Direct"
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
            <div>
              <label htmlFor="new-pallet-date" className="block text-xs font-semibold text-slate-300 mb-1">
                Purchase Date
              </label>
              <input
                id="new-pallet-date"
                type="date"
                value={newDatePurchased}
                onChange={(e) => setNewDatePurchased(e.target.value)}
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 min-w-0">
            <div className="min-w-0">
              <label htmlFor="new-pallet-booth" className="block text-xs font-semibold text-slate-300 mb-1">
                Default Booth / Location
              </label>
              <select
                id="new-pallet-booth"
                value={newBooth}
                onChange={(e) => setNewBooth(e.target.value)}
                className="min-w-0 w-full max-w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              >
                <option value="">Unassigned Backstock</option>
                {stores.map((s) => (
                  <option key={s.boothNumber} value={s.boothNumber}>
                    {formatBoothOptionLabel(s)}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="new-pallet-loc-note" className="block text-xs font-semibold text-slate-300 mb-1">
                Location Note (optional)
              </label>
              <input
                id="new-pallet-loc-note"
                type="text"
                value={newLocationNote}
                onChange={(e) => setNewLocationNote(e.target.value)}
                placeholder="Trader Buck's - Crawfordsville"
                className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400"
              />
            </div>
          </div>
        </form>
      </NeonDialog>
    </div>
  );
}
