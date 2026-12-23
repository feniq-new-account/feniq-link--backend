// The whole server of a demo app, inside the app: answers recorded from the
// real backend over invented data (record.js), plus what the person changes
// while the app is open. Nothing leaves the phone; a restart starts afresh.
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

typedef J = Map<String, dynamic>;

const demoRole = String.fromEnvironment('DEMO_ROLE');
const demoPort = int.fromEnvironment('DEMO_PORT');
const _password = 'feniq2026';
const _phones = {'pharmacy': '911111111', 'rep': '922222222', 'manager': '933333333'};

class _Refused implements Exception {
  _Refused(this.status, this.code, this.message, [this.details]);
  final int status;
  final String code, message;
  final J? details;
}

J _copy(Object? value) => jsonDecode(jsonEncode(value)) as J;
int _int(Object? value) => value is num ? value.round() : int.tryParse('$value') ?? 0;

/// 100,000 over 3 -> 33,400 + 33,300 + 33,300, as backend/src/utils/paymentTerms.js.
List<int> splitAmount(int total, int parts) {
  if (total <= 0 || parts <= 0) return const [];
  final count = min(parts, total), share = total ~/ count;
  final step = share >= 1000 && share >= 200 * count
      ? 100
      : share >= 100 && share >= 20 * count
      ? 10
      : 1;
  final later = share ~/ step * step;
  return [total - later * (count - 1), for (var i = 1; i < count; i++) later];
}

/// Moves the recorded days so that the recorded "today" is today, and nothing
/// recorded that day is later than now.
String moveToToday(String raw, DateTime now) {
  const day = Duration.millisecondsPerDay, damascus = 3 * Duration.millisecondsPerHour;
  final recorded = DateTime.utc(2026, 12, 23, 13).millisecondsSinceEpoch, at = now.millisecondsSinceEpoch;
  int midnight(int t) => (t + damascus) ~/ day * day - damascus;
  final from = midnight(recorded), to = midnight(at);
  return raw.replaceAllMapped(RegExp(r'"(20\d\d-\d\d-\d\d)(T\d\d:\d\d:\d\d(?:\.\d+)?Z)?'), (m) {
    if (m[2] == null) {
      return '"${DateTime.parse('${m[1]}T00:00:00Z').add(Duration(milliseconds: to - from)).toIso8601String().substring(0, 10)}';
    }
    final t = DateTime.parse('${m[1]}${m[2]}').millisecondsSinceEpoch;
    final moved = t >= from && t <= recorded + 600000
        ? to + ((min(t, recorded) - from) * (at - to) / (recorded - from)).round()
        : t + to - from;
    return '"${DateTime.fromMillisecondsSinceEpoch(moved, isUtc: true).toIso8601String()}';
  });
}

class DemoServer {
  DemoServer(this._fx, this._data, this._asset);

  final J _fx, _data;
  final Future<Uint8List> Function(String path) _asset;
  final _random = Random();

  static DemoServer load(String raw, Future<Uint8List> Function(String path) asset, {DateTime? now}) {
    final data = jsonDecode(moveToToday(raw.replaceAll('{MEDIA}', 'http://127.0.0.1:$demoPort/media'), now ?? DateTime.now())) as J;
    return DemoServer(data['fx'] as J, data, asset);
  }

  static Future<void> start(Future<Uint8List> Function(String path) asset) async {
    final server = load(utf8.decode(await asset('assets/demo/$demoRole.json')), asset);
    final http = await HttpServer.bind(InternetAddress.loopbackIPv4, demoPort, shared: true);
    http.listen(server._serve, onError: (_) {});
  }

  Future<void> _serve(HttpRequest request) async {
    final response = request.response;
    try {
      final path = request.uri.path;
      if (path.startsWith('/media/')) {
        final bytes = await _asset('assets/demo$path');
        response.headers.contentType = path.endsWith('.html') ? ContentType.html : ContentType('image', path.endsWith('.webp') ? 'webp' : path.endsWith('.png') ? 'png' : 'jpeg');
        response.headers.set('cache-control', 'max-age=31536000');
        response.add(bytes);
        return;
      }
      final builder = BytesBuilder();
      await for (final chunk in request) {
        builder.add(chunk);
      }
      final result = handle(request.method, path.replaceFirst('/api', ''), request.uri.queryParameters, _body(request, builder.takeBytes()));
      _send(response, request.method == 'POST' && result.$1 == 200 ? 200 : result.$1, result.$2);
    } on _Refused catch (e) {
      _send(response, e.status, {'success': false, 'code': e.code, 'message': e.message, 'details': ?e.details});
    } catch (_) {
      _send(response, 404, {'success': false, 'code': 'DEMO_ONLY', 'message': 'هذه التفاصيل غير متوفرة في نسخة العرض.'});
    } finally {
      await response.close().catchError((_) {});
    }
  }

  void _send(HttpResponse response, int status, Object? data) {
    response.statusCode = status;
    response.headers.contentType = ContentType.json;
    response.write(jsonEncode(data));
  }

  J _body(HttpRequest request, List<int> bytes) {
    if (bytes.isEmpty) return {};
    final type = request.headers.contentType;
    if (type?.mimeType == 'multipart/form-data') {
      final fields = <String, dynamic>{};
      for (final part in latin1.decode(bytes).split('--${type!.parameters['boundary']}')) {
        final name = RegExp('name="([^"]+)"').firstMatch(part)?[1];
        final start = part.indexOf('\r\n\r\n');
        if (name == null || start < 0 || part.contains('filename=')) continue;
        fields[name] = utf8.decode(latin1.encode(part.substring(start + 4, part.length - 2)), allowMalformed: true);
      }
      return fields;
    }
    final decoded = jsonDecode(utf8.decode(bytes));
    return decoded is J ? decoded : {};
  }

