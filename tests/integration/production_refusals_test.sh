#!/usr/bin/env bash
# What yarn.install refuses for `production`, each naming its cause: an entry
# that is not a workspace, has no name or is given twice, architectures not
# named or named without one of os, cpu and libc, the node-modules linker's
# settings, a workspace in the closure with a bin, a focus that asks the
# registry for anything the install did not fetch, an unlocked dependency, a
# package whose files Yarn's production tree does not keep, and a package
# named for building; and production.bzl, loaded from an install that failed, failing
# with the install's message.
#
# Usage: production_refusals_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The host's libc as the refusal hint gives it: none on macOS, `current`
# elsewhere.
host_libc='["current"]'
[ "$("$node" -p process.platform)" = darwin ] && host_libc='[]'
host_architectures="{\"os\": [\"$("$node" -p process.platform)\"], \"cpu\": [\"$("$node" -p process.arch)\"], \"libc\": $host_libc}"

# The project, in proj/: workspace `a`, named for production, depends on
# workspace `b` and on `left`.
p="$ws/proj"
mkdir -p "$p/packages/a" "$p/packages/b" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"]\n}\n' >"$p/package.json"
a_manifest='{"name": "a", "version": "1.0.0", "dependencies": {"b": "workspace:^", "left": "1.0.0"}}'
b_manifest='{"name": "b", "version": "1.0.0"}'
printf '%s\n' "$a_manifest" >"$p/packages/a/package.json"
printf '%s\n' "$b_manifest" >"$p/packages/b/package.json"
printf 'exports_files(glob(["**/package.json"]) + [".yarnrc.yml", "pins.json", "yarn.lock"])\n' >"$p/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    workspaces = [\"//proj:packages/a/package.json\", \"//proj:packages/b/package.json\"],\n    production = [\"packages/a\"],')"
grep -qF 'production = ["packages/a"]' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"
architectures "$host_architectures"

# A package of the consumer that loads production.bzl.
mkdir -p "$ws/loader" || die "creating the loader package failed"
printf 'load("@npm//:production.bzl", "PRODUCTION")\n\nfilegroup(\n    name = "entries",\n    srcs = [],\n    tags = [k for k in PRODUCTION],\n)\n' >"$ws/loader/BUILD.bazel"

# Sets yarn.install's `build`; no argument removes it.
builds() {
  edit "$ws/MODULE.bazel" "(s) => s.replace(/\n    build = .*,/, '')${1:+.replace('\n    production = ', '\n    build = $1,\n    production = ')}"
  if [ -n "${1:-}" ]; then grep -qF "build = $1," "$ws/MODULE.bazel" || die "setting build to $1 failed"; fi
}
relock() {
  last_log="$work/lock.log"
  b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin
}
production_entries() {
  edit "$ws/MODULE.bazel" "(s) => s.replace(/production = .*,/, () => 'production = $1,')"
  grep -qF "production = $1," "$ws/MODULE.bazel" || die "setting production to $1 failed"
}
# Builds the production target given, `packages/a`'s by default.
production() { b build "@npm//:${1:-packages/a}/production" >"$work/build.log" 2>&1; }
restore() {
  printf '%s\n' "$a_manifest" >"$p/packages/a/package.json"
  printf '%s\n' "$b_manifest" >"$p/packages/b/package.json"
  cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml"
  production_entries '["packages/a"]'
  builds
  architectures "$host_architectures"
  relock || fail_with "$last_log" "relocking the project failed"
}

relock || fail_with "$last_log" "locking and pinning the project failed"
production
record $? "The project as it is: a's production target builds"

echo
echo "# entries"

production_entries '["packages/c"]'
! production packages/c && log_has '`production` names packages/c, which is not one of the install'"'"'s workspaces'
record $? "Not a workspace: building the entry's target fails naming the directory"
! b build //loader:entries >"$work/build.log" 2>&1 && log_has 'cannot install the project' && log_has '`production` names packages/c'
record $? "Generated file when the install fails: loading production.bzl fails with the install's message"
restore

printf '{"version": "1.0.0"}\n' >"$p/packages/b/package.json"
production_entries '["packages/b"]'
! production packages/b && log_has 'packages/b/package.json has no `name`'
record $? "Not a workspace: a workspace without a name is refused naming its manifest"
restore

