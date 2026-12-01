'use strict';
// Clean page with real products (owner's call, 2026-12-01): the "all" scope of
// the purge deletes every warehouse, every warehouse/rep login, and so every
// product, offer and order. Pharmacy, admin and driver accounts and the global
// catalog must survive untouched.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-all-purge-tests-pad-pad';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startMemoryMongo, stopMemoryMongo, syncIndexes } = require('./helpers/mongo');

function stubModule(relativePath, exportsValue) {
  const resolved = require.resolve(path.join(__dirname, '..', 'src', relativePath));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue };
}
stubModule('realtime/index.js', {
  emitToWarehouse: () => {}, emitToAdmins: () => {}, emitToUser: () => {},
  EVENTS: { ORDER_CREATED: 'order.created', ORDER_CANCELLED: 'order.cancelled', ORDER_STATUS_UPDATED: 'order.status.updated' },
});
stubModule('services/notification.service.js', { sendToUser: async () => {}, sendToAll: async () => {} });

const User = require('../src/models/user.model');
const Pharmacy = require('../src/models/pharmacy.model');
const Warehouse = require('../src/models/warehouse.model');
const Order = require('../src/models/order.model');
const Product = require('../src/models/product.model');
const Notification = require('../src/models/notification.model');
const LedgerEntry = require('../src/models/ledgerEntry.model');
const LedgerAccount = require('../src/models/ledgerAccount.model');
const FinancialAuditLog = require('../src/models/financialAuditLog.model');
const Banner = require('../src/models/banner.model');
const Complaint = require('../src/models/complaint.model');
const warehouseOrderService = require('../src/services/warehouseOrder.service');
const service = require('../src/services/demoWarehousePurge.service');

const ids = {};
let seq = 7000;

async function deliveredOrder(warehouse, warehouseUser) {
  const order = await Order.create({
    orderNumber: ++seq, pharmacyId: ids.pharmacy, warehouseId: warehouse, status: 'out_for_delivery',
    totalPrice: 1000, discountAmount: 0, commissionAmount: 0, finalPrice: 1000,
    statusHistory: [{ status: 'out_for_delivery', changedBy: warehouseUser, changedAt: new Date() }],
  });
  await warehouseOrderService.advanceOrderStatus(String(order._id), warehouse, warehouseUser);
  await Notification.create({ userId: ids.pharmacyUser, titleAr: 'ت', titleEn: 'T', bodyAr: 'ب', bodyEn: 'B',
    type: 'order_update', relatedOrderId: order._id });
  return order;
}

