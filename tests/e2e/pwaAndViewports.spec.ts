import { expect, test, type Page } from '@playwright/test';

const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+1fQAAAAASUVORK5CYII=',
  'base64'
);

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

async function assertZeroHorizontalOverflow(page: Page, contextLabel: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow on ${contextLabel}: scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

test.describe('Neon Pallets — PWA, Offline, Unconfigured Gemini & Responsive Viewports', () => {
  test('serves valid manifest.webmanifest, icons, and registers service worker', async ({
    page,
    request,
    baseURL,
  }) => {
    const rootUrl = baseURL || 'http://127.0.0.1:4173/neon-pallets/';
    const manifestRes = await request.get(`${rootUrl}manifest.webmanifest`);
    expect(manifestRes.status()).toBe(200);
    const manifest = await manifestRes.json();

    expect(manifest.start_url).toBe('/neon-pallets/');
    expect(manifest.scope).toBe('/neon-pallets/');
    expect(manifest.display).toBe('standalone');
    expect(Array.isArray(manifest.icons)).toBe(true);

    const iconSizes = manifest.icons.map((ic: { sizes: string }) => ic.sizes);
    expect(iconSizes).toContain('192x192');
    expect(iconSizes).toContain('512x512');

    for (const ic of manifest.icons as Array<{ src: string; type: string }>) {
      expect(ic.type).toBe('image/png');
      const iconRes = await request.get(`${rootUrl}${ic.src}`);
      expect(iconRes.status()).toBe(200);
    }

    await page.goto('./');
    await expect(
      page.getByRole('heading', { name: 'Liquidation Command Center' })
    ).toBeVisible();

    const swState = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return { supported: false, ready: false };
      const reg = await Promise.race([
        navigator.serviceWorker.ready.then((r) => ({
          supported: true,
          ready: true,
          scope: r.scope,
          activeState: r.active?.state || '',
        })),
        new Promise<{ supported: boolean; ready: boolean }>((resolve) =>
          setTimeout(() => resolve({ supported: true, ready: false }), 5000)
        ),
      ]);
      return reg;
    });

    expect(swState.supported).toBe(true);
    expect(swState.ready).toBe(true);
  });

  test('handles unconfigured Gemini API key and offline mode gracefully without crashing while keeping manual entry working', async ({
    page,
    context,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('./');
    await expect(
      page.getByRole('heading', { name: 'Liquidation Command Center' })
    ).toBeVisible();

    // 1. LookupView with unconfigured Gemini key -> clear guidance, no crash
    await navigatePrimary(page, 'AI Lookup');
    await expect(
      page.getByRole('heading', { name: /AI Item Lookup & Copywriter/i })
    ).toBeVisible();

    await page.locator('input[type="file"]').setInputFiles({
      name: 'tool-sample.png',
      mimeType: 'image/png',
      buffer: TINY_PNG_BUFFER,
    });
    await expect(
      page.getByText(/Add a free Gemini API key in Settings to enable AI lookup/i)
    ).toBeVisible();

    // 2. Switch browser offline -> verify status indicator and graceful error + manual intake
    await context.setOffline(true);
    await expect(page.locator('header').getByTitle(/Offline/i)).toBeVisible();

    await page.getByLabel('Lookup barcode or SKU').fill('045242999999');
    await page.getByRole('button', { name: 'Lookup', exact: true }).click();
    await expect(page.getByLabel('Identified product name')).toBeVisible();

    // Intake offline manual + offline manifest parsing still works cleanly
    await navigatePrimary(page, 'Intake');
    await expect(
      page.getByText(/No Gemini key configured — uses instant local CSV\/line manifest parser/i)
    ).toBeVisible();

    await page.getByRole('button', { name: /UPC \/ Manual/i }).click();
    await page.getByLabel('Manual item name').fill('Offline Manual Hammer');
    await page.getByLabel('Manual SKU').fill('OFF-HAM-01');
    await page.getByLabel('Manual MSRP').fill('39.99');
    await page.getByRole('button', { name: '+ Stage Item' }).click();

    await expect(page.getByText(/Staging Queue \(1 lines · 1 units\)/i)).toBeVisible();

    await context.setOffline(false);
    expect(pageErrors).toEqual([]);
  });

  test('renders zero horizontal overflow and accessible primary controls across Dashboard, Pallet Detail, Intake, Lookup, Audits, Tax Hub, and open modals', async ({
    page,
  }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('./');
    await expect(
      page.getByRole('heading', { name: 'Liquidation Command Center' })
    ).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Dashboard`);

    // Create 1 pallet so Pallet Detail & modals have data
    await page.getByRole('button', { name: 'Buy / Add Pallet' }).click();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Create Pallet Dialog`);
    await page.locator('#new-pallet-name').fill('Viewport Check Lot');
    await page.locator('#new-pallet-merch').fill('500');
    await page.getByRole('button', { name: 'Create Pallet' }).click();

    // Pallet Detail View
    await expect(page.getByRole('heading', { name: 'Viewport Check Lot' })).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Pallet Detail`);

    // Intake View
    await navigatePrimary(page, 'Intake');
    await expect(
      page.getByRole('heading', { name: /Pallet Breakdown & AI Intake/i })
    ).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Intake`);

    // Lookup View
    await navigatePrimary(page, 'AI Lookup');
    await expect(
      page.getByRole('heading', { name: /AI Item Lookup & Copywriter/i })
    ).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Lookup`);

    // Audits View + Scanner Modal
    await navigatePrimary(page, 'Audits');
    await expect(
      page.getByRole('heading', { name: /Audit History & Booth Scanner/i })
    ).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Audits`);

    await page.getByRole('button', { name: /Manual \/ CSV Audit/i }).click();
    const auditDialog = page.locator('dialog').filter({ hasText: 'Booth Stock Audit Scanner' });
    await expect(auditDialog).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Audit Scanner Modal`);
    await auditDialog.getByRole('button', { name: 'Close Audit Scanner' }).click();

    // Tax Hub View (all 4 tabs)
    await navigatePrimary(page, 'Tax Hub');
    await expect(
      page.getByRole('heading', { name: /Tax & Schedule C Hub/i })
    ).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Tax Hub Schedule C`);

    await page.getByRole('tab', { name: /Statements & OpEx/i }).click();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Tax Hub Statements`);

    await page.getByRole('tab', { name: /IRS Mileage/i }).click();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Tax Hub Mileage`);

    await page.getByRole('tab', { name: /Invoice Vault/i }).click();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Tax Hub Vault`);

    // Open Modals: BoothsTransferModal, SalesReconcileModal, SettingsSyncModal
    await page.getByRole('button', { name: 'Open quick tools menu' }).click();
    await page.getByRole('button', { name: 'Booth Transfer' }).click();
    const boothsDialog = page
      .locator('dialog')
      .filter({ hasText: 'Booths, Store Directory & Stock Transfer' });
    await expect(boothsDialog).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Booths Modal`);
    await boothsDialog
      .getByRole('button', { name: /Close Booths, Store Directory/i })
      .click();

    await page.getByRole('button', { name: 'Open quick tools menu' }).click();
    await page.getByRole('button', { name: 'CSV Sales Sync' }).click();
    const salesDialog = page
      .locator('dialog')
      .filter({ hasText: 'Sales Reconciliation & Cash Checkout' });
    await expect(salesDialog).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Sales Modal`);
    await salesDialog.getByRole('button', { name: 'Close Sales Reconciliation' }).click();

    await page.getByRole('button', { name: 'Settings and Sync' }).click();
    const settingsDialog = page
      .locator('dialog')
      .filter({ hasText: 'Settings, Gemini AI, Google Drive & Backups' });
    await expect(settingsDialog).toBeVisible();
    await assertZeroHorizontalOverflow(page, `${testInfo.project.name} Settings Modal`);
    await settingsDialog.getByRole('button', { name: 'Close Settings' }).click();

    expect(pageErrors).toEqual([]);
  });
});
