#!/usr/bin/env bash
# yarn.install's hoisted layout against Yarn itself: the pinned Yarn, run here
# on a fresh copy of the project with the node-modules linker and scripts
# disabled, is the ground truth. The test stages `:hoisted`'s data the way a
# consumer would (each package location a link to its package's directory
# artifact, the bins and links created with Yarn's targets, the workspaces
# copied in) and compares that, file by file and link by link through the
# location links, with Yarn's tree. The staged layout then runs under
# `node --preserve-symlinks --preserve-symlinks-main`, giving what Yarn's
# tree gives under plain Node.js: a workspace's requires, and each `.bin`
# entry. Then two fetches from clean caches give the same listing, `build`
# is refused, and what `hoisted` refuses before any Yarn run.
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

# shellcheck disable=SC1090
source "$(rlocation _main/tests/integration/consumer.sh)" || { echo >&2 "cannot find consumer.sh"; exit 2; }
consumer_setup "$@"

# The project, in proj/: workspace `backend` depends on workspace `app`
# through `link:`, on pb-one and pb-two, which need
# right 1 and right 2 (a hoisting conflict, so right 2 is nested), and on
# peerer, whose optional peer app satisfies from a dev dependency, so the
# install has two instances of peerer and the layout one location; backend
# has a dev dependency, and the root a dev dependency with a bin (tool, whose
# platform packages are optional dependencies). pb-one and pb-two each get
# their own peerbin, whose bin requires a file of its own and its peer.
# backend depends on shape-prefix, whose files are named where the orders
# of the listing's digest could part (fp/ beside fp.js, U+FF61 and
# U+1F600).
p="$ws/proj"
mkdir -p "$p/packages/app" "$p/packages/backend" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"],\n  "devDependencies": {"tool": "1.0.0"}\n}\n' >"$p/package.json"
app_manifest='{"name": "app", "version": "1.0.0", "dependencies": {"peerer": "1.0.0", "right": "1.0.0"}, "devDependencies": {"@fx/scoped": "1.0.0"}}'
backend_manifest='{"name": "backend", "version": "1.0.0", "dependencies": {"app": "link:../app", "pb-one": "1.0.0", "pb-two": "1.0.0", "peerer": "1.0.0", "shape-prefix": "1.0.0"}, "devDependencies": {"cyc-a": "1.0.0"}}'
printf '%s\n' "$app_manifest" >"$p/packages/app/package.json"
printf '%s\n' "$backend_manifest" >"$p/packages/backend/package.json"
printf 'module.exports = "app";\n' >"$p/packages/app/index.js"
printf 'module.exports = "backend";\n' >"$p/packages/backend/index.js"
printf 'exports_files(glob(["**/package.json"]) + [".yarnrc.yml", "pins.json", "yarn.lock"])\n' >"$p/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    hoisted = True,')"
grep -qF 'hoisted = True,' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"
# One named Linux platform, whatever the host: the consumer's case, a macOS
# host fetching for Linux executors, and Linux itself.
linux_architectures='{"os": ["linux"], "cpu": ["x64"], "libc": ["glibc"]}'
architectures "$linux_architectures"
# The platform to build the install's tree for, which holds none of another's.
for_linux=--platforms=//:linux_x86_64
cat >>"$ws/BUILD.bazel" <<'BUILD'

platform(
    name = "linux_x86_64",
    constraint_values = [
        "@platforms//cpu:x86_64",
        "@platforms//os:linux",
    ],
)
BUILD
grep -qF 'bazel_dep(name = "platforms"' "$ws/MODULE.bazel" || printf '\nbazel_dep(name = "platforms", version = "1.1.0")\n' >>"$ws/MODULE.bazel"

# The consumer's view of :hoisted: YarnHoistedInfo as JSON, each File by its
# execution path.
cat >"$ws/hoisted_dump.bzl" <<'BZL'
"""Dumps a hoisted target's YarnHoistedInfo."""

load("@parkrevil_rules_yarn//yarn:providers.bzl", "YarnHoistedInfo")

