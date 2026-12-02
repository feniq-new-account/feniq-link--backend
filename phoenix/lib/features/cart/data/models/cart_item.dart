import 'package:feniq/core/utils/pricing.dart';
import 'package:feniq/features/catalog/data/models/bonus_tier.dart';
import 'package:feniq/features/catalog/data/models/product_model.dart';
import 'package:feniq/core/utils/display_name.dart';

/// One product inside a package, for the package line's expandable detail.
///
/// Display only: the server builds the real order lines from the package
/// itself, so nothing here is ever sent back or priced against.
class CartPackageContent {
  const CartPackageContent({
    required this.productId,
    required this.nameAr,
    this.nameEn,
    required this.quantityPerCopy,
    this.manufacturerAr,
    this.manufacturerEn,
    this.strength,
    this.dosageForm,
    this.image,
  });

  final String productId;
  final String nameAr;
  final String? nameEn;
  // What the medicine is, so the pharmacist sees exactly what the package
  // holds (null from an older server).
  final String? manufacturerAr;
  final String? manufacturerEn;
  final String? strength;
  final String? dosageForm;
  final String? image;

  /// The company shown: English when there is one.
  String? get displayManufacturer => englishFirstOrNull(manufacturerEn, manufacturerAr);

  /// The name shown: English when there is one (see englishFirst).
  String get displayName => englishFirst(nameEn, nameAr);

  /// Units of this product in ONE copy of the package. The tile shows
  /// `quantityPerCopy * copies` so the pharmacist can see what is actually
  /// coming.
  final int quantityPerCopy;
}

/// A line in the cart. It is either an ordinary product or a whole package,
/// and the cart treats the two exactly alike: one line, one quantity, one
/// line total. [isPackage] is the only thing that tells them apart.
///
/// For a package line:
///   - [quantity] is the number of COPIES of the package,
///   - [discountPriceUsd] is the price of ONE copy,
///   - so [lineTotalUsd] is the package price times copies, with no special
///     case anywhere,
///   - and [productId] holds the package's own id (see [lineKey]).
///
/// The products inside a package are NOT separate cart lines. They are carried
/// in [packageContents] for display, and the server derives the real order
/// lines from the package when the order is placed - the client never prices
/// them and never sends them.
class CartItem {
  const CartItem({
    required this.productId,
    required this.nameAr,
    this.nameEn,
    required this.manufacturerAr,
    this.manufacturerEn,
    this.image,
    this.unitAr,
    this.unitEn,
    required this.unitPriceUsd,
    required this.discountPriceUsd,
    required this.quantity,
    this.packageId,
    this.packageContents = const [],
    this.isAvailable = true,
    this.previousPriceUsd,
    this.previousPriceSyp,
    this.finalPriceSyp,
    this.priceRate,
    this.offerDiscountPercentage,
    this.manufacturerDiscountPercentage,
    this.hasDiscountInputs = false,
    this.fixedPriceSyp,
    this.bonuses = const [],
    this.previousBonuses,
    this.giftBonus,
  });

  /// A product's id on an ordinary line; the PACKAGE's id on a package line.
  /// Either way it is what identifies the line - see [lineKey].
  final String productId;
  final String nameAr;
  final String? nameEn;
  final String manufacturerAr;
  final String? manufacturerEn;

  /// The company shown: English when there is one (see englishFirst).
  String get displayManufacturer => englishFirst(manufacturerEn, manufacturerAr);
  final String? image;
  final String? unitAr;
  final String? unitEn;
  final num unitPriceUsd;

  /// What one unit of this line costs: a product's price after any offer, or
  /// one copy of a package.
  final num discountPriceUsd;

  /// Units for a product line, COPIES for a package line.
  final int quantity;

  /// Set only on a package line, and the one field that marks it as one.
  final String? packageId;

  /// What one copy of the package contains. Empty on a product line.
  final List<CartPackageContent> packageContents;

  /// Whether this line can still be bought. Only ever false on a PACKAGE line
  /// the server has reported as paused (by its warehouse or an admin) after it
  /// went into the cart. The line stays - so the pharmacist sees what happened
  /// and chooses to remove it - and the tile shows a warning. Nothing here
  /// blocks checkout: the server is what refuses it (PACKAGE_UNAVAILABLE).
  final bool isAvailable;

  /// The unit price the pharmacist was looking at before the server repriced
  /// this line (a PRICE_CHANGED refusal - see CartCubit). Non-null means the
  /// new price has not been confirmed yet, and CartCubit will not send the
  /// cart until it is. Null on every line the server has not repriced.
  final num? previousPriceUsd;

  /// The lira price a lira-priced line was showing before the server repriced
  /// it (fixed lira prices, 2026-12-02) - so the confirmation shows lira to
  /// lira, since the USD figures of a one-lira change can be equal. Set and
  /// cleared together with [previousPriceUsd].
  final num? previousPriceSyp;

