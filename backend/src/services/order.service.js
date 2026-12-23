const mongoose = require('mongoose');
const { ApiError } = require('../utils/ApiError');
const Product = require('../models/product.model');
const Offer = require('../models/offer.model');
const { offerMapFor } = require('./offer.service');
const { freeQuantityFor, sameBonus, bonusTermsFor, legacyBonusTiers, giftBonusPayload } = require('../utils/bonus');
const { loadBonusGifts } = require('./bonusGift.service');
const Order = require('../models/order.model');
const OrderItem = require('../models/orderItem.model');
const Warehouse = require('../models/warehouse.model');
const collectionContracts = require('./collectionContract.service');
const RepAssignment = require('../models/repAssignment.model');
const Rep = require('../models/rep.model');
const { feniqRateFor, splitRepCommission } = require('../utils/repCommission');
const { loyaltyDiscountFor } = require('../utils/loyalty');
const { effectiveLoyaltyTiers, effectiveMonthlyLoyalty } = require('./warehouseSubscription.service');
const pharmacyCredit = require('./pharmacyCredit.service');
const Counter = require('../models/counter.model');
const Return = require('../models/return.model');
const Review = require('../models/review.model');
const Complaint = require('../models/complaint.model');
const { isWarehouseAvailable } = require('./warehouse.service');
const {
  RETURN_WINDOW_MS,
  findDeliveredAt,
  hoursRemainingFor,
} = require('./return.service');
const {
  getRate,
  captureFxSnapshot,
  assertRateUsedIsCurrent,
} = require('./exchangeRate.service');
const { runInTransaction } = require('../utils/transaction');
const { requestFingerprint } = require('../utils/idempotency');
const { deleteImageByUrl } = require('./upload.service');
const { applyResolvedIdentity } = require('./productCatalog.service');
const {
  getDiscountMapForWarehouse,
  discountPercentageFor,
  stackedDiscountSyp,
  computeProductPrice,
} = require('./manufacturerDiscount.service');
const {
  unitPriceSyp,
  packageTotalUsd,
  packageGroupTotalSyp,
  isSypPricedPackage,
  isSypPriced,
  priceCurrencyFields,
} = require('../utils/productPrice');
// discountCode.service never requires this file back either.
const discountCodes = require('./discountCode.service');
const { codeDiscountSyp } = discountCodes;
// advertisement.service depends on warehouse/productCatalog only - it never
// requires this file back, so there is no cycle here.
const { loadActiveAdvertisementOrThrow, isAdvertisementAvailable } = require('./advertisement.service');
const { emitToWarehouse, EVENTS } = require('../realtime');
const notificationService = require('./notification.service');
const { paymentOptions, maxInstallmentsOf } = require('../utils/paymentTerms');
const Pharmacy = require('../models/pharmacy.model');
const User = require('../models/user.model');
const { FEATURES } = require('../config/features');

// Section 15: the SYP stacking lives with its USD twin now
// (manufacturerDiscount.service.js stackedDiscountSyp / computeFinalPrice), so the
// catalog's shown lira price and the order's charged one come from one function.

// Section 6.7/7: the five tracked stages, in order - 'cancelled' is
// deliberately excluded, since it's a special status shown outside the
// progress bar, never as one of its steps.
const CANCELLABLE_STATUSES = ['pending', 'confirmed', 'preparing'];

function mergeDuplicateItems(items) {
  const merged = new Map();
  for (const item of items) {
    const existing = merged.get(item.productId);
    if (existing) {
      existing.quantity += item.quantity;
    } else {
      merged.set(item.productId, {
        productId: item.productId,
        quantity: item.quantity,
        // Two lines for the same product came from the same catalog card and
        // therefore carry the same displayed price, so the first one's is
        // kept rather than summed. `?? null` covers a caller that sends no
        // price at all (an older app build, or approveReturn's internal
        // items) - that line just skips the price check below.
        displayedUnitPriceUsd: item.displayedUnitPriceUsd ?? null,
        // A lira-priced product's lira price as the cart showed it (fixed
        // lira prices) - deliberately not part of the idempotency fingerprint
        // below, whose format must not change.
        displayedUnitPriceSyp: item.displayedUnitPriceSyp ?? null,
        // Same reasoning: both lines showed the same bonus.
        displayedBonuses: item.displayedBonuses ?? null,
        // The gift bonus the cart showed (2026-12-02): undefined from an
        // older app build (not checked), null when it showed none.
        displayedGiftBonus: item.displayedGiftBonus,
      });
    }
  }
  return Array.from(merged.values());
}

// The bonus fields of an order line (OrderItem.freeQuantity / bonusApplied /
// bonusTiers / gift) for `quantity` units under `tiers` - also used when a
// warehouse edit changes a line's quantity (warehouseOrder.service.js), with
// the terms frozen on the line.
//
// `gift` ({ productId, nameAr, nameEn }) is the other product the free units
// are paid in (2026-12-02): earned per whole `buy` only, counted on
// `gift.quantity`, and `freeQuantity` stays 0 - that field only ever counts
// this line's own product. Without a gift, exactly the old behaviour.
function bonusSnapshotFor(tiers, quantity, gift = null) {
  const bonusTiers = (tiers ?? []).map((tier) => ({ buy: tier.buy, free: tier.free }));
  if (gift && bonusTiers.length > 0) {
    const { freeQuantity, tier } = freeQuantityFor(bonusTiers, quantity, { wholeMultiples: true });
    return {
      freeQuantity: 0,
      bonusApplied: tier,
      bonusTiers,
      gift: { productId: gift.productId, nameAr: gift.nameAr, nameEn: gift.nameEn ?? null, quantity: freeQuantity },
    };
  }
  const { freeQuantity, tier } = freeQuantityFor(bonusTiers, quantity);
  return { freeQuantity, bonusApplied: tier, bonusTiers, gift: null };
}

// The gift bonus the cart showed ({ productId, tiers } or null) against the
// one in force (giftBonusPayload).
function sameGiftBonus(displayed, current) {
  if (!displayed || !current) return !displayed && !current;
  return String(displayed.productId) === String(current.productId) && sameBonus(displayed.tiers, current.tiers);
}

function bonusSnapshotForTerms(terms, quantity) {
  return bonusSnapshotFor(terms.tiers, quantity, terms.gift);
}

async function nextOrderNumber(session = null) {
  const counter = await Counter.findOneAndUpdate(
    { _id: 'order_number' },
    { $inc: { seq: 1 } },
    { upsert: true, new: true, session }
  );
  return counter.seq;
}

// Money-Flow V2. The one place an order's money is rolled up, shared by
// createOrder and warehouseOrder.service.js's pending-edit reprice so the two
// can never drift.
//
// What changed from V1, and why:
//
//  1. The platform discount is taken on what the pharmacy would OTHERWISE pay
//     - the subtotal after any advertisement package discount - not on the raw
//     catalog subtotal. V1 computed 4% of the catalog sum even when the
//     pharmacy was buying a package for far less, so a warehouse advertising a
//     $40 package collected $36.65 of it: a 8.4% cut off its own advertised
//     price rather than the intended ~5%. Now the package price is the base,
//     and units ordered beyond the advertised quantity are simply part of that
//     base at their normal price, discounted normally.
//
//     For an order with no advertisement this is arithmetically identical to
//     V1 (advertisementDiscountAmount is 0, so the base IS the subtotal).
//
//  2. Commission is taken on finalPrice - the revenue actually realised -
//     rather than on the pre-discount subtotal. V1 charged the warehouse
//     commission on money it had discounted away.
//
// The two together give the warehouse a predictable cut off its advertised
// price: discountRate + commissionRate x (1 - discountRate), i.e. 4.96% at the
// default 4% + 1%.
//
// Discount codes (discountCode.service.js) come off LAST, after every other
// discount - offer and manufacturer (already in the line prices), the package
// discount and the platform discount. `discountCodeTerms` is the code's frozen
// { type, value, fundedBy }, or null:
//
//   preCode     = subtotal - package discount - platform discount
//   code        = min(preCode, round(preCode x %))  or  min(preCode, fixed)
//   finalPrice  = preCode - code                     (what the pharmacy owes)
//
// Who pays for the code decides what the warehouse earns. A warehouse's own
// code is its own discount, like the platform discount above: it earns
// finalPrice and pays commission on that. An ADMIN code is paid by the
// platform, which compensates the warehouse for the whole of it - the
// warehouse earns exactly what it would have with no code, and pays exactly
// the same commission (owner's decision: commission follows what the
// warehouse actually earns).
function rollUpOrderMoney({
  subtotalSyp,
  advertisementDiscountSypAmount = 0,
  discountRate = 0,
  commissionRate = 0,
  // The rep's commission rate on this order (utils/repCommission.js): Feniq's
  // quarter of it is added to the platform commission, and the four-way split
  // comes back as `repCommission`. `warehouseShareToRep`: the warehouse gives
  // the rep its own quarter.
  repCommissionRate = 0,
  warehouseShareToRep = false,
  // The warehouse's loyalty tiers (utils/loyalty.js) - [] when it has none.
  loyaltyTiers = [],
  // The pharmacy's credit at this warehouse that this order may take
  // (pharmacyCredit.service.js) - 0 for none.
  creditAvailableSyp = 0,
  discountCodeTerms = null,
}) {
  // What the pharmacy owes before the platform's own discount comes off.
  const discountBaseSyp = subtotalSyp - advertisementDiscountSypAmount;
  const discountAmount = Math.round((discountBaseSyp * discountRate) / 100);
  const afterPlatformSyp = discountBaseSyp - discountAmount;
  // The warehouse's loyalty discount by the order's size, then the pharmacy's
  // credit - both paid by the warehouse, both before anything is commissioned.
  const { discountSyp: loyaltyDiscountAmount, tier: loyaltyTier } = loyaltyDiscountFor(afterPlatformSyp, loyaltyTiers);
  const afterLoyaltySyp = afterPlatformSyp - loyaltyDiscountAmount;
  const creditUsedSyp = Math.max(0, Math.min(Math.round(Number(creditAvailableSyp) || 0), afterLoyaltySyp));
  const preCodeSyp = afterLoyaltySyp - creditUsedSyp;
  const discountCodeSyp = codeDiscountSyp(discountCodeTerms, preCodeSyp);
  const finalPrice = preCodeSyp - discountCodeSyp;
  const platformCompensationSyp = discountCodeTerms?.fundedBy === 'platform' ? discountCodeSyp : 0;
  // What the warehouse earns on the order: the pharmacy's payment plus
  // whatever the platform owes it for an admin code. Every commission is taken
  // on this - what is left after every discount.
  const warehouseRevenueSyp = finalPrice + platformCompensationSyp;
  const commissionAmount = Math.round(
    (warehouseRevenueSyp * (commissionRate + feniqRateFor(repCommissionRate))) / 100
  );
  const split = splitRepCommission(warehouseRevenueSyp, repCommissionRate, { warehouseShareToRep });

  return {
    // Frozen on the order; null when no rep commission applies.
    repCommission:
      split.totalAmount > 0 || split.rate > 0
        ? {
            rate: split.rate,
            repAmount: split.repAmount,
            feniqAmount: split.feniqAmount,
            pharmacyAmount: split.pharmacyAmount,
            savingAmount: split.savingAmount,
            warehouseShareToRep: split.warehouseShareToRep,
          }
        : null,
    discountAmount,
    advertisementDiscountAmount: advertisementDiscountSypAmount,
    loyaltyDiscountAmount,
    loyaltyTier,
    creditUsedSyp,
    preCodeSyp,
    discountCodeSyp,
    platformCompensationSyp,
    finalPrice,
    commissionAmount,
    // What the warehouse actually receives once the platform takes its cut.
    // Not stored on the order - derived wherever it is shown, and summed by
    // the settlement report.
    warehouseNetSyp: warehouseRevenueSyp - commissionAmount,
  };
}

