#!/usr/bin/env bash
# yarn.install's workspace targets, given the project's sources: two
# workspaces that depend on each other each hold the other, a workspace's
# target builds and copies only what it reaches, the whole tree is the same
# with and without sources, and every source the install cannot place is
# named. The project is in a subdirectory of the consumer, `proj/`, so that a
# file can be outside it.
#
# Usage: install_workspaces_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The project: a root depending on `right`; workspaces `a` and `b` depend on
# each other, `a` also on `left` and on `vendor/greeting` through `link:`, and
# `c` on nothing. `gen` is a generated file a transition puts at one project
# path twice.
p="$ws/proj"
mkdir -p "$p/packages/a" "$p/packages/b" "$p/packages/c" "$p/vendor/greeting" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"],\n  "dependencies": {"right": "1.0.0"}\n}\n' >"$p/package.json"
printf '{"name": "a", "version": "1.0.0", "dependencies": {"b": "workspace:*", "left": "1.0.0", "greeting": "link:../../vendor/greeting"}}\n' >"$p/packages/a/package.json"
printf '{"name": "b", "version": "1.0.0", "dependencies": {"a": "workspace:*"}}\n' >"$p/packages/b/package.json"
printf '{"name": "c", "version": "1.0.0"}\n' >"$p/packages/c/package.json"
printf 'exports.name = "a";\nexports.other = () => require("b").name;\nexports.greeting = () => require("greeting");\n' >"$p/packages/a/index.js"
printf 'exports.name = "b";\nexports.other = () => require("a").name;\n' >"$p/packages/b/index.js"
printf 'exports.name = "c";\n' >"$p/packages/c/index.js"
printf 'module.exports = "hello";\n' >"$p/vendor/greeting/index.js"
printf 'outside the project\n' >"$ws/outside.txt"
printf 'exports_files(["outside.txt"])\n' >>"$ws/BUILD.bazel"
cat >"$p/twice.bzl" <<'BZL'
"""Gives a file built in the target and in the exec configuration: two files at one path."""

def _twice_impl(ctx):
    return [DefaultInfo(files = depset(ctx.files.target + ctx.files.exec))]

twice = rule(
    implementation = _twice_impl,
    attrs = {
        "exec": attr.label(allow_files = True, cfg = "exec"),
        "target": attr.label(allow_files = True),
    },
)
BZL
cat >"$p/BUILD.bazel" <<'BUILD'
load(":twice.bzl", "twice")

exports_files(glob(["**/package.json"]) + [".yarnrc.yml", "pins.json", "yarn.lock"])

filegroup(
    name = "sources",
    srcs = glob(["package.json", "packages/**", "vendor/**"]),
    visibility = ["//visibility:public"],
)

genrule(
    name = "gen",
    outs = ["packages/a/gen.js"],
    cmd = "echo 'module.exports = 1;' >$@",
)

