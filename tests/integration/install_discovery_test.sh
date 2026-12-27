#!/usr/bin/env bash
# yarn.install's workspaces, which Yarn discovers and no attribute lists:
# globs over two directory trees, one of them two levels deep, and a
# workspace's own workspaces; and fetching again when a workspace appears,
# disappears, while an edit nothing could make a workspace of fetches nothing,
# and an edit of a workspace's scripts gives their names without fetching. Run
# under 9.2.0 and, as install_discovery_bazel_8_test, under 8.3.0.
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
build && piped=$(workspace_targets) && grep -qx '@npm//:libraries/extra/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a one-level glob: the next build fetches again and gives its target"

next_lockfile 'mkdir -p plugins/catalog/common && printf "{\"name\": \"catalog-common\", \"version\": \"1.0.0\"}\n" >plugins/catalog/common/package.json'
! build && log_has "yarn.lock resolves workspace \"plugins/catalog/common\""
stale=$?
manifest plugins/catalog/common '{"name": "catalog-common", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:plugins/catalog/common/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added beside others two levels deep: the next build fetches again and gives its target"

next_lockfile 'printf "{\"name\": \"catalog-notes\", \"version\": \"1.0.0\"}\n" >plugins/catalog/notes/package.json'
! build && log_has "yarn.lock resolves workspace \"plugins/catalog/notes\""
stale=$?
manifest plugins/catalog/notes '{"name": "catalog-notes", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:plugins/catalog/notes/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A manifest added to a directory a glob already matched: the next build fetches again and gives its target"

next_lockfile 'mkdir -p libraries/core/sub/second && printf "{\"name\": \"second\", \"version\": \"1.0.0\"}\n" >libraries/core/sub/second/package.json'
! build && log_has "yarn.lock resolves workspace \"libraries/core/sub/second\""
stale=$?
manifest libraries/core/sub/second '{"name": "second", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:libraries/core/sub/second/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a workspace's own glob: the next build fetches again and gives its target"

next_lockfile 'mkdir -p tools/lint && printf "{\"name\": \"lint\", \"version\": \"1.0.0\"}\n" >tools/lint/package.json'
! build && log_has "yarn.lock resolves workspace \"tools/lint\""
stale=$?
manifest tools/lint '{"name": "lint", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:tools/lint/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a glob whose directory did not exist: the next build fetches again and gives its target"

echo
echo "# a workspace disappears"

next_lockfile 'rm -rf libraries/extra'
! build && log_has "extra@workspace:libraries/extra: This package doesn't seem to be present in your lockfile"
stale=$?
rm -rf "$p/libraries/extra"
build && piped=$(workspace_targets) && ! grep -q 'libraries/extra/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace removed: the next build fetches again and its target is gone"

echo
echo "# a workspace's manifest is edited"

edit "$p/plugins/search/node/package.json" "(s) => s.replace('\"version\": \"1.0.0\"', '\"version\": \"1.0.0\", \"scripts\": {\"discovered-script\": \"true\"}')"
t0=$(layout_time)
build && grep -qF '"discovered-script"' "$output_base/external/${npm_repo}___project/scripts.bzl" && [ "$(layout_time)" = "$t0" ]
record $? "A workspace's scripts edited: the next build has their names, and installs nothing again"

echo
echo "# workspaces the install cannot watch"

mkdir -p "$ws/elsewhere/plug/linked" && printf '{"name": "linked", "version": "1.0.0"}\n' >"$ws/elsewhere/plug/linked/package.json" \
  && ln -s ../../elsewhere/plug "$p/plugins/via-link" || die "linking a directory into plugins/ failed"
! build && log_has "passes through plugins/via-link, which is a symbolic link to a directory"
record $? "Workspace reached through a symbolic link: fetching fails, naming it"
rm "$p/plugins/via-link" || die "removing the link failed"

cp "$p/package.json" "$work/package.json.saved"
edit "$p/package.json" "(s) => s.replace('\"tools/*\"', '\"tools/*\", \"../shared/*\"')"
! build && refused_alike 'the workspaces pattern "../shared/*" of the root package.json reaches outside the project'
refused=$?
cp "$work/package.json.saved" "$p/package.json"
build
ok=$?
[ "$refused" = 0 ] && [ "$ok" = 0 ]
record $? "Workspaces pattern outside the project: fetching fails, naming it, the pin target refusing it alike, and once it is removed the next build succeeds"