def _dump_impl(ctx):
    info = ctx.attr.target[YarnHoistedInfo]
    out = ctx.actions.declare_file(ctx.label.name + ".json")
    ctx.actions.write(out, json.encode({
        "packages": {path: f.path for path, f in info.packages.items()},
        "directories_only": [f.is_directory for f in info.packages.values()],
        "bins": info.bins,
        "links": info.links,
        "directories": info.directories,
        "files": [f.path for f in info.files.to_list()],
        "executables": info.executables,
        "made_executable": info.made_executable,
        "listing": info.listing.path,
        "architectures": info.architectures,
        "yarn_version": info.yarn_version,
        "node_version": info.node_version,
        "default": [f.path for f in ctx.attr.target[DefaultInfo].files.to_list()],
    }))
    return [DefaultInfo(files = depset([out, info.listing], transitive = [info.files]))]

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

# The ground truth: the pinned Yarn's install, given a fresh copy of the
# project's manifests and lockfile, the registry, the node-modules linker,
# scripts disabled and the install's architectures, by the project's real
# path, as the install's own runs have it (production_test.sh says why). The
# workspaces' own files are copied in after Yarn ran, as in a checkout, so
# that Node.js can load them there.
truth() {
  local t
  t="$(cd "$work" && pwd -P)/truth"
  rm -rf "$t" && mkdir -p "$t" || return 1
  (cd "$p" && cp -R package.json yarn.lock packages "$t/") || return 1
  find "$t/packages" -name '*.js' -delete
  { cat "$ws/.yarnrc.yml"; printf '\nnodeLinker: node-modules\nenableScripts: false\nsupportedArchitectures:\n  os: ["linux"]\n  cpu: ["x64"]\n  libc: ["glibc"]\n'; } >"$t/.yarnrc.yml"
  last_log="$work/truth.log"
  b run //:yarn -- --cwd "$t" install >"$last_log" 2>&1 || return 1
  (cd "$p" && find packages -name node_modules -prune -o -name '*.js' -exec cp {} "$t/{}" \;)
}

cat >"$work/hoisted.js" <<'JS'
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cp = require("child_process");
const [mode, ...args] = process.argv.slice(2);
const problems = [];
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const dumpOf = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const RECORDS = ["node_modules/.yarn-state.yml", "node_modules/.package-map.json"];
// Every file and link under each node_modules directory of `root` (the
// root's, and each of packages/*), by path under `root`: a file by its bytes
// and owner execute bit, a link by its target. A link with an absolute
// target is one the staging made, to a package's directory artifact or an
// entry of it, and is followed; Yarn writes only relative ones, which are
// recorded as links. Yarn's own records are not files of the layout.
function entries(root) {
  const out = new Map();
  const walk = (rel) => {
    let names;
    try { names = fs.readdirSync(path.join(root, rel)).sort(); } catch { return; }
    for (const name of names) {
      const r = `${rel}/${name}`;
      if (RECORDS.includes(r)) continue;
      const full = path.join(root, r);
      let st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        if (!path.isAbsolute(target)) { out.set(r, {link: target}); continue; }
        st = fs.statSync(full);
      }
      if (st.isDirectory()) walk(r);
      else out.set(r, {sha: sha(full), exec: (st.mode & 0o100) !== 0});
    }
  };
  walk("node_modules");
  let workspaces = [];
  try { workspaces = fs.readdirSync(path.join(root, "packages")).sort(); } catch {}
  for (const w of workspaces) walk(`packages/${w}/node_modules`);
  return out;
}
// Strings in the order of their UTF-8 bytes.
const utf8 = (a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
// A directory's content digest, by the definition the README gives,
// computed here: a depth-first walk, each directory's names in UTF-8 byte
// order, one JSON array and a newline per entry, hashed as UTF-8;
// `skip(relative)` leaves an entry out.
function digest(dir, skip) {
  let text = "";
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort(utf8)) {
      const r = rel ? `${rel}/${name}` : name;
      if (skip(r)) continue;
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isSymbolicLink()) text += JSON.stringify(["l", r, fs.readlinkSync(path.join(dir, r))]) + "\n";
      else if (st.isDirectory()) { text += JSON.stringify(["d", r]) + "\n"; walk(r); }
      else text += JSON.stringify(["f", sha(path.join(dir, r)), r]) + "\n";
    }
  };
  walk("");
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