// Section 7/8: the availability check runs against isAvailable as it stands
// right now at submission - not whatever was shown when the pharmacist added
// the item to their cart, since it can drift in the meantime. Every failure
// is collected (not just the first) so the pharmacist can fix the whole cart
// in one pass instead of resubmitting repeatedly.
// TODO(re-enable-stock): also compared requested quantity against
// stockQuantity here (INSUFFICIENT_STOCK) - see the TODO on product.model.js.
//
// No multi-document transaction here: the dev/local MongoDB is a standalone
// instance (Mongoose transactions require a replica set, which Railway/Atlas
// provide in production but a bare `mongod` does not). All validation runs
// before the order number is issued or anything is written, which keeps the
// inconsistency window to "counter incremented but the writes below fail" -
// a crash-only edge case, not a normal-path risk.
// Money-Flow V2 removed the `isReplacement` path. Approving a return now
// CREDITS the pharmacy's ledger account (warehouseReturn.service.js) instead
// of spinning up a zero-priced replacement order through here, so every order
// this function creates is a real, billable order.
// A package is bought as a UNIT: the pharmacy pays `totalPriceUsd` per copy,
// and the products inside it are along for the ride. The order still carries
// one OrderItem per package product (the warehouse picks and delivers real
// products, returns are raised against real products, and the invoice lists
// them), each billed at its catalog price - so the package's saving is the gap
// between those catalog lines and the package total.
//
// `packageLinesSyp` is Σ(line price x units ordered) for the group's own
// lines; `packageTotalSyp` is the package price for all its copies, from the
// group's frozen snapshot (utils/productPrice.js's packageGroupTotalSyp),
// never from the live Advertisement or the live rate. That is what makes a
// `copies` edit months later land on exactly the price the pharmacy agreed to.
function advertisementDiscountSyp(packageLinesSyp, packageTotalSyp) {
  // Clamped at 0: a package total at or above the catalog sum is allowed
  // (warehouseAdvertisement.service.js deliberately doesn't forbid it - it just
  // means "no saving"), but it must never become a surcharge.
  return Math.max(0, packageLinesSyp - packageTotalSyp);
}

// `copies` is the one number the client gets to choose about a package, so it
// is held to the same rule as a cart quantity: a whole number, at least one.
function validateCopies(value) {
  const copies = value === undefined || value === null ? 1 : value;
  if (!Number.isInteger(copies) || copies < 1) {
    throw ApiError.badRequest('Invalid package quantity.', undefined, 'INVALID_PACKAGE_COPIES');
  }
  return copies;
}

// Accepts both shapes the API takes:
//   packages: [{ advertisementId, copies }]   - current clients
//   advertisementId: '...'                    - builds before packages existed
// and folds the legacy single id into a one-copy package, so an old app keeps
// working against the new storage with no special case anywhere below.
//
// Two entries naming the same advertisement are merged into one group with the
// copies added up - the same rule mergeDuplicateItems applies to products, and
// what keeps "one line per package" true on the order as well as in the cart.
function normalizePackageRequests({ packages, advertisementId }) {
  const raw = Array.isArray(packages) ? [...packages] : [];
  if (advertisementId) raw.push({ advertisementId, copies: 1 });

  const byAdvertisementId = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry.advertisementId !== 'string') {
      throw ApiError.badRequest('Invalid advertisement.', undefined, 'INVALID_ADVERTISEMENT');
    }
    const copies = validateCopies(entry.copies);
    const existing = byAdvertisementId.get(entry.advertisementId);
    byAdvertisementId.set(entry.advertisementId, (existing ?? 0) + copies);
  }
  return [...byAdvertisementId].map(([id, copies]) => ({
    advertisementId: id,
    copies,
    // A pre-packages client also sends the package's products as ordinary cart
    // lines, because that is how the old cart worked. The package now supplies
    // those lines itself, so the duplicates have to come back out of `items` -
    // see deductLegacyPackageItems. A current client sends `packages` and no
    // such duplicates, and nothing is deducted.
    fromLegacyField: id === advertisementId,
  }));
}

// Removes what a legacy client double-sent: for each package, its advertised
// quantity of each product comes off that product's loose line. Anything the
// pharmacist ordered ON TOP of the package survives as a loose line and is
// priced normally, which is exactly what the old code did with the units
// beyond the advertised quantity.
function deductLegacyPackageItems(rawItems, advertisements) {
  const owed = new Map();
  for (const { advertisement, copies, fromLegacyField } of advertisements) {
    if (!fromLegacyField) continue;
    for (const item of advertisement.items) {
      const key = item.productId.toString();
      owed.set(key, (owed.get(key) ?? 0) + item.quantity * copies);
    }
  }
  if (owed.size === 0) return rawItems;

  const kept = [];
  for (const item of rawItems) {
    const remaining = owed.get(item.productId) ?? 0;
    if (remaining <= 0) {
      kept.push(item);
      continue;
    }
    const covered = Math.min(remaining, item.quantity);
    owed.set(item.productId, remaining - covered);
    if (item.quantity > covered) kept.push({ ...item, quantity: item.quantity - covered });
  }
  return kept;
}

