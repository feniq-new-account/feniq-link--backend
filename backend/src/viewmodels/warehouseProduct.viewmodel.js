const { effectiveImage, catalogImage } = require('../utils/productImage');
const { priceCurrencyFields } = require('../utils/productPrice');

// Everything a product row shows. Deliberately WITHOUT priceHistory: that
// array grows one entry per price edit and one per re-import, forever, and
// including it here meant every list response - including the unpaginated
// ones the banner/offer product pickers use - shipped every price a
// warehouse had ever set on every product it owns. It belongs to the single
// product's own response, below.
function serializeProduct(product) {
  return {
    id: product._id,
    categoryId: product.categoryId,
    nameAr: product.nameAr,
    nameEn: product.nameEn,
    manufacturerAr: product.manufacturerAr,
    manufacturerEn: product.manufacturerEn,
    description: product.description,
    // The effective image (override, else the catalog's central one - Phase 9),
    // plus both halves so the edit form knows what clearing the override shows.
    image: effectiveImage(product),
    imageOverride: product.image ?? null,
    catalogImageUrl: catalogImage(product),
    unitAr: product.unitAr,
    unitEn: product.unitEn,
    // Additive (catalog overhaul): the fixed unit code and the bonus tiers.
    unit: product.unit ?? null,
    productionDate: product.productionDate ? new Date(product.productionDate).toISOString().slice(0, 10) : null,
    expiryDate: product.expiryDate ? new Date(product.expiryDate).toISOString().slice(0, 10) : null,
    bonuses: (product.bonuses || []).map((tier) => ({ buy: tier.buy, free: tier.free })),
    priceUsd: product.price,
    // Fixed lira prices (additive): 'SYP' means `priceSyp` is the exact lira
    // price the warehouse gave and `priceUsd` only its USD equivalent on the
    // day it was entered (utils/productPrice.js).
    ...priceCurrencyFields(product),
    isAvailable: product.isAvailable,
    manuallyDisabled: product.manuallyDisabled,
    hiddenByWarehouse: product.hiddenByWarehouse === true,
    lastPriceUpdate: product.lastPriceUpdate,
    createdAt: product.createdAt,
  };
}

// The create/update response for one product, which is the only place the
// history is actually readable - and the only place the caller has already
// paid for loading the whole document anyway.
function serializeProductWithHistory(product) {
  return {
    ...serializeProduct(product),
    priceHistory: (product.priceHistory || []).map((entry) => ({
      oldPriceUsd: entry.oldPrice,
      newPriceUsd: entry.newPrice,
      changedAt: entry.changedAt,
    })),
  };
}

function toProductResponse(product) {
  return { product: serializeProductWithHistory(product) };
}

function toProductListResponse(products) {
  return { products: products.map(serializeProduct) };
}

module.exports = { toProductResponse, toProductListResponse };
