#!/usr/bin/env bash
# yarn.install's production targets against Yarn itself: the pinned Yarn,
# run here on a fresh copy of the project with the node-modules linker and
# scripts disabled, is the ground truth for what a workspace's production
# target holds, package by package, file by file and link by link; the
# target's packages, copied out with their modes and links, run from there.
# Then the scenarios one by one, and production.bzl, the same data at loading
# time. Everything runs under umask 027, so a mode that follows the host's
# umask rather than the install's pinned one shows.
#
# Usage: production_test.sh <rlocation of the Bazel binary> <of Node.js>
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
# below and every file they write inherit it.
umask 027

# shellcheck disable=SC1090
source "$(rlocation _main/tests/integration/consumer.sh)" || { echo >&2 "cannot find consumer.sh"; exit 2; }
consumer_setup "$@"

host_os=$("$node" -p process.platform)
host_cpu=$("$node" -p process.arch)
# The host's libc as the fetch's refusal hint gives it: none on macOS, where
# Yarn's `current` gives none too; `current` elsewhere.
host_libc='["current"]'
[ "$host_os" = darwin ] && host_libc='[]'

# The project, in proj/: workspace `app`, the one named for production,
# depends on workspace `lib` and on `vendor/greeting` through `link:`, on
# packages covering each scenario, and has dev dependencies; `lib` depends on
# a patched `left`, which `app` has unpatched, and has a dev dependency;
# `other` is in no closure.
p="$ws/proj"
mkdir -p "$p/packages/app" "$p/packages/lib" "$p/packages/other" "$p/vendor/greeting" "$p/patches" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"],\n  "devDependencies": {"tagged": "1.0.0"}\n}\n' >"$p/package.json"
printf '{"name": "app", "version": "1.0.0", "dependencies": {"lib": "workspace:^", "greeting": "link:../../vendor/greeting", "peerer": "1.0.0", "pb-one": "1.0.0", "pb-two": "1.0.0", "tool": "1.0.0", "scripted": "1.0.0", "left": "1.0.0", "nm-shipper": "1.0.0"}, "devDependencies": {"@fx/scoped": "1.0.0", "cyc-a": "1.0.0"}}\n' >"$p/packages/app/package.json"
printf '{"name": "lib", "version": "1.0.0", "dependencies": {"left": "patch:left@npm%%3A1.0.0#~/patches/left.patch"}, "devDependencies": {"cyc-b": "1.0.0"}}\n' >"$p/packages/lib/package.json"
printf '{"name": "other", "version": "1.0.0", "dependencies": {"tagged": "2.0.0"}}\n' >"$p/packages/other/package.json"
printf '{"name": "greeting", "version": "1.0.0", "dependencies": {"shape-case": "1.0.0"}}\n' >"$p/vendor/greeting/package.json"
printf 'module.exports = require("left");\n' >"$p/packages/lib/index.js"
printf 'module.exports = "app";\n' >"$p/packages/app/index.js"
printf 'module.exports = "hello";\n' >"$p/vendor/greeting/index.js"
cat >"$p/patches/left.patch" <<'PATCH'
diff --git a/index.js b/index.js
--- a/index.js
+++ b/index.js
@@ -1 +1 @@
-module.exports = 'left';
+module.exports = 'left, patched';
PATCH
printf 'exports_files(glob(["**/package.json"]) + [".yarnrc.yml", "pins.json", "yarn.lock", "patches/left.patch"])\n' >"$p/BUILD.bazel"