function compareStrings(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

// What an idempotency key stands for: a hash of everything in the request that
// decides which order gets placed. Two requests with the same fingerprint are
// the same order; anything else under the same key is a different order.
//
// Normalized before hashing, so a request that means the same thing hashes the
// same: duplicate product lines are merged and packages folded exactly the way
// createOrder itself does (mergeDuplicateItems / normalizePackageRequests),
// both lists are sorted, and notes are trimmed. The displayed price is kept to
// the cent - the PRICE_CHANGED check below already treats anything finer as
// JSON noise.
//
// Left out on purpose: the key itself, the pharmacy (the unique index already
// scopes a key to one pharmacy), and every price the server computes.
//
// The "order-v1:" prefix versions the format: changing what goes in here must
// change the prefix too, or orders stored under the old format would start
// refusing their own retries.
function computeOrderFingerprint({ warehouseId, items, packageRequests, notes, discountCode = null, paymentTerms = null }) {
  const lines = mergeDuplicateItems(Array.isArray(items) ? items : [])
    .map((item) => [
      String(item.productId),
      item.quantity,
      item.displayedUnitPriceUsd === null ? null : Math.round(item.displayedUnitPriceUsd * 100),
    ])
    .sort((a, b) => compareStrings(a[0], b[0]));
  const packageLines = packageRequests
    .map((request) => [String(request.advertisementId), request.copies, request.fromLegacyField])
    .sort((a, b) => compareStrings(a[0], b[0]));
  const trimmedNotes = typeof notes === 'string' && notes.trim() ? notes.trim() : null;

  // Moved onto the shared requestFingerprint helper
  // (backend/src/utils/idempotency.js), which hashes the exact same
  // `${scope}:${JSON.stringify(payload)}` shape this used to build by hand -
  // verified byte-for-byte identical for every stored fingerprint before this
  // changed (see backend/test/order.fingerprintMigration.test.js). Every
  // Order written under the old inline version still replays correctly: the
  // scope stays 'order-v1', and payment.service.js's fingerprints already use
  // this same helper.
  const payload = {
    warehouseId: String(warehouseId),
    items: lines,
    packages: packageLines,
    notes: trimmedNotes,
  };
  // A discount code changes the order, so it is part of what a key stands
  // for - but only when there is one. An order without a code hashes exactly
  // as it did before codes existed, which is why the 'order-v1' prefix did not
  // have to move. Normalized the way the code is looked up (trimmed, upper
  // case), so "abc234" and "ABC234 " are the same request.
  const normalizedCode = typeof discountCode === 'string' && discountCode.trim()
    ? discountCode.trim().toUpperCase()
    : null;
  if (normalizedCode) payload.discountCode = normalizedCode;
  // Asking for credit changes the order too, and is added the same way: a cash
  // order hashes exactly as it did before the choice existed.
  if (paymentTerms?.method === 'credit') payload.credit = paymentTerms.installments;
  return requestFingerprint('order-v1', payload);
}

// `existing` is the order a key already produced. The same request again is a
// retry and gets that order back. A different request under the same key -
// the cart was edited after an attempt whose response never arrived - is
// refused: handing back the old order would have the client clear a cart the
// pharmacist changed, as if the changes had been ordered.
//
// An order placed before fingerprints existed has none to compare against and
// replays on its key alone, as it always did.
function replayOrRejectIdempotentOrder(existing, fingerprint) {
  if (existing.idempotencyFingerprint && existing.idempotencyFingerprint !== fingerprint) {
    // orderId/orderNumber are safe to return: the lookup that found this order
    // is scoped to the caller's own pharmacy.
    throw new ApiError(
      409,
      'This order request was already submitted with different contents. Your cart changed after the first attempt; submit again to place it as a new order.',
      { orderId: String(existing._id), orderNumber: existing.orderNumber },
      'IDEMPOTENCY_KEY_REUSED'
    );
  }
  // $locals is Mongoose's per-document scratch space - it is never persisted
  // and never serialized, so this marks the response as a replay for the
  // controller without adding a field to the schema.
  existing.$locals.idempotentReplay = true;
  return existing;
}

// The packages a request names, loaded and checked. `lenient` is the cart
// preview's mode: a package that could not be ordered is simply left out of the
// quote (checkout will refuse it with the proper error) instead of refusing
// the preview itself.
async function loadRequestedPackages(packageRequests, warehouseId, { lenient = false } = {}) {
  const advertisements = [];
  const unavailableAdvertisementIds = [];
  for (const request of packageRequests) {
    // Throws ADVERTISEMENT_UNAVAILABLE unless it is approved AND inside its
    // date window right now - the same single gate the cart-prefill endpoint
    // used, so what the pharmacist saw and what checkout accepts agree.
    let advertisement;
    try {
      advertisement = await loadActiveAdvertisementOrThrow(request.advertisementId);
    } catch (err) {
      if (lenient) continue;
      throw err;
    }
    if (String(advertisement.warehouseId) !== String(warehouseId)) {
      if (lenient) continue;
      throw ApiError.badRequest(
        'This advertisement belongs to a different warehouse.',
        undefined,
        'ADVERTISEMENT_WAREHOUSE_MISMATCH'
      );
    }
    // Paused by its warehouse or an admin since it went into the cart. It is
    // still approved and in date, so this gets its own explicit code rather
    // than the catch-all ADVERTISEMENT_UNAVAILABLE above.
    if (!isAdvertisementAvailable(advertisement)) {
      unavailableAdvertisementIds.push(String(advertisement._id));
      continue;
    }
    advertisements.push({
      advertisement,
      copies: request.copies,
      fromLegacyField: request.fromLegacyField,
    });
  }
  return { advertisements, unavailableAdvertisementIds };
}

// Section 14 Part 2: resolved here (read-only - these docs are never saved,
// only their values get snapshotted into OrderItem) so the order's own
// productNameAr/productNameEn are correct whether the product is
// catalog-linked or legacy.
async function loadOrderProducts(productIds, warehouseId) {
  // A product its warehouse hid can't be ordered: it reads as gone.
  const products = await Product.find({
    _id: { $in: [...new Set(productIds)] },
    warehouseId,
    ...Product.VISIBLE_TO_PHARMACIES,
  }).populate('masterProductId');
  products.forEach(applyResolvedIdentity);
  return new Map(products.map((p) => [p._id.toString(), p]));
}

// The live offers and the warehouse's manufacturer discounts the lines are
// priced with.
async function loadPricingContext(warehouseId, productIds, now) {
  const [offers, manufacturerDiscountByName] = await Promise.all([
    Offer.find({
      warehouseId,
      status: 'approved',
      startDate: { $lte: now },
      // A permanent offer has no endDate (isPermanent true, endDate null) and
      // stays live from its start date on.
      $or: [{ isPermanent: true }, { endDate: { $gte: now } }],
      productId: { $in: productIds },
    }),
    getDiscountMapForWarehouse(warehouseId),
  ]);
  // The one deterministic "offer for this product" (offer.service.js) - never
  // last-one-wins over an unsorted query.
  const offerByProductId = offerMapFor(offers);
  return { offerByProductId, manufacturerDiscountByName };
}

// The pricing half of an order, shared by createOrder and the cart's discount
// code preview (quoteOrder) so the preview can never quote a different total
// from the one the order is then charged. Pure: everything it reads was loaded
// by the caller. Returns the OrderItem data, the package groups and the
// subtotals; the order-level roll-up (rollUpOrderMoney) is the caller's.
function priceOrderLines({
  merged,
  advertisements,
  productById,
  offerByProductId,
  manufacturerDiscountByName,
  usdToSyp,
  // The gift products the lines' bonuses point at (bonusGift.service.js
  // loadBonusGifts). A gift missing from it suspends that bonus.
  giftById = new Map(),
}) {
  let totalPrice = 0;
  // Accumulated natively in USD rather than back-converted from the SYP
  // figures below (same reasoning as savingsUsd) - this is the number the
  // warehouse's order-size limits are checked against, and it matches the
  // cart's own subtotal exactly, so the app's gate and this one agree.
  let subtotalUsd = 0;
  const orderItemsData = merged.map((item) => {
    const product = productById.get(item.productId);
    const offer = offerByProductId.get(item.productId);
    // manufacturerAr here is already resolved (Section 14 Part 2's
    // applyResolvedIdentity, above) whether this product is catalog-linked
    // or legacy, so this lookup works either way.
    const manufacturerDiscountPercentage = discountPercentageFor(manufacturerDiscountByName, product);

    // product.price is USD - converted to SYP here, at order time, using
    // today's rate (see comment above). One shared function for the unit and
    // final prices in both currencies (manufacturerDiscount.service.js's
    // computeFinalPrice) - the very one the catalog's shown lira price comes
    // from, so what the pharmacist saw is what this charges.
    //
    // A lira-priced product is charged its own lira figure, whatever the rate
    // (utils/productPrice.js) - computeProductPrice starts from it.
    const linePrice = computeProductPrice({
      product,
      offerDiscountPercentage: offer?.discountPercentage,
      manufacturerDiscountPercentage,
      usdToSyp,
    });
    const unitPrice = linePrice.unitSyp;

    // Section 4/15: the product-level offer and the warehouse's
    // manufacturer discount (if any) both apply here, stacked - the
    // platform discount/commission below applies afterward, to the order
    // total.
    //
    // Every line here is a LOOSE line. A product also sold inside a package
    // gets its own separate line below and does not affect this one, so
    // buying a package no longer costs the pharmacy the product's own offer
    // on the units it bought outside that package.
    const discountPrice = linePrice.finalSyp;
    totalPrice += discountPrice * item.quantity;

    // Section 15: computed independently in USD, straight from the
    // catalog's native currency, rather than back-converted from the SYP
    // figures above - avoids compounding two separate roundings. Only the
    // amount is stored, deliberately not the percentage or which
    // manufacturer it came from (project owner's decision).
    const discountedPriceUsd = linePrice.finalUsd;
    const savingsUsd = Math.max(
      0,
      Math.round((linePrice.priceUsd - discountedPriceUsd) * item.quantity * 100) / 100
    );
    subtotalUsd += discountedPriceUsd * item.quantity;

    return {
      productId: product._id,
      productNameAr: product.nameAr,
      productNameEn: product.nameEn,
      manufacturerAr: product.manufacturerAr,
      manufacturerEn: product.manufacturerEn,
      quantity: item.quantity,
      unitPrice,
      discountPrice,
      savingsUsd,
      // Money-Flow V2: the same saving frozen in SYP, so the pharmacy's
      // "money saved" figure stops moving with the exchange rate. Derived
      // from the two SYP line prices that were actually charged rather than
      // converted from savingsUsd, so it agrees with the invoice exactly.
      // 0 for a replacement line.
      savingsSyp: Math.max(0, (unitPrice - discountPrice) * item.quantity),
      // A loose line belongs to no package and is freely editable.
      packageGroupId: null,
      // Phase 8: the free units this quantity earns under the product's bonus
      // (on top of - never taken off - the discounts above), and the terms,
      // frozen. `quantity` stays the charged quantity. A bonus paid in
      // another product freezes that product too (2026-12-02).
      ...bonusSnapshotForTerms(bonusTermsFor(product, offer, giftById), item.quantity),
    };
  });

  // Section: package groups. Each package becomes one group carrying its
  // frozen terms, plus one OrderItem per product in it at `quantity x copies`
  // units. The lines are billed at the plain catalog price and deliberately
  // SKIP the offer/manufacturer stacking - the package total IS the discount
  // for them, so stacking a percentage on top would discount them twice.
  //
  // The group's saving is booked once, at order level, into
  // advertisementDiscountAmount - never per line - so the invoice's savings
  // footer can't count it twice.
  const packageGroups = [];
  let advertisementDiscountAmount = 0;
  for (const { advertisement, copies } of advertisements) {
    const groupId = new mongoose.Types.ObjectId();
    const snapshotItems = advertisement.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    }));

    let groupLinesSyp = 0;
    for (const item of advertisement.items) {
      const product = productById.get(item.productId.toString());
      const unitPrice = unitPriceSyp(product, usdToSyp);
      const units = item.quantity * copies;
      groupLinesSyp += unitPrice * units;
      totalPrice += unitPrice * units;

      orderItemsData.push({
        productId: product._id,
        productNameAr: product.nameAr,
        productNameEn: product.nameEn,
        manufacturerAr: product.manufacturerAr,
        manufacturerEn: product.manufacturerEn,
        quantity: units,
        unitPrice,
        // Billed at the catalog price; the saving lives on the group.
        discountPrice: unitPrice,
        savingsUsd: 0,
        savingsSyp: 0,
        // What locks this line: the edit path refuses to touch it.
        packageGroupId: groupId,
      });
    }

    // The whole point of the snapshot: the terms the pharmacy agreed to,
    // copied out of the live Advertisement here and never read from it again.
    //
    // A lira-priced package (utils/productPrice.js) freezes its lira price,
    // and its USD price is that figure at this order's rate.
    const perCopyUsd = packageTotalUsd(advertisement, usdToSyp);
    const snapshot = {
      titleAr: advertisement.titleAr,
      titleEn: advertisement.titleEn,
      totalPriceUsd: perCopyUsd,
      totalPriceSyp: isSypPricedPackage(advertisement) ? advertisement.totalPriceSyp : null,
      items: snapshotItems,
      usdToSyp,
    };
    packageGroups.push({
      _id: groupId,
      advertisementId: advertisement._id,
      advertisementSnapshot: snapshot,
      copies,
      totalPriceUsd: Math.round(perCopyUsd * copies * 100) / 100,
    });

    advertisementDiscountAmount += advertisementDiscountSyp(groupLinesSyp, packageGroupTotalSyp(snapshot, copies));
    // The pharmacy pays the package price for these lines, so that - not the
    // catalog sum - is what the order-size limits below compare, and what the
    // cart shows for the same package. The two gates agree by construction.
    subtotalUsd += perCopyUsd * copies;
  }

  return { orderItemsData, packageGroups, totalPrice, advertisementDiscountAmount, subtotalUsd };
}

