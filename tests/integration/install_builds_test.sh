#!/usr/bin/env bash
# Native modules: what an install that names packages for building does with
# them, and what it does when it names none. The registry's node-gyp is a
# stand-in (tests/fixture_registry/fixtures/node_gyp.js) that records what it
# was given and writes what a gyp build leaves; the real one runs in
# e2e/install. The consumer registers the `llvm` C/C++ toolchain, which builds
# for Linux from macOS too, so that only the ruleset keeps node-gyp on the
# platform it builds for. Where a package named for building is not built for
# the target platform, Bazel skips what needs it; where nothing registered can
# run the build, what needs it fails. What needs none builds in both cases. Run
# under 9.2.0 and, as install_builds_bazel_8_test, under 8.3.0.
#
# Usage: install_builds_test.sh <rlocation of the Bazel binary> <of Node.js>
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

linux=false
[ "$(uname -s)" = Linux ] && linux=true
case "$(uname -m)" in x86_64) cpu=x86_64 other=aarch64 ;; *) cpu=aarch64 other=x86_64 ;; esac

# Sets yarn.install's `build` in the consumer's MODULE.bazel; no argument
# removes it.
builds() {
  "$node" -e '
    const fs = require("fs"); const f = process.argv[1]; const v = process.argv[2];
    let s = fs.readFileSync(f, "utf8").replace(/    build = .*,\n/, "");
    if (v) s = s.replace("    yarnrc = \"//:.yarnrc.yml\",\n", "    yarnrc = \"//:.yarnrc.yml\",\n    build = " + v + ",\n");
    fs.writeFileSync(f, s);' "$ws/MODULE.bazel" "${1:-}" || die "setting build to ${1:-nothing} failed"
  if [ -n "${1:-}" ]; then grep -qF "    build = $1," "$ws/MODULE.bazel" || die "setting build to $1 failed"; fi
}
# The store directories of a package, by the name in their package.json.
stores_of() {
  local manifest
  for manifest in "$(built)"/.store/*/package/package.json "$(built)"/.store/*/node_modules/{*,@*/*}/package.json; do
    # A link there is a dependency, not the store directory's own package.
    if [ ! -f "$manifest" ] || [ -L "${manifest%/package.json}" ]; then continue; fi
    [ "$("$node" -p 'require(process.argv[1]).name' "$manifest")" = "$1" ] && echo "${manifest%/package.json}"
  done
}

printf '\nbazel_dep(name = "llvm", version = "0.8.27")\nbazel_dep(name = "platforms", version = "1.1.0")\nregister_toolchains("@llvm//toolchain:all")\n' >>"$ws/MODULE.bazel"
# llvm's runtime libraries need it on Bazel 8, as e2e/install/.bazelrc says.
printf 'common --experimental_cc_static_library\n' >>"$ws/.bazelrc"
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
    for cpu in ["aarch64", "x86_64"]
]

platform(
    name = "linux_riscv64",
    constraint_values = [
        "@platforms//cpu:riscv64",
        "@platforms//os:linux",
    ],
)

load(":stub_toolchain.bzl", "stub_toolchain")

# A Python toolchain that runs on macOS alone, for --extra_toolchains.
stub_toolchain(name = "stub")

toolchain(
    name = "python_on_macos",
    exec_compatible_with = ["@platforms//os:macos"],
    toolchain = ":stub",
    toolchain_type = "@@rules_python+//python:exec_tools_toolchain_type",
)
BUILD
cat >"$ws/stub_toolchain.bzl" <<'BZL'
stub_toolchain = rule(implementation = lambda ctx: [platform_common.ToolchainInfo()])
BZL

# native 1.0.0, patched, at the root; native 2.0.0 through native-user.
mkdir -p "$ws/patches"
printf -- '--- a/main.c\n+++ b/main.c\n@@ -1 +1,2 @@\n int main(void) { return 0; }\n+/* patched */\n' >"$ws/patches/native.patch"
project '"native": "patch:native@npm%3A1.0.0#~/patches/native.patch", "native-user": "1.0.0", "left": "1.0.0", "native-broken": "1.0.0", "native-unbound": "1.0.0", "native-aix-user": "1.0.0"'
# Workspace w depends on native-user too, so that its own target is one that
# holds a built package, and gives one to peerer as its peer, @fx/scoped;
# workspace plain reaches one only through the root.
edit "$ws/package.json" "(s) => s.replace('\"dependencies\"', '\"workspaces\": [\"packages/w\", \"packages/plain\"],\n  \"dependencies\"')"
mkdir -p "$ws/packages/w" "$ws/packages/plain" || die "creating the workspaces failed"
printf '{"name": "plain", "version": "1.0.0", "dependencies": {"left": "1.0.0"}}\n' >"$ws/packages/plain/package.json"
printf '{"name": "w", "version": "1.0.0", "dependencies": {"@fx/scoped": "npm:native@2.0.0", "@my/native": "npm:native@2.0.0", "native-user": "1.0.0", "peerer": "1.0.0"}}\n' >"$ws/packages/w/package.json"
printf '\nexports_files(["packages/w/package.json", "packages/plain/package.json"])\n\nfilegroup(\n    name = "sources",\n    srcs = ["package.json"] + glob(["packages/**"]),\n    visibility = ["//visibility:public"],\n)\n' >>"$ws/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s.replace('    yarnrc = \"//:.yarnrc.yml\",\n', '    yarnrc = \"//:.yarnrc.yml\",\n    sources = \"//:sources\",\n')"
grep -qF '"workspaces": ["packages/w", "packages/plain"]' "$ws/package.json" && grep -qF 'sources = "//:sources",' "$ws/MODULE.bazel" || die "adding workspace w failed"
lock && pin || fail_with "$last_log" "locking and pinning the project failed"

echo "# nothing named"

build
built_ok=$?
grep -q '^yarn_node_modules($' "$output_base/external/$npm_repo/BUILD.bazel" \
  && ! grep -q '^yarn_node_modules_built(' "$output_base/external/$npm_repo/BUILD.bazel"
plain_rule=$?
# What resolving a C/C++ or Python toolchain fetches: rules_cc's
# auto-configured toolchain (local_config_cc, not local_config_cc_toolchains,
# which only lists it and is fetched by any toolchain resolution), the
# repositories of the llvm toolchain registered on Linux (not llvm_version,
# which loading its registered toolchains reads), and an interpreter
# of rules_python's (python_3_<minor>_<platform>); and GNU make.
toolchains=$(ls "$output_base/external" | sed 's/\.marker$//' | sort -u | grep -E '\+local_config_cc$|\+python_3_[0-9]+_|^make\+|\+make_linux_|^llvm\+\+' | grep -v '^llvm++llvm+llvm_version$' || true)
[ "$built_ok" = 0 ] || cat "$work/build.log"
[ "$built_ok" = 0 ] && [ "$plain_rule" = 0 ] && [ -z "$toolchains" ]
record $? "Nothing named: the install uses yarn_node_modules, and building it fetches no Python, make or C/C++ toolchain${toolchains:+ (fetched: $toolchains)}"

echo "# refusals"

builds '["native-unbound"]'
! build && log_has "native-unbound@1.0.0 has no binding.gyp"
record $? "A named package without binding.gyp: fetching fails, naming it"

builds '["left"]'
! build && log_has "\`build\` names left, but yarn.lock entry left@npm:1.0.0 has no node-gyp dependency"
record $? "A named package without a locked node-gyp: fetching fails, naming it"

builds '["native-aix"]'
! build && log_has "\`build\` names native-aix, but Yarn installed no version of it" || { grep -E 'native-aix|ERROR' "$work/build.log" | head -20; false; }
record $? "A named package Yarn installs no version of: fetching fails, naming it"

# Whether a named package is built is Yarn's decision first: a project that
# disables its build (dependenciesMeta) has it refused with Yarn's reason.
meta='"dependenciesMeta": {"native-broken": {"built": false}},\n  '
edit "$ws/package.json" "(s) => s.replace('\"dependencies\"', '$meta\"dependencies\"')"
grep -qF '"native-broken": {"built": false}' "$ws/package.json" || die "disabling native-broken's build failed"
# Yarn records a workspace's dependenciesMeta in the lockfile.
lock || fail_with "$last_log" "locking the project with native-broken's build disabled failed"
builds '["native-broken"]'
! build && log_has "native-broken@1.0.0 cannot be built: native-broken@npm:1.0.0 lists build scripts, but its build has been explicitly disabled through configuration."
record $? "A named package whose build the project disables: fetching fails, with Yarn's reason"
# Yarn rewrites package.json as it locks, so the setting is removed as JSON.
edit "$ws/package.json" "(s) => { const m = JSON.parse(s); delete m.dependenciesMeta; return JSON.stringify(m, null, 2) + '\\n'; }"
! grep -qF 'dependenciesMeta' "$ws/package.json" || die "restoring native-broken's build failed"
lock || fail_with "$last_log" "locking the project again failed"

# Yarn would build a package for x64 alone for an x64 target and skip it for
# an arm64 one; the build does not choose among targets, so it is refused.
edit "$ws/package.json" "(s) => { const m = JSON.parse(s); m.dependencies['native-x64'] = '1.0.0'; return JSON.stringify(m, null, 2) + '\\n'; }"
architectures '{"os": ["linux"], "cpu": ["x64", "arm64"], "libc": ["glibc"]}'
lock && pin || fail_with "$last_log" "locking and pinning the project with native-x64 failed"
builds '["native-x64"]'
! build && log_has "native-x64@1.0.0 is not compatible with every architecture the install supports (not with linux-arm64-glibc)"
record $? "A named package for some of the supported architectures only: fetching fails, naming it and the others"
edit "$ws/package.json" "(s) => { const m = JSON.parse(s); delete m.dependencies['native-x64']; return JSON.stringify(m, null, 2) + '\\n'; }"
! grep -qF 'native-x64' "$ws/package.json" || die "removing native-x64 failed"
architectures '{}'
lock && pin || fail_with "$last_log" "locking and pinning the project again failed"

echo "# where a build cannot run"

builds '["native"]'
# refused <what> <reason> <flag>...: what reaches no native package builds, and
# each target that holds one fails with the reason.
refused() {
  local what=$1 reason=$2 status=0 target
  shift 2
  b build "$@" @npm//:node_modules/left >"$work/build.log" 2>&1
  record $? "$what: a package that reaches no native one builds, from an install that names some for building"
  for target in @npm//:node_modules @npm//:node_modules/native-user @npm//:packages/w/workspace; do
    ! b build "$@" "$target" >"$work/build.log" 2>&1 && grep -qE "native@[12]\.0\.0 is named for building, $reason" "$work/build.log" || { echo "$target"; status=1; }
  done
  record "$status" "$what: each target that holds a package named for building fails, naming the package, the platform and what to do"
}

# Targets of the consumer's, one for each kind of target the install can have
# that reaches a package named for building, and others. A
# workspace's holds the root's dependencies too, so while the root has a native
# package each workspace reaches it.
mkdir -p "$ws/reaches"
cat >"$ws/reaches/BUILD.bazel" <<'BUILD'
[
    filegroup(
        name = name,
        srcs = ["@npm//:" + target],
    )
    for name, target in {
        "dependency": "node_modules/native",
        "dependent": "node_modules/native-user",
        "everything": "node_modules",
        "other": "node_modules/left",
        "other_workspace": "packages/plain/workspace",
        "peer": "packages/w/node_modules/peerer",
        "scope": "packages/w/node_modules/@my",
        "workspace": "packages/w/workspace",
    }.items()
]
BUILD
# skips <what> <the targets that reach a native package> <those that do not>
# <flag>...: a wildcard builds the second and skips the first; one asked for by
# name is refused.
skips() {
  local what=$1 reaching=$2 others=$3 target status=0
  shift 3
  # One line for each target, which Bazel otherwise leaves out of more than one.
  b build --show_result=100 "$@" //reaches/... >"$work/build.log" 2>&1 || { cat "$work/build.log"; status=1; }
  for target in $reaching; do
    grep -q "^Target //reaches:$target was skipped\$" "$work/build.log" || { echo "//reaches:$target was not skipped"; status=1; }
  done
  for target in $others; do
    ! grep -q "^Target //reaches:$target was skipped\$" "$work/build.log" || { echo "//reaches:$target was skipped"; status=1; }
  done
  record "$status" "$what: a wildcard skips each target that reaches a package named for building, and builds the others"
  ! b build "$@" //reaches:workspace >"$work/build.log" 2>&1 \
    && log_has "Target //reaches:workspace is incompatible and cannot be built, but was explicitly requested" \
    && log_has "@@$npm_repo//:packages/w/workspace"
  record $? "$what: one asked for by name is refused, naming the install's target that is for Linux alone"
}
reaching="dependency dependent everything other_workspace peer scope workspace"
skips "A target that is not Linux" "$reaching" other "--platforms=//:macos_$cpu"
skips "A Linux target of a CPU no package is built for" "$reaching" other "--platforms=//:linux_riscv64"
refused "A Linux target of another CPU than the host's" "which is done on the operating system and CPU it is for, and for the target platform, @@//:linux_$other, no registered execution platform is .*\. Build it on a Linux host" "--platforms=//:linux_$other"
$linux || refused "A Linux target whose only Linux executor has another CPU" "which is done on the operating system and CPU it is for, and for the target platform, @@//:linux_$cpu, no registered execution platform is .*\. Build it on a Linux host" "--platforms=//:linux_$cpu" "--extra_execution_platforms=@platforms//host,//:linux_$other"
refused "A Linux executor with no Python toolchain" "and no Python toolchain is registered that runs on Linux on the CPU of the target platform, @@//:linux_$cpu, and builds for it" "--platforms=//:linux_$cpu" "--extra_execution_platforms=@platforms//host,//:linux_$cpu" "--@@rules_python+//python/config_settings:exec_tools_toolchain=disabled"
$linux || refused "A Linux executor with no Python toolchain, after a macOS one with it" "which is done on the operating system and CPU it is for, and for the target platform, @@//:linux_$cpu, no registered execution platform is .* with C/C\+\+ and Python toolchains that run there" "--platforms=//:linux_$cpu" "--extra_execution_platforms=//:macos_$cpu,//:linux_$cpu" "--@@rules_python+//python/config_settings:exec_tools_toolchain=disabled" "--extra_toolchains=//:python_on_macos"

# With no C/C++ toolchain at all: llvm's is not registered, and rules_cc looks for
# none on the host.
cp "$ws/MODULE.bazel" "$work/module.saved" && edit "$ws/MODULE.bazel" "(s) => s.replace('register_toolchains(\"@llvm//toolchain:all\")\n', '')"
! grep -qF '@llvm//toolchain' "$ws/MODULE.bazel" || die "leaving the llvm toolchain out failed"
refused "No C/C++ toolchain" "and no C/C\+\+ toolchain is registered that runs on Linux on the CPU of the target platform, @@//:linux_$cpu, and builds for it" "--platforms=//:linux_$cpu" "--extra_execution_platforms=@platforms//host,//:linux_$cpu" "--repo_env=BAZEL_DO_NOT_DETECT_CPP_TOOLCHAIN=1"
cp "$work/module.saved" "$ws/MODULE.bazel" || die "restoring the llvm toolchain failed"

# The other platforms come first, as a macOS host with a Linux remote executor
# may have them, and the toolchain builds for Linux on each.
case "$cpu" in x86_64) node_cpu=amd64 ;; *) node_cpu=arm64 ;; esac
b aquery "--platforms=//:linux_$cpu" "--extra_execution_platforms=//:macos_$cpu,//:linux_$other,//:linux_$cpu" 'mnemonic("Yarn(NodeGyp|RefuseNativeBuild)", deps(@npm//:node_modules))' >"$work/build.log" 2>&1
[ "$(grep -c '^  Mnemonic: YarnNodeGyp$' "$work/build.log")" = 2 ] && [ "$(grep -c "^  Execution platform: //:linux_$cpu\$" "$work/build.log")" = 2 ] \
  && [ "$(grep -A1 '^  Command Line: (exec [^ ]*/build\.sh ' "$work/build.log" | grep -cE "^ +[^ ]*nodejs_linux_$node_cpu/")" = 2 ]
record $? "A Linux executor registered after others: node-gyp runs on it, with its Node.js"

# GNU make comes with the toolchain that says where a build runs: a pinned
# binary, or the one of a toolchain the consumer registers. Nothing builds or
# configures one. A platform of musl, which that binary does not run on, says so
# with the ruleset's own constraint, and is not taken for one of glibc.
mkdir -p "$ws/own"
printf '#!/bin/sh\nexit 1\n' >"$ws/own/own_make" && chmod +x "$ws/own/own_make" || die "writing own_make failed"
case "$cpu" in x86_64) arch=x64 ;; *) arch=arm64 ;; esac
cat >"$ws/own/BUILD.bazel" <<BUILD
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_native_build_toolchain")