  (int, Object?) handle(String method, String path, Map<String, String> q, J body) {
    if (path.startsWith('/auth/')) return _auth(method, path, body);
    final result = switch (demoRole) {
      'pharmacy' => _pharmacy(method, path, q, body),
      'rep' => _rep(method, path, q, body),
      _ => _manager(method, path, q, body),
    };
    if (result != null) return result;
    if (method == 'GET') {
      final key = q.isEmpty ? path : '$path?${q.entries.where((e) => e.key != 'limit' && e.key != 'force').map((e) => '${e.key}=${e.value}').join('&')}';
      final found = _fx[key] ?? _fx[path];
      if (found != null) return (200, found);
    }
    throw _Refused(409, 'DEMO_ONLY', method == 'GET' ? 'هذه التفاصيل غير متوفرة في نسخة العرض.' : 'هذه نسخة عرض، وهذا الزر يعمل في فينيق الحقيقي.');
  }

  // ---- signing in

  (int, Object?) _auth(String method, String path, J body) {
    final me = _fx['/auth/me'] as J;
    J session() {
      String part(Object value) => base64Url.encode(utf8.encode(jsonEncode(value))).replaceAll('=', '');
      final token = '${part({'alg': 'none'})}.${part({'sub': me['user']['id'], 'role': me['user']['role'], 'tokenVersion': 0, 'exp': 4102444800})}.demo';
      return {'token': token, 'refreshToken': 'demo'};
    }

    switch (path) {
      case '/auth/me':
        return (200, me);
      case '/auth/refresh':
        return (200, {'success': true, ...session()});
      case '/auth/login' || '/auth/login-password':
        final phone = '${body['phone']}'.replaceAll(RegExp(r'\D'), '');
        if (!phone.endsWith(_phones[demoRole]!) || body['password'] != _password) {
          throw _Refused(401, 'INVALID_CREDENTIALS', 'Incorrect phone number or password.');
        }
        return (200, {...me, 'message': 'Login successful.', ...session()});
      case '/auth/profile':
        for (final key in ['pharmacy', 'warehouse']) {
          if (me[key] is J) (me[key] as J).addAll({for (final e in body.entries) if ((me[key] as J).containsKey(e.key)) e.key: e.value});
        }
        if (body['name'] != null) me['user']['name'] = body['name'];
        return (200, me);
      case '/auth/logout' || '/auth/device-token':
        return (200, {'success': true});
    }
    throw _Refused(409, 'DEMO_ONLY', 'هذه نسخة عرض، وهذا الزر يعمل في فينيق الحقيقي.');
  }

  String _id() => List.generate(24, (_) => _random.nextInt(16).toRadixString(16)).join();
  String _now([Duration ahead = Duration.zero]) => DateTime.now().toUtc().add(ahead).toIso8601String();
  List<J> _rows(String key, String name) => (_fx[key][name] as List).cast<J>();
  J? _match(String pattern, String path) {
    final m = RegExp('^$pattern\$').firstMatch(path);
    return m == null ? null : {for (var i = 1; i <= m.groupCount; i++) '$i': m[i]};
  }

  static String _plain(Object? text) => '$text'.toLowerCase().replaceAll(RegExp('[أإآ]'), 'ا').replaceAll('ة', 'ه').replaceAll('ى', 'ي').replaceAll(RegExp(r'[^a-z0-9\u0621-\u064a]+'), ' ').trim();
  static bool _finds(J product, String search) {
    final text = _plain([product['nameAr'], product['nameEn'], product['manufacturerAr'], product['manufacturerEn'], product['activeIngredient']].join(' '));
    return _plain(search).split(' ').every(text.contains);
  }

  J _page(J base, String name, List<J> rows, Map<String, String> q) {
    final limit = int.tryParse(q['limit'] ?? '') ?? 20;
    final start = q['after'] == null ? 0 : rows.indexWhere((r) => r['id'] == q['after']) + 1;
    final page = rows.skip(start).take(limit).toList(), more = start + page.length < rows.length;
    return {...base, name: page, 'pagination': {'hasMore': more, 'nextCursor': more ? page.last['id'] : null}};
  }

  // ---- the pharmacist

  late final Map<String, List<J>> _products = {for (final e in (_data['products'] as J? ?? {}).entries) e.key: (e.value as List).cast<J>()};
  final Map<String, DateTime> _placed = {};
  final Map<String, J> _byKey = {};