architectures '{}'
! production && log_has '`production` is given without `supported_architectures`'
record $? "Architectures not named: fetching fails naming both attributes"
restore

architectures "{\"os\": [\"$("$node" -p process.platform)\"], \"cpu\": [\"$("$node" -p process.arch)\"]}"
! production && log_has '`supported_architectures` does not name `libc`, which Yarn then takes as the host'"'"'s' && log_has 'or `[]` where no libc applies'
record $? "Architectures partly named: without libc, which Yarn would take as the host's, fetching fails naming it"
restore

production_entries '["packages/a", "packages/a"]'
! production && log_has '`production` names packages/a more than once'
record $? "Entry given twice: fetching fails naming it, and the install's error targets still load"
restore

echo
echo "# linker settings"

printf 'nmHoistingLimits: workspaces\n' >>"$p/.yarnrc.yml"
! production && log_has '.yarnrc.yml sets nmHoistingLimits'
record $? "Linker settings: nmHoistingLimits in .yarnrc.yml is refused naming the setting and the file"
restore

printf '{"name": "b", "version": "1.0.0", "installConfig": {"hoistingLimits": "workspaces"}}\n' >"$p/packages/b/package.json"
! production && log_has 'packages/b/package.json sets installConfig'
record $? "Linker settings: installConfig in a manifest is refused naming the setting and the file"
restore

echo
echo "# closures Yarn's production tree cannot be taken for"

printf '{"name": "b", "version": "1.0.0", "bin": {"bcli": "cli.js"}}\n' >"$p/packages/b/package.json"
relock || fail_with "$last_log" "relocking with b's bin failed"
! production && log_has 'workspace packages/b declares `bin`'
record $? "Workspace with a bin: a workspace in the closure declaring bin is refused naming it"
restore

# Yarn locks only the dev dependency's range; the production focus drops
# devDependencies and resolves right@^1.0.0 afresh.
printf '{"name": "a", "version": "1.0.0", "dependencies": {"b": "workspace:^", "right": "^1.0.0"}, "devDependencies": {"right": "2.0.0"}}\n' >"$p/packages/a/package.json"
relock || fail_with "$last_log" "relocking with the dev override failed"
! grep -q 'right@npm:1.0.0' "$p/yarn.lock" || die "the lockfile holds right 1.0.0, so the case tests nothing"
! production && log_has '`production` entry packages/a' && log_has 'GET /right' \
  && log_has 'a dependency'"'"'s range that a dev dependency of the same package overrides in yarn.lock'
record $? "Dependency range overridden by a dev dependency: the install's Yarn run passes, and the focus's refused metadata request for right is named with its likely cause"
restore

printf '{"name": "a", "version": "1.0.0", "dependencies": {"b": "workspace:^", "left": "1.0.0", "tagged": "1.0.0"}}\n' >"$p/packages/a/package.json"
! production && log_has 'GET /tagged' && log_has 'lockfile would have to be modified' && ! b query '@npm//:packages/a/production' --output=build 2>/dev/null | grep -q '^yarn_production('
record $? "Unlocked dependency: fetching fails with the lockfile's error, and no production target is created"
restore

printf '{"name": "a", "version": "1.0.0", "dependencies": {"b": "workspace:^", "nm-root-shipper": "1.0.0"}}\n' >"$p/packages/a/package.json"
relock || fail_with "$last_log" "relocking with nm-root-shipper failed"
! production && log_has 'node_modules/nm-root-shipper (nm-root-shipper@npm:1.0.0) differs' \
  && log_has 'node_modules/private/index.js' && log_has 'which Yarn'"'"'s node-modules linker empties'
record $? "Package shipping files in its own node_modules: Yarn's tree lacks them, and fetching fails naming the package and the file"
restore

# native-peer is named for building, and a depends on it. The refusal is made
# at fetch, before anything is built, so it holds on every host.
printf '{"name": "a", "version": "1.0.0", "dependencies": {"b": "workspace:^", "native-peer": "1.0.0"}}\n' >"$p/packages/a/package.json"
builds '["native-peer"]'
relock || fail_with "$last_log" "relocking with native-peer failed"
! production && log_has 'node_modules/native-peer (native-peer@' && log_has 'is named in `build`, and a production target cannot hold a built package'
record $? "Built package in the closure: fetching fails naming it, since its built files would be checked against no Yarn run"
restore

consumer_finish