yarn_native_build_toolchain(
    name = "own",
    arch = "$arch",
    make = "own_make",
)

[
    toolchain(
        name = "on_" + libc,
        exec_compatible_with = constraints,
        target_compatible_with = constraints,
        toolchain = ":own",
        toolchain_type = "@parkrevil_rules_yarn//yarn/native:toolchain_type",
    )
    for libc, constraints in {
        libc: [
            "@parkrevil_rules_yarn//yarn/native:" + libc,
            "@platforms//cpu:$cpu",
            "@platforms//os:linux",
        ]
        for libc in ["glibc", "musl"]
    }.items()
]

platform(
    name = "musl",
    constraint_values = [
        "@parkrevil_rules_yarn//yarn/native:musl",
        "@platforms//cpu:$cpu",
        "@platforms//os:linux",
    ],
)
BUILD
# makes <flag>...: how many actions run node-gyp, then each make they take.
makes() {
  b aquery "$@" 'mnemonic("Yarn(NodeGyp|RefuseNativeBuild)", deps(@npm//:node_modules))' >"$work/build.log" 2>&1 || { cat "$work/build.log"; return 1; }
  grep -c '^  Mnemonic: YarnNodeGyp$' "$work/build.log"
  sed -n 's/^  Inputs: \[\(.*\)\]$/\1/p' "$work/build.log" | tr ',' '\n' | sed 's/^ *//' | grep -E '/(own_)?make$' | sed 's|^external/[^/]*make_linux_|make_linux_|' | sort -u
}
# pinned <flag>...: whether the builds are told that their make is the pinned one,
# which build.js names musl for if it does not run.
pinned() {
  local contents
  b aquery "$@" --include_file_write_contents 'mnemonic("FileWrite", deps(@npm//:node_modules))' >"$work/build.log" 2>&1 || { cat "$work/build.log"; return 1; }
  sed -n 's/^  FileWriteContents: \[\(.*\)\]$/\1/p' "$work/build.log" | while read -r contents; do
    printf '%s' "$contents" | base64 --decode | grep -o '"pinnedMake":[a-z]*'
  done | sort -u
}
# is <expected> <found>
is() { [ "$2" = "$1" ] || { printf 'expected:\n%s\nfound:\n%s\n' "$1" "$2"; return 1; }; }
on_linux=("--platforms=//:linux_$cpu" "--extra_execution_platforms=@platforms//host,//:linux_$cpu")
is "2
make_linux_$arch/package/bin/make" "$(makes "${on_linux[@]}")" && is '"pinnedMake":true' "$(pinned "${on_linux[@]}")"
record $? "GNU make: node-gyp takes the pinned binary for the platform it runs on"
b cquery "${on_linux[@]}" 'deps(@npm//:node_modules)' >"$work/build.log" 2>&1 \
  && grep -q 'make_linux_' "$work/build.log" && ! grep -E 'rules_cc_autoconf|@@make\+' "$work/build.log" | head -3 | grep .
