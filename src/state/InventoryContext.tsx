import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  buildBackupPayload,
  createSafetySnapshot,
  importBackupIntoDb,
  listSafetySnapshots,
  restoreSafetySnapshot,
  summarizeInventoryState,
} from '../db/backupService';
import {
  clearAllOperationalData,
  deleteManyFromStore,
  KV_KEYS,
  loadFullStateFromDb,
  putManyInStore,
  putOneInStore,
  replaceFullInventoryState,
  saveAppSettings,
  setKvValue,
  STORE_NAMES,
} from '../db/indexedDb';
import {
  applyPriceChangeTimestamp,
  DEFAULT_APP_SETTINGS,
  ensureSoldDate,
  getItemRootId,
  type AppSettings,
  type AuditLog,
  type BackupPayload,
  type BackupSummary,
  type MileageLogEntry,
  type Pallet,
  type PalletItem,
  type SafetySnapshotMeta,
  type SalesExpenseEntry,
  type SalesLedgerRow,
  type StoreLocation,
} from '../types';
import { recordReconciledRowFingerprints } from '../utils/salesMatcher';
import type { DriveTokenResult } from '../services/googleDriveService';
import {
  getMergedStoreLocations,
  normalizeBoothNumber,
  removeStoreLocation,
  upsertStoreLocation,
} from '../utils/storeDirectory';

