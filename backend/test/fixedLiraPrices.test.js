// Fixed lira prices (owner's decision, 2026-12-01/02).
//
// A price a warehouse gives in lira stays exactly that lira figure - it never
// moves with the dollar. A price given in dollars stays dollars and is
// converted at the day's rate, as before. Packages priced in lira likewise.
// Orders already placed never move either way.
//
// The incident this protects against: 330 SYP imported at 159.875 was stored
// as $2.06, which the next day (and even the same day) showed as 329 SYP.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-fixed-lira-prices-000000';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');

const { startMemoryMongo, stopMemoryMongo, syncIndexes } = require('./helpers/mongo');

const User = require('../src/models/user.model');
const Pharmacy = require('../src/models/pharmacy.model');
const Warehouse = require('../src/models/warehouse.model');
const Product = require('../src/models/product.model');
const ProductCatalog = require('../src/models/productCatalog.model');
const Manufacturer = require('../src/models/manufacturer.model');
const Order = require('../src/models/order.model');
const OrderItem = require('../src/models/orderItem.model');
const Offer = require('../src/models/offer.model');
const Advertisement = require('../src/models/advertisement.model');
const ExchangeRate = require('../src/models/exchangeRate.model');
const WarehouseProductAlias = require('../src/models/warehouseProductAlias.model');
const ImportColumnMapping = require('../src/models/importColumnMapping.model');

const orderService = require('../src/services/order.service');
const warehouseOrderService = require('../src/services/warehouseOrder.service');
const warehouseProductService = require('../src/services/warehouseProduct.service');
const warehouseAdvertisementService = require('../src/services/warehouseAdvertisement.service');
const productViewModel = require('../src/viewmodels/product.viewmodel');
const advertisementViewModel = require('../src/viewmodels/advertisement.viewmodel');
const warehouseAdvertisementViewModel = require('../src/viewmodels/warehouseAdvertisement.viewmodel');
const { importProductsFromExcel } = warehouseProductService;
const productPrice = require('../src/utils/productPrice');

const ids = {};

async function setRate(usdToSyp) {
  await ExchangeRate.findByIdAndUpdate(
    'singleton',
    { usdToSyp, source: 'manual', lastUpdated: new Date(), manualOverride: true },
    { upsert: true, new: true }
  );
}

async function xlsx(rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Sheet1');
  rows.forEach((row) => sheet.addRow(row));
  return { buffer: await workbook.xlsx.writeBuffer(), originalname: 'prices.xlsx' };
}

function placeOrder(items, extra = {}) {
  return orderService.createOrder({
    userId: ids.pharmacyUser,
    pharmacyId: ids.pharmacy,
    warehouseId: ids.warehouse,
    items,
    notes: null,
    ...extra,
  });
}

// One catalog card exactly as the pharmacist's catalog serializes it.
function catalogCard(product, usdToSyp, { offer = null } = {}) {
  return productViewModel.toProductListResponse([{ product, offer, manufacturerDiscountPercentage: null }], usdToSyp)
    .products[0];
}

test.before(async () => {
  await startMemoryMongo({ dbName: 'feniq-fixed-lira-prices-test' });
  await syncIndexes(Order, Product, ProductCatalog, Manufacturer, WarehouseProductAlias, ImportColumnMapping);

  const [phUser, whUser] = await User.create([
    { name: 'Ph', phone: '0931002201', role: 'pharmacy', status: 'active' },
    { name: 'WH', phone: '0941002201', role: 'warehouse', status: 'active' },
  ]);
  ids.pharmacyUser = phUser._id;
  ids.whUser = whUser._id;

  const pharmacy = await Pharmacy.create({
    userId: phUser._id, nameAr: 'ص', nameEn: 'Pharmacy', ownerName: 'O',
    address: 'a', city: 'Latakia', areaType: 'city', phone: '0931002201', addedBy: 'self',
  });
  ids.pharmacy = pharmacy._id;

  // Platform discount and commission zeroed: these tests are about the line
  // prices, not the roll-up.
  const warehouse = await Warehouse.create({
    userId: whUser._id, nameAr: 'م', nameEn: 'Warehouse', address: 'r', city: 'Latakia',
    phone: '0941002201', deliveryType: 'self', isActive: true, discountRate: 0, commissionRate: 0,
  });
  ids.warehouse = warehouse._id;

  ids.bottle = await ProductCatalog.create({ nameAr: 'ببرونة زجاج 240 مل', manufacturerAr: 'THF' });
  ids.vitamin = await ProductCatalog.create({ nameAr: 'فيتامين سي 1000', manufacturerAr: 'باير' });

  await setRate(159.875);
});