# The install names the host's system, CPU and libc.
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    patches = [\"//proj:patches/left.patch\"],\n    production = [\"packages/app\"],')"
grep -qF 'production = ["packages/app"]' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"
host_architectures="{\"os\": [\"$host_os\"], \"cpu\": [\"$host_cpu\"], \"libc\": $host_libc}"
architectures "$host_architectures"

# The consumer's view of a production target, and of production.bzl:
# `production_dump` writes the target's YarnProductionInfo as JSON, and
# `production_view` holds production.bzl's entry, given through a macro,
# equal to it, with each label in a string_keyed_label_dict. They are in a
# module of their own, `viewer`, which uses the install under another
# apparent name, `prod`: Bazel refuses one repository imported twice into a
# module.
mkdir -p "$ws/viewer" || die "creating the viewer module failed"
cat >"$ws/viewer/production.bzl" <<'BZL'
"""The consumer's rules over a production target and production.bzl."""

load("@parkrevil_rules_yarn//yarn:providers.bzl", "YarnProductionInfo")

def _dump_impl(ctx):
    info = ctx.attr.target[YarnProductionInfo]
    out = ctx.actions.declare_file(ctx.label.name + ".json")
    ctx.actions.write(out, json.encode({
        "packages": [{
            "path": p.path,
            "label": str(p.label),
            "name": p.name,
            "version": p.version,
            "locator": p.locator,
            "files": p.files.path,
            "executables": p.executables,
        } for p in info.packages],
        "links": info.links,
        "directories": info.directories,
        "architectures": info.architectures,
        "yarn_version": info.yarn_version,
        "node_version": info.node_version,
        "default": [f.path for f in ctx.attr.target[DefaultInfo].files.to_list()],
    }))
    return [DefaultInfo(files = depset([out], transitive = [ctx.attr.target[DefaultInfo].files]))]

production_dump = rule(
    implementation = _dump_impl,
    attrs = {"target": attr.label(providers = [YarnProductionInfo])},
)

def _view_impl(ctx):
    info = ctx.attr.target[YarnProductionInfo]
    view = json.decode(ctx.attr.view)
    problems = []
    if [p.path for p in info.packages] != [p["path"] for p in view["packages"]]:
        problems.append("paths differ")
    for p, v in zip(info.packages, view["packages"]):
        for field in ["name", "version", "locator", "executables"]:
            if getattr(p, field) != v[field]:
                problems.append("{}: {} differs".format(p.path, field))
        if str(p.label) != v["label"]:
            problems.append("{}: label {} against {}".format(p.path, p.label, v["label"]))
        held = ctx.attr.srcs[p.path][DefaultInfo].files.to_list()
        if held != [p.files]:
            problems.append("{}: the label's files are {}, not {}".format(p.path, held, p.files))
    if info.links != view["links"]:
        problems.append("links differ")
    if info.directories != view["directories"]:
        problems.append("directories differ")
    if problems:
        fail("production.bzl and YarnProductionInfo disagree:\n  " + "\n  ".join(problems))
    out = ctx.actions.declare_file(ctx.label.name + ".ok")
    ctx.actions.write(out, "ok\n")
    return [DefaultInfo(files = depset([out]))]

_view = rule(
    implementation = _view_impl,
    attrs = {
        "srcs": attr.string_keyed_label_dict(allow_files = True),
        "target": attr.label(providers = [YarnProductionInfo]),
        "view": attr.string(),
    },
)

def production_view(name, target, entry):
    _view(
        name = name,
        target = target,
        srcs = {p.path: p.label for p in entry.packages},
        view = json.encode({
            "packages": [{
                "path": p.path,
                "label": str(p.label),
                "name": p.name,
                "version": p.version,
                "locator": p.locator,
                "executables": p.executables,
            } for p in entry.packages],
            "links": entry.links,
            "directories": entry.directories,
        }),
    )
BZL
cat >"$ws/viewer/MODULE.bazel" <<'MODULE'
module(name = "viewer")

bazel_dep(name = "parkrevil_rules_yarn")

yarn = use_extension("@parkrevil_rules_yarn//yarn:extensions.bzl", "yarn")
use_repo(yarn, prod = "npm")
MODULE
cat >"$ws/viewer/BUILD.bazel" <<'BUILD'
load("@prod//:production.bzl", "PRODUCTION")
load(":production.bzl", "production_view")

production_view(
    name = "view",
    entry = PRODUCTION["packages/app"],
    target = "@prod//:packages/app/production",
)
BUILD
printf '
bazel_dep(name = "viewer")
local_path_override(
    module_name = "viewer",
    path = "viewer",
)
' >>"$ws/MODULE.bazel"
cat >>"$ws/BUILD.bazel" <<'BUILD'

load("@viewer//:production.bzl", "production_dump")

production_dump(
    name = "dump",
    target = "@npm//:packages/app/production",
)
BUILD

last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin \
  || fail_with "$last_log" "locking and pinning the project failed"

execroot=$(b info execution_root 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find Bazel's execution root"
dump() { last_log="$work/dump.log"; b build //:dump >"$last_log" 2>&1 && cp "$bazel_bin/dump.json" "$work/$1.json"; }

# The ground truth: the pinned Yarn, given a fresh copy of the project's
# manifests, lockfile, patches and link: directory, the registry, the
# node-modules linker, scripts disabled and the install's architectures.
# Yarn makes a bin target executable only when its real path is inside the
# project's path as Yarn was given it (the node-modules linker in 4.18.0:
# `contains(project.cwd, realpath(target)) && chmod(target, 0o755)`), so
# the project is given by its real path, as the install's own runs, whose
# working directory the system reports, have it.
truth() {
  local t
  t="$(cd "$work" && pwd -P)/truth"
  rm -rf "$t" && mkdir -p "$t" || return 1
  (cd "$p" && cp -R package.json yarn.lock patches packages vendor "$t/") || return 1
  find "$t/packages" -name '*.js' -delete
  { cat "$ws/.yarnrc.yml"; printf '\nnodeLinker: node-modules\nenableScripts: false\nsupportedArchitectures:\n  os: ["%s"]\n  cpu: ["%s"]\n  libc: %s\n' "$host_os" "$host_cpu" "$host_libc"; } >"$t/.yarnrc.yml"
  last_log="$work/truth.log"
  b run //:yarn -- --cwd "$t" workspaces focus app --production >"$last_log" 2>&1
}

# Compares the dump with the ground truth (mode `compare`), or lays the
# target out in a new directory and requires each workspace's production
# dependencies there (mode `relocate`).
cat >"$work/production.js" <<'JS'
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const [mode, dumpFile, execroot, root, out] = process.argv.slice(2);
const dump = JSON.parse(fs.readFileSync(dumpFile, "utf8"));
const problems = [];
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
// Every file under `dir`, by path, with its hash and owner execute bit,
// leaving out what `skip` names and all under it.
function files(dir, skip = () => false) {
  const out = new Map();
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      if (skip(r)) continue;
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isDirectory()) walk(r);
      else out.set(r, {sha: st.isFile() ? sha(path.join(dir, r)) : `link ${fs.readlinkSync(path.join(dir, r))}`, exec: (st.mode & 0o100) !== 0});
    }
  };
  walk("");
  return out;
}

