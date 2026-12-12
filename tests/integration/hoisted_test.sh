#!/usr/bin/env bash
# yarn.install's hoisted tree against Yarn itself: the pinned Yarn, run here
# on a fresh copy of the project with the node-modules linker and scripts
# disabled, is the ground truth for what `:hoisted`'s one directory artifact
# holds, file by file and link by link, and for the links it gives as data.
# The tree, staged beside the project's workspaces, then runs: a workspace
# requires its dev dependency and a package it does not declare, and a
# `.bin` entry runs. Then two fetches from clean caches give the same tree,
# a package named in `build` is the built one (Linux) or refused, and what
# `hoisted` refuses before any Yarn run.
#
# Usage: hoisted_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# Before the consumer's Bazel server starts, so that the fetch, Yarn's run
# below and every file they write inherit it: a mode that follows the host's
# umask rather than the install's pinned one shows.
umask 027

# shellcheck disable=SC1090
source "$(rlocation _main/tests/integration/consumer.sh)" || { echo >&2 "cannot find consumer.sh"; exit 2; }
consumer_setup "$@"

linux=false
[ "$(uname -s)" = Linux ] && linux=true

# The project, in proj/: workspace `backend` depends on workspace `app`
# through `link:` (the Backstage shape), on pb-one and pb-two, which need
# right 1 and right 2 (a hoisting conflict, so right 2 is nested), and on
# peerer, whose optional peer app satisfies from a dev dependency, so the
# install has two instances of peerer and the hoisted tree one; backend has a
# dev dependency, and the root a dev dependency with a bin (tool, whose
# platform packages are optional dependencies).
p="$ws/proj"
mkdir -p "$p/packages/app" "$p/packages/backend" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"],\n  "devDependencies": {"tool": "1.0.0"}\n}\n' >"$p/package.json"
app_manifest='{"name": "app", "version": "1.0.0", "dependencies": {"peerer": "1.0.0", "right": "1.0.0"}, "devDependencies": {"@fx/scoped": "1.0.0"}}'
backend_manifest='{"name": "backend", "version": "1.0.0", "dependencies": {"app": "link:../app", "pb-one": "1.0.0", "pb-two": "1.0.0", "peerer": "1.0.0"}, "devDependencies": {"cyc-a": "1.0.0"}}'
printf '%s\n' "$app_manifest" >"$p/packages/app/package.json"
printf '%s\n' "$backend_manifest" >"$p/packages/backend/package.json"
printf 'module.exports = "app";\n' >"$p/packages/app/index.js"
printf 'module.exports = "backend";\n' >"$p/packages/backend/index.js"
printf 'exports_files(glob(["**/package.json"]) + [".yarnrc.yml", "pins.json", "yarn.lock"])\n' >"$p/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    workspaces = [\"//proj:packages/app/package.json\", \"//proj:packages/backend/package.json\"],\n    hoisted = True,')"
grep -qF 'hoisted = True,' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"
# One named Linux platform, whatever the host: the consumer's case, a macOS
# host fetching for Linux executors, and Linux itself.
linux_architectures='{"os": ["linux"], "cpu": ["x64"], "libc": ["glibc"]}'
architectures "$linux_architectures"

# The consumer's view of :hoisted: YarnHoistedInfo as JSON, with the tree's
# and the listing's execution paths.
cat >"$ws/hoisted_dump.bzl" <<'BZL'
"""Dumps a hoisted target's YarnHoistedInfo."""

load("@parkrevil_rules_yarn//yarn:providers.bzl", "YarnHoistedInfo")

def _dump_impl(ctx):
    info = ctx.attr.target[YarnHoistedInfo]
    out = ctx.actions.declare_file(ctx.label.name + ".json")
    ctx.actions.write(out, json.encode({
        "tree": info.tree.path,
        "tree_is_directory": info.tree.is_directory,
        "listing": info.listing.path,
        "links": info.links,
        "directories": info.directories,
        "built": info.built,
        "executables": info.executables,
        "architectures": info.architectures,
        "yarn_version": info.yarn_version,
        "node_version": info.node_version,
        "default": [f.path for f in ctx.attr.target[DefaultInfo].files.to_list()],
    }))
    return [DefaultInfo(files = depset([out, info.listing], transitive = [ctx.attr.target[DefaultInfo].files]))]

