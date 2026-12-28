#!/usr/bin/env bash
# yarn.install's pin file: a malformed or missing one is reported and repaired
# by the pin target; which packages the pin target asks the registry for, and
# that the file it writes never shows it; and why it exists: the lockfile's
# checksum is not the registry tarball's digest it pins.
#
# Usage: install_pin_file_test.sh <rlocation of the Bazel binary> <of Node.js>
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

project '"left": "1.0.0", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0"'
lock && pin && build || fail_with "$last_log" "locking, pinning and installing the project failed"

echo "# repairing the pin file"

cp "$ws/pins.json" "$work/pins.good"
printf '{' >"$ws/pins.json"
! build && log_has "the pin file cannot be read as JSON" && pin && build
record $? "Malformed pin file: the build says so, and the pin target, still available, repairs it"
"$node" -e 'const [a, b] = process.argv.slice(1).map((f) => JSON.parse(require("fs").readFileSync(f, "utf8"))); process.exit(JSON.stringify(a) === JSON.stringify(b) ? 0 : 1)' "$ws/pins.json" "$work/pins.good"
record $? "the repaired pin file says what it said before it was broken"

rm "$ws/pins.json"
! build && log_has "the pin file does not exist" && pin && build
record $? "Missing pin file: the build says so, and the pin target, still available, writes it"

echo "# what is asked for again"

# The packages the registry was asked for by the last `repin`, or its tarballs.
asked() { sed -n 's#^GET /##p' "$work/registry/requests" | sed 's#%2[fF]#/#' | sort -u | paste -sd " " -; }
repin() { : >"$work/registry/requests"; pin "$@"; }
# Whether the last `repin` asked for the packages given, and wrote what asking
# for every package writes, byte for byte.
repinned() {
  local got
  got=$(asked)
  [ "$got" = "$1" ] || { echo "asked for: $got" >"$work/build.err"; return 1; }
  cp "$ws/pins.json" "$work/pins.kept" && repin --all && [ -n "$(asked)" ] && cmp "$ws/pins.json" "$work/pins.kept" >"$work/build.err" 2>&1
}
pinned() { "$node" -e 'const {packages} = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.exit(process.argv.slice(2).every((r) => r.startsWith("!") ? !Object.keys(packages).some((k) => k.startsWith(r.slice(1))) : Object.hasOwn(packages, r)) ? 0 : 1)' "$ws/pins.json" "$@"; }
base='"left": "1.0.0", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0"'

repin && repinned "" && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "Nothing changed: the registry is asked for nothing, and the pin file stays as it was"

project "$base, \"bintool\": \"1.0.0\""
lock || fail_with "$last_log" "locking with a package added failed"
repin && pinned bintool@npm:1.0.0 left@npm:1.0.0 && repinned bintool
record $? "A package added: it alone is asked for, and the pin file is what asking for every package writes"

project "$base, \"bintool\": \"2.0.0\""
lock || fail_with "$last_log" "locking with another version failed"
repin && pinned bintool@npm:2.0.0 '!bintool@npm:1' && repinned bintool
record $? "A package at another version: it alone is asked for, and the old version is gone"

project "$base"
lock || fail_with "$last_log" "locking with the package removed failed"
repin && pinned '!bintool' && repinned "" && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "A package removed: its pin is gone, nothing is asked for, and the pin file is what asking for every package writes"

edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.packages['left@npm:1.0.0'].integrity = 'sha512-none'; p.packages['right@npm:2.0.0'] = {integrity: p.packages['right@npm:2.0.0'].integrity, url: 'right.tgz'}; return JSON.stringify(p); }"
repin && grep -qF "left@npm:1.0.0 is pinned without a SHA-512 integrity, so" "$last_log" && grep -qF "right@npm:2.0.0 is pinned without an http or https URL, so" "$last_log" \
  && repinned "left right" && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "Pins without a SHA-512 or an http URL: named, those packages alone are asked for, and the pin file is what asking for every package writes"

edit "$ws/pins.json" "(s) => s.replace(/(left@npm:1.0.0\": {\\s*\"url\": \"http:..)/, (m) => m + 'someone:hunter2@')"
grep -q 'someone:hunter2@' "$ws/pins.json" || die "putting a credential in the pin file failed"
cp "$ws/pins.json" "$work/pins.credential"
repin && grep -qF "the pin file's URL of left@npm:1.0.0 may carry a credential" "$last_log" && grep -qF "rotate the credential" "$last_log" && ! grep -qF hunter2 "$last_log" \
  && repinned left && cmp -s "$ws/pins.json" "$work/pins.good" \
  && cp "$work/pins.credential" "$ws/pins.json" && repin --all && grep -qF "rotate the credential" "$last_log" && ! grep -qF hunter2 "$last_log" && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "A pinned URL with a credential: named without it, with the advice to rotate it, with --all too, and that package alone is asked for"