if (mode === "stage") {
  // stage <dump> <execroot> <project> <out>: the layout as a consumer
  // places it. The package artifacts are first copied to <out>.inputs, at
  // their execution paths, and nothing else is: an action's sandbox holds
  // its inputs only, not the install's pnpm links beside them in the output
  // tree, through which Node.js could otherwise resolve what the staged
  // layout does not give. Each package location is a link to its directory
  // artifact; one that others are nested in is a directory of links to the
  // artifact's entries, so that the nested ones can be placed in it. Then
  // the bins and links with Yarn's targets, and the directories they lead
  // into copied from the project.
  const [dumpFile, execroot, project, out] = args;
  const d = dumpOf(dumpFile);
  const inputs = `${out}.inputs`;
  for (const dir of [out, inputs]) {
    fs.rmSync(dir, {recursive: true, force: true});
    fs.mkdirSync(dir, {recursive: true});
  }
  for (const f of d.files) fs.cpSync(path.join(execroot, f), path.join(inputs, f), {recursive: true});
  const locations = Object.keys(d.packages).sort();
  for (const location of locations) {
    const from = path.join(inputs, d.packages[location]);
    const to = path.join(out, location);
    fs.mkdirSync(path.dirname(to), {recursive: true});
    if (locations.some((l) => l.startsWith(`${location}/`))) {
      fs.mkdirSync(to);
      for (const name of fs.readdirSync(from)) fs.symlinkSync(path.join(from, name), path.join(to, name));
    } else {
      fs.symlinkSync(from, to);
    }
  }
  for (const [link, target] of [...Object.entries(d.bins), ...Object.entries(d.links)]) {
    fs.mkdirSync(path.dirname(path.join(out, link)), {recursive: true});
    fs.symlinkSync(target, path.join(out, link));
  }
  for (const dir of d.directories) {
    fs.cpSync(path.join(project, dir), path.join(out, dir), {recursive: true, filter: (s) => !s.split(path.sep).includes("node_modules")});
  }
} else if (mode === "compare") {
  // compare <dump> <staged> <truth>: the staged layout is Yarn's tree, file
  // by file through the staging's links and link by link; `executables` are
  // Yarn's execute bits; every file Yarn has executable is executable in
  // the artifacts as Bazel left them here; and `made_executable` is every
  // executable of Yarn's, since the fixture registry serves every file 644
  // (fixture_registry.js, `entry`) and no package of this project gives one
  // another mode.
  const [dumpFile, stagedRoot, truthRoot] = args;
  const d = dumpOf(dumpFile);
  const staged = entries(stagedRoot), truth = entries(truthRoot);
  for (const key of new Set([...staged.keys(), ...truth.keys()])) {
    const a = staged.get(key), b = truth.get(key);
    if (!a) problems.push(`${key} is in Yarn's tree, not in the staged layout`);
    else if (!b) problems.push(`${key} is in the staged layout, not in Yarn's tree`);
    else if (a.link !== b.link || a.sha !== b.sha) problems.push(`${key} differs: ${JSON.stringify(a)} against Yarn's ${JSON.stringify(b)}`);
    else if (b.exec && !a.exec) problems.push(`${key} is executable in Yarn's tree, not in the artifact`);
  }
  const exec = [...truth].filter(([, v]) => v.exec).map(([k]) => k).sort();
  if (!same(exec, d.executables)) problems.push(`executables ${JSON.stringify(d.executables)}, Yarn's ${JSON.stringify(exec)}`);
  if (!same(exec, d.made_executable)) problems.push(`made_executable ${JSON.stringify(d.made_executable)}, Yarn's executables ${JSON.stringify(exec)}`);
  if (exec.length === 0) problems.push("Yarn's tree has no executable file, so the execute bits were not compared");
} else if (mode === "listing") {
  // listing <dump> <execroot> <truth>: the listing names each location with
  // a digest that is both the directory artifact's in the output base and
  // that of Yarn's own location (but its own node_modules, which holds
  // Yarn's nested locations and bins), walked here; then the bins, links,
  // directories, executables and those Yarn made executable as Yarn's tree
  // has them.
  const [dumpFile, execroot, truthRoot] = args;
  const d = dumpOf(dumpFile);
  const lines = fs.readFileSync(path.join(execroot, d.listing), "utf8").split("\n");
  if (lines.pop() !== "") problems.push("the listing does not end with a newline");
  const truth = entries(truthRoot);
  const kinds = "pbldxm";
  const arity = {p: 4, b: 3, l: 3, d: 2, x: 2, m: 2};
  let last = 0;
  const of = {p: [], b: [], l: [], d: [], x: [], m: []};
  for (const line of lines) {
    let fields;
    try { fields = JSON.parse(line); } catch { fields = null; }
    if (!Array.isArray(fields) || JSON.stringify(fields) !== line || !(fields[0] in arity) || fields.length !== arity[fields[0]] || !fields.every((f) => typeof f === "string")) {
      problems.push(`malformed: ${line}`);
      continue;
    }
    const k = kinds.indexOf(fields[0]);
    if (k < last) problems.push(`out of order: ${line}`);
    last = Math.max(last, k);
    of[fields[0]].push(fields.slice(1));
  }
  for (const kind of kinds) {
    const paths = of[kind].map(([p]) => p);
    if (!same([...paths].sort(utf8), paths)) problems.push(`${kind} lines not in UTF-8 byte order of path`);
  }
  if (!same(of.p.map(([p]) => p).sort(), Object.keys(d.packages).sort())) problems.push("the listing's locations are not the provider's");
  for (const [location, target, listed] of of.p) {
    const artifact = digest(path.join(execroot, d.packages[location]), () => false);
    const yarns = digest(path.join(truthRoot, location), (r) => r === "node_modules");
    if (listed !== artifact) problems.push(`${location} (${target}): listed ${listed}, the artifact's ${artifact}`);
    if (listed !== yarns) problems.push(`${location} (${target}): listed ${listed}, Yarn's location's ${yarns}`);
  }
  const yarnLinks = [...truth].filter(([, v]) => v.link !== undefined).map(([k, v]) => JSON.stringify([k, v.link])).sort();
  if (!same([...of.b, ...of.l].map((x) => JSON.stringify(x)).sort(), yarnLinks)) problems.push(`bins and links ${JSON.stringify([...of.b, ...of.l])}, Yarn's links ${JSON.stringify(yarnLinks)}`);
  if (!of.b.every(([l]) => /(^|\/)node_modules\/\.bin\//.test(l))) problems.push(`a b line is not a .bin entry: ${JSON.stringify(of.b)}`);
  if (!same(of.d.map(([p]) => p), d.directories)) problems.push(`directories ${JSON.stringify(of.d)}, the provider's ${d.directories}`);
  const exec = [...truth].filter(([, v]) => v.exec).map(([k]) => k).sort(utf8);
  if (!same(of.x.map(([p]) => p), exec)) problems.push(`x lines ${JSON.stringify(of.x)}, Yarn's executables ${exec}`);
  if (!same(of.m.map(([p]) => p), exec)) problems.push(`m lines ${JSON.stringify(of.m)}, Yarn's executables ${exec} (every file is 644 in the fixture's tarballs)`);
  // The fixture's shape-prefix holds fp/ beside fp.js, U+FF61 and U+1F600:
  // its digest is where the orders a digest could take part.
  if (!of.p.some(([p]) => p === "node_modules/shape-prefix")) problems.push("shape-prefix is not in the listing, so the digest's order was not exercised");
} else if (mode === "run") {
  // run <staged> <truth> <workspace> <names...>: requires each name from the
  // workspace, and runs every `.bin` entry of Yarn's tree, in Yarn's tree
  // under plain Node.js and in the staged layout under
  // --preserve-symlinks --preserve-symlinks-main; each must give the same,
  // and none fail. A bin is run in the staged layout by its target, the
  // link's path joined with Yarn's relative target, since under
  // --preserve-symlinks-main the main module keeps the path it is given.
  const [stagedRoot, truthRoot, workspace, ...names] = args;
  const flags = ["--preserve-symlinks", "--preserve-symlinks-main"];
  const probe = `const out = {}; for (const n of ${JSON.stringify(names)}) { try { const m = require(n); out[n] = m && typeof m.other === "function" ? m.name + "->" + m.other() : m; } catch (e) { out[n] = "cannot require: " + e.code; } } console.log(JSON.stringify(out));\n`;
  const node = (root, argv) => {
    const r = cp.spawnSync(process.execPath, argv, {cwd: path.join(root, workspace), encoding: "utf8", env: {PATH: process.env.PATH}});
    return {status: r.status, out: r.stdout, err: r.stderr};
  };
  for (const root of [stagedRoot, truthRoot]) fs.writeFileSync(path.join(root, workspace, "probe.js"), probe);
  const s = node(stagedRoot, [...flags, "probe.js"]), t = node(truthRoot, ["probe.js"]);
  if (s.status !== 0 || t.status !== 0 || s.out !== t.out || s.out.includes("cannot require")) problems.push(`requires from ${workspace}: staged ${JSON.stringify(s)}, Yarn's ${JSON.stringify(t)}`);
  else console.log(`requires: ${s.out.trim()}`);
  const bins = [...entries(truthRoot)].filter(([k, v]) => v.link !== undefined && /(^|\/)node_modules\/\.bin\//.test(k));
  if (bins.length === 0) problems.push("Yarn's tree has no .bin entry");
  for (const [bin, {link}] of bins) {
    const sb = node(stagedRoot, [...flags, path.join(stagedRoot, path.dirname(bin), link)]);
    const tb = node(truthRoot, [path.join(truthRoot, bin)]);
    if (sb.status !== 0 || tb.status !== 0 || sb.out !== tb.out) problems.push(`${bin}: staged ${JSON.stringify(sb)}, Yarn's ${JSON.stringify(tb)}`);
    else console.log(`${bin}: ${sb.out.trim()}`);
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
truth_root="$(cd "$work" && pwd -P)/truth"
dump main || fail_with "$last_log" "building the hoisted target failed"
"$node" -e '
  const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const values = [...new Set(Object.values(d.packages))].sort();
  process.exit(d.directories_only.every((x) => x) && JSON.stringify([...d.files].sort()) === JSON.stringify(values) && JSON.stringify([...d.default].sort()) === JSON.stringify(values) && values.length < Object.keys(d.packages).length ? 0 : 1);' "$work/main.json"
record $? "Data over the artifacts: every location maps to a directory artifact, files and DefaultInfo are those artifacts, each once, and some artifact serves several locations"
stage="$work/staged"
helper stage "$work/main.json" "$execroot" "$p" "$stage" || fail_with "$last_log" "staging the layout failed"
helper compare "$work/main.json" "$stage" "$truth_root"
record $? "Yarn's tree: the staged layout's files (through its links to the artifacts) and links are exactly those of Yarn's own install with the node-modules linker; executables and made_executable are Yarn's execute bits"
helper listing "$work/main.json" "$execroot" "$truth_root"
record $? "The listing: each location's digest is the artifact's and Yarn's location's, walked here; its bins and links are Yarn's links, its executables Yarn's"
modes=$("$node" -e '
  const fs = require("fs"), path = require("path");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); const seen = new Set();
  const walk = (dir) => { for (const n of fs.readdirSync(dir)) { const f = path.join(dir, n); const st = fs.lstatSync(f); if (st.isDirectory()) walk(f); else if (st.isFile()) seen.add((st.mode & 0o777).toString(8)); } };
  for (const f of d.files) walk(path.join(process.argv[2], f)); console.log([...seen].sort().join(","));' "$work/main.json" "$execroot")
echo "  (modes of the package artifacts' files as Bazel left them in the output tree: $modes)"

echo
echo "# scenarios"

has() { [ -e "$stage/$1" ]; }
has node_modules/cyc-a/package.json && has node_modules/tool/package.json && has node_modules/@fx/scoped/package.json
record $? "Dev dependencies: the root's, app's and backend's dev dependencies are in the layout"
[ "$(q main 'JSON.stringify(Object.keys(d.links).sort())')" = '["node_modules/app","node_modules/backend","packages/backend/node_modules/app"]' ] \
  && [ "$(q main 'd.links["packages/backend/node_modules/app"]')" = ../../app ] \
  && [ "$(q main 'JSON.stringify(d.directories)')" = '["packages/app","packages/backend"]' ] \
  && [ "$(q main 'Object.keys(d.packages).filter((k) => k === "node_modules/app" || k === "node_modules/backend" || k.startsWith("packages/backend/node_modules/app")).length')" = 0 ]
record $? "Links into workspaces: the root's links to both workspaces and backend's link: link to app are links, with both directories, and no package location"
[ "$(q main 'd.bins["node_modules/.bin/fx-tool"]')" = ../tool/cli.js ] && [ "$(q main 'd.executables.includes("node_modules/tool/cli.js")')" = true ]
record $? "A dev dependency's bin: node_modules/.bin/fx-tool is a bin with Yarn's target, which is among the executables"
[ -f "$stage/node_modules/right/package.json" ] && [ -f "$stage/node_modules/pb-two/node_modules/right/package.json" ] \
  && grep -q "right 1" "$stage/node_modules/right/index.js" && grep -q "right 2" "$stage/node_modules/pb-two/node_modules/right/index.js" \
  && [ -d "$stage/node_modules/pb-two" ] && [ ! -L "$stage/node_modules/pb-two" ]
record $? "Hoisting conflict: right 1 at node_modules/right, right 2 nested under pb-two, which is staged as a directory to hold it"
peerer_stores=$(b build "$for_linux" @npm//:node_modules >"$work/build.log" 2>&1 && ls -d "$(b info "$for_linux" bazel-bin 2>"$work/query.log")/external/$npm_repo/node_modules"/.store/peerer-* 2>/dev/null | grep -c .)
[ "$peerer_stores" = 2 ] && [ "$(q main 'Object.keys(d.packages).filter((k) => k.endsWith("/peerer")).length')" = 1 ]
record $? "A package with two peer sets: the install has two instances of peerer ($peerer_stores), the layout one location"
[ -f "$stage/node_modules/tool-linux-x64/package.json" ] && [ "$(find "$stage/node_modules/" -maxdepth 1 -name 'tool-*' | grep -c .)" = 1 ]
record $? "Named platform: only tool-linux-x64 of tool's platform packages is in the layout"
[ "$(q main 'JSON.stringify(d.architectures)')" = '{"cpu":["x64"],"libc":["glibc"],"os":["linux"]}' ] && [ "$(q main d.yarn_version)" = 4.18.0 ]
record $? "Provider data: the architectures and Yarn version the install used"

echo
echo "# staged beside the workspaces"

helper run "$stage" "$truth_root" packages/backend app pb-one pb-two peerer cyc-a right tool @fx/scoped shape-prefix shape-prefix/fp shape-prefix/fp.js
ran=$?
[ "$ran" = 0 ] && sed 's/^/  /' "$work/build.log"
record $ran "Requires and bins: under --preserve-symlinks --preserve-symlinks-main the staged layout gives what Yarn's tree gives under plain Node.js, for backend's dependencies, its dev dependency cyc-a, right, tool and @fx/scoped, which it does not declare, and every .bin entry"
[ "$(cd "$stage/packages/backend" && env -i PATH="$(dirname "$node"):/usr/bin:/bin" NODE_OPTIONS="--preserve-symlinks --preserve-symlinks-main" "$stage/node_modules/.bin/fx-tool" 2>"$work/build.log")" = "tool cli" ]
record $? "A .bin entry runs as a program: node_modules/.bin/fx-tool, executed through its link to the artifact, prints its output"

echo
echo "# reproducible"

# A second output base, so that the install and Yarn's hoisted run happen
# again from nothing: the consumer's .bazelrc already keeps no repository
# contents cache, and the flag here says so where it matters.
b2() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" --output_base="$work/obase/second" --max_idle_secs=60 "$@" --repo_contents_cache=)
}
execroot2=$(b2 info execution_root 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find the second output base's execution root"
bazel_bin2=$(b2 info bazel-bin 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find the second output base's bazel-bin"
last_log="$work/dump2.log"
b2 build //:dump >"$last_log" 2>&1 && cp "$bazel_bin2/dump.json" "$work/second.json" || fail_with "$last_log" "building the hoisted target in a second output base failed"
[ "$(readlink "$work/obase/second/external/$npm_repo" 2>/dev/null)" = "" ] || die "the second output base reused a cached install repository, so the reproducibility case tests nothing"
cmp "$execroot/$(q main d.listing)" "$execroot2/$(q second d.listing)" >"$work/build.log" 2>&1 \
  && [ "$(q main 'JSON.stringify(Object.keys(d.packages))')" = "$(q second 'JSON.stringify(Object.keys(d.packages))')" ] \
  && "$node" "$work/hoisted.js" stage "$work/second.json" "$execroot2" "$p" "$work/staged2" >>"$work/build.log" 2>&1 \
  && "$node" "$work/hoisted.js" compare "$work/second.json" "$work/staged2" "$truth_root" >>"$work/build.log" 2>&1 \
  && "$node" "$work/hoisted.js" listing "$work/second.json" "$execroot2" "$truth_root" >>"$work/build.log" 2>&1
record $? "Two clean fetches: a second output base with no repository contents cache gives a byte-identical listing, the same locations, and staged, again Yarn's tree"
echo "  (listing SHA-256: $("$node" -p 'require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex")' "$execroot/$(q main d.listing)"))"
b2 shutdown >/dev/null 2>&1

echo
echo "# built packages"

hoisted() { b build @npm//:hoisted >"$work/build.log" 2>&1; }
edit "$ws/MODULE.bazel" "(s) => s.replace('\n    hoisted = True,', '\n    build = [\"native\"],\n    hoisted = True,')"
grep -qF 'build = ["native"],' "$ws/MODULE.bazel" || die "setting build failed"
! hoisted && log_has '`hoisted` is given with `build` (native), and the hoisted layout cannot hold a built package'
record $? "hoisted with build: fetching fails naming the packages, though none is in the project, since the check is made before any Yarn run"
edit "$ws/MODULE.bazel" "(s) => s.replace('\n    build = [\"native\"],', '')"
! grep -qF 'build = ' "$ws/MODULE.bazel" || die "removing build failed"

echo
echo "# refusals"

relock || fail_with "$last_log" "relocking the project failed"
architectures '{}'
! hoisted && log_has '`hoisted` is given without `supported_architectures`'
record $? "Architectures not named: fetching fails naming both attributes"
architectures '{"os": ["linux", "darwin"], "cpu": ["x64"], "libc": ["glibc"]}'
! hoisted && log_has '`supported_architectures` names ["linux","darwin"] for `os`'
record $? "Two systems named: fetching fails naming the key, since the layout is for one platform"
architectures '{"os": ["linux"], "cpu": ["current"], "libc": ["glibc"]}'
! hoisted && log_has '`supported_architectures` names ["current"] for `cpu`'
record $? "The host's CPU: current is refused, since the layout must not depend on the host that fetches it"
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
b build "$for_linux" @npm//:node_modules >"$work/build.log" 2>&1 \
  && [ -z "$(b query 'filter("hoisted|store/", @npm//:all)' 2>"$work/query.log")" ] \
  && [ ! -e "$output_base/external/$npm_repo/hoisted.json" ] && [ ! -e "$output_base/external/$npm_repo/_rules_yarn/hoisted" ]
record $? "Without hoisted: no hoisted target, no store target and no listing exist"

consumer_finish
