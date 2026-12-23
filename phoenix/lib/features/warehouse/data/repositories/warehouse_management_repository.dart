import 'package:feniq/features/warehouse/data/models/warehouse_insights_models.dart';
import 'package:feniq/core/services/pending_payment_journal.dart';
import 'package:feniq/features/warehouse/data/models/warehouse_management_models.dart';

/// A warehouse account's reps, pharmacy accounts and returns.
abstract class WarehouseManagementRepository {
  Future<void> rescheduleDelivery(String orderId, String expectedBusiness, String reason, int revision);
  Future<Map<String, dynamic>> getDeliverySettings();
  Future<Map<String, dynamic>> saveDeliverySettings(Map<String, dynamic> settings);
  Future<List<Map<String, dynamic>>> searchDeliveryPharmacies(String query);
  Future<Map<String, dynamic>> assignDeliveryPharmacy(String id, String? zoneId, int revision);
  Future<Map<String, bool>> getInsightAccess();
  Future<WarehouseInsightsReport> getInsights({String period = 'month', bool force = false});
  Future<WarehouseFollowUpPage> getFollowUp({required String kind, String? after, bool force = false});
  Future<FollowUpSettings> updateFollowUp(FollowUpSettings settings);
  Future<WarehouseAlertsData> getInsightAlerts();

  // Reps
  Future<List<WarehouseRep>> getReps();

  Future<WarehouseRep> createRep({
    required String name,
    required String phone,
    required String password,
    required double commissionRate,
    bool warehouseShareToRep = false,
  });

  /// Changes what is given; the rest stays.
  Future<WarehouseRep> updateRep(String repId, {double? commissionRate, bool? isActive, bool? warehouseShareToRep});

  Future<void> resetRepPassword(String repId, String password);

  Future<List<RepAssignedPharmacy>> getRepPharmacies(String repId);

  Future<WarehouseRepVisitsPage> getRepVisits({String? repId, String? after});

  // Pharmacy accounts
  Future<WarehouseAccountsPage> getAccounts({String? search, String? after});

  Future<WarehouseStatement> getStatement(String pharmacyId);

  /// The owner's summary for [period]: 'today', 'week' or 'month'.
  Future<WarehouseSummary> getSummary({String period = 'today'});

  /// One business day's receipts (server: dailyReceipts.service.js): net,
  /// received, reversed, by method and by who recorded. Today when [date] is
  /// null; otherwise 'YYYY-MM-DD'.
  Future<Map<String, dynamic>> getDailyReceipts({String? date});

  /// Where today's orders stand: open orders by step and delivered today
  /// (server: orderPipeline.service.js). Counts only; no money is derived.
  Future<Map<String, dynamic>> getOrderPipeline();

  /// Read-only collection_v2 journal; null summary means no active contract.
  /// Never infer a zero balance or commission when collection_v2 is off.
  Future<Map<String, dynamic>> getCollectionAccounting({String period = 'month'});

  /// Feniq cash custody/remittances: source-backed read-only warehouse view.
  /// Pending transfers never count as settled; unknown net remains unavailable.
  Future<Map<String, dynamic>> getCashCustody();

  /// Money received from a pharmacy, in SYP. [idempotencyKey] makes a retry
  /// safe: the same key never credits the pharmacy twice.
  Future<void> recordPayment({
    required String pharmacyId,
    required double amountSyp,
    required String method,
    required String idempotencyKey,
    String? note,
    String? deliveryOrderId,
  });

  /// Payments with an unconfirmed result, recoverable with their original key.
  Future<List<PendingPaymentRecord>> getPendingPayments();

  /// Whether this warehouse sells on credit. False - the default - is cash
  /// only at delivery.
  Future<bool> getAllowsCredit();

  Future<WarehouseCredit> getCredit();

  Future<WarehouseCredit> updateCredit({required bool allowed, required int maxInstallments});

  // Loyalty discount
  Future<WarehouseLoyalty> getLoyalty();

  Future<WarehouseLoyalty> updateLoyalty({
    required bool enabled,
    required List<LoyaltyTier> tiers,
    String mode = 'per_order',
    int? revision,
  });

  // Returns
  Future<WarehouseReturnsPage> getReturns({String? status, String? after});

  Future<WarehouseReturn> getReturn(String returnId);

  /// What approving would credit the pharmacy, in SYP.
  Future<double?> previewReturnCredit(String returnId);

  Future<WarehouseReturn> approveReturn(String returnId);

  Future<WarehouseReturn> rejectReturn(String returnId, String note);
}
