import type { PalletItem } from '../types';

export interface ProductClassification {
  family: string;
  type: string;
}

export interface ProductTypeGroup {
  type: string;
  items: PalletItem[];
  unitCount: number;
}

export interface ProductFamilyGroup {
  family: string;
  types: ProductTypeGroup[];
  items: PalletItem[];
  unitCount: number;
}

interface TaxonomyRule {
  family: string;
  type: string;
  pattern: RegExp;
  exclude?: RegExp;
}

/**
 * Ordered product family & type rules tailored to wholesale tool & liquidation inventory.
 * More specific rules appear before broader ones (e.g. Holiday Lights before Flashlights,
 * Pressure Washer Accessories before generic Hoses, Batteries/Chargers before bare tools).
 */
const TAXONOMY_RULES: TaxonomyRule[] = [
  // 1. Holiday & Seasonal
  {
    family: 'Holiday & Seasonal',
    type: 'Holiday Lights',
    pattern:
      /\b(home accents holiday|holiday time|icicle|string lights?|net lights?|pathway lights?|meteor tube|mini lights?|c9\b|snowflake.*projector|holiday.*lights?)\b/i,
  },
  {
    family: 'Holiday & Seasonal',
    type: 'Seasonal & Party Decor',
    pattern: /\b(pumpkin|velvet ribbon|holiday lane|party.*tablecover|tablecover)\b/i,
  },

  // 2. Lighting & Flashlights
  {
    family: 'Lighting & Flashlights',
    type: 'Headlamps',
    pattern: /\bheadlamp/i,
  },
  {
    family: 'Lighting & Flashlights',
    type: 'Flashlights',
    pattern: /\b(flashlights?|flash\s*lights?|xp11r|pvl-flt)\b/i,
  },
  {
    family: 'Lighting & Flashlights',
    type: 'Work & Flood Lights',
    pattern: /\b(work\s*light|flood\s*light|fan\s*light|led.*light)\b/i,
  },

  // 3. Workwear, Apparel & Safety
  {
    family: 'Workwear & Safety',
    type: 'Hats & Headwear',
    pattern: /\b(hat|beanie|cap|cooling hoodie)\b/i,
  },
  {
    family: 'Workwear & Safety',
    type: 'Shirts, Hoodies & Pants',
    pattern: /\b(workskin|shirt|pocket tee|work pants|hoodie|jacket|vest)\b/i,
  },
  {
    family: 'Workwear & Safety',
    type: 'Gloves & Safety Gear',
    pattern: /\b(work gloves?|gloves?|respirator|lanyard|safety glasses?|earbuds)\b/i,
  },

  // 4. Batteries, Chargers & Power Stations
  {
    family: 'Batteries & Power',
    type: 'Jump Starters & Inverters',
    pattern: /\b(jump\s*start\w*|power\s*stations?|inverters?|power\s*sources?|powersource)\b/i,
  },
  {
    family: 'Batteries & Power',
    type: 'Battery Chargers',
    pattern: /\b(charger|charging dock|dual-port.*charger|ev charger)\b/i,
    exclude: /\b(mower kit|drill\/driver kit|combo kit|chainsaw)\b/i,
  },
  {
    family: 'Batteries & Power',
    type: 'Batteries & Starter Kits',
    pattern:
      /\b(\d+(?:\.\d+)?\s*ah\b|lithium[- ]ion battery|lithium battery|starter kit|redlithium forge|battery\b)\b/i,
    exclude: /\b(chainsaw|trimmer|mower|drill|saw|blower|nailer|light|flashlight|vacuum|vac|speaker|earbuds)\b/i,
  },

  // 5. Outdoor Power & Lawn
  {
    family: 'Outdoor Power & Lawn',
    type: 'Chainsaws',
    pattern: /\b(chainsaw|timber wolf|cs-\d{3,4})\b/i,
  },
  {
    family: 'Outdoor Power & Lawn',
    type: 'Lawn Mowers',
    pattern: /\b(lawn\s*mower|push mower|riding mower|mower\b)\b/i,
    exclude: /\bcharger\b/i,
  },
  {
    family: 'Outdoor Power & Lawn',
    type: 'Trimmers, Edgers & Blowers',
    pattern:
      /\b(trimmer|edger|leaf blower|hedge trimmer|quik-lok|power head|speed-feed|echo pas|echo combo)\b/i,
  },
  {
    family: 'Outdoor Power & Lawn',
    type: 'Pressure Washers & Accessories',
    pattern: /\b(pressure washer|surface cleaner|foam blaster|quick connect nozzle)\b/i,
  },
  {
    family: 'Outdoor Power & Lawn',
    type: 'Augers & Tillers',
    pattern: /\b(earth auger|garden tiller|tiller)\b/i,
  },

  // 6. Paint & Sprayers
  {
    family: 'Paint & Sprayers',
    type: 'Paint Sprayers & Spray Guns',
    pattern: /\b(paint spray|paint gun|airless|hvlp|electrostatic sprayer|spray tip|graco|wagner)\b/i,
  },

  // 7. Vacuums, Air Compressors & Inflators
  {
    family: 'Vacuums & Air',
    type: 'Wet/Dry & Stick Vacuums',
    pattern: /\b(wet\/dry|shop\s*vac|stick vac|hand vacuum|vacuum|air-tip|vac.*hose|vac.*kit)\b/i,
  },
  {
    family: 'Vacuums & Air',
    type: 'Air Compressors & Inflators',
    pattern: /\b(air compressor|pancake.*compressor|inflator|deflator|liquid filled gauge)\b/i,
  },

  // 8. Power Tools
  {
    family: 'Power Tools',
    type: 'Nailers, Staplers & Fasteners',
    pattern: /\b(nailer|stapler|multi-tacker|fastener tool|finish nails?|brad nails?)\b/i,
  },
  {
    family: 'Power Tools',
    type: 'Drills & Impact Drivers',
    pattern:
      /\b(hammer drill|drill\/driver|impact driver|cordless drill|corded drill|screw gun|mortar mixer|mud and mortar)\b/i,
    exclude: /\b(bit set|drilling & driving|driving and drilling|drilling jig|hole saw)\b/i,
  },
  {
    family: 'Power Tools',
    type: 'Impact Wrenches',
    pattern: /\bimpact wrench\b/i,
  },
  {
    family: 'Power Tools',
    type: 'Saws',
    pattern: /\b(circular saw|reciprocating saw|hackzall|band saw|jig saw|tile saw|masonry saw|pull saw)\b/i,
    exclude: /\b(blade|sharpener)\b/i,
  },
  {
    family: 'Power Tools',
    type: 'Multi-Tools & Oscillating',
    pattern: /\b(multi-tool|oscillating|jobmax)\b/i,
    exclude: /\b(blade|sharpener)\b/i,
  },
  {
    family: 'Power Tools',
    type: 'Sanders, Grinders & Polishers',
    pattern: /\b(sander|angle grinder|grinder|polisher|orbital buffer)\b/i,
  },
  {
    family: 'Power Tools',
    type: 'Routers, Planers & Rotary Tools',
    pattern: /\b(router|hand planer|planer|biscuit joiner|rotary tool|heat gun|press tool|propress|drain auger)\b/i,
    exclude: /\brouter bit\b/i,
  },

  // 9. Hand Tools & Accessories
  {
    family: 'Hand Tools & Accessories',
    type: 'Sockets, Ratchets & Wrenches',
    pattern: /\b(socket|ratchet|wrench|strap wrench)\b/i,
    exclude: /\b(ratchet strap|impact wrench)\b/i,
  },
  {
    family: 'Hand Tools & Accessories',
    type: 'Tape Measures, Levels & Lasers',
    pattern: /\b(tape measure|contractor tape|level|cross line laser|laser)\b/i,
  },
  {
    family: 'Hand Tools & Accessories',
    type: 'Bits, Blades & Hole Saws',
    pattern:
      /\b(bit set|driving set|drilling & driving|driving\/drilling|hole saws?|hole cutters?|saw blades?|diamond blades?|hacksaw.*blades?|utility blades?|blade sharpener|carving and engraving)\b/i,
  },
  {
    family: 'Hand Tools & Accessories',
    type: 'Soldering & Electronics Tools',
    pattern: /\b(soldering|weller)\b/i,
  },
  {
    family: 'Hand Tools & Accessories',
    type: 'Knives, Pliers & Hand Tools',
    pattern:
      /\b(utility kni(?:fe|ves)|bolt cutters?|pliers|pry bars?|clamp tools?|tool kits?|tool sets?|pocket-hole jig|drilling jig|door lock installation|carrying case|ratchet straps?)\b/i,
  },

  // 10. Locks, Hardware & Home Improvement
  {
    family: 'Locks & Home Hardware',
    type: 'Door Locks & Deadbolts',
    pattern: /\b(deadbolt|handleset|entry lock|door knob|door lever|kwikset|schlage)\b/i,
  },
  {
    family: 'Locks & Home Hardware',
    type: 'Plumbing & Hoses',
    pattern: /\b(drinking water hose|shower head|backflow|grab bar)\b/i,
  },
  {
    family: 'Locks & Home Hardware',
    type: 'Electrical, Cords & Timers',
    pattern: /\b(extension cord|surge protector|stake timer|trailer.*connector)\b/i,
  },
  {
    family: 'Locks & Home Hardware',
    type: 'Hardware, Storage & Automotive',
    pattern:
      /\b(cabinet.*pull|shelf bracket|shelving|swivel caster|mailbox|security safe|winch|obd2|furniture leg)\b/i,
  },

  // 11. Heaters & Climate
  {
    family: 'Heaters & Climate',
    type: 'Heaters & Fans',
    pattern: /\b(heater|portable fan|blower fan)\b/i,
  },

  // 12. General & Electronics
  {
    family: 'General & Electronics',
    type: 'Audio, Printers & Tech',
    pattern: /\b(bluetooth speaker|speaker|printer)\b/i,
  },
];

