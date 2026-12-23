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
  "scripts": {
    "root": "yarn run root-nested > root-nested.txt && ls -A > root-ls.txt && yarn config get injectEnvironmentFiles --json > root-inject.txt && yarn config get nodeLinker > root-linker.txt && echo \"$npm_package_name at the root\" > root-out.txt",
    "root-nested": "echo nested in $npm_package_name"
  }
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
    "unreached": "yarn workspace c run hello",
    "host": "node host.js > host.txt",
    "host-check": "node host.js check",
    "fail": "echo failing-output && exit 3",
    "ci": "node -e \"process.exit(process.env.CI === 'true' ? 0 : 1)\"",
    "link-out": "mkdir linked && ln -s ../index.js linked/alias",
    "protocol": "node protocol.js",
    "placed": "node placed.js > placed.txt",
    "placed-check": "node placed.js",
    "sources": "cat ../../embedded/target/exec ../../embedded/exec",
    "modes": "cat ../../embedded/target ../../embedded/exec > modes.txt"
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
cat >"$a/placed.js" <<'JS'
// What the run placed: b's build output under b's own directory, required
// through b's name; a directory the checkout does not have; and a file of
// another repository, which runs. Placed files are writable copies.
const fs = require("fs");
console.log(`b/dist ${require("b/dist/greet.js")}`);
console.log(`embedded ${fs.readFileSync("../../embedded/site/sub/index.html", "utf8").trim()}`);
console.log(`node ${require("child_process").execFileSync("./tools/node", ["-p", "6 * 7"], {encoding: "utf8"}).trim()}`);
fs.appendFileSync("../../embedded/site/sub/index.html", "written\n");
JS
cat >"$a/protocol.js" <<'JS'
// What Bazel's test protocol gives a test: it fails unless the report and
// undeclared-outputs locations are set, says it supports sharding when
// sharded (Bazel fails a sharded test that does not), and leaves among its
// undeclared outputs a file and what it saw of --test_filter and its shard.
const fs = require("fs"), path = require("path");
for (const name of ["XML_OUTPUT_FILE", "TEST_UNDECLARED_OUTPUTS_DIR"]) {
  if (!process.env[name]) {
    console.log(`${name} is not set`);
    process.exit(1);
  }
}
if (process.env.TEST_SHARD_STATUS_FILE) fs.writeFileSync(process.env.TEST_SHARD_STATUS_FILE, "");
const out = process.env.TEST_UNDECLARED_OUTPUTS_DIR;
fs.writeFileSync(path.join(out, "from-script.txt"), "undeclared\n");
const {TESTBRIDGE_TEST_ONLY: only = "unset", TEST_SHARD_INDEX: index = "unset", TEST_TOTAL_SHARDS: total = "unset"} = process.env;
fs.writeFileSync(path.join(out, "seen.txt"), `${only} ${index} ${total}\n`);
fs.writeFileSync(path.join(out, "names.json"), JSON.stringify(Object.keys(process.env)));
JS
printf '{"name": "b", "version": "1.0.0", "scripts": {"build": "node build.js"}}\n' >"$p/packages/b/package.json"
printf 'const fs = require("fs");\nfs.mkdirSync("built");\nfs.writeFileSync("built/greet.js", `module.exports = "built by b";\\n`);\n' >"$p/packages/b/build.js"
printf 'exports.name = "b";\n' >"$p/packages/b/index.js"
printf '{"name": "c", "version": "1.0.0", "scripts": {"hello": "echo hello from $npm_package_name", "uses-file": "node c.js"}}\n' >"$p/packages/c/package.json"
printf 'console.log("c.js ran");\n' >"$p/packages/c/c.js"
printf 'module.exports = "hello";\n' >"$p/vendor/greeting/index.js"

# Rules of the test's own, outside rules_yarn.
cat >"$a/rules.bzl" <<'BZL'
"""Rules the test uses beside rules_yarn's."""

def _twice_impl(ctx):
    return [DefaultInfo(files = depset([ctx.file.target, ctx.file.exec]))]

# A generated file built in the target and the exec configuration: two files
# at one short path.
twice = rule(
    implementation = _twice_impl,
    attrs = {
        "exec": attr.label(allow_single_file = True, cfg = "exec"),
        "target": attr.label(allow_single_file = True),
    },
)

def _exec_file_impl(ctx):
    return [DefaultInfo(files = depset([ctx.file.src]))]

# A target's file as the exec configuration builds it.
exec_file = rule(
    implementation = _exec_file_impl,
    attrs = {"src": attr.label(allow_single_file = True, cfg = "exec")},
)

def _tree_impl(ctx):
    out = ctx.actions.declare_directory(ctx.label.name)
    ctx.actions.run_shell(
        outputs = [out],
        command = 'mkdir -p "$1/sub" && echo page > "$1/sub/index.html"',
        arguments = [out.path],
    )
    return [DefaultInfo(files = depset([out]))]

# A directory holding sub/index.html, named as its target is.
tree = rule(implementation = _tree_impl)

