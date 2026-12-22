const { asyncHandler } = require('../utils/asyncHandler');
const warehouseOrderService = require('../services/warehouseOrder.service');
const warehouseOrderViewModel = require('../viewmodels/warehouseOrder.viewmodel');
const { parseCursorQuery, parseNumericCursor, paginationMeta } = require('../utils/pagination');

const WAREHOUSE_ORDERS_DEFAULT_LIMIT = 20;

const { loadWarehouseOrThrow } = require('../utils/loadWarehouse');

const list = asyncHandler(async (req, res) => {
  const warehouse = await loadWarehouseOrThrow(req.user._id);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const { limit, after } = parseCursorQuery(req.query, WAREHOUSE_ORDERS_DEFAULT_LIMIT);
  const cursor = parseNumericCursor(after);

  const { rows, hasMore, nextCursor } = await warehouseOrderService.listOrdersForWarehouse(
    warehouse._id,
    status,
    { limit, after: cursor }
  );
  res.json({
    success: true,
    ...warehouseOrderViewModel.toWarehouseOrdersResponse(rows),
    pagination: paginationMeta(hasMore, nextCursor),
  });
});

const getDetail = asyncHandler(async (req, res) => {
  const warehouse = await loadWarehouseOrThrow(req.user._id);
  const detail = await warehouseOrderService.getOrderDetailForWarehouse(req.params.id, warehouse._id);
  res.json({
    success: true,
    ...warehouseOrderViewModel.toWarehouseOrderDetailResponse(detail),
  });
});

const advance = asyncHandler(async (req, res) => {
  const warehouse = await loadWarehouseOrThrow(req.user._id);
  const order = await warehouseOrderService.advanceOrderStatus(
    req.params.id,
    warehouse._id,
    req.user._id,
    req.body ?? {}
  );
  res.json({
    success: true,
    message: 'Order status updated.',
    ...warehouseOrderViewModel.toWarehouseOrderStatusResponse(order),
  });
});

const updateItems = asyncHandler(async (req, res) => {
  const warehouse = await loadWarehouseOrThrow(req.user._id);
  const { order, items, pharmacy, hasReturn } = await warehouseOrderService.updateOrderItems(
    req.params.id,
    warehouse._id,
    req.user._id,
    req.body
  );
  res.json({
    success: true,
    message: 'Order items updated.',
    ...warehouseOrderViewModel.toWarehouseOrderDetailResponse({ order, items, pharmacy, hasReturn }),
  });
});

// The warehouse's answer to a pharmacy's credit request:
// { decision: 'approve' | 'cash' } (paymentTerms.service.js).
const decidePaymentTerms = asyncHandler(async (req, res) => {
  const warehouse = await loadWarehouseOrThrow(req.user._id);
  await require('../services/paymentTerms.service').decide(
    req.params.id, warehouse._id, req.user._id, req.body?.decision
  );
  const detail = await warehouseOrderService.getOrderDetailForWarehouse(req.params.id, warehouse._id);
  res.json({ success: true, message: 'Payment terms updated.', ...warehouseOrderViewModel.toWarehouseOrderDetailResponse(detail) });
});

// Section: the warehouse turns this one order's seal-photo requirement on/off
// from the order-detail screen. Own-warehouse only (resolved from the JWT).
const setDeliverySealRequirement = asyncHandler(async (req, res) => {
  if (typeof req.body.requiresDeliverySealPhoto !== 'boolean') {
    throw ApiError.badRequest(
      'requiresDeliverySealPhoto must be true or false.',
      undefined,
      'INVALID_SEAL_REQUIREMENT'
    );
  }
  const warehouse = await loadWarehouseOrThrow(req.user._id);
  const order = await warehouseOrderService.setDeliverySealRequirement(
    req.params.id,
    warehouse._id,
    req.body.requiresDeliverySealPhoto
  );
  res.json({
    success: true,
    message: 'Delivery seal requirement updated.',
    order: { id: order._id, requiresDeliverySealPhoto: order.requiresDeliverySealPhoto },
  });
});

module.exports = { list, getDetail, advance, updateItems, decidePaymentTerms, setDeliverySealRequirement };