/**
 * Classifies an inventory item into a consistent Product Family & Product Type
 * using its name, description, and SKU.
 */
export function classifyInventoryItem(
  item: Pick<PalletItem, 'name' | 'description' | 'sku' | 'modelNumber'>
): ProductClassification {
  const nameText = `${item.name || ''} ${item.modelNumber || ''} ${item.sku || ''}`;
  const fullText = `${nameText} ${item.description || ''}`;
  // Pass 1: prioritize item name/model/SKU so product descriptions mentioning accessories don't misclassify
  for (const rule of TAXONOMY_RULES) {
    if (rule.pattern.test(nameText) && (!rule.exclude || !rule.exclude.test(nameText))) {
      return { family: rule.family, type: rule.type };
    }
  }
  // Pass 2: fall back to full description when name alone is generic
  for (const rule of TAXONOMY_RULES) {
    if (rule.pattern.test(fullText) && (!rule.exclude || !rule.exclude.test(nameText))) {
      return { family: rule.family, type: rule.type };
    }
  }
  return { family: 'General & Electronics', type: 'General Merchandise' };
}

/**
 * Rich multi-field search matcher for Master Register & Bulk Edit:
 * matches all space-separated search terms across name, description, SKU, model #,
 * pallet name, product family, and product type.
 */
