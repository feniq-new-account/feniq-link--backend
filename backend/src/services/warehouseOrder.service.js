const mongoose = require('mongoose');
const { ApiError } = require('../utils/ApiError');
const Order = require('../models/order.model');
const OrderItem = require('../models/orderItem.model');
const Pharmacy = require('../models/pharmacy.model');
const Product = require('../models/product.model');
const Offer = require('../models/offer.model');
const { offerMapFor } = require('./offer.service');
const Warehouse = require('../models/warehouse.model');
const Review = require('../models/review.model');
const Return = require('../models/return.model');
const orderLedger = require('./orderLedger.service');
const ledgerService = require('./ledger.service');
const { runInTransaction } = require('../utils/transaction');
const { financialReadSnapshot } = require('../utils/financialReadSnapshot');
const notificationService = require('./notification.service');
const {
  bonusSnapshotFor,
  bonusSnapshotForTerms,
  advertisementDiscountSyp,
  rollUpOrderMoney,
} = require('./order.service');
const { bonusTermsFor } = require('../utils/bonus');
const { loadBonusGifts } = require('./bonusGift.service');
const { getRate } = require('./exchangeRate.service');
const { applyResolvedIdentity } = require('./productCatalog.service');
const {
  getDiscountMapForWarehouse,
  discountPercentageFor,
  computeProductPrice,
} = require('./manufacturerDiscount.service');
const { packageGroupTotalSyp } = require('../utils/productPrice');
const { emitToWarehouse, EVENTS } = require('../realtime');
const { FEATURES } = require('../config/features');
const pharmacyCredit = require('./pharmacyCredit.service');
const monthlyLoyalty = require('./monthlyLoyalty.service');
const paymentTerms = require('./paymentTerms.service');
const { buildSchedule, nextCheckAt } = require('../utils/paymentTerms');

// Section 7/13b: the warehouse only ever moves an order forward, one stage at
// a time - no skipping, no picking an arbitrary status. Three stages, one
// notification each (the owner's call, October 2026): accepted ('confirmed')
// -> on the way ('out_for_delivery') -> delivered. The pharmacist taps
// nothing: the warehouse (manager or accountant) marks it delivered and says
// then how it is paid - cash, on credit, or part. Closing it on its own a day
// after it left (autoDeliverStaleOrders) exists but is switched off
// (FEATURES.autoDelivery, owner's call 2026-11-17).
// 'preparing' is no longer reached; an older order left in it moves straight
// on to the road. 'cancelled' isn't part of it: only the pharmacist can cancel
// (order.service.js), and only before 'out_for_delivery'.
const AWAITING_APPROVAL = ['pending', 'confirmed', 'preparing'];
const NEXT_STATUS = {
  pending: 'confirmed',
  confirmed: 'out_for_delivery',
  preparing: 'out_for_delivery',
  out_for_delivery: 'delivered',
};

// How long an order may sit on the road before it counts as delivered
// (shared with the viewmodels, which show the manager the deadline).
const { AUTO_DELIVER_AFTER_MS } = require('../utils/autoDelivery');

function nextStatus(current) {
  return NEXT_STATUS[current] ?? null;
}

const DEFAULT_WAREHOUSE_ORDERS_LIMIT = 20;

// Section 13b: the fulfillment queue - oldest first (orderNumber ascending),
// since that's the order the warehouse should work through them in, not
// newest-first like the pharmacist's own history view.
//
// Cursor pagination: `after` is the last orderNumber seen, meaning "orders
// numbered above this one" (ascending = oldest first).
async function listOrdersForWarehouse(
  warehouseId,
  status,
  { limit = DEFAULT_WAREHOUSE_ORDERS_LIMIT, after = null } = {}
) {
  const newestFirst = Boolean(status && status !== 'pending');
  const filter = { warehouseId };
  if (status) {
    if (!Order.schema.path('status').enumValues.includes(status)) {
      throw ApiError.badRequest('Invalid status filter.', undefined, 'INVALID_STATUS_FILTER');
    }
    // The "accepted" tab also holds any older order left in 'preparing', a
    // stage the warehouse no longer uses.
    filter.status = status === 'confirmed' ? { $in: ['confirmed', 'preparing'] } : status;
  }
  if (after !== null) {
    filter.orderNumber = newestFirst ? { $lt: after } : { $gt: after };
  }

  // .select(): warehouseOrder.viewmodel.js's toWarehouseOrderItem (the list
  // row) reads orderNumber/status/finalPrice/notes/createdAt, and
  // statusHistory for autoDeliverAt on an order on the road; pharmacyId is
  // the join key. Never saved - advanceOrderStatus / updateOrderItems each
  // re-load the order themselves.
  const orders = await Order.find(filter)
    .select('orderNumber status finalPrice paymentTerms notes createdAt pharmacyId commissionEngine returnCreditReservedSyp statusHistory requiresDeliverySealPhoto deliverySealPhoto')
    .sort({ orderNumber: newestFirst ? -1 : 1 })
    .limit(limit + 1);
  const hasMore = orders.length > limit;
  const page = hasMore ? orders.slice(0, limit) : orders;
  const nextCursor = page.length > 0 ? String(page[page.length - 1].orderNumber) : null;

  if (page.length === 0) return { rows: [], hasMore: false, nextCursor: null };

  const orderIds = page.map((o) => o._id);
  const pharmacyIds = [...new Set(page.map((o) => o.pharmacyId.toString()))];

  const [items, pharmacies, reviews] = await Promise.all([
    // serializeOrderItem (list variant) reads everything but savingsUsd.
    OrderItem.find({ orderId: { $in: orderIds } })
      .select('orderId productId productNameAr productNameEn manufacturerAr manufacturerEn quantity unitPrice discountPrice packageGroupId freeQuantity bonusApplied gift'),
    // serializePharmacy (auth.viewmodel) field set.
    Pharmacy.find({ _id: { $in: pharmacyIds } })
      .select('nameAr nameEn ownerName address city phone verificationPhoto'),
    // Section 13c: whether *this warehouse* already rated the pharmacy for
    // this order - the unique {orderId, reviewerType} index means there can
    // only ever be one, so the UI knows to offer "Rate pharmacy" or not.
    Review.find({ orderId: { $in: orderIds }, reviewerType: 'warehouse' }, 'orderId'),
  ]);

  const itemsByOrderId = new Map();
  for (const item of items) {
    const key = item.orderId.toString();
    if (!itemsByOrderId.has(key)) itemsByOrderId.set(key, []);
    itemsByOrderId.get(key).push(item);
  }
  const pharmacyById = new Map(pharmacies.map((p) => [p._id.toString(), p]));
  const reviewedOrderIds = new Set(reviews.map((r) => r.orderId.toString()));

  const rows = page.map((order) => ({
    order,
    items: itemsByOrderId.get(order._id.toString()) ?? [],
    pharmacy: pharmacyById.get(order.pharmacyId.toString()) ?? null,
    hasReviewed: reviewedOrderIds.has(order._id.toString()),
  }));
  return { rows, hasMore, nextCursor };
}

