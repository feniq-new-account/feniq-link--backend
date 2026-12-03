// A bonus paid in another product ("buy 6 Calcicar, get 1 New Crepe Cure",
// owner 2026-12-02): the catalog payload, the cart's BONUS_CHANGED check, the
// order line, the warehouse's edit, cancelling, returns, and the product form.
// Rules: earned per whole `buy` only; suspended while the gift is unavailable;
// never charged; not returnable; older orders and app builds untouched.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-order-gift-bonus-tests-000000';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const { startMemoryMongo, stopMemoryMongo, syncIndexes } = require('./helpers/mongo');

const User = require('../src/models/user.model');
const Pharmacy = require('../src/models/pharmacy.model');
const Warehouse = require('../src/models/warehouse.model');
const Product = require('../src/models/product.model');
const Offer = require('../src/models/offer.model');
const Order = require('../src/models/order.model');
const OrderItem = require('../src/models/orderItem.model');
const ExchangeRate = require('../src/models/exchangeRate.model');

const orderService = require('../src/services/order.service');
const warehouseOrderService = require('../src/services/warehouseOrder.service');
const productService = require('../src/services/product.service');
const warehouseProductService = require('../src/services/warehouseProduct.service');
const returnService = require('../src/services/return.service');
const { computeCredit } = require('../src/services/returnCredit.service');
const productViewModel = require('../src/viewmodels/product.viewmodel');
const orderViewModel = require('../src/viewmodels/order.viewmodel');
const warehouseOrderViewModel = require('../src/viewmodels/warehouseOrder.viewmodel');
const warehouseProductViewModel = require('../src/viewmodels/warehouseProduct.viewmodel');

const RATE = 100;
const ids = {};

