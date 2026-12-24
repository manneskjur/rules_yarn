#!/usr/bin/env bash
# That an install which gives Yarn stand-ins for most packages is the one it
# makes from every package's own files, and what each downloads.
#
# Usage: install_standins_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The project: a package with a peer that two others give it differently, a
# binary, a patched package, one that can be built, others for one platform
# each, a cycle, a scope, two versions of one, and workspaces, one of them
# inside another.
project '"pb-one": "1.0.0", "pb-two": "1.0.0", "peerbin": "1.0.0", "right": "2.0.0", "tool": "1.0.0", "native-user": "1.0.0", "cyc-a": "patch:cyc-a@npm%3A1.0.0#~/cyc-a.patch", "@fx/scoped": "1.0.0", "inner": "workspace:*"'
edit "$ws/package.json" "(s) => s.replace('\"dependencies\"', '\"workspaces\": [\"packages/*\", \"packages/outer/inner\"],\n  \"dependencies\"')"
mkdir -p "$ws/packages/outer/inner" || die "creating the workspaces failed"
printf '{"name": "outer", "version": "1.0.0", "dependencies": {"inner": "workspace:*", "peerer": "1.0.0"}, "devDependencies": {"@fx/scoped": "1.0.0", "left": "1.0.0"}}\n' >"$ws/packages/outer/package.json"
printf '{"name": "inner", "version": "1.0.0", "dependencies": {"right": "1.0.0"}, "optionalDependencies": {"tool-linux-x64": "1.0.0"}}\n' >"$ws/packages/outer/inner/package.json"
printf -- '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-exports.name = %s; exports.other = () => require(%s).name;\n+exports.name = %s;\n' "'a'" "'cyc-b'" "'patched'" >"$ws/cyc-a.patch"
cat >>"$ws/BUILD.bazel" <<'BUILD'

exports_files([
    "cyc-a.patch",
    "packages/outer/inner/package.json",
    "packages/outer/package.json",
])

filegroup(
    name = "sources",
    srcs = ["package.json"] + glob(["packages/**"]),
    visibility = ["//visibility:public"],
)
BUILD
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//:.yarnrc.yml\",\n    patches = [\"//:cyc-a.patch\"],\n    production_cache = True,\n    sources = \"//:sources\",\n    build = [\"native\"],\n    local_plugins = False,')"
grep -qF 'local_plugins = False,' "$ws/MODULE.bazel" || die "changing the install failed"
architectures '{"os": ["linux", "darwin"], "cpu": ["x64", "arm64"], "libc": ["glibc"]}'

# A Yarn plugin that does nothing, under a name.
plugin() {
  mkdir -p "$ws/.yarn/plugins" || die "creating the plugin failed"
  printf 'module.exports = {name: "%s", factory: () => ({})};\n' "$1" >"$ws/.yarn/plugins/idle.cjs"
}
with_plugin() { yarnrc 'plugins:
  - path: .yarn/plugins/idle.cjs
    spec: "./idle.js"
'; }
fetch() { b fetch --repo=@npm >"$work/build.log" 2>&1; }
repository="$output_base/external/$npm_repo"

plugin idle
with_plugin
attribute() { edit "$ws/MODULE.bazel" "(s) => s.replace(/local_plugins = (True|False)/, 'local_plugins = $1')"; }
attribute True
lock && pin || fail_with "$last_log" "locking and pinning the project failed"
yarnrc
attribute False

echo "# what an install downloads"

: >"$work/registry/requests"
fetch && log_has 'yarn.install(name = "npm") downloaded 2 of ' \
  && [ "$(grep -o '[^/]*\.tgz' "$work/registry/requests" | sort -u | tr '\n' ' ')" = "cyc-a-1.0.0.tgz native-2.0.0.tgz " ]
status=$?; [ "$status" = 0 ] || cat "$work/registry/requests" >>"$work/build.log"
record "$status" "Fetching the install alone asks the registry for the patched package's source and the one named in \`build\`"
cp -R "$repository" "$work/standins" || die "copying the install repository failed"

echo
echo "# what an install makes"

# The same project and settings, with the ruleset's copy changed to give Yarn
# every package's own files.
programs="$work/src/yarn/private/install"
cp "$programs/check.js" "$work/check.js" || die "copying check.js failed"
edit "$programs/check.js" "(s) => s.replace('  if (input.hoisted) return', '  return \"the test asks for it\";\n  if (input.hoisted) return')"
total=$("$node" -p 'Object.keys(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).packages).length' "$ws/pins.json")
fetch && log_has "downloaded $total of $total packages, since the test asks for it"
real=$?
diff -r "$work/standins" "$repository" >>"$work/build.log" 2>&1 && [ "$real" = 0 ]
record $? "The same install repository, file for file, from stand-ins and from every package's own files"
(cd "$repository" && [ -s layout.json ] && [ -s _rules_yarn/lockfiles/packages/outer/yarn.lock ] && [ -s production_project/0 ] && grep -q '^    graph = ' BUILD.bazel)
record $? "... which holds the layout, what an archive is made of, and the lockfiles of the workspaces' runs"
cp "$work/check.js" "$programs/check.js" || die "restoring check.js failed"

echo
echo "# with a plugin of the project's"

with_plugin
attribute True
fetch && log_has "yarn.install(name = \"npm\") downloaded $total of $total packages, since Yarn loads the plugin idle, which may read any package"
record $? "It downloads every package, and says why"

plugin @yarnpkg/plugin-init
fetch && log_has "downloaded $total of $total packages, since Yarn loads the plugin @yarnpkg/plugin-init"
record $? "One that takes the name of a plugin Yarn brings counts as the project's"

consumer_finish