test.before(async () => {
  await startMemoryMongo({ dbName: 'feniq-all-purge' });
  await syncIndexes(Order, LedgerEntry, LedgerAccount);
  const [pharmacyUser, admin, driver, demoA, real, orphanRep] = await User.create([
    { name: 'Pharm', phone: '0931111401', role: 'pharmacy', status: 'active' },
    { name: 'Admin', phone: '0951111401', role: 'admin', status: 'active' },
    { name: 'Driver', phone: '0961111401', role: 'driver', status: 'active' },
    { name: 'Demo A', phone: '0930000101', role: 'warehouse', status: 'active' },
    { name: 'Aljaded', phone: '0941111401', role: 'warehouse', status: 'active' },
    // A rep login no warehouse names any more - goes too.
    { name: 'Orphan rep', phone: '0971111401', role: 'rep', status: 'active' },
  ]);
  Object.assign(ids, { pharmacyUser: pharmacyUser._id, admin: admin._id, driver: driver._id,
    demoAUser: demoA._id, realUser: real._id, orphanRep: orphanRep._id });
  const pharmacy = await Pharmacy.create({ userId: pharmacyUser._id, nameAr: 'صيدلية', nameEn: 'Ph', ownerName: 'O',
    address: 'a', city: 'Latakia', areaType: 'city', phone: '0931111401', addedBy: 'self' });
  ids.pharmacy = pharmacy._id;
  const base = { address: 'r', city: 'Latakia', deliveryType: 'self', isActive: true };
  const [wa, wr] = await Warehouse.create([
    { ...base, userId: demoA._id, nameAr: 'تجريبي أ', nameEn: 'Demo A', phone: '0930000101' },
    { ...base, userId: real._id, nameAr: 'مستودع الجديد', nameEn: 'Aljaded', phone: '0941111401' },
  ]);
  Object.assign(ids, { demoA: wa._id, real: wr._id });
  for (const [w, u] of [[wa._id, demoA._id], [wr._id, real._id]]) {
    await Product.create({ warehouseId: w, nameAr: 'دواء', nameEn: 'Drug', price: 1 });
    await deliveredOrder(w, u);
  }
  const product = await Product.findOne({ warehouseId: wr._id }).lean();
  const now = Date.now();
  // The admin's own banner linking to a product that is about to go.
  // An open trip driven by a rep login that is about to go.
  const DistributionTrip = require('../src/models/distributionTrip.model');
  const trip = await DistributionTrip.collection.insertOne({ region: 'Latakia', driverName: 'Rep', driverUserId: orphanRep._id,
    status: 'planned', serviceDate: new Date(), createdAt: new Date(), updatedAt: new Date() });
  ids.trip = trip.insertedId;
  const banner = await Banner.create({ bannerNumber: 1, warehouseId: null, productId: product._id, title: 'Ad',
    imageUrl: 'https://example.invalid/a.png', status: 'approved', startDate: new Date(now - 1000),
    endDate: new Date(now + 86400000), createdBy: admin._id });
  ids.banner = banner._id;
  // A pharmacist's complaint about an order that names no warehouse.
  const order = await Order.findOne({ warehouseId: wr._id }).lean();
  await Complaint.create({ complaintNumber: 1, pharmacyId: pharmacy._id, pharmacyUserId: pharmacyUser._id,
    warehouseId: null, relatedOrderId: order._id, subject: 's', description: 'd' });
  // And one that is not about any order - stays.
  await Complaint.create({ complaintNumber: 2, pharmacyId: pharmacy._id, pharmacyUserId: pharmacyUser._id,
    warehouseId: null, relatedOrderId: null, subject: 's2', description: 'd2' });
});
test.after(stopMemoryMongo);

test('an unknown scope is refused', async () => {
  await assert.rejects(service.previewDemoPurge({ scope: 'everything' }), { code: 'DEMO_PURGE_SCOPE_INVALID' });
  await assert.rejects(service.executeDemoPurge(ids.admin, { scope: 'everything', planToken: 'x', confirm: 'x' }),
    { code: 'DEMO_PURGE_SCOPE_INVALID' });
  // ?scope[]=all must not slip through as a string.
  await assert.rejects(service.previewDemoPurge({ scope: ['all'] }), { code: 'DEMO_PURGE_SCOPE_INVALID' });
});

test('the demo scope still sees only the pilot warehouse', async () => {
  const preview = await service.previewDemoPurge();
  assert.equal(preview.scope, 'demo');
  assert.deepEqual(preview.warehouses.map((w) => w.nameEn), ['Demo A']);
});

test('the all preview lists every warehouse and login, keeps pharmacies, and writes nothing', async () => {
  const preview = await service.previewDemoPurge({ scope: 'all' });
  assert.equal(preview.scope, 'all');
  assert.deepEqual(preview.warehouses.map((w) => w.nameEn).sort(), ['Aljaded', 'Demo A']);
  assert.deepEqual(preview.logins.map((u) => u.phone).sort(), ['0930000101', '0941111401', '0961111401', '0971111401']);
  assert.ok(preview.logins.every((u) => ['warehouse', 'rep', 'driver'].includes(u.role)));
  assert.equal(preview.counts.DistributionTrip, 1);
  assert.equal(preview.counts.Order, 2);
  assert.equal(preview.counts.Product, 2);
  assert.equal(preview.counts['Complaint (by order)'], 1);
  assert.equal(preview.pharmacyAccountsKept, 1);
  assert.equal(preview.confirmPhrase, service.CONFIRM_PHRASE_ALL);
  // The money that goes is shown, not only counted: two delivered orders of
  // 1000 each are owed by the pharmacy.
  assert.equal(preview.money.receivableSyp, 2000);
  assert.equal(preview.money.nonZeroAccounts, 2);
  assert.equal(await Order.countDocuments(), 2);
});

