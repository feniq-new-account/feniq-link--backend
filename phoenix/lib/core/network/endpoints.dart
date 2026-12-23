class Endpoints {
  const Endpoints._();

  static const String sendOtp = '/auth/otp/send';
  static const String register = '/auth/register';
  static const String login = '/auth/login';
  static const String loginPassword = '/auth/login-password';
  /// Exchanges a refresh token for a new access token. Unauthenticated by
  /// design - the access token it renews is expired by the time this runs.
  static const String refresh = '/auth/refresh';
  /// Revokes the device's refresh token on sign-out. Unauthenticated by
  /// design, like [refresh]: holding the refresh token is the authority.
  static const String logout = '/auth/logout';
  static const String me = '/auth/me';
  /// POST registers this device for push, DELETE detaches it again on
  /// logout so the next person on a shared phone does not receive the
  /// previous account's notifications.
  static const String deviceToken = '/auth/device-token';
  // Self-service account deletion. Soft delete on the server: the account is
  // permanently unusable and every token already issued for it stops working
  // immediately, but order and financial history stays attributable (see
  // deleteAccount in backend/src/services/auth.service.js).
  static const String deleteAccount = '/auth/account';
  // Requires the current password; returns a fresh token pair (the old one is
  // revoked along with every other session) and clears mustChangePassword.
  static const String changePassword = '/auth/change-password';

  static const String warehouses = '/warehouses';
  static const String categories = '/categories';

  static String warehouseProducts(String warehouseId) => '/warehouses/$warehouseId/products';
  static String productAlternatives(String warehouseId, String productId) =>
      '/warehouses/$warehouseId/products/$productId/alternatives';
  static String productAlternativesElsewhere(String warehouseId, String productId) =>
      '/warehouses/$warehouseId/products/$productId/alternatives/elsewhere';
  static String warehouseManufacturers(String warehouseId) => '/warehouses/$warehouseId/manufacturers';
  static String warehouseProfile(String warehouseId) => '/warehouses/$warehouseId/profile';

  static const String orders = '/orders';
  static String orderDetail(String orderId) => '/orders/$orderId';
  static String cancelOrder(String orderId) => '/orders/$orderId/cancel';
  // Optional delivery seal photo - multipart, single `image` field. Records the
  // photo on the order; does not change the order status.
  static String confirmDelivery(String orderId) => '/orders/$orderId/confirm-delivery';
  // Builds a cart payload from a past delivered order - creates no order.
  static String reorder(String orderId) => '/orders/$orderId/reorder';

  static const String returnableOrders = '/orders/returnable';
  // Account History "Money Saved" card - a read-only total, no order data.
  static const String savingsSummary = '/orders/savings-summary';
  // The cart's quote: what the cart costs right now, with or without a
  // discount code (the code is optional). Read-only - the order itself claims
  // a code's use.
  static const String cartQuote = '/discount-codes/preview';

  static const String returns = '/returns';
  static String returnDetail(String returnId) => '/returns/$returnId';

  static const String complaints = '/complaints';
  static String complaintDetail(String complaintId) => '/complaints/$complaintId';

  static const String reviews = '/reviews';
  static const String exchangeRate = '/exchange-rate';

  static const String debts = '/pharmacy/debts';
  static String debtDetail(String warehouseId) => '/pharmacy/debts/$warehouseId';

  // A warehouse's field rep (role 'rep'): their own profile and numbers, the
  // pharmacies assigned to them, and logging a visit by scanning a pharmacy's
  // QR (backend/src/routes/rep.routes.js).
  static const String repMe = '/rep/me';
  static const String repPharmacies = '/rep/pharmacies';
  static String repPharmacy(String pharmacyId) => '/rep/pharmacies/$pharmacyId';
  static const String repVisits = '/rep/visits';
  // The pharmacy's own visit QR, for its app to show to a rep.
  static const String pharmacyVisitCode = '/pharmacy/visit-code';

  // A warehouse account's own orders (backend/src/routes/warehouseOrder.routes.js).
  static const String warehouseOrders = '/warehouse/orders';
  static String warehouseOrder(String orderId) => '/warehouse/orders/$orderId';
  static String warehouseOrderAdvance(String orderId) => '/warehouse/orders/$orderId/advance-status';
  static String warehouseOrderPaymentTerms(String orderId) => '/warehouse/orders/$orderId/payment-terms';
  static String warehouseOrderItems(String orderId) => '/warehouse/orders/$orderId/items';
  // The warehouse's own products, searched a page at a time (the order-edit
  // "add an item" picker - warehouseProduct.routes.js).
  static const String warehouseProductSearch = '/warehouse/products/search';
  // Its reps (warehouseRep.routes.js), pharmacy accounts and payments
  // (warehouseBalance / warehousePayment), and returns (warehouseReturn).
  static const String warehouseReps = '/warehouse/reps';
  static String warehouseRep(String repId) => '/warehouse/reps/$repId';
  static String warehouseRepResetPassword(String repId) => '/warehouse/reps/$repId/reset-password';
  static String warehouseRepPharmacies(String repId) => '/warehouse/reps/$repId/pharmacies';
  static const String warehouseRepVisits = '/warehouse/reps/visits';
  static const String warehouseBalances = '/warehouse/balances';
  static const String warehouseBalancesSummary = '/warehouse/balances/summary';
  static String warehouseBalance(String pharmacyId) => '/warehouse/balances/$pharmacyId';
  static const String warehousePayments = '/warehouse/payments';
  static const String warehouseSettings = '/warehouse/settings';
  static const String warehouseCredit = '/warehouse/settings/credit';
  static const String warehouseLoyalty = '/warehouse/settings/loyalty';
  static const String warehouseReturns = '/warehouse/returns';
  static String warehouseReturn(String returnId) => '/warehouse/returns/$returnId';
  static String warehouseReturnPreview(String returnId) => '/warehouse/returns/$returnId/credit-preview';
  static String warehouseReturnApprove(String returnId) => '/warehouse/returns/$returnId/approve';
  static String warehouseReturnReject(String returnId) => '/warehouse/returns/$returnId/reject';

  static const String activeBanners = '/banners/active';

  // Every product offer currently running, across every warehouse - the
  // Offers & Ads tab's other half. Read-only: buying a discounted product
  // still goes through the catalog and POST /orders.
  static const String activeOffers = '/offers/active';

  static const String activeAdvertisements = '/advertisements/active';
  // Builds a cart payload from an advertisement package - creates no order,
  // same as the reorder endpoint above.
  static String advertisementCart(String advertisementId) =>
      '/advertisements/$advertisementId/cart';
}