test.after(async () => {
  await stopMemoryMongo();
});

test.afterEach(async () => {
  await Promise.all([
    Order.deleteMany({}),
    OrderItem.deleteMany({}),
    Offer.deleteMany({}),
    Advertisement.deleteMany({}),
    Product.deleteMany({}),
  ]);
  await setRate(159.875);
});

async function liraProduct(priceSyp, extra = {}) {
  return Product.create({
    warehouseId: ids.warehouse, nameAr: 'ليرة', nameEn: 'Lira product', manufacturerAr: 'شركة',
    price: productPrice.round2(priceSyp / 159.875), priceCurrency: 'SYP', priceSyp,
    unitAr: 'علبة', unitEn: 'box', isAvailable: true, isActive: true, ...extra,
  });
}

async function dollarProduct(priceUsd, extra = {}) {
  return Product.create({
    warehouseId: ids.warehouse, nameAr: 'دولار', nameEn: 'Dollar product', manufacturerAr: 'شركة',
    price: priceUsd, unitAr: 'علبة', unitEn: 'box', isAvailable: true, isActive: true, ...extra,
  });
}

// ---------------------------------------------------------------------------
// The helper itself
// ---------------------------------------------------------------------------

test('productPrice: a lira product is its lira figure at any rate; a dollar product converts', () => {
  const lira = { price: 2.06, priceCurrency: 'SYP', priceSyp: 330 };
  const dollar = { price: 2.06 };
  for (const rate of [159.875, 150, 200]) {
    assert.strictEqual(productPrice.unitPriceSyp(lira, rate), 330);
  }
  assert.strictEqual(productPrice.unitPriceSyp(lira, null), 330, 'no rate needed for a lira price');
  assert.strictEqual(productPrice.unitPriceSyp(dollar, 159.875), Math.round(2.06 * 159.875));
  assert.strictEqual(productPrice.unitPriceSyp(dollar, 200), 412);
  assert.strictEqual(productPrice.unitPriceSyp(dollar, null), null);
  assert.strictEqual(productPrice.unitPriceUsd(lira, 200), 1.65);
  assert.strictEqual(productPrice.unitPriceUsd(lira, null), 2.06, 'the stored USD figure without a rate');
  assert.strictEqual(productPrice.priceCurrencyOf(dollar), 'USD', 'a product saved before currencies is USD');
  // A SYP currency with no lira figure is not trusted as lira.
  assert.strictEqual(productPrice.isSypPriced({ price: 1, priceCurrency: 'SYP', priceSyp: null }), false);
});

// ---------------------------------------------------------------------------
// Catalog: what the pharmacist sees
// ---------------------------------------------------------------------------

test('catalog: a lira product shows the same lira price when the dollar moves; a dollar product moves', async () => {
  const lira = await liraProduct(330);
  const dollar = await dollarProduct(2);

  const before = catalogCard(lira, 159.875);
  const after = catalogCard(lira, 210);
  assert.strictEqual(before.finalPriceSyp, 330);
  assert.strictEqual(after.finalPriceSyp, 330, 'the lira price never moves with the rate');
  assert.strictEqual(after.priceCurrency, 'SYP');
  assert.strictEqual(after.priceSyp, 330);
  assert.strictEqual(after.priceUsd, 1.57, '330 / 210, to the cent');

  assert.strictEqual(catalogCard(dollar, 159.875).finalPriceSyp, 320);
  assert.strictEqual(catalogCard(dollar, 210).finalPriceSyp, 420, 'a dollar price moves with the rate');
  assert.strictEqual(catalogCard(dollar, 210).priceCurrency, 'USD');
  assert.strictEqual(catalogCard(dollar, 210).priceSyp, null);
});

