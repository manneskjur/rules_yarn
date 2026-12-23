#!/usr/bin/env bash
# What an edit of a package.json reruns: the install and the archives read
# the fields Yarn lays a project out by and no other, while a run of a
# workspace's scripts reads its package.json whole.
#
# Usage: install_projection_test.sh <rlocation of the Bazel binary>
#          <of Node.js> <of install_consumer/MODULE.bazel>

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

app="$ws/packages/app/package.json"
lib="$ws/packages/lib/package.json"
mkdir -p "$ws/packages/app" "$ws/packages/lib" || die "creating the project failed"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"],\n  "scripts": {"x": "true"}\n}\n' >"$ws/package.json"
printf '{"name": "app", "version": "1.0.0", "scripts": {"hello": "node -e \\"fs.writeFileSync('"'out.txt', 'one'"')\\""}, "dependencies": {"lib": "workspace:*", "right": "1.0.0"}}\n' >"$app"
printf '{"name": "lib", "version": "1.0.0", "sideEffects": true}\n' >"$lib"
cat >>"$ws/BUILD.bazel" <<'BUILD'

load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_production_archive")

filegroup(
    name = "sources",
    srcs = ["package.json", "//packages/app:package.json", "//packages/lib:package.json"],
    visibility = ["//visibility:public"],
)

# As a consumer's own rule would write a package.json for an archive.
genrule(
    name = "override",
    srcs = ["//packages/app:package.json"],
    outs = ["override.json"],
    cmd = "cp $< $@",
)

[
    yarn_production_archive(
        name = name,
        install = "@npm//:production_inputs",
        libc = select({
            "@platforms//os:linux": "glibc",
            "//conditions:default": "",
        }),
        manifests = manifests,
        yarn = "@yarn",
    )
    for name, manifests in {
        "archive": {},
        "archive_app": {":override": "packages/app/package.json"},
        "archive_lib": {"//packages/lib:package.json": "packages/lib/package.json"},
    }.items()
]
BUILD
cat >"$ws/packages/app/BUILD.bazel" <<'BUILD'
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run")

yarn_run(
    name = "hello",
    outs = ["out.txt"],
    script = "hello",
    workspace = "@npm//:packages/app/workspace",
)
BUILD
printf 'exports_files(["package.json"], visibility = ["//visibility:public"])\n' | tee "$ws/packages/lib/BUILD.bazel" >>"$ws/packages/app/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = ', 'production_cache = True,\n    sources = \"//:sources\",\n    yarnrc = ').replace('bazel_dep(name = \"rules_nodejs\"', 'bazel_dep(name = \"platforms\", version = \"1.1.0\")\nbazel_dep(name = \"rules_nodejs\"')"
architectures '{"os": ["linux", "darwin"], "cpu": ["x64", "arm64"], "libc": ["glibc"]}'
lock && pin || fail_with "$last_log" "locking and pinning the project failed"