async function createOrder({
  userId,
  pharmacyId,
  warehouseId,
  items,
  notes,
  advertisementId = null,
  packages = null,
  idempotencyKey = null,
  // The exchange rate the client converted the displayed total with, when it
  // sent one. Never part of the idempotency fingerprint: it does not change
  // which order this is, and a retry after the rate moved must still replay
  // the order it already placed rather than be refused as a different one.
  rateUsed = null,
  // The discount code the pharmacist applied, as typed, and the revision the
  // cart previewed it at (POST /discount-codes/preview). With a revision, a
  // code that stopped working - or whose amount changed - since the preview
  // is DISCOUNT_CODE_CHANGED, like RATE_CHANGED for the rate. The code is part
  // of the idempotency fingerprint (it changes the order); the revision is not.
  discountCode = null,
  discountCodeRevision = null,
  // { method: 'cash' | 'credit', installments } from the cart, already parsed
  // (utils/paymentTerms.js), or null from an app that does not offer it. Credit
  // is only a request here: the warehouse answers it (paymentTerms.service.js).
  paymentTerms = null,
}) {
  // Money-Flow V2 idempotency. A retried submission (flaky network, a
  // double-tap on "Place order") must not become a second order the pharmacy
  // is later billed for. Checked here before any work, and enforced for real
  // by the unique partial index on (pharmacyId, idempotencyKey) inside the
  // transaction below - this read only makes the common case cheap.
  //
  // The packages are normalized first because the fingerprint covers them.
  const packageRequests = normalizePackageRequests({ packages, advertisementId });
  const idempotencyFingerprint = idempotencyKey
    ? computeOrderFingerprint({ warehouseId, items, packageRequests, notes, discountCode, paymentTerms })
    : null;
  if (idempotencyKey) {
    const existing = await Order.findOne({ pharmacyId, idempotencyKey });
    if (existing) return replayOrRejectIdempotentOrder(existing, idempotencyFingerprint);
  }

  // Existing idempotent results above stay readable even after ordering closes.
  // This must run before credits, counters, stock or any other write.
  await require('./launch.service').assertOrderingOpen();

  // Defense in depth: order.controller.js's validateItems already rejects an
  // empty/invalid cart before this is ever called from the API, and a
  // return's own items are validated non-empty at creation time (the other
  // caller, approveReturn in warehouseReturn.service.js) - but this is the
  // one choke point every order write passes through, so it re-checks rather
  // than trusting every future caller to remember to.
  //
  // A cart holding nothing but packages has no loose items at all and is a
  // perfectly good order - the package's own products become lines below.
  const plainItems = Array.isArray(items) ? items : [];
  if (plainItems.length === 0 && packageRequests.length === 0) {
    throw ApiError.badRequest('Your cart is empty.', undefined, 'CART_EMPTY');
  }
  const invalidItem = plainItems.find(
    (item) => !Number.isInteger(item.quantity) || item.quantity <= 0
  );
  if (invalidItem) {
    throw ApiError.badRequest('Invalid quantity in cart.', undefined, 'INVALID_QUANTITY');
  }

  const available = await isWarehouseAvailable(warehouseId);
  if (!available) {
    throw ApiError.notFound('Warehouse not found.', 'WAREHOUSE_NOT_FOUND');
  }

  const warehouse = await Warehouse.findById(warehouseId);
  if (paymentTerms?.method === 'credit' && warehouse.allowsCredit !== true) {
    throw require('./paymentTerms.service').creditNotAllowed();
  }
  if (paymentTerms?.method === 'credit' && paymentTerms.installments > maxInstallmentsOf(warehouse)) {
    throw require('./paymentTerms.service').tooManyInstallments(maxInstallmentsOf(warehouse));
  }
  const collectionContract = await collectionContracts.selectedForWarehouse(warehouse);
  const collectionPharmacy = collectionContract ? await Pharmacy.findById(pharmacyId).select('areaType').lean() : null;

  // The rep who covers this pharmacy for this warehouse right now, frozen on
  // the order (order.model.js's repId) so the rep's numbers - and later their
  // commission - follow the order even if the pharmacy is reassigned.
  const repAssignment = await RepAssignment.findOne({ warehouseId, pharmacyId, active: true })
    .select('repId')
    .lean();
  // Their commission rate, frozen on the order with the rep (see repCommission
  // in order.model.js): Feniq's share of an order is a quarter of it.
  const rep = repAssignment
    ? await Rep.findById(repAssignment.repId).select('commissionRate warehouseShareToRep').lean()
    : null;
  const repCommissionRate = rep?.commissionRate ?? 0;
  const loyaltyTiers = await effectiveLoyaltyTiers(warehouse);
  const monthlyLoyalty = await effectiveMonthlyLoyalty(warehouse);
  // The pharmacy's credit here, taken off this order automatically. Read now
  // and taken for real inside the transaction (a conditional decrement - see
  // pharmacyCredit.service.js), so a concurrent order can never overdraw it.
  await pharmacyCredit.ensureAccount(pharmacyId, warehouseId);
  const creditAvailableSyp = await pharmacyCredit.balanceFor(pharmacyId, warehouseId);

  // Section: packages. The client names a package by id and says how many
  // copies it wants - nothing else. Every product in it, every price and the
  // package total are read here, server-side, so a tampered request can't buy
  // at its own numbers.
  //
  // Loaded BEFORE the items are merged, because a legacy client's cart holds
  // duplicates of the package's own products that have to come off first.
  // Collected rather than thrown on the first one, so a cart holding two
  // paused packages learns about both in a single round trip.
  const { advertisements, unavailableAdvertisementIds } = await loadRequestedPackages(
    packageRequests,
    warehouseId
  );

  // Refused before any product is read or anything is priced. The ids travel
  // in `details` so the app can flag exactly those cart lines and offer to
  // remove them - the same "server sends ids, the client already knows the
  // names" contract STOCK_CHECK_FAILED follows.
  if (unavailableAdvertisementIds.length > 0) {
    throw ApiError.badRequest(
      'This package is no longer available.',
      { advertisementIds: unavailableAdvertisementIds },
      'PACKAGE_UNAVAILABLE'
    );
  }

  const merged = deductLegacyPackageItems(mergeDuplicateItems(plainItems), advertisements);
  const productIds = merged.map((item) => item.productId);

  const packageProductIds = advertisements.flatMap(({ advertisement }) =>
    advertisement.items.map((item) => item.productId.toString())
  );

  const productById = await loadOrderProducts([...productIds, ...packageProductIds], warehouseId);

  // Each problem is a structured { code, productId, ...params } rather than a
  // pre-rendered sentence - the Flutter client already knows every cart
  // item's localized name (it's the one that put them there), so it only
  // needs the code + numeric params to render its own Arabic/English
  // message. `fallbackText` below is only for the English `message` field
  // (logs, and any client that hasn't adopted the code-based translation yet).
  const problems = [];
  const fallbackText = [];
  for (const item of merged) {
    const product = productById.get(item.productId);
    if (!product) {
      problems.push({ code: 'PRODUCT_NOT_FOUND', productId: item.productId });
      fallbackText.push('One of the requested products is no longer available from this warehouse.');
      continue;
    }
    if (!product.isAvailable) {
      problems.push({ code: 'PRODUCT_UNAVAILABLE', productId: item.productId });
      fallbackText.push(`${product.nameEn} is currently unavailable.`);
    }
  }

  if (problems.length > 0) {
    throw ApiError.badRequest(fallbackText.join(' '), { problems }, 'STOCK_CHECK_FAILED');
  }

  // Every advertised product must still be one of this warehouse's own live
  // products. `productById` was built from
  // { _id: {$in}, warehouseId, isActive: true }, so membership plus
  // isAvailable is the whole check - no extra query. A package is
  // all-or-nothing: one missing product and the whole thing is refused,
  // rather than quietly shipping a partial package at the package price.
  for (const { advertisement } of advertisements) {
    for (const item of advertisement.items) {
      const product = productById.get(item.productId.toString());
      if (!product || !product.isAvailable) {
        throw ApiError.badRequest(
          'A product in this advertisement is no longer available.',
          undefined,
          'ADVERTISEMENT_PRODUCT_UNAVAILABLE'
        );
      }
    }
  }

  // Section: USD-first catalog pricing - product.price is USD, but orders/
  // invoices stay SYP (locked in at purchase time, same as any real
  // invoice). The live rate is fetched once here and applied to every line
  // below, rather than per-item, so a single order is never priced against
  // two different rates. No rate at all (API never configured, no admin
  // manual entry) means there's nothing to charge in SYP - fail clearly
  // rather than order at a made-up rate.
  //
  // `rateUsed` is the rate the app converted with to show the pharmacist a
  // total in lira. The order is priced in USD either way, so a stale rate
  // never changes what is ordered - but it does change the figure they
  // agreed to, and the PRICE_CHANGED check below compares USD prices, so it
  // catches none of that. The same assertion the web panel uses does:
  // 409 RATE_CHANGED with { rateUsed, currentUsdToSyp }, and the app asks
  // for a fresh confirmation at the new rate.
  //
  // `required: false` on purpose, unlike the panel: an installed app build
  // that predates this field must keep ordering (it cannot be reloaded the
  // way a browser tab can), and approveReturn builds its order server-side
  // with no rate of its own. Both simply aren't checked. The assertion hands
  // back the very rate row getRate() would have, so a checked order reads the
  // rate once, not twice.
  const rate = (await assertRateUsedIsCurrent(rateUsed, { required: false })) ?? (await getRate());
  if (!rate) {
    throw ApiError.badRequest(
      'Exchange rate is not available yet - orders cannot be priced.',
      undefined,
      'EXCHANGE_RATE_UNAVAILABLE'
    );
  }
  const usdToSyp = rate.usdToSyp;
  // Frozen onto the order below. Captured ONCE for the whole order, so a
  // single order is never priced against two different rates, and never
  // re-derived afterwards.
  const fx = await captureFxSnapshot();

  const now = new Date();
  const { offerByProductId, manufacturerDiscountByName } = await loadPricingContext(
    warehouseId,
    productIds,
    now
  );

  // Section 7/8 (price half of the same guarantee the availability check
  // above gives): the cart snapshots a unit price when an item is added and
  // nothing refreshes it, so a warehouse editing a price in the meantime used
  // to mean the pharmacist saw one number and was billed another, with no
  // signal at all. Every line that told us what it was showing is compared
  // against what it would actually be charged, and the whole order is
  // rejected if any of them moved - same shape as STOCK_CHECK_FAILED, so the
  // client renders it through the same per-item path.
  //
  // Deliberately NOT a repricing: the server's number still wins, this only
  // decides whether to charge silently or ask first. Resubmitting with the
  // refreshed price is what confirms it.
  //
  // Only loose lines are checked. A package's own lines never are: the client
  // never quoted a per-unit price for them (it showed one package price, and
  // the package is named by id), so there is nothing to compare against.
  // Lines that sent no price at all (an older app build, or approveReturn's
  // internally-built items) skip it too.
  //
  // assertRateUsedIsCurrent above already threw RATE_CHANGED before we ever
  // get here, so today the two never surface together - a considered choice,
  // not an oversight: merging them into one combined dialog was evaluated and
  // rejected. The cost (restructuring this function so both checks run and
  // report before either throws, then teaching every client - Flutter and
  // web - to render a combined confirmation) outweighs the benefit (avoiding
  // a second round trip in the rare case both happen to have moved at once,
  // with no financial risk either way: the server price always wins
  // regardless of which dialog the pharmacist sees first), and a partial fix
  // would not even cover every path (approveReturn's server-built orders
  // carry no rateUsed to check against). Revisit only if the two really do
  // start colliding often enough in practice to justify it.
  const priceProblems = [];
  const priceFallbackText = [];
  for (const item of merged) {
    if (item.displayedUnitPriceUsd === null && item.displayedUnitPriceSyp === null) continue;

    const product = productById.get(item.productId);
    const offer = offerByProductId.get(item.productId);
    const manufacturerDiscountPercentage =
      discountPercentageFor(manufacturerDiscountByName, product);
    // At the rate this order is priced at: a lira-priced product's USD
    // figure is its lira price at that rate (utils/productPrice.js), the same
    // figure the catalog sent the app at that rate.
    const current = computeProductPrice({
      product,
      offerDiscountPercentage: offer?.discountPercentage,
      manufacturerDiscountPercentage,
      usdToSyp,
    });
    const currentPriceUsd = current.finalUsd;

    // A lira-priced product whose cart sent the lira figure it showed is
    // compared in lira, exactly: its USD figure can hide a one-lira change
    // (329 and 330 are both $2.06 at 159.875), and it moves with the rate
    // although the lira price did not. Everything else compares USD to half a
    // cent - both sides are already rounded to two decimals by
    // computeDiscountedPriceUsd, so anything below that is float noise from
    // the JSON round-trip rather than a real price change.
    const comparedInLira = isSypPriced(product) && item.displayedUnitPriceSyp !== null;
    const moved = comparedInLira
      ? current.finalSyp !== Math.round(item.displayedUnitPriceSyp)
      : item.displayedUnitPriceUsd !== null && Math.abs(currentPriceUsd - item.displayedUnitPriceUsd) > 0.005;
    if (moved) {
      priceProblems.push({
        code: 'PRICE_CHANGED',
        productId: item.productId,
        displayedPriceUsd: item.displayedUnitPriceUsd,
        displayedPriceSyp: item.displayedUnitPriceSyp,
        currentPriceUsd,
        // Additive (catalog overhaul Phase 7): the lira price this order would
        // charge, from the same function, at the rate it is priced at - so the
        // app shows the repriced line exactly.
        currentPriceSyp: current.finalSyp,
        priceRate: usdToSyp,
        // The undiscounted unit price, for the struck-through figure.
        priceUsd: current.priceUsd,
        // The currency the price was entered in, and the lira figure of a
        // lira-priced product (null otherwise) - so the app can keep showing
        // that figure exactly however the rate moves.
        ...priceCurrencyFields(product),
        offerDiscountPercentage: offer?.discountPercentage ?? null,
        manufacturerDiscountPercentage: manufacturerDiscountPercentage ?? null,
      });
      priceFallbackText.push(
        comparedInLira
          ? `${product.nameEn} is now ${current.finalSyp} SYP (was ${item.displayedUnitPriceSyp} SYP).`
          : `${product.nameEn} is now $${currentPriceUsd} (was $${item.displayedUnitPriceUsd}).`
      );
    }
  }

  if (priceProblems.length > 0) {
    throw ApiError.badRequest(
      priceFallbackText.join(' '),
      { problems: priceProblems },
      'PRICE_CHANGED'
    );
  }

  // Catalog overhaul Phase 8: the bonus half of the same guarantee. A line
  // that says which bonus tiers the cart was showing is refused if the
  // product's bonus has changed since (BONUS_CHANGED, the current tiers
  // returned) - the pharmacist confirms the new terms, exactly as for a price.
  // A line that sent none (an older app build, approveReturn) skips it.
  //
  // A gift bonus (2026-12-02) is compared on its own field: `bonuses` keeps
  // meaning "free units of this product" for older app builds, which never
  // showed a gift (legacyBonusTiers) and so are never refused over one - their
  // order still gets it. A newer build sends displayedGiftBonus (null when it
  // showed none) and is refused when the gift, its product or its tiers moved,
  // including when the gift ran out and the bonus is suspended.
  const giftById = await loadBonusGifts([...productById.values()], warehouseId);
  const bonusProblems = [];
  for (const item of merged) {
    const checksTiers = item.displayedBonuses !== null && item.displayedBonuses !== undefined;
    const checksGift = item.displayedGiftBonus !== undefined;
    if (!checksTiers && !checksGift) continue;
    const product = productById.get(item.productId);
    // A running bonus offer's tiers are the ones in force (bonusTermsFor).
    const terms = bonusTermsFor(product, offerByProductId.get(item.productId), giftById);
    const currentBonuses = legacyBonusTiers(terms);
    const currentGiftBonus = giftBonusPayload(terms);
    const tiersMoved = checksTiers && !sameBonus(item.displayedBonuses, currentBonuses);
    const giftMoved = checksGift && !sameGiftBonus(item.displayedGiftBonus, currentGiftBonus);
    if (tiersMoved || giftMoved) {
      bonusProblems.push({ code: 'BONUS_CHANGED', productId: item.productId, currentBonuses, currentGiftBonus });
    }
  }
  if (bonusProblems.length > 0) {
    throw ApiError.badRequest(
      'The bonus on some products has changed.',
      { problems: bonusProblems },
      'BONUS_CHANGED'
    );
  }

  // The discount code, checked after the rate, price and bonus refusals: each
  // of those sends the pharmacist back to confirm the cart, and the code is
  // judged on the cart they finally confirm. Read here, then CLAIMED inside
  // the transaction below with a conditional write - this read alone could
  // not stop two concurrent orders from both taking the last use.
  const codeDoc = discountCode
    ? await discountCodes.assertUsableForOrder({
        code: discountCode,
        pharmacyId,
        warehouseId,
        now,
        expectedRevision: discountCodeRevision,
      })
    : null;

  const { orderItemsData, packageGroups, totalPrice, advertisementDiscountAmount, subtotalUsd } =
    priceOrderLines({
      merged,
      advertisements,
      productById,
      offerByProductId,
      manufacturerDiscountByName,
      usdToSyp,
      giftById,
    });

  // Section: the warehouse's own order-size limits (warehouse.model.js).
  const orderSubtotalUsd = Math.round(subtotalUsd * 100) / 100;
  if (warehouse.minOrderAmountUsd > 0 && orderSubtotalUsd < warehouse.minOrderAmountUsd) {
    throw ApiError.badRequest(
      `The minimum order from this warehouse is $${warehouse.minOrderAmountUsd}.`,
      { minOrderAmountUsd: warehouse.minOrderAmountUsd, subtotalUsd: orderSubtotalUsd },
      'ORDER_BELOW_MINIMUM'
    );
  }
  if (warehouse.maxOrderAmountUsd != null && orderSubtotalUsd > warehouse.maxOrderAmountUsd) {
    throw ApiError.badRequest(
      `The maximum order from this warehouse is $${warehouse.maxOrderAmountUsd}.`,
      { maxOrderAmountUsd: warehouse.maxOrderAmountUsd, subtotalUsd: orderSubtotalUsd },
      'ORDER_ABOVE_MAXIMUM'
    );
  }

  // advertisementDiscountAmount was accumulated per group above. It stays its
  // own subtrahend rather than being folded into discountAmount, which is
  // always re-derived from warehouse.discountRate (here and in
  // warehouseOrder.service.js's edit path) and would silently erase this.
  const {
    discountAmount,
    commissionAmount,
    finalPrice,
    preCodeSyp,
    discountCodeSyp: codeDiscountAmount,
    platformCompensationSyp,
    repCommission,
    loyaltyDiscountAmount,
    creditUsedSyp,
  } = rollUpOrderMoney({
    subtotalSyp: totalPrice,
    advertisementDiscountSypAmount: advertisementDiscountAmount,
    discountRate: warehouse.discountRate,
    commissionRate: warehouse.commissionRate,
    repCommissionRate,
    warehouseShareToRep: rep?.warehouseShareToRep ?? false,
    loyaltyTiers,
    creditAvailableSyp,
    discountCodeTerms: codeDoc ? discountCodes.termsOf(codeDoc) : null,
  });

  // The per-pharmacy counter the claim below increments, created up front -
  // see discountCodePharmacyUsage.model.js.
  if (codeDoc) await discountCodes.ensurePharmacyUsage(codeDoc._id, pharmacyId);

  // Money-Flow V2: the order number, the order and its line items are one
  // all-or-nothing write. V1 issued the number, created the order and then
  // inserted the items as three independent steps, so a failure on the last
  // one left an order carrying a total but no lines - an invoice for nothing.
  const order = await runInTransaction(async (session) => {
    await collectionContracts.lockSelection(warehouseId, collectionContract, session);
    // The code's use is taken in the same transaction as the order: if the
    // claim fails (the limit was reached or the code changed a moment ago) no
    // order is written, and if the order fails the use is never taken.
    const claimedCode = codeDoc
      ? await discountCodes.claimUse({ codeDoc, pharmacyId, now }, session)
      : null;
    const deliveryEstimate = await require('./deliverySchedule.service').estimate(pharmacyId, warehouseId, new Date(), { session, lock: true });
    const orderNumber = await nextOrderNumber(session);

    const [created] = await Order.create(
      [
        {
          orderNumber,
          pharmacyId,
          warehouseId,
          repId: repAssignment ? repAssignment.repId : null,
          repCommission: collectionContract ? null : repCommission,
          commissionEngine: collectionContract ? 'collection_v2' : 'legacy_delivery',
          collectionCommission: collectionContract ? collectionContracts.invoiceSnapshot(collectionContract, {
            repId: repAssignment?.repId ?? null, areaType: collectionPharmacy?.areaType, invoiceSyp: finalPrice,
          }) : null,
          loyaltyDiscountAmount,
          monthlyLoyalty,
          deliveryEstimate,
          loyaltyTiers: loyaltyTiers.length > 0 ? loyaltyTiers : undefined,
          creditUsedSyp,
          status: 'pending',
          currency: 'SYP',
          // The rate every line above was priced through, frozen here.
          fx: fx ?? undefined,
          totalPrice,
          discountAmount,
          commissionAmount: collectionContract ? 0 : commissionAmount,
          orderPackageGroups: packageGroups,
          // Legacy mirror of the FIRST group only, for the reports and clients
          // that already read it - see the note on order.model.js. The groups
          // above are the real record; advertisementIds is the complete list.
          advertisementId: packageGroups.length > 0 ? packageGroups[0].advertisementId : null,
          advertisementIds: packageGroups.map((group) => group.advertisementId),
          advertisementDiscountAmount,
          discountCode: claimedCode
            ? {
                codeId: claimedCode._id,
                code: claimedCode.code,
                ownerRole: claimedCode.ownerRole,
                fundedBy: discountCodes.fundedByFor(claimedCode),
                type: claimedCode.type,
                value: claimedCode.value,
                revision: claimedCode.revision,
                preCodeSyp,
                discountSyp: codeDiscountAmount,
                // Converted through the rate this order was priced at.
                discountUsd: usdToSyp ? Math.round((codeDiscountAmount / usdToSyp) * 100) / 100 : null,
                platformCompensationSyp,
              }
            : null,
          finalPrice,
          // The order total in USD, frozen at this rate. Reports sum this
          // rather than dividing finalPrice by whatever the rate is later.
          finalAmountUsd: usdToSyp ? Math.round((finalPrice / usdToSyp) * 100) / 100 : null,
          // An order that costs nothing has nothing to put on credit.
          paymentTerms: paymentTerms?.method === 'credit' && finalPrice > 0
            ? { method: 'credit', installments: paymentTerms.installments, status: 'requested' }
            : paymentTerms ? { method: 'cash' } : null,
          notes: notes || null,
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint,
          // Section: proof-of-delivery. Seeded from the warehouse's current
          // default; from here on the order owns this flag (the warehouse can
          // still flip it per order, but changing the warehouse default won't).
          // The client never sends this - it's read straight from the warehouse.
          // Off unless the warehouse turned it on.
          requiresDeliverySealPhoto: FEATURES.deliverySealPhoto && (warehouse.requireDeliverySealPhoto ?? false),
          statusHistory: [{ status: 'pending', changedBy: userId, changedAt: now }],
        },
      ],
      { session }
    );

    await OrderItem.insertMany(
      orderItemsData.map((item) => ({ ...item, orderId: created._id })),
      { session }
    );

    await pharmacyCredit.useCredit(
      { pharmacyId, warehouseId, orderId: created._id, amountSyp: creditUsedSyp },
      session
    );

    if (created.commissionEngine === 'collection_v2') {
      created.returnCreditReservedSyp = await require('./collectionReturnCredit.service').reserveForOrder(created, userId, session);
      if (created.returnCreditReservedSyp) await created.save({ session });
    }

    return created;
  }).catch(async (err) => {
    // The unique (pharmacyId, idempotencyKey) index is the real guard against
    // a duplicate submission: two concurrent retries both pass the pre-check
    // above, and the loser lands here. Return what the winner created - or
    // refuse, if the winner was a different request under the same key.
    if (err && err.code === 11000 && idempotencyKey) {
      const existing = await Order.findOne({ pharmacyId, idempotencyKey });
      if (existing) return replayOrRejectIdempotentOrder(existing, idempotencyFingerprint);
    }
    throw err;
  });

  // Realtime signal to this order's own warehouse dashboard - emitted only
  // now, once the transaction has committed, and never able to throw back into
  // this function (emitToWarehouse swallows its own errors). Carries ids only:
  // the dashboard re-reads the order through the same /warehouse/orders
  // endpoint it already uses.
  emitToWarehouse(order.warehouseId, EVENTS.ORDER_CREATED, {
    orderId: order._id.toString(),
    orderNumber: order.orderNumber,
    warehouseId: order.warehouseId.toString(),
  });
  await notifyWarehouseOfOrder(order, 'created');

  return order;
}

