#!/usr/bin/env bash
# Package scripts: a workspace's package.json scripts run through Yarn as
# actions (yarn_run) and tests (yarn_run_test) over the workspace's target.
# Each case is a scenario of the yarn-execution spec's "Package scripts"
# requirement; the cross-workspace type check runs in e2e/install, which
# installs TypeScript. The project is in `proj/`, each workspace that runs
# scripts a package of its own.
#
# Usage: run_scripts_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The project: the root depends on `right`; workspace `a` on workspace `b`, on
# `left`, on `tool` (whose bin is fx-tool) and on `vendor/greeting` through
# `link:`; `c` is a workspace `a` does not reach.
p="$ws/proj"
a="$p/packages/a"
mkdir -p "$a" "$p/packages/b" "$p/packages/c" "$p/vendor/greeting" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
cat >"$p/package.json" <<'JSON'
{
  "name": "scenario",
  "private": true,
  "packageManager": "yarn@4.18.0",
  "workspaces": ["packages/*"],
  "dependencies": {"right": "1.0.0"},
  "scripts": {"root": "echo \"$npm_package_name at the root\" > root-out.txt"}
}
JSON
printf '{"from": "the root"}\n' >"$p/root.json"
cat >"$a/package.json" <<'JSON'
{
  "name": "a",
  "version": "1.0.0",
  "dependencies": {"b": "workspace:*", "left": "1.0.0", "tool": "1.0.0", "greeting": "link:../../vendor/greeting"},
  "scripts": {
    "env": "echo \"$npm_package_name $npm_lifecycle_event $CI\" > env.txt && fx-tool >> env.txt && yarn --version >> env.txt",
    "resolve": "node resolve.js > resolve.txt",
    "build": "node build.js",
    "other": "yarn workspace c run hello > other.txt && (yarn workspace c run uses-file >> other.txt 2>&1 || echo 'uses-file failed' >> other.txt) && yarn workspaces list --json >> other.txt",
    "host": "node host.js > host.txt",
    "host-check": "node host.js check",
    "fail": "echo failing-output && exit 3",
    "ci": "node -e \"process.exit(process.env.CI === 'true' ? 0 : 1)\"",
    "link-out": "mkdir linked && ln -s ../index.js linked/alias"
  }
}
JSON
printf 'exports.name = "a";\n' >"$a/index.js"
cat >"$a/resolve.js" <<'JS'
// Requires, from one of the workspace's own files, a workspace dependency, a
// link: directory, a package only the root depends on and a root file, and
// says whether each project directory's real path is inside the project root.
const fs = require("fs");
const root = fs.realpathSync(process.env.PROJECT_CWD);
const where = (request) => (fs.realpathSync(require.resolve(request)).startsWith(root + "/") ? "inside" : "outside");
console.log(`b ${require("b").name} ${where("b")}`);
console.log(`greeting ${require("greeting")} ${where("greeting")}`);
console.log(`right ${require("right")}`);
console.log(`root ${require("../../root.json").from}`);
JS
cat >"$a/build.js" <<'JS'
const fs = require("fs");
fs.writeFileSync("gen.txt", "generated\n");
fs.mkdirSync("out/sub", {recursive: true});
fs.writeFileSync("out/sub/x.txt", "in a directory\n");
fs.mkdirSync("out/bin");
fs.writeFileSync("out/bin/tool", "#!/bin/sh\n", {mode: 0o755});
JS
cat >"$a/host.js" <<'JS'
// What the script sees of the host: the variables the host's environment
// sets, and the registry Yarn would use, which a host's .yarnrc.yml sets.
// Given `check`, it fails if any of them reached it.
const {execSync} = require("child_process");
const registry = execSync("yarn config get npmRegistryServer", {encoding: "utf8"}).trim();
console.log(`YARN_ENABLE_NETWORK=${process.env.YARN_ENABLE_NETWORK} COREPACK_ROOT=${process.env.COREPACK_ROOT ?? "unset"}`);
console.log(`npmRegistryServer=${registry}`);
if (process.argv[2] === "check" && (process.env.YARN_ENABLE_NETWORK !== "0" || process.env.COREPACK_ROOT !== undefined || registry.includes("127.0.0.1:9"))) process.exit(1);
JS
printf '{"name": "b", "version": "1.0.0"}\n' >"$p/packages/b/package.json"
printf 'exports.name = "b";\n' >"$p/packages/b/index.js"
printf '{"name": "c", "version": "1.0.0", "scripts": {"hello": "echo hello from $npm_package_name", "uses-file": "node c.js"}}\n' >"$p/packages/c/package.json"
printf 'console.log("c.js ran");\n' >"$p/packages/c/c.js"
printf 'module.exports = "hello";\n' >"$p/vendor/greeting/index.js"

