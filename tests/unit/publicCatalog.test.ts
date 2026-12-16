import { describe, it, expect, vi } from 'vitest';
import type { PalletItem, StoreLocation } from '../../src/types';
import {
  buildPublicCatalogPayload,
  buildPublicEmbedUrl,
  buildWordPressEmbedHtml,
  DEFAULT_LIVE_CATALOG_WEB_URL,
  loadPublicCatalogPrefs,
  parsePublishedCatalogJson,
  publishCatalogToGitHub,
  sanitizeItemForPublicCatalog,
} from '../../src/utils/publicCatalog';

const SAMPLE_STORES: StoreLocation[] = [
  {
    boothNumber: '713-CRA',
    storeName: "Trader Buck's — Crawfordsville",
    address: 'Crawfordsville, IN',
    notes: '',
    locationCode: 'CRA',
  },
  {
    boothNumber: '713-LAF',
    storeName: "Trader Buck's — Lafayette",
    address: 'Lafayette, IN',
    notes: '',
    locationCode: 'LAF',
  },
];

function makeItem(overrides: Partial<PalletItem>): PalletItem {
  return {
    id: 'item-1',
    palletId: 'pal-secret-123',
    sku: 'IHO-42',
    name: 'Milwaukee M18 Brushless Impact Driver',
    description: 'Tested working, bare tool',
    modelNumber: '2850-20',
    msrp: 149,
    resaleValue: 74.5,
    costBasis: 22.15,
    soldPrice: null,
    quantity: 2,
    status: 'Active',
    condition: 'Open Box',
    unsalvageable: false,
    boothNumber: '713-LAF',
    imageUrl: 'data:image/jpeg;base64,AAAA',
    driveFileId: 'drive-secret-999',
    fleaMarketNotes: 'Private haggle floor $55',
    auditNotes: 'Verified on shelf',
    ebayListing: '',
    facebookListing: '',
    facebookUrl: 'https://www.facebook.com/marketplace/item/123456',
    policeReportNumber: 'PR-SECRET',
    dateAdded: '2026-11-01T12:00:00.000Z',
    dateUpdated: '2026-12-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('publicCatalog', () => {
  it('strictly strips private wholesale fields and excludes non-Active or zero-qty items', () => {
    const active = sanitizeItemForPublicCatalog(makeItem({}), SAMPLE_STORES);
    expect(active).not.toBeNull();
    expect(active!.name).toBe('Milwaukee M18 Brushless Impact Driver');
    expect(active!.resaleValue).toBe(74.5);
    expect(active!.quantity).toBe(2);
    expect(active!.location).toBe('Lafayette');
    expect(active!.boothNumber).toBe('713');
    expect(active!.storeSubtitle).toContain('Lafayette');
    expect(active!.storeSubtitle).toContain('713');
    expect(active!.family).toBeTruthy();

    // Verify private wholesale fields are completely absent
    const raw = active as unknown as Record<string, unknown>;
    expect('costBasis' in raw).toBe(false);
    expect('msrp' in raw).toBe(false);
    expect('palletId' in raw).toBe(false);
    expect('sku' in raw).toBe(false);
    expect('fleaMarketNotes' in raw).toBe(false);
    expect('auditNotes' in raw).toBe(false);
    expect('soldPrice' in raw).toBe(false);
    expect('policeReportNumber' in raw).toBe(false);
    expect('driveFileId' in raw).toBe(false);

    // Non-active or zero quantity items are excluded
    expect(sanitizeItemForPublicCatalog(makeItem({ status: 'Sold' }), SAMPLE_STORES)).toBeNull();
    expect(sanitizeItemForPublicCatalog(makeItem({ status: 'Damaged' }), SAMPLE_STORES)).toBeNull();
    expect(sanitizeItemForPublicCatalog(makeItem({ status: 'Stolen' }), SAMPLE_STORES)).toBeNull();
    expect(sanitizeItemForPublicCatalog(makeItem({ quantity: 0 }), SAMPLE_STORES)).toBeNull();
  });

  it('supports hiding unassigned backstock and deduplicating thumbnail compression calls', async () => {
    const compressSpy = vi.fn(async (src: string) => `${src}-compressed`);
    const items = [
      makeItem({ id: 'a', name: 'DeWalt Drill', boothNumber: '713-CRA', quantity: 3 }),
      makeItem({ id: 'b', name: 'Echo Chainsaw', boothNumber: '', quantity: 2 }),
      makeItem({ id: 'c', name: 'Sold Item', status: 'Sold', boothNumber: '713-LAF', quantity: 1 }),
    ];

    const allActive = await buildPublicCatalogPayload(items, SAMPLE_STORES, {
      businessName: 'Alpha Assets Indiana',
      hideBackstock: false,
      compressImage: compressSpy,
    });
    expect(allActive.totalListings).toBe(2);
    expect(allActive.totalUnits).toBe(5);
    expect(allActive.businessName).toBe('Alpha Assets Indiana');
    // Both items shared identical base64 data URI -> compressed once via cache
    expect(compressSpy).toHaveBeenCalledTimes(1);

    const boothsOnly = await buildPublicCatalogPayload(items, SAMPLE_STORES, {
      businessName: 'Alpha Assets Indiana',
      hideBackstock: true,
    });
    expect(boothsOnly.totalListings).toBe(1);
    expect(boothsOnly.items[0].location).toBe('Crawfordsville');
  });

  it('builds valid WordPress iframe embed HTML and parses published catalog JSON safely', () => {
    const embedUrl = buildPublicEmbedUrl({
      baseUrl: 'https://jccottrell18-source.github.io/neon-pallets/',
      storeSlug: 'lafayette',
      hideBackstock: true,
    });
    expect(embedUrl).toBe(
      'https://jccottrell18-source.github.io/neon-pallets/?catalog=1&embed=1&store=lafayette&hidebackstock=1'
    );

    const html = buildWordPressEmbedHtml({
      baseUrl: 'https://jccottrell18-source.github.io/neon-pallets/',
      businessName: 'Alpha Assets Indiana',
    });
    expect(html).toContain('<iframe');
    expect(html).toContain('catalog=1&amp;embed=1');
    expect(html).toContain('Alpha Assets Indiana');

    const prefs = loadPublicCatalogPrefs();
    expect(prefs.liveCatalogUrl).toBe(DEFAULT_LIVE_CATALOG_WEB_URL);
    expect(prefs.liveCatalogUrl).toBe('https://alphaassetsindiana.com/tools-inventory-shop/');

    const parsed = parsePublishedCatalogJson({
      version: '1.0',
      publishedAt: '2026-12-15T12:00:00.000Z',
      businessName: 'Alpha Assets Indiana',
      items: [
        {
          id: 'x1',
          name: 'Ryobi Battery',
          resaleValue: 44.7,
          quantity: 4,
          location: 'Crawfordsville',
          imageUrl: '/api/attachments/legacy.jpg',
        },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.totalListings).toBe(1);
    expect(parsed!.totalUnits).toBe(4);
    // Legacy server-relative image URL stripped cleanly
    expect(parsed!.items[0].imageUrl).toBe('');
  });

  it('publishes catalog.json via GitHub Contents API with existing SHA lookup', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (method === 'GET') {
        return new Response(JSON.stringify({ sha: 'abc123sha' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ commit: { sha: 'deadbeef123', html_url: 'https://github.com/o/r/commit/deadbeef123' } }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const payload = await buildPublicCatalogPayload([makeItem({})], SAMPLE_STORES, {
      businessName: 'Alpha Assets Indiana',
    });
    const res = await publishCatalogToGitHub({
      token: 'ghp_test_token',
      payload,
      repo: 'jccottrell18-source/neon-pallets',
      fetchImpl: mockFetch,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].method).toBe('GET');
    expect(calls[1].method).toBe('PUT');
    const putBody = JSON.parse(calls[1].body || '{}') as { sha?: string; content?: string; branch?: string };
    expect(putBody.sha).toBe('abc123sha');
    expect(putBody.branch).toBe('main');
    expect(putBody.content).toBeTruthy();
    expect(res.commitSha).toBe('deadbeef123');
    expect(res.liveCatalogUrl).toBe('https://jccottrell18-source.github.io/neon-pallets/catalog.json');
  });
});