test('catalog: a percentage offer comes off the exact lira price', async () => {
  const lira = await liraProduct(330);
  const card = catalogCard(lira, 200, { offer: { discountPercentage: 10, titleAr: 'ع', titleEn: 'O' } });
  assert.strictEqual(card.finalPriceSyp, 297, '330 - 10%');
});

// ---------------------------------------------------------------------------
// Orders: what the pharmacist is charged
// ---------------------------------------------------------------------------

test('order: a lira product is charged its lira price at any rate; a dollar product at the day rate', async () => {
  const lira = await liraProduct(330);
  const dollar = await dollarProduct(2);

  const first = await placeOrder([
    { productId: lira._id.toString(), quantity: 2 },
    { productId: dollar._id.toString(), quantity: 1 },
  ]);
  const firstLines = await OrderItem.find({ orderId: first._id }).lean();
  const firstLira = firstLines.find((line) => String(line.productId) === String(lira._id));
  const firstDollar = firstLines.find((line) => String(line.productId) === String(dollar._id));
  assert.strictEqual(firstLira.unitPrice, 330);
  assert.strictEqual(firstLira.discountPrice, 330);
  assert.strictEqual(firstDollar.unitPrice, 320);
  assert.strictEqual(first.totalPrice, 330 * 2 + 320);

  // The dollar moves.
  await setRate(200);
  const second = await placeOrder([
    { productId: lira._id.toString(), quantity: 2 },
    { productId: dollar._id.toString(), quantity: 1 },
  ]);
  const secondLines = await OrderItem.find({ orderId: second._id }).lean();
  assert.strictEqual(secondLines.find((l) => String(l.productId) === String(lira._id)).unitPrice, 330);
  assert.strictEqual(secondLines.find((l) => String(l.productId) === String(dollar._id)).unitPrice, 400);
  assert.strictEqual(second.totalPrice, 330 * 2 + 400);

  // The first order is frozen: nothing about it moved.
  const reread = await Order.findById(first._id).lean();
  assert.strictEqual(reread.totalPrice, 330 * 2 + 320);
  assert.strictEqual(reread.fx.rate, 159.875);
  const rereadLines = await OrderItem.find({ orderId: first._id }).lean();
  assert.deepStrictEqual(rereadLines.map((l) => l.unitPrice).sort(), firstLines.map((l) => l.unitPrice).sort());
});

test('order: an order placed before a product switches to lira keeps its old price', async () => {
  const product = await dollarProduct(2.06);
  const before = await placeOrder([{ productId: product._id.toString(), quantity: 1 }]);
  const beforeLine = await OrderItem.findOne({ orderId: before._id }).lean();
  assert.strictEqual(beforeLine.unitPrice, 329, '2.06 x 159.875 - the old rounding');

  // The re-import that fixes the price.
  await Product.updateOne({ _id: product._id }, { priceCurrency: 'SYP', priceSyp: 330 });
  const after = await placeOrder([{ productId: product._id.toString(), quantity: 1 }]);
  assert.strictEqual((await OrderItem.findOne({ orderId: after._id }).lean()).unitPrice, 330);
  assert.strictEqual((await OrderItem.findOne({ orderId: before._id }).lean()).unitPrice, 329, 'untouched');
});

test('order: the cart price check accepts the USD figure the catalog sent for a lira product', async () => {
  const lira = await liraProduct(330);
  const shown = catalogCard(lira, 159.875);
  const order = await placeOrder(
    [{ productId: lira._id.toString(), quantity: 1, displayedUnitPriceUsd: shown.discountPriceUsd }],
    { rateUsed: 159.875 }
  );
  assert.strictEqual(order.totalPrice, 330);
});