hoisted_dump = rule(
    implementation = _dump_impl,
    attrs = {"target": attr.label(providers = [YarnHoistedInfo])},
)
BZL
cat >>"$ws/BUILD.bazel" <<'BUILD'

load(":hoisted_dump.bzl", "hoisted_dump")

hoisted_dump(
    name = "dump",
    target = "@npm//:hoisted",
)
BUILD

relock() {
  last_log="$work/lock.log"
  b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin
}
relock || fail_with "$last_log" "locking and pinning the project failed"

execroot=$(b info execution_root 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find Bazel's execution root"
dump() { last_log="$work/dump.log"; b build //:dump >"$last_log" 2>&1 && cp "$bazel_bin/dump.json" "$work/$1.json"; }
q() { "$node" -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(eval(process.argv[2]))' "$work/$1.json" "$2"; }
tree_of() { echo "$execroot/$(q "$1" d.tree)"; }

# The ground truth: the pinned Yarn's install, given a fresh copy of the
# project's manifests and lockfile, the registry, the node-modules linker,
# scripts disabled and the install's architectures, by the project's real
# path, as the install's own runs have it (production_test.sh says why).
truth() {
  local t
  t="$(cd "$work" && pwd -P)/truth"
  rm -rf "$t" && mkdir -p "$t" || return 1
  (cd "$p" && cp -R package.json yarn.lock packages "$t/") || return 1
  find "$t/packages" -name '*.js' -delete
  { cat "$ws/.yarnrc.yml"; printf '\nnodeLinker: node-modules\nenableScripts: false\nsupportedArchitectures:\n  os: ["linux"]\n  cpu: ["x64"]\n  libc: ["glibc"]\n'; } >"$t/.yarnrc.yml"
  last_log="$work/truth.log"
  b run //:yarn -- --cwd "$t" install >"$last_log" 2>&1
}

cat >"$work/hoisted.js" <<'JS'
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cp = require("child_process");
const [mode, ...args] = process.argv.slice(2);
const problems = [];
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
// Every file and link under each node_modules directory of `root` (the
// root's, and each of packages/*), without following links, by path under
// `root`: a file by its bytes and owner execute bit, a link by its target.
// Yarn's own records are not files of the tree.
function entries(root) {
  const out = new Map();
  const walk = (rel) => {
    let names;
    try { names = fs.readdirSync(path.join(root, rel)).sort(); } catch { return; }
    for (const name of names) {
      const r = `${rel}/${name}`;
      if (r === "node_modules/.yarn-state.yml" || r === "node_modules/.package-map.json") continue;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) out.set(r, {link: fs.readlinkSync(path.join(root, r))});
      else if (st.isDirectory()) walk(r);
      else out.set(r, {sha: sha(path.join(root, r)), exec: (st.mode & 0o100) !== 0});
    }
  };
  walk("node_modules");
  let workspaces = [];
  try { workspaces = fs.readdirSync(path.join(root, "packages")).sort(); } catch {}
  for (const w of workspaces) walk(`packages/${w}/node_modules`);
  return out;
}
const dumpOf = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

if (mode === "compare") {
  // compare <dump> <execroot> <truth>: the tree plus the links given as data
  // is Yarn's tree; the executables are Yarn's.
  const [dumpFile, execroot, truthRoot] = args;
  const d = dumpOf(dumpFile);
  const tree = entries(path.join(execroot, d.tree));
  const truth = entries(truthRoot);
  for (const [link, target] of Object.entries(d.links)) {
    if (tree.has(link)) problems.push(`${link} is given as data and is in the tree too`);
    tree.set(link, {link: target});
  }
  for (const key of new Set([...tree.keys(), ...truth.keys()])) {
    const a = tree.get(key), b = truth.get(key);
    if (!a) problems.push(`${key} is in Yarn's tree, not in the target`);
    else if (!b) problems.push(`${key} is in the target, not in Yarn's tree`);
    else if (a.link !== b.link || a.sha !== b.sha) problems.push(`${key} differs: ${JSON.stringify(a)} against Yarn's ${JSON.stringify(b)}`);
  }
  const exec = [...truth].filter(([, v]) => v.exec).map(([k]) => k).sort();
  if (JSON.stringify(exec) !== JSON.stringify(d.executables)) problems.push(`executables ${JSON.stringify(d.executables)}, Yarn's ${JSON.stringify(exec)}`);
} else if (mode === "listing") {
  // listing <dump> <execroot>: the target's listing is the tree on disk,
  // files by bytes, links by target, with the executables' modes.
  const [dumpFile, execroot] = args;
  const d = dumpOf(dumpFile);
  const out = path.join(execroot, d.tree);
  const exec = new Set(d.executables);
  const lines = [];
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(out, rel)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(out, r));
      if (st.isSymbolicLink()) lines.push(`l ${r} -> ${fs.readlinkSync(path.join(out, r))}`);
      else if (st.isDirectory()) { lines.push(`d ${r}`); walk(r); }
      else lines.push(`f ${exec.has(r) ? "755" : "644"} ${sha(path.join(out, r))} ${r}`);
    }
  };
  walk("");
  const listed = fs.readFileSync(path.join(execroot, d.listing), "utf8");
  if (listed !== lines.join("\n") + "\n") problems.push(`the target's listing is not the tree on disk:\n${listed}\n---\n${lines.join("\n")}`);
} else if (mode === "stage") {
  // stage <dump> <execroot> <project> <out>: the tree copied out, the links
  // given as data created, and the project's workspaces copied beside it.
  const [dumpFile, execroot, project, out] = args;
  const d = dumpOf(dumpFile);
  fs.rmSync(out, {recursive: true, force: true});
  fs.cpSync(path.join(execroot, d.tree), out, {recursive: true, verbatimSymlinks: true});
  for (const [link, target] of Object.entries(d.links)) {
    fs.mkdirSync(path.dirname(path.join(out, link)), {recursive: true});
    fs.symlinkSync(target, path.join(out, link));
  }
  for (const dir of d.directories) {
    fs.cpSync(path.join(project, dir), path.join(out, dir), {recursive: true, filter: (s) => !s.split(path.sep).includes("node_modules")});
  }
} else if (mode === "require") {
  // require <dir> <name>...: each name required from <dir>/package.json.
  const [dir, ...names] = args;
  const req = require("module").createRequire(path.join(dir, "package.json"));
  for (const name of names) {
    try { req(name); } catch (e) { problems.push(`${dir} cannot require ${name}: ${e.message.split("\n")[0]}`); }
  }
}
if (problems.length > 0) {
  console.log(problems.join("\n"));
  process.exit(1);
}
JS
helper() { last_log="$work/build.log"; "$node" "$work/hoisted.js" "$@" >"$last_log" 2>&1; }

