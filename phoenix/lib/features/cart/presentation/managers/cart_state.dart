import 'package:feniq/features/cart/data/models/cart_item.dart';
import 'package:feniq/features/cart/data/models/cart_quote.dart';

class CartState {
  const CartState({
    this.warehouseId,
    this.warehouseName,
    this.minOrderAmountUsd = 0,
    this.maxOrderAmountUsd,
    this.limitsFetchedAt,
    this.isRefreshingLimits = false,
    this.items = const [],
    this.notes = '',
    this.isSubmitting = false,
    this.pendingIdempotencyKey,
    this.errorMessage,
    this.errorCode,
    this.errorDetails,
    this.discountCode,
    this.creditInstallments,
    this.quote,
    this.isQuoting = false,
    this.isQuoteStale = false,
    this.quoteErrorCode,
    this.discountCodeErrorCode,
    this.otherCarts = const {},
    this.isSubmittingAll = false,
  });

  final String? warehouseId;
  final String? warehouseName;
  // This warehouse's order-size limits, loaded alongside the cart (see
  // CartCubit._loadWarehouseLimits). 0 = no minimum, null = no maximum -
  // which is also what they stay as if the lookup fails, so a network
  // hiccup can never block ordering: order.service.js re-checks anyway.
  final num minOrderAmountUsd;
  final num? maxOrderAmountUsd;

  // When the limits above were last confirmed current, so a cart left open
  // can tell whether they are worth re-reading on its own (see
  // CartCubit.limitsAreStale) rather than only when the cart screen itself
  // is opened. Null until the first successful read - a cart just bound to a
  // warehouse (or one whose only read has failed) counts as stale.
  final DateTime? limitsFetchedAt;

  // A limits re-read is in the air (CartCubit.refreshWarehouseLimits). The
  // cart keeps rendering its lines, its subtotal and the limits it already
  // has throughout - this only drives a small indicator beside the limit
  // line, and never gates the submit button: the values on screen are the
  // last ones the server gave, and order.service.js is the real gate.
  final bool isRefreshingLimits;

  final List<CartItem> items;
  final String notes;
  final bool isSubmitting;

  // Money-Flow V2 idempotency. Minted by CartCubit on the FIRST submit
  // attempt and deliberately kept across failed ones, so a retry of the SAME
  // cart reuses the same key and the server can recognise it
  // (order.service.js). It names one exact order request, so it lives only
  // as long as the cart's contents stay the same: every path that resets the
  // cart to a fresh CartState (a successful submit, clearCart, removing the
  // last line, switching warehouse, signing out) drops it, and so does every
  // edit that changes what would be sent (CartCubit passes
  // clearPendingIdempotencyKey).
  // A kept key on an edited cart used to make the server hand back the order
  // the unedited cart had already placed.
  final String? pendingIdempotencyKey;

  // Raw error pieces from the last failed action, kept separate rather than
  // pre-rendered: only the View has a BuildContext/l10n to translate `code`
  // (and `errorDetails.problems`, for STOCK_CHECK_FAILED) into the right
  // language - see core/error/error_translator.dart.
  final String? errorMessage;
  final String? errorCode;
  final Map<String, dynamic>? errorDetails;

  // What the cart costs, as the server last quoted it (CartCubit, via the
  // cart quote endpoint): subtotal, platform discount, the discount code's
  // amount, total. The cart screen shows these figures - never a local sum -
  // so the pharmacist always sees what the order will actually cost.
  //
  // Every edit that changes what the cart costs makes the quote stale
  // ([isQuoteStale], in the same emit as the edit); while the cart screen is
  // showing, a fresh quote follows once the edits settle ([isQuoting] up
  // meanwhile). A failed quote leaves [quoteErrorCode] and a retry.
  final CartQuote? quote;
  final bool isQuoting;
  final bool isQuoteStale;
  final String? quoteErrorCode;

  // The discount code applied to this cart (as the server spells it). One code
  // per order. It goes to the server with the order, so applying or removing
  // one is an edit like any other and drops pendingIdempotencyKey.
  final String? discountCode;

  // Why the code field's last apply was refused, or why an applied code came
  // off (DISCOUNT_CODE_EXPIRED...), shown under the field. Separate from
  // errorCode above, which drives the submit dialogs, and from quoteErrorCode.
  final String? discountCodeErrorCode;

  // Credit in this many weekly parts, or null for cash. Goes to the server with
  // the order, so changing it is an edit like any other and drops
  // pendingIdempotencyKey. The amounts of each plan come with the quote.
  final int? creditInstallments;

