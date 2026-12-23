const mongoose = require('mongoose');
const Order = require('../models/order.model');
const Warehouse = require('../models/warehouse.model');
const Pharmacy = require('../models/pharmacy.model');
const LedgerEntry = require('../models/ledgerEntry.model');
const notificationService = require('./notification.service');
const ledger = require('./ledger.service');
const { ApiError } = require('../utils/ApiError');
const { settleAccount } = require('../utils/receivableAging');
const { businessDateOf, zoneOffsetMs } = require('../utils/businessTime');
const { emitToWarehouse, EVENTS } = require('../realtime');
const { addDays, nextCheckAt, NOTIFY_FROM_HOUR, NOTIFY_UNTIL_HOUR } = require('../utils/paymentTerms');

const AWAITING_APPROVAL = ['pending', 'confirmed', 'preparing'];
const REMINDER_BATCH = 200;

const formatSyp = (amount) => `${Number(amount).toLocaleString('en-US')}`;

// An order whose credit request nobody answered goes no further: the pharmacy
// has to know how it pays before anything is prepared for it. The message is
// Arabic because a warehouse app from before this feature shows it as it is.
function assertTermsDecided(order) {
  if (order.paymentTerms?.status !== 'requested') return;
  throw ApiError.conflict(
    'الصيدلية طلبت الدفع بالآجل. اقبل الآجل أو حوّل الطلب إلى نقدي أولاً (من التطبيق المحدّث أو لوحة الويب).',
    'PAYMENT_TERMS_PENDING'
  );
}

// The warehouse answers a credit request: 'approve' keeps the parts the
// pharmacy asked for, 'cash' turns the order back to cash. Decided once; the
// same answer again (a lost response) returns the order as it is.
async function decide(orderId, warehouseId, userId, decision) {
  if (decision !== 'approve' && decision !== 'cash') {
    throw ApiError.badRequest('Choose approve or cash.', undefined, 'INVALID_PAYMENT_DECISION');
  }
  if (!mongoose.Types.ObjectId.isValid(orderId)) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  const status = decision === 'approve' ? 'approved' : 'declined';

  if (decision === 'approve') {
    // The warehouse or the admin may have switched credit off since the order was placed.
    const warehouse = await Warehouse.findById(warehouseId).select('allowsCredit').lean();
    if (warehouse?.allowsCredit !== true) {
      const current = await Order.findOne({ _id: orderId, warehouseId });
      if (current?.paymentTerms?.status === 'approved') return current;
      if (!current) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
      throw creditNotAllowed();
    }
  }

  const decided = await Order.findOneAndUpdate(
    { _id: orderId, warehouseId, status: { $in: AWAITING_APPROVAL }, 'paymentTerms.status': 'requested' },
    {
      $set: {
        'paymentTerms.status': status,
        'paymentTerms.method': decision === 'approve' ? 'credit' : 'cash',
        'paymentTerms.decidedBy': userId,
        'paymentTerms.decidedAt': new Date(),
      },
      // Any edit or advance that read the order before this answer must reload.
      $inc: { __v: 1 },
    },
    { new: true }
  );
  if (!decided) {
    const order = await Order.findOne({ _id: orderId, warehouseId });
    if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
    if (order.paymentTerms?.status === status) return order;
    throw ApiError.conflict('This order has no credit request waiting.', 'PAYMENT_TERMS_ALREADY_DECIDED');
  }

  emitToWarehouse(decided.warehouseId, EVENTS.ORDER_STATUS_UPDATED, {
    orderId: decided._id.toString(),
    orderNumber: decided.orderNumber,
    warehouseId: decided.warehouseId.toString(),
    status: decided.status,
  });
  await notifyPharmacyOfDecision(decided);
  return decided;
}

function creditNotAllowed() {
  return ApiError.badRequest('هذا المستودع يبيع نقداً فقط حالياً.', undefined, 'CREDIT_NOT_ALLOWED');
}

// The warehouse lowered its limit while the cart was open.
function tooManyInstallments(max) {
  return ApiError.badRequest(
    `هذا المستودع يقبل الآجل على ${partsTextAr(max)} كحد أقصى. اختر عدداً أقل.`,
    undefined,
    'TOO_MANY_INSTALLMENTS'
  );
}

function partsTextAr(count) {
  if (count === 1) return 'دفعة واحدة';
  if (count === 2) return 'دفعتين';
  return count <= 10 ? `${count} دفعات` : `${count} دفعة`;
}