const expectCode = (code) => (err) => {
  assert.strictEqual(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
  return true;
};

let seq = 0;
async function product({ bonuses = [], bonusProductId = null, price = 2, warehouseId = ids.warehouse, ...rest } = {}) {
  seq += 1;
  return Product.create({
    warehouseId,
    nameAr: `دواء ${seq}`,
    nameEn: `Drug ${seq}`,
    manufacturerAr: 'ابن سينا',
    price,
    unitAr: 'علبة',
    unitEn: 'box',
    bonuses,
    bonusProductId,
    isAvailable: true,
    isActive: true,
    ...rest,
  });
}

// "6+1 <gift>": a fresh main product and a fresh gift for each test.
async function giftPair({ tiers = [{ buy: 6, free: 1 }], mainPrice = 2, giftPrice = 1 } = {}) {
  const gift = await product({ price: giftPrice, nameAr: `نيو كريب كيور ${seq}`, nameEn: `New Crepe Cure ${seq}` });
  const main = await product({ price: mainPrice, bonuses: tiers, bonusProductId: gift._id });
  return { main, gift };
}

async function order(lines) {
  const result = await orderService.createOrder({
    userId: ids.pharmacyUser,
    pharmacyId: ids.pharmacy,
    warehouseId: ids.warehouse,
    items: lines,
    notes: null,
    idempotencyKey: null,
    rateUsed: RATE,
  });
  return result._id ?? result.order?._id;
}

async function catalogRow(productId) {
  const { items } = await productService.listWarehouseProducts(ids.warehouse, { limit: 100 });
  const { products } = productViewModel.toProductListResponse(items, RATE);
  return products.find((p) => String(p.id) === String(productId));
}

test.before(async () => {
  await startMemoryMongo({ dbName: 'feniq-order-gift-bonus-test' });
  await syncIndexes(Order, OrderItem, Product);
  await ExchangeRate.create({ _id: 'singleton', usdToSyp: RATE, source: 'manual' });
  const [phUser, whUser, otherUser] = await User.create([
    { name: 'Ph', phone: '0931001401', role: 'pharmacy', status: 'active' },
    { name: 'WH', phone: '0941001401', role: 'warehouse', status: 'active' },
    { name: 'WH2', phone: '0941001402', role: 'warehouse', status: 'active' },
  ]);
  ids.pharmacyUser = phUser._id;
  ids.warehouseUser = whUser._id;
  ids.pharmacy = (
    await Pharmacy.create({
      userId: phUser._id, nameAr: 'ص', nameEn: 'Pharmacy', ownerName: 'O',
      address: 'a', city: 'Latakia', areaType: 'city', phone: '0931001401', addedBy: 'self',
    })
  )._id;
  ids.warehouse = (
    await Warehouse.create({
      userId: whUser._id, nameAr: 'م', nameEn: 'Warehouse', address: 'r', city: 'Latakia',
      phone: '0941001401', deliveryType: 'self', isActive: true, discountRate: 0, commissionRate: 0,
    })
  )._id;
  ids.otherWarehouse = (
    await Warehouse.create({
      userId: otherUser._id, nameAr: 'م2', nameEn: 'Other', address: 'r', city: 'Latakia',
      phone: '0941001402', deliveryType: 'self', isActive: true, discountRate: 0, commissionRate: 0,
    })
  )._id;
});

test.after(async () => {
  await stopMemoryMongo();
});

// ---------------------------------------------------------------------------
// The catalog (what the pharmacist's cart starts from)
// ---------------------------------------------------------------------------

test('catalog: a gift bonus is sent as giftBonus, never as the product\'s own `bonuses`', async () => {
  const { main, gift } = await giftPair();
  const row = await catalogRow(main._id);
  assert.deepStrictEqual(row.bonuses, [], 'an older build reads `bonuses` as free units of this product');
  assert.deepStrictEqual(row.regularBonuses, []);
  assert.strictEqual(String(row.giftBonus.productId), String(gift._id));
  assert.strictEqual(row.giftBonus.nameAr, gift.nameAr);
  assert.deepStrictEqual(row.giftBonus.tiers, [{ buy: 6, free: 1 }]);
  // A same-product bonus is exactly as before.
  const plain = await product({ bonuses: [{ buy: 10, free: 1 }] });
  const plainRow = await catalogRow(plain._id);
  assert.deepStrictEqual(plainRow.bonuses, [{ buy: 10, free: 1 }]);
  assert.strictEqual(plainRow.giftBonus, null);
});

test('catalog: a gift that ran out, was hidden or switched off suspends the bonus; the product still sells', async () => {
  for (const change of [
    { manuallyDisabled: true, isAvailable: false },
    { hiddenByWarehouse: true },
    { isActive: false, deactivatedBy: 'admin' },
  ]) {
    const { main, gift } = await giftPair();
    await Product.updateOne({ _id: gift._id }, { $set: change });
    const row = await catalogRow(main._id);
    assert.ok(row, 'the main product is still listed');
    assert.strictEqual(row.isAvailable, true);
    assert.deepStrictEqual(row.bonuses, [], JSON.stringify(change));
    assert.strictEqual(row.giftBonus, null, JSON.stringify(change));
    // Back in stock: the bonus is back on its own.
    await Product.updateOne(
      { _id: gift._id },
      { $set: { manuallyDisabled: false, isAvailable: true, hiddenByWarehouse: false, isActive: true, deactivatedBy: null } }
    );
    assert.ok((await catalogRow(main._id)).giftBonus);
  }
});

test('catalog: a gift id pointing at another warehouse\'s product is never handed out', async () => {
  const foreign = await product({ warehouseId: ids.otherWarehouse });
  const main = await product({ bonuses: [{ buy: 6, free: 1 }], bonusProductId: foreign._id });
  const row = await catalogRow(main._id);
  assert.strictEqual(row.giftBonus, null);
  assert.deepStrictEqual(row.bonuses, []);
});

// ---------------------------------------------------------------------------
// The order line
// ---------------------------------------------------------------------------

test('order: per whole 6 only - 5 earns nothing, 6 and 11 earn 1, 12 earns 2; never charged', async () => {
  const { main, gift } = await giftPair({ mainPrice: 1.29 });
  for (const [quantity, expected] of [[5, 0], [6, 1], [11, 1], [12, 2]]) {
    const orderId = await order([{ productId: String(main._id), quantity }]);
    const line = await OrderItem.findOne({ orderId }).lean();
    assert.strictEqual(line.quantity, quantity);
    assert.strictEqual(line.freeQuantity, 0, 'freeQuantity only ever counts this line\'s own product');
    assert.strictEqual(String(line.gift.productId), String(gift._id));
    assert.strictEqual(line.gift.nameAr, gift.nameAr);
    assert.strictEqual(line.gift.quantity, expected, `${quantity} units`);
    assert.deepStrictEqual(line.bonusTiers, [{ buy: 6, free: 1 }]);
    const stored = await Order.findById(orderId).lean();
    assert.strictEqual(stored.totalPrice, quantity * 129, 'the gift is not on the bill');
    assert.strictEqual(stored.finalPrice, quantity * 129);
  }
});

test('order: several tiers - the highest one reached, per whole multiple of it', async () => {
  const { main } = await giftPair({ tiers: [{ buy: 6, free: 1 }, { buy: 12, free: 3 }] });
  const orderId = await order([{ productId: String(main._id), quantity: 25 }]);
  const line = await OrderItem.findOne({ orderId }).lean();
  assert.strictEqual(line.gift.quantity, 6, '25 -> tier 12+3 -> 2 x 3');
  assert.deepStrictEqual(line.bonusApplied, { buy: 12, free: 3 });
});

test('order: an unavailable gift means no bonus at all on the line', async () => {
  const { main, gift } = await giftPair();
  await Product.updateOne({ _id: gift._id }, { $set: { manuallyDisabled: true, isAvailable: false } });
  const orderId = await order([{ productId: String(main._id), quantity: 12 }]);
  const line = await OrderItem.findOne({ orderId }).lean();
  assert.strictEqual(line.gift, null);
  assert.strictEqual(line.freeQuantity, 0, 'never falls back to free units of the product itself');
  assert.deepStrictEqual(line.bonusTiers, []);
});

test('order: a running bonus offer replaces the gift with its own same-product bonus', async () => {
  const { main } = await giftPair();
  await Offer.create({
    warehouseId: ids.warehouse, productId: main._id, titleAr: 'ع', titleEn: 'o', offerType: 'bonus',
    discountPercentage: 0, bonuses: [{ buy: 10, free: 2 }],
    startDate: new Date(Date.now() - 86400000), endDate: new Date(Date.now() + 86400000), status: 'approved',
  });
  const orderId = await order([{ productId: String(main._id), quantity: 10 }]);
  const line = await OrderItem.findOne({ orderId }).lean();
  assert.strictEqual(line.gift, null);
  assert.strictEqual(line.freeQuantity, 2);
});

test('order detail (pharmacist and warehouse): the gift is its own field, freeQuantity stays 0', async () => {
  const { main, gift } = await giftPair();
  const orderId = await order([{ productId: String(main._id), quantity: 6 }]);
  const pharmacyView = await orderService.getOrderForPharmacy(String(orderId), ids.pharmacy);
  const detail = orderViewModel.toOrderDetailResponse(pharmacyView.order, pharmacyView.warehouse, pharmacyView.items);
  const item = detail.order.items[0];
  assert.strictEqual(item.freeQuantity, 0);
  assert.deepStrictEqual(
    { ...item.gift, productId: String(item.gift.productId) },
    { productId: String(gift._id), nameAr: gift.nameAr, nameEn: gift.nameEn, quantity: 1 }
  );
  const warehouseView = await warehouseOrderService.getOrderDetailForWarehouse(String(orderId), ids.warehouse);
  const whDetail = warehouseOrderViewModel.toWarehouseOrderDetailResponse(warehouseView);
  assert.strictEqual(whDetail.order.items[0].gift.quantity, 1);
  assert.strictEqual(whDetail.order.items[0].gift.nameAr, gift.nameAr);
});

// ---------------------------------------------------------------------------
// The cart's check (BONUS_CHANGED)
// ---------------------------------------------------------------------------

test('cart: a new build that showed the gift orders; one that showed none is asked to confirm', async () => {
  const { main, gift } = await giftPair();
  const shown = { productId: String(gift._id), tiers: [{ buy: 6, free: 1 }] };
  const orderId = await order([
    { productId: String(main._id), quantity: 6, displayedBonuses: [], displayedGiftBonus: shown },
  ]);
  assert.strictEqual((await OrderItem.findOne({ orderId }).lean()).gift.quantity, 1);

  await assert.rejects(
    order([{ productId: String(main._id), quantity: 6, displayedBonuses: [], displayedGiftBonus: null }]),
    (err) => {
      assert.strictEqual(err.code, 'BONUS_CHANGED');
      const problem = err.details.problems[0];
      assert.deepStrictEqual(problem.currentBonuses, []);
      assert.strictEqual(String(problem.currentGiftBonus.productId), String(gift._id));
      assert.deepStrictEqual(problem.currentGiftBonus.tiers, [{ buy: 6, free: 1 }]);
      return true;
    }
  );
});

test('cart: the gift ran out after the cart showed it -> BONUS_CHANGED with no gift now', async () => {
  const { main, gift } = await giftPair();
  await Product.updateOne({ _id: gift._id }, { $set: { manuallyDisabled: true, isAvailable: false } });
  await assert.rejects(
    order([
      {
        productId: String(main._id),
        quantity: 6,
        displayedBonuses: [],
        displayedGiftBonus: { productId: String(gift._id), tiers: [{ buy: 6, free: 1 }] },
      },
    ]),
    (err) => {
      assert.strictEqual(err.code, 'BONUS_CHANGED');
      assert.strictEqual(err.details.problems[0].currentGiftBonus, null);
      return true;
    }
  );
});

test('cart: the warehouse switched the gift to another product -> BONUS_CHANGED', async () => {
  const { main, gift } = await giftPair();
  const other = await product();
  await Product.updateOne({ _id: main._id }, { $set: { bonusProductId: other._id } });
  await assert.rejects(
    order([
      {
        productId: String(main._id),
        quantity: 6,
        displayedBonuses: [],
        displayedGiftBonus: { productId: String(gift._id), tiers: [{ buy: 6, free: 1 }] },
      },
    ]),
    expectCode('BONUS_CHANGED')
  );
});

test('cart: an older build (no displayedGiftBonus, `bonuses` [] as it was shown) is not refused, and gets the gift', async () => {
  const { main } = await giftPair();
  const orderId = await order([{ productId: String(main._id), quantity: 12, displayedBonuses: [] }]);
  assert.strictEqual((await OrderItem.findOne({ orderId }).lean()).gift.quantity, 2);
});

test('cart (API): the gift the cart showed is accepted, a malformed one is refused', async () => {
  const http = require('node:http');
  const jwt = require('jsonwebtoken');
  const app = require('../src/app');
  const env = require('../src/config/env');
  const { main, gift } = await giftPair();
  const token = jwt.sign({ sub: String(ids.pharmacyUser) }, env.jwtSecret, { expiresIn: '1h' });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const post = async (item) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/orders`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ warehouseId: String(ids.warehouse), items: [item], rateUsed: RATE }),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    for (const bad of [{ productId: 'x', tiers: [{ buy: 6, free: 1 }] }, { productId: String(gift._id), tiers: [] }, 'gift']) {
      const refused = await post({ productId: String(main._id), quantity: 6, displayedGiftBonus: bad });
      assert.strictEqual(refused.status, 400, JSON.stringify(bad));
      assert.strictEqual(refused.body.code ?? refused.body.error?.code, 'INVALID_BONUS', JSON.stringify(refused.body));
    }
    const placed = await post({
      productId: String(main._id),
      quantity: 6,
      displayedBonuses: [],
      displayedGiftBonus: { productId: String(gift._id), tiers: [{ buy: 6, free: 1 }] },
    });
    assert.strictEqual(placed.status, 201, JSON.stringify(placed.body));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// The warehouse's edit before approval
// ---------------------------------------------------------------------------

test('warehouse edit: the gift is recounted from the frozen terms, whatever the product says now', async () => {
  const { main, gift } = await giftPair();
  const orderId = await order([{ productId: String(main._id), quantity: 6 }]);
  // After ordering: the warehouse changes the bonus, and the gift runs out.
  await Product.updateOne({ _id: main._id }, { $set: { bonuses: [{ buy: 2, free: 1 }], bonusProductId: null } });
  await Product.updateOne({ _id: gift._id }, { $set: { manuallyDisabled: true, isAvailable: false } });
  const line = await OrderItem.findOne({ orderId }).lean();
  await warehouseOrderService.updateOrderItems(String(orderId), ids.warehouse, ids.warehouseUser, {
    updateItems: [{ orderItemId: String(line._id), quantity: 18 }],
  });
  const edited = await OrderItem.findById(line._id).lean();
  assert.strictEqual(edited.quantity, 18);
  assert.strictEqual(edited.freeQuantity, 0);
  assert.strictEqual(String(edited.gift.productId), String(gift._id), 'the gift the pharmacy ordered under');
  assert.strictEqual(edited.gift.quantity, 3, '18 -> 3 x (6+1)');
  // Down below one whole 6: no gift units, terms kept for a later edit.
  await warehouseOrderService.updateOrderItems(String(orderId), ids.warehouse, ids.warehouseUser, {
    updateItems: [{ orderItemId: String(line._id), quantity: 4 }],
  });
  const lowered = await OrderItem.findById(line._id).lean();
  assert.strictEqual(lowered.gift.quantity, 0);
  assert.deepStrictEqual(lowered.bonusTiers, [{ buy: 6, free: 1 }]);
  const stored = await Order.findById(orderId).lean();
  assert.strictEqual(stored.totalPrice, 4 * 200, 'only the charged units are priced');
});

test('warehouse edit: a product it adds takes the gift as it is now', async () => {
  const filler = await product();
  const { main, gift } = await giftPair();
  const orderId = await order([{ productId: String(filler._id), quantity: 1 }]);
  await warehouseOrderService.updateOrderItems(String(orderId), ids.warehouse, ids.warehouseUser, {
    addItems: [{ productId: String(main._id), quantity: 12 }],
  });
  const added = await OrderItem.findOne({ orderId, productId: main._id }).lean();
  assert.strictEqual(String(added.gift.productId), String(gift._id));
  assert.strictEqual(added.gift.quantity, 2);
  assert.strictEqual(added.freeQuantity, 0);
});

test('old orders are untouched: a line from before gifts has none, and an edit keeps it that way', async () => {
  const p = await product({ bonuses: [{ buy: 10, free: 1 }] });
  const orderId = await order([{ productId: String(p._id), quantity: 10 }]);
  // As a line written before this field existed reads.
  await OrderItem.collection.updateOne({ orderId }, { $unset: { gift: '' } });
  const line = await OrderItem.findOne({ orderId }).lean();
  assert.strictEqual(line.gift, undefined);
  const pharmacyView = await orderService.getOrderForPharmacy(String(orderId), ids.pharmacy);
  const detail = orderViewModel.toOrderDetailResponse(pharmacyView.order, pharmacyView.warehouse, pharmacyView.items);
  assert.strictEqual(detail.order.items[0].gift, null);
  assert.strictEqual(detail.order.items[0].freeQuantity, 1);

  await warehouseOrderService.updateOrderItems(String(orderId), ids.warehouse, ids.warehouseUser, {
    updateItems: [{ orderItemId: String(line._id), quantity: 25 }],
  });
  const edited = await OrderItem.findById(line._id).lean();
  assert.strictEqual(edited.freeQuantity, 3, 'same-product bonus, proportional, as before');
  assert.strictEqual(edited.gift ?? null, null);
});

// ---------------------------------------------------------------------------
// Cancelling and returns
// ---------------------------------------------------------------------------

test('cancel: an order with a gift line cancels like any other, the line left as it was', async () => {
  const { main } = await giftPair();
  const orderId = await order([{ productId: String(main._id), quantity: 12 }]);
  await orderService.cancelOrder(String(orderId), ids.pharmacy, ids.pharmacyUser);
  assert.strictEqual((await Order.findById(orderId).lean()).status, 'cancelled');
  const line = await OrderItem.findOne({ orderId }).lean();
  assert.strictEqual(line.gift.quantity, 2);
});

test('return: only the charged units can be returned, credited at their price - the gift is not', async () => {
  const { main } = await giftPair();
  const orderId = await order([{ productId: String(main._id), quantity: 6 }]);
  await Order.updateOne(
    { _id: orderId },
    {
      $set: { status: 'delivered' },
      $push: { statusHistory: { status: 'delivered', changedBy: ids.pharmacyUser, changedAt: new Date() } },
    }
  );
  const line = await OrderItem.findOne({ orderId }).lean();
  await assert.rejects(
    returnService.createReturn({
      pharmacyId: ids.pharmacy,
      orderId: String(orderId),
      items: [{ orderItemId: String(line._id), quantity: 7, reasonType: 'damaged' }],
    }),
    expectCode('RETURN_QUANTITY_EXCEEDS_ORDERED')
  );
  const { returnRequest } = await returnService.createReturn({
    pharmacyId: ids.pharmacy,
    orderId: String(orderId),
    items: [{ orderItemId: String(line._id), quantity: 6, reasonType: 'damaged' }],
  });
  const storedOrder = await Order.findById(orderId).lean();
  const { creditSyp } = computeCredit({
    order: storedOrder,
    orderItems: [line],
    returnItems: returnRequest.items,
  });
  assert.strictEqual(creditSyp, storedOrder.finalPrice, 'the 6 paid units, nothing for the gift');
});

// ---------------------------------------------------------------------------
// The warehouse's product form
// ---------------------------------------------------------------------------

test('product form: set, keep, refuse and clear the gift', async () => {
  const gift = await product();
  const main = await product({ bonuses: [{ buy: 6, free: 1 }] });

  const updated = await warehouseProductService.updateProduct(String(main._id), ids.warehouse, ids.warehouseUser, {
    bonusProductId: String(gift._id),
  });
  assert.strictEqual(String(updated.bonusProductId), String(gift._id));
  const payload = warehouseProductViewModel.toProductResponse(updated).product;
  assert.strictEqual(payload.bonusProduct.nameAr, gift.nameAr);
  assert.strictEqual(payload.bonusProduct.isAvailable, true);

  // A tiers-only edit keeps the gift.
  const kept = await warehouseProductService.updateProduct(String(main._id), ids.warehouse, ids.warehouseUser, {
    bonuses: [{ buy: 12, free: 3 }],
  });
  assert.strictEqual(String(kept.bonusProductId), String(gift._id));

  // Another warehouse's product, or nonsense: refused, nothing changes.
  const foreign = await product({ warehouseId: ids.otherWarehouse });
  for (const bad of [String(foreign._id), 'not-an-id', String(new mongoose.Types.ObjectId())]) {
    await assert.rejects(
      warehouseProductService.updateProduct(String(main._id), ids.warehouse, ids.warehouseUser, { bonusProductId: bad }),
      expectCode('INVALID_BONUS_PRODUCT')
    );
  }
  // The product itself is "this product".
  const self = await warehouseProductService.updateProduct(String(main._id), ids.warehouse, ids.warehouseUser, {
    bonusProductId: String(main._id),
  });
  assert.strictEqual(self.bonusProductId, null);

  // No tiers left: the gift goes with them.
  await warehouseProductService.updateProduct(String(main._id), ids.warehouse, ids.warehouseUser, {
    bonusProductId: String(gift._id),
  });
  const cleared = await warehouseProductService.updateProduct(String(main._id), ids.warehouse, ids.warehouseUser, {
    bonuses: [],
  });
  assert.strictEqual(cleared.bonusProductId, null);
});

test('product list: the warehouse sees which gift, and whether it can be handed out now', async () => {
  const { main, gift } = await giftPair();
  await Product.updateOne({ _id: gift._id }, { $set: { manuallyDisabled: true, isAvailable: false } });
  const { rows } = await warehouseProductService.searchPaginatedProductsForWarehouse(ids.warehouse, {
    q: main.nameAr,
    limit: 5,
  });
  const { products } = warehouseProductViewModel.toProductListResponse(rows);
  const row = products.find((p) => String(p.id) === String(main._id));
  assert.strictEqual(String(row.bonusProductId), String(gift._id));
  assert.strictEqual(row.bonusProduct.nameAr, gift.nameAr);
  assert.strictEqual(row.bonusProduct.isAvailable, false);
});

// ---------------------------------------------------------------------------
// Follow-ups from the money review
// ---------------------------------------------------------------------------

test('money: with real discount and commission rates, a gift changes no figure of the order', async () => {
  await Warehouse.updateOne({ _id: ids.warehouse }, { $set: { discountRate: 4, commissionRate: 5 } });
  try {
    const { main } = await giftPair({ mainPrice: 1.29 });
    const plain = await product({ price: 1.29 });
    const withGift = await Order.findById(await order([{ productId: String(main._id), quantity: 12 }])).lean();
    const without = await Order.findById(await order([{ productId: String(plain._id), quantity: 12 }])).lean();
    for (const field of ['totalPrice', 'discountAmount', 'commissionAmount', 'finalPrice', 'advertisementDiscountAmount']) {
      assert.strictEqual(withGift[field], without[field], field);
    }
    assert.deepStrictEqual(withGift.repCommission ?? null, without.repCommission ?? null);
    assert.ok(withGift.discountAmount > 0 && withGift.commissionAmount > 0, 'the rates really applied');
    assert.strictEqual((await OrderItem.findOne({ orderId: withGift._id }).lean()).gift.quantity, 2);
  } finally {
    await Warehouse.updateOne({ _id: ids.warehouse }, { $set: { discountRate: 0, commissionRate: 0 } });
  }
});

test('warehouse edit: an added product takes a running bonus offer, as checkout does', async () => {
  const filler = await product();
  const { main } = await giftPair();
  await Offer.create({
    warehouseId: ids.warehouse, productId: main._id, titleAr: 'ع', titleEn: 'o', offerType: 'bonus',
    discountPercentage: 0, bonuses: [{ buy: 10, free: 3 }],
    startDate: new Date(Date.now() - 86400000), endDate: new Date(Date.now() + 86400000), status: 'approved',
  });
  const orderId = await order([{ productId: String(filler._id), quantity: 1 }]);
  await warehouseOrderService.updateOrderItems(String(orderId), ids.warehouse, ids.warehouseUser, {
    addItems: [{ productId: String(main._id), quantity: 10 }],
  });
  const added = await OrderItem.findOne({ orderId, productId: main._id }).lean();
  assert.strictEqual(added.gift, null);
  assert.strictEqual(added.freeQuantity, 3);
  assert.strictEqual(added.discountPrice, 200, 'the price is untouched by the bonus offer');
});

test('offers tab: a discount offer on a gift product carries the gift, a bonus offer does not', async () => {
  const offerService = require('../src/services/offer.service');
  const offerViewModel = require('../src/viewmodels/offer.viewmodel');
  const { main, gift } = await giftPair();
  await Offer.create({
    warehouseId: ids.warehouse, productId: main._id, titleAr: 'حسم', titleEn: 'off', offerType: 'discount',
    discountPercentage: 10, isPermanent: true, endDate: null,
    startDate: new Date(Date.now() - 86400000), status: 'approved',
  });
  const { rows } = await offerService.listActiveOffers({ limit: 100 });
  const { offers } = offerViewModel.toActiveOffersResponse(rows, RATE);
  const row = offers.find((o) => String(o.productId) === String(main._id));
  assert.strictEqual(String(row.giftBonus.productId), String(gift._id));
  assert.deepStrictEqual(row.regularBonuses, []);
});

test('a bonus offer with the same tiers as a gift is a real change, not OFFER_BONUS_UNCHANGED', async () => {
  const warehouseOfferService = require('../src/services/warehouseOffer.service');
  const { main } = await giftPair();
  const created = await warehouseOfferService.createOffer(ids.warehouse, {
    productId: String(main._id), titleAr: 'ع', titleEn: 'o', offerType: 'bonus', bonuses: '6+1',
    startDate: new Date(Date.now() - 86400000).toISOString(),
    endDate: new Date(Date.now() + 86400000).toISOString(),
  });
  assert.ok(created);
});
