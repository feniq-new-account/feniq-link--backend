import 'package:feniq/core/utils/pricing.dart';
import 'package:feniq/features/catalog/data/models/bonus_tier.dart';
import 'package:feniq/features/catalog/data/models/product_model.dart';
import 'package:feniq/core/utils/display_name.dart';

/// One currently-running product offer, as GET /offers/active returns it.
///
/// The server only ever sends approved offers inside their own date window
/// (permanent ones included), so there is no client-side expiry or approval
/// filtering to get wrong - the same rule the catalog already applies.
///
/// USD here, like every other price crossing the API (see backend
/// product.model.js). SYP is derived for display through the app's one
/// existing formatter, core/utils/currency_formatter.dart.
class OfferModel {
  const OfferModel({
    required this.id,
    required this.titleAr,
    this.titleEn,
    required this.discountPercentage,
    this.endDate,
    required this.isPermanent,
    required this.warehouseId,
    required this.warehouseNameAr,
    this.warehouseNameEn,
    required this.productId,
    required this.nameAr,
    this.nameEn,
    required this.manufacturerAr,
    this.manufacturerEn,
    this.image,
    this.unitAr,
    this.unitEn,
    required this.priceUsd,
    required this.discountPriceUsd,
    required this.isAvailable,
    this.isBonusOffer = false,
    this.bonuses = const [],
    this.regularBonuses = const [],
    this.giftBonus,
    this.finalPriceSyp,
    this.priceRate,
    this.offerDiscountPercentage,
    this.manufacturerDiscountPercentage,
    this.hasDiscountInputs = false,
    this.fixedPriceSyp,
  });

  final String id;
  final String titleAr;
  final String? titleEn;
  final int discountPercentage;
  // Null on a permanent offer - `isPermanent` is what the UI checks, so it
  // never has to infer "no expiry" from a missing date.
  final DateTime? endDate;
  final bool isPermanent;

  final String warehouseId;
  final String warehouseNameAr;
  final String? warehouseNameEn;

  final String productId;
  final String nameAr;
  final String? nameEn;
  // What the app navigates into the existing warehouse -> manufacturer ->
  // catalog flow with, exactly as a tapped banner does.
  final String manufacturerAr;
  final String? manufacturerEn;

  /// The name shown: English when there is one (see englishFirst).
  String get displayName => englishFirst(nameEn, nameAr);

  /// The company shown: English when there is one (see englishFirst).
  String get displayManufacturer => englishFirst(manufacturerEn, manufacturerAr);
  final String? image;
  final String? unitAr;
  final String? unitEn;

  // The product's list price.
  final num priceUsd;
  // The price the pharmacist actually pays: the offer AND the warehouse's
  // manufacturer discount already stacked in, server-computed by the very
  // function the catalog listing uses. This is the one number to render, and
  // it is the same figure the catalog card shows for the same product.
  final num discountPriceUsd;
  final bool isAvailable;

  /// A better bonus at the same price instead of a discount: [bonuses] is the
  /// offer's (e.g. 10+3), [regularBonuses] the product's usual one (10+2).
  final bool isBonusOffer;
  final List<BonusTier> bonuses;
  final List<BonusTier> regularBonuses;
  // The gift in another product in force while a discount offer runs
  // (2026-12-02), as the catalog sends it - so the cart line agrees with it.
  final GiftBonus? giftBonus;

  // The lira price the order charges for one unit, as the server priced it
  // (at [priceRate]), with the discount inputs to redo it - exactly as a
  // catalog product carries them (ProductModel). Null from an older server.
  final num? finalPriceSyp;
  final num? priceRate;
  final num? offerDiscountPercentage;
  final num? manufacturerDiscountPercentage;
  final bool hasDiscountInputs;
  // Fixed lira prices (2026-12-02): a lira-priced product's exact lira price.
  final num? fixedPriceSyp;

  /// What the pharmacist pays for one unit, in lira at [usdToSyp].
  int? payableSypAt(double? usdToSyp) => displayedPriceSyp(
    priceUsd: priceUsd,
    discountPriceUsd: discountPriceUsd,
    fixedUnitSyp: fixedPriceSyp,
    serverPriceSyp: finalPriceSyp,
    serverRate: priceRate,
    offerPercentage: offerDiscountPercentage,
    manufacturerDiscountPercentage: manufacturerDiscountPercentage,
    hasDiscountInputs: hasDiscountInputs,
    usdToSyp: usdToSyp,
  );

