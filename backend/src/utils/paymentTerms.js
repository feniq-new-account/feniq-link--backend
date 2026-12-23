const { ApiError } = require('./ApiError');
const { businessDateOf, zonedTimeToInstant } = require('./businessTime');

// How an order is paid: cash, or on credit in weekly parts (owner decision
// 2026-12-22). Each warehouse chooses whether it sells on credit and over how
// many parts at most (owner decision 2026-12-23: warehouse.creditMaxInstallments). The pharmacy asks for it in the cart, the warehouse
// accepts it or turns the order back to cash, and the dates run from the day
// the order is delivered. No interest and no late fee: the parts always add up
// to exactly what the order costs.
//
// Nothing here moves money. The ledger still carries ONE charge per order and
// payments stay on the account; the parts only say when each piece of that
// charge is due.

// The most any warehouse may offer, and what one offers until it chooses.
const MAX_INSTALLMENTS = 12;
const DEFAULT_MAX_INSTALLMENTS = 3;
const INTERVAL_DAYS = 7;
const DAY_MS = 86400000;
// Reminders go out from this hour, and never after the later one (Damascus).
const NOTIFY_FROM_HOUR = 9;
const NOTIFY_UNTIL_HOUR = 20;

function invalidTerms() {
  return ApiError.badRequest('طريقة الدفع غير صحيحة.', undefined, 'INVALID_PAYMENT_TERMS');
}

// The cart's choice as sent: absent (an app from before this existed) is null,
// and the order then behaves exactly as it always did.
function parsePaymentTerms(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalidTerms();
  if (value.method === 'cash') return { method: 'cash', installments: 1 };
  if (value.method !== 'credit') throw invalidTerms();
  const installments = value.installments ?? 1;
  if (!Number.isInteger(installments) || installments < 1 || installments > MAX_INSTALLMENTS) {
    throw invalidTerms();
  }
  return { method: 'credit', installments };
}

// How many parts this warehouse offers at most.
function maxInstallmentsOf(warehouse) {
  const value = warehouse?.creditMaxInstallments;
  return Number.isInteger(value) && value >= 1 && value <= MAX_INSTALLMENTS ? value : DEFAULT_MAX_INSTALLMENTS;
}

// 100,000 over 3 -> 33,400 + 33,300 + 33,300. Later parts are rounded down to
// a sum that is easy to hand over; the first carries the rest, so the parts
// always add up to the total exactly.
function splitAmount(totalSyp, installments) {
  if (!Number.isSafeInteger(totalSyp) || totalSyp <= 0) return [];
  const count = Math.min(installments, totalSyp);
  const share = Math.floor(totalSyp / count);
  // A smaller step over many parts, so the first is never far above the rest.
  const step = [100, 10].find((size) => share >= size * 10 && share >= size * count * 2) ?? 1;
  const later = Math.floor(share / step) * step;
  return [totalSyp - later * (count - 1), ...Array(count - 1).fill(later)];
}

// What the cart shows before anyone commits: every plan on offer, with its
// amounts and how many days after delivery each part falls due.
function paymentOptions(totalSyp, warehouse) {
  const creditAllowed = warehouse?.allowsCredit === true && totalSyp > 0;
  const maxInstallments = maxInstallmentsOf(warehouse);
  return {
    creditAllowed,
    maxInstallments,
    intervalDays: INTERVAL_DAYS,
    plans: creditAllowed
      ? Array.from({ length: Math.min(maxInstallments, totalSyp) }, (_, i) => ({
          installments: i + 1,
          parts: planParts(totalSyp, i + 1),
        }))
      : [],
  };
}

function planParts(totalSyp, installments, intervalDays = INTERVAL_DAYS) {
  return splitAmount(totalSyp, installments).map((amountSyp, index) => ({
    number: index + 1,
    amountSyp,
    daysAfterDelivery: intervalDays * (index + 1),
  }));
}

function addDays(dateOnly, days) {
  return new Date(Date.parse(`${dateOnly}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

// The dated parts, frozen when the order is delivered. A due date is a
// calendar day in Damascus ("YYYY-MM-DD"), not an instant.
function buildSchedule(totalSyp, terms, deliveredAt) {
  const deliveredOn = businessDateOf(deliveredAt);
  return planParts(totalSyp, terms.installments, terms.intervalDays).map((part) => ({
    number: part.number,
    amountSyp: part.amountSyp,
    dueDate: addDays(deliveredOn, part.daysAfterDelivery),
    remindedAt: null,
    overdueNotifiedAt: null,
  }));
}

function morningOf(dateOnly) {
  const [year, month, day] = dateOnly.split('-').map(Number);
  return zonedTimeToInstant(year, month, day, NOTIFY_FROM_HOUR);
}

// When the reminder job next has something to look at on this schedule: the
// day before a part is due, then the day after it. null once all is handled.
function nextCheckAt(schedule) {
  const times = [];
  for (const part of schedule) {
    if (!part.remindedAt) times.push(morningOf(addDays(part.dueDate, -1)));
    if (!part.overdueNotifiedAt) times.push(morningOf(addDays(part.dueDate, 1)));
  }
  return times.length ? new Date(Math.min(...times)) : null;
}

module.exports = {
  DEFAULT_MAX_INSTALLMENTS,
  MAX_INSTALLMENTS,
  maxInstallmentsOf,
  INTERVAL_DAYS,
  NOTIFY_FROM_HOUR,
  NOTIFY_UNTIL_HOUR,
  parsePaymentTerms,
  splitAmount,
  paymentOptions,
  planParts,
  addDays,
  buildSchedule,
  nextCheckAt,
};
