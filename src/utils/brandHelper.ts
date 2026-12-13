import type { PalletItem } from '../types';

interface BrandRule {
  label: string;
  pattern: RegExp;
}

const KNOWN_BRAND_RULES: BrandRule[] = [
  { label: 'Milwaukee', pattern: /\bmilwaukee\b|\bm18\b|\bm12\b|\bhackzall\b|\bsawzall\b|\bpackout\b|\bredlithium\b/i },
  { label: 'DeWalt', pattern: /\bdewalt\b|\b20v\s*max\b|\bflexvolt\b|\bdewalt\s*atomic\b/i },
  { label: 'Ryobi', pattern: /\bryobi\b|\bone\+\b/i },
  { label: 'Ridgid', pattern: /\bridgid\b/i },
  { label: 'Makita', pattern: /\bmakita\b/i },
  { label: 'Husky', pattern: /\bhusky\b/i },
  { label: 'Bosch', pattern: /\bbosch\b/i },
  { label: 'Klein Tools', pattern: /\bklein(?:\s+tools)?\b/i },
  { label: 'Craftsman', pattern: /\bcraftsman\b/i },
  { label: 'Stanley', pattern: /\bstanley\b|\bfatmax\b/i },
  { label: 'Diablo', pattern: /\bdiablo\b/i },
  { label: 'GearWrench', pattern: /\bgear\s*wrench\b/i },
  { label: 'Kreg', pattern: /\bkreg\b/i },
  { label: 'Coast', pattern: /\bcoast\b/i },
  { label: '3M', pattern: /\b3m\b/i },
  { label: 'Scotch', pattern: /\bscotch\b/i },
  { label: 'Campbell Hausfeld', pattern: /\bcampbell\s+hausfeld\b/i },
  { label: 'Home Decorators Collection', pattern: /\bhome\s+decorators(?:\s+collection)?\b/i },
  { label: 'Hampton Bay', pattern: /\bhampton\s+bay\b/i },
  { label: 'Glacier Bay', pattern: /\bglacier\s+bay\b/i },
  { label: 'Commercial Electric', pattern: /\bcommercial\s+electric\b/i },
  { label: 'HDX', pattern: /\bhdx\b/i },
  { label: 'Anvil', pattern: /\banvil\b/i },
  { label: 'Delta', pattern: /\bdelta\b/i },
  { label: 'Kohler', pattern: /\bkohler\b/i },
  { label: 'Moen', pattern: /\bmoen\b/i },
  { label: 'Pfister', pattern: /\bpfister\b/i },
  { label: 'EGO', pattern: /\bego(?:\s+power\+?)?\b/i },
  { label: 'Echo', pattern: /\becho\b/i },
  { label: 'Toro', pattern: /\btoro\b/i },
  { label: 'Greenworks', pattern: /\bgreenworks\b/i },
  { label: 'Vigoro', pattern: /\bvigoro\b/i },
  { label: 'Behr', pattern: /\bbehr\b/i },
  { label: 'Rust-Oleum', pattern: /\brust[\s-]?oleum\b/i },
  { label: 'Hart', pattern: /\bhart\b/i },
  { label: 'Kobalt', pattern: /\bkobalt\b/i },
  { label: 'Metabo HPT', pattern: /\bmetabo(?:\s+hpt)?\b/i },
  { label: 'Skil', pattern: /\bskil(?:saw)?\b/i },
  { label: 'Black+Decker', pattern: /\bblack\s*[+&]\s*decker\b/i },
  { label: 'Irwin', pattern: /\birwin\b/i },
  { label: 'Channellock', pattern: /\bchannel\s*lock\b/i },
  { label: 'Dremel', pattern: /\bdremel\b/i },
  { label: 'Gorilla', pattern: /\bgorilla\b/i },
  { label: 'Defiant', pattern: /\bdefiant\b/i },
  { label: 'Schlage', pattern: /\bschlage\b/i },
  { label: 'Kwikset', pattern: /\bkwikset\b/i },
  { label: 'Leviton', pattern: /\bleviton\b/i },
  { label: 'Square D', pattern: /\bsquare\s*d\b/i },
  { label: 'Werner', pattern: /\bwerner\b/i },
  { label: 'Mission', pattern: /\bmission\b/i },
  { label: 'Bauer', pattern: /\bbauer\b/i },
  { label: 'Hercules', pattern: /\bhercules\b/i },
  { label: 'Pittsburgh', pattern: /\bpittsburgh\b/i },
  { label: 'Shark', pattern: /\bshark\b/i },
  { label: 'Dyson', pattern: /\bdyson\b/i },
  { label: 'Ninja', pattern: /\bninja\b/i },
  { label: 'KitchenAid', pattern: /\bkitchen\s*aid\b/i },
  { label: 'Cuisinart', pattern: /\bcuisinart\b/i },
  { label: 'Samsung', pattern: /\bsamsung\b/i },
  { label: 'Sony', pattern: /\bsony\b/i },
  { label: 'Apple', pattern: /\bapple\b|\bairpods\b|\bipad\b|\bmacbook\b/i },
  { label: 'Anker', pattern: /\banker\b/i },
  { label: 'Logitech', pattern: /\blogitech\b/i },
  { label: 'JBL', pattern: /\bjbl\b/i },
  { label: 'Bose', pattern: /\bbose\b/i },
  { label: 'Ring', pattern: /\bring\b/i },
  { label: 'Google Nest', pattern: /\bgoogle\b|\bnest\b/i },
  { label: 'Graco', pattern: /\bgraco\b/i },
  { label: 'VEVOR', pattern: /\bvevor\b/i },
  { label: 'Paslode', pattern: /\bpaslode\b/i },
  { label: 'Homelite', pattern: /\bhomelite\b/i },
  { label: 'Earthwise', pattern: /\bearthwise\b/i },
  { label: 'TowSmart', pattern: /\btow\s*smart\b/i },
  { label: 'HP', pattern: /\bhp\b/i },
  { label: 'Vector', pattern: /\bvector\b/i },
  { label: 'LCN', pattern: /\blcn\b/i },
];

export const UNBRANDED_LABEL = 'Other / Unbranded';

export function extractItemBrand(
  item: Pick<PalletItem, 'name' | 'description' | 'sku'>
): string {
  const name = (item.name || '').trim();
  const desc = (item.description || '').trim();

  for (const rule of KNOWN_BRAND_RULES) {
    if (rule.pattern.test(name)) {
      return rule.label;
    }
  }

  for (const rule of KNOWN_BRAND_RULES) {
    if (desc && rule.pattern.test(desc)) {
      return rule.label;
    }
  }

  return UNBRANDED_LABEL;
}

export function isItemDamaged(item: Pick<PalletItem, 'status' | 'condition'>): boolean {
  if (item.status === 'Damaged') return true;
  const cond = (item.condition || '').trim().toLowerCase();
  return (
    cond === 'damaged' ||
    cond === 'salvage' ||
    cond.includes('damaged') ||
    cond.includes('broken') ||
    cond.includes('defective')
  );
}