echo
echo "# discovery errors are not kept"

cp "$p/libraries/core/package.json" "$work/core.saved"
printf '{"name": "core",\n' >"$p/libraries/core/package.json"
# Yarn's own discovery rejects the manifest, naming it by the project's
# placeholder, not a path of this host.
! build && grep -F "when parsing" "$work/build.log" >"$work/message.txt" \
  && grep -qF "when parsing <project>/libraries/core/package.json" "$work/message.txt" && ! grep -qE "[ ('\"]/[A-Za-z]" "$work/message.txt"
broken=$?
cp "$work/core.saved" "$p/libraries/core/package.json"
build && piped=$(workspace_targets) && grep -qx '@npm//:libraries/core/workspace' <<<"$piped"
fixed=$?
[ "$broken" = 0 ] && [ "$fixed" = 0 ]
record $? "A nested manifest Yarn cannot read fails the fetch, naming Yarn's reason and no path of the host, and once fixed the next build succeeds without --force"

echo
echo "# glob forms"

# More patterns, each over directories of its own: a `**` tree, braces whose
# first alternative's directory does not exist, a pattern written with `./`
# and `//`, a workspace whose own pattern is an extended glob (not a
# negation), a base that does not exist yet and a base that is a file.
mkdir -p "$ws/elsewhere/lb/one" "$ws/elsewhere/shared" "$p/deep/a/.next/cache" "$p/deep/a/node_modules/pkg" || die "creating the glob trees failed"
printf '{"name": "elsewhere-lb-one", "version": "1.0.0"}\n' >"$ws/elsewhere/lb/one/package.json"
printf '{"name": "elsewhere-shared", "version": "1.0.0"}\n' >"$ws/elsewhere/shared/package.json"
manifest deep/a/b '{"name": "deep-b", "version": "1.0.0"}'
printf 'x\n' >"$p/deep/a/.next/cache/build.txt"
printf 'x\n' >"$p/deep/a/node_modules/pkg/index.js"
printf 'a file at a level a glob enters\n' >"$p/deep/a/b/notes"
manifest services/api '{"name": "services-api", "version": "1.0.0"}'
printf 'a file at a level a glob only matches\n' >"$p/services/README"
manifest extras/one '{"name": "extras-one", "version": "1.0.0"}'
manifest eg '{"name": "eg", "version": "1.0.0", "workspaces": ["!(skip)/*"]}'
manifest eg/keep/one '{"name": "eg-keep-one", "version": "1.0.0"}'
manifest eg/skip/two '{"name": "eg-skip-two", "version": "1.0.0"}'
manifest .hidden/node_modules/inner '{"name": "hidden-inner", "version": "1.0.0"}'
manifest qb/qa/one '{"name": "qa-one", "version": "1.0.0"}'
edit "$p/package.json" "(s) => s.replace('\"tools/*\"', '\"tools/*\", \"deep/**\", \"{apps,services}/*\", \"./extras//*\", \"eg\", \"linkedbase/*\", \"filebase/*\", \".hidden/*/*\", \"qb/{\\\\\"qa\\\\\",zz}/*\"')"
cp "$p/package.json" "$work/package.json.saved"
last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 || fail_with "$last_log" "locking the project failed"
has_targets() {
  local targets t
  targets=$(workspace_targets)
  for t in "$@"; do grep -qx "@npm//:$t/workspace" <<<"$targets" || return 1; done
}
build && has_targets deep/a/b services/api extras/one eg eg/keep/one .hidden/node_modules/inner qb/qa/one && piped=$(workspace_targets) && ! grep -q 'eg/skip/two' <<<"$piped"
record $? "Patterns with \`**\`, braces (a quoted alternative among them, which micromatch unquotes), \`./\` and \`//\`, a \`node_modules\` below a segment starting with \`.\`, which Yarn's glob enters, and an extended glob that starts with \`!(\`: each workspace Yarn takes has its target, and the extended glob is no negation"

