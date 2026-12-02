const { effectiveImage } = require('../utils/productImage');
const { priceCurrencyFields } = require('../utils/productPrice');

function serializeAdminProduct({ product, warehouse }) {
  return {
    id: product._id,
    warehouseId: product.warehouseId,
    warehouseNameAr: warehouse ? warehouse.nameAr : null,
    warehouseNameEn: warehouse ? warehouse.nameEn : null,
    categoryId: product.categoryId,
    nameAr: product.nameAr,
    nameEn: product.nameEn,
    manufacturerAr: product.manufacturerAr,
    manufacturerEn: product.manufacturerEn,
    description: product.description,
    image: effectiveImage(product),
    unitAr: product.unitAr,
    unitEn: product.unitEn,
    // Additive (catalog overhaul): the fixed unit code and the bonus tiers.
    unit: product.unit ?? null,
    bonuses: (product.bonuses || []).map((tier) => ({ buy: tier.buy, free: tier.free })),
    // The product the bonus is paid in when it is not this one (2026-12-02).
    bonusProductId: product.bonusProductId ?? null,
    priceUsd: product.price,
    // Fixed lira prices (additive): 'SYP' means `priceSyp` is the exact lira
    // price the warehouse gave and `priceUsd` only its USD equivalent on the
    // day it was entered (utils/productPrice.js).
    ...priceCurrencyFields(product),
    isAvailable: product.isAvailable,
    manuallyDisabled: product.manuallyDisabled,
    hiddenByWarehouse: product.hiddenByWarehouse === true,
    isActive: product.isActive,
    lastPriceUpdate: product.lastPriceUpdate,
    createdAt: product.createdAt,
  };
}

function toAdminProductListResponse(rows) {
  return { products: rows.map(serializeAdminProduct) };
}

function toAdminProductResponse(product) {
  return { product: serializeAdminProduct({ product, warehouse: null }) };
}

module.exports = { toAdminProductListResponse, toAdminProductResponse };
