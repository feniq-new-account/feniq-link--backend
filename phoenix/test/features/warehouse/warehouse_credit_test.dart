import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:feniq/core/error/failure.dart';
import 'package:feniq/features/warehouse/data/models/warehouse_management_models.dart';
import 'package:feniq/features/warehouse/data/repositories/warehouse_management_repository.dart';
import 'package:feniq/features/warehouse/presentation/views/warehouse_credit_view.dart';
import 'package:feniq/generated/app_localizations.dart';

class _Repo extends Mock implements WarehouseManagementRepository {}

void main() {
  late _Repo repo;
  setUp(() => repo = _Repo());

  Future<void> open(WidgetTester tester, WarehouseCredit credit) async {
    when(() => repo.getCredit()).thenAnswer((_) async => credit);
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('ar'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: WarehouseCreditView(repository: repo),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('the manager turns credit on, picks the number of parts and saves', (tester) async {
    when(
      () => repo.updateCredit(allowed: true, maxInstallments: 5),
    ).thenAnswer((_) async => const WarehouseCredit(allowed: true, maxInstallments: 5));
    await open(tester, const WarehouseCredit());
    expect(find.byKey(const Key('creditMax')), findsNothing);

    await tester.tap(find.byKey(const Key('creditOn')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('creditMore')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('creditMore')));
    await tester.pump();
    expect(find.text('5 دفعات'), findsOneWidget);
    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();
    verify(() => repo.updateCredit(allowed: true, maxInstallments: 5)).called(1);
    expect(find.text('تم الحفظ.'), findsOneWidget);
  });

  testWidgets('the number stops at the limit, and a failed save keeps the choice', (tester) async {
    when(
      () => repo.updateCredit(allowed: true, maxInstallments: 4),
    ).thenThrow(ServerFailure('x', code: 'SOMETHING'));
    await open(tester, const WarehouseCredit(allowed: true, maxInstallments: 4, limit: 4));
    expect(tester.widget<IconButton>(find.byKey(const Key('creditMore'))).onPressed, isNull);
    await tester.tap(find.text('حفظ'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('creditMax')), findsOneWidget);
    expect(find.text('تم الحفظ.'), findsNothing);
  });
}