export interface InventoryContextValue {
  isHydrated: boolean;
  pallets: Pallet[];
  items: PalletItem[];
  auditLogs: AuditLog[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs: MileageLogEntry[];
  stores: StoreLocation[];
  settings: AppSettings;
  salesAliases: Record<string, string>;
  reconciledFingerprints: Record<string, number>;
  driveToken: DriveTokenResult | null;
  setDriveToken: (token: DriveTokenResult | null) => void;
  hasUnsyncedLocalChanges: boolean;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  upsertStore: (entry: Partial<StoreLocation> & { boothNumber: string }) => Promise<StoreLocation[]>;
  removeStore: (boothNumber: string) => Promise<StoreLocation[]>;
  addPallet: (pallet: Pallet) => Promise<void>;
  updatePallet: (pallet: Pallet) => Promise<void>;
  deletePallets: (palletIds: string[]) => Promise<void>;
  upsertItems: (items: PalletItem[]) => Promise<void>;
  updateItem: (item: PalletItem) => Promise<void>;
  deleteItems: (itemIds: string[]) => Promise<void>;
  splitItem: (originalItemId: string, splitItems: PalletItem[]) => Promise<void>;
  addAuditLog: (log: AuditLog, updatedItems?: PalletItem[]) => Promise<void>;
  updateAuditLog: (log: AuditLog) => Promise<void>;
  deleteAuditLogs: (logIds: string[]) => Promise<void>;
  addSalesExpenseEntry: (entry: SalesExpenseEntry) => Promise<void>;
  deleteSalesExpenseEntry: (id: string) => Promise<void>;
  commitSalesReconciliation: (params: {
    updatedItems: PalletItem[];
    newItems?: PalletItem[];
    ledgerEntry?: SalesExpenseEntry;
    checkpointLabel?: string;
    newAliases?: Record<string, string>;
    reconciledRows?: { rows: SalesLedgerRow[]; boothNumber: string };
    auditLog?: AuditLog;
  }) => Promise<void>;
  addMileageLog: (entry: MileageLogEntry) => Promise<void>;
  deleteMileageLog: (id: string) => Promise<void>;
  importBackupPayload: (
    payload: BackupPayload,
    options?: { markLocalModified?: boolean }
  ) => Promise<{ summary: BackupSummary }>;
  exportBackupPayload: () => BackupPayload;
  createSnapshot: (label: string, manual?: boolean) => Promise<SafetySnapshotMeta>;
  restoreSnapshot: (snapshotId: string) => Promise<boolean>;
  listSnapshots: () => Promise<SafetySnapshotMeta[]>;
  clearLocalData: () => Promise<void>;
}

const InventoryContext = createContext<InventoryContextValue | null>(null);

function enforceItemLifecycle(item: PalletItem): PalletItem {
  const rootId = item.rootId || getItemRootId(item) || item.id;
  const qty = Math.max(1, Number(item.quantity) || 1);
  const base: PalletItem = {
    ...item,
    rootId,
    quantity: qty,
  };
  if (base.status === 'Sold' || base.status === 'Installed') {
    return ensureSoldDate(base);
  }
  return base;
}

export function InventoryProvider({ children }: { children: ReactNode }) {
  const [isHydrated, setIsHydrated] = useState(false);
  const [pallets, setPallets] = useState<Pallet[]>([]);
  const [items, setItems] = useState<PalletItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [salesLedger, setSalesLedger] = useState<SalesExpenseEntry[]>([]);
  const [mileageLogs, setMileageLogs] = useState<MileageLogEntry[]>([]);
  const [savedStores, setSavedStores] = useState<StoreLocation[]>([]);
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_APP_SETTINGS });
  const [salesAliases, setSalesAliases] = useState<Record<string, string>>({});
  const [reconciledFingerprints, setReconciledFingerprints] = useState<Record<string, number>>({});
  const [driveToken, setDriveToken] = useState<DriveTokenResult | null>(null);

  // Keep synchronous ref of latest state for snapshot checkpoints & export
  const stateRef = useRef({
    pallets,
    items,
    auditLogs,
    salesLedger,
    mileageLogs,
    savedStores,
    settings,
    salesAliases,
    reconciledFingerprints,
  });

  stateRef.current = {
    pallets,
    items,
    auditLogs,
    salesLedger,
    mileageLogs,
    savedStores,
    settings,
    salesAliases,
    reconciledFingerprints,
  };

  useEffect(() => {
    let active = true;
    loadFullStateFromDb()
      .then((dbState) => {
        if (!active) return;
        setPallets(dbState.pallets || []);
        setItems(dbState.items || []);
        setAuditLogs(dbState.auditLogs || []);
        setSalesLedger(dbState.salesLedger || []);
        setMileageLogs(dbState.mileageLogs || []);
        setSavedStores(dbState.stores || []);
        setSettings({ ...DEFAULT_APP_SETTINGS, ...(dbState.settings || {}) });
        setSalesAliases(dbState.salesAliases || {});
        setReconciledFingerprints(dbState.reconciledFingerprints || {});
        setIsHydrated(true);
      })
      .catch(() => {
        if (!active) return;
        setIsHydrated(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const stores = useMemo(
    () => getMergedStoreLocations(savedStores, pallets, items, salesLedger),
    [savedStores, pallets, items, salesLedger]
  );

  const createAutoCheckpointIfNonEmpty = useCallback(async (label: string) => {
    const snap = stateRef.current;
    if (snap.pallets.length === 0 && snap.items.length === 0) return;
    try {
      await createSafetySnapshot(
        label,
        {
          pallets: snap.pallets,
          items: snap.items,
          auditLogs: snap.auditLogs,
          salesLedger: snap.salesLedger,
          mileageLogs: snap.mileageLogs,
          stores: snap.savedStores,
        },
        { manual: false, source: 'local' }
      );
    } catch {
      // Non-fatal: snapshot failure must never block user mutation
    }
  }, []);

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const next = await saveAppSettings(patch);
    setSettings(next);
  }, []);

  const markLocalModified = useCallback(async () => {
    const nowIso = new Date().toISOString();
    const next = await saveAppSettings({ lastLocalModifiedAt: nowIso });
    setSettings(next);
  }, []);

  const hasUnsyncedLocalChanges = useMemo(() => {
    const hasData = pallets.length > 0 || items.length > 0;
    if (!hasData) return false;
    const localMs = settings.lastLocalModifiedAt ? Date.parse(settings.lastLocalModifiedAt) : 0;
    const syncMs = settings.lastDriveSyncAt ? Date.parse(settings.lastDriveSyncAt) : 0;
    if (!syncMs) return true;
    return Number.isFinite(localMs) && localMs > syncMs + 2_000;
  }, [pallets.length, items.length, settings.lastLocalModifiedAt, settings.lastDriveSyncAt]);

  const upsertStore = useCallback(
    async (entry: Partial<StoreLocation> & { boothNumber: string }) => {
      const updated = upsertStoreLocation(entry, stateRef.current.savedStores);
      setSavedStores(updated);
      await putManyInStore(STORE_NAMES.stores, updated);
      await markLocalModified();
      return getMergedStoreLocations(
        updated,
        stateRef.current.pallets,
        stateRef.current.items,
        stateRef.current.salesLedger
      );
    },
    [markLocalModified]
  );

  const removeStore = useCallback(
    async (boothNumber: string) => {
      const norm = normalizeBoothNumber(boothNumber);
      const updated = removeStoreLocation(boothNumber, stateRef.current.savedStores);
      setSavedStores(updated);
      if (norm) {
        await deleteManyFromStore(STORE_NAMES.stores, [norm, norm.toUpperCase()]);
      }
      await markLocalModified();
      return getMergedStoreLocations(
        updated,
        stateRef.current.pallets,
        stateRef.current.items,
        stateRef.current.salesLedger
      );
    },
    [markLocalModified]
  );

  const addPallet = useCallback(
    async (pallet: Pallet) => {
      const { items: _nested, ...cleanPallet } = pallet;
      await putOneInStore(STORE_NAMES.pallets, cleanPallet);
      setPallets((prev) => {
        const exists = prev.some((p) => p.id === cleanPallet.id);
        return exists ? prev.map((p) => (p.id === cleanPallet.id ? cleanPallet : p)) : [cleanPallet, ...prev];
      });
      await markLocalModified();
    },
    [markLocalModified]
  );

  const updatePallet = useCallback(
    async (pallet: Pallet) => {
      const { items: _nested, ...cleanPallet } = pallet;
      await putOneInStore(STORE_NAMES.pallets, cleanPallet);
      setPallets((prev) => {
        const exists = prev.some((p) => p.id === cleanPallet.id);
        return exists ? prev.map((p) => (p.id === cleanPallet.id ? cleanPallet : p)) : [cleanPallet, ...prev];
      });
      await markLocalModified();
    },
    [markLocalModified]
  );

  const deletePallets = useCallback(
    async (palletIds: string[]) => {
      if (!palletIds.length) return;
      await createAutoCheckpointIfNonEmpty(`Before deleting ${palletIds.length} pallet(s)`);
      const idSet = new Set(palletIds);
      const itemIdsToRemove = stateRef.current.items
        .filter((it) => idSet.has(it.palletId))
        .map((it) => it.id);

      await deleteManyFromStore(STORE_NAMES.pallets, palletIds);
      if (itemIdsToRemove.length > 0) {
        await deleteManyFromStore(STORE_NAMES.items, itemIdsToRemove);
      }

      setPallets((prev) => prev.filter((p) => !idSet.has(p.id)));
      setItems((prev) => prev.filter((it) => !idSet.has(it.palletId)));
      await markLocalModified();
    },
    [createAutoCheckpointIfNonEmpty, markLocalModified]
  );

  const upsertItems = useCallback(
    async (incoming: PalletItem[]) => {
      if (!incoming.length) return;
      const existingById = new Map(stateRef.current.items.map((it) => [it.id, it]));
      const normalized = incoming.map((raw) =>
        applyPriceChangeTimestamp(existingById.get(raw.id), enforceItemLifecycle(raw))
      );
      await putManyInStore(STORE_NAMES.items, normalized);
      setItems((prev) => {
        const map = new Map(prev.map((it) => [it.id, it]));
        for (const it of normalized) {
          map.set(it.id, it);
        }
        return Array.from(map.values());
      });
      await markLocalModified();
    },
    [markLocalModified]
  );

  const updateItem = useCallback(
    async (item: PalletItem) => {
      const existing = stateRef.current.items.find((it) => it.id === item.id);
      const normalized = applyPriceChangeTimestamp(existing, enforceItemLifecycle(item));
      await putOneInStore(STORE_NAMES.items, normalized);
      setItems((prev) => {
        const idx = prev.findIndex((it) => it.id === normalized.id);
        if (idx === -1) return [normalized, ...prev];
        const next = [...prev];
        next[idx] = normalized;
        return next;
      });
      await markLocalModified();
    },
    [markLocalModified]
  );

  const deleteItems = useCallback(
    async (itemIds: string[]) => {
      if (!itemIds.length) return;
      await createAutoCheckpointIfNonEmpty(`Before deleting ${itemIds.length} item(s)`);
      const idSet = new Set(itemIds);
      await deleteManyFromStore(STORE_NAMES.items, itemIds);
      setItems((prev) => prev.filter((it) => !idSet.has(it.id)));
      await markLocalModified();
    },
    [createAutoCheckpointIfNonEmpty, markLocalModified]
  );

  const splitItem = useCallback(
    async (originalItemId: string, splitItems: PalletItem[]) => {
      if (!splitItems.length) return;
      const normalized = splitItems.map(enforceItemLifecycle);
      const keepIds = new Set(normalized.map((it) => it.id));
      if (!keepIds.has(originalItemId)) {
        await deleteManyFromStore(STORE_NAMES.items, [originalItemId]);
      }
      await putManyInStore(STORE_NAMES.items, normalized);

      setItems((prev) => {
        const filtered = prev.filter((it) => it.id !== originalItemId && !keepIds.has(it.id));
        return [...normalized, ...filtered];
      });
      await markLocalModified();
    },
    [markLocalModified]
  );

  const addAuditLog = useCallback(
    async (log: AuditLog, updatedItems?: PalletItem[]) => {
      if (updatedItems && updatedItems.length > 0) {
        await createAutoCheckpointIfNonEmpty(`Before booth audit (${log.boothNumber || log.palletId})`);
      }
      await putOneInStore(STORE_NAMES.auditLogs, log);
      setAuditLogs((prev) =>
        [log, ...prev.filter((l) => l.id !== log.id)].sort((a, b) =>
          String(b.date || '').localeCompare(String(a.date || ''))
        )
      );

      if (updatedItems && updatedItems.length > 0) {
        const normalized = updatedItems.map(enforceItemLifecycle);
        await putManyInStore(STORE_NAMES.items, normalized);
        setItems((prev) => {
          const map = new Map(prev.map((it) => [it.id, it]));
          for (const it of normalized) {
            map.set(it.id, it);
          }
          return Array.from(map.values());
        });
      }
      await markLocalModified();
    },
    [createAutoCheckpointIfNonEmpty, markLocalModified]
  );

  const updateAuditLog = useCallback(
    async (log: AuditLog) => {
      await putOneInStore(STORE_NAMES.auditLogs, log);
      setAuditLogs((prev) =>
        prev.map((l) => (l.id === log.id ? log : l)).sort((a, b) =>
          String(b.date || '').localeCompare(String(a.date || ''))
        )
      );
      await markLocalModified();
    },
    [markLocalModified]
  );

  const deleteAuditLogs = useCallback(
    async (logIds: string[]) => {
      if (!logIds.length) return;
      const idSet = new Set(logIds);
      await deleteManyFromStore(STORE_NAMES.auditLogs, logIds);
      setAuditLogs((prev) => prev.filter((l) => !idSet.has(l.id)));
      await markLocalModified();
    },
    [markLocalModified]
  );

  const addSalesExpenseEntry = useCallback(
    async (entry: SalesExpenseEntry) => {
      await putOneInStore(STORE_NAMES.salesLedger, entry);
      setSalesLedger((prev) =>
        [entry, ...prev.filter((e) => e.id !== entry.id)].sort((a, b) =>
          String(b.dateReconciled || '').localeCompare(String(a.dateReconciled || ''))
        )
      );
      await markLocalModified();
    },
    [markLocalModified]
  );

  const deleteSalesExpenseEntry = useCallback(
    async (id: string) => {
      await deleteManyFromStore(STORE_NAMES.salesLedger, [id]);
      setSalesLedger((prev) => prev.filter((e) => e.id !== id));
      await markLocalModified();
    },
    [markLocalModified]
  );

  const commitSalesReconciliation = useCallback(
    async (params: {
      updatedItems: PalletItem[];
      newItems?: PalletItem[];
      ledgerEntry?: SalesExpenseEntry;
      checkpointLabel?: string;
      newAliases?: Record<string, string>;
      reconciledRows?: { rows: SalesLedgerRow[]; boothNumber: string };
      auditLog?: AuditLog;
    }) => {
      await createAutoCheckpointIfNonEmpty(
        `Before sales reconciliation (${params.ledgerEntry?.batchName || params.checkpointLabel || 'Inventory Only'})`
      );

      const allMutatedItems = [
        ...(params.updatedItems || []),
        ...(params.newItems || []),
      ].map(enforceItemLifecycle);

      if (allMutatedItems.length > 0) {
        await putManyInStore(STORE_NAMES.items, allMutatedItems);
        setItems((prev) => {
          const map = new Map(prev.map((it) => [it.id, it]));
          for (const it of allMutatedItems) {
            map.set(it.id, it);
          }
          return Array.from(map.values());
        });
      }

      if (params.ledgerEntry) {
        await putOneInStore(STORE_NAMES.salesLedger, params.ledgerEntry);
        setSalesLedger((prev) =>
          [params.ledgerEntry!, ...prev.filter((e) => e.id !== params.ledgerEntry!.id)].sort((a, b) =>
            String(b.dateReconciled || '').localeCompare(String(a.dateReconciled || ''))
          )
        );
      }

      if (params.auditLog) {
        await putOneInStore(STORE_NAMES.auditLogs, params.auditLog);
        setAuditLogs((prev) =>
          [params.auditLog!, ...prev.filter((l) => l.id !== params.auditLog!.id)].sort((a, b) =>
            String(b.date || '').localeCompare(String(a.date || ''))
          )
        );
      }

      if (params.newAliases && Object.keys(params.newAliases).length > 0) {
        const mergedAliases = {
          ...stateRef.current.salesAliases,
          ...params.newAliases,
        };
        await setKvValue(KV_KEYS.salesAliases, mergedAliases);
        setSalesAliases(mergedAliases);
      }

      if (params.reconciledRows && params.reconciledRows.rows.length > 0) {
        const updatedFp = recordReconciledRowFingerprints(
          params.reconciledRows.rows,
          params.reconciledRows.boothNumber,
          stateRef.current.reconciledFingerprints
        );
        await setKvValue(KV_KEYS.reconciledFingerprints, updatedFp);
        setReconciledFingerprints(updatedFp);
      }
      await markLocalModified();
    },
    [createAutoCheckpointIfNonEmpty, markLocalModified]
  );

  const addMileageLog = useCallback(
    async (entry: MileageLogEntry) => {
      await putOneInStore(STORE_NAMES.mileageLogs, entry);
      setMileageLogs((prev) =>
        [entry, ...prev.filter((m) => m.id !== entry.id)].sort((a, b) =>
          String(b.date || '').localeCompare(String(a.date || ''))
        )
      );
      await markLocalModified();
    },
    [markLocalModified]
  );

  const deleteMileageLog = useCallback(
    async (id: string) => {
      await deleteManyFromStore(STORE_NAMES.mileageLogs, [id]);
      setMileageLogs((prev) => prev.filter((m) => m.id !== id));
      await markLocalModified();
    },
    [markLocalModified]
  );

  const importBackupPayload = useCallback(
    async (
      payload: BackupPayload,
      options?: { markLocalModified?: boolean }
    ): Promise<{ summary: BackupSummary }> => {
      await createAutoCheckpointIfNonEmpty('Before backup JSON import');
      const { payload: parsed, summary } = await importBackupIntoDb(payload);

      setPallets(parsed.pallets || []);
      setItems(parsed.items || []);
      setAuditLogs(
        (parsed.auditLogs || []).sort((a, b) =>
          String(b.date || '').localeCompare(String(a.date || ''))
        )
      );
      setSalesLedger(
        (parsed.salesLedger || []).sort((a, b) =>
          String(b.dateReconciled || '').localeCompare(String(a.dateReconciled || ''))
        )
      );
      setMileageLogs(
        (parsed.mileageLogs || []).sort((a, b) =>
          String(b.date || '').localeCompare(String(a.date || ''))
        )
      );
      setSavedStores(parsed.stores || []);
      if (parsed.salesAliases && !Array.isArray(parsed.salesAliases)) {
        setSalesAliases(parsed.salesAliases);
      }
      if (options?.markLocalModified !== false) {
        await markLocalModified();
      }
      return { summary };
    },
    [createAutoCheckpointIfNonEmpty, markLocalModified]
  );

  const exportBackupPayload = useCallback((): BackupPayload => {
    const snap = stateRef.current;
    return buildBackupPayload({
      pallets: snap.pallets,
      items: snap.items,
      auditLogs: snap.auditLogs,
      salesLedger: snap.salesLedger,
      mileageLogs: snap.mileageLogs,
      salesAliases: snap.salesAliases,
      stores: snap.savedStores,
    });
  }, []);

  const createSnapshot = useCallback(
    async (label: string, manual = true): Promise<SafetySnapshotMeta> => {
      const snap = stateRef.current;
      return createSafetySnapshot(
        label,
        {
          pallets: snap.pallets,
          items: snap.items,
          auditLogs: snap.auditLogs,
          salesLedger: snap.salesLedger,
          mileageLogs: snap.mileageLogs,
          stores: snap.savedStores,
        },
        { manual, source: 'local' }
      );
    },
    []
  );

  const restoreSnapshot = useCallback(async (snapshotId: string): Promise<boolean> => {
    const snap = stateRef.current;
    const res = await restoreSafetySnapshot(snapshotId, {
      pallets: snap.pallets,
      items: snap.items,
      auditLogs: snap.auditLogs,
      salesLedger: snap.salesLedger,
      mileageLogs: snap.mileageLogs,
      stores: snap.savedStores,
    });
    if (!res) return false;
    setPallets(res.restored.pallets || []);
    setItems(res.restored.items || []);
    setAuditLogs(res.restored.auditLogs || []);
    setSalesLedger(res.restored.salesLedger || []);
    setMileageLogs(res.restored.mileageLogs || []);
    if (res.restored.stores) {
      setSavedStores(res.restored.stores);
    }
    await markLocalModified();
    return true;
  }, [markLocalModified]);

  const listSnapshots = useCallback(async (): Promise<SafetySnapshotMeta[]> => {
    return listSafetySnapshots();
  }, []);

  const clearLocalData = useCallback(async () => {
    await clearAllOperationalData();
    await replaceFullInventoryState({
      pallets: [],
      items: [],
      auditLogs: [],
      salesLedger: [],
      mileageLogs: [],
      stores: [],
      salesAliases: {},
    });
    setPallets([]);
    setItems([]);
    setAuditLogs([]);
    setSalesLedger([]);
    setMileageLogs([]);
    setSavedStores([]);
    setSalesAliases({});
    setReconciledFingerprints({});
  }, []);

  const value = useMemo<InventoryContextValue>(
    () => ({
      isHydrated,
      pallets,
      items,
      auditLogs,
      salesLedger,
      mileageLogs,
      stores,
      settings,
      salesAliases,
      reconciledFingerprints,
      driveToken,
      setDriveToken,
      hasUnsyncedLocalChanges,
      updateSettings,
      upsertStore,
      removeStore,
      addPallet,
      updatePallet,
      deletePallets,
      upsertItems,
      updateItem,
      deleteItems,
      splitItem,
      addAuditLog,
      updateAuditLog,
      deleteAuditLogs,
      addSalesExpenseEntry,
      deleteSalesExpenseEntry,
      commitSalesReconciliation,
      addMileageLog,
      deleteMileageLog,
      importBackupPayload,
      exportBackupPayload,
      createSnapshot,
      restoreSnapshot,
      listSnapshots,
      clearLocalData,
    }),
    [
      isHydrated,
      pallets,
      items,
      auditLogs,
      salesLedger,
      mileageLogs,
      stores,
      settings,
      salesAliases,
      reconciledFingerprints,
      driveToken,
      setDriveToken,
      hasUnsyncedLocalChanges,
      updateSettings,
      upsertStore,
      removeStore,
      addPallet,
      updatePallet,
      deletePallets,
      upsertItems,
      updateItem,
      deleteItems,
      splitItem,
      addAuditLog,
      updateAuditLog,
      deleteAuditLogs,
      addSalesExpenseEntry,
      deleteSalesExpenseEntry,
      commitSalesReconciliation,
      addMileageLog,
      deleteMileageLog,
      importBackupPayload,
      exportBackupPayload,
      createSnapshot,
      restoreSnapshot,
      listSnapshots,
      clearLocalData,
    ]
  );

  return <InventoryContext.Provider value={value}>{children}</InventoryContext.Provider>;
}

export function useInventory(): InventoryContextValue {
  const ctx = useContext(InventoryContext);
  if (!ctx) {
    throw new Error('useInventory must be used within an InventoryProvider.');
  }
  return ctx;
}

export { summarizeInventoryState };
