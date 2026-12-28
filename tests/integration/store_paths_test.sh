#!/usr/bin/env bash
# Where an install keeps each package: at a path that ends in
# `node_modules/<name>`, from which a tool that patches packages as they load
# reads the name, but for one that depends on another by its own name; and
# that what each package finds from there is what Yarn gives it. Each case is a
# scenario of the yarn-dependencies spec's "Package names in store paths".
#
# Usage: store_paths_test.sh <rlocation of the Bazel binary> <of Node.js>
#          <of install_consumer/MODULE.bazel>
#          <of the tarballs of debug, module-details-from-path, ms and require-in-the-middle>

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
tarballs=("${@:4}")
registry_packages() {
  local tarball
  for tarball in "${tarballs[@]}"; do
    cp "$(rlocation "$tarball")" "$1/" || die "cannot find the tarball $tarball"
  done
  cat >"$1/packages.json" <<'JSON' || die "giving the registry the published packages failed"
[
  {"name": "debug", "version": "4.4.3", "file": "debug.tgz", "dependencies": {"ms": "^2.1.3"}},
  {"name": "module-details-from-path", "version": "1.0.4", "file": "module-details-from-path.tgz"},
  {"name": "ms", "version": "2.1.3", "file": "ms.tgz"},
  {"name": "require-in-the-middle", "version": "8.0.1", "file": "require-in-the-middle.tgz", "dependencies": {"debug": "^4.3.5", "module-details-from-path": "^1.0.3"}}
]
JSON
}
consumer_setup "$@"

project '"require-in-the-middle": "8.0.1", "inner": "1.0.0", "@fx/inner": "1.0.0", "self-exports": "1.0.0", "self-named": "1.0.0", "undeclaring": "1.0.0", "own-older": "2.0.0", "own-alias": "1.0.0", "pb-one": "1.0.0", "pb-two": "1.0.0", "cyc-a": "patch:cyc-a@npm%3A1.0.0#~/cyc-a.patch"'
edit "$ws/package.json" "(s) => JSON.stringify({...JSON.parse(s), scripts: Object.fromEntries(['hook', 'own', 'older', 'given', 'undeclared', 'undeclared-by-package'].map((n) => [n, 'node ' + n + '.js']))}, null, 2) + '\\n'"
printf -- '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-exports.name = %s; exports.other = () => require(%s).name;\n+exports.name = %s; exports.other = () => require(%s).name;\n' "'a'" "'cyc-b'" "'patched'" "'cyc-b'" >"$ws/cyc-a.patch"
# As OpenTelemetry's instrumentation does: a hook on a package by its name,
# which patches a file inside it.
cat >"$ws/hook.js" <<'JS'
const {Hook} = require("require-in-the-middle");
new Hook(["inner", "@fx/inner"], {internals: true}, (exports, name) => {
  console.log(`hooked ${name.replaceAll("\\", "/")}`);
  if (name.endsWith("internal.js")) exports.value = "patched";
  return exports;
});
// And one for every package, which filters by name itself.
const seen = [];
new Hook(null, {internals: true}, (exports, name) => { seen.push(name.replaceAll("\\", "/")); return exports; });
console.log(`inner is ${require("inner")}, @fx/inner is ${require("@fx/inner")}`);
console.log(`of every package: ${seen.sort().join(" ")}`);
JS
cat >"$ws/own.js" <<'JS'
console.log(require("self-exports"));
console.log(require("self-named"));
JS
cat >"$ws/older.js" <<'JS'
console.log(require("own-older"));
console.log(require("own-older/lib/file.js"));
console.log(require("own-alias"));
console.log(require("own-alias/lib/file.js"));
JS
cat >"$ws/given.js" <<'JS'
console.log(require("pb-one"));
console.log(require("pb-two"));
console.log(`${require("cyc-a").name} ${require("cyc-a").other()}`);
JS
# Both ask for a package others depend on, so that it is in the store.
echo 'require("right");' >"$ws/undeclared.js"
echo 'require("undeclaring");' >"$ws/undeclared-by-package.js"
cat >>"$ws/BUILD.bazel" <<'BUILD'

load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run_test")

exports_files(["cyc-a.patch"])

filegroup(
    name = "sources",
    srcs = ["package.json"] + glob(["*.js"]),
    visibility = ["//visibility:public"],
)