# A run given a stale install state: the install's, with another lockfile's
# checksum, through a wrapper of the workspace target's provider. Changing
# the install repository's own file would not do: Bazel fetches it again.
cat >"$a/stale.bzl" <<'BZL'
"""The install state of a workspace's target, and that target with another state."""

load("@parkrevil_rules_yarn//yarn/private/run:info.bzl", "YarnRunWorkspaceInfo")

def _state_of_impl(ctx):
    return [DefaultInfo(files = depset([ctx.attr.workspace[YarnRunWorkspaceInfo].install_state]))]

state_of = rule(
    implementation = _state_of_impl,
    attrs = {"workspace": attr.label(providers = [YarnRunWorkspaceInfo])},
)

def _with_state_impl(ctx):
    info = ctx.attr.workspace[YarnRunWorkspaceInfo]
    fields = {name: getattr(info, name) for name in dir(info) if name not in ["to_json", "to_proto"]}
    fields["install_state"] = ctx.file.state
    return [YarnRunWorkspaceInfo(**fields)]

with_state = rule(
    implementation = _with_state_impl,
    attrs = {
        "state": attr.label(allow_single_file = True),
        "workspace": attr.label(providers = [YarnRunWorkspaceInfo]),
    },
)
BZL
cat >"$a/stale.js" <<'JS'
const fs = require("fs"), v8 = require("v8");
const state = v8.deserialize(fs.readFileSync(process.argv[2]));
state.lockFileChecksum = "0".repeat(128);
fs.writeFileSync(process.argv[3], v8.serialize(state));
JS
cat >"$p/BUILD.bazel" <<'BUILD'
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run")

exports_files(["package.json", ".yarnrc.yml", "pins.json", "yarn.lock"])

# A glob does not cross into a workspace's package; its files come from there.
filegroup(
    name = "sources",
    srcs = ["package.json", "root.json"] + glob(["vendor/**"]) + [
        "//proj/packages/a:files",
        "//proj/packages/b:files",
        "//proj/packages/c:files",
    ],
    visibility = ["//visibility:public"],
)

yarn_run(
    name = "root_out",
    outs = ["root-out.txt"],
    script = "root",
    workspace = "@npm//:workspace",
)

# In the root's package, running a's script.
yarn_run(
    name = "misplaced",
    outs = ["x.txt"],
    script = "env",
    tags = ["manual"],
    workspace = "@npm//:packages/a/workspace",
)
BUILD
files_target='exports_files(["package.json"])\n\nfilegroup(\n    name = "files",\n    srcs = glob(["**"], exclude = ["BUILD.bazel"]),\n    visibility = ["//proj:__pkg__"],\n)\n'
for w in b c; do
  printf "$files_target" >"$p/packages/$w/BUILD.bazel"
done
printf 'load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run", "yarn_run_test")\n\n' >"$a/BUILD.bazel"
printf "$files_target" >>"$a/BUILD.bazel"
cat >>"$a/BUILD.bazel" <<'BUILD'

W = "@npm//:packages/a/workspace"

yarn_run(name = "env", outs = ["env.txt"], script = "env", workspace = W)

yarn_run(name = "resolve", outs = ["resolve.txt"], script = "resolve", workspace = W)

yarn_run(name = "build", outs = ["gen.txt"], out_dirs = ["out"], script = "build", workspace = W)

yarn_run(name = "other", outs = ["other.txt"], script = "other", workspace = W)

yarn_run(name = "host", outs = ["host.txt"], script = "host", workspace = W)

load(":stale.bzl", "state_of", "with_state")

state_of(name = "state", tags = ["manual"], workspace = W)

genrule(
    name = "stale_state",
    srcs = [":state"],
    outs = ["stale_state.bin"],
    cmd = "$(execpath @nodejs//:node_bin) $(execpath stale.js) $< $@",
    tags = ["manual"],
    tools = ["stale.js", "@nodejs//:node_bin"],
)

with_state(name = "stale_workspace", state = ":stale_state", tags = ["manual"], workspace = W)

yarn_run(name = "stale", outs = ["never.txt"], script = "resolve", tags = ["manual"], workspace = ":stale_workspace")

yarn_run(name = "link_out", out_dirs = ["linked"], script = "link-out", tags = ["manual"], workspace = W)

yarn_run_test(name = "fail_test", script = "fail", tags = ["manual"], workspace = W)

yarn_run_test(name = "ci_test", script = "ci", tags = ["manual"], workspace = W)

