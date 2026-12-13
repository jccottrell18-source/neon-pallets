import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs/promises';

const TRADER_BUCKS_NOV_FIXTURE = `"Date","Type","Description","Qty","Transaction Amount","CC","Cons","Comm","Net"
"2026-11-01 00:00:00","Adjustment","Carryover Amount","0","$250.00","$0.00","$0.00","$0.00","$250.00"
"2026-11-01 05:00:00","Rent","Monthly Rent - Crawfordsville","0","$-155.00","$0.00","$0.00","$0.00","$-155.00"
"2026-11-01 05:00:00","Fee","VIP Fee","0","$-5.00","$0.00","$0.00","$0.00","$-5.00"
"2026-11-07 16:54:55","Item Sale","milwaukee m18 fuel hammer drill","1","$160.00","$-4.50","$-10.40","$0.00","$145.10"
"2026-11-12 11:20:00","Item Sale","mystery unmatched widget","1","$25.00","$-0.75","$-1.63","$0.00","$22.62"
"Date","Type","Description","Qty","Transaction Amount","CC","Cons","Comm","Net"
"2026-11-21 12:09:23","Rent Payment","Payment Made","0","$160.00","$0.00","$0.00","$0.00","$160.00"
"TOTAL",,,,$495.00,$-5.25,$-12.03,$0.00,$477.72`;

async function navigatePrimary(
  page: Page,
  desktopLabel: 'Dashboard' | 'Intake' | 'AI Lookup' | 'Audits' | 'Tax Hub'
) {
  const mobileMap: Record<typeof desktopLabel, string> = {
    Dashboard: 'Home',
    Intake: 'Intake',
    'AI Lookup': 'Lookup',
    Audits: 'Audits',
    'Tax Hub': 'Taxes',
  };
  const desktopNav = page.locator('nav[aria-label="Primary"]');
  if (await desktopNav.isVisible()) {
    await desktopNav.getByRole('button', { name: desktopLabel }).click();
  } else {
    const mobileNav = page.locator('nav[aria-label="Mobile Navigation"]');
    await mobileNav.getByRole('button', { name: mobileMap[desktopLabel] }).click();
  }
}

async function openQuickTool(page: Page, toolLabel: string) {
  const toolsBtn = page.getByRole('button', { name: 'Open quick tools menu' });
  await toolsBtn.click();
  await page.getByRole('button', { name: toolLabel }).click();
}

