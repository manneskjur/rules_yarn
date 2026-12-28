#!/usr/bin/env bash
# What a package script's run has of the project, and what reruns it. By default
# it has every workspace's manifest and the whole lockfile. With
# `reached_workspaces_only` it has those of the workspaces it reaches, so a
# change to another, or to what only others depend on, runs nothing in it, and
# Yarn refuses what looks through the whole project; but a workspace that
# holds others still has everything. And how a test's script is given its shard,
# here since it runs on every Bazel tested. Those are scenarios of the
# yarn-execution spec's "Shards of a script's test". Each other
# case is one of its "Package scripts" requirement or of the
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
# package it is a patch of. `user` depends on `far`, outside packages/, which
# only `declares` names in its `workspaces`. Every workspace but `c` has a
# `license`, which the project's constraints ask of each.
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
  "license": "MIT",
  "workspaces": ["packages/*", "packages/d/inner"],
  "scripts": {"list": "node list.cjs", "yarn-list": "yarn workspaces list --json", "lock": "cat yarn.lock"},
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
# The directories holding a package.json, as a tool that looks for them finds
# them, which nothing of Yarn's refuses.
cat >"$p/list.cjs" <<'JS'
const {globSync} = require("fs");
const {dirname} = require("path");
for (const file of globSync("{,packages/*/,packages/d/inner/,elsewhere/*/}package.json", {cwd: __dirname}).sort()) console.log(`workspace ${dirname(file)}`);
JS
# A project of a script's own, as a test of a tool may make one.
cat >"$p/made.cjs" <<'JS'
const {mkdirSync, mkdtempSync, writeFileSync} = require("fs");
const {execFileSync} = require("child_process");
const made = mkdtempSync(`${require("os").tmpdir()}/made-`);
mkdirSync(`${made}/one`);
writeFileSync(`${made}/package.json`, '{"name": "made", "workspaces": ["one"]}');
writeFileSync(`${made}/one/package.json`, '{"name": "one"}');
writeFileSync(`${made}/yarn.lock`, "");
execFileSync("yarn", ["workspaces", "list"], {cwd: made, stdio: "inherit"});
JS
cat >"$p/yarn.config.cjs" <<'JS'
module.exports = {async constraints({Yarn}) {
  for (const w of Yarn.workspaces()) if (!w.manifest.license) w.error(`${w.ident} has no license`);
}};
JS
# A test runner that shards as Jest does: `--shard=<i>/<n>` runs the i-th of n
# parts of its test files, and one with none fails unless `--passWithNoTests`.
# It fails for the test file named by `--bad=`.
cat >"$p/runner.cjs" <<'JS'
const args = process.argv.slice(2);
const value = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const [shard, total] = (value("shard") ?? "1/1").split("/").map(Number);
const files = ["one", "two", "three", "four", "five"].filter((_, i) => i % total === shard - 1);
for (const file of files) console.log(`${file === value("bad") ? "failed" : "ran"} ${file}`);
process.exit(files.includes(value("bad")) || (files.length === 0 && !args.includes("--passWithNoTests")) ? 1 : 0);
JS
# What Yarn has for the whole project, a script each: a run of the reached
# workspaces alone refuses it, and any other sees every workspace. `foreach`
# and `colon` run in `declares`, which has no packages: a run has those of the
# workspaces it reaches alone.
whole_project="constraints dedupe foreach info yarn-list"
scripts='"list": "node $PROJECT_CWD/list.cjs && node index.js", "lock": "cat $PROJECT_CWD/yarn.lock", "act": "node index.js > act.txt",
  "constraints": "yarn constraints", "dedupe": "yarn dedupe --check", "foreach": "yarn workspaces foreach -A --include declares exec pwd", "info": "yarn info -A", "yarn-list": "yarn workspaces list --json", "piped": "yarn workspaces list --json | cat", "colon": "yarn run only:declares", "made": "node $PROJECT_CWD/made.cjs", "shards": "node $PROJECT_CWD/runner.cjs"'
