import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:feniq/core/error/failure.dart';
import 'package:feniq/core/services/storage_service.dart';
import 'package:feniq/features/cart/data/models/cart_item.dart';
import 'package:feniq/features/cart/data/models/cart_quote.dart';
import 'package:feniq/features/cart/data/models/order_model.dart';
import 'package:feniq/features/cart/data/models/payment_terms.dart';
import 'package:feniq/features/cart/data/repositories/cart_draft_store.dart';
import 'package:feniq/features/cart/data/repositories/order_repository.dart';
import 'package:feniq/features/cart/presentation/managers/cart_cubit.dart';
import 'package:feniq/features/cart/presentation/managers/cart_state.dart';
import 'package:feniq/features/cart/presentation/widgets/payment_choice.dart';
import 'package:feniq/features/catalog/data/models/product_model.dart';
import 'package:feniq/features/order_tracking/presentation/widgets/payment_terms_section.dart';
import 'package:feniq/features/warehouse_selection/data/repositories/warehouse_repository.dart';
import 'package:feniq/generated/app_localizations.dart';

class _MockOrderRepository extends Mock implements OrderRepository {}

class _MockWarehouseRepository extends Mock implements WarehouseRepository {}

ProductModel _product(String id) => ProductModel(
  id: id,
  nameAr: 'دواء $id',
  manufacturerAr: 'شركة',
  priceUsd: 10,
  discountPriceUsd: 10,
  isAvailable: true,
  hasActiveOffer: false,
);

const _placedOrder = OrderModel(
  id: 'o1',
  orderNumber: 1,
  status: 'pending',
  totalPrice: 0,
  discountAmount: 0,
  commissionAmount: 0,
  finalPrice: 0,
);

Map<String, dynamic> _quoteJson({required bool credit}) => {
  'discountCode': null,
  'totals': {'subtotalSyp': 100000, 'platformDiscountSyp': 0, 'preCodeSyp': 100000, 'finalSyp': 100000, 'usdToSyp': 1000},
  'paymentOptions': {
    'creditAllowed': credit,
    'maxInstallments': 3,
    'intervalDays': 7,
    'plans': [
      if (credit)
        for (final amounts in [
          [100000],
          [50000, 50000],
          [33400, 33300, 33300],
        ])
          {
            'installments': amounts.length,
            'parts': [
              for (final (i, amount) in amounts.indexed)
                {'number': i + 1, 'amountSyp': amount, 'daysAfterDelivery': 7 * (i + 1)},
            ],
          },
    ],
  },
};

