#!/usr/bin/env bash
# One demo app's project: a copy of phoenix/ with the server and its data inside.
# usage: DEMO_OUT=... prepare.sh pharmacy|rep|manager
set -euo pipefail
role=$1; here=$(cd "$(dirname "$0")" && pwd); dest=${DEMO_APP_DIR:-$DEMO_OUT/app}
case $role in pharmacy) name="Feniq Pharmacy" ;; rep) name="Feniq Rep" ;; manager) name="Feniq Manager" ;; *) exit 2 ;; esac
mkdir -p "$dest"; rm -rf "$dest/lib" "$dest/assets/demo"
(cd "$here/../phoenix" && tar cf - --exclude=./build --exclude=./.dart_tool --exclude=./test --exclude=./linux/flutter/ephemeral --exclude=./windows/flutter/ephemeral --exclude=./macos/Flutter/ephemeral .) | tar xf - -C "$dest"
mkdir -p "$dest/lib/demo" "$dest/assets/demo"
cp "$here/app/demo_server.dart" "$dest/lib/demo/"; cp "$here/app/main_demo.dart" "$dest/lib/"
cp "$DEMO_OUT/$role.json" "$dest/assets/demo/"
grep -oE '\{MEDIA\}/[^"]+' "$DEMO_OUT/$role.json" | sort -u | sed 's/{MEDIA}//' | while read -r f; do mkdir -p "$dest/assets/demo/media$(dirname "$f")"; cp "$DEMO_OUT/media$f" "$dest/assets/demo/media$f"; done
if [ "$role" = manager ] && [ -f "$DEMO_OUT/panel.html" ]; then mkdir -p "$dest/assets/demo/media"; cp "$DEMO_OUT/panel.html" "$dest/assets/demo/media/"; fi
dirs=$(cd "$dest" && find assets/demo -type d | while read -r d; do [ -n "$(find "$d" -maxdepth 1 -type f)" ] && echo "    - $d/"; done; true)
python3 - "$dest" "$name" "$role" "$dirs" <<'P'
import re, sys
dest, name, role, dirs = sys.argv[1:]
def edit(path, *pairs):
    s = open(f'{dest}/{path}', encoding='utf8').read()
    for a, b in pairs:
        assert a in s, (path, a)
        s = s.replace(a, b, 1)
    open(f'{dest}/{path}', 'w', encoding='utf8').write(s)
edit('pubspec.yaml', ('    - assets/images/\n', '    - assets/images/\n' + dirs + '\n'))
edit('android/app/src/main/AndroidManifest.xml', ('android:label="Feniq"', f'android:label="{name}"'))
edit('android/app/build.gradle.kts', ('"com.feniq.link"', f'"com.feniq.demo.{role}"'))
P
