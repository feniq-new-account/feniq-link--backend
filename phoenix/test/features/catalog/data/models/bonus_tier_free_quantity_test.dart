import 'package:flutter_test/flutter_test.dart';
import 'package:feniq/features/catalog/data/models/bonus_tier.dart';

// Must give exactly what the server's utils/bonus.js freeQuantityFor gives
// (backend/test/bonus.test.js carries the same cases).
void main() {
  test('the bonus is proportional to the quantity, rounded to whole units', () {
    const tenFour = [BonusTier(buy: 10, free: 4)];
    expect(BonusTier.freeQuantity(tenFour, 5), 2);
    expect(BonusTier.freeQuantity(tenFour, 10), 4);
    expect(BonusTier.freeQuantity(tenFour, 1), 0);
    expect(BonusTier.freeQuantity(tenFour, 2), 1);
    expect(BonusTier.freeQuantity(const [BonusTier(buy: 10, free: 1)], 25), 3);
    expect(BonusTier.freeQuantity(const [BonusTier(buy: 1, free: 1)], 7), 7);
    const two = [BonusTier(buy: 10, free: 1), BonusTier(buy: 20, free: 3)];
    expect(BonusTier.freeQuantity(two, 45), 7);
    expect(BonusTier.freeQuantity(two, 19), 2);
    expect(BonusTier.freeQuantity(two, 9), 1);
    expect(BonusTier.freeQuantity(const [], 100), 0);
  });

  // A bonus paid in another product (2026-12-02): per whole `buy` only, like
  // utils/bonus.js freeQuantityFor(..., { wholeMultiples: true }).
  test('a gift is earned per whole buy only', () {
    const six = [BonusTier(buy: 6, free: 1)];
    expect(BonusTier.wholeMultiplesQuantity(six, 5), 0);
    expect(BonusTier.wholeMultiplesQuantity(six, 3), 0, reason: 'never the proportional 0.5 -> 1');
    expect(BonusTier.wholeMultiplesQuantity(six, 6), 1);
    expect(BonusTier.wholeMultiplesQuantity(six, 11), 1);
    expect(BonusTier.wholeMultiplesQuantity(six, 12), 2);
    const two = [BonusTier(buy: 6, free: 1), BonusTier(buy: 12, free: 3)];
    expect(BonusTier.wholeMultiplesQuantity(two, 25), 6);
    expect(BonusTier.wholeMultiplesQuantity(two, 11), 1);
    expect(BonusTier.wholeMultiplesQuantity(const [], 12), 0);
  });

  test('GiftBonus parses what the server sends, and nothing malformed', () {
    final gift = GiftBonus.fromJson({
      'productId': 'g1',
      'nameAr': 'نيو كريب كيور',
      'nameEn': 'New Crepe Cure',
      'tiers': [
        {'buy': 6, 'free': 1},
      ],
    })!;
    expect(gift.displayName, 'New Crepe Cure');
    expect(gift.giftQuantity(12), 2);
    expect(gift.toDisplayedJson(), {
      'productId': 'g1',
      'tiers': [
        {'buy': 6, 'free': 1},
      ],
    });
    expect(GiftBonus.fromJson(gift.toJson()), gift);
    expect(GiftBonus.fromJson(null), isNull);
    expect(GiftBonus.fromJson({'productId': 'g1', 'nameAr': 'x', 'tiers': <Object>[]}), isNull);
    expect(GiftBonus.fromJson({'nameAr': 'x', 'tiers': [{'buy': 6, 'free': 1}]}), isNull);
  });

  test('OrderLineGift parses an order line\'s gift; older lines have none', () {
    final gift = OrderLineGift.fromJson({'productId': 'g1', 'nameAr': 'نيو كريب كيور', 'nameEn': null, 'quantity': 2})!;
    expect(gift.displayName, 'نيو كريب كيور');
    expect(gift.quantity, 2);
    expect(OrderLineGift.fromJson(null), isNull);
  });
}
