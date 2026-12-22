const { businessDateOf, startOfBusinessDay } = require('./businessTime');
const DAY = 86400000;
const dayNumber = (date) => Date.parse(`${businessDateOf(new Date(date))}T00:00:00Z`) / DAY;

// Payments are account-level, not allocated to invoices. For monitoring we
// settle whatever fell due first: an invoice is due the day it was charged,
// and one sold in parts (utils/paymentTerms.js) is due part by part. So a
// pharmacy paying every part of two overlapping orders on time is never late
// on the newer one. With no order in parts this is simply oldest debit first.
//
// A return - and return credit used on a new invoice - reduces its own invoice
// before that allocation. Reversed entries and their originals cancel fully,
// so reversing a recent payment restores the age of the old invoice.
//
// `schedules`: Map of order id -> [{ number, amountSyp, dueDate }]. Returns
// one piece per invoice, or per part, with what is still unpaid on it.
function settleAccount(entries, { schedules = new Map() } = {}) {
  const reversed = new Set(entries.filter((row) => row.reversalOf).map((row) => String(row.reversalOf)));
  const live = entries.filter((row) => !row.reversalOf && !reversed.has(String(row._id)));
  const pieces = live.filter((row) => row.direction === 'debit').flatMap((row) => {
    const at = new Date(row.effectiveAt);
    const lot = { orderId: row.source?.orderId ? String(row.source.orderId) : null,
      knownAge: row.kind === 'charge', at, sequence: row.sequence };
    const schedule = lot.knownAge ? schedules.get(lot.orderId) : null;
    if (!schedule?.length || schedule.reduce((sum, part) => sum + part.amountSyp, 0) !== row.amountSyp) {
      return [{ ...lot, part: null, dueDate: null, dueAt: at, originalSyp: row.amountSyp, amountSyp: row.amountSyp }];
    }
    return schedule.map((part) => ({ ...lot, part: part.number, dueDate: part.dueDate,
      dueAt: startOfBusinessDay(part.dueDate), originalSyp: part.amountSyp, amountSyp: part.amountSyp }));
  }).sort((a, b) => a.dueAt - b.dueAt || a.at - b.at || a.sequence - b.sequence || (a.part ?? 0) - (b.part ?? 0));
  let pooledCredit = 0;
  for (const row of live.filter((entry) => entry.direction === 'credit')) {
    let remaining = row.amountSyp;
    const target = row.kind === 'return_credit' ? row.metadata?.orderId
      : row.kind === 'return_credit_application' ? row.source?.orderId : null;
    if (target) {
      for (const piece of pieces.filter((item) => item.orderId === String(target))) {
        const used = Math.min(piece.amountSyp, remaining);
        piece.amountSyp -= used; remaining -= used;
      }
    }
    pooledCredit += remaining;
  }
  for (const piece of pieces) {
    const paid = Math.min(piece.amountSyp, pooledCredit);
    piece.amountSyp -= paid; pooledCredit -= paid;
  }
  return { pieces, creditSyp: pooledCredit };
}

// `overdueSyp` is what is past the date it was agreed for: a part after its
// due day, any other invoice once it is `overdueDays` old. The buckets stay
// about the age of the invoice.
function ageAccount(entries, { overdueDays = 15, now = new Date(), schedules } = {}) {
  const { pieces, creditSyp } = settleAccount(entries, { schedules });
  const today = businessDateOf(now);
  const buckets = [0, 0, 0, 0];
  let oldestUnpaidAt = null;
  let overdueSyp = 0, unknownAgeSyp = 0;
  for (const piece of pieces) {
    if (!piece.amountSyp) continue;
    if (!piece.knownAge) { unknownAgeSyp += piece.amountSyp; continue; }
    const days = Math.max(0, dayNumber(now) - dayNumber(piece.at));
    const index = days < overdueDays ? 0 : days < 2 * overdueDays ? 1 : days < 4 * overdueDays ? 2 : 3;
    buckets[index] += piece.amountSyp;
    if (piece.dueDate ? piece.dueDate < today : days >= overdueDays) overdueSyp += piece.amountSyp;
    if (!oldestUnpaidAt || piece.at < oldestUnpaidAt) oldestUnpaidAt = piece.at;
  }
  const debtSyp = unknownAgeSyp + buckets.reduce((sum, amount) => sum + amount, 0);
  return { debtSyp, unknownAgeSyp, creditSyp, overdueSyp, buckets, oldestUnpaidAt,
    oldestAgeDays: oldestUnpaidAt ? Math.max(0, dayNumber(now) - dayNumber(oldestUnpaidAt)) : 0 };
}
module.exports = { ageAccount, settleAccount, dayNumber };
