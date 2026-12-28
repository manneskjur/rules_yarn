#!/usr/bin/env bash
# yarn.install's targets, one per direct dependency: building one builds only
# its package's directory, a package in a cycle brings the other, a scope's
# target holds its packages, a sandboxed action can use a cycle's links, and a
# target built for a platform the install left a package out for fails.
#
# Usage: install_targets_test.sh <rlocation of the Bazel binary> <of Node.js>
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

project '"left": "1.0.0", "@fx/scoped": "1.0.0", "@fx/other": "1.0.0", "tool": "1.0.0", "right": "2.0.0", "cyc-a": "1.0.0", "by-libc": "1.0.0"'
lock && pin || fail_with "$last_log" "locking and pinning the project failed"

echo "# a target per direct dependency"

# The store packages bazel-bin holds, by name, after the outputs were removed
# and one target was built.
built_alone() {
  b clean >"$work/clean.log" 2>&1 || return 1
  b build "$1" >"$work/build.log" 2>&1 || return 1
  ls "$(built)/.store" | sed 's/-npm-.*//' | LC_ALL=C sort | paste -sd, -
}
[ "$(built_alone @npm//:node_modules/left)" = "left" ]
record $? "Only the dependency's packages are built: building one direct dependency's target builds its package's directory and no other's"
[ "$(built_alone @npm//:node_modules/cyc-a)" = "cyc-a,cyc-b" ] \
  && [ "$(NODE_PATH="$(built)" "$node" -p 'const fs = require("fs"); const a = require("cyc-a"); a.other() + require(require.resolve("cyc-b", {paths: [fs.realpathSync(require.resolve("cyc-a"))]})).other()' 2>/dev/null)" = "ba" ]
record $? "Dependency cycle: the target of a package in a cycle holds both packages, and requiring it succeeds"
[ "$(built_alone @npm//:node_modules/@fx)" = "@fx-other,@fx-scoped" ]
record $? "Scope: the scope's target holds both of its packages"

echo
echo "# a cycle in a sandboxed action"

# Two packages that link to each other, used from a sandboxed action: each
# store package's own node_modules holds a link to the other, and a file with a
# colon in its name survives.
cp "$fixtures/cycle_probe.js" "$ws/" || die "copying the cycle probe failed"
cat >>"$ws/BUILD.bazel" <<'BUILD'

genrule(
    name = "cycle",
    srcs = [
        "cycle_probe.js",
        "@npm//:node_modules",
    ],
    outs = ["cycle.txt"],
    cmd = "$(execpath @nodejs//:node_bin) $(execpath cycle_probe.js) $(execpaths @npm//:node_modules) $@",
    tools = ["@nodejs//:node_bin"],
)
BUILD
# The host's own sandbox, named: `sandboxed` also names processwrapper-sandbox,
# which Bazel falls back to where the real one cannot run (SandboxModule.java
# at 9.2.0, lines 288-345), and would hide a sandbox that does not run nested.
case "$(uname)" in
  Linux) sandbox=linux-sandbox ;;
  Darwin) sandbox=darwin-sandbox ;;
  *) die "no sandbox is known for $(uname)" ;;
esac
b build //:cycle --spawn_strategy="$sandbox" >"$work/build.log" 2>&1
cycled=$?
links_ok=1
for pair in "cyc-a:cyc-b" "cyc-b:cyc-a"; do
  from=${pair%%:*} to=${pair##*:}
  target=$(readlink "$(ls -d "$(built)"/.store/"$from"-npm-*/node_modules/"$to")" 2>/dev/null)
  # The link is relative: ../../<slug>/node_modules/<name>, inside .store.
  case "$target" in ../../"$to"-npm-*/node_modules/"$to") ;; *) links_ok=0 ;; esac
done
[ "$cycled" = 0 ] && [ "$links_ok" = 1 ] && [ "$(cat "$bazel_bin/cycle.txt")" = "b a colon true" ]
record $? "A dependency cycle: each store package links to the other, and a sandboxed action reads both links, requires through them and reads col:on.js"

echo
echo "# a platform the install does not name"

# `tool` has an optional package for each of Linux and macOS on x64 and arm64,
# `by-libc` one for each libc on Linux.
printf '\nbazel_dep(name = "platforms", version = "1.1.0")\n' >>"$ws/MODULE.bazel"
cat >>"$ws/BUILD.bazel" <<'BUILD'

[
    platform(
        name = "{}_{}".format(os, cpu),
        constraint_values = [
            "@platforms//cpu:" + cpu,
            "@platforms//os:" + os,
        ],
    )
    for os in ["linux", "macos"]
    for cpu in ["aarch64", "riscv64", "x86_64"]
]

platform(name = "unsaid")

platform(
    name = "linux_alone",
    constraint_values = ["@platforms//os:linux"],
)

load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run")

