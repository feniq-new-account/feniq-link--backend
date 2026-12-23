import 'package:flutter/material.dart';
import 'package:feniq/core/constants/app_colors.dart';
import 'package:feniq/core/constants/app_sizes.dart';
import 'package:feniq/core/extensions/build_context_extensions.dart';
import 'package:feniq/core/widgets/custom_card.dart';
import 'package:feniq/features/cart/data/models/payment_terms.dart';
import 'package:feniq/features/cart/presentation/widgets/payment_parts_list.dart';

/// How this order is paid, on the pharmacist's order screen: the warehouse's
/// answer to a credit request, then the parts with their dates.
class PaymentTermsSection extends StatelessWidget {
  const PaymentTermsSection({super.key, required this.terms});

  final PaymentTerms terms;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final answer = switch (terms.status) {
      'requested' => l10n.paymentStatusRequested,
      'approved' => l10n.paymentStatusApproved,
      'declined' => l10n.paymentStatusDeclined,
      _ => null,
    };
    final method = terms.method == 'credit'
        ? '${l10n.paymentCredit} · ${l10n.paymentPartsCount(terms.installments)}'
        : l10n.paymentCash;
    return CustomCard(
      key: const Key('paymentTermsSection'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.paymentMethodTitle, style: context.textTheme.titleSmall),
          const SizedBox(height: AppSizes.spacingXSmall),
          Text(method, style: context.textTheme.bodyLarge?.copyWith(fontWeight: FontWeight.w600)),
          if (answer != null)
            Text(answer, style: context.textTheme.bodySmall?.copyWith(color: AppColors.textSecondaryOf(context))),
          if (terms.parts.isNotEmpty) ...[
            const SizedBox(height: AppSizes.spacingSmall),
            PaymentPartsList(parts: terms.parts),
          ],
        ],
      ),
    );
  }
}
