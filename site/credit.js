// How a credit order splits into weekly parts, for the example invoice on this
// page. The same rule as backend/src/utils/paymentTerms.js (splitAmount); the
// site's contract test compares the two, so the example never shows amounts the
// app would not.
(function () {
  "use strict";
  const splitAmount = (total, installments) => {
    if (!Number.isSafeInteger(total) || total <= 0) return [];
    const count = Math.min(installments, total);
    const share = Math.floor(total / count);
    const step = [100, 10].find((size) => share >= size * 10 && share >= size * count * 2) ?? 1;
    const later = Math.floor(share / step) * step;
    return [total - later * (count - 1), ...Array(count - 1).fill(later)];
  };
  globalThis.feniqCredit = { splitAmount, intervalDays: 7 };
})();