t0=$(layout_time)
mkdir -p "$p/deep/a/.next/cache/more" && printf 'y\n' >"$p/deep/a/.next/cache/build.txt" && printf 'y\n' >"$p/deep/a/.next/cache/more/new.txt" \
  && printf 'y\n' >"$p/deep/a/node_modules/pkg/index.js" && mkdir -p "$p/deep/a/node_modules/other"
build && [ "$(layout_time)" = "$t0" ]
record $? "Writes inside a dot directory and a node_modules under a \`**\` tree, which Yarn's glob does not enter, fetch nothing again"

next_lockfile 'mkdir -p deep/x/y/z && printf "{\"name\": \"deep-z\", \"version\": \"1.0.0\"}\n" >deep/x/y/z/package.json'
! build && log_has "yarn.lock resolves workspace \"deep/x/y/z\""
stale=$?
manifest deep/x/y/z '{"name": "deep-z", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:deep/x/y/z/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added three levels under a \`**\` pattern: the next build fetches again and gives its target"

# A file becoming a directory of the same name leaves every listing as it
# was; only the watch the walk puts on the file itself sees it: the file at a
# level the glob enters is watched, and one at a level it only matches has
# its <name>/package.json watched.
next_lockfile 'rm deep/a/b/notes && mkdir -p deep/a/b/notes/w && printf "{\"name\": \"notes-w\", \"version\": \"1.0.0\"}\n" >deep/a/b/notes/w/package.json'
! build && log_has "yarn.lock resolves workspace \"deep/a/b/notes/w\""
stale=$?
rm "$p/deep/a/b/notes" && manifest deep/a/b/notes/w '{"name": "notes-w", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:deep/a/b/notes/w/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A file under a \`**\` tree becomes a directory holding a workspace: the next build fetches again and gives its target"

next_lockfile 'rm services/README && mkdir -p services/README && printf "{\"name\": \"services-readme\", \"version\": \"1.0.0\"}\n" >services/README/package.json'
! build && log_has "yarn.lock resolves workspace \"services/README\""
stale=$?
rm "$p/services/README" && manifest services/README '{"name": "services-readme", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:services/README/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A file a one-level glob lists becomes a workspace's directory: the next build fetches again and gives its target"

next_lockfile 'mkdir -p apps/web && printf "{\"name\": \"apps-web\", \"version\": \"1.0.0\"}\n" >apps/web/package.json'
! build && log_has "yarn.lock resolves workspace \"apps/web\""
stale=$?
manifest apps/web '{"name": "apps-web", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:apps/web/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a brace alternative whose directory did not exist: the next build fetches again and gives its target"

next_lockfile 'mkdir -p extras/two && printf "{\"name\": \"extras-two\", \"version\": \"1.0.0\"}\n" >extras/two/package.json'
! build && log_has "yarn.lock resolves workspace \"extras/two\""
stale=$?
manifest extras/two '{"name": "extras-two", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:extras/two/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A workspace added under a pattern written with \`./\` and \`//\`: the next build fetches again and gives its target"

# Yarn's glob reads a pattern's base directly, and fails on a file there
# (ENOTDIR), so the fetch fails; it is not kept, and the base becoming a
# directory holding a workspace makes the next build succeed.
next_lockfile 'mkdir -p filebase/one && printf "{\"name\": \"filebase-one\", \"version\": \"1.0.0\"}\n" >filebase/one/package.json'
printf 'a file where a pattern expects a directory\n' >"$p/filebase"
! build && log_has "ENOTDIR: not a directory, scandir '<project>/filebase'"
stale=$?
rm "$p/filebase" && manifest filebase/one '{"name": "filebase-one", "version": "1.0.0"}'
build && piped=$(workspace_targets) && grep -qx '@npm//:filebase/one/workspace' <<<"$piped"
now=$?
[ "$stale" = 0 ] && [ "$now" = 0 ]
record $? "A pattern's base that is a file: fetching fails with Yarn's reason, and once it becomes a directory holding a workspace the next build succeeds and gives its target"

echo
echo "# symbolic links"