if (mode === "compare") {
  // Yarn's tree on disk, without following any link: each directory holding
  // a package.json under a node_modules directory is a location; each
  // symlink is a link.
  const locations = new Map();
  const links = {};
  const scan = (nm) => {
    let names;
    try { names = fs.readdirSync(path.join(root, nm)).sort(); } catch { return; }
    for (const name of names) {
      const r = `${nm}/${name}`;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) { links[r] = fs.readlinkSync(path.join(root, r)); continue; }
      if (!st.isDirectory()) continue;
      if (name === ".bin" || (name.startsWith("@") && !fs.existsSync(path.join(root, r, "package.json")))) { scan(r); continue; }
      if (fs.existsSync(path.join(root, r, "package.json"))) {
        const m = JSON.parse(fs.readFileSync(path.join(root, r, "package.json"), "utf8"));
        locations.set(r, `${m.name}@${m.version}`);
        scan(`${r}/node_modules`);
      }
    }
  };
  scan("node_modules");
  for (const ws of fs.readdirSync(path.join(root, "packages"))) scan(`packages/${ws}/node_modules`);
  const got = new Map(dump.packages.map((p) => [p.path, p]));
  for (const [loc, id] of locations) {
    const p = got.get(loc);
    if (!p) { problems.push(`${loc} (${id}) is missing from the target`); continue; }
    if (`${p.name}@${p.version}` !== id) problems.push(`${loc} is ${p.name}@${p.version} in the target, ${id} in Yarn's tree`);
    // Yarn's nested locations and the .bin beside them are not the package's.
    const nested = (r) => locations.has(`${loc}/${r}`) || (/(^|\/)node_modules\/\.bin$/.test(r) && [...locations.keys()].some((l) => l.startsWith(`${loc}/${r.slice(0, -".bin".length)}`)));
    const mine = files(path.join(root, loc), nested);
    const theirs = files(path.join(execroot, p.files));
    for (const f of new Set([...mine.keys(), ...theirs.keys()])) {
      if (!mine.has(f)) problems.push(`${loc}: the artifact has ${f}, which Yarn's tree does not`);
      else if (!theirs.has(f)) problems.push(`${loc}: Yarn's tree has ${f}, which the artifact does not`);
      else if (mine.get(f).sha !== theirs.get(f).sha) problems.push(`${loc}: ${f} differs`);
    }
    const exec = [...mine].filter(([, v]) => v.exec).map(([k]) => k).sort();
    if (JSON.stringify(exec) !== JSON.stringify([...p.executables].sort())) problems.push(`${loc}: executables ${JSON.stringify(p.executables)}, Yarn's tree ${JSON.stringify(exec)}`);
  }
  for (const loc of got.keys()) if (!locations.has(loc)) problems.push(`${loc} is in the target, not in Yarn's tree`);
  if (JSON.stringify(Object.entries(links).sort()) !== JSON.stringify(Object.entries(dump.links).sort())) {
    problems.push(`links: the target's ${JSON.stringify(dump.links)}, Yarn's ${JSON.stringify(links)}`);
  }
} else if (mode === "relocate") {
  // root: the project, whose directories the target names are copied in.
  fs.rmSync(out, {recursive: true, force: true});
  for (const p of dump.packages) {
    const to = path.join(out, p.path);
    fs.mkdirSync(path.dirname(to), {recursive: true});
    fs.cpSync(path.join(execroot, p.files), to, {recursive: true, dereference: false});
    for (const [f] of files(to)) fs.chmodSync(path.join(to, f), p.executables.includes(f) ? 0o755 : 0o644);
  }
  for (const [link, target] of Object.entries(dump.links)) {
    if (path.isAbsolute(target)) problems.push(`${link} -> ${target} is absolute`);
    const resolved = path.resolve(path.dirname(path.join(out, link)), target);
    if (!resolved.startsWith(out + "/")) problems.push(`${link} -> ${target} leaves the tree`);
    fs.mkdirSync(path.dirname(path.join(out, link)), {recursive: true});
    fs.symlinkSync(target, path.join(out, link));
  }
  for (const dir of dump.directories) {
    fs.cpSync(path.join(root, dir), path.join(out, dir), {recursive: true, filter: (s) => !s.split(path.sep).includes("node_modules")});
  }
  // Each workspace in the closure requires its production dependencies.
  const {createRequire} = require("module");
  // app, the focused workspace, is always among them.
  for (const dir of new Set(["packages/app", ...dump.directories.filter((d) => d.startsWith("packages/"))])) {
    const manifest = JSON.parse(fs.readFileSync(path.join(out, dir, "package.json"), "utf8"));
    const req = createRequire(path.join(out, dir, "package.json"));
    for (const dep of Object.keys(manifest.dependencies || {})) {
      try { req(dep); } catch (e) { problems.push(`${dir} cannot require ${dep}: ${e.message.split("\n")[0]}`); }
    }
  }
}
if (problems.length > 0) {
  console.log(problems.join("\n"));
  process.exit(1);
}
JS
compare() { last_log="$work/build.log"; "$node" "$work/production.js" compare "$work/$1.json" "$execroot" "$(cd "$work" && pwd -P)/truth" >"$last_log" 2>&1; }
relocate() { last_log="$work/build.log"; "$node" "$work/production.js" relocate "$work/$1.json" "$execroot" "$p" "$work/relocated" >"$last_log" 2>&1; }
# Reads one value from a dump: `q <dump> <expression over d>`.
q() { "$node" -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(eval(process.argv[2]))' "$work/$1.json" "$2"; }
at() { q "$1" "JSON.stringify((d.packages.find((p) => p.path === '$2') || {}).$3)"; }
has_name() { [ "$(q "$1" "d.packages.some((p) => p.name === '$2')")" = true ]; }

echo "# Yarn's selection"

truth || fail_with "$last_log" "Yarn's own production focus failed"
dump main || fail_with "$last_log" "building the production target failed"
compare main
record $? "Yarn's selection: the target's locations, names, versions, files, executables and links are exactly those of Yarn's own run, under umask 027"
relocate main
record $? "Relocated: every link is relative and inside the new directory, and each workspace in the closure requires its production dependencies there"

echo
echo "# scenarios"

! has_name main tagged && ! has_name main cyc-a && ! has_name main cyc-b && ! has_name main @fx/other
record $? "No dev dependencies: neither the root's, app's nor lib's dev dependencies are in the target"
has_name main peerer && ! has_name main @fx/scoped
record $? "Optional peer provided only by a dev dependency: the peer is not in the target"
[ "$(q main 'd.links["node_modules/lib"]')" = ../packages/lib ] && [ "$(q main 'd.links["node_modules/greeting"]')" = ../vendor/greeting ] \
  && [ "$(q main 'JSON.stringify(d.directories)')" = '["packages/app","packages/lib","vendor/greeting"]' ] \
  && has_name main left && ! has_name main shape-case
record $? "Workspace and link edges: lib's dependencies are in, the link: directory's are not, both links and both directories are given"
[ "$(at main node_modules/right version)" = '"1.0.0"' ] && [ "$(at main node_modules/pb-two/node_modules/right version)" = '"2.0.0"' ]
record $? "Hoisting conflict: right 1 at node_modules/right, right 2 under pb-two, as in Yarn's run"
[ "$(at main node_modules/peerbin executables)" = '["cli.js"]' ] && [ "$(q main 'd.links["node_modules/.bin/peerbin"]')" = ../peerbin/cli.js ]
record $? "Executable bin target: the 644 cli.js is among the location's executables, and its .bin link among the links"
[ -f "$execroot/$(q main "d.packages.find((p) => p.name === 'nm-shipper').files")/test/node_modules/private/index.js" ]
record $? "Package shipping its own node_modules: its files are in the package's artifact"
scripted=$(q main "d.packages.find((p) => p.name === 'scripted').files")
[ -f "$execroot/$scripted/index.js" ] && [ ! -e "$execroot/$scripted/postinstall-ran" ]
record $? "No lifecycle scripts: the file scripted's postinstall writes is not in its artifact (a focus that ran it fails the comparison with the install: tasks.md 4.4)"
[ "$(at main node_modules/left label)" != "$(at main packages/lib/node_modules/left label)" ] \
  && grep -q patched "$execroot/$(q main "d.packages.find((p) => p.path === 'packages/lib/node_modules/left').files")/index.js" \
  && ! grep -q patched "$execroot/$(q main "d.packages.find((p) => p.path === 'node_modules/left').files")/index.js"
record $? "Patched and unpatched: two labels, each artifact holding its own files"
[ "$(at main node_modules/peerbin label)" = "$(at main node_modules/pb-two/node_modules/peerbin label)" ] \
  && [ "$(at main node_modules/pb-two/node_modules/peerbin executables)" = '["cli.js"]' ] \
  && [ "$(at main node_modules/peerbin locator)" != "$(at main node_modules/pb-two/node_modules/peerbin locator)" ]
record $? "One package at several locations: one label for both of peerbin's virtual instances, each with its own executables"
has_name main "tool-$host_os-$host_cpu" && [ "$(q main "d.packages.filter((p) => p.name.startsWith('tool-')).length")" = 1 ]
record $? "Another platform's package: only the host's tool package is in the target"

b clean >"$work/clean.log" 2>&1
b build @npm//:packages/app/production >"$work/build.log" 2>&1 \
  && "$node" -e '
    const fs = require("fs");
    const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const held = new Set(d.packages.map((p) => p.files.split("/node_modules/.store/")[1]));
    const built = fs.readdirSync(process.argv[2]).map((s) => `${s}/package`);
    const extra = built.filter((s) => !held.has(s));
    if (extra.length > 0 || [...held].some((s) => !built.includes(s))) { console.log(extra, [...held]); process.exit(1); }' \
    "$work/main.json" "$(built)/.store"
record $? "Only the closure is built: from a clean output base, the target builds the store directories it holds and no other"

echo
echo "# production.bzl"

b build @viewer//:view >"$work/build.log" 2>&1
record $? "Loading-time view equals the provider: production.bzl, loaded under the apparent name prod in another module, gives the target's paths, labels, names, versions, locators, executables, links and directories, and each label's files are the location's artifact"
generated="$output_base/external/$npm_repo/production.bzl"
! grep -q 'Label("@' "$generated" && grep -q 'Label("//:store/' "$generated"
record $? "No repository name: every label in production.bzl is written Label(\"//:store/…\")"

# The same project in a second output base.
b2() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" --output_base="$work/obase/second" --max_idle_secs=60 "$@")
}
b2 build @npm//:packages/app/production >"$work/build2.log" 2>&1 \
  && cmp "$generated" "$work/obase/second/external/$npm_repo/production.bzl"
