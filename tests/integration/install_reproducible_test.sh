#!/usr/bin/env bash
# The install repository in Bazel's repository contents cache: its tree is the
# same from two project paths in two output bases and names none of them, a
# fresh output base sharing the caches reuses it and builds from the disk
# cache, a failed install is not kept, the host is among its attributes, and a
# changed Yarn bundle installs again. Run under 9.2.0 and, as
# install_reproducible_bazel_8_test, under 8.3.0.
#
# Usage: install_reproducible_test.sh <rlocation of the Bazel binary> <of Node.js>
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
lock && pin || fail_with "$last_log" "locking and pinning the project failed"

# The same project at a second path: a copy of the consumer and the ruleset
# beside it, without the links Bazel leaves in the first.
rm -f "$ws"/bazel-*
cp -R "$work/src" "$work/src2" || die "copying the consumer failed"
ws2="$work/src2/tests/integration/install_consumer"

# Bazel in a project directory, with the consumer's options and the output
# user root every run here shares, so that the repository cache is shared;
# `at <dir> <output base or ""> <command> [args]`.
at() {
  local dir=$1 base=$2
  shift 2
  (cd "$dir" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" ${base:+--output_base="$base"} --max_idle_secs=60 "$@")
}
# The same, with the repository contents cache on, at $work/contents, and a
# disk cache at $work/disk; `cached <dir> <output base> build [args]`.
contents="$work/contents"
cached() {
  local dir=$1 base=$2 command=$3
  shift 3
  at "$dir" "$base" "$command" --repo_contents_cache="$contents" --disk_cache="$work/disk" "$@"
}
# The contents cache keeps each repository it may reuse under
# <contents>/<predeclared input hash>/<candidate>, and links the output base's
# external/<name> to it. The candidate an output base's install repository is,
# or nothing; and the candidates beside it, a directory each (8.3.0 keeps a
# file beside each, which is not counted).
real_contents() { (cd "$contents" 2>/dev/null && pwd -P); }
candidate_of() {
  local link
  link=$(readlink "$1/external/$npm_repo" 2>/dev/null) || return 1
  case "$link" in "$contents"/* | "$(real_contents)"/*) echo "$link" ;; *) return 1 ;; esac
}
candidates() { find "$1" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' '; }
shutdown_all() { for d in "$@"; do at "$d" "" shutdown >/dev/null 2>&1; done; }

cat >"$work/tree.js" <<'JS'
// compare <a> <b>: every entry of two trees, files by bytes and mode, links
// by target. scan <tree> <root>... [-- <path>...]: every file's bytes and
// every link's target searched for each root and its real path, and for
// each path where a path starts, so that package sources and labels do not
// match by chance.
const fs = require("fs");
const path = require("path");
const [mode, ...args] = process.argv.slice(2);
function entries(root) {
  const out = new Map();
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) out.set(r, {link: fs.readlinkSync(path.join(root, r))});
      else if (st.isDirectory()) { out.set(`${r}/`, {dir: true}); walk(r); }
      else out.set(r, {bytes: fs.readFileSync(path.join(root, r)), mode: st.mode & 0o777});
    }
  };
  walk("");
  return out;
}
const problems = [];
if (mode === "compare") {
  const [a, b] = args.map((t) => entries(fs.realpathSync(t)));
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key), y = b.get(key);
    if (!x || !y) problems.push(`${key}: only in ${x ? "the first" : "the second"}`);
    else if (x.link !== y.link || x.mode !== y.mode || (x.bytes && !x.bytes.equals(y.bytes))) problems.push(`${key}: differs`);
  }
} else if (mode === "scan") {
  const split = args.indexOf("--");
  const [tree, ...roots] = split < 0 ? args : args.slice(0, split);
  const words = split < 0 ? [] : args.slice(split + 1).filter((w) => w);
  const needles = [...new Set(roots.flatMap((r) => { try { return [r, fs.realpathSync(r)]; } catch { return [r]; } }))];
  const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A path where one starts: not after a name character, nor within a longer
  // path or a label (`/`, `:`, `@`); and not followed by more of a name.
  const alone = words.map((w) => [w, new RegExp(`(^|[^A-Za-z0-9_.@:/-])${escape(w)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`)]);
  for (const [key, e] of entries(fs.realpathSync(tree))) {
    const text = e.link ?? (e.bytes ? e.bytes.toString("latin1") : "");
    for (const n of needles) if (text.includes(n)) problems.push(`${key} names ${n}`);
    for (const [w, re] of alone) if (re.test(text)) problems.push(`${key} names ${w}`);
  }
}
if (problems.length > 0) {
  console.log(problems.slice(0, 40).join("\n") + (problems.length > 40 ? `\n... ${problems.length} in all` : ""));
  process.exit(1);
}
JS

# The paths the scan looks for besides the test's own: the host's temporary
# directory, which the driver would use with TMPDIR cleared, and the user's
# home, by HOME, its real path, and the usual places. Only as paths: the user
# name, or the host name, is an ordinary word (`root`, as user, is also the
# root workspace's name), and a match for it is no evidence of a path.
user=$(id -un)
words=(/tmp /private/tmp "/home/$user" "/Users/$user")
if [ -n "${HOME:-}" ] && [ "$HOME" != / ]; then
  words+=("$HOME")
  real_home=$(cd "$HOME" 2>/dev/null && pwd -P) && words+=("$real_home")
fi

# The scan finds each path where a path starts, and not a word, a path
# within a longer one or a label. Checked with fixed paths, whoever runs it:
# /root as a home, and the Linux failure's bare `root`.
mkdir -p "$work/witness/hit" "$work/witness/miss"
printf 'x /tmp/xfs-1a2b/y\n' >"$work/witness/hit/tmp"
printf 'cache "/root/.cache/yarn"\n' >"$work/witness/hit/home"
printf '/home/root\n' >"$work/witness/hit/linux"
printf 'name = "root"\n:root/workspace root //root:x @npm//root packages/root/x /rootfs /tmpl /x/tmp a/tmp /home/rootless\n' >"$work/witness/miss/near"
for f in tmp home linux; do
  if "$node" "$work/tree.js" scan "$work/witness/hit" -- /tmp /root /home/root >"$work/witness.log" 2>&1 \
    || ! grep -q "^$f names" "$work/witness.log"; then
    die "the absolute-path scan does not find the $f witness: $(cat "$work/witness.log")"
  fi
done
"$node" "$work/tree.js" scan "$work/witness/miss" -- /tmp /root /home/root >"$work/witness.log" 2>&1 \
  || die "the absolute-path scan matches a word, a path within another or a label: $(cat "$work/witness.log")"

echo "# the tree"

last_log="$work/build.log"
at "$ws" "" build @npm//:node_modules >"$work/build.log" 2>&1 || fail_with "$work/build.log" "installing from the first path failed"
last_log="$work/build2.log"
at "$ws2" "" build @npm//:node_modules >"$work/build2.log" 2>&1 || fail_with "$work/build2.log" "installing from the second path failed"
base1=$(at "$ws" "" info output_base 2>/dev/null)
base2=$(at "$ws2" "" info output_base 2>/dev/null)
repository_cache=$(at "$ws" "" info repository_cache 2>/dev/null)
install_base=$(at "$ws" "" info install_base 2>/dev/null)
[ -n "$base1" ] && [ -n "$base2" ] && [ "$base1" != "$base2" ] && [ -n "$repository_cache" ] && [ -n "$install_base" ] \
  || die "cannot find the output bases, repository cache and install base"
tree1="$base1/external/$npm_repo"
tree2="$base2/external/$npm_repo"
[ ! -L "$tree1" ] && [ ! -L "$tree2" ] || die "with the contents cache off, an install repository is a link"

"$node" "$work/tree.js" compare "$tree1" "$tree2" >"$work/build.log" 2>&1
record $? "Two output bases and two project paths: the install repositories are byte-identical, links compared by target"
"$node" "$work/tree.js" scan "$tree1" "$base1" "$base2" "$work/obase" "$repository_cache" "$install_base" "$work" "$ws" "$ws2" -- "${words[@]}" >"$work/build.log" 2>&1
record $? "No absolute path: no file or link of the install repository names an output base, the output user root, the repository cache, the install base, the test's directory or a project path, or the real path of any, nor, where a path starts, /tmp or the user's home"
shutdown_all "$ws" "$ws2"

echo
echo "# the repository contents cache"

host_os=$(uname -s | tr '[:upper:]' '[:lower:]')
case "$(uname -m)" in arm64 | aarch64) host_cpu=arm64 ;; x86_64 | amd64) host_cpu=amd64 ;; *) host_cpu=unknown ;; esac
host="${host_os}_${host_cpu}"
if [ "$host_os" = linux ]; then
  if grep -qE 'GLIBC|GNU libc|GNU C Library' /usr/bin/ldd 2>/dev/null; then host="${host}_glibc"
  elif grep -q musl /usr/bin/ldd 2>/dev/null; then host="${host}_musl"
  else host="${host}_unknown"
  fi
fi
# Whether the output base's file system tells names apart by case, found by
# writing a file there and looking it up by another case.
touch "$base1/case-witness"
if [ -e "$base1/CASE-WITNESS" ]; then host="${host}_ci"; else host="${host}_cs"; fi
rm -f "$base1/case-witness"
at "$ws" "" mod show_repo @npm >"$work/build.log" 2>&1 && grep -qF "host = \"$host\"" "$work/build.log"
record $? "Another host: the host, $host, is among the install repository's attributes"

last_log="$work/cached1.log"
cached "$ws" "$work/c1" build @npm//:node_modules >"$work/cached1.log" 2>&1 || fail_with "$work/cached1.log" "installing with the contents cache on failed"
first_candidate=$(candidate_of "$work/c1")
status=$?
hash_dir=$(dirname "$first_candidate")
kept=$(candidates "$hash_dir")
[ "$status" = 0 ] && [ "$kept" -ge 1 ]
record $? "Kept: a successful install is a candidate of the contents cache"
processes() { grep -E '^INFO: [0-9]+ process' "$1" | tail -1 | sed -E 's/^INFO: [0-9]+ process(es)?: //; s/\.$//'; }
first=$(processes "$work/cached1.log")
at "$ws" "$work/c1" shutdown >/dev/null 2>&1

last_log="$work/cached2.log"
cached "$ws2" "$work/c2" build @npm//:node_modules >"$work/cached2.log" 2>&1 || fail_with "$work/cached2.log" "the second build with the contents cache on failed"
second=$(processes "$work/cached2.log")
second_candidate=$(candidate_of "$work/c2")
[ -n "$first_candidate" ] && [ "$second_candidate" = "$first_candidate" ] && [ "$(candidates "$hash_dir")" = "$kept" ]
record $? "Fresh output base at another path: the install repository is the cached one (a link into the contents cache), and the cache gained no candidate"
# The repository whose fetch starts Yarn to find the workspaces.
one=$(readlink "$work/c1/external/${npm_repo}___project")
[ -n "$one" ] && [ "$(readlink "$work/c2/external/${npm_repo}___project")" = "$one" ]
record $? "... and so is the project repository"
echo "$first" | grep -qvE '^([0-9]+ (internal|disk cache hit)(, )?)*$' \
  && echo "$second" | grep -qE 'disk cache hit' \
  && echo "$second" | grep -qE '^([0-9]+ (internal|disk cache hit)(, )?)+$'
record $? "Built from the disk cache: the first build ran spawns ($first), the second's are all disk-cache hits ($second)"
at "$ws2" "$work/c2" shutdown >/dev/null 2>&1

cp "$ws/pins.json" "$work/pins.json"
: >"$ws/pins.json"
cached "$ws" "$work/c3" build @npm//:node_modules >"$work/build.log" 2>&1
status=$?
[ "$status" != 0 ] && log_has "the pin file is empty" && ! candidate_of "$work/c3" >/dev/null && [ -n "$first_candidate" ] && [ "$(candidates "$hash_dir")" = "$kept" ]
record $? "Failed install: it is not kept in the contents cache"
cp "$work/pins.json" "$ws/pins.json"
at "$ws" "$work/c3" shutdown >/dev/null 2>&1

echo
echo "# refetch on change"

# The distribution overridden by a repository of the same bundle, whose
# content then changes and nothing else does.
yarn_repo=$(at "$ws" "" mod dump_repo_mapping '' 2>/dev/null | "$node" -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).yarn ?? ""')
[ -n "$yarn_repo" ] || die "cannot find the Yarn distribution's canonical name"
mkdir -p "$ws/other_yarn" || die "creating the other distribution failed"
cp "$base1/external/$yarn_repo/yarn.js" "$ws/other_yarn/yarn.js" || die "copying the Yarn bundle failed"
printf 'filegroup(\n    name = "yarn",\n    srcs = ["yarn.js"],\n    visibility = ["//visibility:public"],\n)\n\nexports_files(["yarn.js"])\n' >"$ws/other_yarn/BUILD.bazel"
: >"$ws/other_yarn/REPO.bazel"
printf '
local_repository = use_repo_rule("@bazel_tools//tools/build_defs/repo:local.bzl", "local_repository")

local_repository(
    name = "other_yarn",
    path = "other_yarn",
)

override_repo(yarn, yarn = "other_yarn")
' >>"$ws/MODULE.bazel"
last_log="$work/build.log"
build || fail_with "$last_log" "installing with the overridden distribution failed"
before=$(layout_time)
printf '\n// changed\n' >>"$ws/other_yarn/yarn.js"
build
status=$?
[ "$status" = 0 ] && [ -n "$before" ] && [ "$(layout_time)" != "$before" ]
record $? "Yarn distribution overridden: a change to the bundle's content alone installs again"

shutdown_all "$ws"
consumer_finish
