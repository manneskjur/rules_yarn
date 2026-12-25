#!/usr/bin/env bash
# What yarn.install does with what its declaration leaves out: the lockfile, the
# pin file and the settings are the ones beside package.json, the patches are
# the ones the lockfile applies, and an archive needs an attribute that says so.
# Each is refused by name when it is not there or the install cannot take it.
#
# Usage: install_defaults_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The install names its package.json alone; nothing exports the other files.
edit "$ws/MODULE.bazel" "(s) => s.replace(/    (lockfile|pins|yarnrc) = .*,\n/g, '')"
! grep -qE '^    (lockfile|pins|yarnrc|patches) = ' "$ws/MODULE.bazel" || die "removing the attributes failed"
rm "$ws/pins.json" || die "removing the template's pin file failed"
printf 'load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_binary", "yarn_production_archive")\n\nyarn_binary(\n    name = "yarn",\n    yarn = "@yarn",\n)\n\nyarn_production_archive(\n    name = "archive",\n    install = "@npm//:production_inputs",\n    tags = ["manual"],\n)\n' >"$ws/BUILD.bazel"

# A project whose settings and patch both show in what is installed: `right` is
# there by a package extension alone, and `left` as the patch leaves it.
extension='packageExtensions:
  "left@*":
    dependencies:
      right: "1.0.0"
'
mkdir -p "$ws/patches" || die "creating patches/ failed"
printf -- '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-module.exports = %s;\n+module.exports = %s;\n' "'left'" "'patched'" >"$ws/patches/left.patch"
yarnrc "$extension"
project '"left": "patch:left@npm%3A1.0.0#~/patches/left.patch"'

echo "# what is beside package.json"

lock || fail_with "$last_log" "locking the project failed"
! build && log_has "bazel run @npm_pin//:pin"
record $? "No pin file yet: the install refuses, naming the pin target"
pin && [ -s "$ws/yarn_pins.json" ] && build && [ "$(cat "$(built)/left/index.js")" = "module.exports = 'patched';" ] && [ -n "$(store right)" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "Only package_json named: yarn.lock, yarn_pins.json and .yarnrc.yml are the ones beside it, and the patch is the one the lockfile applies"

mv "$ws/yarn.lock" "$work/yarn.lock"
! build && refused_alike "yarn.lock, the install's \`lockfile\`, does not exist"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "No lockfile: the install and the pin target refuse alike, naming the file and the attribute"
mv "$work/yarn.lock" "$ws/yarn.lock"

echo "# patches"

mv "$ws/patches" "$work/patches"
! build && log_has "applies the patch patches/left.patch, which is not in the project"
missing=$?
mv "$work/patches" "$ws/patches"
build
restored=$?
[ "$missing" = 0 ] && [ "$restored" = 0 ]
record $? "A patch file missing with its directory: the install refuses, naming it, and once it is back the next build succeeds"

cp "$ws/patches/left.patch" "$work/left.patch"
edit "$ws/patches/left.patch" "(s) => s.replace(\"'patched'\", \"'changed'\")"
! build && log_has "YN0028"
changed=$?
cp "$work/left.patch" "$ws/patches/left.patch"
build
restored=$?
[ "$changed" = 0 ] && [ "$restored" = 0 ]
record $? "An edit of the patch file installs again: Yarn refuses it, since the lockfile records the patch's hash"

echo "# settings"

mv "$ws/.yarnrc.yml" "$work/yarnrc.saved"
! build && log_has "YN0028"
gone=$?
cp "$work/yarnrc.saved" "$ws/.yarnrc.yml"
build
back=$?
[ "$gone" = 0 ] && [ "$back" = 0 ]
record $? "The settings file going, and coming back, each installs again"

rm "$ws/.yarnrc.yml" && mkdir "$ws/.yarnrc.yml"
! build && refused_alike ".yarnrc.yml, the install's \`yarnrc\`, is a directory"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A directory where the settings file is looked for: the install and the pin target refuse alike"
rmdir "$ws/.yarnrc.yml"

yarnrc "${extension}lockfileFilename: berry.lock
"
cp "$ws/yarn.lock" "$ws/berry.lock"
! build && refused_alike ".yarnrc.yml sets lockfileFilename to berry.lock, but the install's \`lockfile\` is yarn.lock"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "lockfileFilename names another lockfile, with a yarn.lock left beside it: the install and the pin target refuse alike, naming both"
rm "$ws/berry.lock"

mkdir -p "$ws/.yarn/plugins" && printf 'module.exports = {name: "demo", factory: () => ({})};\n' >"$ws/.yarn/plugins/demo.cjs" || die "writing the plugin failed"
yarnrc "${extension}plugins:
  - path: .yarn/plugins/demo.cjs
"
! build && log_has "which the install loads only with \`local_plugins = True\`"
record $? "The settings file lists a plugin: the install refuses, naming local_plugins, with yarnrc left out"
yarnrc "$extension"

echo "# the offline archive"

! b build //:archive >"$work/build.log" 2>&1 && log_has "yarn.install(name = \"npm\") has no \`production_cache = True\`, which :production_inputs needs"
record $? "An archive of an install without production_cache: refused, naming the attribute"

echo "# a project below the repository's root"

mkdir -p "$ws/apps/site" && mv "$ws/package.json" "$ws/yarn.lock" "$ws/yarn_pins.json" "$ws/patches" "$ws/apps/site/" && cp "$ws/.yarnrc.yml" "$ws/apps/site/.yarnrc.yml" && : >"$ws/apps/site/BUILD.bazel" || die "moving the project failed"
edit "$ws/MODULE.bazel" "(s) => s.replace('package_json = \"//:package.json\"', 'package_json = \"//apps/site:package.json\"')"
! build && refused_alike "apps/site/.yarnrc.yml" "is not the project's only settings file: Yarn reads .yarnrc.yml too"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A .yarnrc.yml between the project and the repository's root: the install and the pin target refuse alike, naming both files"

mv "$ws/apps/site/.yarnrc.yml" "$work/own.yml"
! build && refused_alike "the project has no apps/site/.yarnrc.yml, but Yarn reads .yarnrc.yml"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "... and so it is when the project has none of its own"
mv "$work/own.yml" "$ws/apps/site/.yarnrc.yml"

edit "$ws/MODULE.bazel" "(s) => s.replace('package_json = ', 'yarnrc = \"//apps/site:.yarnrc.yml\",\n    package_json = ')"
build && [ -n "$(store right)" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "... and with yarnrc naming the file to use, it installs"

edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = \"//apps/site:.yarnrc.yml\",\n    ', '')"
rm "$ws/.yarnrc.yml"
build && [ -n "$(store right)" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "... and with only the project's own file, it installs, whatever is above the repository's root"
printf 'compressionLevel: 0\n' >"$ws/apps/.yarnrc.yml"
! build && log_has "apps/.yarnrc.yml"
record $? "... and one that appears above the project later is refused by the next build"
rm "$ws/apps/.yarnrc.yml"

edit "$ws/MODULE.bazel" "(s) => s.replace('package_json = ', 'yarnrc = \"//apps/site:nowhere.yml\",\n    package_json = ')"
! build && refused_alike "apps/site/nowhere.yml, the install's \`yarnrc\`, does not exist"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "yarnrc naming a file that is not there: the install and the pin target refuse alike, naming it"

consumer_finish
