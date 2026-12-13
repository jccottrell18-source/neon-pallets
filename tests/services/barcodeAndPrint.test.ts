import { describe, it, expect } from 'vitest';
import QRCode from 'qrcode';
import {
  computeBox2dCropRect,
  decodeBarcodeFromImageData,
} from '../../src/utils/barcodeDecoder';
import {
  buildAuditQrPayload,
  formatTagBoothBanner,
  generateLabelsPdf,
  LABEL_SIZE_PRESETS,
} from '../../src/utils/labelPdfExporter';
import {
  generateMarketplaceCaption,
  generatePriceSheetPdf,
  sortPriceSheetItems,
  type PriceSheetOptions,
} from '../../src/utils/priceSheetGenerator';
import type { PalletItem } from '../../src/types';

const mockItems: PalletItem[] = [
  {
    id: 'itm-101',
    palletId: 'pal-1',
    sku: '2953-20',
    name: 'Milwaukee M18 Fuel Impact Driver',
    description: 'Brushless 1/4 in hex',
    msrp: 149,
    costBasis: 42,
    resaleValue: 119,
    soldPrice: null,
    status: 'Active',
    imageUrl: '',
    driveFileId: null,
    dateAdded: '2026-12-01',
    dateUpdated: '2026-12-01',
    fleaMarketNotes: 'Bare tool — firm price',
    boothNumber: '713-CRA',
    auditNotes: '',
    ebayListing: '',
    facebookListing: '',
    quantity: 2,
    condition: 'New Open Box',
  },
  {
    id: 'itm-102',
    palletId: 'pal-1',
    sku: 'DCD771',
    name: 'DeWalt 20V Max Drill',
    description: '1/2 in cordless drill',
    msrp: 129,
    costBasis: 35,
    resaleValue: 99,
    soldPrice: null,
    status: 'Active',
    imageUrl: '',
    driveFileId: null,
    dateAdded: '2026-12-02',
    dateUpdated: '2026-12-02',
    fleaMarketNotes: '2 units lost in audit', // Should be sanitized on customer price label
    boothNumber: '713-LAF',
    auditNotes: '',
    ebayListing: '',
    facebookListing: '',
    quantity: 1,
  },
];

describe('barcodeDecoder', () => {
  it('decodes QR payload from synthetic RGBA ImageData using jsQR/ZXing pipeline', () => {
    const payload = buildAuditQrPayload('2953-20', 'itm-101', 1);
    expect(payload).toBe('ID:itm-101|SKU:2953-20|U:1');

    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const modules = qr.modules;
    const modSize = modules.size;
    const scale = 4;
    const quiet = 4;
    const dim = (modSize + quiet * 2) * scale;
    const rgba = new Uint8ClampedArray(dim * dim * 4);

    for (let y = 0; y < dim; y++) {
      const my = Math.floor(y / scale) - quiet;
      for (let x = 0; x < dim; x++) {
        const mx = Math.floor(x / scale) - quiet;
        const isDark =
          mx >= 0 && my >= 0 && mx < modSize && my < modSize && modules.get(my, mx) > 0;
        const v = isDark ? 0 : 255;
        const idx = (y * dim + x) * 4;
        rgba[idx] = v;
        rgba[idx + 1] = v;
        rgba[idx + 2] = v;
        rgba[idx + 3] = 255;
      }
    }

    const decoded = decodeBarcodeFromImageData({
      data: rgba,
      width: dim,
      height: dim,
      colorSpace: 'srgb',
    } as ImageData);

    expect(decoded).not.toBeNull();
    expect(decoded?.rawValue).toBe('ID:itm-101|SKU:2953-20|U:1');
  });

  it('computes padded clamped crop rectangles from Gemini 0-1000 box2d coordinates', () => {
    const rect = computeBox2dCropRect([100, 200, 500, 600], 1000, 800);
    expect(rect).not.toBeNull();
    expect(rect!.sx).toBeGreaterThanOrEqual(0);
    expect(rect!.sy).toBeGreaterThanOrEqual(0);
    expect(rect!.sw).toBeGreaterThan(400);
    expect(rect!.sh).toBeGreaterThan(320);

    // Rejects tiny / invalid bounding boxes
    expect(computeBox2dCropRect([10, 10, 20, 20], 1000, 800)).toBeNull();
  });
});

