import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:feniq/core/constants/app_colors.dart';
import 'package:feniq/core/constants/app_sizes.dart';
import 'package:feniq/core/extensions/build_context_extensions.dart';
import 'package:feniq/features/cart/presentation/managers/cart_cubit.dart';
import 'package:feniq/features/cart/presentation/managers/cart_state.dart';
import 'package:feniq/features/cart/presentation/widgets/payment_parts_list.dart';

/// Under the cart's total: cash, or on credit in one to three weekly parts,
/// with what each part comes to. Credit shows only where the warehouse allows
/// it, and the warehouse still answers each request.
class PaymentChoice extends StatelessWidget {
  const PaymentChoice({super.key, required this.state});

  final CartState state;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final options = state.quote?.paymentOptions;
    if (options == null) return const SizedBox.shrink();
    final muted = context.textTheme.bodySmall?.copyWith(color: AppColors.textSecondaryOf(context));

    if (!options.creditAllowed) {
      return Padding(
        padding: const EdgeInsets.only(top: AppSizes.spacingSmall),
        child: Text(l10n.paymentCashOnly, key: const Key('paymentCashOnly'), style: muted),
      );
    }

    final cubit = context.read<CartCubit>();
    final chosen = state.creditInstallments;
    // The amounts belong to the total above them: hidden while it is stale.
    final parts = state.isQuoteStale ? null : options.plans[chosen];

    Widget chip(Key key, String label, bool selected, VoidCallback onTap) => ChoiceChip(
      key: key,
      label: Text(label),
      selected: selected,
      onSelected: state.isSubmitting ? null : (_) => onTap(),
    );

    return Padding(
      padding: const EdgeInsets.only(top: AppSizes.spacingMedium),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.paymentMethodTitle, style: context.textTheme.titleSmall),
          const SizedBox(height: AppSizes.spacingXSmall),
          Wrap(
            spacing: AppSizes.spacingSmall,
            children: [
              chip(const Key('payCash'), l10n.paymentCash, chosen == null, () => cubit.setCreditInstallments(null)),
              chip(const Key('payCredit'), l10n.paymentCredit, chosen != null, () {
                if (chosen == null) cubit.setCreditInstallments(1);
              }),
            ],
          ),
          if (chosen != null) ...[
            Wrap(
              spacing: AppSizes.spacingSmall,
              children: [
                for (final count in options.plans.keys)
                  chip(
                    Key('payParts$count'),
                    l10n.paymentPartsCount(count),
                    chosen == count,
                    () => cubit.setCreditInstallments(count),
                  ),
              ],
            ),
            if (parts != null) PaymentPartsList(parts: parts),
            const SizedBox(height: AppSizes.spacingXSmall),
            Text(l10n.paymentCreditCartNote, style: muted),
          ],
        ],
      ),
    );
  }
}