test('the all delete needs its own phrase and a plan of the same scope', async () => {
  const all = await service.previewDemoPurge({ scope: 'all' });
  const demo = await service.previewDemoPurge();
  // The demo phrase is not enough for everything.
  await assert.rejects(service.executeDemoPurge(ids.admin, { scope: 'all', planToken: all.planToken, confirm: service.CONFIRM_PHRASE }),
    { code: 'DEMO_PURGE_CONFIRM_REQUIRED' });
  // A demo preview cannot authorise the all delete.
  await assert.rejects(service.executeDemoPurge(ids.admin, { scope: 'all', planToken: demo.planToken, confirm: service.CONFIRM_PHRASE_ALL }),
    { code: 'DEMO_PURGE_PLAN_CHANGED' });
  // Nor the other way round.
  await assert.rejects(service.executeDemoPurge(ids.admin, { planToken: all.planToken, confirm: service.CONFIRM_PHRASE }),
    { code: 'DEMO_PURGE_PLAN_CHANGED' });
  assert.equal(await Warehouse.countDocuments(), 2);
});

test('the all purge leaves no warehouse, product or order, and keeps every other account', async () => {
  const { planToken } = await service.previewDemoPurge({ scope: 'all' });
  const result = await service.executeDemoPurge(ids.admin, { scope: 'all', planToken, confirm: service.CONFIRM_PHRASE_ALL });

  assert.equal(result.scope, 'all');
  assert.equal(await Warehouse.countDocuments(), 0);
  assert.equal(await Product.countDocuments(), 0);
  assert.equal(await Order.countDocuments(), 0);
  assert.equal(await LedgerAccount.countDocuments(), 0);
  assert.equal(await LedgerEntry.countDocuments(), 0);
  assert.equal(await User.countDocuments({ role: { $in: ['warehouse', 'rep', 'driver'] } }), 0);
  assert.equal(result.deleted.Warehouse, 2);
  assert.equal(result.deleted.User, 4);

  // Pharmacy and admin accounts: untouched (the test drivers go too).
  assert.equal(await User.countDocuments({ _id: { $in: [ids.pharmacyUser, ids.admin] } }), 2);
  assert.equal(await User.countDocuments({ role: { $in: ['pharmacy', 'admin'] } }), 2);
  assert.equal(await Pharmacy.countDocuments({ _id: ids.pharmacy }), 1);
  assert.equal(result.pharmacyAccountsUnchanged, true);

  // Order notifications and the order complaint go; the other complaint stays.
  assert.equal(await Notification.countDocuments({ userId: ids.pharmacyUser }), 0);
  assert.equal(await Complaint.countDocuments(), 1);
  // The admin banner stays, without the dead product link.
  const banner = await Banner.findById(ids.banner).lean();
  assert.ok(banner);
  assert.equal(banner.productId, null);
  assert.equal(result.bannersUnlinked, 1);

  // The test distribution trips go with the drivers.
  const DistributionTrip = require('../src/models/distributionTrip.model');
  assert.equal(await DistributionTrip.countDocuments(), 0);

  // The trail: one row per deleted warehouse, under its own action, with the
  // amounts - not only the counts.
  const rows = await FinancialAuditLog.find({ action: 'maintenance.all_warehouses_purge' }).lean();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].after.moneyTotals.receivableSyp, 2000);
  assert.ok(rows.every((r) => r.before.nonZeroAccounts.length === 1 && r.before.nonZeroAccounts[0].syp === 1000));
  const { verifyAllAccounts } = require('../src/services/ledger.service');
  assert.deepEqual(await verifyAllAccounts({ rebuild: false }), []);
});

test('running it again finds nothing to delete', async () => {
  const preview = await service.previewDemoPurge({ scope: 'all' });
  assert.deepEqual(preview.warehouses, []);
  assert.deepEqual(preview.logins, []);
  assert.deepEqual(preview.counts, {});
});
