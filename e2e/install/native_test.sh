#!/usr/bin/env bash
# better-sqlite3, built by node-gyp in a Bazel action, loads in the
# Bazel-managed Node.js from this test's runfiles and runs a query.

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
shift
[[ -x "$node" ]] || fail "cannot find Node.js"
nm=
for f in "$@"; do
  [[ "$f" =~ ^[^/]+/node_modules/better-sqlite3$ ]] && nm="$(dirname "$(rlocation "$f")")"
done
[[ -n "$nm" && -d "$nm" ]] || fail "cannot find the installed node_modules"

version="$(NODE_PATH="$nm" "$node" -e '
const Database = require("better-sqlite3");
const db = new Database(":memory:");
console.log(db.prepare("select sqlite_version() as v").get().v);
')" || fail "better-sqlite3 does not load or cannot run a query"
[[ "$version" =~ ^3\.[0-9]+\.[0-9]+$ ]] || fail "select sqlite_version() returned ${version@Q}"
echo "SQLite $version"
