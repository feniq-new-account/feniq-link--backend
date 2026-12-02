// A product's price in the currency it was entered in (owner's decision,
// 2026-12-01/02): a price a warehouse gives in lira STAYS that lira figure -
// it never moves with the dollar - and a price given in dollars stays dollars,
// converted to lira at the day's LiraScope rate wherever it is shown or
// charged.
//
// Product.price is the USD figure (and stays the one for a USD product). A
// lira-priced product additionally carries priceCurrency 'SYP' and priceSyp,
// the exact lira figure - and then priceSyp is the truth: Product.price is
// only that figure converted at the rate of the day it was entered, kept so
// readers that only know `price` (older app builds, sorting) still see a
// sensible number. Everything that prices money goes through this file
// instead of reading Product.price.
//
// The same rule covers a package (Advertisement): totalPriceSyp, when set, is
// its exact lira price; totalPriceUsd is then informational.

const PRICE_CURRENCIES = ['USD', 'SYP'];

function round2(value) {
  return Math.round(value * 100) / 100;
}

function isPositiveRate(usdToSyp) {
  return typeof usdToSyp === 'number' && Number.isFinite(usdToSyp) && usdToSyp > 0;
}

// True when the product's price was given in lira and must be charged as is.
function isSypPriced(product) {
  return (
    product?.priceCurrency === 'SYP' &&
    typeof product.priceSyp === 'number' &&
    Number.isFinite(product.priceSyp) &&
    product.priceSyp >= 0
  );
}

// The currency the product's price is held in - 'USD' for every product
// written before currencies existed.
function priceCurrencyOf(product) {
  return isSypPriced(product) ? 'SYP' : 'USD';
}

// One unit, in lira, before any discount. A lira product: its own figure,
// rate or no rate. A dollar product: converted at `usdToSyp` and rounded to
// the lira (null without a rate).
function unitPriceSyp(product, usdToSyp) {
  if (isSypPriced(product)) return product.priceSyp;
  if (!isPositiveRate(usdToSyp)) return null;
  return Math.round(product.price * usdToSyp);
}

// One unit, in dollars, before any discount. A dollar product: its own
// figure. A lira product: its lira figure at `usdToSyp`, to the cent - or,
// without a rate, the USD figure stored when it was entered.
function unitPriceUsd(product, usdToSyp) {
  if (isSypPriced(product) && isPositiveRate(usdToSyp)) {
    return round2(product.priceSyp / usdToSyp);
  }
  return product.price;
}

// True when a package's total was given in lira.
function isSypPricedPackage(advertisement) {
  return (
    typeof advertisement?.totalPriceSyp === 'number' &&
    Number.isFinite(advertisement.totalPriceSyp) &&
    advertisement.totalPriceSyp >= 0
  );
}

// One copy of a package, in lira. `advertisement` may be the live document or
// an order's frozen snapshot (both carry totalPriceUsd and, when set,
// totalPriceSyp). Null for a dollar package without a rate.
function packageTotalSyp(advertisement, usdToSyp) {
  if (isSypPricedPackage(advertisement)) return advertisement.totalPriceSyp;
  if (!isPositiveRate(usdToSyp)) return null;
  return Math.round(advertisement.totalPriceUsd * usdToSyp);
}

// One copy of a package, in dollars (see unitPriceUsd).
function packageTotalUsd(advertisement, usdToSyp) {
  if (isSypPricedPackage(advertisement) && isPositiveRate(usdToSyp)) {
    return round2(advertisement.totalPriceSyp / usdToSyp);
  }
  return advertisement.totalPriceUsd;
}

// A package group on an order, in lira, for all its copies - from the
// order's FROZEN snapshot (order.model.js), never the live Advertisement or
// today's rate. A lira package: its lira price x copies, exactly. A dollar
// package: the USD total for all copies at the snapshot's own rate, rounded
// once - unchanged from before lira packages, so an old order reads the same.
function packageGroupTotalSyp(snapshot, copies) {
  if (isSypPricedPackage(snapshot)) return snapshot.totalPriceSyp * copies;
  return Math.round((snapshot?.totalPriceUsd ?? 0) * copies * (snapshot?.usdToSyp ?? 0));
}

// The two fields every product shape carries so a client can tell a lira
// price from a dollar one: `priceCurrency`, and `priceSyp` - the exact lira
// figure of a lira-priced product (null for a dollar product).
function priceCurrencyFields(product) {
  const sypPriced = isSypPriced(product);
  return { priceCurrency: sypPriced ? 'SYP' : 'USD', priceSyp: sypPriced ? product.priceSyp : null };
}

module.exports = {
  PRICE_CURRENCIES,
  round2,
  isSypPriced,
  priceCurrencyOf,
  unitPriceSyp,
  unitPriceUsd,
  isSypPricedPackage,
  packageTotalSyp,
  packageTotalUsd,
  packageGroupTotalSyp,
  priceCurrencyFields,
};
