import 'package:flutter/material.dart';
import 'package:feniq/core/constants/app_colors.dart';
import 'package:feniq/core/constants/app_sizes.dart';
import 'package:feniq/core/extensions/build_context_extensions.dart';
import 'package:feniq/core/utils/currency_formatter.dart';
import 'package:feniq/core/utils/date_formatter.dart';
import 'package:feniq/core/widgets/custom_card.dart';
import 'package:feniq/core/widgets/status_badge.dart';
import 'package:feniq/features/cart/presentation/utils/order_status_label.dart';
import 'package:feniq/features/warehouse/data/models/warehouse_order_models.dart';
import 'package:feniq/features/warehouse/presentation/utils/warehouse_order_labels.dart';
import 'package:feniq/features/warehouse/presentation/utils/auto_deliver_label.dart';

/// One order in the warehouse's list: who it is for, how much, where it
/// stands, and the one button that moves it on.
class WarehouseOrderCard extends StatelessWidget {
  const WarehouseOrderCard({
    super.key,
    required this.order,
    required this.onTap,
    required this.onAdvance,
    this.isAdvancing = false,
    this.isNew = false,
    this.now,
  });

  final WarehouseOrderSummary order;
  final VoidCallback onTap;
  final VoidCallback onAdvance;
  final bool isAdvancing;
  // Arrived through a background refresh and not acknowledged yet.
  final bool isNew;
  // Tests pin the clock; the list refreshes every minute, which re-reads it.
  final DateTime? now;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final advanceLabel = warehouseAdvanceLabel(l10n, order.status);
    final city = order.pharmacy?.city;
    final createdAt = order.createdAt;
    final autoDeliver = autoDeliverLabel(l10n, order.autoDeliverAt, now ?? DateTime.now(), status: order.status);

    return CustomCard(
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 12,
            runSpacing: 8,
            children: [
              Text(
                l10n.warehouseOrderTitle(order.orderNumber),
                style: context.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
              ),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  if (order.paymentTerms?.isRequested == true)
                    StatusBadge(label: l10n.warehouseCreditRequestBadge, tone: StatusBadgeTone.pending)
                  else if (order.paymentTerms?.isApproved == true)
                    StatusBadge(label: l10n.paymentCredit, tone: StatusBadgeTone.info),
                  if (isNew) StatusBadge(label: l10n.warehouseOrderNewBadge, tone: StatusBadgeTone.info),
                  StatusBadge(label: orderStatusLabel(l10n, order.status), tone: warehouseStatusTone(order.status)),
                ],
              ),
            ],
          ),
          const SizedBox(height: AppSizes.spacingSmall),
          Text(
            warehousePharmacyName(context, order.pharmacy),
            style: context.textTheme.bodyLarge?.copyWith(fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 2),
          Text(
            [
              if (city != null) city,
              if (createdAt != null) DateFormatter.formatDateTime(createdAt, locale: context.l10n.localeName),
              l10n.warehouseOrderItemsCount(order.itemCount),
            ].join(' · '),
            style: context.textTheme.bodySmall?.copyWith(color: AppColors.textSecondaryOf(context)),
          ),
          if (autoDeliver != null) ...[
            const SizedBox(height: AppSizes.spacingXSmall),
            Row(
              key: const ValueKey('auto-deliver-countdown'),
              children: [
                Icon(Icons.timer_outlined, size: 16, color: AppColors.warningOf(context)),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(
                    autoDeliver,
                    style: context.textTheme.bodySmall?.copyWith(
                      color: AppColors.warningOf(context),
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
            ),
          ],
          const SizedBox(height: AppSizes.spacingSmall),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 12,
            runSpacing: 8,
            children: [
              Text(
                formatSyp(order.finalPrice, l10n.currencySuffix),
                style: context.textTheme.titleMedium?.copyWith(
                  color: AppColors.primaryTextOf(context),
                  fontWeight: FontWeight.w700,
                ),
              ),
              if (advanceLabel != null)
                FilledButton(
                  onPressed: isAdvancing ? null : onAdvance,
                  child: isAdvancing
                      ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                      : Text(advanceLabel),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