// IDOR guard: scoped to warehouseId, same pattern as getOrderForPharmacy in
// order.service.js - a warehouse can never advance (or even see) an order
// that isn't its own.
async function advanceOrderStatus(orderId, warehouseId, userId, transition = {}) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  const order = await Order.findOne({ _id: orderId, warehouseId });
  if (!order) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }

  const { expectedStatus, targetStatus } = transition;
  if (expectedStatus !== undefined || targetStatus !== undefined) {
    if (!Object.hasOwn(NEXT_STATUS, expectedStatus) || NEXT_STATUS[expectedStatus] !== targetStatus) {
      throw ApiError.badRequest('Invalid order transition.', undefined, 'INVALID_ORDER_TRANSITION');
    }
    // A retry confirms the same target; it never advances a second stage.
    if (order.status === targetStatus) return order;
    if (order.status !== expectedStatus) {
      throw ApiError.conflict('Order status changed. Reload before continuing.', 'ORDER_ALREADY_ADVANCED');
    }
  }
  const next = nextStatus(order.status);
  if (!next) {
    throw ApiError.badRequest(
      'This order cannot be advanced from its current status.',
      undefined,
      'ORDER_NOT_ADVANCEABLE'
    );
  }
  paymentTerms.assertTermsDecided(order);

  // Section: optional proof-of-delivery, decided PER ORDER
  // (order.requiresDeliverySealPhoto - seeded from the warehouse default at
  // creation, then owned by the order). The final step to 'delivered' is gated
  // on the pharmacy having attached the shipment seal photo
  // (order.service.js's attachDeliverySealPhoto). This is the authoritative
  // check - the client cannot skip it by calling advance-status directly.
  // Every other transition, and every order that doesn't require the photo, is
  // completely unaffected.
  if (next === 'delivered' && FEATURES.deliverySealPhoto && order.requiresDeliverySealPhoto && !order.deliverySealPhoto) {
    throw ApiError.badRequest(
      'A seal photo is required to confirm delivery.',
      undefined,
      'DELIVERY_SEAL_PHOTO_REQUIRED'
    );
  }

  if (next === 'delivered') {
    return deliverOrder(order, { userId });
  }

  const now = new Date();
  // A compare-and-swap on the CURRENT status rather than a read-then-save:
  // two operators tapping at the same moment can never both move it.
  const advanced = await Order.findOneAndUpdate(
    { _id: order._id, warehouseId, status: order.status, __v: order.__v },
    {
      $set: { status: next },
      $inc: { __v: 1 },
      $push: { statusHistory: { status: next, changedBy: userId, changedAt: now } },
    },
    { new: true }
  );
  if (!advanced) {
    throw ApiError.conflict('This order was already advanced by someone else.', 'ORDER_ALREADY_ADVANCED');
  }

  emitToWarehouse(advanced.warehouseId, EVENTS.ORDER_STATUS_UPDATED, {
    orderId: advanced._id.toString(),
    orderNumber: advanced.orderNumber,
    warehouseId: advanced.warehouseId.toString(),
    status: next,
  });
  await notifyPharmacyOfStage(advanced, next);
  return advanced;
}

