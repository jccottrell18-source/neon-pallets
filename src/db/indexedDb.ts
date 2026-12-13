import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AttachmentRecord,
  type AuditLog,
  type IntakeArchiveFull,
  type MileageLogEntry,
  type Pallet,
  type PalletItem,
  type SalesArchiveFull,
  type SalesExpenseEntry,
  type StoreLocation,
  type StoredSafetySnapshot,
} from '../types';

export const NEON_DB_NAME = 'neon_pallets_db';
export const NEON_DB_VERSION = 1;

export const STORE_NAMES = {
  pallets: 'pallets',
  items: 'items',
  auditLogs: 'auditLogs',
  salesLedger: 'salesLedger',
  mileageLogs: 'mileageLogs',
  stores: 'stores',
  safetySnapshots: 'safetySnapshots',
  intakeArchives: 'intakeArchives',
  salesArchives: 'salesArchives',
  kv: 'kv',
  attachments: 'attachments',
} as const;

export type StoreName = (typeof STORE_NAMES)[keyof typeof STORE_NAMES];

export const KV_KEYS = {
  settings: 'settings',
  salesAliases: 'salesAliases',
  reconciledFingerprints: 'reconciledFingerprints',
  deletedIds: 'deletedIds',
  printedTagTimestamps: 'printedTagTimestamps',
} as const;

interface KvRow<T = unknown> {
  key: string;
  value: T;
  updatedAt?: string;
}

let customFactory: IDBFactory | null = null;
let openDbPromise: Promise<IDBDatabase> | null = null;
let openDbName: string = NEON_DB_NAME;

function resolveIdbFactory(explicit?: IDBFactory): IDBFactory {
  if (explicit) return explicit;
  if (customFactory) return customFactory;
  if (typeof globalThis !== 'undefined' && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  throw new Error('IndexedDB is not available in this environment.');
}

export function setDbFactoryForTests(factory?: IDBFactory | null): void {
  customFactory = factory ?? null;
  openDbPromise = null;
}

function createSchema(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(STORE_NAMES.pallets)) {
    db.createObjectStore(STORE_NAMES.pallets, { keyPath: 'id' });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.items)) {
    const itemsStore = db.createObjectStore(STORE_NAMES.items, { keyPath: 'id' });
    itemsStore.createIndex('palletId', 'palletId', { unique: false });
    itemsStore.createIndex('status', 'status', { unique: false });
    itemsStore.createIndex('boothNumber', 'boothNumber', { unique: false });
    itemsStore.createIndex('rootId', 'rootId', { unique: false });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.auditLogs)) {
    const auditStore = db.createObjectStore(STORE_NAMES.auditLogs, { keyPath: 'id' });
    auditStore.createIndex('date', 'date', { unique: false });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.salesLedger)) {
    const ledgerStore = db.createObjectStore(STORE_NAMES.salesLedger, { keyPath: 'id' });
    ledgerStore.createIndex('statementMonth', 'statementMonth', { unique: false });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.mileageLogs)) {
    const mileageStore = db.createObjectStore(STORE_NAMES.mileageLogs, { keyPath: 'id' });
    mileageStore.createIndex('date', 'date', { unique: false });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.stores)) {
    db.createObjectStore(STORE_NAMES.stores, { keyPath: 'boothNumber' });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.safetySnapshots)) {
    const snapStore = db.createObjectStore(STORE_NAMES.safetySnapshots, { keyPath: 'id' });
    snapStore.createIndex('createdAt', 'createdAt', { unique: false });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.intakeArchives)) {
    const intakeStore = db.createObjectStore(STORE_NAMES.intakeArchives, { keyPath: 'id' });
    intakeStore.createIndex('createdAt', 'createdAt', { unique: false });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.salesArchives)) {
    const salesArchStore = db.createObjectStore(STORE_NAMES.salesArchives, { keyPath: 'id' });
    salesArchStore.createIndex('createdAt', 'createdAt', { unique: false });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.kv)) {
    db.createObjectStore(STORE_NAMES.kv, { keyPath: 'key' });
  }

  if (!db.objectStoreNames.contains(STORE_NAMES.attachments)) {
    db.createObjectStore(STORE_NAMES.attachments, { keyPath: 'id' });
  }
}

export async function openNeonDb(
  factory?: IDBFactory,
  dbName: string = NEON_DB_NAME
): Promise<IDBDatabase> {
  if (!factory && openDbPromise && openDbName === dbName) {
    return openDbPromise;
  }

  const idb = resolveIdbFactory(factory);
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open(dbName, NEON_DB_VERSION);
    request.onupgradeneeded = () => {
      createSchema(request.result);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        if (openDbPromise === promise) {
          openDbPromise = null;
        }
      };
      resolve(db);
    };
    request.onerror = () => {
      if (openDbPromise === promise) {
        openDbPromise = null;
      }
      reject(request.error ?? new Error('Failed to open IndexedDB'));
    };
  });

  if (!factory) {
    openDbPromise = promise;
    openDbName = dbName;
  }

  return promise;
}