  /// The payment choice as the order sends it. Cash is named only where the
  /// warehouse offered credit, so the choice was really made.
  Map<String, dynamic>? get paymentTermsToSend => creditInstallments != null
      ? {'method': 'credit', 'installments': creditInstallments}
      : quote?.paymentOptions?.creditAllowed == true
      ? const {'method': 'cash'}
      : null;

  bool get hasDiscountCode => discountCode != null;

  // The carts the pharmacist started at OTHER warehouses, by warehouseId. The
  // fields above are always the cart in front (the one the cart screen shows
  // and the one every edit applies to); each of these is a whole cart of its
  // own, set aside with its lines, notes, discount code and limits, and
  // brought back to the front by CartCubit.switchToWarehouse. Every order
  // still belongs to exactly one warehouse: submitting sends one order per
  // cart. Never holds the front cart's own warehouse, and never an empty cart.
  final Map<String, CartState> otherCarts;

  // "Send all orders" is going through the carts one by one
  // (CartCubit.submitAll). The cart screen holds its error dialogs until it
  // ends, then shows the first cart that was refused.
  final bool isSubmittingAll;

  bool get hasOtherCarts => otherCarts.isNotEmpty;

  /// How many warehouses have a cart, the one in front included.
  int get cartCount => (isEmpty ? 0 : 1) + otherCarts.length;

  /// The cart for [warehouseId] - the one in front or one set aside - or null.
  CartState? cartFor(String warehouseId) => warehouseId == this.warehouseId ? this : otherCarts[warehouseId];

  /// How much of [productId] the cart at [warehouseId] holds - 0 when that
  /// warehouse has no cart or the product is not in it.
  int quantityAt(String warehouseId, String productId) {
    final cart = cartFor(warehouseId);
    if (cart == null) return 0;
    for (final item in cart.items) {
      if (item.productId == productId) return item.quantity;
    }
    return 0;
  }

  /// The cart badge across every warehouse's cart.
  int get totalItemCount => otherCarts.values.fold(itemCount, (sum, cart) => sum + cart.itemCount);

  /// Whether the figures on screen are the server's figures for this exact
  /// cart.
  bool get hasCurrentQuote => quote != null && !isQuoteStale && !isQuoting;

  num get subtotalUsd => items.fold<num>(0, (sum, item) => sum + item.lineTotalUsd);

  /// The subtotal in lira at [usdToSyp] - the sum of each line's own lira
  /// total, exactly as the order adds them up (catalog overhaul Phase 7).
  /// Null while no rate is known.
  int? subtotalSypAt(double? usdToSyp) {
    var total = 0;
    for (final item in items) {
      final line = item.lineTotalSypAt(usdToSyp);
      if (line == null) return null;
      total += line;
    }
    return total;
  }

  /// The packages in the cart, as their own lines. Used by the repository to
  /// split the checkout payload, and by the summary to name them.
  List<CartItem> get packageLines => items.where((item) => item.isPackage).toList();

  bool get hasPackage => packageLines.isNotEmpty;

  /// Whether any line carries a server price change the pharmacist has not
  /// confirmed yet (CartItem.previousPriceUsd). CartCubit.submitOrder will not
  /// send the cart until it is confirmed.
  bool get hasUnconfirmedPriceChanges => items.any((item) => item.hasUnconfirmedPriceChange);

  /// Lines whose bonus changed at checkout and wait for the pharmacist to see
  /// the new terms (BONUS_CHANGED, catalog overhaul Phase 8).
  bool get hasUnconfirmedBonusChanges => items.any((item) => item.hasUnconfirmedBonusChange);

  /// Those changes in the shape of the server's PRICE_CHANGED
  /// `details.problems`, so CartView describes them with the very
  /// describePriceProblems it used for the refusal itself.
  List<Map<String, dynamic>> get unconfirmedPriceChanges => [
    for (final item in items)
      if (item.hasUnconfirmedPriceChange)
        {
          'code': 'PRICE_CHANGED',
          'productId': item.productId,
          'displayedPriceUsd': item.previousPriceUsd,
          'currentPriceUsd': item.discountPriceUsd,
          // A lira-priced line: the lira figures, shown as they are.
          if (item.previousPriceSyp != null) 'displayedPriceSyp': item.previousPriceSyp,
          if (item.previousPriceSyp != null) 'currentPriceSyp': item.unitSypAt(null),
        },
  ];

  /// What the pharmacist pays before the platform discount. A package line is
  /// already priced at its package price, so this is simply the subtotal -
  /// there is no separate package discount to subtract any more.
  ///
  /// The platform discount (warehouse.discountRate) is deliberately NOT
  /// modelled here - it never has been on this screen, and the server applies
  /// it on top at order time.
  num get payableUsd => subtotalUsd;