# Well formed, in another order and form: what is kept is written as any pin is.
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); return JSON.stringify({packages: Object.fromEntries(Object.entries(p.packages).reverse().map(([r, {url, integrity}]) => [r, {integrity, url, note: 'x'}])), version: 1}, null, 4); }"
repin && repinned "" && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "Pins in another order and form: they are kept, and the pin file is what asking for every package writes"

edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.packages['left@npm:1.0.0'].integrity = 'sha512-' + Buffer.alloc(64, 7).toString('base64'); return JSON.stringify(p, null, 2) + '\\n'; }"
cp "$ws/pins.json" "$work/pins.wrong"
repin && [ -z "$(asked)" ] && cmp -s "$ws/pins.json" "$work/pins.wrong" && ! build && log_has "left-1.0.0.tgz" && log_has "Checksum" \
  && repin --all && cmp -s "$ws/pins.json" "$work/pins.good" && build
record $? "A wrong but well-formed digest: kept, the install refuses the package, and --all mends it"

! repin --al && grep -qF "unknown argument --al" "$last_log" && ! repin --all left && [ -z "$(asked)" ] && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "An argument it does not know: refused, asking for nothing and writing nothing"

echo "# which entry a pin is of"

project "$base, \"other\": \"npm:right@1.0.0\""
lock || fail_with "$last_log" "locking with an alias failed"
repin && pinned right@npm:1.0.0 right@npm:2.0.0 '!other' && repinned right && repin && [ -z "$(asked)" ]
record $? "An alias: the package it names is asked for at its version, beside the other one's pin, and kept after"

mkdir -p "$ws/patches"
printf -- '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-module.exports = %s;\n+module.exports = %s;\n' "'left'" "'patched'" >"$ws/patches/left.patch"
project '"left": "patch:left@npm%3A1.0.0#~/patches/left.patch", "@fx/scoped": "1.0.0", "tool": "1.0.0", "right": "2.0.0"'
lock || fail_with "$last_log" "locking with a patch failed"
cp "$work/pins.good" "$ws/pins.json"
repin && repinned "" && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "A patched package: its source's pin is kept, and the patched one has none"

edit "$ws/pins.json" "(s) => { const p = JSON.parse(s), lock = require('fs').readFileSync('$ws/yarn.lock', 'utf8'); p.packages[/resolution: \"(left@patch:[^\"]*)\"/.exec(lock)[1]] = p.packages['left@npm:1.0.0']; delete p.packages['left@npm:1.0.0']; return JSON.stringify(p); }"
pinned '!left@npm' && ! pinned '!left@patch' && repin && repinned left && cmp -s "$ws/pins.json" "$work/pins.good"
record $? "A pin of the patched package itself: not taken for its source's, which is asked for, and dropped"
rm -r "$ws/patches"

echo "# a merge that conflicts"

# The README's steps, on a real merge: Yarn reads both sides of a conflicted
# lockfile from git, the host's, as it does for a developer.
g() { (cd "$ws" && env GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false "$@") >>"$work/git.log" 2>&1; }
side() { # <branch> <dependencies>
  project "$2"
  lock && repin --all || fail_with "$last_log" "pinning the branch $1 failed"
  g checkout -b "$1" && g add package.json yarn.lock pins.json && g commit -m "$1" || fail_with "$work/git.log" "committing the branch $1 failed"
}
g init || fail_with "$work/git.log" "making a repository failed"
side base "$base"
side theirs "$base, \"cyc-a\": \"1.0.0\""
g checkout base || fail_with "$work/git.log" "checking out the base failed"
side ours "$base, \"bintool\": \"1.0.0\""
! g merge theirs && grep -q '^<<<<<<<' "$ws/yarn.lock" && grep -q '^<<<<<<<' "$ws/pins.json" || fail_with "$work/git.log" "the merge does not conflict in both yarn.lock and the pin file"
project "$base, \"bintool\": \"1.0.0\", \"cyc-a\": \"1.0.0\""
lock && ! grep -q '^<<<<<<<' "$ws/yarn.lock" || fail_with "$last_log" "Yarn did not resolve the lockfile"
g checkout --ours pins.json && repin && repinned "cyc-a cyc-b"
ours=$?
g checkout --theirs pins.json && repin && repinned bintool && build
theirs=$?
[ "$ours" = 0 ] && [ "$theirs" = 0 ]
record $? "Either side's pin file after a merge that conflicts: the other side's packages alone are asked for, and the pin file is what asking for every package writes"
rm -rf "$ws/.git"