  // Catalog overhaul Phase 7: the lira price of one unit as the server priced
  // it (at [priceRate]), with the discount inputs to recompute it exactly if
  // the rate moves - see core/utils/pricing.dart. Snapshotted when the line is
  // added, refreshed when checkout reprices it (PRICE_CHANGED).
  final num? finalPriceSyp;
  final num? priceRate;
  final num? offerDiscountPercentage;
  final num? manufacturerDiscountPercentage;
  final bool hasDiscountInputs;

  // Fixed lira prices (owner's decision, 2026-12-02): the exact lira price
  // the line was priced in - one unit of a lira-priced product, or one copy
  // of a lira-priced package. It never moves with the dollar. Null for a
  // dollar price (converted at the rate, as before).
  final num? fixedPriceSyp;

  // The product's bonus tiers as they were when the line was added - sent back
  // at checkout so the server can refuse (BONUS_CHANGED) if they moved.
  final List<BonusTier> bonuses;

  // Set when checkout was refused with BONUS_CHANGED: the tiers the line had
  // before [bonuses] took the server's current ones. Non-null = the
  // pharmacist has not yet seen the new bonus (same gate as a repriced line).
  final List<BonusTier>? previousBonuses;

  bool get hasUnconfirmedBonusChange => previousBonuses != null;

  // A bonus paid in another product (2026-12-02), as the line was shown -
  // sent back at checkout as `displayedGiftBonus`, refused (BONUS_CHANGED) if
  // it moved. A change to it is flagged through [previousBonuses] like any
  // other bonus change.
  final GiftBonus? giftBonus;

  bool get isPackage => packageId != null;

  /// What the line is called on screen. A medicine is shown by its English
  /// name when it has one (the
  /// owner's choice - names read as printed on the box). A package line
  /// carries the package's title in nameAr/nameEn, and a title follows the UI
  /// language like every other title in the app.
  String displayName(bool isArabic) =>
      isPackage ? (isArabic ? nameAr : (nameEn ?? nameAr)) : englishFirst(nameEn, nameAr);

  /// The lira price of one unit at [usdToSyp] - what the order charges for a
  /// loose line. A package copy has no per-unit SYP from the server and keeps
  /// the plain conversion of its package price.
  int? unitSypAt(double? usdToSyp) => isPackage
      ? (fixedPriceSyp != null
          ? fixedPriceSyp!.round()
          : (usdToSyp == null || usdToSyp <= 0 ? null : (discountPriceUsd * usdToSyp).round()))
      : displayedPriceSyp(
          priceUsd: unitPriceUsd,
          discountPriceUsd: discountPriceUsd,
          fixedUnitSyp: fixedPriceSyp,
          serverPriceSyp: finalPriceSyp,
          serverRate: priceRate,
          offerPercentage: offerDiscountPercentage,
          manufacturerDiscountPercentage: manufacturerDiscountPercentage,
          hasDiscountInputs: hasDiscountInputs,
          usdToSyp: usdToSyp,
        );

  /// The line's lira total at [usdToSyp] (free bonus units are not charged).
  /// The undiscounted lira price of one unit (the struck-through figure).
  int? listSypAt(double? usdToSyp) =>
      unitPriceSypAt(priceUsd: unitPriceUsd, fixedUnitSyp: fixedPriceSyp, usdToSyp: usdToSyp);

  int? lineTotalSypAt(double? usdToSyp) {
    if (isPackage && fixedPriceSyp != null) {
      // A lira package: its lira price per copy, exactly (order.service.js).
      return fixedPriceSyp!.round() * quantity;
    }
    if (isPackage) {
      // As the order prices it (order.service.js): the copies' total in USD,
      // to the cent, converted and rounded once - not one rounded copy times
      // the copies, which drifted a lira from the cart summary (7,063 x 2 =
      // 14,126 on the line against the order's 14,125).
      if (usdToSyp == null || usdToSyp <= 0) return null;
      final totalUsd = (discountPriceUsd * quantity * 100).round() / 100;
      return (totalUsd * usdToSyp).round();
    }
    final unit = unitSypAt(usdToSyp);
    return unit == null ? null : unit * quantity;
  }

  /// Free units this line earns from its bonus (the server's own rule).
  int get freeQuantity => isPackage ? 0 : BonusTier.freeQuantity(bonuses, quantity);

  /// Units of the gift product this line earns (per whole `buy` only).
  int get giftQuantity => isPackage || giftBonus == null ? 0 : giftBonus!.giftQuantity(quantity);

  bool get hasUnconfirmedPriceChange => previousPriceUsd != null;

  /// A package has no "was" price to strike through - its price IS the offer.
  bool get hasOffer => !isPackage && discountPriceUsd != unitPriceUsd;

