#!/usr/bin/env bash
# That no package reaches an output without the checksum yarn.lock records for
# it: one digit of it changed, for each way a package is used.
#
# Usage: install_checksums_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The project: `left` at the root; `peerbin`, with a peer and a binary; `tool`,
# whose package for each platform is optional; `native`, which can be built;
# `cyc-a`, patched; and `right`, whose checksum stays.
project '"left": "1.0.0", "peerbin": "1.0.0", "right": "2.0.0", "tool": "1.0.0", "native": "1.0.0", "cyc-a": "patch:cyc-a@npm%3A1.0.0#~/cyc-a.patch"'
own="tool-$("$node" -p 'process.platform + "-" + process.arch')"
edit "$ws/package.json" "(s) => s.replace('\"dependencies\": {', '\"workspaces\": [\"packages/w\"],\n  \"dependencies\": {\"$own\": \"1.0.0\", ')"
grep -qF packages/w "$ws/package.json" || die "adding workspace w failed"
mkdir -p "$ws/packages/w" && printf '{"name": "w", "version": "1.0.0", "optionalDependencies": {"%s": "1.0.0"}}\n' "$own" >"$ws/packages/w/package.json"
printf -- '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-exports.name = %s; exports.other = () => require(%s).name;\n+exports.name = %s;\n' "'a'" "'cyc-b'" "'patched'" >"$ws/cyc-a.patch"
cat >>"$ws/BUILD.bazel" <<'BUILD'

load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_production_archive")

exports_files([
    "cyc-a.patch",
    "packages/w/package.json",
])

[yarn_production_archive(
    name = name + "_" + libc,
    install = "@npm//:production_inputs",
    libc = "" if libc == "none" else libc,
    tags = ["manual"],
    workspaces = workspaces,
    yarn = "@yarn",
) for name, workspaces in [
    ("archive", []),
    ("optional", ["w"]),
] for libc in ["glibc", "none"]]

genrule(
    name = "peerbin_link",
    srcs = ["@npm//:node_modules/peerbin"],
    outs = ["peerbin_link.txt"],
    cmd = "for f in $(locations @npm//:node_modules/peerbin); do case $$f in */.bin/peerbin) readlink $$f >$@ ;; esac; done",
    tags = ["manual"],
)
BUILD
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//:.yarnrc.yml\",\n    patches = [\"//:cyc-a.patch\"],\n    production_cache = True,\n    build = [],')"
grep -qF 'build = [],' "$ws/MODULE.bazel" || die "changing the install failed"
libc=none
[ "$(uname -s)" = Darwin ] || libc=glibc
architectures '{"os": ["linux", "darwin"], "cpu": ["x64", "arm64"], "libc": ["glibc"]}'
lock && pin && build || fail_with "$last_log" "installing the project failed"
b build "//:archive_$libc" "//:optional_$libc" //:peerbin_link >"$work/build.log" 2>&1 || fail_with "$work/build.log" "building the archive and the link failed"
cp "$ws/yarn.lock" "$work/lock.good"