export async function resetDatabaseForTests(
  factory?: IDBFactory,
  dbName: string = NEON_DB_NAME
): Promise<void> {
  if (openDbPromise) {
    try {
      const db = await openDbPromise;
      db.close();
    } catch {
      // ignore close errors
    }
    openDbPromise = null;
  }

  const idb = resolveIdbFactory(factory);
  await new Promise<void>((resolve, reject) => {
    const req = idb.deleteDatabase(dbName);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to delete IndexedDB'));
    req.onblocked = () => resolve();
  });
}

function runTx<T>(
  db: IDBDatabase,
  storeNames: StoreName | StoreName[],
  mode: IDBTransactionMode,
  executor: (tx: IDBTransaction) => Promise<T> | T
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stores = Array.isArray(storeNames) ? storeNames : [storeNames];
    const tx = db.transaction(stores, mode);
    let resultValue: T;
    let hasResult = false;

    tx.oncomplete = () => {
      resolve(hasResult ? resultValue : (undefined as T));
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error('IndexedDB transaction failed'));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    };

    Promise.resolve(executor(tx))
      .then((val) => {
        resultValue = val;
        hasResult = true;
      })
      .catch((err) => {
        try {
          tx.abort();
        } catch {
          // ignore abort errors
        }
        reject(err);
      });
  });
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

export async function getAllFromStore<T>(
  storeName: StoreName,
  factory?: IDBFactory
): Promise<T[]> {
  const db = await openNeonDb(factory);
  return runTx(db, storeName, 'readonly', (tx) => {
    const store = tx.objectStore(storeName);
    return reqToPromise(store.getAll() as IDBRequest<T[]>);
  });
}

export async function getOneFromStore<T>(
  storeName: StoreName,
  key: IDBValidKey,
  factory?: IDBFactory
): Promise<T | undefined> {
  const db = await openNeonDb(factory);
  return runTx(db, storeName, 'readonly', (tx) => {
    const store = tx.objectStore(storeName);
    return reqToPromise(store.get(key) as IDBRequest<T | undefined>);
  });
}

export async function putOneInStore<T>(
  storeName: StoreName,
  record: T,
  factory?: IDBFactory
): Promise<void> {
  const db = await openNeonDb(factory);
  await runTx(db, storeName, 'readwrite', (tx) => {
    const store = tx.objectStore(storeName);
    store.put(record);
  });
}

export async function putManyInStore<T>(
  storeName: StoreName,
  records: T[],
  factory?: IDBFactory
): Promise<void> {
  if (!records || records.length === 0) return;
  const db = await openNeonDb(factory);
  await runTx(db, storeName, 'readwrite', (tx) => {
    const store = tx.objectStore(storeName);
    for (const rec of records) {
      store.put(rec);
    }
  });
}

export async function deleteManyFromStore(
  storeName: StoreName,
  keys: IDBValidKey[],
  factory?: IDBFactory
): Promise<void> {
  if (!keys || keys.length === 0) return;
  const db = await openNeonDb(factory);
  await runTx(db, storeName, 'readwrite', (tx) => {
    const store = tx.objectStore(storeName);
    for (const key of keys) {
      store.delete(key);
    }
  });
}

export async function clearAndPutAllInStore<T>(
  storeName: StoreName,
  records: T[],
  factory?: IDBFactory
): Promise<void> {
  const db = await openNeonDb(factory);
  await runTx(db, storeName, 'readwrite', (tx) => {
    const store = tx.objectStore(storeName);
    store.clear();
    for (const rec of records) {
      store.put(rec);
    }
  });
}

export async function getKvValue<T>(
  key: string,
  fallback: T,
  factory?: IDBFactory
): Promise<T> {
  const row = await getOneFromStore<KvRow<T>>(STORE_NAMES.kv, key, factory);
  return row && row.value !== undefined ? row.value : fallback;
}

export async function setKvValue<T>(
  key: string,
  value: T,
  factory?: IDBFactory
): Promise<void> {
  const row: KvRow<T> = {
    key,
    value,
    updatedAt: new Date().toISOString(),
  };
  await putOneInStore(STORE_NAMES.kv, row, factory);
}

export async function getAppSettings(factory?: IDBFactory): Promise<AppSettings> {
  const stored = await getKvValue<Partial<AppSettings>>(KV_KEYS.settings, {}, factory);
  return {
    ...DEFAULT_APP_SETTINGS,
    ...stored,
  };
}

