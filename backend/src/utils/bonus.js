const { toWesternDigits } = require('./normalizeText');

// Bonus tiers ("بونص"): buy N units, get M more free. Stored on the warehouse
// product as [{ buy, free }] (product.model.js). A bonus is NOT an Offer - no
// admin approval, no link to the offer rules.
//
// Parsing (the import's bonus column - which warehouses often head "العرض" -
// and the manual product form):
//  - one or more tiers, separated by ، , ; / | or a newline;
//  - a tier is two integers joined by + (or :), optional spaces, optional
//    words around it such as "بونص" / "bonus"; Arabic-Indic digits allowed;
//  - the SMALLER number is always the free quantity: 10+1 and 1+10 are both
//    {buy:10, free:1};
//  - 0, -, "لا يوجد" or an empty value mean "no bonus" (an empty list);
//  - anything else is invalid - the caller never saves a guess (the import
//    sends the row to review).

const NO_BONUS = new Set(['', '0', '-', 'لا يوجد', 'لايوجد', 'none', 'no']);
const TIER_SEPARATORS = /[،,;/|\n\r]+/;
// With or without the article: "بونص" / "البونص", "عرض" / "العرض".
const FILLER_WORDS = /(ال)?(بونص|هديه|هدية|عرض)|bonus|free/gi;
const TIER_PATTERN = /^(\d+)\s*[+:]\s*(\d+)$/;

function parseBonus(value, { allowGift = false } = {}) {
  if (value === undefined || value === null) return { ok: true, tiers: [], giftName: null };
  const text = toWesternDigits(String(value)).trim().toLowerCase();
  if (NO_BONUS.has(text)) return { ok: true, tiers: [], giftName: null };

  // A bonus paid in another product ("6+1 نيو كريب كيور", 2026-12-02): the
  // tiers come first and whatever follows the last one is the gift's name.
  // Only the callers that can resolve a name (the warehouse import, the
  // product form) ask for it - for everyone else trailing words stay invalid,
  // so a gift is never silently read as a bonus in the same product.
  if (allowGift) {
    const gift = splitGift(text);
    if (gift) {
      const parsed = parseBonus(gift.tiersText);
      if (!parsed.ok || parsed.tiers.length === 0) return { ok: false, tiers: [], giftName: null };
      return { ok: true, tiers: parsed.tiers, giftName: gift.giftName };
    }
  }

  const tiers = [];
  for (const part of text.split(TIER_SEPARATORS)) {
    const cleaned = part.replace(FILLER_WORDS, '').trim();
    if (!cleaned) continue;
    const match = cleaned.match(TIER_PATTERN);
    if (!match) return { ok: false, tiers: [], giftName: null };
    const a = Number(match[1]);
    const b = Number(match[2]);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1) return { ok: false, tiers: [], giftName: null };
    tiers.push({ buy: Math.max(a, b), free: Math.min(a, b) });
  }
  if (tiers.length === 0) return { ok: false, tiers: [], giftName: null };

  // One tier per `buy` threshold (the last one given wins), lowest first.
  const byBuy = new Map();
  for (const tier of tiers) byBuy.set(tier.buy, tier);
  return { ok: true, tiers: [...byBuy.values()].sort((x, y) => x.buy - y.buy), giftName: null };
}

// "بونص 6+1، 12+3 هدية نيو كريب كيور" -> { tiersText: '6+1، 12+3',
// giftName: 'نيو كريب كيور' }; giftName null when only filler words follow
// the tiers; null when it does not start with a tier at all. The name keeps its own punctuation ("سينا سيروم بخاخ / ابن سينا"):
// only the text before it is split into tiers.
const LEADING_FILLER = /^(?:(?:ال)?(?:بونص|هديه|هدية|عرض)|bonus|free|gift)\s*/;
const GIFT_EDGE_FILLER = /^(?:(?:ال)?(?:هديه|هدية|بونص)|مجانا|مجاناً|من|free|gift|bonus)\s+|\s+(?:(?:ال)?(?:هديه|هدية)|مجانا|مجاناً|free|gift)$/;
const FILLER_ONLY = /^(?:(?:ال)?(?:بونص|هديه|هدية|عرض)|مجانا|مجاناً|free|gift|bonus)$/;
const LEADING_TIER = /^(\d+)\s*[+:]\s*(\d+)(?!\s*[+:\d])/;
const BETWEEN_TIERS = /^[\s،,;/|]*/;