# manifest <workspace> <its dependencies, as JSON members> [more members]
manifest() {
  local license='"license": "MIT", ' own=
  [ "$1" = c ] && license=
  [ "$1" = declares ] && own=', "only:declares": "echo ran-only-declares"'
  mkdir -p "$p/packages/$1"
  printf '{"name": "%s", "version": "1.0.0", %s"dependencies": {%s}, "scripts": {%s}%s}\n' "$1" "$license" "$2" "$scripts$own" "${3:-}" >"$p/packages/$1/package.json"
}
manifest a '"b": "workspace:*", "linked": "link:../d/vendor/linked"'
manifest b '"left": "1.0.0", "peers": "workspace:*", "right": "1.0.0"'
manifest c '"bintool": "1.0.0"'
manifest d ''
manifest d/inner ''
manifest peers '' ', "peerDependencies": {"right": "*"}'
manifest declares '' ', "workspaces": ["../../elsewhere/*"]'
manifest user '"far": "workspace:*"'
mkdir -p "$p/elsewhere/far" || die "creating elsewhere/far failed"
printf '{"name": "far", "version": "1.0.0", "license": "MIT"}\n' >"$p/elsewhere/far/package.json"
printf 'module.exports = "far";\n' >"$p/elsewhere/far/index.js"
printf 'filegroup(name = "files", srcs = glob(["**"], exclude = ["BUILD.bazel"]), visibility = ["//proj:__pkg__"])\n' >"$p/elsewhere/far/BUILD.bazel"
printf 'console.log("declares");\n' >"$p/packages/declares/index.js"
printf 'console.log(require("far"));\n' >"$p/packages/user/index.js"
printf 'console.log(require("b"), require("linked"));\n' >"$p/packages/a/index.js"
printf 'module.exports = require("left") + " " + require("right");\n' >"$p/packages/b/index.js"
printf 'console.log("c");\n' >"$p/packages/c/index.js"
printf 'console.log("d");\n' >"$p/packages/d/index.js"
printf 'module.exports = "peers";\n' >"$p/packages/peers/index.js"
printf 'module.exports = "linked";\n' >"$p/packages/d/vendor/linked/index.js"