  (int, Object?)? _pharmacy(String method, String path, Map<String, String> q, J body) {
    _progress();
    J? m;
    if (method == 'GET') {
      if ((m = _match('/warehouses/(\\w+)/products', path)) != null) {
        final search = q['search'] ?? '';
        final rows = _products[m!['1']]!.where((p) => (search.isEmpty || _finds(p, search)) && (q['categoryId'] == null || p['categoryId'] == q['categoryId']) && (q['manufacturer'] == null || p['manufacturerAr'] == q['manufacturer'])).toList();
        return (200, _page({'success': true, 'priceRate': 125}, 'products', rows, q));
      }
      if ((m = _match('/warehouses/(\\w+)/products/revision', path)) != null) {
        return (200, {'success': true, 'revision': 'demo-${m!['1']}', 'productCount': _products[m['1']]!.length, 'checkedAt': _now()});
      }
      if ((m = _match('/warehouses/(\\w+)/products/(\\w+)/alternatives(/elsewhere)?', path)) != null) {
        final here = m!['1'] as String, self = _products[here]!.firstWhere((p) => p['id'] == m!['2']);
        bool like(J p) => self['activeIngredient'] != null && p['activeIngredient'] == self['activeIngredient'] && p['strength'] == self['strength'] && p['dosageForm'] == self['dosageForm'];
        if (m['3'] == null) {
          return (200, {'success': true, 'products': [for (final p in _products[here]!) if (p['id'] != self['id'] && like(p)) p], 'priceRate': 125});
        }
        final found = <J>[
          for (final w in _rows('/warehouses', 'warehouses'))
            if (w['id'] != here)
              for (final p in _products[w['id']]!)
                if (p['isAvailable'] == true && (p['nameAr'] == self['nameAr'] || like(p)))
                  {'warehouse': {for (final k in ['id', 'nameAr', 'nameEn', 'city', 'logo']) k: w[k]}, 'isSameMedicine': p['nameAr'] == self['nameAr'], 'product': p},
        ]..sort((a, b) => a['isSameMedicine'] != b['isSameMedicine'] ? (a['isSameMedicine'] == true ? -1 : 1) : _int(a['product']['finalPriceSyp']) - _int(b['product']['finalPriceSyp']));
        return (200, {'success': true, 'alternatives': found});
      }
      if (path == '/orders') return (200, _page({'success': true}, 'orders', _rows(path, 'orders'), q));
      return null;
    }
    if (path == '/discount-codes/preview') {
      if (body['code'] != null) throw _Refused(400, 'DISCOUNT_CODE_INVALID', 'Invalid code.');
      return (200, _quote(body));
    }
    if (path == '/orders') return _order(body);
    if ((m = _match('/orders/(\\w+)/cancel', path)) != null) {
      final order = _fx['/orders/${m!['1']}']['order'] as J;
      if (order['status'] != 'pending') throw _Refused(409, 'ORDER_NOT_CANCELLABLE', 'Only pending orders can be cancelled.');
      _setStatus(order, 'cancelled');
      _placed.remove(order['id']);
      return (200, {'success': true, 'message': 'Order cancelled.', 'order': order});
    }
    if (path == '/returns') {
      final order = _rows('/orders/returnable', 'orders').firstWhere((o) => o['id'] == body['orderId']);
      final items = (jsonDecode('${body['items']}') as List).cast<J>();
      final row = <String, dynamic>{
        'id': _id(), 'orderId': order['id'], 'orderNumber': order['orderNumber'], 'notes': body['notes'], 'images': [], 'status': 'pending', 'rejectionNote': null, 'creditSyp': null, 'creditUsd': null, 'resolvedAt': null, 'createdAt': _now(),
        'items': [for (final i in items) {'customReason': null, ...i, for (final k in ['productId', 'productNameAr', 'productNameEn']) k: (order['items'] as List).firstWhere((x) => x['orderItemId'] == i['orderItemId'])[k]}],
      };
      _rows('/returns', 'returns').insert(0, row);
      return (201, {'success': true, 'message': 'Return request submitted.', 'return': row});
    }
    if ((m = _match('/returns/(\\w+)', path)) != null && method == 'DELETE') {
      _rows('/returns', 'returns').removeWhere((r) => r['id'] == m!['1']);
      return (200, {'success': true});
    }
    if (path == '/complaints') {
      final w = body['warehouseId'] == null ? null : _rows('/warehouses', 'warehouses').firstWhere((x) => x['id'] == body['warehouseId']);
      final row = <String, dynamic>{'id': _id(), 'complaintNumber': 100 + _random.nextInt(900), 'contextType': w == null ? 'platform' : 'warehouse', 'subject': body['subject'], 'description': body['description'], 'extraDetails': body['extraDetails'], 'status': 'pending', 'relatedOrderId': body['relatedOrderId'], 'relatedOrderNumber': null, 'adminResponse': null, 'respondedAt': null, 'createdAt': _now(), 'updatedAt': _now(), 'warehouse': w};
      _rows('/complaints', 'complaints').insert(0, row);
      _fx['/complaints/${row['id']}'] = {'success': true, 'complaint': row};
      return (201, {'success': true, 'message': 'Complaint submitted.', 'complaint': row});
    }
    if (path == '/reviews') {
      final review = {'id': _id(), 'orderId': body['orderId'], 'rating': body['rating'], 'comment': body['comment'], 'createdAt': _now()};
      _fx['/orders/${body['orderId']}']?['order']['myReview'] = review;
      return (201, {'success': true, 'message': 'Rating submitted.', 'review': review});
    }
    return null;
  }