// A push to the warehouse's own account for the two order events it must not
// miss while away from the panel: a new order, and a pharmacy cancelling one.
// The realtime events above only reach an open panel; this reaches the Feniq
// app on the warehouse's phone. Never throws: sendToUser swallows its own
// errors, and a failed lookup here only skips the push.
//
// Recipients: the warehouse's own login plus every active member - the
// managers who run orders and the accountant who records what each order is
// paid (owner decision 2026-11-18).
async function warehouseOrderRecipients(warehouse) {
  const memberIds = (warehouse.memberUserIds || []).filter(
    (id) => String(id) !== String(warehouse.userId),
  );
  if (memberIds.length === 0) return [warehouse.userId];
  // Owner decision 2026-11-18: a new (or cancelled) order reaches the manager
  // AND the accountant - every active login of the warehouse, whatever its
  // warehouseRole. A blocked or deleted member never does.
  const members = await User.find({
    _id: { $in: memberIds },
    role: 'warehouse',
    status: 'active',
  }).select('_id').lean();
  // The primary login is always notified, as it always was.
  return [warehouse.userId, ...members.map((m) => m._id)];
}

async function notifyWarehouseOfOrder(order, kind) {
  try {
    const [warehouse, pharmacy] = await Promise.all([
      Warehouse.findById(order.warehouseId).select('userId memberUserIds').lean(),
      Pharmacy.findById(order.pharmacyId).select('nameAr nameEn').lean(),
    ]);
    if (!warehouse?.userId) return;
    const recipients = await warehouseOrderRecipients(warehouse);
    const fromAr = pharmacy?.nameAr || pharmacy?.nameEn;
    const fromEn = pharmacy?.nameEn || pharmacy?.nameAr;
    const created = kind === 'created';
    const credit = created && order.paymentTerms?.status === 'requested';
    const parts = credit ? order.paymentTerms.installments : 0;
    await notificationService.sendToAll(recipients, {
      titleAr: created ? 'طلب جديد' : 'طلب ملغى',
      titleEn: created ? 'New order' : 'Order cancelled',
      bodyAr: created
        ? `طلب رقم ${order.orderNumber}${fromAr ? ` من ${fromAr}` : ''}${credit ? ` - يطلب الدفع بالآجل على ${require('./paymentTerms.service').partsTextAr(parts)}` : ''}`
        : `${fromAr ? `ألغت ${fromAr}` : 'أُلغي'} الطلب رقم ${order.orderNumber}`,
      bodyEn: created
        ? `Order #${order.orderNumber}${fromEn ? ` from ${fromEn}` : ''}${credit ? ` - asks for credit in ${parts} part(s)` : ''}`
        : `${fromEn ? `${fromEn} cancelled` : 'Cancelled:'} order #${order.orderNumber}`,
      type: 'order_update',
      relatedOrderId: order._id,
      androidChannel: notificationService.NEW_ORDERS_ANDROID_CHANNEL,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Warehouse order notification failed.', err.message);
  }
}

// The cart's quote (POST /discount-codes/preview): what this cart costs right
// now - subtotal, platform discount, the discount code's amount when one is
// given, and the total. The app shows these figures on every cart, with or
// without a code, so the pharmacist always sees what the order will actually
// cost. Priced by the very helpers createOrder charges with
// (loadPricingContext / priceOrderLines / rollUpOrderMoney), so the quote and
// the order agree to the lira. Read-only: it claims no use and writes nothing.
//
// Strict about a code - an unusable one is refused with its reason
// (DISCOUNT_CODE_EXPIRED, ...). Lenient about the cart: a product or package
// that could no longer be ordered is left out of the quote rather than
// refusing it, because checkout refuses those with their own proper errors
// and the pharmacist should still be able to apply a code meanwhile. No rate,
// price or bonus comparison either - that is checkout's job too.
async function quoteOrder({ pharmacyId, warehouseId, items, packages = null, discountCode = null }) {
  const plainItems = Array.isArray(items) ? items : [];
  const packageRequests = normalizePackageRequests({ packages });
  if (plainItems.length === 0 && packageRequests.length === 0) {
    throw ApiError.badRequest('Your cart is empty.', undefined, 'CART_EMPTY');
  }

  const available = await isWarehouseAvailable(warehouseId);
  if (!available) {
    throw ApiError.notFound('Warehouse not found.', 'WAREHOUSE_NOT_FOUND');
  }

  const now = new Date();
  let codeDoc = null;
  if (discountCode) {
    const evaluation = await discountCodes.evaluate({ code: discountCode, pharmacyId, warehouseId, now });
    if (evaluation.reason) throw discountCodes.reasonError(evaluation.reason);
    codeDoc = evaluation.codeDoc;
  }

  const rate = await getRate();
  if (!rate) {
    throw ApiError.badRequest(
      'Exchange rate is not available yet - orders cannot be priced.',
      undefined,
      'EXCHANGE_RATE_UNAVAILABLE'
    );
  }
  const usdToSyp = rate.usdToSyp;

  const [warehouse, { advertisements: loadedAdvertisements }] = await Promise.all([
    Warehouse.findById(warehouseId).select('discountRate commissionRate loyalty allowsCredit creditMaxInstallments').lean(),
    loadRequestedPackages(packageRequests, warehouseId, { lenient: true }),
  ]);
  const mergedAll = deductLegacyPackageItems(mergeDuplicateItems(plainItems), loadedAdvertisements);
  const productById = await loadOrderProducts(
    [
      ...mergedAll.map((item) => item.productId),
      ...loadedAdvertisements.flatMap(({ advertisement }) =>
        advertisement.items.map((item) => item.productId.toString())
      ),
    ],
    warehouseId
  );
  // Only what can actually be priced: a line whose product is gone, or a
  // package missing one of its products, is left out.
  const merged = mergedAll.filter((item) => productById.has(String(item.productId)));
  const advertisements = loadedAdvertisements.filter(({ advertisement }) =>
    advertisement.items.every((item) => productById.has(item.productId.toString()))
  );

  const { offerByProductId, manufacturerDiscountByName } = await loadPricingContext(
    warehouseId,
    merged.map((item) => item.productId),
    now
  );
  // Free units - a gift included - are never charged, so the quote needs no
  // gift products: the bonus does not move a single lira of it.
  const { totalPrice, advertisementDiscountAmount } = priceOrderLines({
    merged,
    advertisements,
    productById,
    offerByProductId,
    manufacturerDiscountByName,
    usdToSyp,
  });

  const creditBalanceSyp = await pharmacyCredit.balanceFor(pharmacyId, warehouseId);
  const monthlyTerms = await effectiveMonthlyLoyalty(warehouse);
  const monthlyState = monthlyTerms ? await require('./monthlyLoyalty.service').stateFor(pharmacyId, warehouseId, now, monthlyTerms.tiers) : null;
  const rolled = rollUpOrderMoney({
    subtotalSyp: totalPrice,
    advertisementDiscountSypAmount: advertisementDiscountAmount,
    discountRate: warehouse?.discountRate ?? 0,
    commissionRate: warehouse?.commissionRate ?? 0,
    loyaltyTiers: await effectiveLoyaltyTiers(warehouse),
    creditAvailableSyp: creditBalanceSyp,
    discountCodeTerms: codeDoc ? discountCodes.termsOf(codeDoc) : null,
  });

  return {
    // All null on a cart quoted without a code.
    deliveryEstimate: await require('./deliverySchedule.service').estimate(pharmacyId, warehouseId, now),
    code: codeDoc?.code ?? null,
    type: codeDoc?.type ?? null,
    value: codeDoc?.value ?? null,
    revision: codeDoc?.revision ?? null,
    fundedBy: codeDoc ? discountCodes.fundedByFor(codeDoc) : null,
    // What the cart itself shows as its subtotal: packages at their package
    // price, every line after its offer and manufacturer discount.
    subtotalSyp: totalPrice - advertisementDiscountAmount,
    platformDiscountSyp: rolled.discountAmount,
    // The warehouse's loyalty discount for a cart this size, and the
    // pharmacy's credit at this warehouse with the part this order takes.
    loyaltyDiscountSyp: rolled.loyaltyDiscountAmount,
    creditBalanceSyp,
    monthlyLoyalty: monthlyState,
    creditUsedSyp: rolled.creditUsedSyp,
    preCodeSyp: rolled.preCodeSyp,
    discountSyp: rolled.discountCodeSyp,
    discountUsd: Math.round((rolled.discountCodeSyp / usdToSyp) * 100) / 100,
    finalSyp: rolled.finalPrice,
    // Cash or credit in parts, with the amounts of every plan this warehouse
    // offers on this total.
    paymentOptions: paymentOptions(rolled.finalPrice, warehouse),
    usdToSyp,
  };
}

// Section: the orders this pharmacy could still raise a return against -
// delivered, not already returned, and still inside the 24-hour window
// (return.service.js owns that rule; this reuses it rather than restating
// it, so the list and the create-time check can't drift apart).
async function listReturnableOrders(pharmacyId) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - RETURN_WINDOW_MS);

  // Narrowed in the query where it's cheap (delivered + updated recently),
  // then filtered precisely on the real deliveredAt below. updatedAt only
  // pre-filters - it can be later than delivery but never earlier, so this
  // can't drop an order that is genuinely still eligible.
  // .lean() here and on the three reads below: listReturnableOrders is
  // read-only, straight into order.viewmodel.js. findDeliveredAt only walks
  // statusHistory, which is a plain array on a lean document.
  // .select(): findDeliveredAt walks statusHistory, and order.viewmodel.js's
  // serializeReturnableOrder reads orderNumber/warehouseId/finalPrice.
  // pharmacyId/status/updatedAt are the filter.
  const candidates = await Order.find({
    pharmacyId,
    status: 'delivered',
    updatedAt: { $gte: cutoff },
  })
    .select('orderNumber warehouseId finalPrice statusHistory')
    .sort({ _id: -1 })
    .lean();
  if (candidates.length === 0) return [];

  const existingReturns = await Return.find(
    { orderId: { $in: candidates.map((o) => o._id) } },
    'orderId'
  ).lean();
  const returnedOrderIds = new Set(existingReturns.map((r) => r.orderId.toString()));

  const eligible = [];
  for (const order of candidates) {
    if (returnedOrderIds.has(order._id.toString())) continue;
    const deliveredAt = findDeliveredAt(order);
    if (!deliveredAt) continue;
    const hoursRemaining = hoursRemainingFor(deliveredAt, now);
    if (hoursRemaining <= 0) continue;
    eligible.push({ order, deliveredAt, hoursRemaining });
  }
  if (eligible.length === 0) return [];

  const [items, warehouses] = await Promise.all([
    // serializeReturnableOrder's item shape: productId/productNameAr/
    // productNameEn/quantity/discountPrice, keyed back to its order by orderId.
    OrderItem.find({ orderId: { $in: eligible.map((e) => e.order._id) } })
      .select('orderId productId productNameAr productNameEn quantity discountPrice')
      .lean(),
    Warehouse.find({ _id: { $in: [...new Set(eligible.map((e) => e.order.warehouseId.toString()))] } })
      .select('nameAr nameEn')
      .lean(),
  ]);
  const itemsByOrderId = new Map();
  for (const item of items) {
    const key = item.orderId.toString();
    if (!itemsByOrderId.has(key)) itemsByOrderId.set(key, []);
    itemsByOrderId.get(key).push(item);
  }
  const warehouseById = new Map(warehouses.map((w) => [w._id.toString(), w]));

  return eligible.map((entry) => ({
    ...entry,
    items: itemsByOrderId.get(entry.order._id.toString()) ?? [],
    warehouse: warehouseById.get(entry.order.warehouseId.toString()) ?? null,
  }));
}

