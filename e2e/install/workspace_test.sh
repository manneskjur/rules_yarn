#!/usr/bin/env bash
# Checks one workspace's target: its runfiles hold exactly the store packages
# and project directories it reaches, and its copied entry point resolves what
# a workspace resolves under Yarn.
#
#   workspace_test.sh <node> <workspace> <store packages> <directories> <files...>
#
# Store packages are named by their slug without the hash, directories by their
# path in the project; both comma-separated.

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

fail() {
  echo >&2 "FAIL: $*"
  exit 1
}

node="$(rlocation "$1")"
workspace="$2"
expected_stores="$3"
expected_directories="$4"
shift 4
[[ -x "$node" ]] || fail "cannot find Node.js"

# The repository's directory in the runfiles: the one holding the root's
# copied package.json.
root=
for f in "$@"; do
  [[ "$f" =~ ^[^/]+/package\.json$ ]] && root="$(dirname "$(rlocation "$f")")"
done
[[ -n "$root" ]] || fail "the target holds no copy of the root's package.json"

# esbuild reaches every platform package the install has, the host's and the
# stubs Yarn writes for the others, which differ by host: they are left out.
stores="$(find "$root/node_modules/.store" -mindepth 1 -maxdepth 1 | sed 's|.*/||; s|-[0-9a-f]\{10\}$||' | grep -v '^@esbuild-' | LC_ALL=C sort | paste -sd, -)"
[[ "$stores" == "$expected_stores" ]] || fail "the runfiles hold the store packages $stores, not $expected_stores"

# Every project directory below the root that holds a copied file; runfiles
# entries are links, so find follows them.
directories="$(cd "$root" && find -L packages vendor -name node_modules -prune -o -type f -print 2>/dev/null | sed 's|/[^/]*$||' | LC_ALL=C sort -u | paste -sd, -)"
[[ "$directories" == "$expected_directories" ]] || fail "the runfiles hold files of $directories, not $expected_directories"

# Runfiles entries are links to the execution root's outputs, where Node.js
# resolves from, and where an earlier build may have left a link this target
# does not hold: each link the workspace needs must be in the runfiles itself.
has_link() {
  [[ -L "$root/$1" ]] || fail "the runfiles hold no link $1"
}

case "$workspace" in
  packages/app)
    has_link packages/app/node_modules/lib
    has_link packages/app/node_modules/greeting
    actual="$("$node" -e 'const app = require(process.argv[1]); console.log([app.lib, app.greeting, app.typescript, app.root].join("|"))' "$root/packages/app/index.js")" \
      || fail "packages/app's entry point cannot load what it requires"
    [[ "$actual" == "lib from a workspace|greeting from a link: directory|5.6.3|the root" ]] || fail "packages/app resolved $actual"
    ;;
  packages/lib)
    [[ "$("$node" -e 'console.log(require(process.argv[1]))' "$root/packages/lib/index.js")" == "lib from a workspace" ]] \
      || fail "packages/lib's entry point does not load"
    "$node" -e 'require(require.resolve("is-number", {paths: [process.argv[1]]}))' "$root/packages/lib" \
      || fail "packages/lib cannot require its own dependency"
    ;;
  *) fail "no check for $workspace" ;;
esac
