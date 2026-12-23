// Cash or credit in up to three weekly parts (owner decision 2026-12-22): the
// arithmetic of the parts, and how payments settle them. No database.
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1/unused';
process.env.JWT_SECRET ||= 'feniq-payment-terms-tests-at-least-32-characters';
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitAmount, paymentOptions, parsePaymentTerms, buildSchedule, nextCheckAt } = require('../src/utils/paymentTerms');
const { ageAccount, settleAccount } = require('../src/utils/receivableAging');
const { computeOrderFingerprint } = require('../src/services/order.service');

test('the parts always add up to the total, the first carries the rest', () => {
  assert.deepEqual(splitAmount(100000, 3), [33400, 33300, 33300]);
  assert.deepEqual(splitAmount(100000, 1), [100000]);
  assert.deepEqual(splitAmount(100001, 2), [50001, 50000]);
  assert.deepEqual(splitAmount(2, 3), [1, 1], 'never a part of nothing');
  assert.deepEqual(splitAmount(0, 3), []);
  for (const total of [1, 7, 99, 100, 299, 301, 1000, 2999, 3001, 54321, 987654321]) {
    for (const count of [1, 2, 3]) {
      const parts = splitAmount(total, count);
      assert.equal(parts.reduce((a, b) => a + b, 0), total);
      assert.ok(parts.every((part) => part > 0));
      assert.equal(Math.max(...parts), parts[0]);
    }
  }
});

test('plans are offered only where credit is allowed and something is owed', () => {
  assert.equal(paymentOptions(100000, { allowsCredit: false }).creditAllowed, false);
  assert.deepEqual(paymentOptions(100000, undefined).plans, []);
  assert.equal(paymentOptions(0, { allowsCredit: true }).creditAllowed, false);
  const { plans, maxInstallments } = paymentOptions(100000, { allowsCredit: true });
  assert.equal(maxInstallments, 3);
  assert.deepEqual(plans.map((plan) => plan.installments), [1, 2, 3]);
  assert.deepEqual(plans[2].parts.map((part) => part.daysAfterDelivery), [7, 14, 21]);
});

test('over many parts the first stays close to the others', () => {
  for (const total of [1200, 13190, 25093, 100001]) {
    for (let count = 1; count <= 12; count += 1) {
      const parts = splitAmount(total, count);
      assert.equal(parts.reduce((a, b) => a + b, 0), total);
      assert.ok(parts[0] <= (parts[1] ?? total) * 1.5, `${total} over ${count}: ${parts}`);
    }
  }
});

test('the warehouse decides how many parts it offers', () => {
  const offered = (creditMaxInstallments) =>
    paymentOptions(100000, { allowsCredit: true, creditMaxInstallments }).plans.length;
  assert.deepEqual([1, 5, 12].map(offered), [1, 5, 12]);
  // Anything unusable falls back to the default rather than offering none.
  assert.deepEqual([undefined, null, 0, 13, 2.5].map(offered), [3, 3, 3, 3, 3]);
});

test('only cash, or credit in 1 to 12 whole parts, is accepted', () => {
  assert.equal(parsePaymentTerms(undefined), null);
  assert.equal(parsePaymentTerms(null), null);
  assert.deepEqual(parsePaymentTerms({ method: 'cash', installments: 9 }), { method: 'cash', installments: 1 });
  assert.deepEqual(parsePaymentTerms({ method: 'credit' }), { method: 'credit', installments: 1 });
  for (const bad of ['credit', [], {}, { method: 'barter' }, { method: 'credit', installments: 0 },
    { method: 'credit', installments: 13 }, { method: 'credit', installments: 1.5 }, { method: 'credit', installments: '2' }]) {
    assert.throws(() => parsePaymentTerms(bad), (err) => err.code === 'INVALID_PAYMENT_TERMS');
  }
});

test('due days are Damascus days, counted from the day of delivery', () => {
  // 22:30 UTC is already the 11th in Damascus.
  const schedule = buildSchedule(100000, { installments: 3, intervalDays: 7 }, new Date('2027-01-10T22:30:00Z'));
  assert.deepEqual(schedule.map((part) => part.dueDate), ['2027-01-18', '2027-01-25', '2027-02-01']);
  assert.equal(nextCheckAt(schedule).toISOString(), '2027-01-17T06:00:00.000Z', '9:00 in Damascus the day before');
  assert.equal(nextCheckAt(schedule.map((p) => ({ ...p, remindedAt: 1, overdueNotifiedAt: 1 }))), null);
});

