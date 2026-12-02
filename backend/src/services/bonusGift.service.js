const Product = require('../models/product.model');
const { normalizeText } = require('../utils/normalizeText');
const { applyResolvedIdentity, PRODUCT_IDENTITY_POPULATE } = require('./productCatalog.service');

// A bonus paid in another product ("buy 6 Calcicar, get 1 New Crepe Cure",
// owner 2026-12-02): loading the gift products a page of products points at,
// and finding a gift by the name a warehouse typed (the Excel "العرض" cell,
// "6+1 نيو كريب كيور", or the product form).
//
// The rules that USE a gift (whole multiples only, suspended while the gift
// is unavailable) are in utils/bonus.js - this file only reads.

const GIFT_SELECT = 'warehouseId nameAr nameEn manufacturerAr manufacturerEn masterProductId isActive hiddenByWarehouse isAvailable';

// The gift products `products` point at (Product.bonusProductId), by id, with
// their names resolved. Only this warehouse's products count: a gift id that
// points elsewhere is simply not found, which suspends that bonus. One query
// for the whole page, none when no product has a gift.
async function loadBonusGifts(products, warehouseId, { session = null } = {}) {
  const giftIds = [
    ...new Set(
      (products ?? [])
        .map((product) => product?.bonusProductId)
        .filter(Boolean)
        .map((id) => String(id._id ?? id))
    ),
  ];
  if (giftIds.length === 0) return new Map();
  const filter = { _id: { $in: giftIds } };
  if (warehouseId) filter.warehouseId = warehouseId;
  const query = Product.find(filter).select(GIFT_SELECT).populate(PRODUCT_IDENTITY_POPULATE).lean();
  if (session) query.session(session);
  const gifts = await query;
  gifts.forEach(applyResolvedIdentity);
  return new Map(gifts.map((gift) => [String(gift._id), gift]));
}

// A gift by the name a warehouse wrote, among its own products (any state - a
// gift that is out today still names the right product; it is only handed out
// while available). Exact match on either name first, then a name that
// contains the text ("كاتاسينا" / "catasina" for "CATASINA-50 CTD TAB."), but
// only when exactly one product does - two candidates is a question for the
// warehouse, never a guess.
//
// Returns { product } or { problem: 'not_found' | 'ambiguous', candidates }.
// `products` may be passed in (the import reads the warehouse's list once for
// every row); otherwise it is read here.
async function resolveGiftByName(warehouseId, name, { products = null, session = null } = {}) {
  const key = normalizeText(name);
  if (!key) return { problem: 'not_found', candidates: [] };
  const list = products ?? (await loadGiftCandidates(warehouseId, { session }));

  const exact = list.filter((p) => p.nameKey === key || p.nameEnKey === key);
  if (exact.length === 1) return { product: exact[0] };
  if (exact.length > 1) return { problem: 'ambiguous', candidates: exact.slice(0, 5) };

  const partial = list.filter((p) => containsWords(p.nameKey, key) || containsWords(p.nameEnKey, key));
  if (partial.length === 1) return { product: partial[0] };
  if (partial.length > 1) return { problem: 'ambiguous', candidates: partial.slice(0, 5) };
  return { problem: 'not_found', candidates: [] };
}

// Whole words only: "سينا" is in "سينا سيروم" but not in "كاتاسينا".
function containsWords(haystack, needle) {
  if (!haystack) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

// This warehouse's products a gift can be: still the warehouse's (not
// recalled or switched off by the platform). Lean, names as search keys.
async function loadGiftCandidates(warehouseId, { session = null } = {}) {
  const query = Product.find({ warehouseId, isActive: true }).select('_id nameKey nameEnKey').lean();
  if (session) query.session(session);
  return query;
}

module.exports = { loadBonusGifts, resolveGiftByName, loadGiftCandidates, GIFT_SELECT };