// IDOR guard: scoped to pharmacyId, not just orderId, so one pharmacy can
// never view another's order by guessing/incrementing an id. Not
// distinguishing "malformed id" from "not yours" in the response, same
// pattern used for accounts/warehouses elsewhere in this codebase.
//
// Also the backing call for the digital invoice (Section 6.8): `items` here
// are the snapshotted OrderItem rows (name/quantity/price as they were at
// order time), not a re-fetch of the live product - see orderItem.model.js.
//
// Section 6.9: also carries the order's linked return (if any) - the
// tracking/invoice screen must always show it, never leave it disconnected
// from the original order. Same reasoning for `complaints`: the order-tracking
// screen shows the complaints filed about this order (complaint Section 9), and
// its "file a complaint about this order" CTA seeds the order context from here.
async function getOrderForPharmacy(orderId, pharmacyId) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  const order = await Order.findOne({ _id: orderId, pharmacyId });
  if (!order) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  // myReview: this pharmacy's own rating of the warehouse for this order, if
  // it's submitted one already (Section 8/13c).
  //
  // `order` above is not lean (cancelOrder reads it before its own
  // conditional write; it never saves this copy). The four below are only ever
  // read - both this function's callers pass them straight to
  // order.viewmodel.js - so they skip hydration. `items` is the one that
  // matters, being the only unbounded set of the four.
  // .select() throughout: order.viewmodel.js's toOrderDetailResponse reads
  // only the warehouse's two names, the item lines' snapshot fields, the
  // linked return's status/rejectionNote/credit, and myReview's
  // rating/comment/createdAt.
  const [warehouse, items, returnRequest, myReview, complaints] = await Promise.all([
    Warehouse.findById(order.warehouseId).select('nameAr nameEn').lean(),
    OrderItem.find({ orderId: order._id })
      .select('productId productNameAr productNameEn manufacturerAr manufacturerEn quantity unitPrice discountPrice savingsUsd freeQuantity bonusApplied gift')
      .lean(),
    Return.findOne({ orderId: order._id }).select('status rejectionNote creditSyp creditUsd').lean(),
    Review.findOne({ orderId: order._id, reviewerType: 'pharmacy' })
      .select('rating comment createdAt')
      .lean(),
    // Scoped to this pharmacy too (defence in depth - the order is already
    // this pharmacy's). Newest first, covered by the { relatedOrderId, _id }
    // index. Just enough for the tracking screen's list; the full detail is
    // fetched when a row is tapped.
    Complaint.find({ relatedOrderId: order._id, pharmacyId })
      .select('complaintNumber subject status createdAt')
      .sort({ _id: -1 })
      .lean(),
  ]);
  return { order, warehouse, items, returnRequest, myReview, complaints };
}