# Changes the first digit of one entry's checksum, by how its key starts.
spoil() {
  cp "$work/lock.good" "$ws/yarn.lock"
  edit "$ws/yarn.lock" "(s) => s.replace(new RegExp('(\\n\"' + $(printf '"%s"' "$1") + '[^\\n]*\":\\n(?:  .*\\n)*?  checksum: 10c0/)(.)'), (m, a, c) => a + (c === '0' ? '1' : '0'))"
  ! cmp -s "$work/lock.good" "$ws/yarn.lock" || die "changing the checksum of $1 failed"
}
target() { b build "$@" >"$work/build.log" 2>&1; }
# Whether the last build failed in the action of a package, naming it and both
# checksums.
mismatch() {
  local checksums
  checksums=$("$node" -p '
    const [now, good] = process.argv.slice(1).map((f) => require("fs").readFileSync(f, "utf8").match(/(?<=checksum: ).*/g));
    const i = now.findIndex((c, i) => c !== good[i]);
    `records the checksum ${now[i]}, and its files give ${good[i]}`' "$ws/yarn.lock" "$work/lock.good")
  piped=$(grep -F -- "$1" "$work/build.log") && grep -qF -- ": the package does not match yarn.lock, which $checksums" <<<"$piped"
}

echo "# a checksum that does not hold"

spoil left@npm
! target @npm//:node_modules/left && mismatch left@npm:1.0.0 && target @npm//:node_modules/right
record $? "A plain package: its action fails, naming it and both checksums, and a target without it builds"

! target "//:archive_$libc" && mismatch left@npm:1.0.0
record $? "... and so does an archive that holds it"

spoil peerbin@npm
! target @npm//:node_modules/peerbin && mismatch peerbin@npm:1.0.0 && target @npm//:node_modules/right
record $? "A package with a peer, which Yarn installs as a virtual one"

! target //:peerbin_link && mismatch peerbin@npm:1.0.0
record $? "... and for a target that uses nothing of it but its \`.bin\` link"

for entry in cyc-a@npm cyc-a@patch; do
  spoil "$entry"
  ! build && log_has YN0018 && log_has "$entry"
  record $? "A patched package, $entry: fetching fails with Yarn's own refusal"
done

spoil native@npm
edit "$ws/MODULE.bazel" "(s) => s.replace('build = [],', 'build = [\"native\"],')"
! build && log_has YN0018 && log_has native@npm:1.0.0
record $? "A package named in \`build\`: the same"
edit "$ws/MODULE.bazel" "(s) => s.replace('build = [\"native\"],', 'build = [],')"

# One for this platform alone: the root needs it, so yarn.lock has a checksum for
# it, and workspace `w` has it as an optional dependency, for which Yarn reads
# its cache file without checking it.
spoil "$own@npm"
! target "//:optional_$libc" && mismatch "$own@npm:1.0.0"
record $? "A package that only some platforms use, which the archived workspace has as an optional dependency"

echo
echo "# checksums of another form"

cp "$work/lock.good" "$ws/yarn.lock"
edit "$ws/yarn.lock" "(s) => s.replace(/(\\n\"left@npm:1.0.0\":[^]*?checksum: )10c0/, '\$110c7')"
! build && log_has "yarn.lock entry left@npm:1.0.0 has the checksum 10c7/" && log_has "not one of the cache key 10c0"
record $? "One of another cache key: fetching fails, naming the entry"

cp "$work/lock.good" "$ws/yarn.lock"
edit "$ws/yarn.lock" "(s) => s.replace(/(\\n\"left@npm:1.0.0\":[^]*?)  checksum: .*\\n/, '\$1')"
build && log_has 'downloaded 2 of ' \
  && grep -qF "$("$node" -p '/\n"left@npm:1.0.0":[^]*?checksum: (.*)/.exec(require("fs").readFileSync(process.argv[1], "utf8"))[1]' "$work/lock.good")" "$output_base/external/$npm_repo/BUILD.bazel"
record $? "None, where Yarn writes one, which Yarn accepts: the install downloads the package, and its action is given the checksum Yarn works out"

cp "$work/lock.good" "$ws/yarn.lock"
echo
echo "# another compression level"

yarnrc 'compressionLevel: 9
'
: >"$ws/yarn.lock"
lock && pin || fail_with "$last_log" "locking with another compression level failed"
grep -q 'checksum: 10c9/' "$ws/yarn.lock" && build && target "//:archive_$libc"
record $? "\`compressionLevel: 9\`: every package's checksum holds, in its own action and in an archive's"
cp "$ws/yarn.lock" "$work/lock.good"
edit "$ws/yarn.lock" "(s) => s.replace(/(\\n\"left@npm:1.0.0\":[^]*?checksum: 10c9\\/)(.)/, (m, a, c) => a + (c === '0' ? '1' : '0'))"
! target @npm//:node_modules/left && log_has "left@npm:1.0.0: the package does not match yarn.lock, which records the checksum 10c9/"
record $? "... and one that does not fails its action"
: >"$ws/yarn.lock"

# What the install repository is given: the package's own tarball only where the
# install itself needs it.
echo
echo "# what is downloaded"
yarnrc
lock && pin || fail_with "$last_log" "locking the project again failed"
build && log_has 'yarn.install(name = "npm") downloaded 1 of '
record $? "The install downloads the source of the patch and nothing else"

# A package that one dependent required and that is optional since: Yarn leaves
# its checksum in yarn.lock, beside its `conditions`, and does not check it.
echo
echo "# a checksum Yarn leaves behind"

written=$("$node" -p 'process.platform + "-" + process.arch')
printf -- '--- a/binary.txt\n+++ b/binary.txt\n@@ -1 +1 @@\n-%s\n+patched\n' "$written" >"$ws/cyc-a.patch"
# <how the package is depended on> <its range>
left_behind() {
  printf '{"name": "scenario", "packageManager": "yarn@4.18.0", "workspaces": ["packages/w"], "dependencies": {"right": "2.0.0"%s}%s}\n' "$1" "$2" >"$ws/package.json"
}
lock_left_behind() { # <range>
  : >"$ws/yarn.lock"
  left_behind ", \"$own\": \"$1\"" "" && lock || fail_with "$last_log" "locking the required package failed"
  left_behind "" ", \"optionalDependencies\": {\"$own\": \"$1\"}" && lock && pin || fail_with "$last_log" "locking the optional package failed"
  cp "$ws/yarn.lock" "$work/lock.good"
}
lock_left_behind 1.0.0
"$node" -e 'process.exit(new RegExp(`"${process.argv[2]}@npm:1.0.0":[^"]*"[^"]*"\\n  checksum: .*\\n  conditions: `).test(require("fs").readFileSync(process.argv[1], "utf8")) ? 0 : 1)' "$ws/yarn.lock" "$own" || die "yarn.lock keeps no checksum beside the conditions"
edit "$ws/MODULE.bazel" "(s) => s.replace('build = [],', 'build = [], production = [\"packages/w\"],')"
build && spoil "$own@npm" && ! build && mismatch "$own@npm:1.0.0"
record $? "In an install that reads every package: it is built, and one that does not hold fails its action"
edit "$ws/MODULE.bazel" "(s) => s.replace(' production = [\"packages/w\"],', '')"

lock_left_behind "patch:$own@npm%3A1.0.0#~/cyc-a.patch"
build && [ "$(cat "$(built)/$own/binary.txt")" = patched ] && spoil "$own@patch" && ! build && mismatch "$own@patch:"
record $? "A patched one: it is built, and one that does not hold fails the fetch"

consumer_finish