function splitGift(text) {
  let rest = text.replace(LEADING_FILLER, '');
  let consumed = text.length - rest.length;
  let sawTier = false;
  for (;;) {
    const separator = rest.match(BETWEEN_TIERS)[0];
    const afterSeparator = rest.slice(separator.length);
    const tier = afterSeparator.match(LEADING_TIER);
    if (!tier || (sawTier && separator.length === 0)) break;
    sawTier = true;
    rest = afterSeparator.slice(tier[0].length);
    consumed = text.length - rest.length;
  }
  if (!sawTier) return null;
  let giftName = rest.replace(/^[\s،,;|:-]+/, '').trim();
  for (let previous = null; previous !== giftName; ) {
    previous = giftName;
    giftName = giftName.replace(GIFT_EDGE_FILLER, '').trim();
  }
  // A name has letters: "+2" or "/" left over is not one.
  // Only filler words after the tiers ("6+1 مجاناً"): tiers, no gift.
  if (!giftName || FILLER_ONLY.test(giftName)) return { tiersText: text.slice(0, consumed), giftName: null };
  // A name has letters: "..." left over is not one.
  if (!/\p{L}/u.test(giftName)) return null;
  return { tiersText: text.slice(0, consumed), giftName };
}

// Validates tiers sent as structured data (the web form / an API client) -
// the same rules the text parser enforces.
function normalizeBonusTiers(input) {
  if (input === undefined) return { ok: true, tiers: undefined };
  if (input === null) return { ok: true, tiers: [] };
  if (typeof input === 'string') return parseBonus(input);
  if (!Array.isArray(input)) return { ok: false, tiers: [] };
  const tiers = [];
  for (const tier of input) {
    const buy = Number(tier?.buy);
    const free = Number(tier?.free);
    if (!Number.isInteger(buy) || !Number.isInteger(free) || buy < 1 || free < 1) return { ok: false, tiers: [] };
    tiers.push({ buy: Math.max(buy, free), free: Math.min(buy, free) });
  }
  const byBuy = new Map();
  for (const tier of tiers) byBuy.set(tier.buy, tier);
  return { ok: true, tiers: [...byBuy.values()].sort((x, y) => x.buy - y.buy) };
}

// The free quantity an order line earns, in proportion to what was ordered
// (owner's rule, 2026-10-05): the bonus is a rate, not a threshold, so 10+4
// on 5 units earns 2 - not nothing. The tier used is the highest one whose
// `buy` is <= the quantity, or the smallest tier when the quantity is below
// all of them; then quantity * free / buy, rounded to the nearest whole unit
// (halves up).
//   [10+4], qty 5           -> 2 free
//   [10+1], qty 25          -> 2.5 -> 3 free
//   [10+1, 20+3], qty 45    -> tier 20+3 -> 6.75 -> 7 free
//
// A gift in another product (`wholeMultiples`, owner's rule 2026-12-02) is
// earned per whole `buy` only: 6+1 gives nothing on 5 units, 1 on 6 or 11,
// 2 on 12. The tier is the highest one reached; below every tier, nothing.
// Integer arithmetic only, so the app (BonusTier.freeQuantity) computes the
// exact same number. Returns { freeQuantity, tier } (tier null when no bonus).
function freeQuantityFor(tiers, quantity, { wholeMultiples = false } = {}) {
  if (!Array.isArray(tiers) || tiers.length === 0 || !(quantity > 0)) return { freeQuantity: 0, tier: null };
  let best = null;
  let smallest = null;
  for (const tier of tiers) {
    if (tier.buy <= quantity && (!best || tier.buy > best.buy)) best = tier;
    if (!smallest || tier.buy < smallest.buy) smallest = tier;
  }
  if (wholeMultiples) {
    if (!best) return { freeQuantity: 0, tier: null };
    return { freeQuantity: Math.floor(quantity / best.buy) * best.free, tier: { buy: best.buy, free: best.free } };
  }
  const used = best || smallest;
  const freeQuantity = Math.floor((2 * quantity * used.free + used.buy) / (2 * used.buy));
  return { freeQuantity, tier: { buy: used.buy, free: used.free } };
}