test('order: a changed lira price is refused with the new lira figure', async () => {
  const lira = await liraProduct(330);
  const shown = catalogCard(lira, 159.875);
  await Product.updateOne({ _id: lira._id }, { priceSyp: 350, price: productPrice.round2(350 / 159.875) });
  await assert.rejects(
    placeOrder([{ productId: lira._id.toString(), quantity: 1, displayedUnitPriceUsd: shown.discountPriceUsd }]),
    (err) => {
      assert.strictEqual(err.code, 'PRICE_CHANGED');
      const [problem] = err.details.problems;
      assert.strictEqual(problem.currentPriceSyp, 350);
      assert.strictEqual(problem.priceCurrency, 'SYP');
      assert.strictEqual(problem.priceSyp, 350);
      return true;
    }
  );
});

test('order edit: a lira product the warehouse adds is priced at its lira figure', async () => {
  const lira = await liraProduct(330);
  const dollar = await dollarProduct(2);
  const order = await placeOrder([{ productId: dollar._id.toString(), quantity: 1 }]);

  await setRate(250);
  await warehouseOrderService.updateOrderItems(order._id.toString(), ids.warehouse, ids.whUser, {
    addItems: [{ productId: lira._id.toString(), quantity: 3 }],
  });
  const added = await OrderItem.findOne({ orderId: order._id, productId: lira._id }).lean();
  assert.strictEqual(added.unitPrice, 330);
  assert.strictEqual(added.discountPrice, 330);
  const reread = await Order.findById(order._id).lean();
  assert.strictEqual(reread.totalPrice, 320 + 330 * 3, 'the dollar line stays at its own frozen price');
});

// ---------------------------------------------------------------------------
// Packages priced in lira
// ---------------------------------------------------------------------------

async function liraPackage(items, totalPriceSyp) {
  const { advertisement } = await warehouseAdvertisementService.createAdvertisement(ids.warehouse, {
    titleAr: 'باقة',
    titleEn: 'Package',
    items: items.map(({ product, quantity }) => ({ productId: product._id.toString(), quantity })),
    totalPriceSyp,
    startDate: new Date(Date.now() - 86400000),
    endDate: new Date(Date.now() + 30 * 86400000),
  });
  await Advertisement.updateOne({ _id: advertisement._id }, { status: 'approved' });
  return Advertisement.findById(advertisement._id);
}

test('package: a lira package is saved as its exact lira price, without any rate check', async () => {
  const lira = await liraProduct(330);
  const dollar = await dollarProduct(2);
  const pkg = await liraPackage([{ product: lira, quantity: 2 }, { product: dollar, quantity: 1 }], 900);
  assert.strictEqual(pkg.totalPriceSyp, 900);
  assert.strictEqual(pkg.totalPriceUsd, productPrice.round2(900 / 159.875), 'informational USD figure');

  await assert.rejects(
    liraPackage([{ product: lira, quantity: 1 }], 12.5),
    (err) => err.code === 'INVALID_TOTAL_PRICE',
    'whole lira only'
  );
});

test('package: a lira package charges its lira price whatever the rate, and edits keep it', async () => {
  const lira = await liraProduct(330);
  const dollar = await dollarProduct(2);
  const pkg = await liraPackage([{ product: lira, quantity: 2 }, { product: dollar, quantity: 1 }], 900);

  // At 159.875: lines 330 x 2 + 320 = 980, package 900 -> 80 off.
  const first = await placeOrder([], { packages: [{ advertisementId: pkg._id.toString(), copies: 1 }] });
  assert.strictEqual(first.totalPrice, 980);
  assert.strictEqual(first.advertisementDiscountAmount, 80);
  assert.strictEqual(first.orderPackageGroups[0].advertisementSnapshot.totalPriceSyp, 900);
  assert.strictEqual(first.totalPrice - first.advertisementDiscountAmount, 900, 'the pharmacy pays the package price');

  // The dollar moves: the dollar line costs more, the package still costs 900.
  await setRate(200);
  const second = await placeOrder([], { packages: [{ advertisementId: pkg._id.toString(), copies: 1 }] });
  assert.strictEqual(second.totalPrice, 330 * 2 + 400);
  assert.strictEqual(second.totalPrice - second.advertisementDiscountAmount, 900);

  // Copies edited after the rate moved again: 2 x 900, from the frozen snapshot.
  await setRate(300);
  await warehouseOrderService.updateOrderItems(first._id.toString(), ids.warehouse, ids.whUser, {
    updatePackages: [{ groupId: first.orderPackageGroups[0]._id.toString(), copies: 2 }],
  });
  const edited = await Order.findById(first._id).lean();
  assert.strictEqual(edited.totalPrice, 980 * 2, 'the package lines keep their order-time prices');
  assert.strictEqual(edited.totalPrice - edited.advertisementDiscountAmount, 1800);
});

