const { planParts } = require('../utils/paymentTerms');

// How the order is paid, for both sides' order screens. null on an order from
// an app that never asked. `parts` are the amounts and dates: the real ones
// once delivered (`liveParts`, read off the ledger by paymentTerms.service.js),
// and before that what the order would split into at its current total, with
// no date yet - only how many days after delivery.
function serializePaymentTerms(order, liveParts = []) {
  const terms = order.paymentTerms;
  if (!terms) return null;
  const credit = terms.method === 'credit';
  const planned = credit && order.status !== 'delivered' && order.status !== 'cancelled';
  return {
    method: terms.method,
    installments: terms.installments,
    intervalDays: terms.intervalDays,
    status: terms.status ?? null,
    decidedAt: terms.decidedAt ?? null,
    parts: liveParts.length > 0
      ? liveParts
      : planned
        ? planParts(order.finalPrice, terms.installments, terms.intervalDays).map((part) => ({
            ...part, paidSyp: 0, remainingSyp: part.amountSyp, dueDate: null, state: 'planned',
          }))
        : [],
  };
}

module.exports = { serializePaymentTerms };