  /// The list price of one unit, in lira at [usdToSyp] (struck through).
  int? listSypAt(double? usdToSyp) =>
      unitPriceSypAt(priceUsd: priceUsd, fixedUnitSyp: fixedPriceSyp, usdToSyp: usdToSyp);

  /// What the offer saves against the list price. Clamped at zero - a
  /// discounted price at or above the list price just means "no saving".
  num get savingUsd {
    final saving = priceUsd - discountPriceUsd;
    return saving > 0 ? saving : 0;
  }

  bool get hasSaving => discountPriceUsd < priceUsd;

  /// The discounted product as the catalog's own [ProductModel], so an offer
  /// can go into the cart through the very same path a catalog product does
  /// (CartCubit.addProduct -> CartItem.fromProduct) instead of a second
  /// offer-shaped one.
  ///
  /// Nothing is computed here - the offer listing already carries every field
  /// the catalog listing does, priced by the same server function - and in
  /// particular [discountPriceUsd] stays the price the pharmacist pays, so the
  /// cart line is the offer price and never the list price.
  ///
  /// [id] is the PRODUCT's id, not the offer's: it is what identifies a cart
  /// line (CartItem.lineKey), so the same product added from here and from the
  /// catalog lands on one line rather than two. `categoryId` is null because
  /// the offer listing does not carry one; nothing on the cart path reads it.
  ProductModel toCartProduct() => ProductModel(
    id: productId,
    nameAr: nameAr,
    nameEn: nameEn,
    manufacturerAr: manufacturerAr,
    manufacturerEn: manufacturerEn,
    image: image,
    unitAr: unitAr,
    unitEn: unitEn,
    priceUsd: priceUsd,
    discountPriceUsd: discountPriceUsd,
    isAvailable: isAvailable,
    // It is an offer, by construction.
    hasActiveOffer: true,
    // The bonus in force, so the cart and the order agree with the server.
    bonuses: bonuses,
    giftBonus: giftBonus,
    // The server's lira pricing, so the cart line shows what the order charges.
    finalPriceSyp: finalPriceSyp,
    priceRate: priceRate,
    offerDiscountPercentage: offerDiscountPercentage,
    manufacturerDiscountPercentage: manufacturerDiscountPercentage,
    hasDiscountInputs: hasDiscountInputs,
    fixedPriceSyp: fixedPriceSyp,
  );

  factory OfferModel.fromJson(Map<String, dynamic> json) => OfferModel(
    id: json['id'] as String,
    titleAr: (json['titleAr'] as String?) ?? '',
    titleEn: json['titleEn'] as String?,
    discountPercentage: (json['discountPercentage'] as num?)?.round() ?? 0,
    isBonusOffer: json['offerType'] == 'bonus',
    bonuses: BonusTier.listFromJson(json['bonuses']),
    regularBonuses: BonusTier.listFromJson(json['regularBonuses']),
    giftBonus: GiftBonus.fromJson(json['giftBonus']),
    endDate: json['endDate'] == null ? null : DateTime.tryParse(json['endDate'] as String),
    isPermanent: (json['isPermanent'] as bool?) ?? false,
    warehouseId: json['warehouseId'] as String,
    warehouseNameAr: (json['warehouseNameAr'] as String?) ?? '',
    warehouseNameEn: json['warehouseNameEn'] as String?,
    productId: json['productId'] as String,
    nameAr: (json['nameAr'] as String?) ?? '',
    nameEn: json['nameEn'] as String?,
    manufacturerAr: (json['manufacturerAr'] as String?) ?? '',
    manufacturerEn: json['manufacturerEn'] as String?,
    image: json['image'] as String?,
    unitAr: json['unitAr'] as String?,
    unitEn: json['unitEn'] as String?,
    priceUsd: json['priceUsd'] as num,
    // Falls back to the list price if an older server omits it, so a card
    // never renders a blank or a zero price.
    discountPriceUsd: (json['discountPriceUsd'] as num?) ?? (json['priceUsd'] as num),
    isAvailable: (json['isAvailable'] as bool?) ?? false,
    finalPriceSyp: json['finalPriceSyp'] as num?,
    priceRate: json['priceRate'] as num?,
    offerDiscountPercentage: json['offerDiscountPercentage'] as num?,
    manufacturerDiscountPercentage: json['manufacturerDiscountPercentage'] as num?,
    hasDiscountInputs: json.containsKey('offerDiscountPercentage') && json.containsKey('manufacturerDiscountPercentage'),
    fixedPriceSyp: fixedPriceSypFromJson(json),
  );
}