const DEFAULT_ORDERS_LIMIT = 15;

// Section 6.8: "my orders" list - every status included (delivered/cancelled
// are history, not just active tracking), scoped to the caller's own
// pharmacy (same IDOR pattern as getOrderForPharmacy above). Sorted by
// orderNumber, not createdAt: it's already a unique-indexed, sequentially
// assigned field, so descending order is both "newest first" and index-backed
// without adding a second index.
//
// Cursor pagination: `after` is the last orderNumber seen, meaning "orders
// numbered below this one" (descending = newest first).
async function listOrdersForPharmacy(pharmacyId, { limit = DEFAULT_ORDERS_LIMIT, after = null } = {}) {
  const filter = { pharmacyId };
  if (after !== null) {
    filter.orderNumber = { $lt: after };
  }

  // .lean(): this list is read-only - the controller hands the rows straight
  // to order.viewmodel.js. (getOrderForPharmacy stays non-lean because
  // cancelOrder saves the document it returns; this path has no such caller.)
  // .select(): order.viewmodel.js's toOrderListItemSummary reads the pricing
  // fields + orderNumber/status/createdAt; warehouseId is the join key. The
  // list row carries no items and no statusHistory (that's the detail
  // response), so the statusHistory array never leaves the database here.
  const orders = await Order.find(filter)
    .select(
      'orderNumber status totalPrice discountAmount commissionAmount advertisementId advertisementDiscountAmount finalPrice createdAt warehouseId'
    )
    .sort({ orderNumber: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = orders.length > limit;
  const page = hasMore ? orders.slice(0, limit) : orders;
  // Stringified even though orderNumber is a Number - the pagination
  // contract's nextCursor is always a string, same shape regardless of
  // which field a given endpoint actually cursors on.
  const nextCursor = page.length > 0 ? String(page[page.length - 1].orderNumber) : null;

  const warehouseIds = [...new Set(page.map((o) => o.warehouseId.toString()))];
  const warehouses = await Warehouse.find({ _id: { $in: warehouseIds } }).select('nameAr nameEn').lean();
  const warehouseById = new Map(warehouses.map((w) => [w._id.toString(), w]));

  const rows = page.map((order) => ({
    order,
    warehouse: warehouseById.get(order.warehouseId.toString()) ?? null,
  }));
  return { rows, hasMore, nextCursor };
}

// Account History "Money Saved" card: the running total of everything this
// pharmacy's orders have saved via discounts, read straight from the
// OrderItem.savingsUsd figures already locked in at order time (Section 15 -
// offer + manufacturer discount, in USD). This adds no pricing or discount
// logic of its own; it only sums a field the order flow already computed and
// stored. Cancelled orders are excluded - a cancelled order saved nothing.
async function getSavingsSummaryForPharmacy(pharmacyId) {
  // Money-Flow V2. V1 counted only the offer + manufacturer savings held on
  // the line items, so a pharmacy that bought nothing but advertisement
  // packages - the deepest discounts in the product - was told it had saved
  // nothing at all. It also read the USD figure and converted it at the LIVE
  // rate, so a pharmacy's lifetime savings drifted every time the lira did.
  //
  // Now every component is summed in frozen SYP, and the total is what the
  // pharmacy actually did not pay:
  //
  //   offer + manufacturer  ->  OrderItem.savingsSyp   (frozen per line)
  //   advertisement package ->  Order.advertisementDiscountAmount
  //   platform subsidy      ->  Order.discountAmount
  //   discount code         ->  Order.discountCode.discountSyp
  //   loyalty discount      ->  Order.loyaltyDiscountAmount
  //   the pharmacy's credit ->  Order.creditUsedSyp (its quarter of earlier rep commissions)
  //
  // Cancelled orders are excluded - a cancelled order saved nothing.
  const orders = await Order.find({ pharmacyId, status: { $ne: 'cancelled' } })
    .select('_id discountAmount advertisementDiscountAmount discountCode.discountSyp loyaltyDiscountAmount creditUsedSyp fx')
    .lean();

  if (orders.length === 0) {
    return {
      offerAndManufacturerSyp: 0,
      advertisementSyp: 0,
      platformDiscountSyp: 0,
      discountCodeSyp: 0,
      loyaltySyp: 0,
      creditSyp: 0,
      totalSavingsSyp: 0,
      totalSavingsUsd: 0,
    };
  }

  const [lineRow] = await OrderItem.aggregate([
    { $match: { orderId: { $in: orders.map((o) => o._id) } } },
    {
      $group: {
        _id: null,
        savingsSyp: { $sum: { $ifNull: ['$savingsSyp', 0] } },
        savingsUsd: { $sum: { $ifNull: ['$savingsUsd', 0] } },
      },
    },
  ]);

  const offerAndManufacturerSyp = Math.round(lineRow?.savingsSyp ?? 0);
  let advertisementSyp = 0;
  let platformDiscountSyp = 0;
  let discountCodeSyp = 0;
  let loyaltySyp = 0;
  let creditSyp = 0;
  // Each order's own frozen rate, so the USD total is a sum of historically
  // correct conversions rather than one live division at the end.
  let totalSavingsUsd = lineRow?.savingsUsd ?? 0;

  for (const order of orders) {
    const codeSyp = order.discountCode?.discountSyp ?? 0;
    const orderSideSyp =
      (order.advertisementDiscountAmount ?? 0) +
      (order.discountAmount ?? 0) +
      codeSyp +
      (order.loyaltyDiscountAmount ?? 0) +
      (order.creditUsedSyp ?? 0);
    loyaltySyp += order.loyaltyDiscountAmount ?? 0;
    creditSyp += order.creditUsedSyp ?? 0;
    advertisementSyp += order.advertisementDiscountAmount ?? 0;
    platformDiscountSyp += order.discountAmount ?? 0;
    discountCodeSyp += codeSyp;
    if (order.fx?.rate) totalSavingsUsd += orderSideSyp / order.fx.rate;
  }

  const totalSavingsSyp =
    offerAndManufacturerSyp + advertisementSyp + platformDiscountSyp + discountCodeSyp + loyaltySyp + creditSyp;

  return {
    offerAndManufacturerSyp,
    advertisementSyp,
    platformDiscountSyp,
    discountCodeSyp,
    loyaltySyp,
    creditSyp,
    totalSavingsSyp,
    // Kept for the clients that still render a USD hint. Same 2-decimal
    // convention as the per-line savingsUsd itself.
    totalSavingsUsd: Math.round(totalSavingsUsd * 100) / 100,
  };
}

// Section 7: only the pharmacist may cancel, and only before the order goes
// out for delivery - the app has no cancellation authority at all past that
// point (contact happens manually, outside the app).
async function cancelOrder(orderId, pharmacyId, userId) {
  const { order, warehouse, items } = await getOrderForPharmacy(orderId, pharmacyId);

  // The early answer for an order that is plainly past cancelling. The real
  // gate is the compare-and-swap below: this read can be stale by the time the
  // write happens.
  if (!CANCELLABLE_STATUSES.includes(order.status)) {
    throw notCancellableError();
  }

  const cancelled = await cancelWithCompareAndSwap(order, userId, new Date());

  // Only after the cancellation is committed. This is the one order event the
  // warehouse has no other way of learning about promptly - it's the pharmacy
  // that cancels, and there's no FCM to warehouses today.
  emitToWarehouse(order.warehouseId, EVENTS.ORDER_CANCELLED, {
    orderId: order._id.toString(),
    orderNumber: order.orderNumber,
    warehouseId: order.warehouseId.toString(),
  });
  await notifyWarehouseOfOrder(order, 'cancelled');

  return { order: cancelled, warehouse, items };
}

function notCancellableError() {
  return ApiError.badRequest(
    'This order can no longer be cancelled from the app.',
    undefined,
    'ORDER_NOT_CANCELLABLE'
  );
}

// The one cancellation path, for every order. The status change is a
// compare-and-swap on a cancellable status, so a cancel racing the warehouse
// moving the order past 'preparing' loses cleanly (ORDER_NOT_CANCELLABLE)
// instead of overwriting the warehouse's step - a plain read-then-save used to
// let the pharmacy's stale copy win. In the same transaction, a discount code
// the order used is handed back (the pharmacy can use it again, and a total
// limit gets its slot back); an order without a code releases nothing.
//
// No money to undo: a charge is only posted when an order is DELIVERED
// (orderLedger.service.js), and so is an admin code's compensation
// (settlement.service.js) - a cancellable order never has been.
async function cancelWithCompareAndSwap(order, userId, now) {
  return runInTransaction(async (session) => {
    const updated = await Order.findOneAndUpdate(
      { _id: order._id, status: { $in: CANCELLABLE_STATUSES } },
      {
        $set: { status: 'cancelled', cancelledBy: userId },
        $push: { statusHistory: { status: 'cancelled', changedBy: userId, changedAt: now } },
      },
      { new: true, session }
    );
    if (!updated) throw notCancellableError();
    await discountCodes.releaseUse(updated, 'cancelled', session);
    // The pharmacy's credit this order took goes back to it.
    await pharmacyCredit.releaseForCancel(updated, session);
    return updated;
  });
}

// Section: optional delivery seal photo (per order - order.requiresDeliverySealPhoto).
// The pharmacy attaches a photo of the shipment seal/stamp once the order is
// out for delivery. This DELIBERATELY does not change the order status,
// notifications, realtime or balance - the warehouse still advances the order
// to 'delivered' exactly as before, but warehouseOrder.service.js's
// advanceOrderStatus now refuses that final step until this photo exists (only
// when the order requires it). `imageUrl` is already uploaded to Cloudinary
// by the controller; this just records it on the order.
//
// IDOR: getOrderForPharmacy is scoped to pharmacyId (a pharmacy can only touch
// its own order) and returns a non-lean `order` this can save - the exact same
// pattern cancelOrder above uses.
async function attachDeliverySealPhoto(orderId, pharmacyId, imageUrl) {
  const context = await getOrderForPharmacy(orderId, pharmacyId);
  const { order } = context;

  // Only meaningful while the shipment is actually in transit to the pharmacy.
  // Before that there is nothing to photograph; after 'delivered' the record
  // is closed. (When the setting is on the order also can't reach 'delivered'
  // without this photo, so 'out_for_delivery' is the only state that matters.)
  if (order.status !== 'out_for_delivery') {
    throw ApiError.badRequest(
      'This order is not awaiting a delivery confirmation.',
      undefined,
      'ORDER_NOT_AWAITING_DELIVERY'
    );
  }

  // Retake: drop the previous Cloudinary asset so a re-upload doesn't orphan
  // it. Best-effort (deleteImageByUrl never throws) - a leftover asset is not
  // worth failing the pharmacist's confirmation over.
  if (order.deliverySealPhoto && order.deliverySealPhoto !== imageUrl) {
    await deleteImageByUrl(order.deliverySealPhoto);
  }

  order.deliverySealPhoto = imageUrl;
  order.deliverySealConfirmedAt = new Date();
  await order.save();

  // The full context (warehouse, items, linkedReturn, myReview, complaints) so
  // the controller can render the same complete order-detail response the
  // tracking screen already had - nothing on the screen blinks out on confirm.
  return context;
}

// Section: "Reorder an existing order" - prepares a cart from a past order
// WITHOUT creating anything. It never touches the original order, never writes
// a document, and never trusts a client-supplied warehouse/price: the
// warehouse is the original order's own stored value and every price/
// availability figure is read live from the current catalog (the same way the
// browse endpoint reads them), so checkout stays the single authority for
// pricing and validation.
const REORDERABLE_STATUSES = ['delivered'];

async function prepareReorder(orderId, pharmacyId) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  // IDOR: scoped to the caller's own pharmacy, exactly like getOrderForPharmacy
  // - a pharmacy can never reorder another pharmacy's order by guessing an id.
  const order = await Order.findOne({ _id: orderId, pharmacyId })
    .select('status warehouseId')
    .lean();
  if (!order) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  // Section 10: only a completed (delivered) order is eligible - reorder must
  // never resurrect a pending/cancelled order or bypass any existing rule.
  if (!REORDERABLE_STATUSES.includes(order.status)) {
    throw ApiError.badRequest(
      'Only delivered orders can be reordered.',
      undefined,
      'ORDER_NOT_REORDERABLE'
    );
  }

  // Same availability gate the catalog browse uses - a warehouse that's been
  // paused or blocked can't be reordered from, just as it can't be browsed.
  const warehouseAvailable = await isWarehouseAvailable(order.warehouseId);
  if (!warehouseAvailable) {
    throw ApiError.notFound('This warehouse is no longer available.', 'WAREHOUSE_NOT_FOUND');
  }

  // The snapshotted line items - productId + quantity are all reorder needs
  // (name is kept only to describe an item that has since disappeared).
  const orderItems = await OrderItem.find({ orderId: order._id })
    .select('productId quantity productNameAr productNameEn')
    .lean();

  const quantityByProductId = new Map(
    orderItems.map((item) => [item.productId.toString(), item.quantity])
  );
  const productIds = orderItems.map((item) => item.productId);

  // Only the products this order actually needs - never the whole catalog
  // (Section 16). Same base filter + identity resolution + offer/discount
  // stacking as product.service.listWarehouseProducts, so the payload is
  // byte-compatible with the catalog browse response the cart already parses.
  const products = productIds.length
    ? await Product.find({
        _id: { $in: productIds },
        warehouseId: order.warehouseId,
        ...Product.VISIBLE_TO_PHARMACIES,
      })
        .select(
          'categoryId nameAr nameEn manufacturerAr manufacturerEn manufacturerId image unitAr unitEn unit bonuses bonusProductId price priceCurrency priceSyp isAvailable masterProductId'
        )
        .populate({ path: 'masterProductId', select: 'nameAr nameEn manufacturerAr manufacturerEn imageUrl' })
        .lean()
    : [];
  products.forEach(applyResolvedIdentity);

  const now = new Date();
  const [offers, manufacturerDiscountByName, warehouse, giftById] = await Promise.all([
    products.length
      ? Offer.find({
          warehouseId: order.warehouseId,
          status: 'approved',
          startDate: { $lte: now },
          // A permanent offer has no endDate (isPermanent true, endDate null)
          // and stays live from its start date on.
          $or: [{ isPermanent: true }, { endDate: { $gte: now } }],
          productId: { $in: products.map((p) => p._id) },
        }).select('productId offerType discountPercentage bonuses titleAr titleEn approvedAt')
      : [],
    getDiscountMapForWarehouse(order.warehouseId),
    Warehouse.findById(order.warehouseId).select('nameAr nameEn').lean(),
    loadBonusGifts(products, order.warehouseId),
  ]);
  // The one deterministic "offer for this product" (offer.service.js) - never
  // last-one-wins over an unsorted query.
  const offerByProductId = offerMapFor(offers);

  // The bonus in force, as the catalog sends it (product.service.js
  // attachOffersAndDiscounts) - so the cart this rebuilds shows the same bonus,
  // a gift included, and checkout does not refuse it as BONUS_CHANGED.
  const items = products.map((product) => {
    const offer = offerByProductId.get(product._id.toString()) ?? null;
    return {
      product,
      offer,
      manufacturerDiscountPercentage: discountPercentageFor(manufacturerDiscountByName, product),
      bonusTerms: bonusTermsFor(product, offer, giftById),
      quantity: quantityByProductId.get(product._id.toString()),
    };
  });

  // Items on the original order that this warehouse no longer sells (deleted,
  // deactivated, or the product moved warehouse). Reported to the client so it
  // can tell the pharmacist - never silently dropped, never forced into the
  // cart where it would fail validation anyway.
  const availableProductIds = new Set(products.map((p) => p._id.toString()));
  const unavailableItems = orderItems
    .filter((item) => !availableProductIds.has(item.productId.toString()))
    .map((item) => ({
      productId: item.productId,
      productNameAr: item.productNameAr,
      productNameEn: item.productNameEn,
      quantity: item.quantity,
    }));

  return { warehouse, items, unavailableItems };
}

module.exports = {
  createOrder,
  getOrderForPharmacy,
  cancelOrder,
  attachDeliverySealPhoto,
  listOrdersForPharmacy,
  getSavingsSummaryForPharmacy,
  listReturnableOrders,
  prepareReorder,
  stackedDiscountSyp,
  // Shared with warehouseOrder.service.js's order-item editor, so the package
  // rule is stated once and the two paths can never drift.
  advertisementDiscountSyp,
  rollUpOrderMoney,
  quoteOrder,
  normalizePackageRequests,
  computeOrderFingerprint,
  warehouseOrderRecipients,
  bonusSnapshotFor,
  bonusSnapshotForTerms,
  // Tests only.
  _notifyWarehouseOfOrder: notifyWarehouseOfOrder,
};
