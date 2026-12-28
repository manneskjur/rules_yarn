#!/usr/bin/env bash
# What yarn.install refuses, and how it says so: whatever is refused, by every
# label of the install, briefly, and by nothing else; a changed integrity or
# checksum, configuration Yarn cannot read, a lockfile out of date, a link
# inside a package, a lockfile that lost a package extension's entry, and a
# changed checksum on a patched entry.
#
# Usage: install_refusals_test.sh <rlocation of the Bazel binary> <of Node.js>
#          <of install_consumer/MODULE.bazel>

# --- begin runfiles.bash initialization v3 ---
# Copy-pasted from the Bazel Bash runfiles library v3.
set -uo pipefail; set +e; f=bazel_tools/tools/bash/runfiles/runfiles.bash
# shellcheck disable=SC1090
source "${RUNFILES_DIR:-/dev/null}/$f" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "${RUNFILES_MANIFEST_FILE:-/dev/null}" | cut -f2- -d' ')" 2>/dev/null || \
  source "$0.runfiles/$f" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "$0.runfiles_manifest" | cut -f2- -d' ')" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "$0.exe.runfiles_manifest" | cut -f2- -d' ')" 2>/dev/null || \
  { echo>&2 "ERROR: cannot find $f"; exit 1; }; f=; set -e
# --- end runfiles.bash initialization v3 ---

# shellcheck disable=SC1090
source "$(rlocation _main/tests/integration/consumer.sh)" || { echo >&2 "cannot find consumer.sh"; exit 2; }
consumer_setup "$@"

project '"left": "1.0.0", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0"'
lock && pin || fail_with "$last_log" "locking and pinning the project failed"

# The message of the last failed fetch, and that it is short, in the last build.
said() { awk '/^Error in fail: /{p=1} /^(DEBUG|ERROR|INFO|WARNING): /{if (p) exit} p' "$work/build.log"; }
brief() {
  local lines longest
  lines=$(said | wc -l) longest=$(said | awk '{ if (length($0) > n) n = length($0) } END { print n + 0 }')
  [ "$lines" -ge 1 ] && [ "$lines" -le 5 ] && [ "$longest" -le 600 ] || { echo "$lines lines, the longest of $longest:"; said; return 1; }
}
# Whether the install's full refusal was printed once.
full_once() { [ "$(grep -c '^DEBUG: .*yarn\.install(name = "npm") cannot install the project:$' "$work/build.log")" = 1 ]; }

echo "# a refused install"

# One target that needs the install, and one that does not.
mkdir -p "$ws/needs" "$ws/free" || die "creating the packages failed"
printf '[filegroup(\n    name = name,\n    srcs = ["@npm//:node_modules/left"],\n) for name in ["needs", "too"]]\n' >"$ws/needs/BUILD.bazel"
printf 'genrule(\n    name = "free",\n    outs = ["free.txt"],\n    cmd = "echo free > $@",\n)\n' >"$ws/free/BUILD.bazel"
cp "$ws/pins.json" "$work/pins.good"
# left at another version, @fx/scoped and right not pinned, gone and lost pinned alone.
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s), k = p.packages; k['left@npm:0.9.0'] = k['gone@npm:1.0.0'] = k['lost@npm:1.0.0'] = k['left@npm:1.0.0']; delete k['left@npm:1.0.0']; delete k['@fx/scoped@npm:1.0.0']; delete k['right@npm:2.0.0']; return JSON.stringify(p); }"
stale='yarn.install(name = "npm") cannot install the project: pins.json does not match yarn.lock. Run `bazel run @npm_pin//:pin`. 5 packages differ: @fx/scoped (locked 1.0.0, not pinned), gone (pinned 1.0.0, not in yarn.lock), left (locked 1.0.0, pinned 0.9.0) and 2 more'
! b build @npm//:node_modules/left >"$work/build.log" 2>&1 && ! log_has "no such target" && said | grep -qxF "Error in fail: $stale" && brief && full_once \
  && [ "$(said | grep -c 'bazel run @npm_pin//:pin')" = 1 ] && log_has "right (locked 2.0.0, not pinned)"
record $? "Stale pins, by a dependency's target: the cause, the command and three packages in one line, and all of them once"
! b build -k //needs:all //free >"$work/build.log" 2>&1 && ! log_has "no such target" && brief && full_once && [ "$(grep -cF "$stale" "$work/build.log")" -ge 3 ] \
  && [ "$(cat "$bazel_bin/free/free.txt")" = free ]
record $? "Stale pins, by two targets that need the install: the same, each time in one line, and all of them once; a target that does not need it is built"
b query //... >"$work/query.log" 2>"$work/build.log" && grep -qx //needs:needs "$work/query.log" \
  && b query 'deps(//free)' >"$work/query.log" 2>"$work/build.log" && grep -qx //free:free "$work/query.log" \
  && b build --nobuild @npm_pin//:pin >"$work/build.log" 2>&1
record $? "Stale pins: bazel query answers for the project's packages and the target that does not need the install, and the pin target is analysed"
pin && "$node" -e 'const [a, b] = process.argv.slice(1).map((f) => JSON.stringify(JSON.parse(require("fs").readFileSync(f, "utf8")))); process.exit(a === b ? 0 : 1)' "$ws/pins.json" "$work/pins.good" && b build //needs >"$work/build.log" 2>&1
record $? "Stale pins: the command the message gives mends them"
rm -r "$ws/needs" "$ws/free"

echo "# refusals"