  ({List<J> lines, int subtotal, int loyalty, int total}) _price(J body) {
    final products = _products[body['warehouseId']]!, lines = <J>[];
    void add(J p, int quantity, int unit) {
      final tiers = ((p['bonuses'] ?? []) as List).where((t) => _int(t['buy']) <= quantity).toList()..sort((a, b) => _int(b['buy']) - _int(a['buy']));
      final free = tiers.isEmpty ? 0 : quantity ~/ _int(tiers.first['buy']) * _int(tiers.first['free']);
      lines.add({
        'id': _id(), 'productId': p['id'], for (final k in ['nameAr', 'nameEn']) 'product${k[0].toUpperCase()}${k.substring(1)}': p[k], 'manufacturerAr': p['manufacturerAr'], 'manufacturerEn': p['manufacturerEn'],
        'quantity': quantity, 'unitPrice': (_num(p['priceUsd']) * 125).round(), 'discountPrice': unit, 'lineTotal': unit * quantity, 'savingsUsd': 0, 'freeQuantity': free, 'bonusApplied': tiers.isEmpty ? null : tiers.first, 'gift': null,
      });
    }

    for (final item in (body['items'] as List? ?? []).cast<J>()) {
      final p = products.firstWhere((x) => x['id'] == item['productId']);
      if (p['isAvailable'] != true) {
        throw _Refused(400, 'STOCK_CHECK_FAILED', '${p['nameAr']} is currently unavailable.', {'problems': [{'code': 'PRODUCT_UNAVAILABLE', 'productId': p['id']}]});
      }
      add(p, _int(item['quantity']), _int(p['finalPriceSyp']));
    }
    var packages = 0;
    for (final pack in (body['packages'] as List? ?? []).cast<J>()) {
      final cart = _fx['/advertisements/${pack['advertisementId']}/cart']['advertisementCart'] as J, copies = _int(pack['copies']);
      final whole = _int(cart['totalPriceSypAtRate']) * copies, list = _int(cart['itemsTotalSyp']) * copies;
      packages += whole;
      var left = whole;
      final items = (cart['items'] as List).cast<J>();
      for (final (i, p) in items.indexed) {
        final quantity = _int(p['quantity']) * copies, line = i == items.length - 1 ? left : (_int(p['finalPriceSyp']) * quantity * whole / list).round();
        left -= line;
        add({...p, 'bonuses': null}, quantity, (line / quantity).round());
        lines.last['lineTotal'] = line;
      }
    }
    final loose = lines.fold(0, (s, l) => s + _int(l['lineTotal'])) - packages;
    final subtotal = loose + packages;
    var loyalty = 0;
    for (final tier in (_data['rules'][body['warehouseId']]['loyalty'] as List)) {
      if (subtotal >= _int(tier[0])) loyalty = max(loyalty, _int(tier[1]));
    }
    return (lines: lines, subtotal: subtotal, loyalty: loyalty, total: subtotal - loyalty);
  }

  num _num(Object? v) => v is num ? v : 0;

  J _quote(J body) {
    final price = _price(body), rule = _data['rules'][body['warehouseId']] as J;
    final credit = rule['allowsCredit'] == true && price.total > 0;
    return {
      'success': true, 'discountCode': null,
      'totals': {'deliveryEstimate': null, 'subtotalSyp': price.subtotal, 'platformDiscountSyp': 0, 'loyaltyDiscountSyp': price.loyalty, 'creditBalanceSyp': 0, 'creditUsedSyp': 0, 'preCodeSyp': price.total, 'discountSyp': 0, 'discountUsd': 0, 'finalSyp': price.total, 'usdToSyp': 125},
      'paymentOptions': {
        'creditAllowed': credit, 'maxInstallments': rule['max'], 'intervalDays': 7,
        'plans': [if (credit) for (var n = 1; n <= _int(rule['max']); n++) {'installments': n, 'parts': [for (final (i, a) in splitAmount(price.total, n).indexed) {'number': i + 1, 'amountSyp': a, 'daysAfterDelivery': 7 * (i + 1)}]}],
      },
    };
  }

  (int, Object?) _order(J body) {
    final key = body['idempotencyKey'];
    if (key != null && _byKey[key] != null) return (200, _byKey[key]);
    final price = _price(body), warehouse = _rows('/warehouses', 'warehouses').firstWhere((w) => w['id'] == body['warehouseId']);
    final terms = body['paymentTerms'] as J?, credit = terms?['method'] == 'credit', parts = credit ? _int(terms!['installments'] ?? 1) : 1;
    final orders = _rows('/orders', 'orders');
    final order = <String, dynamic>{
      'id': _id(), 'deliveryEstimate': null, 'orderNumber': orders.map((o) => _int(o['orderNumber'])).reduce(max) + 1, 'status': 'pending', 'totalPrice': price.subtotal, 'discountAmount': 0, 'commissionAmount': (price.total * .0075).round(), 'advertisementId': null, 'advertisementDiscountAmount': 0, 'discountCode': null, 'loyaltyDiscountAmount': price.loyalty, 'creditUsedSyp': 0, 'finalPrice': price.total,
      'paymentTerms': {'method': credit ? 'credit' : 'cash', 'installments': parts, 'intervalDays': 7, 'status': credit ? 'requested' : null, 'decidedAt': null, 'parts': [if (credit) for (final (i, a) in splitAmount(price.total, parts).indexed) {'number': i + 1, 'amountSyp': a, 'daysAfterDelivery': 7 * (i + 1), 'paidSyp': 0, 'remainingSyp': a, 'dueDate': null, 'state': 'planned'}]},
      'notes': body['notes'], 'warehouseId': warehouse['id'], 'cancelReason': null, 'warehouseNameAr': warehouse['nameAr'], 'warehouseNameEn': warehouse['nameEn'], 'requiresDeliverySealPhoto': false, 'deliverySealPhoto': null, 'deliverySealConfirmedAt': null,
      'statusHistory': [{'status': 'pending', 'changedAt': _now(), 'note': null}], 'createdAt': _now(), 'complaints': [], 'items': price.lines, 'linkedReturn': null, 'myReview': null,
    };
    orders.insert(0, {for (final k in ['id', 'orderNumber', 'status', 'totalPrice', 'discountAmount', 'commissionAmount', 'advertisementId', 'advertisementDiscountAmount', 'finalPrice', 'warehouseNameAr', 'warehouseNameEn', 'createdAt']) k: order[k]});
    _fx['/orders/${order['id']}'] = {'success': true, 'order': order};
    _placed['${order['id']}'] = DateTime.now();
    final answer = _copy({'success': true, 'message': 'Order submitted.', 'order': order});
    if (key != null) _byKey['$key'] = answer;
    return (201, answer);
  }