// Cash or credit in up to three weekly parts (owner decision 2026-12-22).
void main() {
  setUpAll(() => registerFallbackValue(<CartItem>[]));

  late _MockOrderRepository orderRepo;
  late CartCubit cubit;
  late bool creditAllowed;
  late List<Object> answers;
  late List<Map<Symbol, dynamic>> sent;

  setUp(() {
    creditAllowed = true;
    answers = [];
    sent = [];
    orderRepo = _MockOrderRepository();
    when(
      () => orderRepo.quoteCart(
        warehouseId: any(named: 'warehouseId'),
        items: any(named: 'items'),
        code: any(named: 'code'),
      ),
    ).thenAnswer((_) async => CartQuote.fromJson(_quoteJson(credit: creditAllowed)));
    when(
      () => orderRepo.submitOrder(
        warehouseId: any(named: 'warehouseId'),
        items: any(named: 'items'),
        notes: any(named: 'notes'),
        idempotencyKey: any(named: 'idempotencyKey'),
        rateUsed: any(named: 'rateUsed'),
        discountCode: any(named: 'discountCode'),
        discountCodeRevision: any(named: 'discountCodeRevision'),
        paymentTerms: any(named: 'paymentTerms'),
      ),
    ).thenAnswer((invocation) async {
      sent.add(invocation.namedArguments);
      final answer = answers.isEmpty ? _placedOrder : answers.removeAt(0);
      if (answer is Failure) throw answer;
      return answer as OrderModel;
    });
    final warehouseRepo = _MockWarehouseRepository();
    when(() => warehouseRepo.getWarehouseProfile(any())).thenAnswer((_) async => throw Exception('not exercised'));
    cubit = CartCubit(orderRepository: orderRepo, warehouseRepository: warehouseRepo);
    cubit.addProduct(_product('p1'), warehouseId: 'A', warehouseName: 'Warehouse A', quantity: 2);
  });
  tearDown(() => cubit.close());

  group('cart', () {
    test('cash unless chosen; the choice goes with the order', () async {
      expect(cubit.state.paymentTermsToSend, isNull, reason: 'nothing offered yet');
      await cubit.refreshQuote();
      expect(cubit.state.paymentTermsToSend, {'method': 'cash'});
      cubit.setCreditInstallments(3);
      expect(cubit.state.hasCurrentQuote, isTrue, reason: 'the total does not change');
      await cubit.submitOrder();
      expect(sent.single[#paymentTerms], {'method': 'credit', 'installments': 3});
      expect(cubit.state.creditInstallments, isNull, reason: 'the next cart starts at cash');
    });

    test('a lost answer keeps the key; another choice is another order', () async {
      await cubit.refreshQuote();
      cubit.setCreditInstallments(2);
      answers.add(ServerFailure('lost', code: FailureCode.timeout));
      await cubit.submitOrder();
      final key = cubit.state.pendingIdempotencyKey;
      expect(key, isNotNull);
      cubit.setCreditInstallments(2);
      expect(cubit.state.pendingIdempotencyKey, key, reason: 'same choice, same request');
      cubit.setCreditInstallments(3);
      expect(cubit.state.pendingIdempotencyKey, isNull);
    });

    for (final code in ['CREDIT_NOT_ALLOWED', 'TOO_MANY_INSTALLMENTS']) {
      test('$code turns the cart to cash and sends nothing by itself', () async {
        await cubit.refreshQuote();
        cubit.setCreditInstallments(3);
        answers.add(ServerFailure('refused', code: code, statusCode: 400));
        expect(await cubit.submitOrder(), isNull);
        expect(cubit.state.creditInstallments, isNull);
        expect(cubit.state.pendingIdempotencyKey, isNull);
        expect(cubit.state.errorCode, code);
        expect(cubit.state.items, hasLength(1));
        expect(sent, hasLength(1));
      });
    }

    test('each warehouse keeps its own choice while set aside', () async {
      cubit.setCreditInstallments(2);
      cubit.addProduct(_product('p2'), warehouseId: 'B', warehouseName: 'Warehouse B', quantity: 1);
      expect(cubit.state.creditInstallments, isNull);
      cubit.switchToWarehouse('A');
      expect(cubit.state.creditInstallments, 2);
    });

    test('a saved draft keeps the choice beside its key; an older draft reads as cash', () async {
      SharedPreferences.setMockInitialValues({});
      final store = CartDraftStore(StorageService(await SharedPreferences.getInstance()));
      const line = CartItem(productId: 'p1', nameAr: 'دواء', manufacturerAr: 'شركة', quantity: 1, unitPriceUsd: 5, discountPriceUsd: 5);
      const cart = CartState(warehouseId: 'a', items: [line], creditInstallments: 3, pendingIdempotencyKey: 'k');
      final encoded = store.encode('owner', cart);
      await store.saveEncoded('owner', encoded);
      expect(store.restore('owner').creditInstallments, 3);
      await store.saveEncoded('owner', encoded.replaceFirst('"creditInstallments":3,', ''));
      expect(store.restore('owner').creditInstallments, isNull);
      expect(store.restore('owner').items, hasLength(1));
    });
  });

  Widget app(Widget child, {Locale locale = const Locale('ar')}) => MaterialApp(
    locale: locale,
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: Scaffold(body: SingleChildScrollView(child: child)),
  );

  Future<void> pumpChoice(WidgetTester tester) => tester.pumpWidget(
    app(
      BlocProvider.value(
        value: cubit,
        child: BlocBuilder<CartCubit, CartState>(builder: (_, state) => PaymentChoice(state: state)),
      ),
    ),
  );

  testWidgets('the parts chosen show the server\'s amounts, exactly', (tester) async {
    await cubit.refreshQuote();
    await pumpChoice(tester);
    expect(find.byKey(const Key('payParts3')), findsNothing);
    await tester.tap(find.byKey(const Key('payCredit')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('payParts3')));
    await tester.pump();
    expect(cubit.state.creditInstallments, 3);
    expect(find.textContaining('33,400'), findsOneWidget);
    expect(find.textContaining('33,300'), findsNWidgets(2));
    expect(find.textContaining('بعد 7 أيام من التسليم'), findsOneWidget);
    expect(find.textContaining('بعد 21 يوماً من التسليم'), findsOneWidget);
    await tester.tap(find.byKey(const Key('payCash')));
    await tester.pump();
    expect(cubit.state.creditInstallments, isNull);
    expect(find.byKey(const ValueKey('paymentPart1')), findsNothing);
  });

  testWidgets('a cash-only warehouse says so and offers no credit', (tester) async {
    creditAllowed = false;
    await cubit.refreshQuote();
    await pumpChoice(tester);
    expect(find.byKey(const Key('payCredit')), findsNothing);
    expect(find.byKey(const Key('paymentCashOnly')), findsOneWidget);
    expect(cubit.state.paymentTermsToSend, isNull);
  });

  testWidgets('a server without the choice shows nothing new', (tester) async {
    await pumpChoice(tester);
    expect(find.byType(Text), findsNothing);
    expect(CartQuote.fromJson(_quoteJson(credit: true)..remove('paymentOptions')).paymentOptions, isNull);
    expect(PaymentTerms.fromJson(null), isNull);
  });

  testWidgets('the placed order shows the dates and what is left', (tester) async {
    final terms = PaymentTerms.fromJson({
      'method': 'credit',
      'installments': 3,
      'status': 'approved',
      'parts': [
        {'number': 1, 'amountSyp': 33400, 'remainingSyp': 0, 'dueDate': '2027-01-18', 'state': 'paid'},
        {'number': 2, 'amountSyp': 33300, 'remainingSyp': 26700, 'dueDate': '2027-01-25', 'state': 'late'},
        {'number': 3, 'amountSyp': 33300, 'remainingSyp': 33300, 'dueDate': '2027-02-01', 'state': 'open'},
      ],
    })!;
    await tester.pumpWidget(app(PaymentTermsSection(terms: terms), locale: const Locale('en')));
    expect(find.text('Part 1 · Jan 18, 2027'), findsOneWidget);
    expect(find.text('Paid'), findsOneWidget);
    expect(find.textContaining('Late · 26,700'), findsOneWidget);
    expect(find.text('Part 3 · Feb 1, 2027'), findsOneWidget);
  });
}