record $? "Deterministic generated file: production.bzl is byte-identical in two output bases"
b2 shutdown >/dev/null 2>&1

echo
echo "# architectures and labels"

architectures "{\"os\": [\"$host_os\", \"linux\"], \"cpu\": [\"$host_cpu\", \"x64\"], \"libc\": [\"glibc\"]}"
dump named || fail_with "$last_log" "building the production target with named architectures failed"
has_name named tool-linux-x64
record $? "Named architectures: with Linux and x86-64 named, the target holds tool-linux-x64"
architectures "$host_architectures"

# A dev dependency of lib on peerer, whose peer lib does not provide, gives
# the install a second virtual instance of peerer, whose store directory
# (peerer-virtual-7bd2f8a49c, from lib's locator) sorts before app's
# (peerer-virtual-b7335207f8), so the target's artifact for peerer moves.
edit "$p/packages/lib/package.json" "(s) => JSON.stringify({...JSON.parse(s), devDependencies: {...JSON.parse(s).devDependencies, peerer: '1.0.0'}}) + '\\n'"
last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin && dump stable \
  || fail_with "$last_log" "relocking with lib's dev dependency on peerer failed"
[ "$(at stable node_modules/peerer files)" != "$(at main node_modules/peerer files)" ] \
  || die "peerer's artifact did not move, so the stable labels case tests nothing: $(at main node_modules/peerer files)"
