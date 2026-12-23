// Credit in weekly parts end to end, over real HTTP routes and a temporary
// replica set (owner decision 2026-12-22): the pharmacy asks in the cart, the
// warehouse answers, the dates run from delivery, payments settle the parts,
// and each reminder goes out once. The tests run in order and share one account.
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1/unused';
process.env.JWT_SECRET ||= 'feniq-order-cycle-tests-at-least-32-characters';
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { startMemoryMongo, stopMemoryMongo } = require('./helpers/mongo');
const User = require('../src/models/user.model');
const Warehouse = require('../src/models/warehouse.model');
const Pharmacy = require('../src/models/pharmacy.model');
const Product = require('../src/models/product.model');
const Order = require('../src/models/order.model');
const Payment = require('../src/models/payment.model');
const Credit = require('../src/models/pharmacyCredit.model');
const Account = require('../src/models/ledgerAccount.model');
const Entry = require('../src/models/ledgerEntry.model');
const ExchangeRate = require('../src/models/exchangeRate.model');
const Notification = require('../src/models/notification.model');
const paymentTerms = require('../src/services/paymentTerms.service');
const insights = require('../src/services/warehouseInsights.service');
const { businessDateOf, startOfBusinessDay } = require('../src/utils/businessTime');
const { addDays } = require('../src/utils/paymentTerms');

let server, base, admin, owner, accountant, pharmacist, warehouse, pharmacy, product;
let orderSeq = 0;