// The bonus a product earns right now: a running bonus offer's tiers replace
// the product's own (the price stays as it is); otherwise the product's.
// Tiers only - a gift in another product is read through bonusTermsFor.
function effectiveBonuses(product, offer) {
  if (offer && offer.offerType === 'bonus' && Array.isArray(offer.bonuses) && offer.bonuses.length > 0) {
    return offer.bonuses.map((tier) => ({ buy: tier.buy, free: tier.free }));
  }
  return (product?.bonuses ?? []).map((tier) => ({ buy: tier.buy, free: tier.free }));
}

// Whether a gift product can be handed out right now: still the warehouse's,
// shown to pharmacies and not switched off (owner's rule 2026-12-02 - a gift
// that ran out or was stopped suspends the bonus; the product itself is still
// sold, at its price, with no bonus).
function isGiftAvailable(gift) {
  return Boolean(gift) && gift.isActive !== false && gift.hiddenByWarehouse !== true && gift.isAvailable !== false;
}

// The bonus in force on a product, gift included:
//   { tiers, gift }  - gift { productId, nameAr, nameEn } when the free units
//                      are another product, null when they are this one.
// A running bonus offer wins (its free units are always this product). A
// gift that is not available (giftById has no orderable entry for it) means
// no bonus at all: { tiers: [], gift: null }.
// `giftById` maps a gift product's id to its (identity-resolved) document -
// services/bonusGift.service.js loadBonusGifts.
function bonusTermsFor(product, offer, giftById) {
  if (offer && offer.offerType === 'bonus' && Array.isArray(offer.bonuses) && offer.bonuses.length > 0) {
    return { tiers: offer.bonuses.map((tier) => ({ buy: tier.buy, free: tier.free })), gift: null };
  }
  const tiers = (product?.bonuses ?? []).map((tier) => ({ buy: tier.buy, free: tier.free }));
  const giftId = product?.bonusProductId ? String(product.bonusProductId._id ?? product.bonusProductId) : null;
  if (!giftId || tiers.length === 0 || giftId === String(product._id)) return { tiers, gift: null };
  const gift = giftById?.get(giftId);
  if (!isGiftAvailable(gift)) return { tiers: [], gift: null };
  // Only a product of the same warehouse can be its gift - checked here too
  // for the callers that load gifts across warehouses (the offers tab).
  if (product.warehouseId && gift.warehouseId && String(product.warehouseId) !== String(gift.warehouseId)) {
    return { tiers: [], gift: null };
  }
  return {
    tiers,
    gift: { productId: gift._id, nameAr: gift.nameAr, nameEn: gift.nameEn ?? null },
  };
}

// The bonus as an older app build reads it: `bonuses` there always means
// free units of the same product, so a gift bonus is left out of it (the
// order still hands the gift out). New builds read `giftBonus` beside it.
function legacyBonusTiers(terms) {
  return terms.gift ? [] : terms.tiers;
}

function giftBonusPayload(terms) {
  if (!terms.gift) return null;
  return {
    productId: terms.gift.productId,
    nameAr: terms.gift.nameAr,
    nameEn: terms.gift.nameEn ?? null,
    tiers: terms.tiers.map((tier) => ({ buy: tier.buy, free: tier.free })),
  };
}

// "بونص 10+1، 20+3" - how a bonus is displayed.
function formatBonus(tiers) {
  if (!Array.isArray(tiers) || tiers.length === 0) return '';
  return tiers.map((tier) => `${tier.buy}+${tier.free}`).join('، ');
}

function sameBonus(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  if (left.length !== right.length) return false;
  const key = (tiers) => tiers.map((t) => `${Number(t.buy)}+${Number(t.free)}`).sort().join('|');
  return key(left) === key(right);
}

module.exports = {
  effectiveBonuses,
  bonusTermsFor,
  isGiftAvailable,
  legacyBonusTiers,
  giftBonusPayload,
  parseBonus,
  normalizeBonusTiers,
  freeQuantityFor,
  formatBonus,
  sameBonus,
};