yarn_run_test(name = "ci_off_test", ci = False, script = "ci", tags = ["manual"], workspace = W)

yarn_run_test(name = "host_test", script = "host-check", tags = ["manual"], workspace = W)

# Refused at analysis.
yarn_run(name = "bad_script", outs = ["x.txt"], script = "hello", tags = ["manual"], workspace = W)

yarn_run(name = "bad_up", outs = ["../x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_node_modules", outs = ["node_modules/x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_source", outs = ["index.js"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_package_json", out_dirs = ["dist/package.json"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_overlap", outs = ["o/x.txt"], out_dirs = ["o"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_extra", srcs = ["index.js"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_env", env = {"YARN_ENABLE_NETWORK": "1"}, outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_ci_env", env = {"CI": ""}, outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)
BUILD
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    sources = \"//proj:sources\",\n    workspaces = [\"//proj/packages/a:package.json\", \"//proj/packages/b:package.json\", \"//proj/packages/c:package.json\"],')"
grep -qF '//proj/packages/c:package.json' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"

last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin \
  || fail_with "$last_log" "locking and pinning the project failed"

out() { cat "$bazel_bin/proj/$1" 2>/dev/null; }
testlogs=$(b info bazel-testlogs 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find Bazel's bazel-testlogs"

echo "# scripts run"

b build //proj/packages/a:build >"$work/build.log" 2>&1 \
  && [ "$(out packages/a/gen.txt)" = generated ] \
  && [ "$(out packages/a/out/sub/x.txt)" = "in a directory" ] \
  && [ -x "$bazel_bin/proj/packages/a/out/bin/tool" ]
record $? "Script as an action: the declared file and directory hold what the script wrote, modes kept"

b build //proj/packages/a:env >"$work/build.log" 2>&1 \
  && [ "$(out packages/a/env.txt)" = "$(printf 'a env true\ntool cli\n4.18.0')" ]
record $? "Yarn's environment: the workspace's name, the script's name and CI=true; a dependency's binary runs; nested yarn is the install's Yarn"

b build //proj/packages/a:resolve >"$work/build.log" 2>&1 \
  && [ "$(out packages/a/resolve.txt)" = "$(printf 'b b inside\ngreeting hello inside\nright right 1\nroot the root')" ]
record $? "Resolution from copied files: a workspace dependency, a link: directory, a root-only package and a root file resolve; the project directories' real paths are inside the project root"

b build //proj/packages/a:other >"$work/build.log" 2>&1 \
  && other=$(out packages/a/other.txt) \
  && grep -qx 'hello from c' <<<"$other" \
  && log_has "Cannot find module '" && grep -q "Cannot find module '.*/project/packages/c/c\.js'" "$work/build.log" \
  && grep -qx 'uses-file failed' <<<"$other" \
  && grep -qF '"location":"packages/a"' <<<"$other" && grep -qF '"location":"packages/b"' <<<"$other" \
  && grep -qF '"location":"packages/c"' <<<"$other" && grep -qF '"location":"."' <<<"$other"
record $? "Another workspace through Yarn: a script of a workspace not reached runs, one needing its absent files fails, and the list names every workspace"

b build //proj:root_out >"$work/build.log" 2>&1 && [ "$(out root-out.txt)" = "scenario at the root" ]
record $? "Root script: a rule in the root's package runs the root's script"

! b test //proj/packages/a:fail_test >"$work/build.log" 2>&1 \
  && grep -q '^failing-output$' "$testlogs/proj/packages/a/fail_test/test.log" \
  && grep -qF '`yarn run fail` in packages/a exited with status 3' "$testlogs/proj/packages/a/fail_test/test.log"
record $? "Script as a test: a script that exits non-zero fails the test, with its output in the test's log"

b test //proj/packages/a:ci_test >"$work/build.log" 2>&1 && ! b test //proj/packages/a:ci_off_test >"$work/build.log" 2>&1
record $? "CI set by default: a script needing CI=true passes by default and fails with ci = False"

! b build //proj/packages/a:link_out >"$work/build.log" 2>&1 && log_has "packages/a/linked/alias is a symbolic link; an output may not hold one"
record $? "Link in an output: refused, naming it"

echo
echo "# refused at analysis"

refused() { ! b build "//proj/packages/a:$1" >"$work/build.log" 2>&1 && log_has "$2"; }
refused bad_script "workspace packages/a has no script hello in its package.json; its scripts are: build, ci, env, fail, host, host-check, link-out, other, resolve"
record $? "Script not the workspace's: analysis fails naming the workspace's scripts"
! b build //proj:misplaced >"$work/build.log" 2>&1 && log_has "so it must be in that workspace's package, //proj/packages/a"
record $? "Rule outside the workspace's directory: analysis fails naming the package"
refused bad_up '`outs` names ../x.txt, which leaves the workspace'
record $? "Output ../x.txt: analysis fails naming it"
refused bad_node_modules '`outs` names node_modules/x.txt, which names node_modules or package.json'
record $? "Output node_modules/x.txt: analysis fails naming it"
refused bad_source '`outs` names index.js, which overlaps packages/a/index.js'
record $? "Output at a source's path: analysis fails naming it"
refused bad_package_json '`out_dirs` names dist/package.json, which names node_modules or package.json'
record $? "Output naming package.json: analysis fails naming it"
refused bad_overlap '`out_dirs` names o, which overlaps the output o/x.txt'
record $? "Overlapping outputs: analysis fails naming them"
refused bad_extra 'proj/packages/a/index.js is at packages/a/index.js, where the workspace'"'"'s target already places packages/a/index.js'
record $? "Extra input on a source: analysis fails naming it"
refused bad_env '`env` sets YARN_ENABLE_NETWORK, which the run fixes'
record $? "env setting YARN_ENABLE_NETWORK: analysis fails naming it"
refused bad_ci_env '`env` sets CI, which the run fixes' && log_has 'to leave CI unset, say `ci = False`'
record $? "env setting CI: analysis fails, pointing at ci = False"

echo
echo "# the install state"

state="$output_base/external/$npm_repo/install_state.bin"
b build @npm//:packages/a/workspace >"$work/build.log" 2>&1 || fail_with "$work/build.log" "building a's workspace target failed"
# A second Bazel with an output root of its own, sharing the first's
# repository cache.
b2() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/tmp" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase2" --max_idle_secs=60 "$@")
}
b2 build --repository_cache="$work/obase/cache/repos" @npm//:node_modules >"$work/build.log" 2>&1 \
  && output_base2=$(b2 info output_base 2>>"$work/build.log") \
  && cmp "$state" "$output_base2/external/$npm_repo/install_state.bin" >>"$work/build.log" 2>&1 \
  && ! grep -qF "$output_base" "$state" && ! grep -qF "$output_base2" "$state"
record $? "Install state independent of the output base: byte-identical from two output bases, naming neither"
b2 shutdown >/dev/null 2>&1

! b build //proj/packages/a:stale >"$work/build.log" 2>&1 \
  && log_has "the install state does not match yarn.lock"
record $? "Stale install state: the run fails, saying so (that the driver stops before Yarn starts is tests/run:driver_test's case)"

echo
echo "# the host"

before=
b build //proj/packages/a:host >"$work/build.log" 2>&1 && before=$(out packages/a/host.txt)
# A .yarnrc.yml above the project, in the host's home, and above the output
# base, where every action and test runs, each setting a registry and a
# plugin; and the host's environment setting YARN_ENABLE_NETWORK and
# COREPACK_ROOT, given to the actions (which take none of it, not using the
# default shell environment) and to the test, whose driver drops it. Cleaning
# makes the action run again among the planted files.
for dir in "$ws" "$work/home" "$work/obase"; do
  printf 'npmRegistryServer: "http://127.0.0.1:9"\nplugins:\n  - path: %s\n' "$work/ancestor/marker_plugin.cjs" >"$dir/.yarnrc.yml"
done
host_flags=(--action_env=YARN_ENABLE_NETWORK=1 --action_env=COREPACK_ROOT="$work/corepack" --action_env=HOME="$work/home"
  --test_env=YARN_ENABLE_NETWORK=1 --test_env=COREPACK_ROOT="$work/corepack" --test_env=HOME="$work/home")
b clean >"$work/clean.log" 2>&1
b build "${host_flags[@]}" //proj/packages/a:host >"$work/build.log" 2>&1 \
  && [ -n "$before" ] && [ "$(out packages/a/host.txt)" = "$before" ] \
  && grep -qx 'YARN_ENABLE_NETWORK=0 COREPACK_ROOT=unset' <<<"$before" \
  && ! grep -q '127.0.0.1:9' <<<"$before" \
  && b test "${host_flags[@]}" //proj/packages/a:host_test >"$work/build.log" 2>&1
record $? "Host configuration ignored: with .yarnrc.yml files setting a registry and a plugin and the host's YARN_ENABLE_NETWORK and COREPACK_ROOT, the script runs as without them"
[ ! -e "$work/ancestor/plugin-loaded" ]
record $? "Host configuration ignored: no run loaded the planted plugin"

consumer_finish