cp "$ws/pins.json" "$work/pins.good"
# A digest no content has, so that the repository cache cannot answer for it
# and Bazel has to download the tarball and check it.
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.packages['left@npm:1.0.0'].integrity = 'sha512-' + Buffer.alloc(64, 7).toString('base64'); return JSON.stringify(p); }"
! build && log_has "left-1.0.0.tgz" && log_has "Checksum"
record $? "Integrity mismatch: fetching fails and names the package"
cp "$work/pins.good" "$ws/pins.json"

cp "$ws/yarn.lock" "$work/lock.good"
edit "$ws/yarn.lock" "(s) => s.replace(/(\"left@npm:1.0.0\":[\\s\\S]*?checksum: 10c0\\/)(.)/, (m, a, c) => a + (c === '0' ? '1' : '0'))"
! build && log_has "left@npm:1.0.0: the package does not match yarn.lock"
record $? "Checksum mismatch: the build fails and names the package"
cp "$work/lock.good" "$ws/yarn.lock"

# A whole-document marker whose value Yarn cannot read: Yarn fails on the
# file, so the install refuses it rather than installing without its settings.
printf 'onConflict: reset\nvalue:\n' >"$ws/.yarnrc.yml"
touch_pins
! build && log_has "Yarn does not accept the settings this install carries from .yarnrc.yml"
record $? "Configuration Yarn cannot read: fetching fails, saying Yarn does not accept it"
! build && said | grep -qE "^Error in fail: yarn\.install\(name = \"npm\"\) cannot install the project: Yarn does not accept the settings this install carries from \.yarnrc\.yml: [^ ]" && brief && full_once
record $? "Yarn's own refusal: one line with Yarn's reason, and its whole output once"
! b build @npm//:node_modules/left >"$work/build.log" 2>&1 && ! log_has "no such target" && log_has "Yarn does not accept the settings this install carries from .yarnrc.yml"
record $? "A dependency's target of a refused install: the build says why, and not that there is no such target"
yarnrc
touch_pins

project '"left": "1.0.0", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0", "linky": "1.0.0"'
! build && log_has "lockfile would have to be modified"
record $? "Lockfile out of date: fetching fails, saying the lockfile would have to change"

lock && pin || fail_with "$last_log" "locking and pinning the project with linky failed"
! build && log_has "linky@npm:1.0.0: alias.js is a link"
record $? "Link inside a package: the build fails and names the package and the link"
project '"left": "1.0.0", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0"'
lock && pin && build || fail_with "$last_log" "restoring the project failed"

yarnrc 'taskPoolConcurrency: "${YARN_TASKS:-2}"
'
build && log_has 'yarn.install(name = "npm"): .yarnrc.yml sets taskPoolConcurrency from an environment variable, which the install does not have, so Yarn runs with its default'
record $? "A limit on Yarn's work set from an environment variable: the install runs, saying the limit is left out and why"
yarnrc

# Why packageExtensions is carried: the dependency an extension adds is
# recorded as a lockfile entry but not as a dependency of the extended
# package, and the immutable install refuses to lose the entry.
yarnrc 'packageExtensions:
  "left@*":
    dependencies:
      right: "1.0.0"
'
lock && pin || fail_with "$last_log" "locking and pinning with a package extension failed"
"$node" -e '
const lock = require("fs").readFileSync(process.argv[1], "utf8");
const left = /\n"left@npm:1\.0\.0":\n([\s\S]*?)\n\n/.exec(lock + "\n\n")[1];
const ok = lock.includes("\n\"right@npm:1.0.0\":") && !/right/.test(left);
if (!ok) console.error("yarn.lock does not record right@npm:1.0.0 as an entry apart from left");
process.exit(ok ? 0 : 1);' "$ws/yarn.lock" >"$work/build.err" 2>&1
recorded=$?
build
extended=$?
yarnrc
touch_pins
! build && log_has "YN0028"
dropped=$?
[ "$recorded" = 0 ] && [ "$extended" = 0 ] && [ "$dropped" = 0 ]
record $? "packageExtensions: the added dependency is an entry, not a dependency of left; installed with them, and without them the immutable install fails with YN0028"
lock && pin || fail_with "$last_log" "locking and pinning without the extension failed"

# A changed checksum on a patched entry is refused as one on a plain entry is.
mkdir -p "$ws/patches"
printf -- '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-module.exports = %s;\n+module.exports = %s;\n' "'left'" "'patched'" >"$ws/patches/left.patch"
project '"left": "patch:left@npm%3A1.0.0#~/patches/left.patch", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0", "cyc-a": "1.0.0"'
lock && pin && build && [ "$(cat "$(built)/left/index.js")" = "module.exports = 'patched';" ]
patched=$?
edit "$ws/yarn.lock" "(s) => s.replace(/(\"left@patch:[^\\n]*\":[\\s\\S]*?checksum: 10c0\\/)(.)/, (m, a, c) => a + (c === '0' ? '1' : '0'))"
! build && said | grep -q '^Error in fail: .* cannot install the project: Yarn could not lay out the project: YN0018: left@patch:' && brief && full_once
refused=$?
[ "$patched" = 0 ] && [ "$refused" = 0 ]
record $? "Checksum mismatch on a patched entry: the patch applies, and a changed checksum for it is refused with YN0018"
project '"left": "1.0.0", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0", "cyc-a": "1.0.0"'
lock && pin || fail_with "$last_log" "locking and pinning without the patch failed"

consumer_finish
