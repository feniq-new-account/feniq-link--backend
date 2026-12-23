const { serializeOrderDiscountCode } = require('./discountCode.viewmodel');
const { platformCompensationOf } = require('../services/discountCode.service');
const { serializePharmacy } = require('./auth.viewmodel');
const { serializePaymentTerms } = require('./paymentTerms.viewmodel');
const { FEATURES } = require('../config/features');
const { collectionOrderFields } = require('./collectionOrder.viewmodel');
const { shownAutoDeliverAt } = require('../utils/autoDelivery');
const { packageGroupTotalSyp } = require('../utils/productPrice');

function serializeOrderItem(item) {
  return {
    id: item._id,
    productId: item.productId,
    productNameAr: item.productNameAr,
    productNameEn: item.productNameEn,
    manufacturerAr: item.manufacturerAr,
    manufacturerEn: item.manufacturerEn,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    discountPrice: item.discountPrice,
    // Which package this line belongs to, or null for an ordinary line. The
    // panel groups the lines by it and hides the per-line edit controls on
    // the ones that have it.
    packageGroupId: item.packageGroupId ?? null,
    // Free bonus units to deliver on top of `quantity` (never charged), and the
    // tier that earned them - additive (catalog overhaul Phase 8).
    freeQuantity: item.freeQuantity ?? 0,
    bonusApplied: item.bonusApplied ? { buy: item.bonusApplied.buy, free: item.bonusApplied.free } : null,
    // A bonus paid in another product (2026-12-02): which product and how
    // many units of it to hand over, never charged - additive; null on every
    // other line. `freeQuantity` above stays 0 on such a line.
    gift: item.gift
      ? {
          productId: item.gift.productId,
          nameAr: item.gift.nameAr,
          nameEn: item.gift.nameEn ?? null,
          quantity: item.gift.quantity ?? 0,
        }
      : null,
  };
}

// Prices cross the boundary in SYP here, like every other money field on the
// warehouse order shape: `totalPriceSyp` is the frozen package total for all
// copies, converted through the snapshot's OWN rate rather than today's, so
// the panel shows what the pharmacy actually owes for it.
function serializePackageGroups(order) {
  return (order.orderPackageGroups ?? []).map((group) => ({
    id: group._id,
    advertisementId: group.advertisementId,
    titleAr: group.advertisementSnapshot?.titleAr ?? null,
    titleEn: group.advertisementSnapshot?.titleEn ?? null,
    copies: group.copies,
    // Per copy, and for all copies - both in USD, as stored.
    unitPriceUsd: group.advertisementSnapshot?.totalPriceUsd ?? 0,
    totalPriceUsd: group.totalPriceUsd,
    totalPriceSyp: packageGroupTotalSyp(group.advertisementSnapshot, group.copies),
    // What one copy contains - the panel shows units as quantity x copies.
    items: (group.advertisementSnapshot?.items ?? []).map((item) => ({
      productId: item.productId,
      quantityPerCopy: item.quantity,
    })),
  }));
}

// Section 13b: the warehouse needs the full item list (to know what to
// prepare) and the pharmacy's contact info (who it's for, where it goes) -
// unlike the pharmacist's own list, which never needs to see itself.
function toWarehouseOrderItem({ order, items, pharmacy, hasReviewed }) {
  return {
    ...collectionOrderFields(order),
    id: order._id,
    orderNumber: order.orderNumber,
    status: order.status,
    finalPrice: order.finalPrice,
    paymentTerms: serializePaymentTerms(order),
    notes: order.notes,
    createdAt: order.createdAt,
    // On the road: when it is closed as delivered (and charged) on its own if
    // nobody marks it. null otherwise, and always null while
    // FEATURES.autoDeliverCountdown is off.
    autoDeliverAt: shownAutoDeliverAt(order),
    pharmacy: serializePharmacy(pharmacy),
    items: items.map(serializeOrderItem),
    hasReviewed: Boolean(hasReviewed),
  };
}

function toWarehouseOrdersResponse(rows) {
  return { orders: rows.map(toWarehouseOrderItem) };
}