export function matchesInventorySearch(
  item: Pick<PalletItem, 'name' | 'description' | 'sku' | 'modelNumber' | 'palletId' | 'boothNumber'>,
  query: string,
  palletName?: string
): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;

  const classification = classifyInventoryItem(item);
  const haystack = [
    item.name || '',
    item.description || '',
    item.sku || '',
    item.modelNumber || '',
    palletName || '',
    item.boothNumber || '',
    classification.family,
    classification.type,
  ]
    .join(' ')
    .toLowerCase();

  // Support multi-word AND queries (e.g. "husky flashlight" or "18v drill")
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return tokens.every((tok) => haystack.includes(tok));
}

/**
 * Groups items into sorted Product Families and nested Product Types,
 * with items sorted alphabetically inside each type.
 */
export function groupInventoryByFamilyAndType(items: PalletItem[]): ProductFamilyGroup[] {
  const familyMap = new Map<string, Map<string, PalletItem[]>>();

  for (const item of items) {
    const { family, type } = classifyInventoryItem(item);
    let typeMap = familyMap.get(family);
    if (!typeMap) {
      typeMap = new Map<string, PalletItem[]>();
      familyMap.set(family, typeMap);
    }
    const list = typeMap.get(type) || [];
    list.push(item);
    typeMap.set(type, list);
  }

  const familyOrder = [
    'Power Tools',
    'Batteries & Power',
    'Outdoor Power & Lawn',
    'Lighting & Flashlights',
    'Vacuums & Air',
    'Hand Tools & Accessories',
    'Paint & Sprayers',
    'Locks & Home Hardware',
    'Workwear & Safety',
    'Heaters & Climate',
    'Holiday & Seasonal',
    'General & Electronics',
  ];

  const groups: ProductFamilyGroup[] = [];
  for (const [family, typeMap] of familyMap.entries()) {
    const types: ProductTypeGroup[] = [];
    const familyItems: PalletItem[] = [];
    let familyUnits = 0;

    for (const [type, list] of typeMap.entries()) {
      const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
      const unitCount = sorted.reduce((sum, it) => sum + Math.max(1, Number(it.quantity) || 1), 0);
      types.push({ type, items: sorted, unitCount });
      familyItems.push(...sorted);
      familyUnits += unitCount;
    }

    types.sort((a, b) => b.items.length - a.items.length || a.type.localeCompare(b.type));
    groups.push({ family, types, items: familyItems, unitCount: familyUnits });
  }

  groups.sort((a, b) => {
    const ia = familyOrder.indexOf(a.family);
    const ib = familyOrder.indexOf(b.family);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.family.localeCompare(b.family);
  });

  return groups;
}

/**
 * Adds a subset of matching IDs to the current selection without losing other selected IDs.
 */
export function selectMatchingIds(currentSelectedIds: string[], matchingIds: string[]): string[] {
  const set = new Set(currentSelectedIds);
  for (const id of matchingIds) {
    set.add(id);
  }
  return Array.from(set);
}

/**
 * Removes ONLY the specified matching IDs from the current selection while preserving all other selected IDs.
 * Example: Select All -> search "flashlight" -> Deselect Matching -> only flashlights are unchecked.
 */
export function deselectMatchingIds(currentSelectedIds: string[], matchingIds: string[]): string[] {
  if (matchingIds.length === 0) return currentSelectedIds;
  const removeSet = new Set(matchingIds);
  return currentSelectedIds.filter((id) => !removeSet.has(id));
}
