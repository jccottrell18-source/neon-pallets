import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { importBackupIntoDb } from '../../src/db/backupService';
import { loadFullStateFromDb, resetDatabaseForTests } from '../../src/db/indexedDb';
import {
  buildSalesReconciliationBatch,
  isHardcopyReceiptCsv,
  parseHardcopyReceiptCsv,
  parseSalesLedgerCSV,
} from '../../src/utils/salesMatcher';

const DRIVE_SAMPLE_DIRS = [
  'C:\\Users\\jccot\\.gemini\\antigravity\\scratch\\teamwork_tmp\\e824440e-3004-4b91-b99e-e7ec01099462\\drive_samples',
  'H:\\My Drive\\Neon Pallets\\Backups',
];

function findLocalBackupJsonPath(): string | null {
  for (const dir of DRIVE_SAMPLE_DIRS) {
    const candidate = path.join(dir, 'wholesale_inventory_backup_2026-12-09T01-52_551active_80sold.json');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function findLocalCsvPath(fileName: string): string | null {
  const dirs = [
    'C:\\Users\\jccot\\.gemini\\antigravity\\scratch\\teamwork_tmp\\e824440e-3004-4b91-b99e-e7ec01099462\\drive_samples',
    'H:\\My Drive\\Neon Pallets\\Trader Bucks Statements',
  ];
  for (const dir of dirs) {
    const candidate = path.join(dir, fileName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

describe('Local Drive Samples Verification (runs when local files exist, safely skips in CI)', () => {
  const backupPath = findLocalBackupJsonPath();

  beforeEach(async () => {
    await resetDatabaseForTests();
  });

  it.skipIf(!backupPath)(
    'imports real 551 active / 80 sold / 44 stolen / 62 damaged backup JSON verbatim into IndexedDB',
    async () => {
      const rawJson = fs.readFileSync(backupPath!, 'utf8');
      const { summary } = await importBackupIntoDb(rawJson);

      expect(summary.palletCount).toBe(4);
      expect(summary.listingCount).toBe(379);
      expect(summary.activeUnits).toBe(551);
      expect(summary.soldUnits).toBe(80);
      expect(summary.stolenUnits).toBe(44);
      expect(summary.damagedUnits).toBe(62);
      expect(summary.ledgerCount).toBe(6);

      const state = await loadFullStateFromDb();
      expect(state.pallets).toHaveLength(4);
      expect(state.items).toHaveLength(379);
      expect(state.auditLogs).toHaveLength(15);
      expect(state.salesLedger).toHaveLength(6);

      // Verify exact booth tag preservation (never rewriting '713' -> '713-CRA')
      const countByBooth = (b: string) =>
        state.items
          .filter((i) => i.boothNumber === b)
          .reduce((s, i) => s + Math.max(1, Number(i.quantity) || 1), 0);
      expect(countByBooth('713')).toBe(601);
      expect(countByBooth('713-LAF')).toBe(124);
      expect(countByBooth('713-CRA')).toBe(12);

      // Verify legacy /api/attachments/ URLs preserved verbatim
      expect(
        state.items.filter((i) => i.imageUrl.startsWith('/api/attachments/')).length
      ).toBe(105);

      // Verify Nov CSV reconciles cleanly against real backup without matching LAF stock
      const novCsvPath = findLocalCsvPath(
        '2026-11-30_Trader_Bucks_Monthly_Vendor_Ledger_Vendor_713.csv'
      );
      if (novCsvPath) {
        const novCsv = fs.readFileSync(novCsvPath, 'utf8');
        const batch = buildSalesReconciliationBatch({
          csvText: novCsv,
          fileName: path.basename(novCsvPath),
          inventoryItems: state.items,
        });
        expect(batch.detectedBooth).toBe('713-CRA');
        expect(batch.totalGrossSales).toBe(843.49);
        expect(batch.totalCcFees).toBe(24.87);
        expect(batch.totalConsFees).toBe(54.83);
        expect(batch.totalRentExpenses).toBe(155);
        expect(batch.vipFee).toBe(5);
        expect(batch.totalNetPayout).toBe(603.79);
        expect(
          batch.matchItems.every(
            (m) => !m.matchedItem || m.matchedItem.boothNumber !== '713-LAF'
          )
        ).toBe(true);
      }
    }
  );

  const augCsvPath = findLocalCsvPath('2026-08-31_Trader_Bucks_Monthly_Vendor_Ledger_Vendor_713.csv');
  const sepCsvPath = findLocalCsvPath('2026-09-30_Trader_Bucks_Monthly_Vendor_Ledger_Vendor_713.csv');
  const octCsvPath = findLocalCsvPath('2026-10-31_Trader_Bucks_Monthly_Vendor_Ledger_Vendor_713.csv');
  const novCsvPath = findLocalCsvPath('2026-11-30_Trader_Bucks_Monthly_Vendor_Ledger_Vendor_713.csv');
  const rcptCsvPath = findLocalCsvPath(
    '2026-11-30_Trader_Bucks_Monthly_Vendor_Ledger_Vendor_713_hardcopy_receipt.csv'
  );

  it.skipIf(!augCsvPath || !sepCsvPath || !octCsvPath || !novCsvPath || !rcptCsvPath)(
    'parses all 5 real Trader Bucks CSV files accurately (Aug/Sep/Oct/Nov + hardcopy receipt)',
    () => {
      const aug = parseSalesLedgerCSV(fs.readFileSync(augCsvPath!, 'utf8'));
      expect(aug.totalGrossSales).toBe(717.52);
      expect(aug.totalCcFees).toBe(24.15);
      expect(aug.totalConsFees).toBe(46.65);
      expect(aug.totalRentExpenses).toBe(155);
      expect(aug.vipFee).toBe(5);
      expect(aug.totalNetPayout).toBe(486.72);

      const sep = parseSalesLedgerCSV(fs.readFileSync(sepCsvPath!, 'utf8'));
      expect(sep.totalGrossSales).toBe(742.39);
      expect(sep.totalCcFees).toBe(27.77);
      expect(sep.totalConsFees).toBe(48.26);
      expect(sep.totalRentExpenses).toBe(155);
      expect(sep.vipFee).toBe(5);
      expect(sep.totalNetPayout).toBe(506.36);

      const oct = parseSalesLedgerCSV(fs.readFileSync(octCsvPath!, 'utf8'));
      expect(oct.totalGrossSales).toBe(322.48);
      expect(oct.totalCcFees).toBe(6.87);
      expect(oct.totalConsFees).toBe(20.98);
      expect(oct.totalRentExpenses).toBe(155);
      expect(oct.vipFee).toBe(5);
      expect(oct.totalNetPayout).toBe(134.63);
      // Verify mojibake fixed on Oct CSV
      expect(oct.rows.some((r) => r.description.includes('…'))).toBe(true);
      expect(oct.rows.some((r) => r.description.includes('â€¦'))).toBe(false);

      const nov = parseSalesLedgerCSV(fs.readFileSync(novCsvPath!, 'utf8'));
      expect(nov.totalGrossSales).toBe(843.49);
      expect(nov.totalCcFees).toBe(24.87);
      expect(nov.totalConsFees).toBe(54.83);
      expect(nov.totalRentExpenses).toBe(155);
      expect(nov.vipFee).toBe(5);
      expect(nov.totalNetPayout).toBe(603.79);

      const rcptRaw = fs.readFileSync(rcptCsvPath!, 'utf8');
      expect(isHardcopyReceiptCsv(rcptRaw, path.basename(rcptCsvPath!))).toBe(true);
      const rcpt = parseHardcopyReceiptCsv(rcptRaw);
      expect(rcpt?.grossSales).toBe(843.49);
      expect(rcpt?.items.length).toBeGreaterThan(20);
    }
  );
});
