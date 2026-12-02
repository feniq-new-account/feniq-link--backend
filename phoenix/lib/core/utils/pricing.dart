// The lira price of one unit, exactly as an order charges it (catalog overhaul
// Phase 7). Mirrors the backend's manufacturerDiscount.service.js
// computeFinalPrice / stackedDiscountSyp: the USD price is converted at the
// rate and rounded to the lira, then the offer and then the manufacturer
// discount are applied, rounding to the lira after each stage, never below 0.
//
// The server sends this figure with every product (`finalPriceSyp`, at
// `priceRate`), and that is what the app shows. This port is only used when
// the rate has moved since the product was fetched - it takes the discount
// percentages the server sent alongside, so the recomputed figure is still the
// one the order will charge.
//
// Fixed lira prices (owner's decision, 2026-12-02): [fixedUnitSyp] is a
// lira-priced product's own lira figure (the server's `priceSyp`). It is the
// starting price exactly, whatever the rate - a lira price never moves with
// the dollar.
int finalPriceSypAt({
  required num priceUsd,
  num? fixedUnitSyp,
  num? offerPercentage,
  num? manufacturerDiscountPercentage,
  required double usdToSyp,
}) {
  var price = fixedUnitSyp != null ? fixedUnitSyp.round() : (priceUsd * usdToSyp).round();
  if (offerPercentage != null && offerPercentage != 0) {
    price = (price * (1 - offerPercentage / 100)).round();
  }
  if (manufacturerDiscountPercentage != null && manufacturerDiscountPercentage != 0) {
    price = (price * (1 - manufacturerDiscountPercentage / 100)).round();
  }
  return price < 0 ? 0 : price;
}

// The lira figure to show for a priced line at the app's current rate:
//  - the server's own figure when it was priced at this very rate;
//  - otherwise the same computation redone at the current rate, when the
//    server sent the discount inputs (a current backend always does);
//  - otherwise (an older backend) the plain conversion of the discounted USD
//    price, as the app always did.
// Null while no rate is known.
//
// A lira-priced product ([fixedUnitSyp] set) needs no rate at all: the
// server's figure, or its own lira price with the discounts redone.
int? displayedPriceSyp({
  required num priceUsd,
  required num discountPriceUsd,
  num? fixedUnitSyp,
  num? serverPriceSyp,
  num? serverRate,
  num? offerPercentage,
  num? manufacturerDiscountPercentage,
  bool hasDiscountInputs = false,
  required double? usdToSyp,
}) {
  if (fixedUnitSyp != null) {
    if (serverPriceSyp != null) return serverPriceSyp.round();
    return finalPriceSypAt(
      priceUsd: priceUsd,
      fixedUnitSyp: fixedUnitSyp,
      offerPercentage: offerPercentage,
      manufacturerDiscountPercentage: manufacturerDiscountPercentage,
      usdToSyp: usdToSyp ?? 0,
    );
  }
  if (usdToSyp == null || usdToSyp <= 0) return null;
  if (serverPriceSyp != null && serverRate != null && serverRate == usdToSyp) {
    return serverPriceSyp.round();
  }
  if (hasDiscountInputs) {
    return finalPriceSypAt(
      priceUsd: priceUsd,
      offerPercentage: offerPercentage,
      manufacturerDiscountPercentage: manufacturerDiscountPercentage,
      usdToSyp: usdToSyp,
    );
  }
  return (discountPriceUsd * usdToSyp).round();
}

// The undiscounted lira price of one unit: a lira-priced product's own figure
// ([fixedUnitSyp]), else the USD price at the rate (null without one).
int? unitPriceSypAt({required num priceUsd, num? fixedUnitSyp, required double? usdToSyp}) {
  if (fixedUnitSyp != null) return fixedUnitSyp.round();
  if (usdToSyp == null || usdToSyp <= 0) return null;
  return (priceUsd * usdToSyp).round();
}

// The exact lira price a server shape carries for a lira-priced product -
// `priceSyp` when `priceCurrency` is 'SYP' - or null (a dollar price, or an
// older server that sends neither).
num? fixedPriceSypFromJson(Map<String, dynamic> json) =>
    json['priceCurrency'] == 'SYP' ? json['priceSyp'] as num? : null;
