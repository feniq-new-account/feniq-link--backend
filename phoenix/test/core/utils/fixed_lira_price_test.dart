import 'package:flutter_test/flutter_test.dart';
import 'package:feniq/core/utils/pricing.dart';
import 'package:feniq/features/advertisements/data/models/advertisement_cart_preparation.dart';
import 'package:feniq/features/advertisements/data/models/advertisement_model.dart';
import 'package:feniq/features/cart/data/models/cart_item.dart';
import 'package:feniq/features/catalog/data/models/product_model.dart';
import 'package:feniq/features/offers/data/models/offer_model.dart';

// Fixed lira prices (owner's decision, 2026-12-02): a price the warehouse gave
// in lira is shown and charged as that exact lira figure, whatever the dollar
// does. A dollar price is still converted at the day's rate.
void main() {
  Map<String, dynamic> productJson({
    required num priceUsd,
    String? priceCurrency,
    num? priceSyp,
    num? finalPriceSyp,
    num? priceRate,
    num? offer,
  }) => {
    'id': 'p1',
    'nameAr': 'ببرونة',
    'manufacturerAr': 'THF',
    'priceUsd': priceUsd,
    'discountPriceUsd': priceUsd,
    'isAvailable': true,
    'offer': null,
    'finalPriceSyp': finalPriceSyp,
    'priceRate': priceRate,
    'offerDiscountPercentage': offer,
    'manufacturerDiscountPercentage': null,
    if (priceCurrency != null) 'priceCurrency': priceCurrency,
    if (priceCurrency != null) 'priceSyp': priceSyp,
  };

  group('a lira-priced product', () {
    final product = ProductModel.fromJson(
      productJson(priceUsd: 2.06, priceCurrency: 'SYP', priceSyp: 330, finalPriceSyp: 330, priceRate: 159.875),
    );

    test('reads its exact lira price', () {
      expect(product.fixedPriceSyp, 330);
    });

    test('shows the same lira price when the dollar moves', () {
      expect(product.finalSypAt(159.875), 330);
      expect(product.finalSypAt(200), 330);
      expect(product.finalSypAt(null), 330, reason: 'no rate is needed for a lira price');
      expect(product.unitSypAt(250), 330);
    });

    test('takes an offer off its exact lira price', () {
      final onOffer = ProductModel.fromJson(
        productJson(priceUsd: 2.06, priceCurrency: 'SYP', priceSyp: 330, priceRate: 159.875, offer: 10),
      );
      expect(onOffer.finalSypAt(210), 297);
    });

    test('keeps the lira price in the cart, and through a saved draft', () {
      final line = CartItem.fromProduct(product, quantity: 2);
      expect(line.fixedPriceSyp, 330);
      expect(line.unitSypAt(210), 330);
      expect(line.lineTotalSypAt(210), 660);
      expect(line.listSypAt(300), 330);
    });
  });

  group('a dollar-priced product', () {
    final product = ProductModel.fromJson(
      productJson(priceUsd: 2, priceCurrency: 'USD', priceSyp: null, finalPriceSyp: 320, priceRate: 160),
    );

    test('has no fixed lira price and follows the rate', () {
      expect(product.fixedPriceSyp, isNull);
      expect(product.finalSypAt(160), 320);
      expect(product.finalSypAt(200), 400);
    });

    test('from an older server (no currency fields) behaves exactly as before', () {
      final legacy = ProductModel.fromJson(productJson(priceUsd: 2, finalPriceSyp: 320, priceRate: 160));
      expect(legacy.fixedPriceSyp, isNull);
      expect(legacy.finalSypAt(200), 400);
    });
  });

  group('a lira-priced package', () {
    final advertisement = AdvertisementModel.fromJson({
      'id': 'a1',
      'titleAr': 'باقة',
      'warehouseId': 'w1',
      'items': [
        {'productId': 'p1', 'nameAr': 'ليرة', 'priceUsd': 2.06, 'priceCurrency': 'SYP', 'priceSyp': 330, 'quantity': 2, 'isAvailable': true},
        {'productId': 'p2', 'nameAr': 'دولار', 'priceUsd': 2, 'priceCurrency': 'USD', 'priceSyp': null, 'quantity': 1, 'isAvailable': true},
      ],
      'itemsTotalUsd': 6.12,
      'totalPriceUsd': 5.63,
      'totalPriceSyp': 900,
      'savingPercentage': 8,
    });

    test('shows its lira price whatever the rate; the dollar line follows the rate', () {
      expect(advertisement.totalSypAt(160), 900);
      expect(advertisement.totalSypAt(250), 900);
      expect(advertisement.itemsTotalSypAt(200), 330 * 2 + 400);
    });

    test('goes into the cart at its lira price per copy', () {
      final preparation = AdvertisementCartPreparation.fromJson({
        'advertisementId': 'a1',
        'titleAr': 'باقة',
        'warehouseId': 'w1',
        'items': const [],
        'itemsTotalUsd': 6.12,
        'totalPriceUsd': 5.63,
        'totalPriceSyp': 900,
      });
      final line = preparation.toCartLine(isArabic: true, copies: 2);
      expect(line.unitSypAt(300), 900);
      expect(line.lineTotalSypAt(300), 1800);
    });

    test('a dollar package keeps the old conversion', () {
      final usd = CartItem.fromPackage(
        packageId: 'a2',
        titleAr: 'باقة',
        warehouseName: 'م',
        pricePerCopyUsd: 5,
        copies: 2,
        contents: const [],
      );
      expect(usd.lineTotalSypAt(160), 1600);
    });
  });

  test('an offer on a lira-priced product shows the lira prices', () {
    final offer = OfferModel.fromJson({
      'id': 'o1',
      'titleAr': 'عرض',
      'discountPercentage': 10,
      'warehouseId': 'w1',
      'productId': 'p1',
      'priceUsd': 2.06,
      'discountPriceUsd': 1.85,
      'isAvailable': true,
      'finalPriceSyp': 297,
      'priceRate': 159.875,
      'offerDiscountPercentage': 10,
      'manufacturerDiscountPercentage': null,
      'priceCurrency': 'SYP',
      'priceSyp': 330,
    });
    expect(offer.payableSypAt(250), 297);
    expect(offer.listSypAt(250), 330);
    expect(CartItem.fromProduct(offer.toCartProduct(), quantity: 1).unitSypAt(250), 297);
  });

  test('unitPriceSypAt', () {
    expect(unitPriceSypAt(priceUsd: 2, fixedUnitSyp: 330, usdToSyp: null), 330);
    expect(unitPriceSypAt(priceUsd: 2, usdToSyp: 150), 300);
    expect(unitPriceSypAt(priceUsd: 2, usdToSyp: null), isNull);
  });
}