filegroup(
    name = "sources",
    srcs = ["package.json"],
    visibility = ["//visibility:public"],
)

yarn_run(
    name = "written",
    outs = ["written.txt"],
    script = "write",
    workspace = "@npm//:workspace",
)
BUILD
edit "$ws/package.json" "(s) => JSON.stringify({...JSON.parse(s), scripts: {write: 'echo written > written.txt'}}, null, 2) + '\\n'"
edit "$ws/MODULE.bazel" "(s) => s.replace('    supported_architectures', '    sources = \"//:sources\",\\n    supported_architectures')"
case "$("$node" -p 'process.platform + "-" + process.arch')" in
  linux-*) other=macos_x86_64 other_node=darwin-x64 ;;
  darwin-*) other=linux_x86_64 other_node=linux-x64 ;;
  *) die "no platform is known that is not this host's" ;;
esac

for_platform() { b build --platforms="//:$1" "${@:2}" >"$work/build.log" 2>&1; }
# With --keep_going, so that of several left out packages each is reported.
left_out() { # <platform> <Node.js's name for it> <target>...
  ! for_platform "$1" --keep_going "${@:3}" && log_has "tool-$2@npm:1.0.0 is for the target platform, @@//:$1, and the install left it out: in its \`supported_architectures\`, name ${2%-*} in \`os\`" && log_has " ${2#*-} in \`cpu\`"
}
left_out "$other" "$other_node" @npm//:node_modules/tool
record $? "A platform the install does not name: a dependency's target that holds a package for it fails, naming the package, the platform and supported_architectures"
left_out "$other" "$other_node" @npm//:node_modules
record $? "... and so does the whole tree"
left_out "$other" "$other_node" //:written
record $? "... and a package script's action, wherever it runs, whose workspace holds the package"
for_platform "$other" @npm//:node_modules/left @npm//:node_modules/@fx @npm//:node_modules/cyc-a
record $? "... and a dependency that has none builds"
for_platform macos_riscv64 @npm//:node_modules
record $? "A platform no left out package is for: the whole tree builds"
! for_platform unsaid @npm//:node_modules/tool && log_has " was left out of the install, and rules_yarn cannot tell whether the target platform, @@//:unsaid, needs it: the platform has no \`os\` and no \`cpu\` constraint of @platforms that rules_yarn has a name for"
record $? "A platform with no os or cpu constraint: a target that holds a left out package fails, naming the platform and what it lacks"
! for_platform linux_alone @npm//:node_modules/tool && log_has "@@//:linux_alone, needs it: the platform has no \`cpu\` constraint"
record $? "... and so for one with an os alone"
for_platform unsaid @npm//:node_modules/left @npm//:node_modules/@fx
record $? "... and what holds no left out package builds"

architectures '{"cpu": ["current", "x64"], "os": ["current", "darwin", "linux"], "libc": ["glibc"]}'
for_platform "$other" //:written @npm//:node_modules
record $? "That platform named beside the host's: the script and the whole tree build"

architectures '{"cpu": ["x64"], "os": ["linux"], "libc": []}'
! for_platform linux_x86_64 @npm//:node_modules/by-libc && log_has "by-libc-" && log_has "the install left it out: in its \`supported_architectures\`, name the platform's libc in \`libc\`"
record $? "Linux named without a libc, as a Mac's is: a package for Linux on each libc fails, saying to name the libc alone"
for_platform linux_x86_64 @npm//:node_modules/tool
record $? "... and one for Linux on any builds"

architectures '{"cpu": ["x64"], "os": ["linux"], "libc": ["glibc"]}'
for_platform linux_x86_64 @npm//:node_modules && [ "$(cat "$(store tool-linux-x64-npm)/binary.txt")" = linux-x64 ] && [ ! -e "$(store by-libc-musl-npm)/index.js" ]
record $? "A platform the install names, with one libc of two: the whole tree builds, without the other libc's package"
left_out macos_aarch64 darwin-arm64 @npm//:node_modules/tool
record $? "... and one it does not name fails, the host's own included"
for_platform linux_aarch64 @npm//:node_modules/by-libc
record $? "... but not for a package left out for its libc alone"

# `elsewhere` is for every system but Linux.
project '"elsewhere-user": "1.0.0"'
architectures '{"cpu": ["x64"], "os": ["darwin", "linux"], "libc": ["glibc"]}'
lock && pin || fail_with "$last_log" "locking and pinning the package that excludes Linux failed"
! for_platform macos_x86_64 @npm//:node_modules && log_has "elsewhere@npm:1.0.0 is for the target platform, @@//:macos_x86_64, and the install left it out" && log_has "so no install for both has it"
record $? "A package that excludes one of two named systems, which Yarn leaves out for the other too: a target that holds it fails for the other, saying so"
for_platform linux_x86_64 @npm//:node_modules
record $? "... and builds for the one it excludes"

consumer_finish
