#!/usr/bin/env bash
# What reruns a package script: a run's inputs are the files, manifests and
# locked dependencies of the workspaces it reaches, so a change to another
# workspace, or to what only others depend on, runs nothing in it; but a
# workspace that holds others has every manifest and the whole lockfile. Each case is
# a scenario of the yarn-execution spec's "Package scripts" requirement or the
# yarn-dependencies spec's "Actions named by what they make".
#
# Usage: run_inputs_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The project: workspace `a` depends on workspace `b`, and on `vendor/linked`
# in workspace `d` through `link:`; `b` on `left` and on workspace `peers`,
# whose peer `right` it gives; `c` on `bintool` and no workspace; `d` holds workspace `inner`. The root
# depends on nothing, and patches `left`, which `yarn.lock` records with the
# package it is a patch of.
p="$ws/proj"
mkdir -p "$p/packages/d/vendor/linked" "$p/patches" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
cat >"$p/package.json" <<'JSON'
{
  "name": "scenario",
  "private": true,
  "packageManager": "yarn@4.18.0",
  "workspaces": ["packages/*", "packages/d/inner"],
  "scripts": {"list": "yarn workspaces list --json", "lock": "cat yarn.lock"},
  "resolutions": {"left@npm:1.0.0": "patch:left@npm%3A1.0.0#./patches/left.patch"}
}
JSON
cat >"$p/patches/left.patch" <<'PATCH'
diff --git a/index.js b/index.js
--- a/index.js
+++ b/index.js
@@ -1 +1 @@
-module.exports = 'left';
+module.exports = 'left, patched';
PATCH
# manifest <workspace> <its dependencies, as JSON members> [more members]
manifest() {
  mkdir -p "$p/packages/$1"
  printf '{"name": "%s", "version": "1.0.0", "dependencies": {%s}, "scripts": {"list": "yarn workspaces list --json && node index.js", "lock": "cat ../../yarn.lock", "act": "node index.js > act.txt"}%s}\n' "$1" "$2" "${3:-}" >"$p/packages/$1/package.json"
}
manifest a '"b": "workspace:*", "linked": "link:../d/vendor/linked"'
manifest b '"left": "1.0.0", "peers": "workspace:*", "right": "1.0.0"'
manifest c '"bintool": "1.0.0"'
manifest d ''
manifest d/inner ''
manifest peers '' ', "peerDependencies": {"right": "*"}'
printf 'console.log(require("b"), require("linked"));\n' >"$p/packages/a/index.js"
printf 'module.exports = require("left") + " " + require("right");\n' >"$p/packages/b/index.js"
printf 'console.log("c");\n' >"$p/packages/c/index.js"
printf 'console.log("d");\n' >"$p/packages/d/index.js"
printf 'module.exports = "peers";\n' >"$p/packages/peers/index.js"
printf 'module.exports = "linked";\n' >"$p/packages/d/vendor/linked/index.js"