twice(
    name = "twice",
    exec = ":gen",
    target = ":gen",
)
BUILD
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    workspaces = [\"//proj:packages/a/package.json\", \"//proj:packages/b/package.json\", \"//proj:packages/c/package.json\"],')"
grep -qF '//proj:packages/c/package.json' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"

last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin \
  || fail_with "$last_log" "locking and pinning the project failed"

# Sets yarn.install's sources, or removes it given nothing.
sources() {
  edit "$ws/MODULE.bazel" "(s) => s.replace(/\n    sources = .*,/, '')${1:+.replace('    yarnrc = ', '    sources = $1,\n    yarnrc = ')}"
}
files_of() { b cquery --output=files "$1" 2>"$work/cquery.log" | LC_ALL=C sort; }
in_tree() { echo "$bazel_bin/external/$npm_repo/$1"; }

echo "# without sources"

b build @npm//... >"$work/build.log" 2>&1
record $? "No sources: building the install repository's wildcard pattern succeeds"
! b build @npm//:packages/a/workspace >"$work/build.log" 2>&1 && log_has 'was given no `sources`'
record $? "No sources: building a workspace's target fails and names sources"
whole_before=$(files_of @npm//:node_modules) part_before=$(files_of @npm//:node_modules/right)

echo
echo "# with sources"

sources '"//proj:sources"'
[ -n "$whole_before" ] && [ "$(files_of @npm//:node_modules)" = "$whole_before" ] \
  && [ "$(files_of @npm//:node_modules/right)" = "$part_before" ]
record $? "The whole tree is unchanged: :node_modules and a direct dependency's target hold the same with and without sources"

b build @npm//:packages/a/workspace @npm//:packages/b/workspace >"$work/build.log" 2>&1 \
  && [ "$("$node" -p 'const a = require(process.argv[1]); a.name + a.other()' "$(in_tree packages/a/index.js)")" = "ab" ] \
  && [ "$("$node" -p 'const b = require(process.argv[1]); b.name + b.other()' "$(in_tree packages/b/index.js)")" = "ba" ] \
  && files_of @npm//:packages/a/workspace | grep -q '/packages/b/node_modules/a$' \
  && files_of @npm//:packages/b/workspace | grep -q '/packages/a/node_modules/b$'
record $? "Workspace cycle: each workspace's target holds both workspaces, and requiring either from the other succeeds"
[ "$("$node" -p 'require(process.argv[1]).greeting()' "$(in_tree packages/a/index.js)" 2>/dev/null)" = "hello" ]
record $? "Linked directory: a workspace requires the link: directory it declares"

b clean >"$work/clean.log" 2>&1
b build @npm//:packages/c/workspace >"$work/build.log" 2>&1 \
  && [ -e "$(in_tree packages/c/index.js)" ] \
  && [ ! -e "$(in_tree packages/a/index.js)" ] \
  && ls "$(built)/.store" | grep -q '^right-' \
  && ! ls "$(built)/.store" | grep -q '^left-'
record $? "Only what the workspace reaches is built: from an empty output base, c's target builds the root's right and no copy or package only a reaches (a link: directory that is not a workspace is the root's, so every workspace holds it)"
files_of @npm//:packages/c/workspace | grep -q '/node_modules/right$' \
  && files_of @npm//:packages/c/workspace | grep -q '/package.json$'
record $? "Root files: a workspace's target holds the root's files and dependencies"

b build @npm//:packages/a/workspace @npm//:packages/c/workspace >"$work/build.log" 2>&1
printf 'exports.name = "c, edited";\n' >"$p/packages/c/index.js"
b build @npm//:packages/a/workspace --execution_log_json_file="$work/exec-a.json" >"$work/build.log" 2>&1 \
  && ! grep -q 'YarnCopySources' "$work/exec-a.json" \
  && b build @npm//:packages/c/workspace --execution_log_json_file="$work/exec-c.json" >"$work/build.log" 2>&1 \
  && grep -q 'YarnCopySources' "$work/exec-c.json"
record $? "Edit to one workspace: a target that does not reach it copies nothing, and the edited workspace's own target copies again"

echo
echo "# sources the install cannot place"

# Each case points sources at a filegroup of its own, then back.
refused() {
  printf '\nfilegroup(\n    name = "bad",\n    srcs = [%s],\n    visibility = ["%s"],\n)\n' "$1" "$2" >>"$p/BUILD.bazel"
  sources '"//proj:bad"'
  ! b build @npm//:packages/a/workspace >"$work/build.log" 2>&1
  local status=$?
  edit "$p/BUILD.bazel" "(s) => s.slice(0, s.indexOf('\\nfilegroup(\\n    name = \"bad\"'))"
  sources '"//proj:sources"'
  return $status
}
mkdir -p "$p/packages/a/node_modules" "$p/.yarn" || die "creating the stray directories failed"
printf 'x\n' >"$p/packages/a/node_modules/stray.js"
printf 'x\n' >"$p/.yarn/stray.js"

refused '"//:outside.txt"' //visibility:public && log_has "outside.txt is outside the project at //proj"
record $? "Source outside the project: a file outside the project's directory is named"
refused '"@nodejs//:node_bin"' //visibility:public && log_has "is in another repository than the project"
record $? "Source outside the project: a file in another repository is named"
refused '"packages/a/node_modules/stray.js"' //visibility:public && log_has "proj/packages/a/node_modules/stray.js is under a node_modules or .yarn directory"
record $? "Source outside the project: a file under node_modules is named"
refused '".yarn/stray.js"' //visibility:public && log_has "proj/.yarn/stray.js is under a node_modules or .yarn directory"
record $? "Source outside the project: a file under .yarn is named"
refused '":twice"' //visibility:public && log_has "proj/packages/a/gen.js and proj/packages/a/gen.js are both at packages/a/gen.js in the project"
record $? "Two sources on one path: both are named"
refused '"packages/a/index.js"' //visibility:public && log_has "the link packages/a/node_modules/greeting points at vendor/greeting, which holds no file among \`sources\`"
record $? "Linked directory with no sources: the link is named"
refused '"packages/a/index.js"' //visibility:private && log_has "//proj:bad" && log_has "is not visible from"
record $? "Sources not visible: Bazel's visibility error names the sources target"

consumer_finish