test('asking for credit is a different order under one key; cash hashes as before', () => {
  const base = { warehouseId: 'w', items: [], packageRequests: [], notes: null };
  const plain = computeOrderFingerprint(base);
  assert.equal(computeOrderFingerprint({ ...base, paymentTerms: { method: 'cash', installments: 1 } }), plain);
  const two = computeOrderFingerprint({ ...base, paymentTerms: { method: 'credit', installments: 2 } });
  assert.notEqual(two, plain);
  assert.notEqual(computeOrderFingerprint({ ...base, paymentTerms: { method: 'credit', installments: 3 } }), two);
});

let seq = 0;
const row = (kind, direction, amountSyp, date, extra = {}) => ({ _id: `e${(seq += 1)}`, kind, direction, amountSyp,
  sequence: seq, effectiveAt: new Date(date), ...extra });
const charge = (orderId, amount, date) => row('charge', 'debit', amount, date, { source: { orderId } });
const pay = (amount, date) => row('payment', 'credit', amount, date);
const parts = (...list) => list.map(([amountSyp, dueDate], i) => ({ number: i + 1, amountSyp, dueDate }));
const left = (entries, schedules) => settleAccount(entries, { schedules }).pieces
  .map((p) => [p.orderId, p.part, p.amountSyp]);

test('two overlapping orders paid on time are never late', () => {
  const schedules = new Map([
    ['a', parts([40, '2027-01-08'], [30, '2027-01-15'], [30, '2027-01-22'])],
    ['b', parts([40, '2027-01-11'], [30, '2027-01-18'], [30, '2027-01-25'])],
  ]);
  const entries = [charge('a', 100, '2027-01-01T10:00:00Z'), charge('b', 100, '2027-01-04T10:00:00Z'),
    pay(40, '2027-01-08T10:00:00Z'), pay(40, '2027-01-11T10:00:00Z')];
  assert.deepEqual(left(entries, schedules).slice(0, 3), [['a', 1, 0], ['b', 1, 0], ['a', 2, 30]]);
  const aged = ageAccount(entries, { schedules, now: new Date('2027-01-12T10:00:00Z') });
  assert.equal(aged.overdueSyp, 0);
  assert.equal(aged.debtSyp, 120);
  // Without the dates this would be one old invoice; the debt itself agrees.
  assert.equal(ageAccount(entries, { now: new Date('2027-01-12T10:00:00Z') }).debtSyp, 120);
});

test('a part is overdue the day after its date; later parts are not, however old the invoice', () => {
  const schedules = new Map([['a', parts([40, '2027-01-08'], [30, '2027-01-15'], [30, '2027-01-22'])]]);
  const entries = [charge('a', 100, '2027-01-01T10:00:00Z')];
  const overdue = (now) => ageAccount(entries, { schedules, now: new Date(now) }).overdueSyp;
  assert.equal(overdue('2027-01-08T20:00:00Z'), 0, 'its own day is not late');
  assert.equal(overdue('2027-01-09T08:00:00Z'), 40);
  assert.equal(overdue('2027-01-20T08:00:00Z'), 70, 'the third part is not due yet on day 19');
});

test('a return comes off its own order, a reversed payment puts the part back', () => {
  const schedules = new Map([['b', parts([50, '2027-01-20'], [50, '2027-01-27'])]]);
  const old = charge('a', 100, '2027-01-01T10:00:00Z');
  const fresh = charge('b', 100, '2027-01-13T10:00:00Z');
  const credit = row('return_credit', 'credit', 60, '2027-01-14T10:00:00Z', { metadata: { orderId: 'b' } });
  assert.deepEqual(left([old, fresh, credit], schedules), [['a', null, 100], ['b', 1, 0], ['b', 2, 40]]);
  const used = row('return_credit_application', 'credit', 20, '2027-01-13T10:00:00Z', { source: { orderId: 'b' } });
  assert.deepEqual(left([old, fresh, used], schedules), [['a', null, 100], ['b', 1, 30], ['b', 2, 50]]);
  const paid = pay(150, '2027-01-20T10:00:00Z');
  assert.deepEqual(left([old, fresh, paid], schedules), [['a', null, 0], ['b', 1, 0], ['b', 2, 50]]);
  const reversal = row('payment_reversal', 'debit', 150, '2027-01-21T10:00:00Z', { reversalOf: paid._id });
  assert.deepEqual(left([old, fresh, paid, reversal], schedules), [['a', null, 100], ['b', 1, 50], ['b', 2, 50]]);
});