  void _setStatus(J order, String status) {
    order['status'] = status;
    (order['statusHistory'] as List).add({'status': status, 'changedAt': _now(), 'note': null});
    _rows('/orders', 'orders').firstWhere((o) => o['id'] == order['id'])['status'] = status;
  }

  /// The warehouse's side of an order placed here, played by the clock: it
  /// answers the credit request, then prepares, sends and delivers.
  void _progress() {
    for (final id in _placed.keys.toList()) {
      final order = _fx['/orders/$id']['order'] as J, terms = order['paymentTerms'] as J, passed = DateTime.now().difference(_placed[id]!).inSeconds;
      if (passed >= 20 && terms['status'] == 'requested') terms.addAll({'status': 'approved', 'decidedAt': _now()});
      if (passed >= 40 && order['status'] == 'pending') _setStatus(order, 'confirmed');
      if (passed >= 90 && order['status'] == 'confirmed') _setStatus(order, 'out_for_delivery');
      if (passed < 180 || order['status'] != 'out_for_delivery') continue;
      _setStatus(order, 'delivered');
      _placed.remove(id);
      _rows('/orders/returnable', 'orders').insert(0, {for (final k in ['id', 'orderNumber', 'warehouseId', 'warehouseNameAr', 'warehouseNameEn', 'finalPrice']) k: order[k], 'deliveredAt': _now(), 'hoursRemaining': 24, 'items': [for (final i in (order['items'] as List)) {'orderItemId': i['id'], for (final k in ['productId', 'productNameAr', 'productNameEn', 'quantity', 'discountPrice']) k: i[k]}]});
      if (terms['method'] != 'credit') continue;
      for (final part in terms['parts'] as List) {
        part['dueDate'] = DateTime.now().toUtc().add(Duration(hours: 3, days: _int(part['daysAfterDelivery']))).toIso8601String().substring(0, 10);
        part['state'] = 'due';
      }
      final debts = _fx['/pharmacy/debts'] as J, amount = _int(order['finalPrice']);
      debts['totalDebtSyp'] = _int(debts['totalDebtSyp']) + amount;
      debts['netPositionSyp'] = _int(debts['netPositionSyp']) + amount;
      for (final a in (debts['accounts'] as List).where((a) => a['warehouseId'] == order['warehouseId'])) {
        _charge(a as J, amount);
      }
      final statement = _fx['/pharmacy/debts/${order['warehouseId']}']?['statement'] as J?;
      if (statement != null) _entry(statement, 'charge', amount, {'orderNumber': order['orderNumber'], 'orderId': id, 'invoiceNumber': 500 + _int(order['orderNumber'])});
    }
  }

  void _charge(J account, int amount) {
    final balance = _int(account['balanceSyp']) + amount;
    account.addAll({'balanceSyp': balance, 'balanceUsd': (balance / 1.25).round() / 100, 'outstandingDebtSyp': max(0, balance), 'creditBalanceSyp': max(0, -balance), 'lastActivityAt': _now()});
  }

  void _entry(J statement, String kind, int amount, J reference) {
    final balance = _int(statement['closing']['syp']) + (kind == 'charge' ? amount : -amount), usd = (balance / 1.25).round() / 100;
    (statement['rows'] as List).add({'id': _id(), 'entryNumber': 900 + _random.nextInt(99), 'kind': kind, 'effectiveAt': _now(), 'postedAt': _now(), 'debitSyp': kind == 'charge' ? amount : 0, 'creditSyp': kind == 'charge' ? 0 : amount, 'amountUsd': (amount / 1.25).round() / 100, 'balanceSyp': balance, 'balanceUsd': usd, 'reason': null, 'reversalOf': null, 'reference': reference});
    statement['closing'] = {'syp': balance, 'usd': usd};
    statement['outstandingDebtSyp'] = max(0, balance);
    statement['creditBalanceSyp'] = max(0, -balance);
    final total = kind == 'charge' ? 'chargesSyp' : 'paymentsSyp', summary = statement['summary'] as J;
    summary[total] = _int(summary[total]) + amount;
    summary['entryCount'] = _int(summary['entryCount']) + 1;
    statement['reconciliation'] = {'netMovementSyp': _int(statement['reconciliation']['netMovementSyp']) + (kind == 'charge' ? amount : -amount), 'differenceSyp': 0, 'reconciled': true};
  }

  // ---- the rep

