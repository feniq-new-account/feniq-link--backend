import 'package:flutter/material.dart';
import 'package:feniq/core/constants/app_colors.dart';
import 'package:feniq/core/constants/app_padding.dart';
import 'package:feniq/core/constants/app_sizes.dart';
import 'package:feniq/core/error/error_translator.dart';
import 'package:feniq/core/error/failure.dart';
import 'package:feniq/core/extensions/build_context_extensions.dart';
import 'package:feniq/core/widgets/custom_card.dart';
import 'package:feniq/core/widgets/failure_widget.dart';
import 'package:feniq/core/widgets/full_text.dart';
import 'package:feniq/core/widgets/primary_button.dart';
import 'package:feniq/features/warehouse/data/models/warehouse_management_models.dart';
import 'package:feniq/features/warehouse/data/repositories/warehouse_management_repository.dart';

/// The warehouse's own choice: cash only, or credit too, and over how many
/// weekly parts at most. The cart offers the pharmacist up to that many.
class WarehouseCreditView extends StatefulWidget {
  const WarehouseCreditView({super.key, required this.repository});

  final WarehouseManagementRepository repository;

  @override
  State<WarehouseCreditView> createState() => _WarehouseCreditViewState();
}

class _WarehouseCreditViewState extends State<WarehouseCreditView> {
  WarehouseCredit? _stored;
  bool _allowed = false;
  int _max = 3;
  bool _saving = false;
  Failure? _failure;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _apply(WarehouseCredit credit) {
    _stored = credit;
    _allowed = credit.allowed;
    _max = credit.maxInstallments;
    _failure = null;
  }

  Future<void> _load() async {
    setState(() => _failure = null);
    try {
      final credit = await widget.repository.getCredit();
      if (mounted) setState(() => _apply(credit));
    } on Failure catch (f) {
      if (mounted) setState(() => _failure = f);
    }
  }

  Future<void> _save() async {
    final messenger = ScaffoldMessenger.of(context);
    final saved = context.l10n.warehouseCreditSaved;
    setState(() {
      _saving = true;
      _failure = null;
    });
    try {
      final credit = await widget.repository.updateCredit(allowed: _allowed, maxInstallments: _max);
      if (!mounted) return;
      setState(() => _apply(credit));
      messenger.showSnackBar(SnackBar(content: Text(saved)));
    } on Failure catch (f) {
      if (mounted) setState(() => _failure = f);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppColors.navyOf(context),
        foregroundColor: Colors.white,
        title: FullText(l10n.warehouseCreditTitle, minScale: 0.6),
      ),
      body: _stored == null
          ? _failure == null
                ? const Center(child: CircularProgressIndicator())
                : FailureWidget(
                    message: translateErrorCode(l10n, _failure!.code, _failure!.errMessage),
                    onRetry: _load,
                  )
          : _form(context),
    );
  }

  Widget _form(BuildContext context) {
    final l10n = context.l10n;
    final muted = context.textTheme.bodyMedium?.copyWith(color: AppColors.textSecondaryOf(context));

    Widget option(Key key, IconData icon, String label, bool value) => Padding(
      padding: const EdgeInsets.only(top: AppSizes.spacingSmall),
      child: ChoiceChip(
        key: key,
        avatar: Icon(icon, size: 20),
        showCheckmark: false,
        padding: const EdgeInsets.all(AppSizes.spacingSmall),
        label: SizedBox(width: double.infinity, child: Text(label)),
        selected: _allowed == value,
        onSelected: _saving ? null : (_) => setState(() => _allowed = value),
      ),
    );

    return ListView(
      padding: AppPadding.screen,
      children: [
        CustomCard(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(l10n.warehouseCreditIntro, style: muted),
              const SizedBox(height: AppSizes.spacingSmall),
              option(const Key('creditOff'), Icons.payments_outlined, l10n.warehouseCreditCashOnly, false),
              option(const Key('creditOn'), Icons.event_repeat_outlined, l10n.warehouseCreditAllowed, true),
              if (_allowed) ...[
                const SizedBox(height: AppSizes.spacingLarge),
                Text(l10n.warehouseCreditMax, style: context.textTheme.titleSmall),
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    IconButton.filledTonal(
                      key: const Key('creditFewer'),
                      tooltip: l10n.warehouseCreditFewer,
                      onPressed: _saving || _max <= 1 ? null : () => setState(() => _max--),
                      icon: const Icon(Icons.remove),
                    ),
                    SizedBox(
                      width: 150,
                      child: Text(
                        l10n.paymentPartsCount(_max),
                        key: const Key('creditMax'),
                        textAlign: TextAlign.center,
                        style: context.textTheme.titleLarge,
                      ),
                    ),
                    IconButton.filledTonal(
                      key: const Key('creditMore'),
                      tooltip: l10n.warehouseCreditMore,
                      onPressed: _saving || _max >= _stored!.limit ? null : () => setState(() => _max++),
                      icon: const Icon(Icons.add),
                    ),
                  ],
                ),
              ],
              const SizedBox(height: AppSizes.spacingMedium),
              Text(_allowed ? l10n.warehouseCreditOnHint : l10n.warehouseCreditOffHint, style: muted),
              if (_failure != null) ...[
                const SizedBox(height: AppSizes.spacingSmall),
                Text(
                  translateErrorCode(l10n, _failure!.code, _failure!.errMessage),
                  style: context.textTheme.bodyMedium?.copyWith(color: AppColors.errorOf(context)),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: AppSizes.spacingMedium),
        PrimaryButton(label: l10n.save, isLoading: _saving, onPressed: _saving ? null : _save),
      ],
    );
  }
}