test.describe('Neon Pallets — End-to-End Core Operations Workflow', () => {
  test('pallet creation, weighted COGS intake, multi-booth transfers (713-CRA/713-LAF/713-IND), booth audit, Trader Bucks CSV reconcile + duplicate guard, reload persistence, backup round-trip, and ?catalog=1', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('./');
    await expect(
      page.getByRole('heading', { name: 'Liquidation Command Center' })
    ).toBeVisible();

    // -------------------------------------------------------------------------
    // 1. Create / log a pallet with 4-component landed cost
    // -------------------------------------------------------------------------
    await page.getByRole('button', { name: 'Buy / Add Pallet' }).click();
    await page.locator('#new-pallet-name').fill('E2E Milwaukee & DeWalt Lot');
    await page.locator('#new-pallet-merch').fill('700');
    await page.locator('#new-pallet-premium').fill('105');
    await page.locator('#new-pallet-freight').fill('145');
    await page.locator('#new-pallet-other').fill('50');
    await page.locator('#new-pallet-supplier').fill('Brownsburg Liquidation');
    await page.locator('#new-pallet-booth').selectOption('713-CRA');
    await page.getByRole('button', { name: 'Create Pallet' }).click();

    await expect(
      page.getByRole('heading', { name: 'E2E Milwaukee & DeWalt Lot' })
    ).toBeVisible();
    await expect(page.getByText('$1,000.00').first()).toBeVisible();

    // -------------------------------------------------------------------------
    // 2. Break down pallet via Intake & confirm MSRP-weighted COGS allocation
    // -------------------------------------------------------------------------
    await page.getByRole('button', { name: 'AI Intake' }).click();
    await expect(
      page.getByRole('heading', { name: /Pallet Breakdown & AI Intake/i })
    ).toBeVisible();

    await page
      .getByLabel('Manifest text input')
      .fill(
        [
          'Milwaukee M18 Fuel Hammer Drill, MWK-2904, 1, $200.00',
          'DeWalt 20V Max Impact Driver, DW-DCF845, 2, $150.00',
          'Husky 1800 Lumen Dual Flashlight, HSK-1800, 2, $50.00',
        ].join('\n')
      );

    await page.getByRole('button', { name: /Parse Manifest to Staging/i }).click();
    await expect(page.getByText(/Staging Queue \(3 lines · 5 units\)/i)).toBeVisible();

    await page.getByRole('button', { name: /Commit 3 Line\(s\) & Allocate COGS/i }).click();

    // Back on Pallet Detail View: verify weighted COGS (1000 * 200/600 = 333.33, 1000 * 150/600 = 250.00, 1000 * 50/600 = 83.33)
    await expect(
      page.getByRole('heading', { name: 'E2E Milwaukee & DeWalt Lot' })
    ).toBeVisible();
    await expect(page.getByText(/COGS \$333\.33/)).toBeVisible();
    await expect(page.getByText(/COGS \$250\.00/)).toBeVisible();
    await expect(page.getByText(/COGS \$83\.33/)).toBeVisible();

    // -------------------------------------------------------------------------
    // 3. Multi-Booth Store Directory (713-CRA, 713-LAF, custom 713-IND) & Transfers
    // -------------------------------------------------------------------------
    await openQuickTool(page, 'Booth Transfer');
    const boothsDialog = page.locator('dialog').filter({
      hasText: 'Booths, Store Directory & Stock Transfer',
    });
    await expect(boothsDialog).toBeVisible();

    await boothsDialog.getByRole('button', { name: /^Store Directory/i }).click();
    await expect(boothsDialog.getByText('713-CRA', { exact: true })).toBeVisible();
    await expect(boothsDialog.getByText('713-LAF', { exact: true })).toBeVisible();

    await boothsDialog.locator('#dir-booth-num').fill('713-IND');
    await boothsDialog.locator('#dir-store-name').fill("Trader Buck's — Indianapolis");
    await boothsDialog.locator('#dir-address').fill('Indianapolis, IN');
    await boothsDialog.locator('#dir-loc-code').fill('IND');
    await boothsDialog.getByRole('button', { name: 'Add Store' }).click();

    await expect(boothsDialog.getByText('713-IND', { exact: true })).toBeVisible();

    // Switch to transfer scanner tab and move 1 unit of DeWalt Impact Driver to 713-LAF
    await boothsDialog.getByRole('button', { name: /Booth Transfer Scanner/i }).click();
    await boothsDialog.locator('#transfer-dest-booth').selectOption('713-LAF');
    await boothsDialog.getByLabel('Scan or enter QR/SKU code').fill('DW-DCF845');
    await boothsDialog.getByRole('button', { name: 'Go', exact: true }).click();
    await expect(
      boothsDialog.getByText(/1 × DeWalt 20V Max Impact Driver \(713-CRA → 713-LAF\)/)
    ).toBeVisible();

    // Move all 2 units of Husky Flashlight to custom booth 713-IND
    await boothsDialog.locator('#transfer-dest-booth').selectOption('713-IND');
    await boothsDialog.getByLabel('Filter transferable items').fill('HSK-1800');
    await boothsDialog.getByRole('button', { name: /Move All \(2\)/i }).click();
    await expect(
      boothsDialog.getByText(/2 × Husky 1800 Lumen Dual Flashlight \(713-CRA → 713-IND\)/)
    ).toBeVisible();

    await boothsDialog
      .getByRole('button', { name: /Close Booths, Store Directory/i })
      .click();

    // Also tag a bare '713' item via Pallet Detail inline add so '713', '713-LAF', '713-CRA', and '713-IND' all exist
    await page.getByRole('button', { name: 'Add Item' }).click();
    await page.locator('#add-item-name').fill('Ridgid Legacy Tag Gauge');
    await page.locator('#add-item-sku').fill('RDG-713-LEG');
    await page.locator('#add-item-msrp').fill('40');
    await page.getByRole('button', { name: 'Add Item' }).last().click();

    // -------------------------------------------------------------------------
    // 4. Booth Stock Audit (manual QR/SKU entry + audit log saved)
    // -------------------------------------------------------------------------
    await navigatePrimary(page, 'Audits');
    await expect(
      page.getByRole('heading', { name: /Audit History & Booth Scanner/i })
    ).toBeVisible();

    await page.getByRole('button', { name: /Manual \/ CSV Audit/i }).click();
    const auditDialog = page.locator('dialog').filter({
      hasText: 'Booth Stock Audit Scanner',
    });
    await expect(auditDialog).toBeVisible();

    await auditDialog.getByRole('tab', { name: /Camera QR Scan/i }).click();
    await auditDialog
      .getByPlaceholder(/Type or paste QR payload/i)
      .fill('ID:mwk|SKU:MWK-2904|U:1');
    await auditDialog.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(auditDialog.getByText(/Verified: MWK-2904/i)).toBeVisible();

    await auditDialog.getByRole('tab', { name: /Review & Commit/i }).click();
    await auditDialog
      .getByPlaceholder(/Summary of booth audit findings/i)
      .fill('E2E booth audit verification');
    await auditDialog
      .getByRole('button', { name: /Save Audit Log & Update Inventory/i })
      .click();

    await expect(auditDialog).toBeHidden();
    await expect(page.getByText(/Audit History Records \(1\)/i)).toBeVisible();
    await expect(page.getByText('E2E booth audit verification')).toBeVisible();

    // -------------------------------------------------------------------------
    // 5. Reconcile Trader Bucks monthly CSV + discrepancy + duplicate guard
    // -------------------------------------------------------------------------
    await openQuickTool(page, 'CSV Sales Sync');
    const salesDialog = page.locator('dialog').filter({
      hasText: 'Sales Reconciliation & Cash Checkout',
    });
    await expect(salesDialog).toBeVisible();

    await salesDialog.locator('input[type="file"]').setInputFiles({
      name: '2026-11-30_Trader_Bucks_Monthly_Vendor_Ledger_Vendor_713.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(TRADER_BUCKS_NOV_FIXTURE, 'utf-8'),
    });

    // Should auto-detect 713-CRA from "Monthly Rent - Crawfordsville" and jump to review
    await expect(salesDialog.getByText('$185.00').first()).toBeVisible(); // 160 + 25 (excludes Rent Payment $160 & Carryover $250)
    await expect(salesDialog.getByText(/\(a\) Unmatched \/ Ignored \(1\)/i)).toBeVisible();
    await expect(salesDialog.getByText(/mystery unmatched widget/i).first()).toBeVisible();
    await expect(salesDialog.getByText(/Milwaukee M18 Fuel Hammer Drill/i).first()).toBeVisible();

    await salesDialog
      .getByRole('button', { name: /Commit Sales Reconciliation & Generate Receipt/i })
      .click();

    await expect(salesDialog.getByText('Reconciliation Committed!')).toBeVisible();

    // Re-upload the same month/booth statement -> duplicate guard triggers
    await salesDialog.getByRole('button', { name: 'Reconcile Another CSV' }).click();
    await salesDialog.locator('input[type="file"]').setInputFiles({
      name: '2026-11-30_Trader_Bucks_Crawfordsville_Nov_reupload.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(TRADER_BUCKS_NOV_FIXTURE, 'utf-8'),
    });

    await expect(salesDialog.getByText(/Possible Duplicate Statement:/i)).toBeVisible();
    await expect(
      salesDialog.getByText(/2026-11 for Booth #713-CRA is already recorded/i)
    ).toBeVisible();
    await expect(salesDialog.getByText(/Auto-skipped 1 row\(s\)/i)).toBeVisible();

    await salesDialog
      .getByRole('button', { name: 'Close Sales Reconciliation' })
      .click();

    // -------------------------------------------------------------------------
    // 6. Local-first IndexedDB persistence across page.reload() + dateSold check
    // -------------------------------------------------------------------------
    await navigatePrimary(page, 'Dashboard');
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Liquidation Command Center' })
    ).toBeVisible();

    // Multi-booth breakdown preserves 713-CRA, 713-LAF, and custom 713-IND
    await expect(page.getByText('E2E Milwaukee & DeWalt Lot')).toBeVisible();
    await expect(page.getByText('713-CRA').first()).toBeVisible();
    await expect(page.getByText('713-LAF').first()).toBeVisible();
    await expect(page.getByText('713-IND').first()).toBeVisible();

    // Verify Sold item has dateSold populated in IndexedDB and Master Register UI
    await page.getByRole('button', { name: /Master Register/i }).click();
    await page.getByLabel('Filter inventory by status').selectOption('Sold');
    await page.getByRole('button', { name: /Milwaukee M18 Fuel Hammer Drill/i }).click();
    const itemDialog = page.locator('dialog').filter({ hasText: 'Milwaukee M18 Fuel Hammer Drill' });
    await expect(itemDialog).toBeVisible();
    const dateSoldInput = itemDialog.getByLabel('Date Sold');
    await expect(dateSoldInput).toHaveValue(/^2026-11-07/);
    await itemDialog.getByRole('button', { name: /Close /i }).first().click();

    // Verify Audit Log persisted across reload
    await navigatePrimary(page, 'Audits');
    await expect(page.getByText('E2E booth audit verification')).toBeVisible();

    // -------------------------------------------------------------------------
    // 7. Settings Drive Folder ID, JSON Backup round-trip & ?catalog=1 view
    // -------------------------------------------------------------------------
    await page.getByRole('button', { name: 'Settings and Sync' }).click();
    const settingsDialog = page.locator('dialog').filter({
      hasText: 'Settings, Gemini AI, Google Drive & Backups',
    });
    await expect(settingsDialog).toBeVisible();

    await settingsDialog.getByRole('tab', { name: 'Google Drive Sync' }).click();
    await expect(settingsDialog.locator('#drive-folder-id')).toHaveValue(
      '1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct'
    );

    await settingsDialog.getByRole('tab', { name: /JSON Backups & Restore Points/i }).click();
    const downloadPromise = page.waitForEvent('download');
    await settingsDialog.getByRole('button', { name: 'Export Backup JSON' }).click();
    const download = await downloadPromise;
    const backupPath = testInfo.outputPath(download.suggestedFilename() || 'backup.json');
    await download.saveAs(backupPath);
    const exportedRaw = await fs.readFile(backupPath, 'utf-8');
    const exportedJson = JSON.parse(exportedRaw);
    expect(exportedJson.pallets).toHaveLength(1);
    expect(exportedJson.auditLogs.length).toBeGreaterThanOrEqual(1);
    expect(exportedJson.salesLedger.length).toBeGreaterThanOrEqual(1);
    expect(
      exportedJson.stores.some((s: { boothNumber: string }) => s.boothNumber === '713-IND')
    ).toBe(true);

    // Clear local data and re-import backup JSON to verify round-trip fidelity
    await settingsDialog.getByRole('button', { name: 'Clear Local Data' }).click();
    await settingsDialog.getByPlaceholder('Type "CLEAR" to confirm').fill('CLEAR');
    await settingsDialog.getByRole('button', { name: 'Confirm Erase' }).click();
    await expect(
      settingsDialog.getByText(/Cleared all local operational data from IndexedDB/i)
    ).toBeVisible();

    await settingsDialog
      .locator('input[type="file"][accept*=".json"]')
      .setInputFiles(backupPath);
    await expect(settingsDialog.getByText(/Imported ".*": 1 pallets/i)).toBeVisible();

    await settingsDialog.getByRole('button', { name: 'Close Settings' }).click();

    // Open ?catalog=1 public-safe catalog view and ensure private wholesale fields are hidden
    await page.goto('./?catalog=1');
    await expect(
      page.getByRole('heading', { name: /Customer Inventory Catalog/i })
    ).toBeVisible();
    await expect(page.getByText('DeWalt 20V Max Impact Driver').first()).toBeVisible();
    await expect(page.getByText('Husky 1800 Lumen Dual Flashlight').first()).toBeVisible();
    // Sold item should NOT appear in active public catalog
    await expect(page.getByText('Milwaukee M18 Fuel Hammer Drill')).toHaveCount(0);
    // Private wholesale fields must NOT leak in public catalog DOM
    const catalogBodyText = await page.locator('main').innerText();
    expect(catalogBodyText).not.toMatch(/costBasis|COGS|palletId|auditNotes/i);

    expect(pageErrors).toEqual([]);
  });
});