  (int, Object?)? _rep(String method, String path, Map<String, String> q, J body) {
    final pharmacies = _rows('/rep/pharmacies', 'pharmacies');
    if (method == 'GET') {
      if (path == '/driver/distribution/trips') return (200, {'success': true, 'trips': []});
      if (path == '/rep/visits') return (200, _page({'success': true}, 'visits', _rows(path, 'visits'), q));
      if (path == '/rep/pharmacies' && q['search'] != null) {
        return (200, {'success': true, 'pharmacies': [for (final p in pharmacies) if (_plain('${p['nameAr']} ${p['nameEn']} ${p['ownerName']} ${p['phone']} ${p['address']}').contains(_plain(q['search']))) p]});
      }
      return null;
    }
    if (path != '/rep/visits') return null;
    final code = '${body['code']}'.trim().toUpperCase().replaceFirst('FENIQ-VISIT:', '');
    // In a show any Feniq code will do: it counts for the pharmacy that owns
    // it, or for the next one on the list.
    final id = _data['codes'][code] ?? pharmacies.firstWhere((p) => p['activity']['lastVisitAt'] == null, orElse: () => pharmacies.first)['id'];
    final p = pharmacies.firstWhere((x) => x['id'] == id);
    final pharmacy = {for (final k in ['id', 'nameAr', 'nameEn']) k: p[k]};
    final visit = {'id': _id(), 'status': 'verified', 'distanceMeters': 8, 'accuracyMeters': _int(body['accuracy']), 'scannedAt': _now()};
    _rows('/rep/visits', 'visits').insert(0, {...visit, 'rep': null, 'pharmacy': pharmacy});
    for (final a in [p['activity'], _fx['/rep/pharmacies/$id']?['pharmacy']?['activity']].whereType<J>()) {
      a.addAll({'lastVisitAt': _now(), 'lastVerifiedVisitAt': _now()});
    }
    final stats = _fx['/rep/me']['stats'] as J;
    stats['visitsLast7Days'] = _int(stats['visitsLast7Days']) + 1;
    return (201, {'success': true, 'duplicate': false, 'visit': visit, 'pharmacy': pharmacy});
  }

  // ---- the warehouse's manager

  final Map<String, (String, String)> _at = {};
  J? _step(String id) => _at[id] == null ? null : _data['orders'][id]?[_at[id]!.$1]?[_at[id]!.$2] as J?;
  J _row(J row) => (_step('${row['id']}')?['row'] ?? row) as J;
  J _detail(String id) => (_step(id)?['detail'] ?? _fx['/warehouse/orders/$id']) as J;