# package <workspace>: the workspace's package, whose `act` is an action, and
# `run_test` a test; `whole_test` has every workspace's manifest.
package() {
  cat >"$p/packages/$1/BUILD.bazel" <<BUILD
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run", "yarn_run_test")

yarn_run(name = "act", outs = ["act.txt"], script = "act", workspace = "@npm//:packages/$1/workspace")

exports_files(["package.json"])

filegroup(name = "files", srcs = glob(["**"], exclude = ["BUILD.bazel"]), visibility = ["//proj:__pkg__"])

yarn_run_test(name = "run_test", script = "list", workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "lock_test", script = "lock", workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "whole_test", all_workspaces = True, script = "list", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "whole_lock_test", all_workspaces = True, script = "lock", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "other_manifest_test", data = ["//proj/packages/c:package.json"], script = "list", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")
BUILD
}
sources() {
  { echo 'load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run_test")'
    for script in list lock; do echo "yarn_run_test(name = \"${script}_test\", script = \"$script\", workspace = \"@npm//:workspace\")"; done
    echo 'exports_files(["package.json", ".yarnrc.yml", "pins.json", "yarn.lock"] + glob(["patches/*"]))'
    echo 'filegroup(name = "sources", visibility = ["//visibility:public"], srcs = ["package.json"] + ['
    for w in "$@"; do echo "    \"//proj/packages/$w:files\","; done
    echo '])'; } >"$p/BUILD.bazel"
}
for w in a b c d peers; do package "$w"; done
sources a b c d peers
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    sources = \"//proj:sources\",\n    patches = [\"//proj:patches/left.patch\"],')"
grep -qF 'sources = "//proj:sources",' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"
relock() { last_log="$work/lock.log"; b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin; }
relock || fail_with "$last_log" "locking and pinning the project failed"
testlogs=$(b info bazel-testlogs 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find Bazel's bazel-testlogs"

# Builds the targets given, and leaves in ran.txt each action that was executed:
# its mnemonic and what it is for, a run's target or another's first output.
ran() {
  b build "$@" --execution_log_json_file="$work/exec.json" >"$work/build.log" 2>&1 || return 1
  "$node" -e '
    const text = require("fs").readFileSync(process.argv[1], "utf8").trim();
    const spawns = text === "" ? [] : JSON.parse("[" + text.replace(/\}\s*\{(?=\s*"commandArgs")/g, "},{") + "]");
    for (const s of spawns) if (!s.cacheHit) console.log(s.mnemonic, s.mnemonic === "YarnRun" ? s.targetLabel : (s.listedOutputs[0] ?? "").replace(/^.*?\/external\/[^/]*\//, ""));
  ' "$work/exec.json" | sort -u >"$work/ran.txt"
}
# Whether the actions executed are exactly those given, one a line.
only_ran() { diff <(printf '%s\n' "$@" | sort -u) "$work/ran.txt" >>"$work/build.log"; }
runs="//proj/packages/a:act //proj/packages/c:act"
# Whether Bazel takes the result of a's test from its cache. Bazel 8.3.0 does not
# once any package's version changes: it gives a test's runfiles a repository
# mapping with an entry for each repository the install names, its packages'
# among them; Bazel 9 writes one for the extension
# (--incompatible_compact_repo_mapping_manifest, on by default at 9.2.0 and not
# an option of 8.3.0).
bazel_major=$(b info release 2>/dev/null | sed 's/^release \([0-9]*\).*/\1/')
[ -n "$bazel_major" ] || die "cannot tell Bazel's version"
test_cached() {
  b test //proj/packages/a:run_test >>"$work/build.log" 2>&1 || return 1
  [ "$bazel_major" = 8 ] || grep -q '^//proj/packages/a:run_test .*(cached) PASSED' "$work/build.log"
}
log_of() { cat "$testlogs/proj/packages/$1/test.log"; }  # a/run_test; ../list_test is the root's
listed() { log_of "$1" | sed -n 's/^{"location":"\([^"]*\)".*/\1/p' | sort | tr '\n' ' '; }

echo "# what a run holds"

# shellcheck disable=SC2086
ran $runs || fail_with "$work/build.log" "the first run failed"
b test //proj/packages/a:run_test //proj/packages/a:lock_test //proj/packages/a:whole_test //proj/packages/a:whole_lock_test >"$work/build.log" 2>&1 || fail_with "$work/build.log" "the first tests failed"
[ "$(listed a/run_test)" = ". packages/a packages/b packages/d packages/peers " ] && log_of a/run_test | grep -qx 'left, patched right 1 linked'
record $? "Workspaces a run reaches: Yarn lists the workspace, the root, those it depends on through others and the one a link: directory is in, and no other; and what they need resolves"
[ "$(listed a/whole_test)" = ". packages/a packages/b packages/c packages/d packages/d/inner packages/peers " ]
record $? "All workspaces: with all_workspaces, Yarn lists every workspace"
log_of a/lock_test | grep -q '^"left@npm:1.0.0"' && log_of a/lock_test | grep -q '^"left@patch:' && log_of a/lock_test | grep -q '^"right@npm:1.0.0"' \
  && log_of a/lock_test | grep -q '^"peers@workspace' && ! log_of a/lock_test | grep -q 'bintool\|^"c@workspace'
record $? "A run's lockfile: it holds what the reached workspaces resolve to, a patch and the package it is of included, and nothing only another workspace depends on"
diff <(sed -n '/^# This file is generated by/,$p' <(log_of a/whole_lock_test)) "$p/yarn.lock" >>"$work/build.log"
record $? "All workspaces: with all_workspaces, the run has the project's yarn.lock"
! b build //proj/packages/a:other_manifest_test >"$work/build.log" 2>&1 && log_has "all_workspaces = True"
record $? "Another workspace's manifest as an input: refused, naming all_workspaces"

b test //proj:list_test //proj:lock_test //proj/packages/d:run_test //proj/packages/d:lock_test >"$work/build.log" 2>&1 \
  && [ "$(listed ../list_test)" = ". packages/a packages/b packages/c packages/d packages/d/inner packages/peers " ] \
  && [ "$(listed d/run_test)" = "$(listed ../list_test)" ] \
  && diff <(sed -n '/^# This file is generated by/,$p' <(log_of ../lock_test)) "$p/yarn.lock" >>"$work/build.log" \
  && diff <(sed -n '/^# This file is generated by/,$p' <(log_of d/lock_test)) "$p/yarn.lock" >>"$work/build.log"
record $? "Workspace that holds others: a script of the root, and of a workspace whose directory holds another's, has every workspace and the project's yarn.lock without asking"

echo "# what a change reruns"

# shellcheck disable=SC2086
ran $runs && [ ! -s "$work/ran.txt" ] && test_cached
record $? "Nothing changed: nothing is executed"

manifest c '"bintool": "1.0.0"' ', "description": "edited"'
# shellcheck disable=SC2086
ran $runs && only_ran "YarnCopySources packages/c/index.js" "YarnRun //proj/packages/c:act" && test_cached
record $? "Another workspace's manifest: only its own files are copied and only its own run executed"

manifest c '"bintool": "2.0.0"' ', "description": "edited"'
relock || fail_with "$last_log" "locking a new version failed"
# shellcheck disable=SC2086
ran $runs && ! grep -q '//proj/packages/a:' "$work/ran.txt" && grep -qx 'YarnRun //proj/packages/c:act' "$work/ran.txt" \
  && [ "$(grep -c '^YarnExtract\|^YarnUnpack' "$work/ran.txt")" = 1 ] && grep -q '^YarnExtract .*/bintool-' "$work/ran.txt" && test_cached
record $? "Another workspace's dependency: the new version alone is extracted, and only the workspaces that reach it run"

manifest e '"b": "workspace:*", "@fx/other": "1.0.0"'
printf 'console.log("e");\n' >"$p/packages/e/index.js"
package e
sources a b c d e peers
relock || fail_with "$last_log" "locking a new workspace failed"
# shellcheck disable=SC2086
ran $runs //proj/packages/e:act && ! grep -q '//proj/packages/[ac]:' "$work/ran.txt" && grep -qx 'YarnRun //proj/packages/e:act' "$work/ran.txt" \
  && [ "$(grep -c '^YarnExtract\|^YarnUnpack' "$work/ran.txt")" = 1 ] && [ "$(grep '^YarnCopySources' "$work/ran.txt")" = "YarnCopySources packages/e/index.js" ] && test_cached
record $? "Workspace added: its own package is extracted, its own files are copied and its own run executed, and nothing else"

manifest b '"left": "1.0.0", "peers": "workspace:*", "right": "2.0.0"'
relock || fail_with "$last_log" "locking a reached workspace's new version failed"
# shellcheck disable=SC2086
ran $runs && grep -qx 'YarnRun //proj/packages/a:act' "$work/ran.txt" && ! grep -q '//proj/packages/c:' "$work/ran.txt" \
  && grep -qx 'left, patched right 2 linked' "$bazel_bin/proj/packages/a/act.txt"
record $? "A reached workspace's dependency: a run that reaches it is executed again, with the new version"

consumer_finish