[ "$(at stable node_modules/peerer label)" = "$(at main node_modules/peerer label)" ]
record $? "Stable labels: a dev dependency that moves peerer's artifact to another of the install's virtual instances leaves peerer's label unchanged"

# Yarn runs a workspace's own install scripts whatever `enableScripts` says, and
# `yarn workspaces focus` has no `--mode=skip-build`.
set_script() { edit "$1" "(s) => JSON.stringify({...JSON.parse(s), scripts: $2}) + '\n'"; }
built_closure() { b build @npm//:packages/app/production >"$work/build.log" 2>&1; }
set_script "$p/package.json" "{postinstall: 'node setup.js'}"
edit "$ws/MODULE.bazel" "(s) => s.replace('production = [\"packages/app\"]', 'production = [\".\", \"packages/app\"]')"
grep -qF 'production = [".", ' "$ws/MODULE.bazel" || die "naming the root for production failed"
built_closure && b build @npm//:production >"$work/build.log" 2>&1
record $? "The root's own postinstall, whose file the install does not have: its closure does not run it"
edit "$ws/MODULE.bazel" "(s) => s.replace('production = [\".\", \"packages/app\"]', 'production = [\"packages/app\"]')"
set_script "$p/package.json" 'undefined'
set_script "$p/packages/app/package.json" "{postinstall: 'node -e \"require(\\'fs\\').writeFileSync(process.env.PROJECT_CWD + \\'/node_modules/marker\\', \\'\\')\"'}"
built_closure
record $? "The workspace's own postinstall, which writes into node_modules: the closure does not run it"
set_script "$p/packages/app/package.json" "undefined"
edit "$p/package.json" "(s) => JSON.stringify({...JSON.parse(s), dependenciesMeta: {scripted: {built: true}, left: null}}) + '\n'"
last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin || fail_with "$last_log" "relocking with dependenciesMeta failed"
built_closure
record $? "A package dependenciesMeta asks to build: the closure does not run its postinstall"

edit "$ws/MODULE.bazel" "(s) => s.replace('\n    production = [\"packages/app\"],', '')"
b build @npm//:node_modules >"$work/build.log" 2>&1 \
  && grep -qx 'PRODUCTION = {}' "$output_base/external/$npm_repo/production.bzl" \
  && [ -z "$(b query 'filter("store/", @npm//:all)' 2>"$work/query.log")" ]
record $? "No production entries: production.bzl defines PRODUCTION = {}, and no store target exists"

consumer_finish
