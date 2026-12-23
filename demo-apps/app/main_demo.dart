import 'package:feniq/demo/demo_server.dart';
import 'package:feniq/main.dart' as feniq;
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await DemoServer.start((path) async {
    final data = await rootBundle.load(path);
    return data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
  });
  await feniq.main();
}
