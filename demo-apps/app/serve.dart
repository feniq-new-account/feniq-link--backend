// Runs a demo app's server on its own, to look at it in a browser:
// dart -DDEMO_ROLE=pharmacy -DDEMO_PORT=47111 demo-apps/app/serve.dart <app folder>
import 'dart:io';
import 'demo_server.dart';

Future<void> main(List<String> args) => DemoServer.start((path) => File('${args.first}/$path').readAsBytes());
