import 'package:flutter_test/flutter_test.dart';
import 'package:feniq/features/catalog/data/models/bonus_tier.dart';
import 'package:feniq/features/offers/data/models/offer_model.dart';

void main() {
  test('a bonus offer is read with its bonus, and puts that bonus in the cart', () {
    final offer = OfferModel.fromJson({
      'id': 'o1',
      'titleAr': 'بونص إضافي',
      'offerType': 'bonus',
      'discountPercentage': 0,
      'bonuses': [
        {'buy': 10, 'free': 3},
      ],
      'regularBonuses': [
        {'buy': 10, 'free': 2},
      ],
      'isPermanent': false,
      'warehouseId': 'w1',
      'warehouseNameAr': 'مستودع',
      'productId': 'p1',
      'nameAr': 'دواء',
      'manufacturerAr': 'شركة',
      'priceUsd': 5,
      'discountPriceUsd': 5,
      'isAvailable': true,
    });
    expect(offer.isBonusOffer, isTrue);
    expect(offer.bonuses, const [BonusTier(buy: 10, free: 3)]);
    expect(offer.regularBonuses, const [BonusTier(buy: 10, free: 2)]);
    expect(offer.toCartProduct().bonuses, const [BonusTier(buy: 10, free: 3)]);
  });

  // A discount offer on a product whose bonus is a gift in another product
  // (2026-12-02): the gift reaches the cart line too.
  test('a discount offer carries the product\'s gift bonus into the cart', () {
    final offer = OfferModel.fromJson({
      'id': 'o2',
      'titleAr': 'حسم',
      'offerType': 'discount',
      'discountPercentage': 10,
      'bonuses': <Object>[],
      'regularBonuses': <Object>[],
      'giftBonus': {
        'productId': 'g1',
        'nameAr': 'نيو كريب كيور',
        'nameEn': null,
        'tiers': [
          {'buy': 6, 'free': 1},
        ],
      },
      'isPermanent': true,
      'warehouseId': 'w1',
      'warehouseNameAr': 'مستودع',
      'productId': 'p2',
      'nameAr': 'كالسيكار',
      'manufacturerAr': 'ابن سينا',
      'priceUsd': 1,
      'discountPriceUsd': 0.9,
      'isAvailable': true,
    });
    expect(offer.giftBonus?.productId, 'g1');
    expect(offer.toCartProduct().giftBonus?.nameAr, 'نيو كريب كيور');
    expect(offer.toCartProduct().bonuses, isEmpty);
  });
}
