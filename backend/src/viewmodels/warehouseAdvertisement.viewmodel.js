const {
  isSypPriced,
  unitPriceUsd,
  unitPriceSyp,
  priceCurrencyFields,
  packageTotalUsd,
  packageTotalSyp,
  isSypPricedPackage,
} = require('../utils/productPrice');

// Allow-list serializer, same shape convention as warehouseOffer.viewmodel.js:
// prices cross the boundary spelled out as `*Usd`, never as the bare `price`
// the Mongoose field is called.
//
// A package carries no per-product price of its own: every `priceUsd` here is
// the product's CURRENT catalog price, read live. `null` means the product is
// gone (it can't be ordered in that state - createOrder rejects it).
//
// Fixed lira prices (additive): with the day's rate, `priceUsd` is a lira-
// priced product's lira price at that rate, `unitPriceSyp` is the lira price
// one unit is charged, and `priceCurrency`/`priceSyp` say which it was entered
// in (utils/productPrice.js).
function serializeItem(item, productById, usdToSyp = null) {
  const product = productById.get(item.productId.toString()) ?? null;
  return {
    productId: item.productId,
    productNameAr: product ? product.nameAr : null,
    productNameEn: product ? product.nameEn : null,
    priceUsd: product ? unitPriceUsd(product, usdToSyp) : null,
    unitPriceSyp: product ? unitPriceSyp(product, usdToSyp) : null,
    ...(product ? priceCurrencyFields(product) : { priceCurrency: null, priceSyp: null }),
    quantity: item.quantity,
  };
}

// The quantity-weighted sum of the products' current catalog prices, and the
// saving % the package total represents against it. Both derived here so web,
// admin and the pharmacy app all show the same figure.
function itemsTotalUsd(items) {
  return (
    Math.round(items.reduce((sum, item) => sum + (item.priceUsd ?? 0) * (item.quantity ?? 1), 0) * 100) / 100
  );
}

// The same sum in lira, from each item's `unitPriceSyp`. Null when any line
// has no lira price (a dollar product without a rate, or a product gone).
function itemsTotalSyp(items) {
  let sum = 0;
  for (const item of items) {
    if (typeof item.unitPriceSyp !== 'number') return null;
    sum += item.unitPriceSyp * (item.quantity ?? 1);
  }
  return sum;
}

function savingPercentage(sumUsd, totalPriceUsd) {
  if (!(sumUsd > 0)) return 0;
  // Clamped at 0: a total at or above the sum just means "no saving".
  return Math.max(0, Math.round(((sumUsd - totalPriceUsd) / sumUsd) * 100));
}

// The package's totals in both currencies, and its saving %. Once anything in
// it is priced in lira (the package or one of its products) the saving is
// worked out in lira, so it never moves with the rate; an all-dollar package
// keeps the USD figure it always had.
function packageTotals(advertisement, items, usdToSyp) {
  const sumUsd = itemsTotalUsd(items);
  const sumSyp = itemsTotalSyp(items);
  const totalUsd = packageTotalUsd(advertisement, usdToSyp);
  const totalSyp = packageTotalSyp(advertisement, usdToSyp);
  const anyLira =
    isSypPricedPackage(advertisement) ||
    items.some((item) => item.priceCurrency === 'SYP' || (item.product && isSypPriced(item.product)));
  const saving =
    anyLira && sumSyp !== null && totalSyp !== null
      ? savingPercentage(sumSyp, totalSyp)
      : savingPercentage(sumUsd, totalUsd);
  return {
    sumUsd,
    sumSyp,
    totalPriceUsd: totalUsd,
    // The lira price of one copy: exact for a lira package, at the day's rate
    // for a dollar one (null without a rate).
    totalPriceSypAtRate: totalSyp,
    // Set only when the package was priced in lira - its exact price.
    totalPriceSyp: isSypPricedPackage(advertisement) ? advertisement.totalPriceSyp : null,
    priceCurrency: isSypPricedPackage(advertisement) ? 'SYP' : 'USD',
    savingPercentage: saving,
  };
}

function serializeAdvertisement(advertisement, productById, usdToSyp = null) {
  const items = advertisement.items.map((item) => serializeItem(item, productById, usdToSyp));
  const totals = packageTotals(advertisement, items, usdToSyp);
  return {
    id: advertisement._id,
    advertisementNumber: advertisement.advertisementNumber ?? null,
    titleAr: advertisement.titleAr,
    titleEn: advertisement.titleEn,
    items,
    calculatedItemsTotalUsd: totals.sumUsd,
    calculatedItemsTotalSyp: totals.sumSyp,
    totalPriceUsd: totals.totalPriceUsd,
    totalPriceSyp: totals.totalPriceSyp,
    totalPriceSypAtRate: totals.totalPriceSypAtRate,
    priceCurrency: totals.priceCurrency,
    imageUrl: advertisement.imageUrl ?? null,
    savingPercentage: totals.savingPercentage,
    startDate: advertisement.startDate,
    endDate: advertisement.endDate,
    status: advertisement.status,
    rejectionNote: advertisement.rejectionNote,
    // The pause switch - its own layer, independent of `status`. `!== false`
    // so a package saved before the field existed reports available.
    isAvailable: advertisement.isAvailable !== false,
    createdAt: advertisement.createdAt,
  };
}

function toAdvertisementResponse({ advertisement, productById }, usdToSyp = null) {
  return { advertisement: serializeAdvertisement(advertisement, productById, usdToSyp) };
}

function toAdvertisementListResponse(rows, usdToSyp = null) {
  return {
    advertisements: rows.map(({ advertisement, productById }) =>
      serializeAdvertisement(advertisement, productById, usdToSyp)
    ),
  };
}

module.exports = {
  serializeAdvertisement,
  toAdvertisementResponse,
  toAdvertisementListResponse,
  // Shared with advertisement.viewmodel.js so the pharmacy-facing shape
  // computes the same products-total and saving %.
  itemsTotalUsd,
  itemsTotalSyp,
  savingPercentage,
  packageTotals,
};