ln -s ../../elsewhere/shared "$p/services/shared" || die "linking services/shared failed"
! build && log_has "passes through services/shared, which is a symbolic link to a directory"
refused=$?
rm "$p/services/shared"
build
ok=$?
[ "$refused" = 0 ] && [ "$ok" = 0 ]
record $? "A symbolic link a glob lists, to a directory holding a manifest: fetching fails, naming it, and once removed the next build succeeds"

# A dangling link is watched: its target appearing as a directory fetches
# again, and is refused then.
ln -s ../nowhere "$p/services/dangling" || die "linking services/dangling failed"
build
accepted=$?
mkdir "$p/nowhere" || die "creating the dangling link's target failed"
! build && log_has "passes through services/dangling, which is a symbolic link to a directory"
refused=$?
rm "$p/services/dangling" && rmdir "$p/nowhere"
build
ok=$?
[ "$accepted" = 0 ] && [ "$refused" = 0 ] && [ "$ok" = 0 ]
record $? "A dangling symbolic link a glob lists: the build succeeds, its target appearing as a directory fails the next fetch, naming it, and once removed the next build succeeds"

# Links to files inside the project cannot be workspaces, and are watched:
# one at a level the glob only matches, re-pointed at a directory holding a
# manifest, fetches again and is refused then.
printf 'license\n' >"$p/LICENSE" && ln -s ../../LICENSE "$p/plugins/catalog/LICENSE" \
  && ln -s ../../../README.md "$p/deep/a/b/readme-link.md" || die "linking files failed"
manifest linkdir '{"name": "linkdir", "version": "1.0.0"}'
build
accepted=$?
ln -sfn ../../linkdir "$p/plugins/catalog/LICENSE" || die "re-pointing the link failed"
! build && log_has "passes through plugins/catalog/LICENSE, which is a symbolic link to a directory"
refused=$?
rm "$p/plugins/catalog/LICENSE" && rm -r "$p/linkdir"
build
ok=$?
[ "$accepted" = 0 ] && [ "$refused" = 0 ] && [ "$ok" = 0 ]
record $? "Links to files inside the project, at a glob's last level and under a \`**\` tree, are accepted; one re-pointed at a directory fails the next fetch, naming it, and once removed the next build succeeds"

ln -s ../../outside.txt "$p/services/outside.txt" && printf 'outside\n' >"$ws/outside.txt" || die "linking outside failed"
! build && log_has "passes through services/outside.txt, which is a symbolic link to a file outside the project"
refused=$?
rm "$p/services/outside.txt"
build
ok=$?
[ "$refused" = 0 ] && [ "$ok" = 0 ]
record $? "A link a glob lists to a file outside the project: fetching fails, naming it, and once removed the next build succeeds"

ln -s ../elsewhere/lb "$p/linkedbase" || die "linking linkedbase failed"
! build && log_has "passes through linkedbase, which is a symbolic link to a directory"
refused=$?
rm "$p/linkedbase"
build
ok=$?
[ "$refused" = 0 ] && [ "$ok" = 0 ]
record $? "A pattern's base that is a symbolic link: fetching fails, naming it, and once removed the next build succeeds"

echo
echo "# patterns the install refuses"

refuse_pattern() {
  edit "$p/package.json" "(s) => s.replace('\"tools/*\"', '\"tools/*\", $1')"
  ! build && log_has "$2"
  local refused=$?
  cp "$work/package.json.saved" "$p/package.json"
  return "$refused"
}
refuse_pattern '\"/abs/*\"' 'the root package.json has the absolute workspaces pattern "/abs/*"' &&
  refuse_pattern '\"C:/abs/*\"' 'the root package.json has the absolute workspaces pattern "C:/abs/*"'
record $? "An absolute workspaces pattern: fetching fails, naming it"
refuse_pattern '\"libraries/*/../x\"' 'the workspaces pattern "libraries/*/../x" of the root package.json goes up after a glob'
record $? "A workspaces pattern that goes up after a glob: fetching fails, naming it"
refuse_pattern '\"{../nonexistent,services}/*\"' "the workspaces pattern \"{../nonexistent,services}/*\" (its alternative \"../nonexistent/*\") of the root package.json reaches outside the project"
record $? "A brace alternative outside the project: fetching fails, naming the pattern and the alternative"
build
record $? "With the refused patterns removed, the next build succeeds"

consumer_finish