  (int, Object?)? _manager(String method, String path, Map<String, String> q, J body) {
    final settings = _fx['/warehouse/settings']['settings'] as J, orders = _fx['/warehouse/orders']['orders'] as List;
    J? m;
    if (method == 'GET') {
      if (path == '/warehouse/orders') {
        final wanted = q['status']?.split(',');
        final rows = [for (final o in orders.cast<J>()) _row(o)].where((o) => wanted == null || wanted.contains(o['status'])).toList();
        return (200, _page({'success': true}, 'orders', rows, q));
      }
      if (path == '/warehouse/orders/pipeline') {
        final pipeline = _copy(_fx[path]), all = [for (final o in orders.cast<J>()) _row(o)];
        J sum(Iterable<J> rows) => {'count': rows.length, 'amountSyp': rows.fold(0, (s, o) => s + _int(o['finalPrice']))};
        final p = pipeline['pipeline'] as J, now = [for (final o in all) if (o['status'] == 'delivered' && _at.containsKey(o['id'])) o];
        p.addAll({'asOf': _now(), 'pending': sum(all.where((o) => o['status'] == 'pending')), 'accepted': sum(all.where((o) => o['status'] == 'confirmed')), 'onTheWay': sum(all.where((o) => o['status'] == 'out_for_delivery')), 'deliveredToday': {'count': _int(p['deliveredToday']['count']) + now.length, 'amountSyp': _int(p['deliveredToday']['amountSyp']) + _int(sum(now)['amountSyp'])}});
        return (200, pipeline);
      }
      if ((m = _match('/warehouse/orders/([0-9a-f]{24})', path)) != null) return (200, _detail('${m!['1']}'));
      if (path == '/warehouse/products/search') {
        final search = q['search'] ?? q['q'] ?? '';
        return (200, _page({'success': true}, 'products', _rows(path, 'products').where((p) => (search.isEmpty || _finds(p, search)) && (q['available'] != 'true' || p['isAvailable'] == true)).toList(), q));
      }
      if (path == '/warehouse/returns') return (200, _page({'success': true}, 'returns', _rows(path, 'returns').where((r) => q['status'] == null || r['status'] == q['status']).toList(), q));
      if (path == '/warehouse/reps/visits') return (200, _page({'success': true}, 'visits', _rows(path, 'visits').where((v) => q['repId'] == null || v['rep']?['id'] == q['repId']).toList(), q));
      if (path == '/warehouse/balances') {
        final search = q['search'] ?? '';
        final rows = _rows(path, 'pharmacies').where((p) => _plain('${p['nameAr']} ${p['nameEn']} ${p['phone']}').contains(_plain(search))).toList()..sort((a, b) => _int(b['balanceSyp']) - _int(a['balanceSyp']));
        return (200, {'success': true, 'pharmacies': q['after'] == null ? rows : [], 'pagination': {'hasMore': false, 'nextCursor': null}});
      }
      if (path == '/warehouse/delivery/pharmacies') {
        return (200, {'success': true, 'pharmacies': [for (final p in _rows('/warehouse/balances', 'pharmacies')) if (_plain('${p['nameAr']} ${p['nameEn']}').contains(_plain(q['q'] ?? ''))) {'id': p['pharmacyId'], 'nameAr': p['nameAr'], 'nameEn': p['nameEn']}]});
      }
      return null;
    }
    if ((m = _match('/warehouse/orders/([0-9a-f]{24})/payment-terms', path)) != null) {
      final id = '${m!['1']}', tree = _data['orders'][id] as J, decision = '${body['decision']}';
      _at[id] = (decision, '${tree['start']}');
      return (200, tree[decision]['decide']);
    }
    if ((m = _match('/warehouse/orders/([0-9a-f]{24})/advance-status', path)) != null) {
      final id = '${m!['1']}', tree = _data['orders'][id] as J;
      if (_at[id] == null && tree[''] == null) throw _Refused(409, 'PAYMENT_TERMS_PENDING', 'Answer the credit request first.');
      final (branch, status) = _at[id] ?? ('', '${tree['start']}');
      final next = const {'pending': 'confirmed', 'confirmed': 'out_for_delivery', 'out_for_delivery': 'delivered'}[status];
      if (next == null) throw _Refused(409, 'INVALID_STATUS_TRANSITION', 'Already delivered.');
      _at[id] = (branch, next);
      if (next == 'delivered') {
        final order = _detail(id)['order'] as J;
        _money('${order['pharmacy']['id']}', 'charge', _int(order['finalPrice']), {'orderNumber': order['orderNumber'], 'orderId': id, 'invoiceNumber': 500 + _int(order['orderNumber'])});
      }
      return (200, _step(id)!['resp']);
    }
    if ((m = _match('/warehouse/orders/([0-9a-f]{24})/items', path)) != null) return (200, _edit('${m!['1']}', body));
    if (path == '/warehouse/payments') {
      final account = _rows('/warehouse/balances', 'pharmacies').firstWhere((p) => p['pharmacyId'] == body['pharmacyId']), amount = _int(body['amount']);
      final receipts = _fx['/warehouse/payments/receipts']['receipts'] as J, number = 100 + _random.nextInt(900), id = _id();
      _money('${body['pharmacyId']}', 'payment', amount, {'paymentNumber': number, 'method': body['method'], 'paymentId': id});
      for (final k in ['receivedSyp', 'netSyp']) {
        receipts[k] = _int(receipts[k]) + amount;
      }
      receipts['receivedCount'] = _int(receipts['receivedCount']) + 1;
      receipts['byMethod']['${body['method']}'] = _int(receipts['byMethod']['${body['method']}']) + amount;
      final payment = <String, dynamic>{'id': id, 'paymentNumber': number, 'pharmacyId': body['pharmacyId'], 'warehouseId': settings['id'], 'amount': amount, 'currency': 'SYP', 'amountSyp': amount, 'amountUsd': (amount / 1.25).round() / 100, 'exchangeRate': 125, 'method': body['method'], 'reference': body['reference'], 'paidAt': _now(), 'note': body['note'], 'kind': 'settlement', 'status': 'posted', 'reversesPaymentId': null, 'reversedByPaymentId': null, 'reversalReason': null, 'createdAt': _now()};
      (receipts['payments'] as List).insert(0, {...payment, 'pharmacy': {'nameAr': account['nameAr'], 'nameEn': account['nameEn']}, 'recordedBy': {'name': _fx['/auth/me']['user']['name'], 'role': 'owner'}});
      return (201, {'success': true, 'message': 'Payment recorded.', 'payment': payment});
    }
    if ((m = _match('/warehouse/returns/([0-9a-f]{24})/(approve|reject)', path)) != null) {
      final id = '${m!['1']}', done = _data['returns'][id]?[m['2']] as J?;
      if (done == null) throw _Refused(409, 'RETURN_ALREADY_RESOLVED', 'Already answered.');
      final row = _rows('/warehouse/returns', 'returns').firstWhere((r) => r['id'] == id), result = done['resp']['return'] as J;
      if (body['rejectionNote'] != null) result['rejectionNote'] = done['detail']['return']['rejectionNote'] = body['rejectionNote'];
      row.addAll({for (final k in ['status', 'rejectionNote', 'creditSyp', 'creditUsd', 'resolvedAt']) k: result[k]});
      _fx['/warehouse/returns/$id'] = done['detail'];
      if (m['2'] == 'approve') {
        final pharmacy = _rows('/warehouse/balances', 'pharmacies').where((p) => p['nameAr'] == row['pharmacyNameAr']).firstOrNull;
        if (pharmacy != null) _money('${pharmacy['pharmacyId']}', 'return_credit', _int(result['creditSyp']), {'orderNumber': row['orderNumber']});
      }
      return (200, done['resp']);
    }
    if (path == '/warehouse/settings/credit') {
      settings.addAll({'allowsCredit': body['allowsCredit'], 'creditMaxInstallments': body['maxInstallments'] ?? settings['creditMaxInstallments']});
      return (200, {'success': true, 'settings': settings});
    }
    if (path == '/warehouse/settings/loyalty') {
      settings['loyalty'] = {'mode': body['mode'], 'revision': _int(settings['loyalty']?['revision']) + 1, 'enabled': body['enabled'], 'tiers': body['tiers']};
      return (200, {'success': true, 'settings': settings});
    }
    if (path == '/warehouse/delivery') {
      _fx[path]['settings'] = {...body, 'revision': _int(body['revision']) + 1};
      return (200, _fx[path]);
    }
    if (path == '/warehouse/insights/settings') {
      final next = {...body, 'revision': _int(body['revision']) + 1};
      for (final e in _fx.entries.where((e) => e.key.startsWith('/warehouse/insights/'))) {
        if ((e.value as J).containsKey('settings')) e.value['settings'] = next;
      }
      return (200, {'success': true, 'settings': next});
    }
    if (path == '/warehouse/reps') {
      final rep = <String, dynamic>{'id': _id(), 'name': body['name'], 'phone': body['phone'], 'isActive': true, 'commissionRate': body['commissionRate'], 'warehouseShareToRep': body['warehouseShareToRep'] ?? false, 'createdAt': _now(), 'pharmacyCount': 0, 'visits30d': 0, 'unverifiedVisits30d': 0, 'lastVisitAt': null, 'monthOrdersCount': 0, 'monthOrdersTotal': 0, 'monthCommission': {'repAmount': 0, 'feniqAmount': 0, 'pharmacyAmount': 0, 'savingAmount': 0}};
      _rows(path, 'reps').add(rep);
      _fx['/warehouse/reps/${rep['id']}/pharmacies'] = {'success': true, 'pharmacies': []};
      return (201, {'success': true, 'message': 'Rep created.', 'rep': rep});
    }
    if ((m = _match('/warehouse/reps/([0-9a-f]{24})(/reset-password)?', path)) != null) {
      final rep = _rows('/warehouse/reps', 'reps').firstWhere((r) => r['id'] == m!['1']);
      if (m!['2'] == null) rep.addAll({for (final e in body.entries) if (rep.containsKey(e.key)) e.key: e.value});
      return (200, {'success': true, 'rep': rep});
    }
    return null;
  }

