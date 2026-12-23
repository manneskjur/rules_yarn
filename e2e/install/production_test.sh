#!/usr/bin/env bash
# A workspace's production target, laid out as an image would lay it out: each
# package copied to its path with its executables' modes, each link created,
# and the project directories it names copied in; then the workspace requires
# each of its production dependencies from there.
#
# Usage: production_test.sh <rlocation of Node.js> <of the manifest> <workspace>

# --- begin runfiles.bash initialization v3 ---
set -uo pipefail; set +e; f=bazel_tools/tools/bash/runfiles/runfiles.bash
# shellcheck disable=SC1090
source "${RUNFILES_DIR:-/dev/null}/$f" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "${RUNFILES_MANIFEST_FILE:-/dev/null}" | cut -f2- -d' ')" 2>/dev/null || \
  source "$0.runfiles/$f" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "$0.runfiles_manifest" | cut -f2- -d' ')" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "$0.exe.runfiles_manifest" | cut -f2- -d' ')" 2>/dev/null || \
  { echo>&2 "ERROR: cannot find $f"; exit 1; }; f=; set -e
# --- end runfiles.bash initialization v3 ---

node="$(rlocation "$1")"
manifest="$(rlocation "$2")"
[[ -x "$node" && -f "$manifest" ]] || { echo >&2 "FAIL: cannot find Node.js or the manifest"; exit 1; }
out="$TEST_TMPDIR/production"
runfiles="$(rlocation _main/package.json)"
runfiles="${runfiles%/_main/package.json}"

"$node" - "$manifest" "$runfiles" "$out" "$3" <<'JS'
const fs = require("fs");
const path = require("path");
const {createRequire} = require("module");
const [manifestFile, runfiles, out, workspace] = process.argv.slice(2);
const m = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
const fail = (message) => { console.error(`FAIL: ${message}`); process.exit(1); };
// Copies a tree, following every link: in the test's runfiles, and in a
// sandbox, an artifact's files can each be a link.
const copy = (from, to, skip = () => false) => {
  if (fs.statSync(from).isDirectory()) {
    fs.mkdirSync(to, {recursive: true});
    for (const name of fs.readdirSync(from)) if (!skip(name)) copy(path.join(from, name), path.join(to, name), skip);
  } else fs.copyFileSync(from, to);
};
for (const p of m.packages) {
  const to = path.join(out, p.path);
  fs.mkdirSync(path.dirname(to), {recursive: true});
  copy(path.join(runfiles, p.files), to);
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { fs.chmodSync(path.join(dir, e.name), 0o755); walk(path.join(dir, e.name), r); }
      else fs.chmodSync(path.join(dir, e.name), p.executables.includes(r) ? 0o755 : 0o644);
    }
  };
  fs.chmodSync(to, 0o755);
  walk(to, "");
}
for (const [link, target] of Object.entries(m.links)) {
  if (path.isAbsolute(target)) fail(`${link} -> ${target} is absolute`);
  if (!path.resolve(path.dirname(path.join(out, link)), target).startsWith(out + "/")) fail(`${link} -> ${target} leaves the tree`);
  fs.mkdirSync(path.dirname(path.join(out, link)), {recursive: true});
  fs.symlinkSync(target, path.join(out, link));
}
for (const dir of m.directories) {
  copy(path.join(runfiles, "_main", dir), path.join(out, dir), (name) => name === "node_modules");
}
const manifest = JSON.parse(fs.readFileSync(path.join(out, workspace, "package.json"), "utf8"));
const req = createRequire(path.join(out, workspace, "package.json"));
for (const dep of Object.keys(manifest.dependencies || {})) {
  let resolved;
  try { resolved = fs.realpathSync(req.resolve(dep)); } catch (e) { fail(`${workspace} cannot require ${dep}: ${e.message.split("\n")[0]}`); }
  if (!resolved.startsWith(fs.realpathSync(out) + "/")) fail(`${dep} resolves outside the production tree, to ${resolved}`);
  req(dep);
}
// lib's is-number is the patched one, as the install has it.
if (createRequire(path.join(out, "packages/lib/package.json"))("is-number").patchedByRulesYarnTest !== true) fail("is-number is not the patched one");
// A dev-only or root-only package is not there.
for (const absent of ["typescript", "esbuild"]) if (fs.existsSync(path.join(out, "node_modules", absent))) fail(`${absent} is in the production tree`);
console.log(`${m.packages.length} packages, ${Object.keys(m.links).length} links`);
JS