async function notifyPharmacyOfDecision(order) {
  try {
    const pharmacy = await Pharmacy.findById(order.pharmacyId, 'userId').lean();
    if (!pharmacy) return;
    const { status, installments } = order.paymentTerms;
    const approved = status === 'approved';
    const n = order.orderNumber;
    await notificationService.sendToUser(pharmacy.userId, {
      titleAr: approved ? 'تمت الموافقة على الآجل' : 'الدفع نقداً',
      titleEn: approved ? 'Credit approved' : 'Cash payment',
      bodyAr: approved
        ? `وافق المستودع على دفع طلبك رقم ${n} بالآجل على ${partsTextAr(installments)}. تبدأ المواعيد من يوم التسليم.`
        : `المستودع يطلب دفع طلبك رقم ${n} نقداً عند التسليم. إذا لم يناسبك ذلك يمكنك إلغاء الطلب قبل خروجه للتوصيل.`,
      bodyEn: approved
        ? `The warehouse approved credit for order #${n} in ${installments} part(s). Dates start on delivery day.`
        : `The warehouse asks for cash on delivery for order #${n}. If that does not suit you, cancel it before it goes out.`,
      type: 'order_update',
      relatedOrderId: order._id,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Payment terms notification failed.', err.message);
  }
}

// ---------------------------------------------------------------------------
// Where each part stands

const LEDGER_FIELDS = 'kind direction amountSyp effectiveAt sequence source.orderId metadata.orderId reversalOf';

// order id -> its dated parts, for the accounts a query covers.
async function schedulesFor(filter, session = null) {
  const orders = await Order.find({ ...filter, status: 'delivered', 'paymentTerms.status': 'approved' })
    .select('paymentTerms.schedule').session(session).lean();
  return new Map(orders
    .filter((order) => order.paymentTerms.schedule?.length)
    .map((order) => [String(order._id), order.paymentTerms.schedule]));
}

// Each part of a delivered credit order: paid so far, left, and whether it is
// late. Read off the ledger every time, so a payment, a return or a reversed
// mistake shows at once and nothing is stored twice. [] when the order has no
// parts, or its charge was reversed.
async function partsOf(order, { now = new Date(), session = null } = {}) {
  if (order.paymentTerms?.status !== 'approved' || !order.paymentTerms.schedule?.length) return [];
  // An undefined id would match nothing and read as "no parts", so a caller
  // that forgot to load one fails loudly instead.
  if (!order.pharmacyId || !order.warehouseId) throw new Error('partsOf needs the order\'s pharmacy and warehouse.');
  const account = { pharmacyId: order.pharmacyId, warehouseId: order.warehouseId };
  // One after the other: a session cannot run two operations at once.
  const ledgerAccount = await ledger.findAccount(order.pharmacyId, order.warehouseId, session);
  if (!ledgerAccount) return [];
  // By account, which is indexed: by pharmacy it would read the whole
  // warehouse's ledger.
  const entries = await LedgerEntry.find({ accountId: ledgerAccount._id }).select(LEDGER_FIELDS).session(session).lean();
  const schedules = await schedulesFor(account, session);
  const today = businessDateOf(now);
  return settleAccount(entries, { schedules }).pieces
    .filter((piece) => piece.part && piece.orderId === String(order._id))
    .sort((a, b) => a.part - b.part)
    .map((piece) => ({
      number: piece.part,
      amountSyp: piece.originalSyp,
      paidSyp: piece.originalSyp - piece.amountSyp,
      remainingSyp: piece.amountSyp,
      dueDate: piece.dueDate,
      state: piece.amountSyp === 0 ? 'paid' : piece.dueDate < today ? 'late' : 'open',
    }));
}

// ---------------------------------------------------------------------------
// Reminders (hourly, from server.js)

function businessHourOf(now) {
  return new Date(now.getTime() + zoneOffsetMs(now)).getUTCHours();
}

// Once per part: the pharmacy the day before it is due, and the warehouse once
// it is late. A part already paid is passed over in silence. Each order is
// claimed (a compare-and-swap on nextCheckAt) before anything is sent, so two
// servers never send the same reminder; a crash in between loses one reminder
// rather than repeating it. Returns how many notifications went out.
async function sendDueReminders(now = new Date()) {
  const hour = businessHourOf(now);
  if (hour < NOTIFY_FROM_HOUR || hour >= NOTIFY_UNTIL_HOUR) return 0;
  // $type as well: without it the partial index is not used.
  const orders = await Order.find({ 'paymentTerms.nextCheckAt': { $type: 'date', $lte: now } })
    .select('orderNumber pharmacyId warehouseId paymentTerms')
    .sort({ 'paymentTerms.nextCheckAt': 1 }).limit(REMINDER_BATCH);
  let sent = 0;
  for (const order of orders) {
    try {
      sent += await remindOrder(order, now);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`Payment reminder for order ${order.orderNumber} failed.`, err.message);
    }
  }
  return sent;
}

async function remindOrder(order, now) {
  const today = businessDateOf(now);
  const tomorrow = addDays(today, 1);
  const parts = new Map((await partsOf(order, { now })).map((part) => [part.number, part]));
  const upcoming = [], late = [];
  const schedule = order.paymentTerms.schedule.map((entry) => {
    const part = entry.toObject();
    const live = parts.get(part.number);
    const passedPaid = !(live?.remainingSyp > 0);
    if (!part.overdueNotifiedAt && part.dueDate < today) {
      if (!passedPaid) late.push(live);
      return { ...part, remindedAt: part.remindedAt ?? now, overdueNotifiedAt: now, passedPaid };
    }
    if (!part.remindedAt && part.dueDate <= tomorrow) {
      if (!passedPaid) upcoming.push(live);
      return { ...part, remindedAt: now, passedPaid };
    }
    return part;
  });
  const claimed = await Order.updateOne(
    { _id: order._id, 'paymentTerms.nextCheckAt': order.paymentTerms.nextCheckAt },
    { $set: { 'paymentTerms.schedule': schedule, 'paymentTerms.nextCheckAt': nextCheckAt(schedule) } }
  );
  if (claimed.modifiedCount !== 1) return 0;

  let sent = 0;
  for (const part of upcoming) { await remindPharmacy(order, part, today); sent += 1; }
  if (late.length) { await alertWarehouse(order, late); sent += 1; }
  return sent;
}

// A reversed payment can reopen a part whose notice was skipped because it was
// paid: that notice becomes due again. A part whose notice did go out is not
// told twice. Runs after the reversal is committed and never fails it.
async function rearmReminders(pharmacyId, warehouseId, now = new Date()) {
  try {
    const orders = await Order.find({
      warehouseId, pharmacyId, 'paymentTerms.status': 'approved', 'paymentTerms.schedule.passedPaid': true,
    }).select('pharmacyId warehouseId paymentTerms');
    const today = businessDateOf(now);
    for (const order of orders) {
      const open = new Set((await partsOf(order, { now }))
        .filter((part) => part.remainingSyp > 0).map((part) => part.number));
      const schedule = order.paymentTerms.schedule.map((entry) => {
        const part = entry.toObject();
        if (!part.passedPaid || !open.has(part.number)) return part;
        return { ...part, remindedAt: part.dueDate < today ? part.remindedAt : null, overdueNotifiedAt: null, passedPaid: false };
      });
      await Order.updateOne(
        { _id: order._id, 'paymentTerms.nextCheckAt': order.paymentTerms.nextCheckAt },
        { $set: { 'paymentTerms.schedule': schedule, 'paymentTerms.nextCheckAt': nextCheckAt(schedule) } }
      );
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Payment reminders were not re-armed after a reversal.', err.message);
  }
}

async function remindPharmacy(order, part, today) {
  const [pharmacy, warehouse] = await Promise.all([
    Pharmacy.findById(order.pharmacyId, 'userId').lean(),
    Warehouse.findById(order.warehouseId, 'nameAr nameEn').lean(),
  ]);
  if (!pharmacy) return;
  const isToday = part.dueDate === today;
  const amount = formatSyp(part.remainingSyp);
  await notificationService.sendToUser(pharmacy.userId, {
    titleAr: 'تذكير بموعد دفعة',
    titleEn: 'Payment reminder',
    bodyAr: `${isToday ? 'اليوم' : 'غداً'} موعد الدفعة ${part.number} من الطلب رقم ${order.orderNumber}: ${amount} ل.س${warehouse?.nameAr ? ` لـ${warehouse.nameAr}` : ''}.`,
    bodyEn: `Part ${part.number} of order #${order.orderNumber} is due ${isToday ? 'today' : 'tomorrow'}: ${amount} SYP${warehouse ? ` to ${warehouse.nameEn || warehouse.nameAr}` : ''}.`,
    type: 'order_update',
    relatedOrderId: order._id,
  });
}

async function alertWarehouse(order, late) {
  const { warehouseOrderRecipients } = require('./order.service');
  const [warehouse, pharmacy] = await Promise.all([
    Warehouse.findById(order.warehouseId).select('userId memberUserIds').lean(),
    Pharmacy.findById(order.pharmacyId, 'nameAr nameEn').lean(),
  ]);
  if (!warehouse?.userId) return;
  const amount = formatSyp(late.reduce((sum, part) => sum + part.remainingSyp, 0));
  const nameAr = pharmacy?.nameAr || pharmacy?.nameEn || 'الصيدلية';
  const nameEn = pharmacy?.nameEn || pharmacy?.nameAr || 'The pharmacy';
  await notificationService.sendToAll(await warehouseOrderRecipients(warehouse), {
    titleAr: 'دفعة متأخرة',
    titleEn: 'Late payment',
    bodyAr: `${nameAr}: مضى موعد ${amount} ل.س من الطلب رقم ${order.orderNumber} وما زالت غير مسدّدة. ما تقبضونه يسدّد الأقدم استحقاقاً أولاً.`,
    bodyEn: `${nameEn}: ${amount} SYP of order #${order.orderNumber} is past its date and still unpaid. What you collect settles the earliest due first.`,
    type: 'order_update',
    relatedOrderId: order._id,
  });
}

module.exports = {
  assertTermsDecided,
  creditNotAllowed,
  decide,
  partsOf,
  partsTextAr,
  rearmReminders,
  schedulesFor,
  sendDueReminders,
  tooManyInstallments,
};