def _env_dump_test_impl(ctx):
    executable = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.write(executable, """#!/bin/sh
env -0 > "$TEST_UNDECLARED_OUTPUTS_DIR/env.bin"
[ -z "$TEST_SHARD_STATUS_FILE" ] || : > "$TEST_SHARD_STATUS_FILE"
""", is_executable = True)
    return [DefaultInfo(executable = executable)]

# A test that is not a package script, recording the environment Bazel itself
# gives a test: the ground truth for which protocol variables exist.
env_dump_test = rule(implementation = _env_dump_test_impl, test = True)
BZL
cat >"$p/BUILD.bazel" <<'BUILD'
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run")

exports_files(["package.json", ".yarnrc.yml", "pins.json", "yarn.lock", "pair/x", "pair/X/y"])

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

# The sources with the project's yarn.lock among them, and one in a
# workspace's directory, both of which the install refuses.
filegroup(
    name = "sources_with_lockfile",
    srcs = [":sources", "yarn.lock", "//proj/packages/a/lock:yarn.lock"],
    visibility = ["//visibility:public"],
)

yarn_run(
    name = "root_out",
    outs = ["root-out.txt", "root-ls.txt", "root-inject.txt", "root-linker.txt", "root-nested.txt"],
    script = "root",
    workspace = "@npm//:workspace",
)

# Refused at analysis: an output inside a nested workspace.
yarn_run(
    name = "bad_nested_case",
    outs = ["Packages/b/x.txt"],
    script = "root",
    tags = ["manual"],
    workspace = "@npm//:workspace",
)