echo "# Yarn's tree"

truth || fail_with "$last_log" "Yarn's own install with the node-modules linker failed"
dump main || fail_with "$last_log" "building the hoisted target failed"
[ "$(q main d.tree_is_directory)" = true ] && [ "$(q main 'JSON.stringify(d.default)')" = "[\"$(q main d.tree)\"]" ]
record $? "One tree artifact: YarnHoistedInfo.tree is a directory, and DefaultInfo holds it alone"
truth_root="$(cd "$work" && pwd -P)/truth"
helper compare "$work/main.json" "$execroot" "$truth_root"
record $? "Yarn's tree: the tree's files and links, with the links given as data, are exactly those of Yarn's own install with the node-modules linker, and the executables are its, under umask 027"
helper listing "$work/main.json" "$execroot"
record $? "The listing is the tree on disk: every directory, file by bytes and link by target, with the executables' modes"
modes=$("$node" -e '
  const fs = require("fs"), path = require("path");
  const [root] = process.argv.slice(1); const seen = new Set();
  const walk = (r) => { for (const n of fs.readdirSync(path.join(root, r))) { const p = path.join(r, n); const st = fs.lstatSync(path.join(root, p)); if (st.isDirectory()) walk(p); else if (st.isFile()) seen.add((st.mode & 0o777).toString(8)); } };
  walk(""); console.log([...seen].sort().join(","));' "$(tree_of main)")
echo "  (modes of the tree's files as Bazel left them in the output tree: $modes)"

echo
echo "# scenarios"

has() { [ -e "$(tree_of main)/$1" ]; }
is_link() { [ -L "$(tree_of main)/$1" ]; }
has node_modules/cyc-a/package.json && has node_modules/tool/package.json && has node_modules/@fx/scoped/package.json
record $? "Dev dependencies: the root's, app's and backend's dev dependencies are in the tree"
[ "$(q main 'JSON.stringify(Object.keys(d.links).sort())')" = '["node_modules/app","node_modules/backend","packages/backend/node_modules/app"]' ] \
  && [ "$(q main 'd.links["packages/backend/node_modules/app"]')" = ../../app ] \
  && [ "$(q main 'JSON.stringify(d.directories)')" = '["packages/app","packages/backend"]' ] \
  && ! is_link node_modules/app && ! is_link node_modules/backend && [ ! -e "$(tree_of main)/packages/backend/node_modules/app" ]
record $? "Links into workspaces: the root's links to both workspaces and backend's link: link to app are given as data, with both directories, and are not in the tree"
[ "$(readlink "$(tree_of main)/node_modules/.bin/fx-tool")" = ../tool/cli.js ] && [ "$(q main 'd.executables.includes("node_modules/tool/cli.js")')" = true ]
record $? "A dev dependency's bin: node_modules/.bin/fx-tool is in the tree with Yarn's target, which is among the executables"
[ -f "$(tree_of main)/node_modules/right/package.json" ] && [ -f "$(tree_of main)/node_modules/pb-two/node_modules/right/package.json" ] \
  && grep -q "right 1" "$(tree_of main)/node_modules/right/index.js" && grep -q "right 2" "$(tree_of main)/node_modules/pb-two/node_modules/right/index.js"
record $? "Hoisting conflict: right 1 at node_modules/right, right 2 nested under pb-two"
peerer_stores=$(b build @npm//:node_modules >"$work/build.log" 2>&1 && ls -d "$(built)"/.store/peerer-* 2>/dev/null | grep -c .)
[ "$peerer_stores" = 2 ] && [ "$(find "$(tree_of main)" -name package.json -path '*/peerer/package.json' | grep -c .)" = 1 ]
record $? "A package with two peer sets: the install has two instances of peerer ($peerer_stores), the hoisted tree one location"
[ -f "$(tree_of main)/node_modules/tool-linux-x64/package.json" ] && [ "$(find "$(tree_of main)/node_modules" -maxdepth 1 -name 'tool-*' | grep -c .)" = 1 ]
record $? "Named platform: only tool-linux-x64 of tool's platform packages is in the tree"
[ "$(q main 'JSON.stringify(d.built)')" = '[]' ] && [ "$(q main 'JSON.stringify(d.architectures)')" = '{"cpu":["x64"],"libc":["glibc"],"os":["linux"]}' ] && [ "$(q main d.yarn_version)" = 4.18.0 ]
record $? "Provider data: nothing built, the architectures and Yarn version the install used"

echo
echo "# staged beside the workspaces"

stage="$work/staged"
helper stage "$work/main.json" "$execroot" "$p" "$stage" \
  && helper require "$stage/packages/backend" app pb-one pb-two peerer cyc-a right tool @fx/scoped
record $? "Staged: backend requires its dependencies, its dev dependency cyc-a, and right, tool and @fx/scoped, which it does not declare and which are hoisted"
last_log="$work/build.log"
[ "$(cd "$stage/packages/backend" && env -i PATH="$(dirname "$node"):/usr/bin:/bin" "$stage/node_modules/.bin/fx-tool" 2>"$work/build.log")" = "tool cli" ]
record $? "The .bin entry runs: node_modules/.bin/fx-tool prints its output from the staged tree"

echo
echo "# reproducible"

# A second output base, so that the install, Yarn's hoisted run and the
# assembly all run again from nothing: the consumer's .bazelrc already keeps
# no repository contents cache, and the flag here says so where it matters.
b2() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/tmp" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" --output_base="$work/obase/second" --max_idle_secs=60 "$@" --repo_contents_cache=)
}
execroot2=$(b2 info execution_root 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find the second output base's execution root"
bazel_bin2=$(b2 info bazel-bin 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find the second output base's bazel-bin"
last_log="$work/dump2.log"
b2 build //:dump >"$last_log" 2>&1 && cp "$bazel_bin2/dump.json" "$work/second.json" || fail_with "$last_log" "building the hoisted target in a second output base failed"
[ "$(readlink "$work/obase/second/external/$npm_repo" 2>/dev/null)" = "" ] || die "the second output base reused a cached install repository, so the reproducibility case tests nothing"
cmp "$execroot/$(q main d.listing)" "$execroot2/$(q second d.listing)" >"$work/build.log" 2>&1 \
  && "$node" "$work/hoisted.js" compare "$work/second.json" "$execroot2" "$truth_root" >>"$work/build.log" 2>&1 \
  && diff <(cd "$(tree_of main)" && find . | LC_ALL=C sort) <(cd "$execroot2/$(q second d.tree)" && find . | LC_ALL=C sort) >>"$work/build.log" 2>&1
record $? "Two clean fetches: a second output base with no repository contents cache gives a byte-identical listing, the same paths, and again Yarn's tree"
echo "  (listing SHA-256: $("$node" -p 'require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex")' "$execroot/$(q main d.listing)"))"
b2 shutdown >/dev/null 2>&1

echo
echo "# built packages"

# Sets yarn.install's `build`; no argument removes it.
builds() {
  edit "$ws/MODULE.bazel" "(s) => s.replace(/\n    build = .*,/, '')${1:+.replace('\n    hoisted = True,', '\n    build = $1,\n    hoisted = True,')}"
  if [ -n "${1:-}" ]; then grep -qF "build = $1," "$ws/MODULE.bazel" || die "setting build to $1 failed"; fi
}
hoisted() { b build @npm//:hoisted >"$work/build.log" 2>&1; }

# native-peer has an optional peer, @fx/other: app provides it and backend
# does not, so the install has two instances of it, each built against its
# own peers. The refusal is made at fetch, so it holds on every host.
printf '%s\n' '{"name": "app", "version": "1.0.0", "dependencies": {"peerer": "1.0.0", "right": "1.0.0", "native-peer": "1.0.0", "@fx/other": "1.0.0"}, "devDependencies": {"@fx/scoped": "1.0.0"}}' >"$p/packages/app/package.json"
printf '%s\n' '{"name": "backend", "version": "1.0.0", "dependencies": {"app": "link:../app", "pb-one": "1.0.0", "pb-two": "1.0.0", "peerer": "1.0.0", "native-peer": "1.0.0"}, "devDependencies": {"cyc-a": "1.0.0"}}' >"$p/packages/backend/package.json"
builds '["native-peer"]'
relock || fail_with "$last_log" "relocking with native-peer failed"
! hoisted && log_has '`hoisted`: node_modules/native-peer (native-peer@' && log_has 'is named in `build`, and the install has 2 instances of it'
record $? "Built package with two instances: fetching fails naming it and the install's instances"

# native 2.0.0, through native-user, is one instance.
printf '%s\n' "$app_manifest" >"$p/packages/app/package.json"
printf '%s\n' '{"name": "backend", "version": "1.0.0", "dependencies": {"app": "link:../app", "pb-one": "1.0.0", "pb-two": "1.0.0", "peerer": "1.0.0", "native-user": "1.0.0"}, "devDependencies": {"cyc-a": "1.0.0"}}' >"$p/packages/backend/package.json"
builds '["native"]'
if $linux; then
  printf '\nbazel_dep(name = "llvm", version = "0.8.27")\nregister_toolchains("@llvm//toolchain:all")\n' >>"$ws/MODULE.bazel"
fi
relock || fail_with "$last_log" "relocking with native-user failed"
if $linux; then
  dump built \
    && [ "$(q built 'JSON.stringify(d.built)')" = '["node_modules/native"]' ] \
    && [ -f "$(tree_of built)/node_modules/native/build/Release/native.node" ] \
    && [ "$("$node" -p 'require(process.argv[1])' "$(tree_of built)/node_modules/native" 2>&1)" = "built native@2.0.0" ]
  record $? "Built package (Linux): native is in the tree as the install's build, with its module, and listed in built"
else
  ! hoisted && log_has 'names native@2.0.0 for building, which is supported only on Linux'
  record $? "Built package, not Linux: building the hoisted target fails with the install's message, and nothing host-built is used"
fi
builds
printf '%s\n' "$backend_manifest" >"$p/packages/backend/package.json"

echo
echo "# refusals"

relock || fail_with "$last_log" "relocking the project failed"
architectures '{}'
! hoisted && log_has '`hoisted` is given without `supported_architectures`'
record $? "Architectures not named: fetching fails naming both attributes"
architectures '{"os": ["linux", "darwin"], "cpu": ["x64"], "libc": ["glibc"]}'
! hoisted && log_has '`supported_architectures` names ["linux","darwin"] for `os`'
record $? "Two systems named: fetching fails naming the key, since the tree is for one platform"
architectures '{"os": ["linux"], "cpu": ["current"], "libc": ["glibc"]}'
! hoisted && log_has '`supported_architectures` names ["current"] for `cpu`'
record $? "The host's CPU: current is refused, since the tree must not depend on the host that fetches it"
architectures "$linux_architectures"

printf 'nmHoistingLimits: workspaces\n' >>"$p/.yarnrc.yml"
! hoisted && log_has '.yarnrc.yml sets nmHoistingLimits' && log_has 'so `hoisted` cannot lay the tree out'
record $? "Linker settings: nmHoistingLimits in .yarnrc.yml is refused naming the setting and the file"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml"

printf '{"name": "app", "version": "1.0.0", "bin": {"appcli": "cli.js"}, "dependencies": {"peerer": "1.0.0", "right": "1.0.0"}, "devDependencies": {"@fx/scoped": "1.0.0"}}\n' >"$p/packages/app/package.json"
relock || fail_with "$last_log" "relocking with app's bin failed"
! hoisted && log_has 'packages/app/package.json declares `bin`, which `hoisted` cannot give'
record $? "Workspace with a bin: refused naming it, since Yarn would not link it in a copy of the manifests"
printf '%s\n' "$app_manifest" >"$p/packages/app/package.json"

echo
echo "# without hoisted"

relock || fail_with "$last_log" "relocking the project failed"
edit "$ws/MODULE.bazel" "(s) => s.replace('\n    hoisted = True,', '')"
b build @npm//:node_modules >"$work/build.log" 2>&1 \
  && [ -z "$(b query 'filter("hoisted|store/", @npm//:all)' 2>"$work/query.log")" ] \
  && [ ! -e "$output_base/external/$npm_repo/hoisted.json" ]
record $? "Without hoisted: no hoisted target and no store target exist"

consumer_finish