export async function saveAppSettings(
  patch: Partial<AppSettings>,
  factory?: IDBFactory
): Promise<AppSettings> {
  const current = await getAppSettings(factory);
  const next: AppSettings = {
    ...current,
    ...patch,
  };
  await setKvValue(KV_KEYS.settings, next, factory);
  return next;
}

export interface FullDbState {
  pallets: Pallet[];
  items: PalletItem[];
  auditLogs: AuditLog[];
  salesLedger: SalesExpenseEntry[];
  mileageLogs: MileageLogEntry[];
  stores: StoreLocation[];
  settings: AppSettings;
  salesAliases: Record<string, string>;
  reconciledFingerprints: Record<string, number>;
  deletedIds: string[];
  printedTagTimestamps: Record<string, string>;
}

export async function loadFullStateFromDb(factory?: IDBFactory): Promise<FullDbState> {
  const db = await openNeonDb(factory);
  return runTx(
    db,
    [
      STORE_NAMES.pallets,
      STORE_NAMES.items,
      STORE_NAMES.auditLogs,
      STORE_NAMES.salesLedger,
      STORE_NAMES.mileageLogs,
      STORE_NAMES.stores,
      STORE_NAMES.kv,
    ],
    'readonly',
    async (tx) => {
      const [
        pallets,
        items,
        auditLogs,
        salesLedger,
        mileageLogs,
        stores,
        kvRows,
      ] = await Promise.all([
        reqToPromise(tx.objectStore(STORE_NAMES.pallets).getAll() as IDBRequest<Pallet[]>),
        reqToPromise(tx.objectStore(STORE_NAMES.items).getAll() as IDBRequest<PalletItem[]>),
        reqToPromise(tx.objectStore(STORE_NAMES.auditLogs).getAll() as IDBRequest<AuditLog[]>),
        reqToPromise(
          tx.objectStore(STORE_NAMES.salesLedger).getAll() as IDBRequest<SalesExpenseEntry[]>
        ),
        reqToPromise(
          tx.objectStore(STORE_NAMES.mileageLogs).getAll() as IDBRequest<MileageLogEntry[]>
        ),
        reqToPromise(tx.objectStore(STORE_NAMES.stores).getAll() as IDBRequest<StoreLocation[]>),
        reqToPromise(tx.objectStore(STORE_NAMES.kv).getAll() as IDBRequest<KvRow[]>),
      ]);

      const kvMap = new Map<string, unknown>(kvRows.map((r) => [r.key, r.value]));
      const rawSettings = (kvMap.get(KV_KEYS.settings) as Partial<AppSettings>) || {};

      return {
        pallets: pallets || [],
        items: items || [],
        auditLogs: (auditLogs || []).sort((a, b) =>
          String(b.date || '').localeCompare(String(a.date || ''))
        ),
        salesLedger: (salesLedger || []).sort((a, b) =>
          String(b.dateReconciled || '').localeCompare(String(a.dateReconciled || ''))
        ),
        mileageLogs: (mileageLogs || []).sort((a, b) =>
          String(b.date || '').localeCompare(String(a.date || ''))
        ),
        stores: stores || [],
        settings: { ...DEFAULT_APP_SETTINGS, ...rawSettings },
        salesAliases: (kvMap.get(KV_KEYS.salesAliases) as Record<string, string>) || {},
        reconciledFingerprints:
          (kvMap.get(KV_KEYS.reconciledFingerprints) as Record<string, number>) || {},
        deletedIds: (kvMap.get(KV_KEYS.deletedIds) as string[]) || [],
        printedTagTimestamps:
          (kvMap.get(KV_KEYS.printedTagTimestamps) as Record<string, string>) || {},
      };
    }
  );
}

/**
 * Atomically replaces core inventory/accounting stores in a single IndexedDB transaction.
 */
export async function replaceFullInventoryState(
  state: {
    pallets: Pallet[];
    items: PalletItem[];
    auditLogs: AuditLog[];
    salesLedger: SalesExpenseEntry[];
    mileageLogs?: MileageLogEntry[];
    stores?: StoreLocation[];
    salesAliases?: Record<string, string>;
  },
  factory?: IDBFactory
): Promise<void> {
  const db = await openNeonDb(factory);
  const storeList: StoreName[] = [
    STORE_NAMES.pallets,
    STORE_NAMES.items,
    STORE_NAMES.auditLogs,
    STORE_NAMES.salesLedger,
    STORE_NAMES.mileageLogs,
  ];
  if (state.stores !== undefined) storeList.push(STORE_NAMES.stores);
  if (state.salesAliases !== undefined) storeList.push(STORE_NAMES.kv);

  await runTx(db, storeList, 'readwrite', (tx) => {
    const writeStore = <T>(name: StoreName, records: T[]) => {
      const s = tx.objectStore(name);
      s.clear();
      for (const r of records) {
        s.put(r);
      }
    };

    writeStore(STORE_NAMES.pallets, state.pallets || []);
    writeStore(STORE_NAMES.items, state.items || []);
    writeStore(STORE_NAMES.auditLogs, state.auditLogs || []);
    writeStore(STORE_NAMES.salesLedger, state.salesLedger || []);
    writeStore(STORE_NAMES.mileageLogs, state.mileageLogs || []);

    if (state.stores !== undefined) {
      writeStore(STORE_NAMES.stores, state.stores);
    }
    if (state.salesAliases !== undefined) {
      tx.objectStore(STORE_NAMES.kv).put({
        key: KV_KEYS.salesAliases,
        value: state.salesAliases,
        updatedAt: new Date().toISOString(),
      });
    }
  });
}

