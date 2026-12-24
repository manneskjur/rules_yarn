#!/usr/bin/env bash
# yarn.install building packages from their tarballs at build time, those with
# entries that Yarn leaves out or places in its own way among them.
#
# Usage: install_tarballs_test.sh <rlocation of the Bazel binary> <of Node.js>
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

echo "# building packages from their tarballs"

# How the install recorded each package: "tarball", "archive", or nothing.
source_of() { "$node" -e '
const layout = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const p = layout.packages.find((x) => x.path.startsWith(`node_modules/.store/${process.argv[2]}-npm-`));
console.log(p ? (p.tarball ? "tarball" : "archive") : "");' "$output_base/external/$npm_repo/layout.json" "$1"; }
installed_files() { (cd "$(store "$1-npm")" && find . | LC_ALL=C sort | grep -vx . | paste -sd' ' -); }

build
plain=$?
cp "$work/build.log" "$work/first.log"
[ "$plain" = 0 ] && [ "$(source_of left)" = tarball ] && [ "$(source_of right)" = tarball ] && [ "$(source_of @fx-scoped)" = tarball ]
record $? "Package built from its tarball: plain packages are unpacked at build time, and the install keeps no archive of them"
grep -qE 'yarn\.install\(name = "npm"\) downloaded 0 of [0-9]+ packages, and took [0-9.]+ s: stand-ins [0-9.]+ s \([0-9]+ packages\), configuration [0-9.]+ s, Yarn.s install [0-9.]+ s.*, each package.s files [0-9.]+ s \([0-9]+ packages, 3 archived\), ' "$work/first.log" \
  && [ ! -e "$output_base/external/$npm_repo/took.json" ]
timed=$?; [ "$timed" = 0 ] || grep -F 'yarn.install(' "$work/first.log"
record "$timed" "What the install downloaded and how long it took: the log says both, the time by phase, and no file of the install repository does"

shapes='"shape-dirmode": "1.0.0", "shape-mode0": "1.0.0", "shape-hardlink": "1.0.0", "shape-contiguous": "1.0.0", "shape-absolute": "1.0.0", "shape-dotslash": "1.0.0", "shape-dotdot": "1.0.0", "shape-fifo": "1.0.0"'
project "\"left\": \"1.0.0\", \"@fx/scoped\": \"1.0.0\", \"tool\": \"1.0.0\", \"right\": \"2.0.0\", $shapes"
lock && pin || fail_with "$last_log" "locking and pinning the tarball shapes failed"
build
shaped=$?
expected="shape-absolute tarball ./index.js ./package.json
shape-contiguous tarball ./index.js ./package.json
shape-dirmode tarball ./index.js ./lib ./lib/x.js ./package.json
shape-dotdot tarball ./index.js ./package.json
shape-dotslash tarball ./index.js ./package.json
shape-fifo tarball ./index.js ./package.json
shape-hardlink tarball ./index.js ./package.json
shape-mode0 tarball ./index.js ./package.json ./secret.js"
for shape in absolute contiguous dirmode dotdot dotslash fifo hardlink mode0; do
  echo "shape-$shape $(source_of "shape-$shape") $(installed_files "shape-$shape")"
done >"$work/shapes.log"
[ "$shaped" = 0 ] && diff <(echo "$expected") "$work/shapes.log" >>"$work/build.log" 2>&1 \
  && [ "$(cat "$(store shape-dirmode-npm)/lib/x.js")" = "module.exports = 'x';" ] \
  && [ "$(cat "$(store shape-mode0-npm)/secret.js")" = "module.exports = 's';" ]
record $? "Tarballs with entries Yarn leaves out or places in its own way: each package is Yarn's tree of it"

# Yarn's own link step fails on such a package where the file system folds case,
# with EEXIST; here it is the same everywhere.
project '"left": "1.0.0", "shape-case": "1.0.0"'
lock && pin || fail_with "$last_log" "locking and pinning the package with names that differ by case failed"
! build && log_has 'shape-case@npm:1.0.0: ' && log_has 'README and readme differ only by case or Unicode normalisation' && log_has '`yarn patch`' \
  && b build @npm//:node_modules/left >"$work/build.log" 2>&1
record $? "Two names that differ only by case: building that package fails on every file system, naming both and the way out, and the others build"

# A patched package is made by the install itself, which reads the same from
# Yarn's zip of it.
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//:.yarnrc.yml\",\n    patches = [\"//:shape.patch\"],')"
printf '\nexports_files(["shape.patch"])\n' >>"$ws/BUILD.bazel"
patched() { # <package> <patch>
  printf '%s' "$2" >"$ws/shape.patch"
  project "\"left\": \"1.0.0\", \"$1\": \"patch:$1@npm%3A1.0.0#~/shape.patch\""
  lock && pin || fail_with "$last_log" "locking and pinning the patched $1 failed"
  build
}
# A patch of a package's index.js, which holds `<name>`.
change() { printf -- "--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-module.exports = '%s';\n+module.exports = 'patched';\n" "$1"; }
! patched shape-case "$(change case)"$'\n' && grep -qE 'shape-case.*README and .*readme differ only by case' "$work/build.log"
record $? "A patch that leaves both names: the install fails, naming them"
patched shape-case $'diff --git a/readme b/readme\ndeleted file mode 100644\n--- a/readme\n+++ /dev/null\n@@ -1 +0,0 @@\n-lower\n' \
  && [ "$(cat "$(store shape-case-patch)/README")" = upper ] && [ "$(ls "$(store shape-case-patch)" | tr '\n' ' ')" = "README index.js package.json " ]
record $? "A patch that deletes one of them: the package is built"
! patched linky "$(change linky)"$'\n' && log_has 'linky@patch:' && log_has 'alias.js is a link'
record $? "A patched package with a link: the install fails, naming it"

consumer_finish
