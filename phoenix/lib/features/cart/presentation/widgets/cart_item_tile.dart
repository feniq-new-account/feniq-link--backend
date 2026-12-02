import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:feniq/core/widgets/name_text.dart';
import 'package:feniq/core/constants/app_colors.dart';
import 'package:feniq/core/constants/app_radius.dart';
import 'package:feniq/core/constants/app_sizes.dart';
import 'package:feniq/core/extensions/build_context_extensions.dart';
import 'package:feniq/core/utils/currency_formatter.dart';
import 'package:feniq/core/widgets/app_dialog.dart';
import 'package:feniq/core/widgets/app_network_image.dart';
import 'package:feniq/core/widgets/medicine_placeholder.dart';
import 'package:feniq/core/widgets/custom_card.dart';
import 'package:feniq/core/widgets/quantity_stepper.dart';
import 'package:feniq/features/cart/data/models/cart_item.dart';
import 'package:feniq/features/catalog/data/models/bonus_tier.dart';
import 'package:feniq/features/exchange_rate/presentation/managers/exchange_rate_cubit.dart';
import 'package:feniq/core/widgets/full_text.dart';
import 'package:feniq/features/advertisements/presentation/widgets/package_contents.dart';

class CartItemTile extends StatelessWidget {
  const CartItemTile({
    super.key,
    required this.item,
    required this.onQuantityChanged,
    required this.onRemove,
  });

  final CartItem item;
  final ValueChanged<int> onQuantityChanged;
  final VoidCallback onRemove;

