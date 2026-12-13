import { describe, it, expect, beforeEach } from 'vitest';
import {
  analyzeManifestImages,
  analyzeManifestText,
  analyzeProductImage,
  analyzeReceiptDocument,
  generateMarketplaceListings,
  lookupBarcodeWithGemini,
  matchSalesWithAi,
  resetGeminiCooldownsForTests,
  getModelCooldownUntil,
  GEMINI_FALLBACK_MODELS,
  type GeminiClientLike,
} from '../../src/services/geminiService';
import type { PalletItem, SalesLedgerRow } from '../../src/types';

function makeMockClient(
  handler: (params: {
    model: string;
    contents: unknown;
    config?: Record<string, unknown>;
  }) => Promise<{ text?: string | null }>
): { clientFactory: () => GeminiClientLike; calls: Array<{ model: string; config?: Record<string, unknown> }> } {
  const calls: Array<{ model: string; config?: Record<string, unknown> }> = [];
  return {
    calls,
    clientFactory: () => ({
      models: {
        generateContent: async (params) => {
          calls.push({ model: params.model, config: params.config });
          return handler(params);
        },
      },
    }),
  };
}

describe('geminiService', () => {
  beforeEach(() => {
    resetGeminiCooldownsForTests();
  });

  it('returns structured MISSING_API_KEY without throwing when apiKey is blank', async () => {
    const manifestRes = await analyzeManifestText('Milwaukee M18 Drill $199', { apiKey: '' });
    expect(manifestRes).toEqual({
      ok: false,
      code: 'MISSING_API_KEY',
      message: expect.stringMatching(/API key/i),
    });

    const visionRes = await analyzeProductImage([{ imageBase64: 'abc', mimeType: 'image/jpeg' }], {
      apiKey: '   ',
    });
    expect(visionRes.ok).toBe(false);
    if (!visionRes.ok) expect(visionRes.code).toBe('MISSING_API_KEY');

    const listingRes = await generateMarketplaceListings(
      { name: 'Drill', description: 'M18', msrp: 199, resaleValue: 159 },
      {}
    );
    expect(listingRes.ok).toBe(false);
    if (!listingRes.ok) expect(listingRes.code).toBe('MISSING_API_KEY');
  });

  it('returns structured OFFLINE error when offline without making network calls', async () => {
    const mock = makeMockClient(async () => ({ text: '{}' }));
    const res = await analyzeManifestText('Item 1 $50', {
      apiKey: 'test-key',
      isOnline: () => false,
      clientFactory: mock.clientFactory,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('OFFLINE');
    }
    expect(mock.calls).toHaveLength(0);
  });

  it('enforces timeout and returns structured TIMEOUT error', async () => {
    const mock = makeMockClient(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ text: '{"items":[]}' }), 2000);
        })
    );

    const res = await analyzeManifestText('DeWalt 20V Impact', {
      apiKey: 'test-key',
      model: 'gemini-3.6-flash',
      allowFallback: false,
      timeoutMs: 120,
      isOnline: () => true,
      clientFactory: mock.clientFactory,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('TIMEOUT');
    }
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0].config?.abortSignal).toBeDefined();
  });

  it('passes responseMimeType, responseSchema, thinkingConfig and NEVER passes deprecated temperature/top_p/top_k', async () => {
    const mock = makeMockClient(async () => ({
      text: JSON.stringify({
        items: [
          {
            name: 'Milwaukee M18 Fuel Hammer Drill',
            sku: '2904-20',
            description: 'Brushless 1/2 in hammer drill',
            msrp: 199,
            resaleValue: 159,
            fleaMarketNotes: 'Bare tool',
            quantity: 2,
            status: 'Active',
          },
        ],
        pallets: [{ palletName: 'NP11', palletCost: 1600, expectedItemCount: 2 }],
      }),
    }));

    const res = await analyzeManifestText('2x Milwaukee 2904-20 $199', {
      apiKey: 'test-key',
      isOnline: () => true,
      clientFactory: mock.clientFactory,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.modelUsed).toBe('gemini-3.6-flash');
      expect(res.items).toHaveLength(1);
      expect(res.items[0].sku).toBe('2904-20');
      expect(res.pallets[0].palletName).toBe('NP11');
    }

    const cfg = mock.calls[0].config!;
    expect(cfg.responseMimeType).toBe('application/json');
    expect(cfg.responseSchema).toBeDefined();
    expect(cfg.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });
    expect(cfg).not.toHaveProperty('temperature');
    expect(cfg).not.toHaveProperty('topP');
    expect(cfg).not.toHaveProperty('topK');
    expect(cfg).not.toHaveProperty('top_p');
    expect(cfg).not.toHaveProperty('top_k');
  });

  it('falls back across gemini-3.6-flash -> gemini-3.5-flash-lite -> gemini-3.8-flash on 429/503/404 and applies per-model cooldowns', async () => {
    let fakeNow = 1_000_000;
    const mock = makeMockClient(async ({ model }) => {
      if (model === 'gemini-3.6-flash') {
        const err = new Error('Quota exceeded 429') as Error & { status: number };
        err.status = 429;
        throw err;
      }
      if (model === 'gemini-3.5-flash-lite') {
        const err = new Error('Service unavailable 503') as Error & { status: number };
        err.status = 503;
        throw err;
      }
      return {
        text: JSON.stringify({
          facebookListing: 'FB copy for DeWalt Saw',
          ebayListing: 'eBay copy for DeWalt Saw',
        }),
      };
    });

    const first = await generateMarketplaceListings(
      {
        name: 'DeWalt 20V Circular Saw',
        description: 'Brushless 6-1/2 in saw',
        msrp: 179,
        resaleValue: 135,
      },
      {
        apiKey: 'test-key',
        isOnline: () => true,
        now: () => fakeNow,
        clientFactory: mock.clientFactory,
      }
    );

    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.modelUsed).toBe('gemini-3.8-flash');
      expect(first.facebookListing).toContain('DeWalt');
    }
    expect(mock.calls.map((c) => c.model)).toEqual([...GEMINI_FALLBACK_MODELS]);
    // gemini-3.8-flash MUST always receive LOW thinkingLevel
    expect(mock.calls[2].config?.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
    expect(getModelCooldownUntil('gemini-3.6-flash')).toBeGreaterThan(fakeNow);
    expect(getModelCooldownUntil('gemini-3.5-flash-lite')).toBeGreaterThan(fakeNow);

    // Second call within cooldown skips 3.6-flash and 3.5-flash-lite directly
    mock.calls.length = 0;
    fakeNow += 5_000;
    const second = await generateMarketplaceListings(
      { name: 'DeWalt 20V Circular Saw', description: '', msrp: 179, resaleValue: 135 },
      {
        apiKey: 'test-key',
        isOnline: () => true,
        now: () => fakeNow,
        clientFactory: mock.clientFactory,
      }
    );
    expect(second.ok).toBe(true);
    expect(mock.calls.map((c) => c.model)).toEqual(['gemini-3.8-flash']);
  });

  it('records 404 cooldown and falls back cleanly', async () => {
    const mock = makeMockClient(async ({ model }) => {
      if (model === 'gemini-3.6-flash') {
        const err = new Error('Model not found 404') as Error & { status: number };
        err.status = 404;
        throw err;
      }
      return {
        text: JSON.stringify({
          name: 'Ryobi 18V One+ Blower',
          sku: 'P21012',
          description: 'Cordless leaf blower',
          msrp: 99,
          resaleValue: 79,
          fleaMarketNotes: 'Tested working',
        }),
      };
    });

    const res = await analyzeProductImage(
      [{ dataUrl: 'data:image/jpeg;base64,AAAA', mimeType: 'image/jpeg' }],
      {
        apiKey: 'test-key',
        isOnline: () => true,
        clientFactory: mock.clientFactory,
      }
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.modelUsed).toBe('gemini-3.5-flash-lite');
      expect(res.item?.name).toBe('Ryobi 18V One+ Blower');
    }
    expect(getModelCooldownUntil('gemini-3.6-flash')).toBeGreaterThan(Date.now());
  });

  it('honors explicit single-model override without falling back', async () => {
    const mock = makeMockClient(async () => {
      const err = new Error('429 Too Many Requests') as Error & { status: number };
      err.status = 429;
      throw err;
    });

    const res = await analyzeManifestText('Hammer $20', {
      apiKey: 'test-key',
      model: 'gemini-3.5-flash-lite',
      isOnline: () => true,
      clientFactory: mock.clientFactory,
    });

    expect(res.ok).toBe(false);
    expect(mock.calls.map((c) => c.model)).toEqual(['gemini-3.5-flash-lite']);
  });

  it('supports tool photo group-scan with box2d and anti-false-positive gatekeeper', async () => {
    const mockGateReject = makeMockClient(async () => ({
      text: JSON.stringify({
        hasValidInventory: false,
        rejectionReason: 'Only a human hand is visible',
        items: [{ name: 'Human Hand', msrp: 0, resaleValue: 0, quantity: 1 }],
      }),
    }));

    const rejected = await analyzeProductImage([{ imageBase64: 'AAAA', mimeType: 'image/jpeg' }], {
      apiKey: 'test-key',
      isToolPhotoScan: true,
      isOnline: () => true,
      clientFactory: mockGateReject.clientFactory,
    });
    expect(rejected.ok).toBe(true);
    if (rejected.ok) {
      expect(rejected.hasValidInventory).toBe(false);
      expect(rejected.items).toHaveLength(0);
    }

    const mockGroup = makeMockClient(async () => ({
      text: JSON.stringify({
        hasValidInventory: true,
        items: [
          {
            name: 'Milwaukee M18 Impact Driver',
            sku: '2953-20',
            description: '1/4 hex impact driver',
            msrp: 149,
            resaleValue: 119,
            quantity: 1,
            sourceImageIndex: 0,
            box2d: [100, 120, 480, 460],
          },
          {
            name: 'DeWalt 20V 5Ah Battery',
            sku: 'DCB205',
            description: '20V XR lithium battery',
            msrp: 139,
            resaleValue: 95,
            quantity: 2,
            sourceImageIndex: 0,
            box2d: [500, 520, 900, 880],
          },
        ],
      }),
    }));

    const groupRes = await analyzeProductImage([{ imageBase64: 'BBBB', mimeType: 'image/jpeg' }], {
      apiKey: 'test-key',
      isToolPhotoScan: true,
      isOnline: () => true,
      clientFactory: mockGroup.clientFactory,
    });
    expect(groupRes.ok).toBe(true);
    if (groupRes.ok) {
      expect(groupRes.hasValidInventory).toBe(true);
      expect(groupRes.items).toHaveLength(2);
      expect(groupRes.items[0].box2d).toEqual([100, 120, 480, 460]);
      expect(groupRes.items[1].quantity).toBe(2);
    }
  });

  it('matches sales rows with matchSalesWithAi', async () => {
    const sales: SalesLedgerRow[] = [
      {
        id: 'row-1',
        rawDate: '2026-11-12',
        type: 'Item Sale',
        description: 'milwakee impact drv…',
        qty: 1,
        transactionAmount: 119,
        unitPrice: 119,
        ccFee: 3.5,
        consFee: 7.74,
        commFee: 0,
        netAmount: 107.76,
        isItemSale: true,
      },
    ];
    const inventory: PalletItem[] = [
      {
        id: 'item-1',
        palletId: 'pal-1',
        sku: '2953-20',
        name: 'Milwaukee M18 Fuel Impact Driver',
        description: 'Brushless impact',
        msrp: 149,
        costBasis: 45,
        resaleValue: 119,
        soldPrice: null,
        status: 'Active',
        imageUrl: '',
        driveFileId: null,
        dateAdded: '2026-11-01',
        dateUpdated: '2026-11-01',
        fleaMarketNotes: '',
        boothNumber: '713-CRA',
        auditNotes: '',
        ebayListing: '',
        facebookListing: '',
        quantity: 2,
      },
    ];

    const mock = makeMockClient(async () => ({
      text: JSON.stringify({
        matches: [
          {
            saleId: 'row-1',
            matchedItemId: 'item-1',
            confidence: 94,
            reasoning: 'Exact $119 price match and Milwaukee impact description.',
          },
        ],
      }),
    }));

    const res = await matchSalesWithAi(sales, inventory, {
      apiKey: 'test-key',
      isOnline: () => true,
      clientFactory: mock.clientFactory,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.matches).toHaveLength(1);
      expect(res.matches[0].matchedItemId).toBe('item-1');
      expect(res.matches[0].confidence).toBe(94);
    }
  });

  it('rejects empty JSON {} responses without fabricating "Identified Product" in analyzeProductImage and lookupBarcodeWithGemini', async () => {
    const emptyMock = makeMockClient(async () => ({ text: '{}' }));

    const visionRes = await analyzeProductImage(
      [{ imageBase64: 'AAAA', mimeType: 'image/jpeg' }],
      {
        apiKey: 'test-key',
        allowFallback: false,
        isOnline: () => true,
        clientFactory: emptyMock.clientFactory,
      }
    );
    expect(visionRes.ok).toBe(false);
    if (!visionRes.ok) {
      expect(visionRes.code).toBe('API_ERROR');
    }

    const barcodeRes = await lookupBarcodeWithGemini('012345678905', {
      apiKey: 'test-key',
      allowFallback: false,
      isOnline: () => true,
      clientFactory: emptyMock.clientFactory,
    });
    expect(barcodeRes.ok).toBe(false);
    if (!barcodeRes.ok) {
      expect(barcodeRes.code).toBe('API_ERROR');
    }
  });

  it('analyzeReceiptDocument parses scanned image-based settlement receipts, filters payment rows, and handles missing API keys', async () => {
    const missingKey = await analyzeReceiptDocument(
      { images: [{ base64Data: 'AAAA', mimeType: 'image/jpeg' }] },
      { apiKey: '' }
    );
    expect(missingKey.ok).toBe(false);
    if (!missingKey.ok) expect(missingKey.code).toBe('MISSING_API_KEY');

    const mock = makeMockClient(async () => ({
      text: JSON.stringify({
        isReceiptOrInvoice: true,
        supplier: 'Jimenez Mr Discount #5 LLC',
        auctionTitle: 'Reseller Pallet & Gaylord Auction',
        invoiceNumber: '186880-6301593',
        purchaseDate: '11/5/2026',
        merchandiseSubtotal: 540,
        buyersPremiumTotal: 81,
        inboundFreightTotal: 0,
        taxTotal: 43.47,
        otherFeesTotal: 0,
        settlementTotal: 664.47,
        lots: [
          {
            lotNumber: '10',
            title: '1 pallet of Mixed (Murray Ryobi lawn mower-Dewalt washer)',
            quantity: 1,
            hammerPrice: 300,
          },
          {
            lotNumber: '21',
            title: '1 pallet of Mixed (3 RYOBI, 3 Murray mowers, 1 Mr. Heater)',
            quantity: 1,
            hammerPrice: 240,
          },
          {
            lotNumber: 'Receipt',
            title: 'Global Payments',
            quantity: 1,
            hammerPrice: 664.47,
          },
        ],
      }),
    }));

    const res = await analyzeReceiptDocument(
      {
        images: [{ base64Data: 'AAAA', mimeType: 'image/jpeg' }],
        fileName: '2026-11-05_Jimenez_Lots_10_and_21.pdf',
        pageCount: 1,
      },
      {
        apiKey: 'test-key',
        isOnline: () => true,
        clientFactory: mock.clientFactory,
      }
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.isReceiptOrInvoice).toBe(true);
      expect(res.receipt?.supplier).toBe('Jimenez Mr Discount #5 LLC');
      expect(res.receipt?.purchaseDate).toBe('2026-11-05');
      expect(res.receipt?.lots).toHaveLength(2);
      expect(res.receipt?.merchandiseSubtotal).toBe(540);
      expect(res.receipt?.buyersPremiumTotal).toBe(81);
      expect(res.receipt?.taxTotal).toBe(43.47);
      expect(res.receipt?.settlementTotal).toBe(664.47);
    }

    const cfg = mock.calls[0].config!;
    expect(cfg.responseMimeType).toBe('application/json');
    expect(cfg.responseSchema).toBeDefined();
    expect(cfg).not.toHaveProperty('temperature');
  });

  it('analyzeManifestImages collapses multi-page (5+ page) scanned invoices into ONE pallet by default', async () => {
    let callIdx = 0;
    const mock = makeMockClient(async () => {
      callIdx += 1;
      return {
        text: JSON.stringify({
          items: [
            {
              name: `Milwaukee Tool Batch ${callIdx}`,
              sku: `MW-${callIdx}`,
              msrp: 199,
              resaleValue: 159,
              quantity: 1,
              palletName: `Invoice Page Group ${callIdx}`,
              palletCost: 664.47,
            },
          ],
          pallets: [
            {
              palletName: `Invoice Page Group ${callIdx}`,
              palletCost: 664.47,
              expectedItemCount: 1,
            },
          ],
        }),
      };
    });

    // 7 scanned pages -> triggers 2 Gemini image batches (6 + 1), still grouped into ONE pallet!
    const pages = Array.from({ length: 7 }, () => ({
      base64Data: 'AAAA',
      mimeType: 'image/jpeg',
    }));

    const res = await analyzeManifestImages(pages, {
      apiKey: 'test-key',
      fileName: '5page-pickup-invoice.pdf',
      groupAsSinglePallet: true,
      isOnline: () => true,
      clientFactory: mock.clientFactory,
    });

    expect(mock.calls).toHaveLength(2);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.items).toHaveLength(2);
      expect(res.pallets).toHaveLength(1);
      expect(res.pallets[0].palletCost).toBe(664.47);
      expect(res.items[0].palletName).toBe(res.pallets[0].palletName);
      expect(res.items[1].palletName).toBe(res.pallets[0].palletName);
    }
  });
});
