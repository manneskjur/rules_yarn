#!/usr/bin/env bash
# yarn.install's workspaces, which Yarn discovers and no attribute lists:
# globs over two directory trees, one of them two levels deep, and a
# workspace's own workspaces; and fetching again when a workspace appears,
# disappears or has its manifest edited, while an edit nothing could make a
# workspace of fetches nothing. Run under 9.2.0 and, as
# install_discovery_bazel_8_test, under 8.3.0.
#
# A workspace always has a lockfile entry, so a change that adds or removes
# one changes yarn.lock too, which fetches again by itself. So each case first
# brings in the lockfile Yarn writes for the changed project, which the
# install then refuses, and only after that changes the directories: only
# the watch on them can make the install fetch again.
#
# Usage: install_discovery_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The project, in proj/: the root's workspaces are `plugins/*/*`,
# `libraries/*` and `tools/*`, whose directory does not exist yet;
# `libraries/core` has its own, `sub/*`. `plugins/catalog`
# has a manifest the globs do not reach, and `plugins/catalog/notes` is a
# directory they reach without one.
p="$ws/proj"
manifest() { mkdir -p "$p/$1" && printf '%s\n' "$2" >"$p/$1/package.json" || die "writing $1/package.json failed"; }
mkdir -p "$p/plugins/catalog/notes" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["plugins/*/*", "libraries/*", "tools/*"]\n}\n' >"$p/package.json"
manifest plugins/catalog/backend '{"name": "catalog-backend", "version": "1.0.0", "scripts": {"start": "true"}}'
manifest plugins/search/node '{"name": "search-node", "version": "1.0.0"}'
manifest plugins/catalog '{"name": "not-a-workspace", "version": "1.0.0"}'
manifest libraries/core '{"name": "core", "version": "1.0.0", "workspaces": ["sub/*"]}'
manifest libraries/core/sub/inner '{"name": "inner", "version": "1.0.0"}'
printf 'notes\n' >"$p/plugins/catalog/notes/notes.txt"
printf 'exports_files([".yarnrc.yml", "package.json", "pins.json", "yarn.lock"])\n' >"$p/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",')"
grep -qF 'yarnrc = "//proj:.yarnrc.yml",' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"

# Yarn's lockfile for the project as `change` leaves it, written in a copy,
# then brought into proj/ alone; `next_lockfile <shell command run in the copy>`.
next_lockfile() {
  rm -rf "$work/next" && cp -R "$p" "$work/next" || die "copying the project failed"
  (cd "$work/next" && eval "$1") || die "changing the copy failed"
  last_log="$work/lock.log"
  b run //:yarn -- --cwd "$work/next" install --mode=update-lockfile >"$last_log" 2>&1 || fail_with "$last_log" "locking the changed copy failed"
  cp "$work/next/yarn.lock" "$p/yarn.lock" || die "bringing in the lockfile failed"
}
# The install repository's workspace targets, by label, sorted.
workspace_targets() { b query "attr(name, 'workspace\$', @npm//:all)" 2>"$work/query.log" | sed "s|^@@[^/]*//|@npm//|" | LC_ALL=C sort; }
generated() { cat "$output_base/external/$npm_repo/BUILD.bazel"; }

last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 || fail_with "$last_log" "locking the project failed"

echo "# discovery"

build
status=$?
expected="@npm//:libraries/core/sub/inner/workspace
@npm//:libraries/core/workspace
@npm//:plugins/catalog/backend/workspace
@npm//:plugins/search/node/workspace
@npm//:workspace"
[ "$status" = 0 ] && [ "$(workspace_targets)" = "$expected" ]
record $? "Workspaces in two trees, one glob two levels deep, and a workspace's own: each is Yarn's and has its target, the manifest the globs do not reach none"

echo
echo "# what fetches nothing again"

t0=$(layout_time)
mkdir -p "$p/plugins/catalog/backend/src" && printf 'x\n' >"$p/plugins/catalog/backend/src/index.js" && printf 'x\n' >"$p/README.md" \
  && printf 'x\n' >"$p/libraries/core/sub/inner/index.js"
build && [ "$(layout_time)" = "$t0" ]
record $? "Edits no glob could make a workspace of: a file in a workspace, at the root and in a nested workspace fetch nothing again"

echo
echo "# a workspace appears"