// Section 13b: the order-detail read view (WarehouseOrderDetail) - the full
// set of existing order fields, not the trimmed list-item shape above.
// `hasReturn` is deliberately just a boolean (a badge, per the request) -
// the return's own detail is that feature's own page, not this one's job.
function toWarehouseOrderDetailResponse({ order, items, pharmacy, hasReturn, hasReviewed, paymentParts }) {
  return {
    order: {
      ...collectionOrderFields(order, { includeCommission: true }),
      id: order._id,
      deliveryEstimate: require('./deliveryEstimate.viewmodel').publicEstimate(order.deliveryEstimate, order.status),
    orderNumber: order.orderNumber,
      status: order.status,
      totalPrice: order.totalPrice,
      discountAmount: order.discountAmount,
      commissionAmount: order.commissionAmount,
      // Its own line, never folded into discountAmount above - see
      // order.model.js. null/0 on a normal order.
      advertisementId: order.advertisementId ?? null,
      advertisementDiscountAmount: order.advertisementDiscountAmount ?? 0,
      // The packages on this order, each with the terms frozen at purchase.
      // The panel renders one card per group and marks its product lines
      // read-only - the API refuses to edit them either
      // (PACKAGE_ITEMS_LOCKED), so the two agree.
      packageGroups: serializePackageGroups(order),
      // The discount code the pharmacy used, with who pays for it. On an
      // admin code the platform does, and owes this warehouse the whole
      // discount (platformCompensationSyp). null without a code.
      discountCode: serializeOrderDiscountCode(order.discountCode, { forWarehouse: true }),
      platformCompensationSyp: platformCompensationOf(order),
      finalPrice: order.finalPrice,
      paymentTerms: serializePaymentTerms(order, paymentParts),
      hasReviewed: Boolean(hasReviewed),
      // Money-Flow V2: what the WAREHOUSE actually keeps on this order, once
      // the platform's commission comes off what the pharmacy pays. V1 stored
      // commissionAmount and showed it nowhere, so a warehouse could not see
      // what a package deal really netted it. Derived rather than stored -
      // it is a pure function of frozen fields. An admin code's compensation
      // is part of what the warehouse earns.
      warehouseNetSyp: order.finalPrice + platformCompensationOf(order) - (order.commissionEngine === 'collection_v2'
        ? (order.$locals?.collectionPosition?.feniqSyp ?? 0) + (order.$locals?.collectionReturns?.goodsSyp ?? 0) +
          (order.$locals?.collectionReturns?.compensationClawbackSyp ?? 0) : order.commissionAmount),
      // The split of the rep's commission, frozen when the order was placed:
      // half to the rep, a quarter to Feniq (already inside commissionAmount),
      // the rest saved by the warehouse. null when no rep earns on this order.
      repCommission: order.repCommission?.rate
        ? {
            rate: order.repCommission.rate,
            repAmount: order.repCommission.repAmount,
            feniqAmount: order.repCommission.feniqAmount,
            pharmacyAmount: order.repCommission.pharmacyAmount ?? 0,
            savingAmount: order.repCommission.savingAmount,
            warehouseShareToRep: order.repCommission.warehouseShareToRep ?? false,
          }
        : null,
      // The warehouse's loyalty discount on this order, and the pharmacy's
      // credit it took - both already off finalPrice.
      loyaltyDiscountAmount: order.loyaltyDiscountAmount ?? 0,
      creditUsedSyp: order.creditUsedSyp ?? 0,
      notes: order.notes,
      cancelReason: order.cancelReason,
      createdAt: order.createdAt,
      autoDeliverAt: shownAutoDeliverAt(order),
      statusHistory: (order.statusHistory || []).map((entry) => ({
        status: entry.status,
        changedAt: entry.changedAt,
        note: entry.note ?? null,
      })),
      // Section: optional delivery seal photo, decided per order.
      // `requiresDeliverySealPhoto` drives the per-order toggle + the "waiting
      // for the photo" hint next to the advance button; the other two are the
      // stored result, shown read-only.
      requiresDeliverySealPhoto: FEATURES.deliverySealPhoto && (order.requiresDeliverySealPhoto ?? false),
      deliverySealPhoto: order.deliverySealPhoto ?? null,
      deliverySealConfirmedAt: order.deliverySealConfirmedAt ?? null,
      pharmacy: serializePharmacy(pharmacy),
      items: items.map((item) => ({
        ...serializeOrderItem(item),
        lineTotal: item.discountPrice * item.quantity,
        savingsUsd: item.savingsUsd,
      })),
      hasReturn: Boolean(hasReturn),
    },
  };
}

function toWarehouseOrderStatusResponse(order) {
  return {
    order: {
      id: order._id,
      status: order.status,
      autoDeliverAt: shownAutoDeliverAt(order),
      statusHistory: (order.statusHistory || []).map((entry) => ({
        status: entry.status,
        changedAt: entry.changedAt,
        note: entry.note ?? null,
      })),
    },
  };
}

module.exports = { toWarehouseOrdersResponse, toWarehouseOrderDetailResponse, toWarehouseOrderStatusResponse };