# package <workspace>: the workspace's package, whose `act` is an action, and
# `run_test` a test, of the workspaces it reaches alone; the `whole_` ones have
# every workspace, as by default.
package() {
  cat >"$p/packages/$1/BUILD.bazel" <<BUILD
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run", "yarn_run_test")

yarn_run(name = "act", outs = ["act.txt"], reached_workspaces_only = True, script = "act", workspace = "@npm//:packages/$1/workspace")

exports_files(["package.json"])

filegroup(name = "files", srcs = glob(["**"], exclude = ["BUILD.bazel"]), visibility = ["//proj:__pkg__"])

yarn_run_test(name = "run_test", reached_workspaces_only = True, script = "list", workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "lock_test", reached_workspaces_only = True, script = "lock", workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "colon_test", reached_workspaces_only = True, script = "colon", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "whole_colon_test", script = "colon", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "made_test", reached_workspaces_only = True, script = "made", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "piped_test", reached_workspaces_only = True, script = "piped", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

[
    yarn_run_test(name = name, args = args, script = "shards", shard_args = shard_args, shard_count = count, tags = ["manual"], workspace = "@npm//:packages/$1/workspace")
    for name, count, args, shard_args in [
        ("sharded_test", 3, [], ["--shard={shard}/{total}"]),
        ("bad_shard_test", 3, ["--bad=two"], ["--shard={shard}/{total}"]),
        ("empty_shard_test", 6, [], ["--shard={shard}/{total}"]),
        ("allowed_empty_shard_test", 6, ["--passWithNoTests"], ["--shard={shard}/{total}"]),
        ("unmapped_test", 3, [], []),
        ("no_shard_test", 3, [], ["--shard=1/{total}"]),
        ("no_total_test", 3, [], ["--shard={shard}/3"]),
    ]
]

yarn_run_test(name = "whole_test", script = "list", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "whole_lock_test", script = "lock", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "other_manifest_test", data = ["//proj/packages/c:package.json"], reached_workspaces_only = True, script = "list", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

yarn_run_test(name = "placed_manifest_test", placed = {"//proj/packages/c:package.json": "packages/C/package.json"}, reached_workspaces_only = True, script = "list", tags = ["manual"], workspace = "@npm//:packages/$1/workspace")

[[
    yarn_run_test(name = "whole_{}_test".format(s), script = s, tags = ["manual"], workspace = "@npm//:packages/$1/workspace"),
    yarn_run_test(name = "reached_{}_test".format(s), reached_workspaces_only = True, script = s, tags = ["manual"], workspace = "@npm//:packages/$1/workspace"),
] for s in "$whole_project".split(" ")]
BUILD
}
sources() {
  { echo 'load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run_test")'
    for script in list lock yarn-list; do echo "yarn_run_test(name = \"${script}_test\", script = \"$script\", workspace = \"@npm//:workspace\")"; done
    echo 'exports_files(["package.json", ".yarnrc.yml", "pins.json", "yarn.lock"])'
    echo 'filegroup(name = "sources", visibility = ["//visibility:public"], srcs = ["package.json", "list.cjs", "made.cjs", "runner.cjs", "yarn.config.cjs", "//proj/elsewhere/far:files"] + ['
    for w in "$@"; do echo "    \"//proj/packages/$w:files\","; done
    echo '])'; } >"$p/BUILD.bazel"
}
for w in a b c d declares peers user; do package "$w"; done
sources a b c d declares peers user
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    sources = \"//proj:sources\",')"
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
listed() { log_of "$1" | sed -n -e 's/^workspace //p' -e 's/^{"location":"\([^"]*\)".*/\1/p' | LC_ALL=C sort | tr '\n' ' '; }

echo "# what a run holds"

# shellcheck disable=SC2086
ran $runs || fail_with "$work/build.log" "the first run failed"
b test //proj/packages/a:run_test //proj/packages/a:lock_test //proj/packages/a:whole_test //proj/packages/a:whole_lock_test >"$work/build.log" 2>&1 || fail_with "$work/build.log" "the first tests failed"
[ "$(listed a/run_test)" = ". packages/a packages/b packages/d packages/peers " ] && piped=$(log_of a/run_test) && grep -qx 'left, patched right 1 linked' <<<"$piped"
record $? "Workspaces a run reaches: with reached_workspaces_only it has the workspace, the root, those it depends on through others and the one a link: directory is in, and no other; and what they need resolves"
every=". elsewhere/far packages/a packages/b packages/c packages/d packages/d/inner packages/declares packages/peers packages/user "
[ "$(listed a/whole_test)" = "$every" ]
record $? "Every workspace by default: the run has the package.json of each"
b test //proj/packages/user:run_test >"$work/build.log" 2>&1 \
  && [ "$(listed user/run_test)" = ". elsewhere/far packages/declares packages/user " ] && piped=$(log_of user/run_test) && grep -qx far <<<"$piped"
record $? "Workspace another declares: the run has the one whose \`workspaces\` names it, without which Yarn would not have it in the project"
piped=$(log_of a/lock_test) && grep -q '^"left@npm:1.0.0"' <<<"$piped" && grep -q '^"left@patch:' <<<"$piped" && grep -q '^"right@npm:1.0.0"' <<<"$piped" \
  && grep -q '^"peers@workspace' <<<"$piped" && ! grep -q 'bintool\|^"c@workspace' <<<"$piped"
record $? "A run's lockfile: it holds what the reached workspaces resolve to, a patch and the package it is of included, and nothing only another workspace depends on"
diff <(sed -n '/^# This file is generated by/,$p' <(log_of a/whole_lock_test)) "$p/yarn.lock" >>"$work/build.log"
record $? "Every workspace by default: the run has the project's yarn.lock"
! b build //proj/packages/a:other_manifest_test >"$work/build.log" 2>&1 && log_has "without \`reached_workspaces_only\` the run has every workspace's"
record $? "Another workspace's manifest as an input: refused, naming reached_workspaces_only"

! b build //proj/packages/a:placed_manifest_test >"$work/build.log" 2>&1 && log_has "overlaps packages/c/package.json, the package.json of another workspace"
record $? "Another workspace's manifest put at its place, in another letter case: refused"

for s in $whole_project; do
  case "$s" in foreach) c=/packages/declares ;; info) c=c@workspace:packages/c ;; yarn-list) c='"location":"packages/c"' ;; constraints) c="c has no license" ;; *) c= ;; esac
  status=0
  b test "//proj/packages/a:whole_${s}_test" >"$work/build.log" 2>&1 || status=$?
  # The constraints are not met, by c alone; the others pass.
  if [ "$s" = constraints ]; then [ "$status" = 3 ]; else [ "$status" = 0 ]; fi && { [ -z "$c" ] || { piped=$(log_of "a/whole_${s}_test") && grep -qF -- "$c" <<<"$piped"; }; }
  status=$?
  [ "$status" = 0 ] || log_of "a/whole_${s}_test" | tail -20
  record "$status" "Whole-project command, $s: by default it goes through every workspace"
  ! b test "//proj/packages/a:reached_${s}_test" >"$work/build.log" 2>&1 \
    && piped=$(log_of "a/reached_${s}_test") && grep -qF "looks for workspaces through the whole project, and this run has only those its own reaches" <<<"$piped" \
    && piped=$(log_of "a/reached_${s}_test") && grep -qF "take \`reached_workspaces_only\` off the rule" <<<"$piped"
  record $? "Whole-project command, $s: with reached_workspaces_only it is refused, naming the attribute"
done

! b test //proj/packages/a:piped_test >"$work/build.log" 2>&1 \
  && piped=$(log_of a/piped_test) && grep -qF "the script exited with status 0 though Yarn refused \`yarn workspaces list\`" <<<"$piped"
record $? "Whole-project command whose refusal the script hides in a pipe: the run fails"

b test //proj/packages/a:made_test >"$work/build.log" 2>&1 && piped=$(log_of a/made_test) && grep -q "one$" <<<"$piped"
record $? "Project a script makes for itself: with reached_workspaces_only Yarn lists its workspaces"

