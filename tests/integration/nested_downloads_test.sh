#!/usr/bin/env bash
# What a nested Bazel may download: what the test was given, and what the test
# itself serves on 127.0.0.1. Anything else is refused at once, naming its URL,
# so a download nobody pinned is a failure here and not a request on every run.
# Run under 9.2.0 and, as nested_downloads_bazel_8_test, under 8.3.0.
#
# Usage: nested_downloads_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# A file served on this host, and one that is nowhere.
served=$("$node" -p 'require("crypto").createHash("sha256").update("served").digest("hex")')
"$node" -e 'require("http").createServer((_, r) => r.end("served")).listen(0, "127.0.0.1", function () { require("fs").writeFileSync(process.argv[1], String(this.address().port)); })' "$work/files.port" &
pids+=($!)
for _ in $(seq 1 100); do [ -s "$work/files.port" ] && break; sleep 0.1; done
cat >>"$ws/MODULE.bazel" <<MODULE

http_file = use_repo_rule("@bazel_tools//tools/build_defs/repo:http.bzl", "http_file")

http_file(name = "served", sha256 = "$served", url = "http://127.0.0.1:$(cat "$work/files.port")/served.txt")

http_file(name = "unpinned", sha256 = "$served", url = "https://github.com/bazelbuild/platforms/unpinned.txt")
MODULE

b build @nodejs//:node_bin >"$work/build.log" 2>&1
record $? "Modules and Node.js: all from what the test was given"
b build @served//file >"$work/build.log" 2>&1
record $? "A file served on 127.0.0.1: downloaded"
start=$SECONDS
! b build @unpinned//file >"$work/build.log" 2>&1 && [ $((SECONDS - start)) -lt 30 ] \
  && log_has "github.com/bazelbuild/platforms/unpinned.txt" && log_has "Connection refused"
record $? "A file nobody pinned: refused at once, before any request leaves the host, naming its URL"
printf '\nbazel_dep(name = "rules_go", version = "0.50.1")\n' >>"$ws/MODULE.bazel"
! b mod graph >"$work/build.log" 2>&1 && log_has "rules_go@0.50.1" && log_has "not found in registries"
record $? "A module nobody pinned: refused, naming it"

consumer_finish