test('package: the card and cart show the lira price and a lira saving', async () => {
  const lira = await liraProduct(330);
  const pkg = await liraPackage([{ product: lira, quantity: 2 }], 600);
  const productById = new Map([[String(lira._id), lira]]);

  for (const rate of [159.875, 250]) {
    const card = advertisementViewModel.toActiveAdvertisementsResponse(
      [{ advertisement: pkg, productById, warehouse: null }],
      rate
    ).advertisements[0];
    assert.strictEqual(card.totalPriceSyp, 600);
    assert.strictEqual(card.itemsTotalSyp, 660);
    assert.strictEqual(card.savingPercentage, 9, '60 / 660, at any rate');
    assert.strictEqual(card.items[0].unitPriceSyp, 330);

    const panel = warehouseAdvertisementViewModel.toAdvertisementResponse({ advertisement: pkg, productById }, rate)
      .advertisement;
    assert.strictEqual(panel.totalPriceSyp, 600);
    assert.strictEqual(panel.priceCurrency, 'SYP');
    assert.strictEqual(panel.calculatedItemsTotalSyp, 660);
  }

  const { advertisementCart } = advertisementViewModel.toAdvertisementCartResponse(
    { advertisement: pkg, warehouse: null, items: [{ product: lira, quantity: 2 }], unavailableItems: [], isAvailable: true },
    250
  );
  assert.strictEqual(advertisementCart.totalPriceSyp, 600);
  assert.strictEqual(advertisementCart.items[0].finalPriceSyp, 330);
  assert.strictEqual(advertisementCart.items[0].priceSyp, 330);
});

test('package: a dollar package keeps working exactly as before', async () => {
  const dollar = await dollarProduct(2);
  const { advertisement } = await warehouseAdvertisementService.createAdvertisement(ids.warehouse, {
    titleAr: 'باقة', titleEn: 'Package',
    items: [{ productId: dollar._id.toString(), quantity: 3 }],
    totalPriceUsd: 5,
    startDate: new Date(Date.now() - 86400000),
    endDate: new Date(Date.now() + 30 * 86400000),
  });
  assert.strictEqual(advertisement.totalPriceSyp, null);
  await Advertisement.updateOne({ _id: advertisement._id }, { status: 'approved' });
  const order = await placeOrder([], { packages: [{ advertisementId: advertisement._id.toString(), copies: 1 }] });
  assert.strictEqual(order.totalPrice, 960);
  assert.strictEqual(order.totalPrice - order.advertisementDiscountAmount, Math.round(5 * 159.875));
  assert.strictEqual(order.orderPackageGroups[0].advertisementSnapshot.totalPriceSyp, null);
});

// ---------------------------------------------------------------------------
// Import and manual edit: the price is kept in the currency it was given in
// ---------------------------------------------------------------------------

test('import: a lira row is stored as its exact lira price, a dollar row as dollars', async () => {
  const file = await xlsx([
    ['اسم المادة', 'الشركة', 'السعر', 'العملة'],
    ['ببرونة زجاج 240 مل', 'THF', 330, 'ليرة'],
    ['فيتامين سي 1000', 'باير', 2.5, 'دولار'],
  ]);
  const report = await importProductsFromExcel(ids.warehouse, ids.whUser, file);
  assert.strictEqual(report.counts.added, 2);

  const bottle = await Product.findOne({ warehouseId: ids.warehouse, masterProductId: ids.bottle._id }).lean();
  assert.strictEqual(bottle.priceCurrency, 'SYP');
  assert.strictEqual(bottle.priceSyp, 330);
  assert.strictEqual(bottle.price, 2.06, 'its USD equivalent at the import rate');
  const vitamin = await Product.findOne({ warehouseId: ids.warehouse, masterProductId: ids.vitamin._id }).lean();
  assert.strictEqual(vitamin.priceCurrency, 'USD');
  assert.strictEqual(vitamin.priceSyp, null);
  assert.strictEqual(vitamin.price, 2.5);

  // The bug this fixes: at the import's own rate, 330 used to come back as 329.
  assert.strictEqual(catalogCard(bottle, 159.875).finalPriceSyp, 330);
  assert.strictEqual(catalogCard(bottle, 170).finalPriceSyp, 330);
});