describe('labelPdfExporter', () => {
  it('builds offline ID|SKU|U QR payloads with zero web URLs', () => {
    const payload = buildAuditQrPayload('2953-20', 'itm-101', 2);
    expect(payload).toBe('ID:itm-101|SKU:2953-20|U:2');
    expect(payload).not.toMatch(/^https?:/i);
  });

  it('formats tag booth banner as universal BOOTH #713 without location code by default', () => {
    expect(formatTagBoothBanner({ itemBooth: '' })).toBe('BOOTH #713');
    expect(formatTagBoothBanner({ itemBooth: '713-CRA' })).toBe('BOOTH #713');
    expect(formatTagBoothBanner({ itemBooth: '713-LAF' })).toBe('BOOTH #713');
    expect(formatTagBoothBanner({ itemBooth: '825-IND' })).toBe('BOOTH #825');
    // Optional location code only prints when item actually has an assigned location (never stamps CRA on backstock)
    expect(
      formatTagBoothBanner({ itemBooth: '713-LAF', includeLocationCode: true })
    ).toBe('BOOTH #713 · LAF');
    expect(
      formatTagBoothBanner({
        itemBooth: '',
        fallbackBooth: '713-CRA',
        includeLocationCode: true,
      })
    ).toBe('BOOTH #713');
  });

  it('generates valid thermal roll PDFs for 3x2, 2x3, 2.25x1.25, and 4x6 presets', async () => {
    for (const presetId of ['3x2', '2x3', '2.25x1.25', '4x6'] as const) {
      const result = await generateLabelsPdf({
        mode: 'thermal_roll',
        preset: LABEL_SIZE_PRESETS[presetId],
        entries: [
          {
            kind: 'divider',
            dividerBrand: 'Milwaukee',
            dividerSummary: '2 Items · Booth #713-CRA',
          },
          {
            kind: 'label',
            itemId: 'itm-101',
            unitNumber: 1,
            brand: 'Milwaukee',
            boothText: 'BOOTH #713-CRA',
            tagIndex: 'U1',
            descToDisplay: mockItems[0].name,
            fleaMarketNotes: mockItems[0].fleaMarketNotes,
            msrp: mockItems[0].msrp,
            resaleValue: mockItems[0].resaleValue,
            sku: mockItems[0].sku,
          },
        ],
      });

      expect(result.pageCount).toBe(2);
      const header = new TextDecoder().decode(result.bytes.slice(0, 8));
      expect(header).toMatch(/^%PDF-1\./);
    }
  });

  it('generates multi-page US Letter sheet PDFs cleanly', async () => {
    const entries = Array.from({ length: 25 }, (_, i) => ({
      kind: 'label' as const,
      itemId: `itm-${i}`,
      unitNumber: 1,
      brand: 'DeWalt',
      boothText: 'BOOTH #713-LAF',
      descToDisplay: `Tool Item ${i + 1}`,
      msrp: 100,
      resaleValue: 75,
      sku: `DW-${i + 1}`,
    }));

    const result = await generateLabelsPdf({
      mode: 'letter_sheet',
      preset: '3x2',
      entries,
    });

    // 21 labels per 3x7 letter page -> 25 labels = 2 pages
    expect(result.pageCount).toBe(2);
    const header = new TextDecoder().decode(result.bytes.slice(0, 8));
    expect(header).toMatch(/^%PDF-1\./);
  });
});

describe('priceSheetGenerator', () => {
  const options: PriceSheetOptions = {
    businessName: 'Neon Pallets',
    sheetTitle: 'Weekend Tool Liquidation',
    locationLine: "Trader Buck's Booth #713-CRA",
    layoutMode: 'single',
    sortOrder: 'price_desc',
    showMsrpComparison: true,
    showSkuTags: true,
    showConditionAndQty: true,
  };

  it('sorts items and generates FB/eBay marketplace captions', () => {
    const sorted = sortPriceSheetItems(mockItems, 'price_asc');
    expect(sorted[0].id).toBe('itm-102');

    const fbCaption = generateMarketplaceCaption({
      items: mockItems,
      options,
      pageCount: 1,
      style: 'booth_and_fb',
    });
    expect(fbCaption).toContain('Weekend Tool Liquidation');
    expect(fbCaption).toContain('[#2953-20]');
    expect(fbCaption).toContain("Trader Buck's Booth #713-CRA");

    const ebayCaption = generateMarketplaceCaption({
      items: mockItems,
      options,
      pageCount: 2,
      style: 'ebay_bundle',
    });
    expect(ebayCaption).toContain('SEE PHOTOS (2 price sheets)');
    expect(ebayCaption).toContain('2 SKUs / 3 units');
  });

  it('generates a valid PDF price sheet via generatePriceSheetPdf', async () => {
    const pdf = await generatePriceSheetPdf({ items: mockItems, options });
    expect(pdf.pageCount).toBe(1);
    const header = new TextDecoder().decode(pdf.bytes.slice(0, 8));
    expect(header).toMatch(/^%PDF-1\./);
  });
});