targets=(//:archive //:archive_app //:archive_lib //packages/app:hello)
all() { b build -s "${targets[@]}" >"$work/build.log" 2>&1; }
# How many archives the last build made, and scripts it ran.
ran() { echo "$(grep -c 'mnemonic: YarnProductionArchive\]' "$work/build.log") $(grep -c 'mnemonic: YarnRun\]' "$work/build.log")"; }
# Whether the last build installed again, and then takes that install for the
# one before.
installs() { local now; now=$(layout_time); [ -n "$now" ] && [ "$now" != "$installed" ] && installed=$now; }
installed=

echo "# what an edit of a package.json reruns"

all && installs && [ "$(ran)" = "3 1" ] && [ "$(cat "$bazel_bin/packages/app/out.txt")" = one ]
record $? "An install, three archives, two with a given package.json in place of a workspace's, and a run"

edit "$app" "(s) => s.replace(\"'one'\", \"'two'\")"
all && ! installs && [ "$(ran)" = "0 1" ] && [ "$(cat "$bazel_bin/packages/app/out.txt")" = two ]
record $? "A script: its run alone, which runs the new one"
edit "$app" "(s) => s.replace('\"hello\"', '\"goodbye\": \"true\", \"hello\"')"
all && ! installs && [ "$(ran)" = "0 1" ]
record $? "A script added: no install and no archive"
edit "$app" "(s) => s.replace('\"hello\"', '\"renamed\"')"
! all && log_has 'has no script' && ! installs
record $? "A script renamed: its run is refused at analysis, by the names in the checkout"
edit "$app" "(s) => s.replace('\"renamed\"', '\"hello\"')"
edit "$lib" "(s) => s.replace('true', 'false').replace('{', '{\"description\": \"x\", \"exports\": \"./i.js\",\n ')"
edit "$ws/package.json" "(s) => s.replace('\"x\"', '\"y\"')"
all && ! installs && [ "$(ran | cut -d' ' -f1)" = 0 ]
record $? "sideEffects, exports, description and layout of another workspace, and the root's scripts: no install and no archive"

edit "$lib" "(s) => s.replace('1.0.0', '1.0.1')"
all && installs && [ "$(ran | cut -d' ' -f1)" = 3 ]
record $? "A version: the install and every archive"
edit "$app" "(s) => s.replace('\"dependencies\"', '\"dependenciesMeta\": {\"right\": {\"built\": false}}, \"dependencies\"')"
! build && log_has 'yarn.install(name = "npm") cannot install the project' && log_has 'dependenciesMeta'
record $? "dependenciesMeta, which yarn.lock records and does not have: the install refuses it"
edit "$app" "(s) => s.replace('\"dependenciesMeta\": {\"right\": {\"built\": false}}, ', '')"
# As JSON, whose layout Yarn changes as it locks.
edit "$app" "(s) => { const m = JSON.parse(s); delete m.dependencies.right; return JSON.stringify(m, null, 2) + '\\n'; }"
! build && log_has 'yarn.install(name = "npm") cannot install the project'
record $? "A dependency yarn.lock still has: the install refuses it"
edit "$app" "(s) => { const m = JSON.parse(s); m.dependencies.right = '1.0.0'; return JSON.stringify(m, null, 2) + '\\n'; }"
all && installs
record $? "The dependency put back: installs"

echo
echo "# fields a project's plugin reads"

edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = ', 'manifest_fields = [\"backend\"],\n    yarnrc = ')"
! build && log_has 'manifest_fields' && log_has 'project_manifests = True'
record $? "manifest_fields alone: refused, naming project_manifests"
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = ', 'project_manifests = True,\n    yarnrc = ')"
all && installs
record $? "manifest_fields with project_manifests: installs"
edit "$lib" "(s) => s.replace('{', '{\"backend\": 1, ')"
all && installs && [ "$(ran | cut -d' ' -f1)" = 3 ]
record $? "An edit of a field it names: the install and every archive"
edit "$lib" "(s) => s.replace('false', 'true')"
all && ! installs && [ "$(ran | cut -d' ' -f1)" = 0 ]
record $? "An edit of another: neither"
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = ', 'plugin_inputs = [\"//packages/lib:package.json\"],\n    yarnrc = ')"
all && installs
edit "$lib" "(s) => s.replace('true', 'false')"
all && installs
record $? "A package.json among plugin_inputs: staged whole, so any edit of it installs again, and an archive given it whole is made"

# A plugin that stops Yarn where lib has no `backend`, each time Yarn resolves:
# in the install, in the pin target's copy of the project and in the archives.
mkdir -p "$ws/.yarn/plugins" || die "creating the plugin's directory failed"
cat >"$ws/.yarn/plugins/backend.cjs" <<'JS'
module.exports = {name: "backend", factory: () => ({hooks: {reduceDependency(dependency, project) {
  const lib = project.workspaces.find((w) => w.manifest.name.name === "lib");
  if (lib.manifest.raw.backend === undefined) throw new Error("lib names no backend");
  return dependency;
}}})};
JS
yarnrc 'plugins:
  - path: .yarn/plugins/backend.cjs
'
reads() { edit "$ws/MODULE.bazel" "(s) => s.replace(/    (project_manifests|manifest_fields|plugin_inputs|local_plugins) = .*\\n/g, '').replace('    yarnrc = ', '    local_plugins = True,\\n    $1    yarnrc = ')"; }
reads ''
pin && all && installs
record $? "By default, the plugin finds the field: the pin target, the install and every archive read each package.json whole"
edit "$lib" "(s) => s.replace('\"sideEffects\": false', '\"sideEffects\": true')"
all && installs && [ "$(ran | cut -d' ' -f1)" = 3 ]
record $? "... so an edit of any field is one of the install and every archive"
edit "$ws/package.json" "(s) => '\\uFEFF' + s"
pin && all
record $? "... and a package.json with a byte-order mark, which Yarn takes, is taken whole"
reads 'project_manifests = True,\n    manifest_fields = ["backend"],\n'
pin && all && installs
record $? "A plugin that reads a field manifest_fields names: the pin target, the install and every archive, one given lib's package.json, have it"
edit "$lib" "(s) => s.replace('\"sideEffects\": true', '\"sideEffects\": false')"
all && ! installs && [ "$(ran | cut -d' ' -f1)" = 0 ]
record $? "... and an edit of a field it does not name runs neither again"
reads 'project_manifests = True,\n    plugin_inputs = ["//packages/lib:package.json"],\n'
pin && all
record $? "A plugin that reads a package.json plugin_inputs names: the same"
reads 'project_manifests = True,\n'
! pin && grep -qF 'lib names no backend' "$last_log"
record $? "project_manifests alone: the plugin does not find the field in the pin target"
! build && log_has 'lib names no backend'
record $? "... or in the install"

consumer_finish