export async function clearAllOperationalData(factory?: IDBFactory): Promise<void> {
  const db = await openNeonDb(factory);
  await runTx(
    db,
    [
      STORE_NAMES.pallets,
      STORE_NAMES.items,
      STORE_NAMES.auditLogs,
      STORE_NAMES.salesLedger,
      STORE_NAMES.mileageLogs,
      STORE_NAMES.stores,
      STORE_NAMES.safetySnapshots,
      STORE_NAMES.intakeArchives,
      STORE_NAMES.salesArchives,
      STORE_NAMES.attachments,
    ],
    'readwrite',
    (tx) => {
      const toClear: StoreName[] = [
        STORE_NAMES.pallets,
        STORE_NAMES.items,
        STORE_NAMES.auditLogs,
        STORE_NAMES.salesLedger,
        STORE_NAMES.mileageLogs,
        STORE_NAMES.stores,
        STORE_NAMES.safetySnapshots,
        STORE_NAMES.intakeArchives,
        STORE_NAMES.salesArchives,
        STORE_NAMES.attachments,
      ];
      for (const name of toClear) {
        tx.objectStore(name).clear();
      }
    }
  );
}

// ============================================================================
// Archives, Snapshots & Attachments Convenience Helpers
// ============================================================================

export async function saveSafetySnapshotRecord(
  record: StoredSafetySnapshot,
  factory?: IDBFactory
): Promise<void> {
  await putOneInStore(STORE_NAMES.safetySnapshots, record, factory);
}

export async function getAllSafetySnapshots(
  factory?: IDBFactory
): Promise<StoredSafetySnapshot[]> {
  const list = await getAllFromStore<StoredSafetySnapshot>(STORE_NAMES.safetySnapshots, factory);
  return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function replaceSafetySnapshots(
  records: StoredSafetySnapshot[],
  factory?: IDBFactory
): Promise<void> {
  await clearAndPutAllInStore(STORE_NAMES.safetySnapshots, records, factory);
}

export async function saveIntakeArchive(
  record: IntakeArchiveFull,
  factory?: IDBFactory
): Promise<void> {
  await putOneInStore(STORE_NAMES.intakeArchives, record, factory);
}

export async function getIntakeArchives(
  factory?: IDBFactory
): Promise<IntakeArchiveFull[]> {
  const all = await getAllFromStore<IntakeArchiveFull>(STORE_NAMES.intakeArchives, factory);
  return all.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function getIntakeArchiveById(
  id: string,
  factory?: IDBFactory
): Promise<IntakeArchiveFull | undefined> {
  return getOneFromStore<IntakeArchiveFull>(STORE_NAMES.intakeArchives, id, factory);
}

export async function saveSalesArchive(
  record: SalesArchiveFull,
  factory?: IDBFactory
): Promise<void> {
  await putOneInStore(STORE_NAMES.salesArchives, record, factory);
}

export async function getSalesArchives(
  factory?: IDBFactory
): Promise<SalesArchiveFull[]> {
  const all = await getAllFromStore<SalesArchiveFull>(STORE_NAMES.salesArchives, factory);
  return all.sort((a, b) => String(b.dateReconciled).localeCompare(String(a.dateReconciled)));
}

export async function getSalesArchiveById(
  id: string,
  factory?: IDBFactory
): Promise<SalesArchiveFull | undefined> {
  return getOneFromStore<SalesArchiveFull>(STORE_NAMES.salesArchives, id, factory);
}

export async function saveAttachmentRecord(
  record: AttachmentRecord,
  factory?: IDBFactory
): Promise<void> {
  await putOneInStore(STORE_NAMES.attachments, record, factory);
}

export async function getAttachmentRecord(
  id: string,
  factory?: IDBFactory
): Promise<AttachmentRecord | undefined> {
  return getOneFromStore<AttachmentRecord>(STORE_NAMES.attachments, id, factory);
}
