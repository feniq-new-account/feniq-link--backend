import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:feniq/core/error/failure.dart';
import 'package:feniq/features/cart/data/models/payment_terms.dart';
import 'package:feniq/features/warehouse/data/models/warehouse_order_models.dart';
import 'package:feniq/features/warehouse/data/repositories/warehouse_orders_repository.dart';
import 'package:feniq/features/warehouse/presentation/managers/warehouse_order_detail_cubit.dart';
import 'package:feniq/features/warehouse/presentation/views/warehouse_order_detail_view.dart';
import 'package:feniq/features/warehouse/presentation/widgets/warehouse_order_card.dart';
import 'package:feniq/generated/app_localizations.dart';

class _MockRepository extends Mock implements WarehouseOrdersRepository {}

WarehouseOrderDetail _detail(String? status, {String order = 'pending'}) => WarehouseOrderDetail(
  id: 'o1',
  orderNumber: 7,
  status: order,
  items: const [WarehouseOrderItem(id: 'i1', productNameAr: 'دواء', quantity: 1, discountPrice: 1000)],
  finalPrice: 1000,
  paymentTerms: PaymentTerms(
    method: status == null || status == 'declined' ? 'cash' : 'credit',
    installments: 2,
    status: status,
  ),
);

Widget _app(Widget child) => MaterialApp(
  locale: const Locale('en'),
  localizationsDelegates: AppLocalizations.localizationsDelegates,
  supportedLocales: AppLocalizations.supportedLocales,
  home: child,
);

// The warehouse answers a pharmacy's credit request (owner decision 2026-12-22).
void main() {
  late _MockRepository repository;
  late WarehouseOrderDetailCubit cubit;

  setUp(() {
    repository = _MockRepository();
    cubit = WarehouseOrderDetailCubit(repository: repository, orderId: 'o1');
  });
  tearDown(() => cubit.close());

  Future<void> pump(WidgetTester tester) async {
    await cubit.load();
    await tester.pumpWidget(_app(BlocProvider.value(value: cubit, child: const WarehouseOrderDetailView())));
    await tester.pumpAndSettle();
  }

  testWidgets('the order cannot move on until the request is answered', (tester) async {
    when(() => repository.getOrder('o1')).thenAnswer((_) async => _detail('requested'));
    when(() => repository.decidePaymentTerms('o1', approve: true)).thenAnswer((_) async => _detail('approved'));
    await pump(tester);
    FilledButton accept() => tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Accept'));
    expect(accept().onPressed, isNull);

    await tester.scrollUntilVisible(find.byKey(const Key('approveCredit')), 100);
    // Clear of the action bar at the bottom.
    await Scrollable.ensureVisible(tester.element(find.byKey(const Key('approveCredit'))), alignment: 0.5);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('approveCredit')));
    await tester.pumpAndSettle();
    verifyNever(() => repository.decidePaymentTerms(any(), approve: any(named: 'approve')));
    await tester.tap(find.widgetWithText(TextButton, 'Approve credit').last);
    await tester.pumpAndSettle();
    verify(() => repository.decidePaymentTerms('o1', approve: true)).called(1);
    expect(find.byKey(const Key('approveCredit')), findsNothing);
    expect(accept().onPressed, isNotNull);
  });

  test('turning to cash is one answer', () async {
    when(() => repository.getOrder('o1')).thenAnswer((_) async => _detail('requested'));
    when(() => repository.decidePaymentTerms('o1', approve: false)).thenAnswer((_) async => _detail('declined'));
    await cubit.load();
    expect(await cubit.decidePaymentTerms(approve: false), isTrue);
    expect(cubit.state.order!.paymentTerms!.isDeclined, isTrue);
    expect(await cubit.decidePaymentTerms(approve: true), isFalse);
    verifyNever(() => repository.decidePaymentTerms('o1', approve: true));
  });

  test('answered by someone else meanwhile: the order is read again', () async {
    final reads = [_detail('requested'), _detail('approved')];
    when(() => repository.getOrder('o1')).thenAnswer((_) async => reads.removeAt(0));
    when(() => repository.decidePaymentTerms('o1', approve: false))
        .thenThrow(ServerFailure('done', code: 'PAYMENT_TERMS_ALREADY_DECIDED', statusCode: 409));
    await cubit.load();
    expect(await cubit.decidePaymentTerms(approve: false), isFalse);
    expect(cubit.state.isActing, isFalse);
    expect(cubit.state.actionErrorCode, 'PAYMENT_TERMS_ALREADY_DECIDED');
    expect(cubit.state.order!.paymentTerms!.isApproved, isTrue);
  });

  test('delivering an order on credit reads its dates back', () async {
    final reads = [_detail('approved', order: 'out_for_delivery'), _detail('approved', order: 'delivered')];
    when(() => repository.getOrder('o1')).thenAnswer((_) async => reads.removeAt(0));
    when(
      () => repository.advance('o1', expectedStatus: any(named: 'expectedStatus'), targetStatus: any(named: 'targetStatus')),
    ).thenAnswer((_) async => const AdvancedOrderStatus(status: 'delivered'));
    await cubit.load();
    expect(await cubit.advance(), isTrue);
    verify(() => repository.getOrder('o1')).called(2);
  });

  testWidgets('the list marks a credit request, and keeps the mark through copies', (tester) async {
    final row = WarehouseOrderSummary.fromJson({
      'id': 'o1', 'orderNumber': 7, 'status': 'pending', 'finalPrice': 1000,
      'paymentTerms': {'method': 'credit', 'installments': 2, 'status': 'requested', 'parts': []},
    });
    expect(row.copyWith(status: 'confirmed').paymentTerms!.isRequested, isTrue);
    expect(row.advancedTo(const AdvancedOrderStatus(status: 'confirmed')).paymentTerms, isNotNull);
    await tester.pumpWidget(_app(Scaffold(body: WarehouseOrderCard(order: row, onTap: () {}, onAdvance: () {}))));
    expect(find.text('Asks for credit'), findsOneWidget);
  });
}
