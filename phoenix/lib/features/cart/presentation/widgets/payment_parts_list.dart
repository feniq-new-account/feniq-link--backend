import 'package:flutter/material.dart';
import 'package:feniq/core/constants/app_colors.dart';
import 'package:feniq/core/constants/app_sizes.dart';
import 'package:feniq/core/extensions/build_context_extensions.dart';
import 'package:feniq/core/utils/currency_formatter.dart';
import 'package:feniq/core/utils/date_formatter.dart';
import 'package:feniq/features/cart/data/models/payment_terms.dart';

/// The parts of an order on credit, one row each: when, how much, and - once
/// delivered - whether it is paid or late. Shared by the cart, the
/// pharmacist's order and the warehouse's order.
class PaymentPartsList extends StatelessWidget {
  const PaymentPartsList({super.key, required this.parts});

  final List<PaymentPart> parts;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final muted = context.textTheme.bodySmall?.copyWith(color: AppColors.textSecondaryOf(context));

    String when(PaymentPart part) => part.dueDate != null
        ? DateFormatter.formatDate(part.dueDate!, locale: l10n.localeName)
        : l10n.paymentDaysAfterDelivery(part.daysAfterDelivery ?? 0);

    (String, Color)? note(PaymentPart part) {
      if (part.isPaid) return (l10n.paymentPartPaid, AppColors.secondaryOf(context));
      final left = part.isPartlyPaid
          ? l10n.paymentPartRemaining(formatSyp(part.remainingSyp, l10n.currencySuffix))
          : null;
      if (part.isLate) {
        return ([l10n.paymentPartLate, ?left].join(' · '), AppColors.errorOf(context));
      }
      return left == null ? null : (left, AppColors.textSecondaryOf(context));
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final part in parts)
          Padding(
            key: ValueKey('paymentPart${part.number}'),
            padding: const EdgeInsets.symmetric(vertical: AppSizes.spacingXSmall / 2),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('${l10n.paymentPartNumber(part.number)} · ${when(part)}', style: context.textTheme.bodyMedium),
                      if (note(part) case (final text, final color)?)
                        Text(text, style: muted?.copyWith(color: color, fontWeight: FontWeight.w600)),
                    ],
                  ),
                ),
                const SizedBox(width: AppSizes.spacingSmall),
                Text(
                  formatSyp(part.amountSyp, l10n.currencySuffix),
                  style: context.textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
                ),
              ],
            ),
          ),
      ],
    );
  }
}