  // The limits are checked against the subtotal - the same figure the
  // backend compares (order.service.js), so this gate and the server's can
  // never disagree.
  bool get isBelowMinimum => minOrderAmountUsd > 0 && subtotalUsd < minOrderAmountUsd;
  bool get isAboveMaximum => maxOrderAmountUsd != null && subtotalUsd > maxOrderAmountUsd!;
  num get amountToReachMinimum => isBelowMinimum ? minOrderAmountUsd - subtotalUsd : 0;
  num get amountOverMaximum => isAboveMaximum ? subtotalUsd - maxOrderAmountUsd! : 0;
  bool get canSubmit =>
      !isSubmitting &&
      !isSubmittingAll &&
      !isEmpty &&
      !isBelowMinimum &&
      !isAboveMaximum &&
      // Never while a quote is in the air, nor with a code whose amount is
      // unknown.
      !isQuoting &&
      (discountCode == null || hasCurrentQuote);

  /// What the cart screen's submit button follows: everything [canSubmit]
  /// asks, and the server's figures for this exact cart on screen - the
  /// pharmacist confirms the total the order will actually cost.
  bool get isReadyToSubmit => canSubmit && hasCurrentQuote;
  /// The cart badge: how many LINES the cart holds, products and packages
  /// alike - a package counts once however many products are inside it, and
  /// however many copies of it were taken. Deliberately not the sum of the
  /// quantities: the badge answers "how many things are in my cart", and a
  /// package is one thing.
  int get itemCount => items.length;
  bool get isEmpty => items.isEmpty;

  CartState copyWith({
    String? warehouseId,
    String? warehouseName,
    num? minOrderAmountUsd,
    num? maxOrderAmountUsd,
    bool clearMaxOrderAmount = false,
    DateTime? limitsFetchedAt,
    bool? isRefreshingLimits,
    List<CartItem>? items,
    String? notes,
    bool? isSubmitting,
    String? pendingIdempotencyKey,
    bool clearPendingIdempotencyKey = false,
    String? errorMessage,
    String? errorCode,
    Map<String, dynamic>? errorDetails,
    bool clearError = false,
    CartQuote? quote,
    bool clearQuote = false,
    bool? isQuoting,
    bool? isQuoteStale,
    String? quoteErrorCode,
    bool clearQuoteError = false,
    String? discountCode,
    bool clearDiscountCode = false,
    int? creditInstallments,
    bool clearCredit = false,
    String? discountCodeErrorCode,
    bool clearDiscountCodeError = false,
    Map<String, CartState>? otherCarts,
    bool? isSubmittingAll,
  }) {
    return CartState(
      warehouseId: warehouseId ?? this.warehouseId,
      warehouseName: warehouseName ?? this.warehouseName,
      minOrderAmountUsd: minOrderAmountUsd ?? this.minOrderAmountUsd,
      maxOrderAmountUsd: clearMaxOrderAmount ? null : (maxOrderAmountUsd ?? this.maxOrderAmountUsd),
      limitsFetchedAt: limitsFetchedAt ?? this.limitsFetchedAt,
      isRefreshingLimits: isRefreshingLimits ?? this.isRefreshingLimits,
      items: items ?? this.items,
      notes: notes ?? this.notes,
      isSubmitting: isSubmitting ?? this.isSubmitting,
      pendingIdempotencyKey: clearPendingIdempotencyKey
          ? null
          : (pendingIdempotencyKey ?? this.pendingIdempotencyKey),
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      errorCode: clearError ? null : (errorCode ?? this.errorCode),
      errorDetails: clearError ? null : (errorDetails ?? this.errorDetails),
      quote: clearQuote ? null : (quote ?? this.quote),
      isQuoting: isQuoting ?? this.isQuoting,
      isQuoteStale: isQuoteStale ?? this.isQuoteStale,
      quoteErrorCode: clearQuoteError ? null : (quoteErrorCode ?? this.quoteErrorCode),
      discountCode: clearDiscountCode ? null : (discountCode ?? this.discountCode),
      creditInstallments: clearCredit ? null : (creditInstallments ?? this.creditInstallments),
      discountCodeErrorCode: clearDiscountCodeError
          ? null
          : (discountCodeErrorCode ?? this.discountCodeErrorCode),
      otherCarts: otherCarts ?? this.otherCarts,
      isSubmittingAll: isSubmittingAll ?? this.isSubmittingAll,
    );
  }
}
