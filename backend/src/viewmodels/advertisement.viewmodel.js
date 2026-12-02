const { effectiveImage } = require('../utils/productImage');

// The pharmacist-facing shape of a warehouse advertisement package.
//
// Prices stay USD across the boundary (`*Usd`), like every other product price
// in this API - the Flutter client converts to SYP for display through its one
// existing currency formatter (core/utils/currency_formatter.dart).
//
// A package carries no per-product price: every `priceUsd` is the product's
// CURRENT catalog price. The package total (`totalPriceUsd`) is what the
// pharmacy pays; the gap between the sum of the catalog prices and that total
// is the saving.
const { packageTotals } = require('./warehouseAdvertisement.viewmodel');
const { unitPriceUsd, unitPriceSyp, priceCurrencyFields } = require('../utils/productPrice');
const { resolveProductIdentity } = require('../services/productCatalog.service');

// What is in a package, shown in full (additive - older app builds ignore
// them): the company, strength and dosage form of each medicine.
function identityFacts(product) {
  if (!product) return { manufacturerAr: null, manufacturerEn: null, strength: null, dosageForm: null };
  const identity = resolveProductIdentity(product);
  return {
    manufacturerAr: identity.manufacturerAr ?? null,
    manufacturerEn: identity.manufacturerEn ?? null,
    strength: identity.strength ?? null,
    dosageForm: identity.dosageForm ?? null,
  };
}

function serializeItem(item, productById, usdToSyp = null) {
  const product = productById.get(item.productId.toString()) ?? null;
  return {
    productId: item.productId,
    nameAr: product ? product.nameAr : null,
    nameEn: product ? product.nameEn : null,
    ...identityFacts(product),
    image: effectiveImage(product),
    unitAr: product ? product.unitAr : null,
    unitEn: product ? product.unitEn : null,
    // The current catalog price. Null when the product is gone. A lira-
    // priced product: its lira price at the day's rate, and `unitPriceSyp` /
    // `priceSyp` carry the exact lira figure (utils/productPrice.js).
    priceUsd: product ? unitPriceUsd(product, usdToSyp) : null,
    unitPriceSyp: product ? unitPriceSyp(product, usdToSyp) : null,
    ...(product ? priceCurrencyFields(product) : { priceCurrency: null, priceSyp: null }),
    quantity: item.quantity,
    isAvailable: product ? product.isAvailable : false,
  };
}

function serializeActiveAdvertisement({ advertisement, productById, warehouse }, usdToSyp = null) {
  const items = advertisement.items.map((item) => serializeItem(item, productById, usdToSyp));
  const totals = packageTotals(advertisement, items, usdToSyp);
  return {
    id: advertisement._id,
    titleAr: advertisement.titleAr,
    titleEn: advertisement.titleEn,
    warehouseId: advertisement.warehouseId,
    warehouseNameAr: warehouse ? warehouse.nameAr : null,
    warehouseNameEn: warehouse ? warehouse.nameEn : null,
    items,
    // The sum of the products' current catalog prices, next to the package
    // total - the difference is the saving. Derived, never stored.
    itemsTotalUsd: totals.sumUsd,
    totalPriceUsd: totals.totalPriceUsd,
    // Fixed lira prices (additive): `totalPriceSyp` is set only on a package
    // priced in lira - its exact price, which the app shows as is; the lira
    // totals at the day's rate are alongside (`priceRate`).
    totalPriceSyp: totals.totalPriceSyp,
    totalPriceSypAtRate: totals.totalPriceSypAtRate,
    itemsTotalSyp: totals.sumSyp,
    priceCurrency: totals.priceCurrency,
    priceRate: usdToSyp > 0 ? usdToSyp : null,
    imageUrl: advertisement.imageUrl ?? null,
    savingPercentage: totals.savingPercentage,
    endDate: advertisement.endDate,
  };
}

function toActiveAdvertisementsResponse(rows, usdToSyp = null) {
  return { advertisements: rows.map((row) => serializeActiveAdvertisement(row, usdToSyp)) };
}

// Deliberately the same { warehouse, items, unavailableItems } shape
// order.viewmodel.js's toReorderResponse emits, so the Flutter cart parses a
// tapped advertisement with the code it already has for a reorder. The only
// additions are the package's own identity and its two totals - the figures
// the cart needs to show the discount before checkout. They are display-only:
// createOrder re-reads all of them from the database and never trusts what
// the client sends back.
function toAdvertisementCartResponse({ advertisement, warehouse, items, unavailableItems, isAvailable }, usdToSyp = null) {
  const lines = items.map(({ product, quantity }) => ({
    product,
    quantity,
    priceUsd: unitPriceUsd(product, usdToSyp),
    unitPriceSyp: unitPriceSyp(product, usdToSyp),
  }));
  const totals = packageTotals(advertisement, lines, usdToSyp);
  return {
    advertisementCart: {
      advertisementId: advertisement._id,
      titleAr: advertisement.titleAr,
      titleEn: advertisement.titleEn,
      warehouseId: advertisement.warehouseId,
      warehouseNameAr: warehouse ? warehouse.nameAr : null,
      warehouseNameEn: warehouse ? warehouse.nameEn : null,
      // Whether the package can still be bought. False once its warehouse or
      // an admin has paused it: the payload is still complete, so a cart that
      // already holds the package can show what it is and why it can't be
      // ordered, and checkout refuses it with PACKAGE_UNAVAILABLE.
      isAvailable: isAvailable ?? true,
      totalPriceUsd: totals.totalPriceUsd,
      // Fixed lira prices (additive), as on the package card.
      totalPriceSyp: totals.totalPriceSyp,
      totalPriceSypAtRate: totals.totalPriceSypAtRate,
      itemsTotalSyp: totals.sumSyp,
      priceCurrency: totals.priceCurrency,
      priceRate: usdToSyp > 0 ? usdToSyp : null,
      // Quantity-weighted sum of the AVAILABLE items' current catalog prices -
      // the figure the cart shows the package discount against. A gone/
      // unavailable product isn't in `items`, and can't be ordered anyway.
      itemsTotalUsd: totals.sumUsd,
      items: lines.map(({ product, quantity, priceUsd, unitPriceSyp: lineSyp }) => ({
        id: product._id,
        categoryId: product.categoryId,
        nameAr: product.nameAr,
        nameEn: product.nameEn,
        manufacturerAr: product.manufacturerAr,
        manufacturerEn: product.manufacturerEn,
        strength: identityFacts(product).strength,
        dosageForm: identityFacts(product).dosageForm,
        image: effectiveImage(product),
        unitAr: product.unitAr,
        unitEn: product.unitEn,
        priceUsd,
        // The cart renders this as the line price, exactly as it renders a
        // catalog product's own discountPriceUsd. For a package line that is
        // the current catalog price; the package total is the discount,
        // applied once at the order level.
        discountPriceUsd: priceUsd,
        // The lira price of one unit as the order charges it, and the
        // product's own currency fields (utils/productPrice.js).
        finalPriceSyp: lineSyp,
        priceRate: usdToSyp > 0 ? usdToSyp : null,
        ...priceCurrencyFields(product),
        isAvailable: product.isAvailable,
        offer: null,
        quantity,
      })),
      unavailableItems: unavailableItems.map((item) => ({
        productId: item.productId,
        productNameAr: item.productNameAr,
        productNameEn: item.productNameEn,
        quantity: item.quantity,
      })),
    },
  };
}

module.exports = { toActiveAdvertisementsResponse, toAdvertisementCartResponse };