yarn_run(
    name = "bad_nested",
    outs = ["packages/b/x.txt"],
    script = "root",
    tags = ["manual"],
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
cat >>"$p/packages/b/BUILD.bazel" <<'BUILD'

load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run")

yarn_run(name = "build", out_dirs = ["built"], script = "build", visibility = ["//proj:__subpackages__"], workspace = "@npm//:packages/b/workspace")
BUILD
printf 'load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run", "yarn_run_test")\n\n' >"$a/BUILD.bazel"
printf "$files_target" >>"$a/BUILD.bazel"
cat >>"$a/BUILD.bazel" <<'BUILD'

W = "@npm//:packages/a/workspace"

yarn_run(name = "env", outs = ["env.txt"], script = "env", workspace = W)

yarn_run(name = "resolve", outs = ["resolve.txt"], script = "resolve", workspace = W)

yarn_run(name = "build", outs = ["gen.txt"], out_dirs = ["out"], script = "build", workspace = W)

yarn_run(name = "other", outs = ["other.txt"], script = "other", workspace = W)

yarn_run_test(name = "other_unreached_test", reached_workspaces_only = True, script = "unreached", tags = ["manual"], workspace = W)

yarn_run(name = "host", outs = ["host.txt"], script = "host", workspace = W)

load(":rules.bzl", "env_dump_test", "exec_file", "tree", "twice")

# Named for none of the places they are given.
PLACED = {
    ":a_tree": "embedded/site",
    "//proj/packages/b:build": "packages/b/dist",
    "@nodejs//:node_bin": "packages/a/tools/node",
}

tree(name = "a_tree")

tree(name = "another_tree")

yarn_run(name = "placed", outs = ["placed.txt"], placed = PLACED, script = "placed", workspace = W)

yarn_run_test(name = "placed_test", placed = PLACED, script = "placed-check", tags = ["manual"], workspace = W)

# Refused at analysis: one directory at each path.
[yarn_run(name = "bad_placed_" + name, outs = ["x.txt"], placed = {":a_tree": path}, script = "env", tags = ["manual"], workspace = W) for name, path in {
    "absolute": "/embedded",
    "dot": "packages/./embedded",
    "empty": "",
    "lockfile": "packages/a/yarn.lock",
    "lockfile_case": "packages/a/Yarn.lock",
    "node_modules": "packages/a/node_modules/embedded",
    "node_modules_case": "Node_modules/.store/embedded",
    "on_output": "packages/a/x.txt",
    "on_source": "packages/a/index.js",
    "on_workspace": "packages/b",
    "trailing": "embedded/",
    "up": "packages/../../embedded",
    "yarn": ".yarn/embedded",
}.items()]

yarn_run(name = "bad_placed_overlap", outs = ["x.txt"], placed = {":a_tree": "embedded", ":another_tree": "embedded/more"}, script = "env", tags = ["manual"], workspace = W)

# Two source files of the checkout that differ in case alone, where the disk has
# both. They are of no workspace's target, which would give each itself.
yarn_run(name = "case_pair", srcs = ["//proj:pair/x", "//proj:pair/X/y"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

# The same overlaps, in names some file systems take for one, both ways round.
yarn_run(name = "bad_placed_overlap_case", outs = ["x.txt"], placed = {":a_tree": "Embedded/site", ":another_tree": "embedded/site/more"}, script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_placed_overlap_case_reversed", outs = ["x.txt"], placed = {":a_tree": "embedded/site/more", ":another_tree": "Embedded/site"}, script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_placed_on_source_case", outs = ["x.txt"], placed = {":a_tree": "packages/a/INDEX.js"}, script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_placed_on_output_case", outs = ["x.txt"], placed = {":a_tree": "packages/a/X.txt"}, script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_placed_on_src", srcs = [":gen_extra"], outs = ["x.txt"], placed = {":a_tree": "packages/a/gen"}, script = "env", tags = ["manual"], workspace = W)

# One path in the output tree, built for the target and for the exec
# configuration.
genrule(name = "mode", outs = ["mode.txt"], cmd = "echo $(COMPILATION_MODE) > $@", tags = ["manual"])

exec_file(name = "mode_exec", tags = ["manual"], src = ":mode")

MODES = {":mode": "embedded/target", ":mode_exec": "embedded/exec"}

yarn_run(name = "placed_modes", outs = ["modes.txt"], placed = MODES, script = "modes", tags = ["manual"], workspace = W)

yarn_run_test(name = "bad_placed_modes", placed = MODES, script = "ci", tags = ["manual"], workspace = W)

yarn_run_test(name = "bad_placed_data_modes", data = [":mode"], placed = {":mode_exec": "embedded/exec"}, script = "ci", tags = ["manual"], workspace = W)

# One path in runfiles where the file system takes a name in any case.
genrule(name = "mode_case", outs = ["Mode.txt"], cmd = "echo > $@", tags = ["manual"])

yarn_run_test(name = "bad_placed_runfiles_case", placed = {":mode": "embedded/one", ":mode_case": "embedded/two"}, script = "ci", tags = ["manual"], workspace = W)

# A directory whose path in runfiles is that of a file's package.
tree(name = "inner")

# A source directory and a file in it are the same files wherever they are.
yarn_run_test(name = "placed_sources_test", placed = {"plain": "embedded/target", "plain/exec": "embedded/exec"}, script = "sources", tags = ["manual"], workspace = W)

yarn_run_test(name = "bad_placed_inside", placed = {":inner": "embedded/tree", "//proj/packages/a/inner:sub/index.html": "embedded/file"}, script = "ci", tags = ["manual"], workspace = W)

filegroup(name = "no_files")

filegroup(name = "two_files", srcs = [":a_tree", ":another_tree"])

yarn_run(name = "bad_placed_none", outs = ["x.txt"], placed = {":no_files": "embedded"}, script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_placed_two", outs = ["x.txt"], placed = {":two_files": "embedded"}, script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "link_out", out_dirs = ["linked"], script = "link-out", tags = ["manual"], workspace = W)

yarn_run_test(name = "fail_test", script = "fail", tags = ["manual"], workspace = W)

yarn_run_test(name = "ci_test", script = "ci", tags = ["manual"], workspace = W)

yarn_run_test(name = "ci_off_test", ci = False, script = "ci", tags = ["manual"], workspace = W)

yarn_run_test(name = "host_test", script = "host-check", tags = ["manual"], workspace = W)

yarn_run_test(name = "protocol_test", script = "protocol", tags = ["manual"], workspace = W)

yarn_run_test(name = "protocol_sharded_test", shard_count = 2, script = "protocol", tags = ["manual"], workspace = W)

env_dump_test(name = "env_dump_test", shard_count = 2, tags = ["manual"])

# Allowed: a name starting NPM_ that Yarn neither sets nor reads.
yarn_run_test(name = "npm_token_test", env = {"NPM_TOKEN": "x"}, script = "ci", tags = ["manual"], workspace = W)

# Refused at analysis.
yarn_run(name = "bad_script", outs = ["x.txt"], script = "hello", tags = ["manual"], workspace = W)

yarn_run(name = "bad_up", outs = ["../x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_node_modules", outs = ["node_modules/x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_source", outs = ["index.js"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_package_json", out_dirs = ["dist/package.json"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_overlap", outs = ["o/x.txt"], out_dirs = ["o"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_overlap_case", outs = ["O/x.txt"], out_dirs = ["o"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_source_case", outs = ["Index.js"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_node_modules_case", outs = ["Node_modules/x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_extra", srcs = ["index.js"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_env", env = {"YARN_ENABLE_NETWORK": "1"}, outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_ci_env", env = {"CI": ""}, outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

# Filled in by the test from what the protocol cases record and run.bzl lists.
ENV_NAMES = []

yarn_run(
    name = "bad_env_names",
    env = {name: "x" for name in ENV_NAMES},
    outs = ["x.txt"],
    script = "env",
    tags = ["manual"],
    workspace = W,
)

yarn_run(name = "bad_unnormalized", outs = ["", "./x.txt", "y//z.txt"], out_dirs = ["."], script = "env", tags = ["manual"], workspace = W)

genrule(name = "gen_extra", outs = ["gen/extra.txt"], cmd = "echo extra > $@", tags = ["manual"])

yarn_run(name = "bad_out_on_extra", srcs = ["//proj/packages/a/extra:x.txt"], out_dirs = ["extra"], script = "env", tags = ["manual"], workspace = W)

twice(name = "gen_extra_twice", exec = ":gen_extra", tags = ["manual"], target = ":gen_extra")

yarn_run(name = "bad_extras_overlap", srcs = [":gen_extra_twice"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_extra_repo", srcs = ["@nodejs//:node_bin"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_extra_outside", srcs = ["//elsewhere:x.txt"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

genrule(name = "gen_yarn", outs = [".yarn/gen.txt"], cmd = "echo x > $@", tags = ["manual"])

yarn_run(name = "bad_extra_yarn", srcs = [":gen_yarn"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

genrule(name = "gen_node_modules", outs = ["node_modules/gen.txt"], cmd = "echo x > $@", tags = ["manual"])

yarn_run(name = "bad_extra_node_modules", srcs = [":gen_node_modules"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_extra_lockfile", srcs = ["//proj/packages/a/lock:yarn.lock"], outs = ["x.txt"], script = "env", tags = ["manual"], workspace = W)

yarn_run(name = "bad_output_lockfile", outs = ["sub/yarn.lock"], script = "env", tags = ["manual"], workspace = W)
BUILD
# A source file outside the project, and one in the workspace's directory but
# in a package of its own, so in no target the install copies: an output on
# the latter overlaps only it, not a generated file Bazel itself would refuse.
mkdir -p "$a/plain" && echo plain >"$a/plain/exec" || die "creating $a/plain failed"
mkdir -p "$a/inner/sub" && echo source >"$a/inner/sub/index.html" && printf 'exports_files(["sub/index.html"])\n' >"$a/inner/BUILD.bazel" || die "creating $a/inner failed"
for dir in "$ws/elsewhere" "$a/extra"; do
  mkdir -p "$dir" && : >"$dir/x.txt" && printf 'exports_files(["x.txt"])\n' >"$dir/BUILD.bazel" || die "creating $dir failed"
done
# A yarn.lock in a workspace's directory, in a package of its own so that no
# target the install copies holds it unless named.
mkdir -p "$a/lock" && : >"$a/lock/yarn.lock" && printf 'exports_files(["yarn.lock"])\n' >"$a/lock/BUILD.bazel" \
  || die "creating $a/lock failed"
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    sources = \"//proj:sources\",')"
grep -qF 'sources = "//proj:sources",' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"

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

b build //proj/packages/a:placed >"$work/build.log" 2>&1 \
  && [ "$(out packages/a/placed.txt)" = "$(printf 'b/dist built by b\nembedded page\nnode 42')" ]
record $? "Inputs at a chosen path, in an action: a dependency's build output under its directory, a directory the checkout lacks and a file of another repository, each where \`placed\` puts it, writable"
b test --test_output=all //proj/packages/a:placed_test >"$work/build.log" 2>&1 \
  && log_has 'b/dist built by b' && log_has 'embedded page' && log_has 'node 42'
record $? "Inputs at a chosen path, in a test: the same inputs at the same paths"

b test --test_output=all //proj/packages/a:placed_sources_test >"$work/build.log" 2>&1 && [ "$(grep -cx plain "$work/build.log")" = 2 ]
record $? "Inputs at a chosen path, in a test: a source directory and a file in it, each at its own"
b build //proj/packages/a:placed_modes >"$work/build.log" 2>&1 && [ "$(out packages/a/modes.txt)" = "$(printf 'fastbuild\nopt')" ]
record $? "Inputs at a chosen path, in an action: one file built in two configurations gives each at its own"

[ "$(mapped YarnRun //proj/packages/a:placed //proj/packages/a:build)" = "ran ran ran" ] \
  && [ "$(mapped YarnRun -c opt //proj/packages/a:placed //proj/packages/a:build)" = "cached cached cached" ] \
  && [ "$(cat "$(b info -c opt bazel-bin 2>/dev/null)/proj/packages/a/out/sub/x.txt")" = "in a directory" ]
record $? "Another compilation mode, under --experimental_output_paths=strip: a script's outputs, files and directories, come from the cache"
[ "$(mapped YarnRun //proj/packages/a:placed_modes)" = ran ] && [ "$(out packages/a/modes.txt)" = "$(printf 'fastbuild\nopt')" ]
record $? "The same with one file built in two configurations, whose paths would be one: each is still its own"

b build //proj/packages/a:other >"$work/build.log" 2>&1 \
  && other=$(out packages/a/other.txt) \
  && grep -qx 'hello from c' <<<"$other" \
  && log_has "Cannot find module '" && grep -q "Cannot find module '.*/project/packages/c/c\.js'" "$work/build.log" \
  && grep -qx 'uses-file failed' <<<"$other" \
  && grep -qF '"location":"packages/a"' <<<"$other" && grep -qF '"location":"packages/b"' <<<"$other" \
  && grep -qF '"location":"packages/c"' <<<"$other" && grep -qF '"location":"."' <<<"$other"
record $? "Another workspace through Yarn: a script of a workspace not reached runs, one needing its absent files fails, and the list names every workspace"

! b test //proj/packages/a:other_unreached_test >"$work/build.log" 2>&1 \
  && grep -q 'orkspace.*c.*not found' "$testlogs/proj/packages/a/other_unreached_test/test.log" \
  && ! grep -q 'hello from c' "$testlogs/proj/packages/a/other_unreached_test/test.log"
record $? "Another workspace through Yarn: with reached_workspaces_only, Yarn finds no workspace the run does not reach"

b build //proj:root_out >"$work/build.log" 2>&1 && [ "$(out root-out.txt)" = "scenario at the root" ]
record $? "Root script: a rule in the root's package runs the root's script"

# Every name in the scratch project root is in the checkout, or is the
# installed node_modules, the nested run's output or the listing the script
# is writing.
root_ls_ok() {
  local name listed
  listed=$(out root-ls.txt) && [ -n "$listed" ] || return 1
  while IFS= read -r name; do
    case "$name" in node_modules | root-ls.txt | root-nested.txt) continue ;; esac
    [ -e "$p/$name" ] || { echo "the project root holds $name, which the checkout does not" >>"$work/build.log"; return 1; }
  done <<<"$listed"
}
root_ls_ok && [ "$(out root-inject.txt)" = "[]" ] && [ "$(out root-nested.txt)" = "nested in scenario" ]
record $? "Project root as checked out: a root script lists no file the checkout lacks, though it ran a nested yarn run first, which writes Yarn's install state; and Yarn reads injectEnvironmentFiles as []"

[ "$(out root-linker.txt)" = "rules-yarn-tree" ]
record $? "The run's linker: a script reading Yarn's nodeLinker sees rules-yarn-tree"

! b test //proj/packages/a:fail_test >"$work/build.log" 2>&1 \
  && grep -q '^failing-output$' "$testlogs/proj/packages/a/fail_test/test.log" \
  && grep -qF '`yarn rules-yarn-run packages/a fail` exited with status 3' "$testlogs/proj/packages/a/fail_test/test.log"
record $? "Script as a test: a script that exits non-zero fails the test, with its output in the test's log"

b test //proj/packages/a:ci_test >"$work/build.log" 2>&1 && ! b test //proj/packages/a:ci_off_test >"$work/build.log" 2>&1
record $? "CI set by default: a script needing CI=true passes by default and fails with ci = False"

b test --nozip_undeclared_test_outputs //proj/packages/a:protocol_test >"$work/build.log" 2>&1 \
  && [ "$(cat "$testlogs/proj/packages/a/protocol_test/test.outputs/from-script.txt")" = undeclared ]
record $? "Test protocol: a script run as a test has XML_OUTPUT_FILE and TEST_UNDECLARED_OUTPUTS_DIR, and what it leaves in the latter is kept"

# Two shards, each run twice, with a filter: what a package script sees, and
# what Bazel gives a test that is not one, in every run.
logs_of() { echo "$testlogs/proj/packages/a/$1"; }
b test --nozip_undeclared_test_outputs --test_filter=wanted --runs_per_test=2 \
  //proj/packages/a:protocol_sharded_test //proj/packages/a:env_dump_test >"$work/protocol.log" 2>&1
protocol_status=$?
cp "$work/protocol.log" "$work/build.log"
[ "$protocol_status" -eq 0 ] \
  && [ "$(find "$(logs_of protocol_sharded_test)" -name seen.txt -exec cat {} + | sort -u)" = "$(printf 'wanted 0 2\nwanted 1 2')" ]
record $? "Test protocol: a sharded test's script sees --test_filter as TESTBRIDGE_TEST_ONLY and its shard, and says it supports sharding"

# The protocol variables, as run.bzl lists them, against what Bazel set in
# the plain test: each it set is listed, each listed as passed on reached the
# script when Bazel set it, and none listed as withheld did. Then every name
# the script saw but those the host adds to any process, and every name
# run.bzl lists, makes up `bad_env_names`.
cat >"$work/protocol_check.js" <<'JS'
const fs = require("fs"), path = require("path");
const [runBzl, plainDir, scriptDir, out] = process.argv.slice(2);
const source = fs.readFileSync(runBzl, "utf8");
const list = (name) => {
  const m = source.match(new RegExp(`^${name} = \\[([^\\]]*)\\]`, "m"));
  if (!m) throw new Error(`run.bzl has no ${name}`);
  const names = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  if (names.length === 0) throw new Error(`run.bzl's ${name} is empty`);
  return names;
};
const files = (dir, name) => {
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, {withFileTypes: true})) e.isDirectory() ? walk(path.join(d, e.name)) : e.name === name && found.push(path.join(d, e.name)); };
  walk(dir);
  if (found.length === 0) throw new Error(`no ${name} under ${dir}`);
  return found;
};
const passed = list("_TEST_PROTOCOL_PASSED"), withheld = list("_TEST_PROTOCOL_WITHHELD");
const listed = [...list("_FIXED_NAMES"), ...passed, ...withheld];
const isProtocol = (n) => /^(TEST_\w+|TESTBRIDGE_\w+|XML_OUTPUT_FILE|BAZEL_TEST|JAVA_RUNFILES)$/.test(n);
const plain = new Set(files(plainDir, "env.bin").flatMap((f) => fs.readFileSync(f, "utf8").split("\0").filter(Boolean).map((e) => e.slice(0, e.indexOf("=")))));
const script = new Set(files(scriptDir, "names.json").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8"))));
const errors = [];
for (const n of [...plain].filter(isProtocol).sort()) {
  if (!passed.includes(n) && !withheld.includes(n)) errors.push(`Bazel sets ${n} in a test, which run.bzl neither passes on nor withholds`);
  else if (passed.includes(n) && !script.has(n)) errors.push(`${n} is passed on, but the script did not see it`);
}
for (const n of withheld) if (script.has(n)) errors.push(`${n} is withheld, but the script saw it`);
// What the host adds to any Node.js process, even one given no environment
// (macOS's __CF_USER_TEXT_ENCODING), is no one's to refuse.
const host = JSON.parse(require("child_process").execFileSync(process.execPath, ["-p", "JSON.stringify(Object.keys(process.env))"], {env: {}, encoding: "utf8"}));
fs.writeFileSync(out, [...new Set([...listed, ...[...script].filter((n) => !host.includes(n))])].sort().join("\n") + "\n");
if (errors.length > 0) { console.error(errors.join("\n")); process.exit(1); }
// Listed from the Encyclopedia but not set in this run, so proven here only
// by their refusal in `env`.
console.log(`protocol variables Bazel did not set here: ${[...passed, ...withheld].filter((n) => !plain.has(n)).join(" ") || "none"}`);

JS
"$node" "$work/protocol_check.js" "$work/src/yarn/private/run/run.bzl" "$(logs_of env_dump_test)" "$(logs_of protocol_sharded_test)" "$work/env_names.txt" >>"$work/build.log" 2>&1
protocol_status=$?
grep -h '^protocol variables Bazel did not set here' "$work/build.log"
record "$protocol_status" "Test protocol: every variable Bazel sets in a test is passed on or withheld as run.bzl lists it, and the script sees exactly those passed on"

# Every name the script saw or run.bzl lists, and, for the comparison in any
# case, names Yarn reads or writes spelled otherwise.
env_names=(npm_config_registry yarn_enable_network path XDG_X COREPACK_X npm_x)
while IFS= read -r name; do env_names+=("$name"); done < <(cat "$work/env_names.txt" 2>/dev/null)
[ -s "$work/env_names.txt" ] || echo "the protocol cases recorded no names" >"$work/env_names.missing"
starlark_list=$(printf '"%s", ' "${env_names[@]}")
edit "$a/BUILD.bazel" "(s) => s.replace('ENV_NAMES = []', 'ENV_NAMES = [${starlark_list%, }]')"

! b build //proj/packages/a:link_out >"$work/build.log" 2>&1 && log_has "packages/a/linked/alias is a symbolic link; an output may not hold one"
record $? "Link in an output: refused, naming it"

echo
echo "# refused at analysis"

refused() { ! b build "//proj/packages/a:$1" >"$work/build.log" 2>&1 && log_has "$2"; }
refused bad_script "workspace packages/a has no script hello in its package.json; its scripts are: build, ci, env, fail, host, host-check, link-out, modes, other, placed, placed-check, protocol, resolve, sources"
record $? "Script not the workspace's: analysis fails naming the workspace's scripts"
! b build //proj:misplaced >"$work/build.log" 2>&1 && log_has "so it must be in that workspace's package, //proj/packages/a"
record $? "Rule outside the workspace's directory: analysis fails naming the package"
refused bad_up '`outs` names ../x.txt, which leaves the workspace'
record $? "Output ../x.txt: analysis fails naming it"
refused bad_node_modules '`outs` names node_modules/x.txt, which names node_modules, package.json or yarn.lock'
record $? "Output node_modules/x.txt: analysis fails naming it"
refused bad_source '`outs` names index.js, which overlaps packages/a/index.js'
record $? "Output at a source's path: analysis fails naming it"
refused bad_package_json '`out_dirs` names dist/package.json, which names node_modules, package.json or yarn.lock'
record $? "Output naming package.json: analysis fails naming it"
refused bad_overlap '`out_dirs` names o, which overlaps the output o/x.txt'
record $? "Overlapping outputs: analysis fails naming them"
refused bad_overlap_case '`out_dirs` names o, which overlaps the output O/x.txt'
record $? "Outputs overlapping but for case: analysis fails naming them"
refused bad_source_case '`outs` names Index.js, which overlaps packages/a/index.js'
record $? "Output at a source's path but for case: analysis fails naming it"
refused bad_node_modules_case '`outs` names Node_modules/x.txt, which names node_modules, package.json or yarn.lock'
record $? "Output under Node_modules: analysis fails naming it"
refused bad_extra 'proj/packages/a/index.js is at packages/a/index.js, where the workspace'"'"'s target already places packages/a/index.js'
record $? "Extra input on a source: analysis fails naming it"
refused bad_env '`env` sets YARN_ENABLE_NETWORK, which the run fixes'
record $? "env setting YARN_ENABLE_NETWORK: analysis fails naming it"
refused bad_ci_env '`env` sets CI, which the run fixes' && log_has 'to leave CI unset, say `ci = False`'
record $? "env setting CI: analysis fails, pointing at ci = False"
each_env_refused() {
  local name
  for name in "${env_names[@]}"; do log_has "\`env\` sets $name, which the run fixes" || { echo "no refusal of $name" >>"$work/build.log"; return 1; }; done
}
[ ! -e "$work/env_names.missing" ] && refused bad_env_names '`env` sets' && each_env_refused
record $? "env setting a name of the run, of Yarn or of Bazel's test protocol, in any case: analysis fails naming each"
b test //proj/packages/a:npm_token_test >"$work/build.log" 2>&1
record $? "env setting NPM_TOKEN, which Yarn neither sets nor reads: allowed"
refused bad_extra_lockfile 'proj/packages/a/lock/yarn.lock is a yarn.lock'
record $? "Extra input named yarn.lock: analysis fails naming it"
refused bad_output_lockfile '`outs` names sub/yarn.lock, which names node_modules, package.json or yarn.lock'
record $? "Output named yarn.lock: analysis fails naming it"
refused bad_unnormalized '`outs` names , which is not a normalized path' \
  && log_has '`outs` names ./x.txt, which is not a normalized path' && log_has '`outs` names y//z.txt, which is not a normalized path' \
  && log_has '`out_dirs` names ., which is not a normalized path'
record $? "Outputs not normalized (\"\", ., ./x.txt, y//z.txt): analysis fails naming each"
refused bad_out_on_extra '`out_dirs` names extra, which overlaps packages/a/extra/x.txt, where proj/packages/a/extra/x.txt is'
record $? "Output overlapping an extra input: analysis fails naming it"
refused bad_extras_overlap 'proj/packages/a/gen/extra.txt is at packages/a/gen/extra.txt, which overlaps packages/a/gen/extra.txt, where proj/packages/a/gen/extra.txt is'
record $? "Two extra inputs at one path: analysis fails naming them"
refused bad_extra_repo 'is in another repository than the project'
record $? "Extra input in another repository: analysis fails naming it"
refused bad_extra_outside 'elsewhere/x.txt is outside the project at //proj'
record $? "Extra input outside the project: analysis fails naming it"
refused bad_extra_yarn 'proj/packages/a/.yarn/gen.txt is under a node_modules or .yarn directory'
record $? "Extra input under .yarn: analysis fails naming it"
refused bad_extra_node_modules 'proj/packages/a/node_modules/gen.txt is under a node_modules or .yarn directory'
record $? "Extra input under node_modules: analysis fails naming it"
placed_refused() { refused "bad_placed_$1" "$2" && record 0 "$3" || record 1 "$3"; }
at() { echo "\`placed\` puts @@//proj/packages/a:a_tree at $1, which $2"; }
placed_refused empty "$(at '""' 'is not a normalized path')" "Placed at an empty path: analysis fails naming the target"
placed_refused dot "$(at packages/./embedded 'is not a normalized path')" "Placed at a path with a . segment: analysis fails naming it"
placed_refused trailing "$(at embedded/ 'is not a normalized path')" "Placed at a path ending in a slash: analysis fails naming it"
placed_refused absolute "$(at /embedded 'leaves the project')" "Placed at an absolute path: analysis fails naming it"
placed_refused up "$(at packages/../../embedded 'leaves the project')" "Placed above the project: analysis fails naming it"
placed_refused node_modules "$(at packages/a/node_modules/embedded 'is under a node_modules or .yarn directory')" "Placed under node_modules: analysis fails naming it"
placed_refused yarn "$(at .yarn/embedded 'is under a node_modules or .yarn directory')" "Placed under .yarn: analysis fails naming it"
placed_refused lockfile "$(at packages/a/yarn.lock 'is a yarn.lock')" "Placed as yarn.lock: analysis fails naming it"
placed_refused lockfile_case "$(at packages/a/Yarn.lock 'is a yarn.lock')" "Placed as Yarn.lock, which some file systems take for yarn.lock: analysis fails naming it"
placed_refused node_modules_case "$(at Node_modules/.store/embedded 'is under a node_modules or .yarn directory')" "Placed under Node_modules: analysis fails naming it"
placed_refused modes '`placed` puts @@//proj/packages/a:mode_exec at embedded/exec, but among the test'"'"'s runfiles proj/packages/a/mode.txt overlaps proj/packages/a/mode.txt' "Two configurations' builds of one file in a test, whose runfiles hold one: analysis fails naming it"
placed_refused runfiles_case 'among the test'"'"'s runfiles proj/packages/a/Mode.txt overlaps proj/packages/a/mode.txt' "Two files whose runfiles paths differ only in case, one path to some file systems: analysis fails naming both"
placed_refused data_modes 'among the test'"'"'s runfiles proj/packages/a/mode.txt overlaps proj/packages/a/mode.txt' "The same with one of them in data: analysis fails naming it"
placed_refused inside 'among the test'"'"'s runfiles proj/packages/a/inner/sub/index.html overlaps proj/packages/a/inner' "A file whose path is inside a placed directory's among a test's runfiles: analysis fails naming both"
placed_refused on_source "\`placed\` puts @@//proj/packages/a:a_tree at packages/a/index.js, where the workspace's target already places packages/a/index.js" "Placed on a source: analysis fails naming both"
placed_refused on_workspace "\`placed\` puts @@//proj/packages/a:a_tree at packages/b, where the workspace's target already places packages/b/" "Placed over a workspace's directory: analysis fails naming both"
placed_refused on_output '`outs` names x.txt, which overlaps packages/a/x.txt, where `placed` puts @@//proj/packages/a:a_tree' "Placed on an output: analysis fails naming both"
placed_refused on_src '`placed` puts @@//proj/packages/a:a_tree at packages/a/gen, which overlaps packages/a/gen/extra.txt, where proj/packages/a/gen/extra.txt is' "Placed over one of srcs: analysis fails naming both"
placed_refused overlap '`placed` puts @@//proj/packages/a:another_tree at embedded/more, which overlaps embedded, where `placed` puts @@//proj/packages/a:a_tree' "Two placed inputs overlapping: analysis fails naming both"
placed_refused overlap_case '`placed` puts @@//proj/packages/a:another_tree at embedded/site/more, which overlaps Embedded/site, where `placed` puts @@//proj/packages/a:a_tree' "Two placed inputs overlapping but for case: analysis fails naming both"
placed_refused overlap_case_reversed '`placed` puts @@//proj/packages/a:another_tree at Embedded/site, which overlaps embedded/site/more, where `placed` puts @@//proj/packages/a:a_tree' "The same in the other order: analysis fails naming both"
placed_refused on_source_case "$(at packages/a/INDEX.js "x" | sed 's/, which x$//'), where the workspace's target already places packages/a/index.js" "Placed on a source but for case: analysis fails naming both"
placed_refused on_output_case '`outs` names x.txt, which overlaps packages/a/X.txt, where `placed` puts @@//proj/packages/a:a_tree' "Placed on an output but for case: analysis fails naming both"
if [ -e "$a/INDEX.js" ]; then
  echo "      (this disk ignores case, so it cannot hold two files that differ in it)"
else
  mkdir -p "$p/pair/X" && echo x >"$p/pair/x" && echo y >"$p/pair/X/y"
  b build --nobuild //proj/packages/a:case_pair >"$work/build.log" 2>&1
  record $? "Two files of the checkout whose paths overlap but for case, where the disk has both: allowed"
fi
placed_refused none '`placed` puts @@//proj/packages/a:no_files at embedded, but it gives no file' "Placed target giving no file: analysis fails naming it"
placed_refused two '`placed` puts @@//proj/packages/a:two_files at embedded, but it gives 2 files' "Placed target giving two: analysis fails naming it"
! b build //proj:bad_nested >"$work/build.log" 2>&1 && log_has '`outs` names packages/b/x.txt, which is in workspace packages/b, not in the root workspace'
record $? "Root output inside a nested workspace: analysis fails naming the workspace"
! b build //proj:bad_nested_case >"$work/build.log" 2>&1 && log_has '`outs` names Packages/b/x.txt, which is in workspace packages/b, not in the root workspace'
record $? "The same but for case: analysis fails naming the workspace"

echo
echo "# the host"

before=
b build //proj/packages/a:host >"$work/build.log" 2>&1 && before=$(out packages/a/host.txt)
# A .yarnrc.yml above the project, in the host's home, and above the output
# base, where every action and test runs, each setting a registry and a
# plugin; and, for the test, `--test_env` setting YARN_ENABLE_NETWORK and
# COREPACK_ROOT, which the driver does not pass on. Cleaning makes the action
# run again among the planted files.
for dir in "$ws" "$work/home" "$work/obase"; do
  printf 'npmRegistryServer: "http://127.0.0.1:9"\nplugins:\n  - path: %s\n' "$work/ancestor/marker_plugin.cjs" >"$dir/.yarnrc.yml"
done
test_flags=(--test_env=YARN_ENABLE_NETWORK=1 --test_env=COREPACK_ROOT="$work/corepack" --test_env=HOME="$work/home")
b clean >"$work/clean.log" 2>&1
b build //proj/packages/a:host >"$work/build.log" 2>&1 \
  && [ -n "$before" ] && [ "$(out packages/a/host.txt)" = "$before" ] \
  && grep -qx 'YARN_ENABLE_NETWORK=0 COREPACK_ROOT=unset' <<<"$before" \
  && ! grep -q '127.0.0.1:9' <<<"$before" \
  && b test "${test_flags[@]}" //proj/packages/a:host_test >"$work/build.log" 2>&1
record $? "Host configuration ignored: with .yarnrc.yml files above the project, in the home and above the output base setting a registry and a plugin, an action's script runs as without them; and a test's, given --test_env YARN_ENABLE_NETWORK and COREPACK_ROOT, sees neither"
[ ! -e "$work/ancestor/plugin-loaded" ]
record $? "Host configuration ignored: no run loaded the planted plugin"

echo
echo "# sources"

# Last, since pointing `sources` elsewhere fetches the install again.
edit "$ws/MODULE.bazel" "(s) => s.replace('sources = \"//proj:sources\"', 'sources = \"//proj:sources_with_lockfile\"')"
grep -qF '//proj:sources_with_lockfile' "$ws/MODULE.bazel" || die "pointing sources at sources_with_lockfile failed"
! b build @npm//:packages/a/workspace >"$work/build.log" 2>&1 \
  && log_has "proj/yarn.lock is the project's yarn.lock" && log_has "proj/packages/a/lock/yarn.lock is a yarn.lock below the project's root"
record $? "yarn.lock among sources, at the root or below: refused, naming each, since a run resolves the project from the lockfile the install laid the tree out from, and Yarn would take a nested one's directory as the project root"

consumer_finish