// The pharmacist's push for each of the three stages - one each, no more.
// Never blocks or undoes the change that triggered it.
async function notifyPharmacyOfStage(order, status) {
  const text = {
    confirmed: {
      ar: `تم قبول طلبك رقم ${order.orderNumber}`,
      en: `Your order #${order.orderNumber} was accepted`,
    },
    out_for_delivery: {
      ar: `طلبك رقم ${order.orderNumber} في الطريق إليك`,
      en: `Your order #${order.orderNumber} is on the way`,
    },
    delivered: {
      ar: `تم تسليم طلبك رقم ${order.orderNumber}`,
      en: `Your order #${order.orderNumber} has been delivered`,
    },
  }[status];
  if (!text) return;
  try {
    const pharmacy = await Pharmacy.findById(order.pharmacyId, 'userId');
    if (!pharmacy) return;
    await notificationService.sendToUser(pharmacy.userId, {
      titleAr: 'تحديث طلبك',
      titleEn: 'Order Update',
      bodyAr: text.ar,
      bodyEn: text.en,
      type: 'order_update',
      relatedOrderId: order._id,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Failed to send order status notification.', err.message);
  }
}

// out_for_delivery -> delivered, whoever triggers it: the warehouse (manager
// or accountant), or the day-old automatic close when FEATURES.autoDelivery
// is on (it is off). One
// transaction: the status move (a compare-and-swap, so it can never be
// delivered twice), the pharmacy's credit, and the ledger charge - an order
// cannot end up delivered without its charge.
async function deliverOrder(order, { userId, note = null }) {
  if (order.status !== 'out_for_delivery') {
    throw ApiError.badRequest('This order is not on its way.', undefined, 'ORDER_NOT_ADVANCEABLE');
  }
  // Section: optional proof-of-delivery (switched off by FEATURES today).
  if (FEATURES.deliverySealPhoto && order.requiresDeliverySealPhoto && !order.deliverySealPhoto) {
    throw ApiError.badRequest('A seal photo is required to confirm delivery.', undefined, 'DELIVERY_SEAL_PHOTO_REQUIRED');
  }

  const now = new Date();
  // Resolved before the transaction opens: creating an account is an upsert,
  // and an upsert inside a transaction burns the retry budget on conflicts.
  const account = await ledgerService.resolveAccount(order.pharmacyId, order.warehouseId);

  const loyaltyPeriod = await monthlyLoyalty.prepareDelivery(order, now);
  const delivered = await runInTransaction(async (session) => {
    const moved = await Order.findOneAndUpdate(
      { _id: order._id, status: 'out_for_delivery', __v: order.__v },
      {
        $set: { status: 'delivered' },
        $inc: { __v: 1 },
        $push: { statusHistory: { status: 'delivered', changedBy: userId, changedAt: now, note } },
      },
      { new: true, session }
    );
    if (!moved) {
      throw ApiError.conflict('This order was already advanced by someone else.', 'ORDER_ALREADY_ADVANCED');
    }
    // The pharmacy's quarter of this order's rep commission becomes its credit
    // at this warehouse, in the same transaction as the delivery.
    await pharmacyCredit.earnForDelivery(moved, session);
    await monthlyLoyalty.earnForDelivery(moved, loyaltyPeriod, session, now);
    const { entry, alreadyPosted } = await orderLedger.postChargeForDelivery(
      { order: moved, userId, deliveredAt: now, account },
      session
    );
    // Approved credit: the parts are fixed now, from what was just charged and
    // the day it was delivered. The charge itself is one entry, as always.
    if (moved.paymentTerms?.status === 'approved' && moved.finalPrice > 0) {
      moved.paymentTerms.schedule = buildSchedule(moved.finalPrice, moved.paymentTerms, now);
      moved.paymentTerms.nextCheckAt = nextCheckAt(moved.paymentTerms.schedule);
    }
    // postChargeForDelivery sets invoiceNumber / deliveredAt / chargeEntryId.
    await moved.save({ session });
    await orderLedger.auditDelivery({ order: moved, entry, userId, alreadyPosted }, session);
    return moved;
  });

  // Post-commit and best-effort.
  emitToWarehouse(delivered.warehouseId, EVENTS.ORDER_STATUS_UPDATED, {
    orderId: delivered._id.toString(),
    orderNumber: delivered.orderNumber,
    warehouseId: delivered.warehouseId.toString(),
    status: 'delivered',
  });
  await notifyPharmacyOfStage(delivered, 'delivered');
  return delivered;
}

// An order on the road for a day without anyone marking it counts as
// delivered (the owner's rule). Run every hour from server.js; each order is
// closed on its own, so one failure never stops the rest. Returns how many.
async function autoDeliverStaleOrders(now = new Date()) {
  const cutoff = new Date(now.getTime() - AUTO_DELIVER_AFTER_MS);
  // Oldest first, so a backlog over 200 is worked through in order.
  const stale = await Order.find({
    status: 'out_for_delivery',
    statusHistory: { $elemMatch: { status: 'out_for_delivery', changedAt: { $lte: cutoff } } },
  }).sort({ orderNumber: 1 }).limit(200);
  let closed = 0;
  for (const order of stale) {
    try {
      // Recorded against the warehouse's own account, marked as automatic.
      const warehouse = await Warehouse.findById(order.warehouseId, 'userId').lean();
      if (!warehouse?.userId) continue;
      await deliverOrder(order, { userId: warehouse.userId, note: 'auto' });
      closed += 1;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`Auto-delivery of order ${order.orderNumber} failed.`, err.message);
    }
  }
  return closed;
}

// IDOR guard: scoped to warehouseId, same pattern as advanceOrderStatus
// above - read-only, no status change. Mirrors getOrderForPharmacy's
// Promise.all shape (order.service.js) but for the warehouse's own view:
// pharmacy contact info instead of the warehouse's own name, and just
// whether a return exists rather than its full detail (that's the returns
// feature's own page, per WarehouseReturnsPage).
async function getOrderDetailForWarehouse(orderId, warehouseId, session = null) {
  if (!session) return financialReadSnapshot(snapshot => getOrderDetailForWarehouse(orderId, warehouseId, snapshot));
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  // Read-only detail (no status change), so a projection is safe here -
  // toWarehouseOrderDetailResponse reads exactly these order fields.
  const order = await Order.findOne({ _id: orderId, warehouseId })
    .select(
      'orderNumber status totalPrice discountAmount commissionAmount commissionEngine collectionCommission returnCreditReservedSyp advertisementId advertisementDiscountAmount orderPackageGroups discountCode finalPrice paymentTerms repCommission loyaltyDiscountAmount creditUsedSyp notes cancelReason createdAt statusHistory pharmacyId warehouseId requiresDeliverySealPhoto deliverySealPhoto deliverySealConfirmedAt deliveryEstimate deliveryRevision'
    ).session(session);
  if (!order) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }

  if (order.commissionEngine === 'collection_v2') {
    const { Position, Invoice, ReturnCredit } = require('../models/collectionAccounting.model');
    order.$locals.collectionPosition = await Position.findOne({ orderId: order._id, warehouseId }).session(session).lean();
    const invoice = await Invoice.findOne({ orderId: order._id, warehouseId }).select('_id').session(session).lean();
    const grants = invoice ? await ReturnCredit.find({ invoiceId: invoice._id, warehouseId })
      .select('amountSyp compensationClawbackSyp').session(session).lean() : [];
    order.$locals.collectionReturns = { goodsSyp: grants.reduce((n, grant) => n + grant.amountSyp, 0),
      compensationClawbackSyp: grants.reduce((n, grant) => n + (grant.compensationClawbackSyp ?? 0), 0) };
  }

  const items = await OrderItem.find({ orderId: order._id })
    .select('productId productNameAr productNameEn manufacturerAr manufacturerEn quantity unitPrice discountPrice savingsUsd packageGroupId freeQuantity bonusApplied gift').session(session);
  const pharmacy = await Pharmacy.findById(order.pharmacyId)
    .select('nameAr nameEn ownerName address city phone verificationPhoto').session(session);
  const returnRequest = await Return.findOne({ orderId: order._id }).select('_id').session(session);
  // Whether this warehouse already rated the pharmacy on this order - the
  // rating lives on the order page (not in the orders list).
  const review = order.status === 'delivered'
    ? await Review.exists({ orderId: order._id, reviewerType: 'warehouse' }).session(session)
    : null;

  const paymentParts = await paymentTerms.partsOf(order, { session });

  return { order, items, pharmacy, hasReturn: Boolean(returnRequest), hasReviewed: Boolean(review), paymentParts };
}