  /// Identifies the line for the cubit's add/update/remove. A product id and a
  /// package id can never collide, so this is unique across a cart holding
  /// both.
  String get lineKey => productId;

  num get lineTotalUsd => discountPriceUsd * quantity;

  factory CartItem.fromProduct(ProductModel product, {required int quantity}) {
    return CartItem(
      productId: product.id,
      nameAr: product.nameAr,
      nameEn: product.nameEn,
      manufacturerAr: product.manufacturerAr,
      manufacturerEn: product.manufacturerEn,
      image: product.image,
      unitAr: product.unitAr,
      unitEn: product.unitEn,
      unitPriceUsd: product.priceUsd,
      discountPriceUsd: product.discountPriceUsd,
      quantity: quantity,
      finalPriceSyp: product.finalPriceSyp,
      priceRate: product.priceRate,
      offerDiscountPercentage: product.offerDiscountPercentage,
      manufacturerDiscountPercentage: product.manufacturerDiscountPercentage,
      hasDiscountInputs: product.hasDiscountInputs,
      fixedPriceSyp: product.fixedPriceSyp,
      bonuses: product.bonuses,
      giftBonus: product.giftBonus,
    );
  }

  /// A package as a single cart line. [pricePerCopyUsd] is the package's own
  /// total - the figure the pharmacy pays for one copy - and is what the line
  /// is priced at; `manufacturerAr` carries the warehouse name so the tile has
  /// a subtitle without a second shape to parse.
  factory CartItem.fromPackage({
    required String packageId,
    required String titleAr,
    String? titleEn,
    required String warehouseName,
    String? image,
    required num pricePerCopyUsd,
    num? pricePerCopySyp,
    required int copies,
    required List<CartPackageContent> contents,
    bool isAvailable = true,
  }) {
    return CartItem(
      productId: packageId,
      packageId: packageId,
      nameAr: titleAr,
      nameEn: titleEn,
      manufacturerAr: warehouseName,
      image: image,
      unitPriceUsd: pricePerCopyUsd,
      discountPriceUsd: pricePerCopyUsd,
      quantity: copies,
      packageContents: contents,
      isAvailable: isAvailable,
      fixedPriceSyp: pricePerCopySyp,
    );
  }

  /// The prices are settable so the server's PRICE_CHANGED figures can reach a
  /// line (CartCubit); `clearPreviousPrice` drops [previousPriceUsd] once the
  /// pharmacist has confirmed the new price.
  CartItem copyWith({
    int? quantity,
    bool? isAvailable,
    num? unitPriceUsd,
    num? discountPriceUsd,
    num? previousPriceUsd,
    num? previousPriceSyp,
    bool clearPreviousPrice = false,
    num? finalPriceSyp,
    num? priceRate,
    num? offerDiscountPercentage,
    num? manufacturerDiscountPercentage,
    bool? hasDiscountInputs,
    num? fixedPriceSyp,
    bool clearFixedPriceSyp = false,
    List<BonusTier>? bonuses,
    List<BonusTier>? previousBonuses,
    bool clearPreviousBonuses = false,
    GiftBonus? giftBonus,
    bool clearGiftBonus = false,
  }) {
    return CartItem(
      productId: productId,
      nameAr: nameAr,
      nameEn: nameEn,
      manufacturerAr: manufacturerAr,
      manufacturerEn: manufacturerEn,
      image: image,
      unitAr: unitAr,
      unitEn: unitEn,
      unitPriceUsd: unitPriceUsd ?? this.unitPriceUsd,
      discountPriceUsd: discountPriceUsd ?? this.discountPriceUsd,
      quantity: quantity ?? this.quantity,
      packageId: packageId,
      packageContents: packageContents,
      isAvailable: isAvailable ?? this.isAvailable,
      previousPriceUsd: clearPreviousPrice ? null : (previousPriceUsd ?? this.previousPriceUsd),
      previousPriceSyp: clearPreviousPrice ? null : (previousPriceSyp ?? this.previousPriceSyp),
      finalPriceSyp: finalPriceSyp ?? this.finalPriceSyp,
      priceRate: priceRate ?? this.priceRate,
      offerDiscountPercentage: hasDiscountInputs != null ? offerDiscountPercentage : this.offerDiscountPercentage,
      manufacturerDiscountPercentage:
          hasDiscountInputs != null ? manufacturerDiscountPercentage : this.manufacturerDiscountPercentage,
      hasDiscountInputs: hasDiscountInputs ?? this.hasDiscountInputs,
      fixedPriceSyp: clearFixedPriceSyp ? null : (fixedPriceSyp ?? this.fixedPriceSyp),
      bonuses: bonuses ?? this.bonuses,
      previousBonuses: clearPreviousBonuses ? null : (previousBonuses ?? this.previousBonuses),
      giftBonus: clearGiftBonus ? null : (giftBonus ?? this.giftBonus),
    );
  }
}
