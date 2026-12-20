import { describe, expect, it } from 'vitest';
import {
  applyPriceChangeTimestamp,
  areSiblingItems,
  cleanAndDeduplicateItems,
  ensureSoldDate,
  getBaseSku,
  getDaysSincePriceActivity,
  getItemRootId,
  isItemStale,
  normalizeItemCategory,
  rawNormalizeBoothForKey,
  type PalletItem,
} from '../../src/types';

function makeItem(overrides: Partial<PalletItem> = {}): PalletItem {
  return {
    id: 'item-1',
    rootId: 'item-1',
    palletId: 'pal-1',
    sku: '2953-20',
    name: 'Milwaukee Impact Driver',
    description: '',
    msrp: 199,
    costBasis: 50,
    resaleValue: 100,
    soldPrice: null,
    status: 'Active',
    imageUrl: '',
    driveFileId: null,
    dateAdded: '2026-08-01T00:00:00.000Z',
    dateUpdated: '2026-08-01T00:00:00.000Z',
    fleaMarketNotes: '',
    auditNotes: '',
    ebayListing: '',
    facebookListing: '',
    quantity: 1,
    ...overrides,
  };
}

describe('types & booth-aware deduplication', () => {
  it('strips status suffixes cleanly in getBaseSku and getItemRootId', () => {
    expect(getBaseSku('2953-20-SOLD')).toBe('2953-20');
    expect(getBaseSku('PVL-FLT-0021-DAMAGED')).toBe('PVL-FLT-0021');
    expect(getBaseSku('MA-001-STOLEN-2')).toBe('MA-001');
    expect(getItemRootId('item-abc-sold-12')).toBe('item-abc');
    expect(getItemRootId('item-abc-lost-rem-1')).toBe('item-abc');
  });

  it('rawNormalizeBoothForKey strips only prefixes without collapsing 713 into 713-CRA', () => {
    expect(rawNormalizeBoothForKey('Booth #713')).toBe('713');
    expect(rawNormalizeBoothForKey('713-CRA')).toBe('713-cra');
    expect(rawNormalizeBoothForKey('Vendor #713-LAF')).toBe('713-laf');
    expect(rawNormalizeBoothForKey('Unassigned Backstock')).toBe('');
  });

  it('cleanAndDeduplicateItems preserves partial booth transfers across 713, 713-CRA, and 713-LAF without collapsing', () => {
    const splitItems: PalletItem[] = [
      makeItem({ id: 'it-1', rootId: 'it-1', boothNumber: '713', quantity: 5 }),
      makeItem({ id: 'it-1-cra', rootId: 'it-1', boothNumber: '713-CRA', quantity: 2 }),
      makeItem({ id: 'it-1-laf', rootId: 'it-1', boothNumber: '713-LAF', quantity: 3 }),
      makeItem({ id: 'it-1-unassigned', rootId: 'it-1', boothNumber: '', quantity: 1 }),
    ];

    const result = cleanAndDeduplicateItems(splitItems);
    expect(result).toHaveLength(4);
    expect(result.find((i) => i.id === 'it-1')?.boothNumber).toBe('713');
    expect(result.find((i) => i.id === 'it-1-cra')?.boothNumber).toBe('713-CRA');
    expect(result.find((i) => i.id === 'it-1-laf')?.boothNumber).toBe('713-LAF');
    expect(result.find((i) => i.id === 'it-1-unassigned')?.boothNumber).toBe('');
  });

  it('merges true duplicate split rows sharing exact palletId + rootId + status + boothNumber', () => {
    const dupes: PalletItem[] = [
      makeItem({ id: 'it-1', rootId: 'it-1', boothNumber: 'Booth #713-LAF', quantity: 2 }),
      makeItem({ id: 'it-1-act-1', rootId: 'it-1', boothNumber: '713-laf', quantity: 3 }),
    ];

    const result = cleanAndDeduplicateItems(dupes);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('it-1');
    expect(result[0].quantity).toBe(5);
  });

  it('ensureSoldDate populates dateSold on Sold items and normalizes Lost/Installed', () => {
    const sold = ensureSoldDate(
      makeItem({ status: 'Sold', soldPrice: 95, dateSold: undefined }),
      '2026-11-15T12:00:00.000Z'
    );
    expect(sold.dateSold).toBe('2026-11-15T12:00:00.000Z');

    const installed = normalizeItemCategory(makeItem({ status: 'Installed', soldPrice: 80 }));
    expect(installed.status).toBe('Sold');
    expect(installed.dateSold).toBeTruthy();

    const lostDamaged = normalizeItemCategory(
      makeItem({ status: 'Lost', auditNotes: 'Cracked screen damaged in transit' })
    );
    expect(lostDamaged.status).toBe('Damaged');
    expect(lostDamaged.sku).toBe('2953-20-DAMAGED');
  });

  it('identifies sibling items by rootId or base SKU', () => {
    const a = makeItem({ id: 'x-1', rootId: 'x-1' });
    const b = makeItem({ id: 'x-1-sold', rootId: 'x-1', status: 'Sold', sku: '2953-20-SOLD' });
    expect(areSiblingItems(a, b)).toBe(true);
  });

  it('resets the Stale 30d+ clock when asking price changes, but not on non-price edits', () => {
    const nowMs = Date.parse('2026-12-19T12:00:00.000Z');
    const oldAdded = '2026-11-01T12:00:00.000Z'; // 48 days ago
    const recentMarkdown = '2026-12-15T12:00:00.000Z'; // 4 days ago

    // Old item never updated -> Stale (48 days)
    const untouchedOld = makeItem({
      dateAdded: oldAdded,
      dateUpdated: oldAdded,
      resaleValue: 100,
    });
    expect(getDaysSincePriceActivity(untouchedOld, nowMs)).toBe(48);
    expect(isItemStale(untouchedOld, 30, nowMs)).toBe(true);

    // Legacy item already marked down 4 days ago (before priceUpdatedAt existed) -> NOT stale
    const legacyMarkedDown = makeItem({
      dateAdded: oldAdded,
      dateUpdated: recentMarkdown,
      resaleValue: 65,
    });
    expect(getDaysSincePriceActivity(legacyMarkedDown, nowMs)).toBe(4);
    expect(isItemStale(legacyMarkedDown, 30, nowMs)).toBe(false);

    // Non-price edit (e.g. booth transfer) on an untouched 48-day item keeps its stale clock at Nov 1
    const boothMoved = applyPriceChangeTimestamp(
      untouchedOld,
      { ...untouchedOld, boothNumber: '713-LAF', dateUpdated: recentMarkdown },
      recentMarkdown
    );
    expect(boothMoved.priceUpdatedAt).toBe(oldAdded);
    expect(isItemStale(boothMoved, 30, nowMs)).toBe(true);

    // Price change on the same item stamps priceUpdatedAt to Dec 15 and clears Stale status
    const repriced = applyPriceChangeTimestamp(
      boothMoved,
      { ...boothMoved, resaleValue: 75, dateUpdated: recentMarkdown },
      recentMarkdown
    );
    expect(repriced.priceUpdatedAt).toBe(recentMarkdown);
    expect(getDaysSincePriceActivity(repriced, nowMs)).toBe(4);
    expect(isItemStale(repriced, 30, nowMs)).toBe(false);

    // Non-Active items are never stale
    expect(isItemStale({ ...untouchedOld, status: 'Sold' }, 30, nowMs)).toBe(false);
  });
});
