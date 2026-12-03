/// One bonus tier on a warehouse product ("بونص 10+1"): buy [buy] units, get
/// [free] more at no charge. Not an offer - no admin approval involved. The
/// free quantity an order earns is worked out by the server (the highest tier
/// whose `buy` is reached, times how many whole `buy`s the quantity holds).
class BonusTier {
  const BonusTier({required this.buy, required this.free});

  final int buy;
  final int free;

  factory BonusTier.fromJson(Map<String, dynamic> json) =>
      BonusTier(buy: (json['buy'] as num).toInt(), free: (json['free'] as num).toInt());

  Map<String, dynamic> toJson() => {'buy': buy, 'free': free};

  @override
  bool operator ==(Object other) => other is BonusTier && other.buy == buy && other.free == free;

  @override
  int get hashCode => Object.hash(buy, free);

  /// A missing / malformed list reads as "no bonus" - never a crash.
  static List<BonusTier> listFromJson(Object? json) {
    if (json is! List) return const [];
    return [
      for (final entry in json)
        if (entry is Map<String, dynamic> && entry['buy'] is num && entry['free'] is num) BonusTier.fromJson(entry),
    ];
  }

  /// "10+1، 20+3".
  static String format(List<BonusTier> tiers) => tiers.map((t) => '${t.buy}+${t.free}').join('، ');

  /// The same free-quantity rule the server applies (utils/bonus.js
  /// freeQuantityFor), so the cart shows exactly what the order will give:
  /// proportional to the quantity - 10+4 on 5 units is 2 free. The tier is the
  /// highest one whose `buy` <= [quantity], or the smallest when the quantity
  /// is below all of them; then quantity * free / buy rounded to the nearest
  /// whole unit (halves up), in integer arithmetic like the server.
  static int freeQuantity(List<BonusTier> tiers, int quantity) {
    if (tiers.isEmpty || quantity <= 0) return 0;
    BonusTier? best;
    BonusTier? smallest;
    for (final tier in tiers) {
      if (tier.buy <= quantity && (best == null || tier.buy > best.buy)) best = tier;
      if (smallest == null || tier.buy < smallest.buy) smallest = tier;
    }
    final used = best ?? smallest!;
    return (2 * quantity * used.free + used.buy) ~/ (2 * used.buy);
  }

  /// A gift in another product (2026-12-02): per whole `buy` of the highest
  /// tier reached; nothing below every tier. 6+1: 5 -> 0, 6 -> 1, 12 -> 2.
  static int wholeMultiplesQuantity(List<BonusTier> tiers, int quantity) {
    if (tiers.isEmpty || quantity <= 0) return 0;
    BonusTier? best;
    for (final tier in tiers) {
      if (tier.buy <= quantity && (best == null || tier.buy > best.buy)) best = tier;
    }
    if (best == null) return 0;
    return (quantity ~/ best.buy) * best.free;
  }
}

/// A bonus paid in another product of the same warehouse ("6+1 نيو كريب كيور",
/// owner 2026-12-02): buy [tiers]' `buy` units of this product, get `free`
/// units of [productId] at no charge. Earned per whole `buy` only - 6+1 gives
/// nothing on 5, one on 6 or 11, two on 12 - and only while the gift product is
/// available (the server leaves [ProductModel.giftBonus] null otherwise).
class GiftBonus {
  const GiftBonus({required this.productId, required this.nameAr, this.nameEn, required this.tiers});

  final String productId;
  final String nameAr;
  final String? nameEn;
  final List<BonusTier> tiers;

  /// The gift's name as shown: English when there is one, like every product.
  String get displayName => (nameEn != null && nameEn!.trim().isNotEmpty) ? nameEn! : nameAr;

  /// Null for a missing / malformed value - never a crash, never a guess.
  static GiftBonus? fromJson(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final productId = json['productId'];
    final nameAr = json['nameAr'];
    final tiers = BonusTier.listFromJson(json['tiers']);
    if (productId is! String || nameAr is! String || tiers.isEmpty) return null;
    return GiftBonus(productId: productId, nameAr: nameAr, nameEn: json['nameEn'] as String?, tiers: tiers);
  }

  Map<String, dynamic> toJson() => {
    'productId': productId,
    'nameAr': nameAr,
    'nameEn': nameEn,
    'tiers': tiers.map((tier) => tier.toJson()).toList(),
  };

  /// What checkout sends back as `displayedGiftBonus` - compared, never trusted.
  Map<String, dynamic> toDisplayedJson() => {
    'productId': productId,
    'tiers': tiers.map((tier) => tier.toJson()).toList(),
  };

  /// The gift units [quantity] earns - the server's own rule
  /// (utils/bonus.js freeQuantityFor with wholeMultiples): the highest tier
  /// reached, times how many whole `buy`s the quantity holds; below every
  /// tier, nothing.
  int giftQuantity(int quantity) => BonusTier.wholeMultiplesQuantity(tiers, quantity);

  @override
  bool operator ==(Object other) =>
      other is GiftBonus &&
      other.productId == productId &&
      BonusTier.format(other.tiers) == BonusTier.format(tiers);

  @override
  int get hashCode => Object.hash(productId, BonusTier.format(tiers));
}

/// The gift units on a placed order line (order detail, invoice, the
/// warehouse's views): which product, frozen at order time, and how many.
class OrderLineGift {
  const OrderLineGift({required this.productId, required this.nameAr, this.nameEn, required this.quantity});

  final String productId;
  final String nameAr;
  final String? nameEn;
  final int quantity;

  String get displayName => (nameEn != null && nameEn!.trim().isNotEmpty) ? nameEn! : nameAr;

  static OrderLineGift? fromJson(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final productId = json['productId'];
    final nameAr = json['nameAr'];
    if (productId is! String || nameAr is! String) return null;
    return OrderLineGift(
      productId: productId,
      nameAr: nameAr,
      nameEn: json['nameEn'] as String?,
      quantity: (json['quantity'] as num?)?.toInt() ?? 0,
    );
  }
}