project "$base"
lock || fail_with "$last_log" "restoring the project failed"
cp "$work/pins.good" "$ws/pins.json"

# The pin target's runfiles hold every file it loads: run from a copy of them
# with links resolved, and without the copied MANIFEST, whose absolute paths
# lead back to the sources, a file its programs load that the runfiles lack is
# missing, not found beside its source.
last_log="$work/pin-copy.log"
copy="$work/pin-copy"
b build @npm_pin//:pin >"$last_log" 2>&1 \
  && rm -rf "$copy" && mkdir -p "$copy" \
  && cp -RL "$bazel_bin/external/$pin_repo/pin.runfiles" "$copy/pin.runfiles" \
  && cp "$bazel_bin/external/$pin_repo/pin" "$copy/pin" \
  && rm "$copy/pin.runfiles/MANIFEST" \
  && rm "$ws/pins.json" \
  && (cd "$work" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" BUILD_WORKING_DIRECTORY="$ws" BUILD_WORKSPACE_DIRECTORY="$ws" "$copy/pin") >>"$last_log" 2>&1 \
  && cmp -s "$ws/pins.json" "$work/pins.good"
status=$?
[ "$status" -eq 0 ] || tail -20 "$last_log" | sed 's/^/    /'
record "$status" "A copy of the pin target's runfiles, links resolved, writes the pin file: they hold every file it loads"
cp "$work/pins.good" "$ws/pins.json"

# The developer's Yarn starts only in a temporary directory outside the
# checkout with no rc file above it but the home one: TMPDIR inside the
# checkout, or below the rc file the harness plants in $work, is refused, and
# the pin file is left as it was.
copy_pin() { (cd "$work" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$1" BUILD_WORKING_DIRECTORY="$ws" BUILD_WORKSPACE_DIRECTORY="$ws" "$copy/pin") >"$last_log" 2>&1; }
mkdir -p "$ws/tmp" "$work/tmp" || die "making the temporary directories failed"
last_log="$work/pin-scratch.log"
! copy_pin "$ws/tmp" && grep -qF "the temporary directory $(cd "$ws/tmp" && pwd -P) is inside the checkout" "$last_log" && grep -qF "set TMPDIR to a directory outside the checkout" "$last_log" \
  && ! copy_pin "$work/tmp" && grep -qF "the temporary directory $(cd "$work/tmp" && pwd -P) has the rc file $(cd "$work" && pwd -P)/.yarnrc.yml above it" "$last_log" \
  && cmp -s "$ws/pins.json" "$work/pins.good"
status=$?
[ "$status" -eq 0 ] || tail -20 "$last_log" | sed 's/^/    /'
record "$status" "TMPDIR inside the checkout, or below an rc file other than the home one: the pin target refuses to start the developer's Yarn there, naming the directory and the rc file, and writes nothing"
rm -rf "$ws/tmp"

# Why the pin file exists: the lockfile's checksum is the SHA-512 of Yarn's own
# cache archive, not of the registry's tarball, whose digest is the one pinned.
"$node" -e '
const fs = require("fs"), crypto = require("crypto");
const [lockFile, cacheDir, pinsFile, registry] = process.argv.slice(1);
const recorded = /"left@npm:1\.0\.0":[\s\S]*?checksum: 10c0\/([0-9a-f]{128})/.exec(fs.readFileSync(lockFile, "utf8"))[1];
const zip = fs.readdirSync(cacheDir).find((f) => /^left-npm-1\.0\.0-.*\.zip$/.test(f));
const zipDigest = crypto.createHash("sha512").update(fs.readFileSync(`${cacheDir}/${zip}`)).digest("hex");
const pinned = Buffer.from(JSON.parse(fs.readFileSync(pinsFile, "utf8")).packages["left@npm:1.0.0"].integrity.slice(7), "base64").toString("hex");
fetch(`${registry}/left/-/left-1.0.0.tgz`).then(async (r) => {
  if (!r.ok) { console.error(`the registry answered ${r.status}`); process.exit(1); }
  const tarballDigest = crypto.createHash("sha512").update(Buffer.from(await r.arrayBuffer())).digest("hex");
  const checks = {"the checksum is the digest of the archive": recorded === zipDigest, "the pin is the digest of the tarball": pinned === tarballDigest, "the checksum is not the digest of the tarball": recorded !== tarballDigest};
  for (const [what, ok] of Object.entries(checks)) if (!ok) console.error(`not so: ${what}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
});' "$ws/yarn.lock" "$work/home/.yarn/berry/cache" "$ws/pins.json" "http://127.0.0.1:$port" >"$work/build.log" 2>&1
record $? "The lockfile's checksum is the SHA-512 of Yarn's cache archive; the pin is the registry tarball's, which differs"

consumer_finish
