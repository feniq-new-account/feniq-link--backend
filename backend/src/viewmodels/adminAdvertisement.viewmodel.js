// The moderation view: everything the warehouse's own serializer emits, plus
// which warehouse it came from. Same allow-list convention as
// adminOffer.viewmodel.js.
const { serializeAdvertisement } = require('./warehouseAdvertisement.viewmodel');

function serializePendingAdvertisement({ advertisement, productById, warehouse }, usdToSyp = null) {
  return {
    ...serializeAdvertisement(advertisement, productById, usdToSyp),
    warehouseNameAr: warehouse ? warehouse.nameAr : null,
    warehouseNameEn: warehouse ? warehouse.nameEn : null,
  };
}

function toPendingAdvertisementsResponse(rows, usdToSyp = null) {
  return { advertisements: rows.map((row) => serializePendingAdvertisement(row, usdToSyp)) };
}

// Every advertisement, every warehouse, every status - same shape as the
// pending-queue response, just fed a different row set (listAllAdvertisements).
function toAdvertisementsResponse(rows, usdToSyp = null) {
  return { advertisements: rows.map((row) => serializePendingAdvertisement(row, usdToSyp)) };
}

module.exports = { toPendingAdvertisementsResponse, toAdvertisementsResponse };