next_lockfile 'mkdir -p libraries/extra && printf "{\"name\": \"extra\", \"version\": \"1.0.0\"}\n" >libraries/extra/package.json'
! build && log_has "yarn.lock resolves workspace \"libraries/extra\""
stale=$?
manifest libraries/extra '{"name": "extra", "version": "1.0.0"}'
build && workspace_targets | grep -qx '@npm//:libraries/extra/workspace'
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a one-level glob: the next build fetches again and gives its target"

next_lockfile 'mkdir -p plugins/catalog/common && printf "{\"name\": \"catalog-common\", \"version\": \"1.0.0\"}\n" >plugins/catalog/common/package.json'
! build && log_has "yarn.lock resolves workspace \"plugins/catalog/common\""
stale=$?
manifest plugins/catalog/common '{"name": "catalog-common", "version": "1.0.0"}'
build && workspace_targets | grep -qx '@npm//:plugins/catalog/common/workspace'
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added beside others two levels deep: the next build fetches again and gives its target"

next_lockfile 'printf "{\"name\": \"catalog-notes\", \"version\": \"1.0.0\"}\n" >plugins/catalog/notes/package.json'
! build && log_has "yarn.lock resolves workspace \"plugins/catalog/notes\""
stale=$?
manifest plugins/catalog/notes '{"name": "catalog-notes", "version": "1.0.0"}'
build && workspace_targets | grep -qx '@npm//:plugins/catalog/notes/workspace'
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A manifest added to a directory a glob already matched: the next build fetches again and gives its target"

next_lockfile 'mkdir -p libraries/core/sub/second && printf "{\"name\": \"second\", \"version\": \"1.0.0\"}\n" >libraries/core/sub/second/package.json'
! build && log_has "yarn.lock resolves workspace \"libraries/core/sub/second\""
stale=$?
manifest libraries/core/sub/second '{"name": "second", "version": "1.0.0"}'
build && workspace_targets | grep -qx '@npm//:libraries/core/sub/second/workspace'
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a workspace's own glob: the next build fetches again and gives its target"

next_lockfile 'mkdir -p tools/lint && printf "{\"name\": \"lint\", \"version\": \"1.0.0\"}\n" >tools/lint/package.json'
! build && log_has "yarn.lock resolves workspace \"tools/lint\""
stale=$?
manifest tools/lint '{"name": "lint", "version": "1.0.0"}'
build && workspace_targets | grep -qx '@npm//:tools/lint/workspace'
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a glob whose directory did not exist: the next build fetches again and gives its target"

echo
echo "# a workspace disappears"

next_lockfile 'rm -rf libraries/extra'
! build && log_has "extra@workspace:libraries/extra: This package doesn't seem to be present in your lockfile"
stale=$?
rm -rf "$p/libraries/extra"
build && ! workspace_targets | grep -q 'libraries/extra/workspace'
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace removed: the next build fetches again and its target is gone"

echo
echo "# a workspace's manifest is edited"

edit "$p/plugins/search/node/package.json" "(s) => s.replace('\"version\": \"1.0.0\"', '\"version\": \"1.0.0\", \"scripts\": {\"discovered-script\": \"true\"}')"
build && generated | grep -qF '"plugins/search/node": ["discovered-script"]'
record $? "A workspace's manifest edited without a lockfile change: the next build fetches again and takes its scripts"

echo
echo "# workspaces the install cannot watch"

mkdir -p "$ws/elsewhere/plug/linked" && printf '{"name": "linked", "version": "1.0.0"}\n' >"$ws/elsewhere/plug/linked/package.json" \
  && ln -s ../../elsewhere/plug "$p/plugins/via-link" || die "linking a directory into plugins/ failed"
! build && log_has "Yarn takes plugins/via-link/linked as a workspace, but the install cannot watch the directories it was found through"
record $? "Workspace reached through a symbolic link: fetching fails, naming it"
rm "$p/plugins/via-link" || die "removing the link failed"

cp "$p/package.json" "$work/package.json.saved"
edit "$p/package.json" "(s) => s.replace('\"tools/*\"', '\"tools/*\", \"../shared/*\"')"
! build && log_has 'the workspaces pattern "../shared/*" of the workspace . reaches outside the project'
record $? "Workspaces pattern outside the project: fetching fails, naming it"
cp "$work/package.json.saved" "$p/package.json"

consumer_finish
