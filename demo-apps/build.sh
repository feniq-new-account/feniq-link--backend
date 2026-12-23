#!/usr/bin/env bash
# Builds the demo APKs into $DEMO_OUT/apk. usage: DEMO_OUT=... build.sh [pharmacy rep manager]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); export DEMO_APP_DIR=$DEMO_OUT/app
[ $# -gt 0 ] || set -- pharmacy rep manager
export GRADLE_USER_HOME=${GRADLE_USER_HOME:-$DEMO_OUT/gradle}
mkdir -p "$DEMO_OUT/apk" "$GRADLE_USER_HOME/init.d"; cp "$here/maven-mirror.init.gradle" "$GRADLE_USER_HOME/init.d/"
# Without this the Gradle daemon can miss that prepare.sh swapped the app, and hand back the previous APK.
grep -qs vfs.watch "$GRADLE_USER_HOME/gradle.properties" || echo 'org.gradle.vfs.watch=false' >> "$GRADLE_USER_HOME/gradle.properties"
for role in "$@"; do
  case $role in pharmacy) name=Feniq-Pharmacy port=47111 ;; rep) name=Feniq-Rep port=47112 ;; manager) name=Feniq-Manager port=47113 ;; esac
  "$here/prepare.sh" "$role"; apk=$DEMO_APP_DIR/build/app/outputs/flutter-apk/app-release.apk; rm -f "$apk"
  (cd "$DEMO_APP_DIR" && flutter build apk --release --target-platform android-arm,android-arm64 -t lib/main_demo.dart \
    --dart-define=DEMO_ROLE=$role --dart-define=DEMO_PORT=$port \
    --dart-define=API_BASE_URL=http://127.0.0.1:$port/api --dart-define=PANEL_URL=http://127.0.0.1:$port/media/panel.html)
  unzip -l "$apk" "assets/flutter_assets/assets/demo/$role.json" > /dev/null || { echo "!! $name holds another app's data"; exit 1; }
  cp "$apk" "$DEMO_OUT/apk/$name.apk"
  echo "== $name $(du -h "$DEMO_OUT/apk/$name.apk" | cut -f1)"
done
