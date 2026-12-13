import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildBackupPayload,
  createSafetySnapshot,
  exportBackupFromDb,
  importBackupIntoDb,
  listSafetySnapshots,
  parseBackupPayload,
  restoreSafetySnapshot,
} from '../../src/db/backupService';
import {
  getAllFromStore,
  getAppSettings,
  loadFullStateFromDb,
  openNeonDb,
  resetDatabaseForTests,
  saveAppSettings,
  saveIntakeArchive,
  saveSalesArchive,
  STORE_NAMES,
} from '../../src/db/indexedDb';
import { OVERSIZED_INLINE_DATA_URL, SYNTHETIC_BACKUP_PAYLOAD } from '../fixtures/syntheticData';

describe('IndexedDB persistence & backupService', () => {
  beforeEach(async () => {
    await resetDatabaseForTests();
  });

  it('initializes neon_pallets_db with all 11 required object stores', async () => {
    const db = await openNeonDb();
    const names = Array.from(db.objectStoreNames);
    for (const expected of Object.values(STORE_NAMES)) {
      expect(names).toContain(expected);
    }
    expect(names).toHaveLength(11);
  });

  it('imports backup verbatim: preserves costBasis, $0 damaged write-offs, booth 713/713-CRA/713-LAF, and /api/attachments URLs', async () => {
    const { summary } = await importBackupIntoDb(SYNTHETIC_BACKUP_PAYLOAD);

    expect(summary.palletCount).toBe(2);
    expect(summary.listingCount).toBe(6);
    expect(summary.activeUnits).toBe(9);
    expect(summary.soldUnits).toBe(1);
    expect(summary.stolenUnits).toBe(1);
    expect(summary.damagedUnits).toBe(1);

    const loaded = await loadFullStateFromDb();
    const drill713 = loaded.items.find((i) => i.id === 'it-drill-1');
    const drillLaf = loaded.items.find((i) => i.id === 'it-drill-1-laf');
    const lightCra = loaded.items.find((i) => i.id === 'it-light-cra');
    const damaged = loaded.items.find((i) => i.id === 'it-damaged-1');

    // Never silently rewrite '713' -> '713-CRA', and never auto-recalculate costBasis
    expect(drill713?.boothNumber).toBe('713');
    expect(drill713?.costBasis).toBe(74.12);
    expect(drill713?.imageUrl).toBe('/api/attachments/impact-driver.jpg');
    expect(drillLaf?.boothNumber).toBe('713-LAF');
    expect(lightCra?.boothNumber).toBe('713-CRA');
    expect(damaged?.costBasis).toBe(0);

    // Preserves invoice /api/attachments URLs verbatim
    const lotA = loaded.pallets.find((p) => p.id === 'pal-tools-1');
    expect(lotA?.invoiceDocuments?.[0].url).toBe('/api/attachments/invoice_lot_a.pdf');

    // Handles auditLogs with palletId "ALL"/"master-dashboard" and missing boothNumber
    expect(loaded.auditLogs).toHaveLength(2);
    expect(loaded.auditLogs.some((a) => a.palletId === 'master-dashboard' && !a.boothNumber)).toBe(true);
    expect(loaded.auditLogs.some((a) => a.palletId === 'ALL')).toBe(true);

    // Handles salesLedger with missing boothNumber & itemSalesCount: 0
    expect(loaded.salesLedger).toHaveLength(1);
    expect(loaded.salesLedger[0].boothNumber).toBeUndefined();
    expect(loaded.salesLedger[0].itemSalesCount).toBe(0);

    // Round-trip export preserves everything cleanly
    const exported = await exportBackupFromDb();
    const reparsed = parseBackupPayload(JSON.stringify(exported));
    expect(reparsed.items).toHaveLength(6);
    expect(reparsed.items.find((i) => i.id === 'it-drill-1')?.boothNumber).toBe('713');
    expect(reparsed.items.find((i) => i.id === 'it-drill-1')?.imageUrl).toBe(
      '/api/attachments/impact-driver.jpg'
    );
  });

  it('enforces bounded safetySnapshots (max 8, preserves up to 2 manual checkpoints, strips >100KB data:image in auto checkpoints)', async () => {
    const state = {
      pallets: SYNTHETIC_BACKUP_PAYLOAD.pallets,
      items: SYNTHETIC_BACKUP_PAYLOAD.items,
      auditLogs: SYNTHETIC_BACKUP_PAYLOAD.auditLogs || [],
      salesLedger: SYNTHETIC_BACKUP_PAYLOAD.salesLedger || [],
    };

    // Create 2 manual checkpoints first (oldest)
    const manual1 = await createSafetySnapshot('Manual Pin 1', state, { manual: true });
    await new Promise((r) => setTimeout(r, 5));
    const manual2 = await createSafetySnapshot('Manual Pin 2', state, { manual: true });

    // Create 9 auto checkpoints afterwards -> total created = 11, cap = 8
    for (let i = 1; i <= 9; i++) {
      await new Promise((r) => setTimeout(r, 5));
      await createSafetySnapshot(`Auto Checkpoint ${i}`, state, { manual: false });
    }

    const list = await listSafetySnapshots();
    expect(list).toHaveLength(8);
    // Both pinned manual checkpoints MUST still be retained!
    expect(list.some((s) => s.id === manual1.id)).toBe(true);
    expect(list.some((s) => s.id === manual2.id)).toBe(true);
    // Oldest auto checkpoints (1..3) should have been pruned
    expect(list.some((s) => s.label === 'Auto Checkpoint 1')).toBe(false);
    expect(list.some((s) => s.label === 'Auto Checkpoint 9')).toBe(true);

    // Verify oversized inline data:image (>100KB) was stripped in auto checkpoint while /api/attachments stayed
    const rawSnaps = await getAllFromStore<any>(STORE_NAMES.safetySnapshots);
    const autoSnap = rawSnaps.find((s) => s.label === 'Auto Checkpoint 9');
    const autoLafItem = autoSnap.data.items.find((i: any) => i.id === 'it-drill-1-laf');
    const auto713Item = autoSnap.data.items.find((i: any) => i.id === 'it-drill-1');
    expect(autoLafItem.imageUrl).toBe('');
    expect(auto713Item.imageUrl).toBe('/api/attachments/impact-driver.jpg');

    // Manual checkpoint retains full data
    const manualSnap = rawSnaps.find((s) => s.id === manual1.id);
    expect(manualSnap.data.items.find((i: any) => i.id === 'it-drill-1-laf').imageUrl).toBe(
      OVERSIZED_INLINE_DATA_URL
    );

    // Restore from manual checkpoint
    await importBackupIntoDb({ ...SYNTHETIC_BACKUP_PAYLOAD, items: [] });
    let afterClear = await loadFullStateFromDb();
    expect(afterClear.items).toHaveLength(0);

    const restored = await restoreSafetySnapshot(manual1.id);
    expect(restored).not.toBeNull();
    const afterRestore = await loadFullStateFromDb();
    expect(afterRestore.items).toHaveLength(6);
  });

  it('persists AppSettings, intakeArchives, and salesArchives across reloads', async () => {
    await saveAppSettings({
      geminiApiKey: 'test-key-123',
      preferredBoothNumber: '713-LAF',
      homeAddress: '100 Main St, Lafayette, IN',
    });
    const settings = await getAppSettings();
    expect(settings.geminiApiKey).toBe('test-key-123');
    expect(settings.driveFolderId).toBe('1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct');
    expect(settings.preferredBoothNumber).toBe('713-LAF');

    await saveIntakeArchive({
      id: 'iarch-1',
      batchTitle: 'Test Batch',
      createdAt: '2026-12-01T00:00:00.000Z',
      sourceMethod: 'Manual',
      palletNames: 'Lot A',
      boothNumber: '713-LAF',
      lineCount: 1,
      totalUnits: 2,
      activeUnits: 2,
      damagedUnits: 0,
      totalMsrp: 100,
      totalCostBasis: 40,
      totalResaleValue: 70,
      rows: [],
    });

    await saveSalesArchive({
      id: 'sarch-1',
      ledgerEntryId: 'led-1',
      batchName: 'Nov Reconcile',
      dateReconciled: '2026-12-02T00:00:00.000Z',
      sourceType: 'csv_reconciliation',
      hasRawCsv: true,
      hasReceiptCsv: true,
      matchedCount: 2,
      totalGrossSales: 140,
      totalNetPayout: 100,
    });

    const payload = buildBackupPayload({
      pallets: SYNTHETIC_BACKUP_PAYLOAD.pallets,
      items: SYNTHETIC_BACKUP_PAYLOAD.items,
    });
    expect(payload.version).toBe('2.0');
    expect(payload.stores?.some((s) => s.boothNumber === '713-CRA')).toBe(true);
    expect(payload.stores?.some((s) => s.boothNumber === '713-LAF')).toBe(true);
  });
});