record $? "GNU make: an install with a native build reaches nothing that builds or configures one"
is "2
own/own_make" "$(makes "${on_linux[@]}" --extra_toolchains=//own:on_glibc)" \
  && is '"pinnedMake":false' "$(pinned "${on_linux[@]}" --extra_toolchains=//own:on_glibc)"
record $? "GNU make: that of a toolchain the consumer registers is taken for the pinned one"
on_musl=("--platforms=//own:musl" "--extra_execution_platforms=@platforms//host,//own:musl")
refused "A Linux executor of musl" "which is done on the operating system and CPU it is for, and for the target platform, @@//own:musl, no registered execution platform is Linux with glibc .* register a yarn_native_build_toolchain" "${on_musl[@]}"
is "2
own/own_make" "$(makes "${on_musl[@]}" --extra_toolchains=//own:on_musl)"
record $? "A Linux executor of musl: node-gyp runs on it with the make of a toolchain registered for it"

# The root without its native packages: those of one workspace skip no other.
cp "$ws/package.json" "$work/package.saved" && cp "$ws/yarn.lock" "$work/lock.saved" && cp "$ws/pins.json" "$work/pins.saved" || die "saving the project failed"
edit "$ws/package.json" "(s) => { const m = JSON.parse(s); m.dependencies = {left: '1.0.0'}; delete m.resolutions; return JSON.stringify(m, null, 2) + '\\n'; }"
edit "$ws/reaches/BUILD.bazel" "(s) => s.replace(/.*\"(dependency|dependent)\": .*\\n/g, '')"
lock && pin || fail_with "$last_log" "locking and pinning the project without the root's native packages failed"
skips "A native package of one workspace alone, for a target that is not Linux" "everything peer scope workspace" "other other_workspace" "--platforms=//:macos_$cpu"
cp "$work/package.saved" "$ws/package.json" && cp "$work/lock.saved" "$ws/yarn.lock" && cp "$work/pins.saved" "$ws/pins.json" || die "restoring the project failed"

if ! $linux; then
  builds
  consumer_finish
  exit
fi

echo "# builds"

builds '["native"]'
build
built_ok=$?
stores=$(stores_of native)
all() { local s; for s in $stores; do "$@" "$s" || return 1; done; }
# A store directory is there whether or not it was built; the module says it was.
has_module() { [ -f "$1/build/Release/native.node" ]; }
[ "$built_ok" = 0 ] && [ "$(echo "$stores" | grep -c .)" = 2 ] && all has_module
record $? "Every installed version built: both versions of native, one patched, build"

field() { "$node" -p "const r = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); $2" "$1/build/Release/record.json" "${@:3}"; }

ran_node_gyp() { [ "$(field "$1" 'r.args[0] + " " + r.args.includes("--release")')" = "rebuild true" ]; }
no_mark() { [ ! -e "$1/prebuild-install-ran" ]; }
all ran_node_gyp && all no_mark
record $? "Install script not run: no prebuild-install mark, and node-gyp ran rebuild --release"

# Each tool runs, and is Bazel's: a path under the consumer's output base,
# where Bazel's toolchains and the action's inputs are, not the host's. The
# build resolves paths from its working directory, which has no links in it,
# so the output base is compared resolved too.
tools() {
  [ "$(field "$1" '[r.runs.python, r.runs.make, r.runs.makeOnPath, r.runs.cc, r.runs.cxx, r.nodedir.absolute, r.nodedir.commonGypi, r.npmConfig.length === 0].join(" ")')" = "true true true true true true true true" ] \
    && [ "$(field "$1" "const ob = process.argv[2] + '/'; const first = (v) => (v ?? '').split(' ')[0]; [r.env.NODE_GYP_FORCE_PYTHON, r.env.MAKE, first(r.env.CC), first(r.env.CXX), first(r.env.LINK), r.env.AR, ...(r.env.LDFLAGS ?? '').split(' ')].filter((p) => !p.startsWith(ob)).join(' ')" "$(realpath "$output_base")")" = "" ] \
    && [ -n "$(field "$1" "r.env.LDFLAGS")" ]
}
all tools
record $? "node-gyp got Bazel's Python, make, which is the first on PATH too, and C/C++ toolchain and its C++ runtime, all under the output base, a node dir with common.gypi, and no npm_config_* variable"

products() {
  [ -f "$1/build/Release/native.node" ] && [ -f "$1/build/Release/lib.target/libshared.so" ] \
    && [ ! -e "$1/build/Release/obj" ] && [ ! -e "$1/build/Release/sqlite3.a" ] && [ ! -e "$1/build/Release/obj.target" ] && [ ! -e "$1/build/Release/.deps" ] \
    && [ ! -e "$1/build/Makefile" ] && [ ! -e "$1/build/config.gypi" ] && [ ! -e "$1/build/binding.Makefile" ] \
    && ! ls "$1"/build/*.mk >/dev/null 2>&1 && [ ! -e "$1/build/deps" ]
}
all products
record $? "Only products kept: build/Release keeps the module and the shared library, not object files, static libraries, dependency files or Makefiles, nested ones included"

patched=false
for s in $stores; do grep -q 'patched' "$s/main.c" && [ -f "$s/build/Release/native.node" ] && patched=true; done
$patched
record $? "The patched version is the one built"

loads() { [ "$("$node" -p "require(process.argv[1])" "$(built)/$1" 2>&1)" = "built native@$2" ] || { echo "requiring $1 did not give native@$2"; return 1; }; }
# Each target, on its own, holds a native store directory and no unbuilt one.
holds() {
  local target
  for target in @npm//:node_modules @npm//:node_modules/native @npm//:node_modules/native-user @npm//:packages/w/workspace; do
    b cquery --output=files "$target" >"$work/files.log" 2>"$work/build.log" || { cat "$work/build.log"; return 1; }
    grep -q '/node_modules/.store/native-' "$work/files.log" && ! grep -q '/_rules_yarn/' "$work/files.log" \
      || { echo "$target:"; cat "$work/files.log"; return 1; }
  done
}
loads native 1.0.0 && loads native-user 2.0.0 \
  && { b build @npm//:node_modules/native-user >"$work/build.log" 2>&1 || { cat "$work/build.log"; false; }; } \
  && { b build @npm//:packages/w/workspace >"$work/build.log" 2>&1 || { cat "$work/build.log"; false; }; } \
  && loads native-user 2.0.0 && holds
record $? "Every target holds the built package: the root's link, a dependent's link, the dependent's own target and a workspace's target, none of them the unbuilt one"

! b build --extra_toolchains=//own:on_glibc @npm//:node_modules/native >"$work/build.log" 2>&1 \
  && log_has "the make of the native build toolchain, " && log_has "own/own_make, does not run here" \
  && log_has "a yarn_native_build_toolchain registered in place of the ruleset's" && ! log_has "likely cause"
record $? "A consumer's make that does not run: the build fails, naming it and not musl, and takes no other"

builds '["native", "native-broken"]'
! build && log_has "building native-broken@1.0.0: node-gyp failed" && log_has "asks the build to fail"
record $? "Build failure: the build fails, naming the package and with node-gyp's output"

builds
consumer_finish