const ORDER_ITEMS_EDITED_NOTE = 'تم تعديل أصناف الطلب من قبل المستودع';

function validateEditPayload({
  addItems,
  removeItems,
  updateItems,
  updatePackages,
  removePackages,
} = {}) {
  const add = Array.isArray(addItems) ? addItems : [];
  const remove = Array.isArray(removeItems) ? removeItems : [];
  const update = Array.isArray(updateItems) ? updateItems : [];
  const packageUpdates = Array.isArray(updatePackages) ? updatePackages : [];
  const packageRemovals = Array.isArray(removePackages) ? removePackages : [];

  for (const entry of packageUpdates) {
    if (!entry || typeof entry.groupId !== 'string' || !mongoose.Types.ObjectId.isValid(entry.groupId)) {
      throw ApiError.notFound('That package is not on this order.', 'PACKAGE_GROUP_NOT_FOUND');
    }
    if (!Number.isInteger(entry.copies) || entry.copies < 1) {
      throw ApiError.badRequest('Invalid package quantity.', undefined, 'INVALID_PACKAGE_COPIES');
    }
  }
  for (const groupId of packageRemovals) {
    if (typeof groupId !== 'string' || !mongoose.Types.ObjectId.isValid(groupId)) {
      throw ApiError.notFound('That package is not on this order.', 'PACKAGE_GROUP_NOT_FOUND');
    }
  }

  for (const item of add) {
    if (!item || typeof item.productId !== 'string' || !mongoose.Types.ObjectId.isValid(item.productId)) {
      throw ApiError.badRequest('Invalid product to add.', undefined, 'INVALID_PRODUCT');
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw ApiError.badRequest('Invalid quantity.', undefined, 'INVALID_QUANTITY');
    }
  }
  for (const id of remove) {
    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      throw ApiError.notFound('One of the items to remove was not found on this order.', 'ORDER_ITEM_NOT_FOUND');
    }
  }
  for (const item of update) {
    if (!item || typeof item.orderItemId !== 'string' || !mongoose.Types.ObjectId.isValid(item.orderItemId)) {
      throw ApiError.notFound('One of the items to update was not found on this order.', 'ORDER_ITEM_NOT_FOUND');
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw ApiError.badRequest('Quantity must be at least 1.', undefined, 'INVALID_QUANTITY');
    }
  }
  return { add, remove, update, packageUpdates, packageRemovals };
}

