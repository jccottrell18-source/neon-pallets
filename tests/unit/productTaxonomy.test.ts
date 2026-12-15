import { describe, it, expect } from 'vitest';
import type { PalletItem } from '../../src/types';
import {
  classifyInventoryItem,
  deselectMatchingIds,
  groupInventoryByFamilyAndType,
  matchesInventorySearch,
  selectMatchingIds,
} from '../../src/utils/productTaxonomy';

function makeItem(overrides: Partial<PalletItem>): PalletItem {
  return {
    id: overrides.id || 'item-1',
    palletId: overrides.palletId || 'pallet-1',
    sku: overrides.sku || 'SKU-1',
    name: overrides.name || 'Sample Tool',
    description: overrides.description || '',
    quantity: overrides.quantity ?? 1,
    msrp: overrides.msrp ?? 100,
    resaleValue: overrides.resaleValue ?? 50,
    costBasis: overrides.costBasis ?? 20,
    soldPrice: null,
    status: overrides.status || 'Active',
    condition: 'New',
    imageUrl: overrides.imageUrl || '',
    driveFileId: null,
    fleaMarketNotes: '',
    auditNotes: '',
    ebayListing: '',
    facebookListing: '',
    dateAdded: '2026-11-01T12:00:00.000Z',
    dateUpdated: '2026-11-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('productTaxonomy', () => {
  it('classifies wholesale tools, flashlights, holiday lights, batteries, and saws accurately', () => {
    expect(
      classifyInventoryItem(makeItem({ name: 'Husky 1800 Lumen Dual Power Focusing Flashlight' }))
    ).toEqual({ family: 'Lighting & Flashlights', type: 'Flashlights' });

    expect(
      classifyInventoryItem(makeItem({ name: 'DEFIANT 300 LUMENS LED FLASHLIGHTS (3-PACK)' }))
    ).toEqual({ family: 'Lighting & Flashlights', type: 'Flashlights' });

    expect(
      classifyInventoryItem(makeItem({ name: 'Home Accents Holiday 100 Warm White Mini LED Lights' }))
    ).toEqual({ family: 'Holiday & Seasonal', type: 'Holiday Lights' });

    expect(
      classifyInventoryItem(
        makeItem({
          name: 'Ryobi 13 Amp 7-1/4 in. Circular Saw',
          description: 'Includes 24T carbide circular saw blade',
        })
      )
    ).toEqual({ family: 'Power Tools', type: 'Saws' });

    expect(
      classifyInventoryItem(makeItem({ name: 'Echo Timber Wolf CS-590 Chainsaw' }))
    ).toEqual({ family: 'Outdoor Power & Lawn', type: 'Chainsaws' });

    expect(
      classifyInventoryItem(makeItem({ name: 'DeWalt 1400 Peak Amp Jump Starter' }))
    ).toEqual({ family: 'Batteries & Power', type: 'Jump Starters & Inverters' });

    expect(
      classifyInventoryItem(makeItem({ name: 'Ryobi 40V 4Ah Lithium Battery' }))
    ).toEqual({ family: 'Batteries & Power', type: 'Batteries & Starter Kits' });
  });

  it('matches multi-word queries across name, description, SKU, pallet name, family, and type', () => {
    const item = makeItem({
      name: 'Husky Dual Power Unit',
      description: '1800 lumen waterproof rechargeable camping flashlight',
      sku: 'PVL-FLT-0021',
    });

    expect(matchesInventorySearch(item, 'flashlight')).toBe(true);
    expect(matchesInventorySearch(item, 'waterproof camping')).toBe(true);
    expect(matchesInventorySearch(item, 'lighting husky')).toBe(true);
    expect(matchesInventorySearch(item, 'jimenez flashlight', 'Jimenez Lot 10')).toBe(true);
    expect(matchesInventorySearch(item, 'chainsaw')).toBe(false);
  });

  it('groups inventory cleanly by product family and nested type with unit totals', () => {
    const items = [
      makeItem({ id: 'f1', name: 'Husky 1800 Lumen Flashlight', quantity: 7 }),
      makeItem({ id: 'f2', name: 'COAST 1000 Lumen Headlamp', quantity: 3 }),
      makeItem({ id: 'd1', name: 'DeWalt 20V Hammer Drill', quantity: 2 }),
      makeItem({ id: 'c1', name: 'Echo CS-590 Chainsaw', quantity: 1 }),
    ];

    const groups = groupInventoryByFamilyAndType(items);
    const lighting = groups.find((g) => g.family === 'Lighting & Flashlights');
    expect(lighting).toBeDefined();
    expect(lighting?.unitCount).toBe(10);
    expect(lighting?.types.map((t) => t.type)).toEqual(['Flashlights', 'Headlamps']);

    const powerTools = groups.find((g) => g.family === 'Power Tools');
    expect(powerTools?.items.map((i) => i.id)).toEqual(['d1']);

    const outdoor = groups.find((g) => g.family === 'Outdoor Power & Lawn');
    expect(outdoor?.types[0].type).toBe('Chainsaws');
  });

  it('supports Select All -> Search Flashlights -> Deselect Matching while keeping all other items selected', () => {
    const allIds = ['drill-1', 'saw-1', 'flash-1', 'flash-2', 'hat-1'];
    const flashlightMatches = ['flash-1', 'flash-2'];

    const afterDeselect = deselectMatchingIds(allIds, flashlightMatches);
    expect(afterDeselect).toEqual(['drill-1', 'saw-1', 'hat-1']);

    const afterReAddOne = selectMatchingIds(afterDeselect, ['flash-1']);
    expect(afterReAddOne).toEqual(['drill-1', 'saw-1', 'hat-1', 'flash-1']);
  });
});