test('import: re-importing a product that was converted to dollars puts it back on its lira price', async () => {
  // How every lira product looks before this change: $2.06.
  await Product.create({
    warehouseId: ids.warehouse, masterProductId: ids.bottle._id, price: 2.06, isAvailable: true, isActive: true,
  });
  const file = await xlsx([
    ['اسم المادة', 'الشركة', 'السعر', 'العملة'],
    ['ببرونة زجاج 240 مل', 'THF', 330, 'ليرة'],
  ]);
  const report = await importProductsFromExcel(ids.warehouse, ids.whUser, file);
  assert.strictEqual(report.counts.updated, 1);

  const bottle = await Product.findOne({ warehouseId: ids.warehouse, masterProductId: ids.bottle._id }).lean();
  assert.strictEqual(bottle.priceCurrency, 'SYP');
  assert.strictEqual(bottle.priceSyp, 330);
  const entry = bottle.priceHistory.at(-1);
  assert.deepStrictEqual(
    { oldPrice: entry.oldPrice, oldCurrency: entry.oldCurrency, newPrice: entry.newPrice, currency: entry.currency },
    { oldPrice: 2.06, oldCurrency: 'USD', newPrice: 330, currency: 'SYP' }
  );

  // The same file again changes nothing.
  const again = await importProductsFromExcel(ids.warehouse, ids.whUser, file);
  assert.strictEqual(again.counts.updated, 1);
  const reread = await Product.findOne({ _id: bottle._id }).lean();
  assert.strictEqual(reread.priceHistory.length, bottle.priceHistory.length, 'no new history entry');
});

test('manual edit: a lira price is kept exactly; an untouched form leaves it alone; dollars switch back', async () => {
  const product = await dollarProduct(2);

  const edited = await warehouseProductService.updateProduct(product._id.toString(), ids.warehouse, ids.whUser, {
    priceSyp: 330,
  });
  assert.strictEqual(edited.priceCurrency, 'SYP');
  assert.strictEqual(edited.priceSyp, 330);

  // An older panel re-sending the stored USD figure unchanged.
  let reread = await Product.findById(product._id);
  await warehouseProductService.updateProduct(product._id.toString(), ids.warehouse, ids.whUser, {
    priceUsd: reread.price,
  });
  reread = await Product.findById(product._id).lean();
  assert.strictEqual(reread.priceCurrency, 'SYP');
  assert.strictEqual(reread.priceSyp, 330);

  // A real USD price makes it a dollar product again.
  await warehouseProductService.updateProduct(product._id.toString(), ids.warehouse, ids.whUser, {
    priceUsd: 3,
    rateUsed: 159.875,
  });
  reread = await Product.findById(product._id).lean();
  assert.strictEqual(reread.priceCurrency, 'USD');
  assert.strictEqual(reread.priceSyp, null);
  assert.strictEqual(reread.price, 3);

  await assert.rejects(
    warehouseProductService.updateProduct(product._id.toString(), ids.warehouse, ids.whUser, { priceSyp: 12.5 }),
    (err) => err.code === 'INVALID_PRICE'
  );
});

// ---------------------------------------------------------------------------
// money-reviewer follow-ups
// ---------------------------------------------------------------------------

const ImportBatch = require('../src/models/importBatch.model');
const ImportBatchRow = require('../src/models/importBatchRow.model');
const importService = require('../src/services/warehouseImport.service');