b test //proj/packages/a:whole_colon_test >"$work/build.log" 2>&1 && piped=$(log_of a/whole_colon_test) && grep -qx ran-only-declares <<<"$piped" \
  && ! b test //proj/packages/a:colon_test >"$work/build.log" 2>&1 && piped=$(log_of a/colon_test) && ! grep -qx ran-only-declares <<<"$piped" \
  && piped=$(log_of a/colon_test) && grep -qF "Couldn't find a script named \"only:declares\"" <<<"$piped"
record $? "Script with a colon in its name, of a workspace the run does not reach: by default Yarn runs it, and with reached_workspaces_only it fails"

b test //proj:list_test //proj:lock_test //proj:yarn-list_test //proj/packages/d:run_test //proj/packages/d:lock_test //proj/packages/d:reached_yarn-list_test >"$work/build.log" 2>&1 \
  && [ "$(listed ../list_test)" = "$every" ] && [ "$(listed ../yarn-list_test)" = "$every" ] && [ "$(listed d/reached_yarn-list_test)" = "$every" ] \
  && [ "$(listed d/run_test)" = "$(listed ../list_test)" ] \
  && diff <(sed -n '/^# This file is generated by/,$p' <(log_of ../lock_test)) "$p/yarn.lock" >>"$work/build.log" \
  && diff <(sed -n '/^# This file is generated by/,$p' <(log_of d/lock_test)) "$p/yarn.lock" >>"$work/build.log"
record $? "Workspace that holds others: a script of the root, and of a workspace whose directory holds another's, has every workspace and the project's yarn.lock, also with reached_workspaces_only"

echo "# a test's shards"

all_files="five four one three two "
# The test files each run of a test's shards ran, in the logs of this run of it.
shard_logs() { find "$testlogs/proj/packages/a/$1" -name test.log; }
ran_files() { shard_logs "$1" | while read -r log; do sed -n 's/^ran //p' "$log"; done | LC_ALL=C sort | tr '\n' ' '; }

b test //proj/packages/a:sharded_test >"$work/build.log" 2>&1 && [ "$(shard_logs sharded_test | wc -l)" -eq 3 ] && [ "$(ran_files sharded_test)" = "$all_files" ]
record $? "Sharded test: three shards run, and each test file in exactly one of them"

rm -rf "${testlogs:?}/proj/packages/a/sharded_test"
b test --test_sharding_strategy=disabled //proj/packages/a:sharded_test >"$work/build.log" 2>&1 && [ "$(shard_logs sharded_test | wc -l)" -eq 1 ] && [ "$(ran_files sharded_test)" = "$all_files" ]
record $? "Sharded test with --test_sharding_strategy=disabled: one run has every test file"

rm -rf "${testlogs:?}/proj/packages/a/sharded_test"
b test --test_sharding_strategy=forced=2 //proj/packages/a:sharded_test >"$work/build.log" 2>&1 && [ "$(shard_logs sharded_test | wc -l)" -eq 2 ] && [ "$(ran_files sharded_test)" = "$all_files" ]
record $? "Sharded test with --test_sharding_strategy=forced=2: two shards run, and each test file in exactly one of them"

! b test //proj/packages/a:bad_shard_test >"$work/build.log" 2>&1 \
  && log_has "FAIL: //proj/packages/a:bad_shard_test (shard 2 of 3)" && [ "$(grep -c '^FAIL: ' "$work/build.log")" -eq 1 ] \
  && piped=$(log_of a/bad_shard_test/shard_2_of_3) && grep -qx "failed two" <<<"$piped" && [ "$(ran_files bad_shard_test)" = "five four one three " ]
record $? "Failure in one shard: the test fails, and Bazel names that shard and its log"

! b test //proj/packages/a:empty_shard_test >"$work/build.log" 2>&1 && log_has "FAIL: //proj/packages/a:empty_shard_test (shard 6 of 6)" && [ "$(grep -c '^FAIL: ' "$work/build.log")" -eq 1 ] \
  && b test //proj/packages/a:allowed_empty_shard_test >"$work/build.log" 2>&1 && [ "$(ran_files allowed_empty_shard_test)" = "$all_files" ]
record $? "More shards than test files: the runner's own answer stands, a failure unless it is told to pass"

! b test //proj/packages/a:unmapped_test >"$work/build.log" 2>&1 && log_has "did not advertise support for it"
record $? "shard_count without shard_args: Bazel fails the test, as for any that does not say it shards"

! b build //proj/packages/a:no_shard_test >"$work/build.log" 2>&1 && log_has '`shard_args` has no {shard}' \
  && ! b build //proj/packages/a:no_total_test >"$work/build.log" 2>&1 && log_has '`shard_args` has no {total}'
record $? "shard_args that leave out the shard or their number: refused, naming what is missing"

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
sources a b c d declares e peers user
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