[yarn_run_test(
    name = script + "_test",
    script = script,
    workspace = "@npm//:workspace",
) for script in ["hook", "own", "older", "given", "undeclared", "undeclared-by-package"]]
BUILD
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//:.yarnrc.yml\",\n    sources = \"//:sources\",')"
grep -qF 'sources = "//:sources",' "$ws/MODULE.bazel" || die "giving the install its sources failed"
{ lock && pin && build; } || fail_with "$last_log" "the first install failed"
testlogs=$(b info bazel-testlogs 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find Bazel's bazel-testlogs"

# says <script> <line>...: the script's test passes, and its log has each line.
says() {
  local script=$1 log line
  shift
  b test "//:${script}_test" >"$work/build.log" 2>&1 || return 1
  log=$(cat "$testlogs/${script}_test/test.log")
  for line in "$@"; do grep -qxF -- "$line" <<<"$log" || { echo "no line: $line" >>"$work/build.log"; echo "$log" >>"$work/build.log"; return 1; }; done
}
# not_found <script> <package>: the script's test fails, not finding the package.
not_found() {
  ! b test "//:$1_test" >"$work/build.log" 2>&1 && grep -qF "Cannot find module '$2'" "$testlogs/$1_test/test.log"
}
# The packages by their paths in the store, the hash of each left out.
paths() { (cd "$(built)/.store" && find . -mindepth 1 -type d \( -path './*/node_modules/*' -o -path './*/package' \) -exec test -e '{}/package.json' \; -prune -print) | sed -E 's|^\./([^/]*)-[0-9a-f]{10}/|\1 |' | LC_ALL=C sort -u; }

echo "# where each package is"

paths >"$work/paths.txt"
diff - "$work/paths.txt" >"$work/build.log" <<'PATHS'
@fx-inner-npm-1.0.0 node_modules/@fx/inner
cyc-a-npm-1.0.0 node_modules/cyc-a
cyc-a-patch node_modules/cyc-a
cyc-b-npm-1.0.0 node_modules/cyc-b
debug-npm-4.4.3 node_modules/debug
inner-npm-1.0.0 node_modules/inner
module-details-from-path-npm-1.0.4 node_modules/module-details-from-path
ms-npm-2.1.3 node_modules/ms
own-alias-npm-1.0.0 package
own-older-npm-1.0.0 node_modules/own-older
own-older-npm-2.0.0 package
pb-one-npm-1.0.0 node_modules/pb-one
pb-two-npm-1.0.0 node_modules/pb-two
peerbin-virtual node_modules/peerbin
require-in-the-middle-npm-8.0.1 node_modules/require-in-the-middle
right-npm-1.0.0 node_modules/right
right-npm-2.0.0 node_modules/right
self-exports-npm-1.0.0 node_modules/self-exports
self-named-npm-1.0.0 node_modules/self-named
undeclaring-npm-1.0.0 node_modules/undeclaring
PATHS
record $? "Package names: each package is at node_modules/<name> in its store directory, but those that depend on another package by their own name"

[ -z "$(find "$(built)/.store" -type l -lname '*../package')" ]
record $? "No link leads a package to itself"

echo "# what each package finds"

says hook "hooked inner" "hooked inner/lib/internal.js" "hooked @fx/inner" "hooked @fx/inner/lib/internal.js" "inner is patched, @fx/inner is patched" \
  "of every package: @fx/inner @fx/inner/lib/internal.js inner inner/lib/internal.js"
record $? "A tool that patches packages by name: require-in-the-middle sees a package's internal file, a scoped one's too, and patches it"

says own "part by exports true" "part by name"
record $? "Package that asks for itself: by a name its \`exports\` has, and by a plain path"

says older "own-older 2, file 2, own-older 1, file 1" "file 2" "own-alias, its file, right 2" "its file"
record $? "Package that depends on another by its own name, another version of itself or an alias of a different package: it gets that one by the name, and its own files by path, from within and from its dependent"

says given "peerbin right 1" "peerbin right 2" "patched b"
record $? "Peers and patches: each instance of a package has the peer its dependent gives it, and a patched one its patch and its dependencies"

not_found undeclared right && not_found undeclared-by-package right
record $? "Undeclared dependency: neither the project nor a package finds one that others have"

consumer_finish