test('cart check: a lira product is compared in lira - a one-lira change is refused', async () => {
  // 329 and 330 are both $2.06 at 159.875: the USD check alone would let a
  // cart that showed 329 be charged 330.
  const lira = await liraProduct(330);
  await assert.rejects(
    placeOrder(
      [{ productId: lira._id.toString(), quantity: 100, displayedUnitPriceUsd: 2.06, displayedUnitPriceSyp: 329 }],
      { rateUsed: 159.875 }
    ),
    (err) => {
      assert.strictEqual(err.code, 'PRICE_CHANGED');
      const [problem] = err.details.problems;
      assert.strictEqual(problem.currentPriceSyp, 330);
      assert.strictEqual(problem.displayedPriceSyp, 329);
      return true;
    }
  );
  const order = await placeOrder(
    [{ productId: lira._id.toString(), quantity: 100, displayedUnitPriceUsd: 2.06, displayedUnitPriceSyp: 330 }],
    { rateUsed: 159.875 }
  );
  assert.strictEqual(order.totalPrice, 33000);
});

test('cart check: the dollar moving does not make an unchanged lira price "changed"', async () => {
  const lira = await liraProduct(330);
  const shown = catalogCard(lira, 159.875);
  await setRate(200);
  // The USD figure the cart holds is from yesterday's rate; the lira one is
  // what it showed, and that has not moved.
  const order = await placeOrder([
    {
      productId: lira._id.toString(),
      quantity: 1,
      displayedUnitPriceUsd: shown.discountPriceUsd,
      displayedUnitPriceSyp: shown.finalPriceSyp,
    },
  ]);
  assert.strictEqual(order.totalPrice, 330);
});

test('import review: a SYP row parsed before this change still resolves to its exact lira price', async () => {
  const product = await liraProduct(330, { masterProductId: ids.bottle._id });
  const batch = await ImportBatch.create({ warehouseId: ids.warehouse, exchangeRateUsed: 159.875 });
  // As a row from a pre-deploy batch looks: SYP, converted to USD, no priceSyp.
  const row = await ImportBatchRow.create({
    batchId: batch._id,
    warehouseId: ids.warehouse,
    rowNumber: 2,
    bucket: 'review',
    raw: { name: 'ببرونة زجاج 240 مل', manufacturer: 'THF', price: '330', currency: 'ليرة' },
    parsed: { priceUsd: 2.06, currency: 'SYP' },
    masterProductId: ids.bottle._id,
    reasons: [],
  });
  await importService.resolveImportRow(ids.warehouse, ids.whUser, batch._id, row._id.toString(), {
    masterProductId: ids.bottle._id.toString(),
  });
  const reread = await Product.findById(product._id).lean();
  assert.strictEqual(reread.priceCurrency, 'SYP', 'resolving an old row never turns it back into dollars');
  assert.strictEqual(reread.priceSyp, 330);
});

test('package: an older panel re-sending the stored USD total untouched keeps the lira price', async () => {
  const lira = await liraProduct(330);
  const pkg = await liraPackage([{ product: lira, quantity: 2 }], 600);
  const { advertisement } = await warehouseAdvertisementService.updateAdvertisement(
    pkg._id.toString(),
    ids.warehouse,
    {
      titleAr: 'باقة جديدة',
      titleEn: 'Package',
      items: [{ productId: lira._id.toString(), quantity: 2 }],
      totalPriceUsd: pkg.totalPriceUsd,
      startDate: pkg.startDate,
      endDate: pkg.endDate,
    },
    { requireRateUsed: true }
  );
  assert.strictEqual(advertisement.titleAr, 'باقة جديدة');
  assert.strictEqual(advertisement.totalPriceSyp, 600);
});

test('manual edit: an edit that sends no price leaves a lira price alone', async () => {
  const lira = await liraProduct(330);
  await warehouseProductService.updateProduct(lira._id.toString(), ids.warehouse, ids.whUser, { bonus: '10+1' });
  const reread = await Product.findById(lira._id).lean();
  assert.strictEqual(reread.priceCurrency, 'SYP');
  assert.strictEqual(reread.priceSyp, 330);
});
