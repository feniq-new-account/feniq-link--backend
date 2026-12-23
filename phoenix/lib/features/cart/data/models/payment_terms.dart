// How an order is paid: cash, or on credit in weekly parts, up to the number
// the warehouse chose (owner decisions 2026-12-22 and 2026-12-23; backend/src/utils/paymentTerms.js). Every amount and
// date here is the server's - the app never splits a total itself. Tolerant:
// a server from before the feature sends none of this and reads as null.

int _int(Object? value) => value is num ? value.round() : 0;

List<Map<String, dynamic>> _maps(Object? value) => value is List
    ? value.whereType<Map>().map(Map<String, dynamic>.from).toList()
    : const [];

/// One part of a plan or of an order on credit.
class PaymentPart {
  const PaymentPart({
    required this.number,
    required this.amountSyp,
    this.daysAfterDelivery,
    this.dueDate,
    this.remainingSyp = 0,
    this.state = 'planned',
  });

  final int number;
  final int amountSyp;

  /// Before delivery there is no date yet, only how long after it.
  final int? daysAfterDelivery;

  /// The calendar day it is due, once delivered.
  final DateTime? dueDate;
  final int remainingSyp;

  /// 'planned' (not delivered yet), 'open', 'late' or 'paid'.
  final String state;

  bool get isPaid => state == 'paid';
  bool get isLate => state == 'late';

  /// Something was paid on it, but not all of it.
  bool get isPartlyPaid => !isPaid && state != 'planned' && remainingSyp < amountSyp;

  factory PaymentPart.fromJson(Map<String, dynamic> json) => PaymentPart(
    number: _int(json['number']),
    amountSyp: _int(json['amountSyp']),
    daysAfterDelivery: (json['daysAfterDelivery'] as num?)?.toInt(),
    dueDate: json['dueDate'] is String ? DateTime.tryParse(json['dueDate'] as String) : null,
    remainingSyp: _int(json['remainingSyp'] ?? json['amountSyp']),
    state: json['state'] as String? ?? 'planned',
  );
}

/// What this warehouse offers on the cart as quoted: [plans] by number of
/// parts, empty when it sells for cash only.
class PaymentOptions {
  const PaymentOptions({required this.creditAllowed, this.plans = const {}});

  final bool creditAllowed;
  final Map<int, List<PaymentPart>> plans;

  static PaymentOptions? fromJson(Object? json) => json is! Map
      ? null
      : PaymentOptions(
          creditAllowed: json['creditAllowed'] == true,
          plans: {
            for (final plan in _maps(json['plans']))
              _int(plan['installments']): _maps(plan['parts']).map(PaymentPart.fromJson).toList(),
          },
        );
}

/// The terms on a placed order.
class PaymentTerms {
  const PaymentTerms({required this.method, this.installments = 1, this.status, this.parts = const []});

  /// 'cash' or 'credit'.
  final String method;
  final int installments;

  /// The warehouse's answer to a credit request: 'requested', 'approved' or
  /// 'declined' (the order is then cash). Null on an order placed for cash.
  final String? status;
  final List<PaymentPart> parts;

  bool get isRequested => status == 'requested';
  bool get isApproved => status == 'approved';
  bool get isDeclined => status == 'declined';

  static PaymentTerms? fromJson(Object? json) => json is! Map || json['method'] is! String
      ? null
      : PaymentTerms(
          method: json['method'] as String,
          installments: json['installments'] is num ? _int(json['installments']) : 1,
          status: json['status'] as String?,
          parts: _maps(json['parts']).map(PaymentPart.fromJson).toList(),
        );
}