  // Reducing the quantity below 1 is the existing "remove this line" gesture
  // (the numeric field this stepper replaced already worked this way): the
  // stepper's `−` at quantity 1 opens the same confirmation the trash icon does.
  Future<void> _confirmRemoval(BuildContext context) async {
    final l10n = context.l10n;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    final name = item.displayName(isArabic);

    await AppDialog.show(
      context: context,
      title: l10n.removeItemTitle,
      content: l10n.removeItemConfirmation(name),
      actionLabel: l10n.removeButton,
      onAction: onRemove,
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    final name = item.displayName(isArabic);
    // Every figure on this tile is SYP, converted from the stored USD price
    // at the current rate.
    final usdToSyp = context.watch<ExchangeRateCubit>().state.usdToSyp;
    final secondary = AppColors.textSecondaryOf(context);

    // A little roomier than the app's default card: the cart is where each
    // line gets checked before the order goes out, so every line gets a larger
    // picture, larger type and the full-size quantity controls.
    return CustomCard(
      padding: const EdgeInsets.all(AppSizes.spacingMedium + AppSizes.spacingXSmall),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (item.isPackage && !item.isAvailable) ...[
            const _UnavailablePackageBanner(),
            const SizedBox(height: AppSizes.spacingMedium),
          ],
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _ItemImage(url: item.image),
              const SizedBox(width: AppSizes.spacingMedium),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        // A package is a single line whose quantity is a copy
                        // count, so it is labelled - otherwise "2" on a
                        // package would read as two products.
                        if (item.isPackage) ...[
                          const _PackageBadge(),
                          const SizedBox(width: AppSizes.spacingXSmall),
                        ],
                        Expanded(
                          child: NameText(
                            name,
                            style: context.textTheme.titleMedium,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: AppSizes.spacingXSmall),
                    FullText(
                      item.displayManufacturer,
                      style: context.textTheme.bodyMedium?.copyWith(color: secondary)),
                    const SizedBox(height: AppSizes.spacingSmall),
                    if (item.hasOffer)
                      Wrap(
                        crossAxisAlignment: WrapCrossAlignment.center,
                        spacing: AppSizes.spacingSmall,
                        children: [
                          Text(
                            formatMoneySyp(item.listSypAt(usdToSyp), l10n.currencySuffix),
                            style: TextStyle(
                              decoration: TextDecoration.lineThrough,
                              color: secondary,
                              fontSize: 12,
                            ),
                          ),
                          Text(
                            formatMoneySyp(item.unitSypAt(usdToSyp), l10n.currencySuffix),
                            style: TextStyle(
                              color: AppColors.secondaryOf(context),
                              fontWeight: FontWeight.bold,
                              fontSize: 15,
                            ),
                          ),
                        ],
                      )
                    else
                      Text(
                        formatMoneySyp(item.unitSypAt(usdToSyp), l10n.currencySuffix),
                        style: TextStyle(
                          color: AppColors.primaryOf(context),
                          fontWeight: FontWeight.bold,
                          fontSize: 15,
                        ),
                      ),
                    // The product's bonus, and the free units this quantity earns
                    // (catalog overhaul Phase 8) - never charged.
                    if (!item.isPackage && item.bonuses.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: AppSizes.spacingXSmall),
                        child: Text(
                          item.freeQuantity > 0
                              ? '${l10n.bonusValue(BonusTier.format(item.bonuses))} · ${l10n.freeUnits(item.freeQuantity)}'
                              : l10n.bonusValue(BonusTier.format(item.bonuses)),
                          style: context.textTheme.bodySmall?.copyWith(
                            color: AppColors.secondaryOf(context),
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    // A bonus paid in another product (2026-12-02): which one,
                    // and how many this quantity earns - per whole `buy` only.
                    if (!item.isPackage && item.giftBonus != null)
                      Padding(
                        padding: const EdgeInsets.only(top: AppSizes.spacingXSmall),
                        child: Text(
                          item.giftQuantity > 0
                              ? '${l10n.giftBonusValue(BonusTier.format(item.giftBonus!.tiers), item.giftBonus!.displayName)} · ${l10n.giftUnits(item.giftQuantity)}'
                              : l10n.giftBonusValue(BonusTier.format(item.giftBonus!.tiers), item.giftBonus!.displayName),
                          style: context.textTheme.bodySmall?.copyWith(
                            color: AppColors.secondaryOf(context),
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    // What the package actually delivers, at the current copy
                    // count - so "x2 copies" is never an abstraction the
                    // pharmacist has to do the arithmetic on.
                    // Each medicine in full (name, company, strength, form),
                    // and the full list - with pictures - one tap away.
                    if (item.isPackage && item.packageContents.isNotEmpty) ...[
                      const SizedBox(height: AppSizes.spacingSmall),
                      for (final content in item.packageContents)
                        Padding(
                          padding: const EdgeInsets.only(bottom: AppSizes.spacingSmall),
                          child: PackageContentRow(
                            entry: PackageContentEntry.fromCart(content, copies: item.quantity),
                            showImage: false,
                          ),
                        ),
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: TextButton.icon(
                          onPressed: () => showPackageContentsSheet(
                            context,
                            title: name,
                            subtitle: item.manufacturerAr, // a package line carries its warehouse here
                            entries: [
                              for (final content in item.packageContents)
                                PackageContentEntry.fromCart(content, copies: item.quantity),
                            ],
                          ),
                          icon: const Icon(Icons.inventory_2_outlined, size: 18),
                          label: Text(l10n.packageShowContents),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: AppSizes.spacingSmall),
              // The same remove action, on a soft tinted square so it reads as
              // a button at a glance without shouting over the line itself.
              IconButton(
                tooltip: context.l10n.removeButton,
                icon: Icon(Icons.delete_outline, color: AppColors.errorOf(context)),
                onPressed: () => _confirmRemoval(context),
                style: IconButton.styleFrom(
                  backgroundColor: AppColors.errorOf(context).withValues(alpha: 0.08),
                  shape: const RoundedRectangleBorder(borderRadius: AppRadius.small),
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSizes.spacingMedium),
          Divider(height: 1, color: AppColors.borderOf(context)),
          const SizedBox(height: AppSizes.spacingMedium),
          // A package's number is its copy count, so it is captioned - above
          // the stepper rather than beside it, so that at full size the
          // caption never squeezes the line total.
          if (item.isPackage) ...[
            FullText(
              l10n.packageCopiesLabel,
              style: context.textTheme.bodySmall?.copyWith(color: secondary)),
            const SizedBox(height: AppSizes.spacingXSmall),
          ],
          Row(
            children: [
              // The real cart quantity - QuantityStepper holds no number of its
              // own, it renders item.quantity and forwards a typed or stepped
              // value straight back to the cart. Taking it below 1 (typing 0,
              // clearing the field, or − at 1) opens the remove confirmation.
              QuantityStepper(
                quantity: item.quantity,
                decrementTooltip: l10n.decreaseQuantityLabel,
                incrementTooltip: l10n.increaseQuantityLabel,
                onChanged: onQuantityChanged,
                onBelowMin: () => _confirmRemoval(context),
              ),
              const SizedBox(width: AppSizes.spacingMedium),
              Expanded(
                child: Align(
                  alignment: AlignmentDirectional.centerEnd,
                  // Scales down instead of ellipsizing on a very narrow
                  // screen: a cut-off amount would misstate what the line costs.
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(
                      formatMoneySyp(item.lineTotalSypAt(usdToSyp), l10n.currencySuffix),
                      style: context.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                      maxLines: 1,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ItemImage extends StatelessWidget {
  const _ItemImage({required this.url});

  final String? url;

  @override
  Widget build(BuildContext context) {
    // The product's effective image, as the catalog showed it (see ProductCard).
    return AppNetworkImage(
      url: url,
      width: 72,
      height: 72,
      // Trimmed and framed on white, the same as the catalog card.
      fit: BoxFit.contain,
      framed: true,
      borderRadius: AppRadius.medium,
      fallback: const MedicinePlaceholder(size: 72),
    );
  }
}

// Marks a cart line as a whole package rather than a single product. Uses the
// app's secondary colour, the same one the catalog uses for an offer badge.
class _PackageBadge extends StatelessWidget {
  const _PackageBadge();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: AppColors.secondaryOf(context).withValues(alpha: 0.12),
        borderRadius: AppRadius.small,
      ),
      child: Text(
        context.l10n.packageBadge,
        style: context.textTheme.labelSmall?.copyWith(
          color: AppColors.secondaryOf(context),
          fontWeight: FontWeight.bold,
        ),
      ),
    );
  }
}

// On a package line the server has reported as no longer available (paused by
// its warehouse or an admin). A standing warning, not a blocker: the line keeps
// its quantity and remove controls, and checkout is left to the server, which
// refuses the package with the same message this states.
class _UnavailablePackageBanner extends StatelessWidget {
  const _UnavailablePackageBanner();

  @override
  Widget build(BuildContext context) {
    final color = AppColors.errorOf(context);
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSizes.spacingSmall,
        vertical: AppSizes.spacingXSmall,
      ),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: AppRadius.small,
        border: Border.all(color: color.withValues(alpha: 0.4)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.error_outline, size: 18, color: color),
          const SizedBox(width: AppSizes.spacingXSmall),
          Expanded(
            child: Text(
              context.l10n.packageUnavailableBanner,
              style: context.textTheme.bodySmall?.copyWith(
                color: color,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