// Section: the warehouse correcting an order before it approves it - add a
// product, drop one, or change a quantity, all in one request, then
// reprice the whole order from scratch (say the pharmacy asked for 10 and the
// warehouse has 8: they agree on the phone and the warehouse fixes the order
// itself). Once it is on its way, items are frozen - see
// ORDER_NOT_EDITABLE below. IDOR guard: scoped to warehouseId, same pattern
// as every other warehouse-side order function in this file.
async function updateOrderItems(orderId, warehouseId, userId, payload) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  const { order, items, unchanged = false } = await runInTransaction((session) =>
    editOrderItemsInTransaction(orderId, warehouseId, userId, payload, session)
  );

  const [pharmacy, returnRequest] = await Promise.all([
    Pharmacy.findById(order.pharmacyId)
      .select('userId nameAr nameEn ownerName address city phone verificationPhoto'),
    Return.findOne({ orderId: order._id }).select('_id'),
  ]);

  // External effects run once, after commit, never inside a retryable callback.
  if (!unchanged) {
    try {
      if (pharmacy) {
        await notificationService.sendToUser(pharmacy.userId, {
          titleAr: 'تم تعديل طلبك', titleEn: 'Your order was modified',
          bodyAr: `قام المستودع بتعديل أصناف طلبك رقم ${order.orderNumber}`,
          bodyEn: `The warehouse modified items in order #${order.orderNumber}`,
          type: 'order_update', relatedOrderId: order._id,
        });
      }
    } catch (err) {
      console.error('Failed to send order-items-modified notification.', err.message);
    }
  }
  return { order, items, pharmacy, hasReturn: Boolean(returnRequest) };
}