  void _money(String pharmacyId, String kind, int amount, J reference) {
    final account = _rows('/warehouse/balances', 'pharmacies').where((p) => p['pharmacyId'] == pharmacyId).firstOrNull;
    if (account == null || amount <= 0) return;
    _charge(account, kind == 'charge' ? amount : -amount);
    final total = kind == 'charge' ? 'purchasesSyp' : 'paidSyp';
    account[total] = _int(account[total]) + amount;
    if (kind == 'payment') account['lastPaymentAt'] = _now();
    final statement = _fx['/warehouse/balances/$pharmacyId']?['statement'] as J?;
    if (statement != null) _entry(statement, kind, amount, reference);
    for (final e in _fx.entries.where((e) => e.key.startsWith('/warehouse/balances/summary'))) {
      final now = e.value['summary']['current'] as J;
      final (sum, count) = switch (kind) { 'charge' => ('salesSyp', 'invoiceCount'), 'payment' => ('collectionsSyp', 'paymentCount'), _ => ('returnsSyp', '') };
      now[sum] = _int(now[sum]) + amount;
      if (count.isNotEmpty) now[count] = _int(now[count]) + 1;
    }
  }

  /// The change is applied to every step the order can still reach.
  J _edit(String id, J body) {
    final tree = _data['orders'][id] as J;
    void apply(J? detail, J? row) {
      if (detail == null) return;
      final order = detail['order'] as J, items = (order['items'] as List).cast<J>(), before = items.fold(0, (s, i) => s + _int(i['lineTotal']));
      items.removeWhere((i) => ((body['removeItems'] as List?) ?? []).any((r) => r == i['id'] || (r is Map && r['orderItemId'] == i['id'])));
      for (final change in (body['updateItems'] as List? ?? [])) {
        for (final i in items.where((i) => i['id'] == change['orderItemId'])) {
          i.addAll({'quantity': change['quantity'], 'lineTotal': _int(i['discountPrice']) * _int(change['quantity'])});
        }
      }
      for (final add in (body['addItems'] as List? ?? [])) {
        final p = _rows('/warehouse/products/search', 'products').firstWhere((x) => x['id'] == add['productId']), unit = (_num(p['priceUsd']) * 125).round();
        items.add({'id': _id(), 'productId': p['id'], 'productNameAr': p['nameAr'], 'productNameEn': p['nameEn'], 'manufacturerAr': p['manufacturerAr'], 'manufacturerEn': p['manufacturerEn'], 'quantity': add['quantity'], 'unitPrice': unit, 'discountPrice': unit, 'packageGroupId': null, 'freeQuantity': 0, 'bonusApplied': null, 'gift': null, 'lineTotal': unit * _int(add['quantity']), 'savingsUsd': 0});
      }
      final delta = items.fold(0, (s, i) => s + _int(i['lineTotal'])) - before;
      order['items'] = items;
      for (final k in ['totalPrice', 'finalPrice', 'warehouseNetSyp']) {
        if (order[k] != null) order[k] = _int(order[k]) + delta;
      }
      final terms = order['paymentTerms'], parts = terms?['parts'] as List? ?? [];
      for (final (i, a) in splitAmount(_int(order['finalPrice']), parts.length).indexed) {
        (parts[i] as J).addAll({'amountSyp': a, 'remainingSyp': a});
      }
      row?.addAll({'finalPrice': order['finalPrice'], 'paymentTerms': terms});
    }

    final row = (_fx['/warehouse/orders']['orders'] as List).cast<J>().firstWhere((o) => o['id'] == id);
    apply(_fx['/warehouse/orders/$id'] as J, row);
    for (final branch in tree.values.whereType<J>()) {
      for (final step in branch.values.whereType<J>().where((s) => s['detail'] != null)) {
        apply(step['detail'] as J, step['row'] as J?);
      }
    }
    return {..._detail(id), 'message': 'Order items updated.'};
  }
}