const token = (u) => jwt.sign({ sub: String(u._id || u.id), role: u.role, tokenVersion: 0 }, process.env.JWT_SECRET);
async function call(user, path, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(data)}`);
  return data;
}

// 100 boxes at 1 USD and 1000 SYP/USD: 100,000 SYP.
const cart = () => ({ warehouseId: warehouse.id, items: [{ productId: product.id, quantity: 100, displayedUnitPriceUsd: 1 }] });
async function place(terms, expected = 201, key) {
  orderSeq += 1;
  return call(pharmacist, '/orders', 'POST', { ...cart(), rateUsed: 1000,
    idempotencyKey: key ?? `credit-order-${orderSeq}`, ...(terms ? { paymentTerms: terms } : {}) }, expected);
}
const answer = (user, id, decision, expected = 200) =>
  call(user, `/warehouse/orders/${id}/payment-terms`, 'POST', { decision }, expected);
const advance = (id, expected = 200) => call(owner, `/warehouse/orders/${id}/advance-status`, 'POST', {}, expected);
const pay = (amount, key) => call(accountant, '/warehouse/payments', 'POST',
  { pharmacyId: pharmacy.id, amount, currency: 'SYP', method: 'cash', idempotencyKey: key }, 201);
const mine = async (id) => (await call(pharmacist, `/orders/${id}`)).order;
const theirs = async (id) => (await call(owner, `/warehouse/orders/${id}`)).order;
const at = (day, hour) => new Date(startOfBusinessDay(day).getTime() + hour * 3600000);
const setCredit = (allowsCredit) => call(admin, `/admin/warehouses/${warehouse.id}/credit`, 'PUT', { allowsCredit });
const today = () => businessDateOf(new Date());

test.before(async () => {
  await startMemoryMongo({ dbName: 'feniq-credit-parts' });
  await Promise.all([Account.init(), Entry.init(), Order.init(), Payment.init(), Credit.init()]);
  const person = (name, role, phone, warehouseRole) => User.create({ name, role, phone, warehouseRole, status: 'active' });
  admin = await person('Admin', 'admin', '+963944200001');
  owner = await person('Manager', 'warehouse', '+963944200002', 'owner');
  pharmacist = await person('Pharmacist', 'pharmacy', '+963944200003');
  warehouse = await Warehouse.create({ userId: owner.id, nameAr: 'مستودع الدورة', nameEn: 'Cycle', city: 'Latakia', address: 'Street', phone: owner.phone });
  pharmacy = await Pharmacy.create({ userId: pharmacist.id, nameAr: 'صيدلية الدورة', nameEn: 'Cycle pharmacy', ownerName: 'Owner', city: 'Latakia', areaType: 'city', address: 'Centre', phone: pharmacist.phone, addedBy: 'self' });
  product = await Product.create({ warehouseId: warehouse.id, nameAr: 'دواء تجريبي', manufacturerAr: 'شركة', price: 1, unitAr: 'علبة', isActive: true, isAvailable: true });
  await ExchangeRate.create({ _id: 'singleton', usdToSyp: 1000, source: 'manual' });
  server = require('../src/app').listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  const member = (await call(admin, `/admin/warehouses/${warehouse.id}/members`, 'POST',
    { name: 'Accountant', phone: '0944200005', password: 'Cycle-Test-2026', warehouseRole: 'accountant' }, 201)).member;
  accountant = await User.findById(member.id);
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await stopMemoryMongo();
});

test('a cash-only warehouse offers no credit and refuses it', async () => {
  const quote = await call(pharmacist, '/discount-codes/preview', 'POST', cart());
  assert.equal(quote.paymentOptions.creditAllowed, false);
  assert.equal((await place({ method: 'credit', installments: 2 }, 400)).code, 'CREDIT_NOT_ALLOWED');
  assert.equal((await place({ method: 'credit', installments: 13 }, 400)).code, 'INVALID_PAYMENT_TERMS');
  assert.equal(await Order.countDocuments(), 0);
  const cash = (await place({ method: 'cash' })).order;
  assert.equal(cash.paymentTerms.method, 'cash');
  assert.equal(cash.paymentTerms.status, null);
  await advance(cash.id);
  await call(pharmacist, `/orders/${cash.id}/cancel`, 'POST');
});

test('an app that sends no choice gets the order it always got', async () => {
  await setCredit(true);
  const order = (await place(null)).order;
  assert.equal(order.paymentTerms, null);
  await advance(order.id);
  await call(pharmacist, `/orders/${order.id}/cancel`, 'POST');
});

test('the cart is shown every plan with its amounts', async () => {
  const { paymentOptions, totals } = await call(pharmacist, '/discount-codes/preview', 'POST', cart());
  assert.equal(totals.finalSyp, 100000);
  assert.deepEqual(paymentOptions.plans.map((plan) => plan.parts.map((part) => part.amountSyp)),
    [[100000], [50000, 50000], [33400, 33300, 33300]]);
});

test('the warehouse sets its own number of parts, and the order is held to it', async () => {
  assert.equal((await place({ method: 'credit', installments: 5 }, 400)).code, 'TOO_MANY_INSTALLMENTS');
  await call(accountant, '/warehouse/settings/credit', 'PUT', { allowsCredit: true, maxInstallments: 5 });
  const { paymentOptions } = await call(pharmacist, '/discount-codes/preview', 'POST', cart());
  assert.equal(paymentOptions.plans.length, 5);
  const order = (await place({ method: 'credit', installments: 5 })).order;
  // Lowering the limit later changes neither the order nor the warehouse's answer to it.
  await call(owner, '/warehouse/settings/credit', 'PUT', { allowsCredit: true, maxInstallments: 3 });
  const approved = (await answer(owner, order.id, 'approve')).order;
  assert.equal(approved.paymentTerms.installments, 5);
  await call(pharmacist, `/orders/${order.id}/cancel`, 'POST');
});

test('the same key with another choice is refused, with the same choice replayed', async () => {
  const first = (await place({ method: 'credit', installments: 2 }, 201, 'one-key')).order;
  assert.equal((await place({ method: 'credit', installments: 2 }, 200, 'one-key')).order.id, first.id);
  assert.equal((await place({ method: 'credit', installments: 3 }, 409, 'one-key')).code, 'IDEMPOTENCY_KEY_REUSED');
  await call(pharmacist, `/orders/${first.id}/cancel`, 'POST');
  assert.equal((await answer(owner, first.id, 'approve', 409)).code, 'PAYMENT_TERMS_ALREADY_DECIDED');
});

test('the warehouse turns credit back to cash: nothing moves before it answers', async () => {
  const id = (await place({ method: 'credit', installments: 3 })).order.id;
  const recipient = await Notification.findOne({ userId: owner.id, relatedOrderId: id }).lean();
  assert.match(recipient.bodyAr, /بالآجل على 3 دفعات/);
  assert.equal((await advance(id, 409)).code, 'PAYMENT_TERMS_PENDING');
  assert.equal((await answer(owner, id, 'maybe', 400)).code, 'INVALID_PAYMENT_DECISION');
  await answer(pharmacist, id, 'approve', 403);
  const decided = (await answer(accountant, id, 'cash')).order.paymentTerms;
  assert.equal(decided.method, 'cash');
  assert.equal(decided.status, 'declined');
  await answer(accountant, id, 'cash');
  assert.equal((await answer(owner, id, 'approve', 409)).code, 'PAYMENT_TERMS_ALREADY_DECIDED');
  assert.equal(await Notification.countDocuments({ userId: pharmacist.id, relatedOrderId: id, titleAr: 'الدفع نقداً' }), 1);
  await advance(id); await advance(id); await advance(id);
  const saved = await Order.findById(id);
  assert.equal(saved.status, 'delivered');
  assert.equal(saved.paymentTerms.schedule.length, 0);
  assert.deepEqual((await mine(id)).paymentTerms.parts, []);
  await pay(100000, 'credit-declined-paid');
});

test('credit switched off meanwhile: it can no longer be approved, only turned to cash', async () => {
  const id = (await place({ method: 'credit', installments: 2 })).order.id;
  await setCredit(false);
  assert.equal((await answer(owner, id, 'approve', 400)).code, 'CREDIT_NOT_ALLOWED');
  await answer(owner, id, 'cash');
  await setCredit(true);
  await call(pharmacist, `/orders/${id}/cancel`, 'POST');
});

test('another warehouse cannot answer', async () => {
  const id = (await place({ method: 'credit', installments: 2 })).order.id;
  const stranger = await User.create({ name: 'Other', role: 'warehouse', phone: '+963944200009', warehouseRole: 'owner', status: 'active' });
  await Warehouse.create({ userId: stranger.id, nameAr: 'آخر', nameEn: 'Other', city: 'Latakia', address: 'S', phone: stranger.phone, allowsCredit: true });
  await answer(stranger, id, 'approve', 404);
  assert.equal((await Order.findById(id)).paymentTerms.status, 'requested');
  await call(pharmacist, `/orders/${id}/cancel`, 'POST');
});

test('approved credit: one charge, dated parts, payments settle them, reminders go out once', async () => {
  const id = (await place({ method: 'credit', installments: 3 })).order.id;
  await answer(owner, id, 'approve');
  await setCredit(false); // an agreed order stays agreed
  assert.equal((await answer(owner, id, 'approve')).order.paymentTerms.status, 'approved');
  assert.deepEqual((await mine(id)).paymentTerms.parts.map((part) => [part.amountSyp, part.dueDate, part.state]),
    [[33400, null, 'planned'], [33300, null, 'planned'], [33300, null, 'planned']]);
  await advance(id); await advance(id); await advance(id);

  const day = today();
  const due = [7, 14, 21].map((days) => addDays(day, days));
  assert.equal(await Entry.countDocuments({ 'source.orderId': id, kind: 'charge' }), 1);
  assert.deepEqual((await mine(id)).paymentTerms.parts.map((part) => part.dueDate), due);

  await pay(40000, 'credit-part-1');
  const read = async () => (await theirs(id)).paymentTerms.parts.map((part) => [part.paidSyp, part.remainingSyp, part.state]);
  assert.deepEqual(await read(), [[33400, 0, 'paid'], [6600, 26700, 'open'], [0, 33300, 'open']]);
  assert.deepEqual((await mine(id)).paymentTerms.parts, (await theirs(id)).paymentTerms.parts);

  const notes = (user, titleAr) => Notification.find({ userId: user.id, relatedOrderId: id, titleAr }).lean();
  // The first part is paid: its reminder passes in silence.
  assert.equal(await paymentTerms.sendDueReminders(at(addDays(day, 6), 10)), 0);
  // The second: nothing at night, once in the morning, never again.
  assert.equal(await paymentTerms.sendDueReminders(at(addDays(day, 13), 3)), 0);
  assert.equal(await paymentTerms.sendDueReminders(at(addDays(day, 13), 10)), 1);
  assert.equal(await paymentTerms.sendDueReminders(at(addDays(day, 13), 11)), 0);
  const [reminder] = await notes(pharmacist, 'تذكير بموعد دفعة');
  assert.match(reminder.bodyAr, /غداً موعد الدفعة 2 .*26,700/);
  // Its own day is not late; the day after, the warehouse is told once.
  assert.equal(await paymentTerms.sendDueReminders(at(due[1], 12)), 0);
  assert.equal((await notes(owner, 'دفعة متأخرة')).length, 0);
  // Two servers at once still send one alert.
  const both = await Promise.all([1, 2].map(() => paymentTerms.sendDueReminders(at(addDays(due[1], 1), 10))));
  assert.equal(both[0] + both[1], 1);
  assert.equal((await notes(owner, 'دفعة متأخرة')).length, 1);
  assert.equal((await notes(accountant, 'دفعة متأخرة')).length, 1);

  const late = await insights.snapshotFor(warehouse.id, { force: true, now: at(addDays(due[1], 1), 10) });
  assert.equal(late.aging.overdueSyp, 26700, 'only the part past its date');
  assert.equal(late.aging.totalDebtSyp, 60000);

  // A server that slept past the whole schedule sends one alert, no reminder.
  assert.equal(await paymentTerms.sendDueReminders(at(addDays(due[2], 5), 10)), 1);
  assert.equal((await notes(pharmacist, 'تذكير بموعد دفعة')).length, 1);
  assert.equal((await Order.findById(id)).paymentTerms.nextCheckAt, null, 'nothing left to look at');

  await pay(60000, 'credit-rest');
  assert.deepEqual((await read()).map((part) => part[2]), ['paid', 'paid', 'paid']);
});

test('an edit before delivery changes the parts with the total', async () => {
  await setCredit(true);
  const id = (await place({ method: 'credit', installments: 2 })).order.id;
  await answer(owner, id, 'approve');
  const line = (await theirs(id)).items[0].id;
  const edited = (await call(owner, `/warehouse/orders/${id}/items`, 'PATCH',
    { updateItems: [{ orderItemId: line, quantity: 60 }] })).order;
  assert.equal(edited.finalPrice, 60000);
  assert.deepEqual(edited.paymentTerms.parts.map((part) => part.amountSyp), [30000, 30000]);
  await advance(id); await advance(id); await advance(id);
  const saved = await Order.findById(id);
  assert.deepEqual(saved.paymentTerms.schedule.map((part) => part.amountSyp), [30000, 30000]);
  const { rows } = await require('../src/services/warehouseOrder.service').listOrdersForWarehouse(warehouse.id, 'delivered');
  assert.equal(rows.find((r) => r.order.id === id).order.paymentTerms.installments, 2);
});

test('a payment reversed after its part was passed over in silence brings the alert back, once', async () => {
  const id = (await place({ method: 'credit', installments: 1 })).order.id;
  await answer(owner, id, 'approve');
  await advance(id); await advance(id); await advance(id);
  // Clears the whole account, this order included.
  const { balanceCache } = await Account.findOne({ pharmacyId: pharmacy.id, warehouseId: warehouse.id }).lean();
  const { payment } = await pay(balanceCache.syp, 'credit-reversed');
  const [part] = (await mine(id)).paymentTerms.parts;
  assert.equal(part.state, 'paid');
  const lateDay = addDays(part.dueDate, 1);
  const alerts = () => Notification.countDocuments({ userId: owner.id, relatedOrderId: id, titleAr: 'دفعة متأخرة' });
  await paymentTerms.sendDueReminders(at(lateDay, 10));
  assert.equal(await alerts(), 0);
  assert.equal((await Order.findById(id)).paymentTerms.nextCheckAt, null);

  await call(accountant, `/warehouse/payments/${payment.id}/reverse`, 'POST', { reason: 'Entered by mistake', idempotencyKey: 'credit-reversal' }, 201);
  await paymentTerms.sendDueReminders(at(lateDay, 11));
  assert.equal(await alerts(), 1);
  const [alert] = await Notification.find({ userId: owner.id, relatedOrderId: id, titleAr: 'دفعة متأخرة' }).lean();
  assert.match(alert.bodyAr, /غير مسدّدة/);
  // Already told: another reversal does not repeat it.
  await paymentTerms.rearmReminders(pharmacy.id, warehouse.id);
  await paymentTerms.sendDueReminders(at(lateDay, 12));
  assert.equal(await alerts(), 1);
});

test('approve, cash, cancel and advance at once leave one consistent order', async () => {
  for (let round = 0; round < 6; round += 1) {
    const id = (await place({ method: 'credit', installments: 2 })).order.id;
    const post = (user, path, body = {}) => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body),
      headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json' } }).then((r) => r.status);
    const moves = [
      () => post(owner, `/warehouse/orders/${id}/payment-terms`, { decision: 'approve' }),
      () => post(accountant, `/warehouse/orders/${id}/payment-terms`, { decision: 'cash' }),
      () => post(pharmacist, `/orders/${id}/cancel`),
      () => post(owner, `/warehouse/orders/${id}/advance-status`),
    ];
    const statuses = await Promise.all([...moves.slice(round % 4), ...moves.slice(0, round % 4)].map((move) => move()));
    assert.ok(statuses.every((status) => status < 500), statuses.join());
    const { status, paymentTerms: terms } = await Order.findById(id);
    if (status !== 'cancelled' && status !== 'pending') assert.notEqual(terms.status, 'requested');
    assert.equal(terms.method, terms.status === 'declined' ? 'cash' : 'credit');
    if (status !== 'cancelled') await call(pharmacist, `/orders/${id}/cancel`, 'POST');
  }
});

test('the reminder job and the parts read only what they need', async () => {
  const plan = await Order.find({ 'paymentTerms.nextCheckAt': { $type: 'date', $lte: new Date() } }).explain('queryPlanner');
  assert.match(JSON.stringify(plan.queryPlanner.winningPlan), /IXSCAN/);
});