// Re-read the order and its lines on every transaction attempt. Updating the
// same order document serializes edits with cancellation and delivery: a
// concurrent state change aborts this attempt before any line can be committed.
async function editOrderItemsInTransaction(orderId, warehouseId, userId, payload, session) {
  const order = await Order.findOne({ _id: orderId, warehouseId }).session(session);
  if (!order) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  if (!AWAITING_APPROVAL.includes(order.status)) {
    throw ApiError.forbidden(
      'This order can no longer be edited after confirmation.',
      'ORDER_NOT_EDITABLE'
    );
  }

  const {
    add: addItems,
    remove: removeIds,
    update: updateItems,
    packageUpdates,
    packageRemovals,
  } = validateEditPayload(payload);

  const currentItems = await OrderItem.find({ orderId: order._id }).session(session);
  const currentById = new Map(currentItems.map((item) => [item._id.toString(), item]));

  for (const id of removeIds) {
    if (!currentById.has(id)) {
      throw ApiError.notFound('One of the items to remove was not found on this order.', 'ORDER_ITEM_NOT_FOUND');
    }
  }
  for (const { orderItemId } of updateItems) {
    if (!currentById.has(orderItemId)) {
      throw ApiError.notFound('One of the items to update was not found on this order.', 'ORDER_ITEM_NOT_FOUND');
    }
  }

  // Section: package lines are LOCKED. A package was bought as a unit at an
  // agreed price, so its individual products are not the warehouse's to
  // change - editing one would either short the pharmacy on what it paid for
  // or hand it extra units inside a fixed price. The whole group's `copies`,
  // or dropping the group entirely, are the only moves.
  //
  // Enforced HERE, at the service, and not merely hidden in the panel: the
  // API is what has to hold, whatever a client sends.
  const lockedEdit = [...removeIds, ...updateItems.map((item) => item.orderItemId)].find(
    (id) => currentById.get(id)?.packageGroupId != null
  );
  if (lockedEdit) {
    throw ApiError.badRequest(
      'Items inside a package cannot be edited individually.',
      { orderItemId: lockedEdit },
      'PACKAGE_ITEMS_LOCKED'
    );
  }

  // Section: no product twice. Checkout merges a repeated product into one
  // line (order.service.js mergeDuplicateItems); an edit refuses one instead -
  // the same product twice in one request, or a product that is already a
  // plain line staying on the order (change that line's quantity). This is
  // also what makes a resent save harmless: a phone that timed out and saves
  // again finds its product already there and gets a 409, not a second line.
  // A product inside a package is not a plain line, so adding it alone is fine.
  {
    const removing = new Set(removeIds);
    const plainProductIds = new Set(
      currentItems
        .filter((item) => item.packageGroupId == null && !removing.has(item._id.toString()))
        .map((item) => item.productId?.toString())
    );
    const seen = new Set();
    for (const { productId } of addItems) {
      if (seen.has(productId) || plainProductIds.has(productId)) {
        throw ApiError.conflict(
          'That product is already on this order - change its quantity instead.',
          'PRODUCT_ALREADY_ON_ORDER',
          { productId }
        );
      }
      seen.add(productId);
    }
  }

  const groupById = new Map(
    (order.orderPackageGroups ?? []).map((group) => [group._id.toString(), group])
  );
  for (const { groupId } of packageUpdates) {
    if (!groupById.has(groupId)) {
      throw ApiError.notFound('That package is not on this order.', 'PACKAGE_GROUP_NOT_FOUND');
    }
  }
  for (const groupId of packageRemovals) {
    if (!groupById.has(groupId)) {
      throw ApiError.notFound('That package is not on this order.', 'PACKAGE_GROUP_NOT_FOUND');
    }
  }
  const removedGroupIds = new Set(packageRemovals);

  const removeIdSet = new Set(removeIds);
  // Dropping a group takes its lines with it, so they count towards "will
  // anything be left".
  const droppedPackageLines = currentItems.filter(
    (item) => item.packageGroupId && removedGroupIds.has(item.packageGroupId.toString())
  ).length;
  const remainingCount =
    currentItems.length - removeIdSet.size - droppedPackageLines + addItems.length;
  if ((removeIdSet.size > 0 || removedGroupIds.size > 0) && remainingCount <= 0) {
    throw ApiError.badRequest('An order must always have at least one item.', undefined, 'CANNOT_REMOVE_LAST_ITEM');
  }

  // A genuine no-op (nothing to add/remove, and every "updated" quantity
  // already matches what's there) - skip the write entirely, so an
  // accidental empty/repeat request doesn't push a spurious 'modified'
  // entry or ping the pharmacist for nothing. The frontend already guards
  // against sending this at all; this is the same rule enforced again at
  // the boundary.
  const hasQuantityChange = updateItems.some(
    ({ orderItemId, quantity }) => currentById.get(orderItemId).quantity !== quantity
  );
  const hasPackageChange =
    removedGroupIds.size > 0 ||
    packageUpdates.some(({ groupId, copies }) => groupById.get(groupId).copies !== copies);
  if (addItems.length === 0 && removeIdSet.size === 0 && !hasQuantityChange && !hasPackageChange) {
    return { order, items: currentItems, unchanged: true };
  }

  const warehouse = await Warehouse.findById(warehouseId).session(session);
  const now = new Date();

  for (const { orderItemId, quantity } of updateItems) {
    if (removeIdSet.has(orderItemId)) continue; // being deleted below anyway
    const line = currentById.get(orderItemId);
    line.quantity = quantity;
    // Catalog overhaul Phase 8 (owner decision): the free units follow the
    // new quantity, under the bonus terms frozen on this line at order time -
    // never the product's current ones. A gift line keeps its gift product
    // and recounts it per whole `buy` (2026-12-02); an older line has none.
    Object.assign(line, bonusSnapshotFor(line.bonusTiers, quantity, line.gift?.productId ? line.gift : null));
  }
  const changedExisting = updateItems
    .filter(({ orderItemId }) => !removeIdSet.has(orderItemId))
    .map(({ orderItemId }) => currentById.get(orderItemId));

  // Section: package groups. A dropped group takes its lines with it; a group
  // whose `copies` changed has every one of its lines restated at
  // snapshotQuantity x copies. Nothing here reads the live Advertisement or
  // the live exchange rate - the group's own snapshot is the whole input, so
  // a package edited, expired or deleted since the order was placed reprices
  // to exactly what the pharmacy agreed to.
  const copiesByGroupId = new Map(packageUpdates.map(({ groupId, copies }) => [groupId, copies]));
  const restatedPackageItems = [];
  for (const group of order.orderPackageGroups ?? []) {
    const groupId = group._id.toString();
    if (removedGroupIds.has(groupId)) continue;

    const copies = copiesByGroupId.get(groupId);
    if (copies === undefined || copies === group.copies) continue;

    const unitsByProductId = new Map(
      group.advertisementSnapshot.items.map((item) => [item.productId.toString(), item.quantity])
    );
    for (const line of currentItems) {
      if (line.packageGroupId?.toString() !== groupId) continue;
      const perCopy = unitsByProductId.get(line.productId.toString());
      // A line whose product is no longer in the snapshot cannot happen (the
      // snapshot is what created it), but leaving it untouched is the safe
      // reading if it ever did.
      if (perCopy === undefined) continue;
      line.quantity = perCopy * copies;
      restatedPackageItems.push(line);
    }

    group.copies = copies;
    group.totalPriceUsd =
      Math.round(group.advertisementSnapshot.totalPriceUsd * copies * 100) / 100;
  }
  if (removedGroupIds.size > 0) {
    order.orderPackageGroups = (order.orderPackageGroups ?? []).filter(
      (group) => !removedGroupIds.has(group._id.toString())
    );
  }

  const survivingItems = currentItems.filter(
    (item) =>
      !removeIdSet.has(item._id.toString()) &&
      !(item.packageGroupId && removedGroupIds.has(item.packageGroupId.toString()))
  );

  // New lines get the exact same snapshot pricing as a normal order line
  // (order.service.js's createOrder): the order's captured USD-to-SYP rate, with any
  // active product Offer and the warehouse's manufacturer discount stacked
  // in - a product costs the same whether it's added at checkout or by the
  // warehouse correcting the order afterward.
  let newItems = [];
  if (addItems.length > 0) {
    const productIds = addItems.map((item) => item.productId);
    // The same visibility checkout applies (order.service.js createOrder): a
    // recalled product is isActive:false while still isAvailable.
    const products = await Product.find({
      _id: { $in: productIds },
      warehouseId,
      isAvailable: true,
      ...Product.VISIBLE_TO_PHARMACIES,
    }).session(session).populate('masterProductId');
    products.forEach(applyResolvedIdentity);
    const productById = new Map(products.map((p) => [p._id.toString(), p]));

    const missing = addItems.find((item) => !productById.has(item.productId));
    if (missing) {
      throw ApiError.badRequest(
        'One of the products to add is not available from this warehouse.',
        { productId: missing.productId },
        'PRODUCT_UNAVAILABLE'
      );
    }

    // Priced at the ORDER's captured rate, the one its other lines were priced
    // at and that finalAmountUsd and the delivery charge are derived through
    // (MONEY_FLOW.md section 3) - not today's rate. Today's rate only for an
    // older order that captured none.
    const usdToSyp = order.fx?.rate || (await getRate())?.usdToSyp;
    if (!usdToSyp) {
      throw ApiError.badRequest(
        'Exchange rate is not available yet - items cannot be priced.',
        undefined,
        'EXCHANGE_RATE_UNAVAILABLE'
      );
    }

    const [offers, manufacturerDiscountByName] = await Promise.all([
      Offer.find({
        warehouseId,
        status: 'approved',
        startDate: { $lte: now },
        // A permanent offer has no endDate (isPermanent true, endDate null) and
        // stays live from its start date on.
        $or: [{ isPermanent: true }, { endDate: { $gte: now } }],
        productId: { $in: productIds },
      }).session(session),
      getDiscountMapForWarehouse(warehouseId),
    ]);
    // The one deterministic "offer for this product" (offer.service.js).
    const offerByProductId = offerMapFor(offers);
    const giftById = await loadBonusGifts(products, warehouseId, { session });

    const newItemsData = addItems.map((item) => {
      const product = productById.get(item.productId);
      const offer = offerByProductId.get(item.productId);
      const manufacturerDiscountPercentage = discountPercentageFor(manufacturerDiscountByName, product);

      // The same function createOrder prices its lines with: a lira-priced
      // product is charged its own lira figure, whatever the rate.
      const linePrice = computeProductPrice({
        product,
        offerDiscountPercentage: offer?.discountPercentage,
        manufacturerDiscountPercentage,
        usdToSyp,
      });
      const unitPrice = linePrice.unitSyp;
      const discountPrice = linePrice.finalSyp;
      const discountedPriceUsd = linePrice.finalUsd;
      const savingsUsd = Math.round((linePrice.priceUsd - discountedPriceUsd) * item.quantity * 100) / 100;

      return {
        orderId: order._id,
        productId: product._id,
        productNameAr: product.nameAr,
        productNameEn: product.nameEn,
        manufacturerAr: product.manufacturerAr,
        manufacturerEn: product.manufacturerEn,
        quantity: item.quantity,
        unitPrice,
        discountPrice,
        savingsUsd,
        // A line added now takes the product's bonus as it is now - a
        // running bonus offer's, or a gift in another product while that
        // gift is available - exactly as checkout would (bonusTermsFor).
        ...bonusSnapshotForTerms(bonusTermsFor(product, offer, giftById), item.quantity),
      };
    });
    newItems = await OrderItem.insertMany(newItemsData, { session });
  }

  const allItems = [...survivingItems, ...newItems];
  const totalPrice = allItems.reduce((sum, item) => sum + item.discountPrice * item.quantity, 0);
  // The platform discount and the commission are both rolled up AFTER the
  // advertisement block below, because both now depend on the package
  // discount: the discount is taken on what the pharmacy would otherwise pay,
  // and the commission on what it finally does. See rollUpOrderMoney.

  // Section: package groups reprice from their OWN frozen snapshots. The live
  // Advertisement is deliberately never read here - it may have been retitled,
  // repriced, expired or deleted since, and none of that may reach an order
  // the pharmacy has already placed. Neither is the live exchange rate: the
  // snapshot carries the rate the order was priced through, so a copies change
  // after the lira moves still lands on the agreed package price.
  //
  // Package lines are locked, so their prices are exactly what createOrder
  // wrote; the only thing an edit can change is how many copies they cover.
  let advertisementDiscountAmount = 0;
  const linesByGroupId = new Map();
  for (const line of allItems) {
    if (!line.packageGroupId) continue;
    const key = line.packageGroupId.toString();
    if (!linesByGroupId.has(key)) linesByGroupId.set(key, []);
    linesByGroupId.get(key).push(line);
  }
  for (const group of order.orderPackageGroups ?? []) {
    const groupLinesSyp = (linesByGroupId.get(group._id.toString()) ?? []).reduce(
      (sum, line) => sum + line.discountPrice * line.quantity,
      0
    );
    advertisementDiscountAmount += advertisementDiscountSyp(
      groupLinesSyp,
      packageGroupTotalSyp(group.advertisementSnapshot, group.copies)
    );
  }
  // Keep both mirrors pointing at groups that still exist - a dropped package
  // must not leave its id behind on the order.
  const liveGroups = order.orderPackageGroups ?? [];
  order.advertisementId = liveGroups.length > 0 ? liveGroups[0].advertisementId : null;
  order.advertisementIds = liveGroups.map((group) => group.advertisementId);

  // A discount code the order used is re-applied to the new total on its
  // FROZEN terms (order.model.js's discountCode) - never the live code, which
  // may have been edited, stopped or expired since, and whose use this order
  // already holds. A percentage follows the new total; a fixed amount stays
  // fixed, capped at the total.
  const code = order.discountCode;
  const {
    discountAmount,
    commissionAmount,
    finalPrice,
    preCodeSyp,
    discountCodeSyp,
    platformCompensationSyp,
    repCommission,
    loyaltyDiscountAmount,
    creditUsedSyp,
  } = rollUpOrderMoney({
    subtotalSyp: totalPrice,
    advertisementDiscountSypAmount: advertisementDiscountAmount,
    discountRate: warehouse.discountRate,
    commissionRate: warehouse.commissionRate,
    // The rate frozen when the order was placed - an edit never re-prices the
    // rep's commission at whatever their rate is today - and the same for who
    // gets the warehouse's quarter.
    repCommissionRate: order.repCommission?.rate ?? 0,
    warehouseShareToRep: order.repCommission?.warehouseShareToRep ?? false,
    // The loyalty tiers frozen on the order: a smaller order may drop to a
    // lower tier, never onto today's tiers.
    loyaltyTiers: order.loyaltyTiers ?? [],
    // Never more credit than the order already took; a smaller order hands the
    // difference back to the pharmacy (below).
    creditAvailableSyp: order.creditUsedSyp ?? 0,
    discountCodeTerms: code ? { type: code.type, value: code.value, fundedBy: code.fundedBy } : null,
  });
  const creditReturnedSyp = Math.max(0, (order.creditUsedSyp ?? 0) - creditUsedSyp);

  order.loyaltyDiscountAmount = loyaltyDiscountAmount;
  order.creditUsedSyp = creditUsedSyp;
  order.totalPrice = totalPrice;
  order.discountAmount = discountAmount;
  order.commissionAmount = order.commissionEngine === 'collection_v2' ? 0 : commissionAmount;
  order.repCommission = order.commissionEngine === 'collection_v2' ? null : repCommission;
  if (order.commissionEngine === 'collection_v2') {
    order.collectionCommission = require('./collectionContract.service').repriceSnapshot(order.collectionCommission, finalPrice);
  }
  order.advertisementDiscountAmount = advertisementDiscountAmount;
  order.finalPrice = finalPrice;
  if (code) {
    code.preCodeSyp = preCodeSyp;
    code.discountSyp = discountCodeSyp;
    code.discountUsd = order.fx?.rate ? Math.round((discountCodeSyp / order.fx.rate) * 100) / 100 : null;
    code.platformCompensationSyp = platformCompensationSyp;
  }
  // The frozen USD figure has to move with the SYP total it mirrors, and it is
  // re-derived through the ORDER's own captured rate - the one its lines were
  // priced at - not whatever the rate happens to be on the day of the edit.
  // An order edited before it is delivered stays internally consistent that way.
  if (order.fx?.rate) {
    order.finalAmountUsd = Math.round((finalPrice / order.fx.rate) * 100) / 100;
  }
  order.statusHistory.push({
    status: 'modified',
    changedBy: userId,
    changedAt: now,
    note: ORDER_ITEMS_EDITED_NOTE,
  });
  // Validation and repricing above are complete before existing rows change.
  // All writes, including any returned pharmacy credit, share this session.
  for (const item of [...changedExisting, ...restatedPackageItems]) {
    await item.save({ session });
  }
  if (removeIdSet.size > 0) {
    await OrderItem.deleteMany({ orderId: order._id, _id: { $in: [...removeIdSet] } }, { session });
  }
  if (removedGroupIds.size > 0) {
    await OrderItem.deleteMany({ orderId: order._id, packageGroupId: { $in: [...removedGroupIds] } }, { session });
  }
  if (creditReturnedSyp > 0) {
    await pharmacyCredit.giveBack(
      { pharmacyId: order.pharmacyId, warehouseId: order.warehouseId, orderId: order._id, amountSyp: creditReturnedSyp },
      session
    );
  }
  order.increment();
  if (order.commissionEngine === 'collection_v2') await require('./collectionReturnCredit.service').releaseExcess(
    order, userId, order.finalPrice, `resize:${order._id}:${order.__v}:${order.finalPrice}`, session);
  await order.save({ session });
  return { order, items: allItems };
}

// Section: the warehouse flips this one order's proof-of-delivery requirement
// (order.requiresDeliverySealPhoto - seeded from the warehouse default at
// creation, then per-order). Only this flag is writable here; nothing else on
// the order changes, no status transition, no notification/realtime. IDOR
// guard: scoped to warehouseId, same as every other function in this file.
// Locked once the order is done - a delivered/cancelled order's requirement
// can no longer matter.
async function setDeliverySealRequirement(orderId, warehouseId, requiresDeliverySealPhoto) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  const order = await Order.findOne({ _id: orderId, warehouseId });
  if (!order) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  if (order.status === 'delivered' || order.status === 'cancelled') {
    throw ApiError.badRequest(
      'This order is closed - its delivery seal requirement can no longer be changed.',
      undefined,
      'ORDER_SEAL_REQUIREMENT_LOCKED'
    );
  }

  order.requiresDeliverySealPhoto = Boolean(requiresDeliverySealPhoto);
  await order.save();
  return order;
}

module.exports = {
  listOrdersForWarehouse,
  advanceOrderStatus,
  autoDeliverStaleOrders,
  AUTO_DELIVER_AFTER_MS,
  getOrderDetailForWarehouse,
  updateOrderItems,
  setDeliverySealRequirement,
};
