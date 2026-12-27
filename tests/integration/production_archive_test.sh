#!/usr/bin/env bash
# yarn_production_archive over an install's cache: an archive for each platform
# it is built for, holding that platform's binaries and what no install script
# left; actions that name only what they use, have no network, and are one
# action in every configuration; the same bytes from two output bases; and what
# the rule refuses at analysis. What an archive holds, and what fails one, is
# //tests/install:offline_production_test's.
#
# Usage: production_archive_test.sh <rlocation of the Bazel binary> <of Node.js>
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

# The project, in proj/: workspace `app` depends on workspace `lib`, on `left`,
# and on `prebuilt`, which has a postinstall, that the root's manifest asks Yarn
# to run, and a native binary for each platform in an optional dependency, one
# of them patched. It depends on `tool-darwin-x64`, which is for macOS alone, too,
# and not as optional, so Yarn fetches it for every platform. The root has a postinstall of its own, whose file is no input.
# `@fx/other` is a development dependency of `app`, `cyc-a` and `cyc-b`, which
# depend on each other, are of workspace `other` alone, and `app` has one `right`
# as a dependency and another as a development one, which is the one Yarn takes
# unless it leaves those out. `packageExtensions` gives `app` and `other` a
# dependency each, which are otherwise development ones of `lib`; Yarn adds
# `other`'s for an archive of `app` too. `resolutions` sends `app`'s dependency on
# the workspace `moved` to `left`, and Yarn's focus of `app` keeps `moved` all the
# same, with its dependency on `nm-shipper`. A development dependency of `other`
# hides one whose range no catalog gives, which Yarn never looks up. One of
# `app`'s hides `tool-linux-arm64`, which every other dependent has as an
# optional one: the install takes it for Linux on arm64 alone, and Yarn's focus
# of `app` for every platform. `lib` hides it too, and `other` has `lib` as an
# optional dependency, the only one `opt` has; Yarn visits `lib` first, so takes
# the tool as required.
# `other` has `tool-darwin-arm64` as both an optional and a development dependency,
# and `prebuilt-linux-arm64` as an optional one that `packageExtensions` gives it too.
# The install names no AIX. A development dependency of `app` hides
# `tool-aix-ppc64`, which `other` has as an optional one, and another of its
# hides `tool-aix-riscv64`, patched, in the same way; `other` has
# `tool-aix-arm64` as both an optional and a development one, and `tool-aix-x64`
# as an optional one alone, which nothing takes. `stale` hides `tool-aix-riscv64`
# with a patch that does not apply, which `other` has as an optional one.
p="$ws/proj"
mkdir -p "$p/packages/stale" "$p/packages/app" "$p/packages/lib" "$p/packages/other" "$p/packages/moved" "$p/packages/opt" || die "creating the project failed"
cp "$ws/.yarnrc.yml" "$p/.yarnrc.yml" || die "copying .yarnrc.yml failed"
: >"$p/yarn.lock"
printf '{"version": 1, "packages": {}}\n' >"$p/pins.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"],\n  "dependenciesMeta": {"prebuilt": {"built": true}},\n  "resolutions": {"moved": "npm:left@1.0.0", "prebuilt-darwin-arm64": "patch:prebuilt-darwin-arm64@npm%%3A1.0.0#./patched.patch"},\n  "scripts": {"postinstall": "node setup.js"}\n}\n' >"$p/package.json"
printf '{"name": "app", "version": "1.0.0", "dependencies": {"hidden-patched": "patch:tool-aix-riscv64@npm%%3A1.0.0#~/patched.patch", "hidden-system": "npm:tool-aix-ppc64@1.0.0", "hidden-tool": "npm:tool-linux-arm64@1.0.0", "left": "1.0.0", "lib": "workspace:^", "moved": "workspace:^", "prebuilt": "1.0.0", "right": "2.0.0", "tool-darwin-x64": "1.0.0"}, "devDependencies": {"@fx/other": "1.0.0", "hidden-patched": "npm:left@1.0.0", "hidden-system": "npm:left@1.0.0", "hidden-tool": "npm:left@1.0.0", "right": "1.0.0"}}\n' >"$p/packages/app/package.json"
printf '{"name": "other", "version": "1.0.0", "dependencies": {"cyc-a": "1.0.0", "right": "2.0.0", "tagged": "catalog:"}, "optionalDependencies": {"stale-patch": "patch:tool-aix-riscv64@npm%%3A1.0.0#~/stale.patch", "hidden-patched": "patch:tool-aix-riscv64@npm%%3A1.0.0#~/patched.patch", "hidden-system": "npm:tool-aix-ppc64@1.0.0", "hidden-tool": "npm:tool-linux-arm64@1.0.0", "lib": "workspace:^", "prebuilt-linux-arm64": "1.0.0", "tool-aix-arm64": "1.0.0", "tool-aix-x64": "1.0.0", "tool-darwin-arm64": "1.0.0"}, "devDependencies": {"tagged": "1.0.0", "tool-aix-arm64": "1.0.0", "tool-darwin-arm64": "1.0.0"}}\n' >"$p/packages/other/package.json"
printf '\npackageExtensions:\n  "app@*":\n    dependencies:\n      tagged: "1.0.0"\n  "other@*":\n    dependencies:\n      "@fx/scoped": "1.0.0"\n      prebuilt-linux-arm64: "1.0.0"\n' >>"$p/.yarnrc.yml"
printf '{"name": "lib", "version": "1.0.0", "dependencies": {"hidden-tool": "npm:tool-linux-arm64@1.0.0"}, "devDependencies": {"@fx/scoped": "1.0.0", "hidden-tool": "npm:left@1.0.0", "tagged": "1.0.0"}}\n' >"$p/packages/lib/package.json"
printf '{"name": "moved", "version": "1.0.0", "dependencies": {"nm-shipper": "1.0.0"}}\n' >"$p/packages/moved/package.json"
printf '{"name": "opt", "version": "1.0.0", "optionalDependencies": {"lib": "workspace:^"}}\n' >"$p/packages/opt/package.json"
printf '{"name": "stale", "version": "1.0.0", "dependencies": {"stale-patch": "patch:tool-aix-riscv64@npm%%3A1.0.0#~/stale.patch"}, "devDependencies": {"stale-patch": "npm:left@1.0.0"}}\n' >"$p/packages/stale/package.json"
printf 'module.exports = "lib";\n' >"$p/packages/lib/index.js"
printf 'diff --git a/binary.txt b/binary.txt\n--- a/binary.txt\n+++ b/binary.txt\n@@ -1 +1 @@\n-not there\n+patched\n' >"$p/stale.patch"
printf 'diff --git a/patched.txt b/patched.txt\nnew file mode 100644\n--- /dev/null\n+++ b/patched.txt\n@@ -0,0 +1 @@\n+patched\n' >"$p/patched.patch"
printf 'exports_files(glob(["**/package.json"]) + ["patched.patch", "stale.patch", ".yarnrc.yml", "pins.json", "yarn.lock"])\n' >"$p/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s
  .replace('lockfile = \"//:yarn.lock\"', 'lockfile = \"//proj:yarn.lock\"')
  .replace('package_json = \"//:package.json\"', 'package_json = \"//proj:package.json\"')
  .replace('pins = \"//:pins.json\"', 'pins = \"//proj:pins.json\"')
  .replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//proj:.yarnrc.yml\",\n    production_cache = True,')
  .replace('bazel_dep(name = \"rules_nodejs\"', 'bazel_dep(name = \"platforms\", version = \"1.1.0\")\nbazel_dep(name = \"rules_nodejs\"')"
grep -qF 'production_cache = True,' "$ws/MODULE.bazel" || die "pointing the install at proj/ failed"
architectures '{"os": ["linux", "darwin"], "cpu": ["x64", "arm64"], "libc": ["glibc"]}'

mkdir -p "$ws/archives" || die "creating the archives package failed"
cat >"$ws/archives/defs.bzl" <<'BZL'
"""Builds a target for a platform."""

def _platform_transition_impl(_settings, attr):
    return {"//command_line_option:platforms": str(attr.platform)}

_platform_transition = transition(
    implementation = _platform_transition_impl,
    inputs = [],
    outputs = ["//command_line_option:platforms"],
)

def _for_platform_impl(ctx):
    out = ctx.actions.declare_file(ctx.label.name + ".tar.gz")
    ctx.actions.symlink(output = out, target_file = ctx.files.archive[0])
    return [DefaultInfo(files = depset([out]))]

for_platform = rule(
    implementation = _for_platform_impl,
    attrs = {
        "archive": attr.label(cfg = _platform_transition),
        "platform": attr.label(),
    },
)
BZL
cat >"$ws/archives/BUILD.bazel" <<'BUILD'
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_production_archive")
load(":defs.bzl", "for_platform")

[platform(name = name, constraint_values = ["@platforms//os:" + os, "@platforms//cpu:" + cpu]) for name, os, cpu in [
    ("linux_x64", "linux", "x86_64"),
    ("linux_arm64", "linux", "aarch64"),
    ("darwin_arm64", "osx", "aarch64"),
    ("linux_riscv32", "linux", "riscv32"),
    # Named as Node.js names them, checked by what analysis says of each.
    ("aix_ppc64", "aix", "ppc64le"),
    ("android_arm", "android", "armv7"),
    ("freebsd_x64", "freebsd", "x86_64"),
    ("linux_i386", "linux", "i386"),
    ("linux_arm", "linux", "aarch32"),
    ("linux_armv6", "linux", "armv6"),
    ("linux_loong64", "linux", "loongarch64"),
    ("linux_riscv64", "linux", "riscv64"),
    ("linux_s390x", "linux", "s390x"),
    ("linux_x86_32", "linux", "x86_32"),
    ("openbsd_x64", "openbsd", "x86_64"),
    ("win32_arm64", "windows", "aarch64"),
]]

[yarn_production_archive(
    name = name,
    install = "@npm//:production_inputs",
    libc = libc,
    tags = ["manual"],
    workspaces = ["app"],
) for name, libc in [
    ("app", select({
        "@platforms//os:linux": "glibc",
        "//conditions:default": "",
    })),
    ("unnamed", ""),
    ("glibc", "glibc"),
    ("musl", "musl"),
]]

[yarn_production_archive(
    name = name,
    install = "@npm//:production_inputs",
    libc = "glibc",
    production = False,
    tags = ["manual"],
    workspaces = workspaces,
) for name, workspaces in [
    ("development", ["app"]),
    ("every", []),
]]

# `other`, which has the dependency on `tagged` that no catalog gives; with a
# manifest that leaves it out; and with its development dependencies and a
# manifest that leaves the optional ones out. And `app`, with that manifest for
# `other`, which it does not keep, and with one for `lib` alone.
[yarn_production_archive(
    name = name,
    install = "@npm//:production_inputs",
    libc = "glibc",
    manifests = manifests,
    production = production,
    tags = ["manual"],
    workspaces = workspaces,
) for name, workspaces, manifests, production in [
    ("refused", ["other"], {}, True),
    ("left_out", ["other"], {"other.json": "packages/other/package.json"}, True),
    ("not_optional", ["other"], {"not_optional.json": "packages/other/package.json"}, False),
    ("opt", ["opt"], {}, True),
    ("stale", ["stale"], {}, True),
    ("not_kept", ["app"], {"not_optional.json": "packages/other/package.json"}, True),
    ("another", ["app"], {"lib.json": "packages/lib/package.json"}, True),
]]

[for_platform(name = "app_" + platform, archive = ":app", platform = ":" + platform, tags = ["manual"]) for platform in [
    "linux_x64", "linux_arm64", "darwin_arm64", "linux_riscv32", "aix_ppc64", "android_arm", "freebsd_x64", "linux_i386", "linux_arm",
    "linux_armv6", "linux_loong64", "linux_riscv64", "linux_s390x", "linux_x86_32", "openbsd_x64", "win32_arm64",
]]

[for_platform(name = name, archive = archive, platform = platform, tags = ["manual"]) for name, archive, platform in [
    ("bad_unnamed", ":unnamed", ":linux_x64"),
    ("bad_glibc", ":glibc", ":darwin_arm64"),
    ("bad_musl", ":musl", ":linux_x64"),
    ("development_linux_x64", ":development", ":linux_x64"),
    ("every_linux_x64", ":every", ":linux_x64"),
    ("refused_linux_x64", ":refused", ":linux_x64"),
    ("left_out_linux_x64", ":left_out", ":linux_x64"),
    ("not_optional_linux_x64", ":not_optional", ":linux_x64"),
    ("opt_linux_x64", ":opt", ":linux_x64"),
    ("stale_linux_x64", ":stale", ":linux_x64"),
    ("not_kept_linux_x64", ":not_kept", ":linux_x64"),
    ("another_linux_x64", ":another", ":linux_x64"),
]]
BUILD
last_log="$work/lock.log"
b run //:yarn -- --cwd "$p" install --mode=update-lockfile >"$last_log" 2>&1 && pin || fail_with "$last_log" "locking and pinning the project failed"

archives=(//archives:app_linux_x64 //archives:app_linux_arm64 //archives:app_darwin_arm64)
# Whether the last build ran an action, by Bazel's summary of its processes.
ran() { grep -qE '^INFO: [0-9]+ process.* (local|[a-z]+-sandbox)' "$work/build.log"; }
binaries() { tar -tvf "$1" | sed -n 's/^\(-[rwx-]*\) .*node_modules\/\(prebuilt-[^/]*\)\/bin\/prebuilt$/\1 \2/p'; }

b build "${archives[@]}" >"$work/build.log" 2>&1 || fail_with "$work/build.log" "building the archives failed"
status=0
for platform in linux-x64 linux-arm64 darwin-arm64; do
  tar="$bazel_bin/archives/app_${platform/-/_}.tar.gz"
  [ "$(binaries "$tar")" = "-rwxr-xr-x prebuilt-$platform" ] || { binaries "$tar"; status=1; }
done
record "$status" "One target built for three platforms: each archive holds its platform's native binary, executable, and no other's"
tar -tvf "$bazel_bin/archives/app_linux_x64.tar.gz" >"$work/listing" && log="$work/listing"
piped=$(tar -tf "$bazel_bin/archives/app_darwin_arm64.tar.gz") && grep -q 'prebuilt-darwin-arm64/patched\.txt$' <<<"$piped" && grep -q 'node_modules/lib -> \.\./packages/lib$' "$log" && grep -q 'node_modules/left/index\.js$' "$log" && ! grep -qE 'node_modules/tool-darwin-x64|hidden-(system|patched)|tool-aix' "$log" && ! grep -qE 'hidden-(system|patched)|tool-aix' <<<"$piped" && grep -q 'node_modules/prebuilt/mark\.js$' "$log" && ! grep -q postinstall-ran "$log"
record $? "What it holds: Yarn's link to the workspace, the packages, one as patched, and nothing a postinstall left, though the project asks for it to run"

# The actions as Bazel has them.
b aquery --output=jsonproto 'mnemonic("YarnProductionArchive", deps(set('"${archives[*]}"')))' >"$work/aquery.json" 2>"$work/build.log" || fail_with "$work/build.log" "asking Bazel for the actions failed"
cat >"$work/actions.js" <<'JS'
const graph = JSON.parse(require("fs").readFileSync(process.argv[2], "utf8"));
const fragments = new Map(graph.pathFragments.map((f) => [f.id, f]));
const name = (id) => { const f = fragments.get(id); return f.parentId ? `${name(f.parentId)}/${f.label}` : f.label; };
const sets = new Map(graph.depSetOfFiles.map((s) => [s.id, s]));
const artifacts = new Map(graph.artifacts.map((a) => [a.id, name(a.pathFragmentId)]));
const files = (id) => { const s = sets.get(id); return [...(s.directArtifactIds ?? []).map((a) => artifacts.get(a)), ...(s.transitiveDepSetIds ?? []).flatMap(files)]; };
for (const action of graph.actions) {
  const inputs = (action.inputDepSetIds ?? []).flatMap(files);
  console.log(JSON.stringify({
    // Yarn's cache file of each, and no tarball.
    packages: inputs.flatMap((f) => (/\.(?:zip|tgz)$/.test(f) ? [/([a-z0-9-]+?-(?:npm|patch))-[^/]*\.zip$/.exec(f)?.[1] ?? f] : [])).sort(),
    sources: inputs.filter((f) => f.includes("/proj/") || f.endsWith("index.js")),
    requirements: (action.executionInfo ?? []).map(({key}) => key).sort(),
  }));
}
JS
"$node" "$work/actions.js" "$work/aquery.json" | sort >"$work/build.log" 2>&1
{ for native in '"prebuilt-darwin-arm64-npm","prebuilt-darwin-arm64-patch","prebuilt-npm"' '"prebuilt-darwin-arm64-npm","prebuilt-linux-arm64-npm","prebuilt-npm"' '"prebuilt-darwin-arm64-npm","prebuilt-linux-x64-npm","prebuilt-npm"'; do
  printf '{"packages":["fx-scoped-npm","hidden-patched-patch","left-npm","nm-shipper-npm",%s,"right-npm","tagged-npm","tool-aix-ppc64-npm","tool-aix-riscv64-npm","tool-darwin-x64-npm","tool-linux-arm64-npm"],"sources":[],"requirements":["block-network","supports-path-mapping"]}\n' "$native"
done; } | diff - "$work/build.log" >"$work/diff.log" 2>&1
status=$?; [ "$status" = 0 ] || cat "$work/diff.log" >>"$work/build.log"
record "$status" "An archive's action: it takes the packages of its platform, and of others those Yarn reads all the same, the original of a patched package and one that is not optional; no source; no other workspace's packages but one Yarn adds to it whatever the archive is of, nor a development dependency's; and is kept from the network"

# packages_of <target>: the packages its archive's action takes.
packages_of() {
  b aquery --output=jsonproto "mnemonic(\"Yarn(Production|Development)Archive\", deps($1))" >"$work/aquery.json" 2>"$work/build.log" || { cat "$work/build.log"; return 1; }
  "$node" "$work/actions.js" "$work/aquery.json" | "$node" -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).packages.join(" ")'
}
app="fx-other-npm fx-scoped-npm hidden-patched-patch left-npm nm-shipper-npm prebuilt-darwin-arm64-npm prebuilt-linux-x64-npm prebuilt-npm right-npm right-npm tagged-npm tool-aix-ppc64-npm tool-aix-riscv64-npm tool-darwin-x64-npm tool-linux-arm64-npm"
b build //archives:development_linux_x64 //archives:every_linux_x64 >"$work/build.log" 2>&1 \
  && [ "$(packages_of //archives:development_linux_x64)" = "$app" ] \
  && [ "$(packages_of //archives:every_linux_x64)" = "cyc-a-npm cyc-b-npm $app" ] \
  && piped=$(tar -tf "$bazel_bin/archives/development_linux_x64.tar.gz") && grep -q 'node_modules/@fx/other/index\.js$' <<<"$piped" \
  && piped=$(tar -tf "$bazel_bin/archives/every_linux_x64.tar.gz") && grep -q 'node_modules/cyc-b/' <<<"$piped"
record $? "Development dependencies, and every workspace: each archive takes the packages of the workspaces it is of, and their development dependencies only when it holds them"

: >"$work/build.log"
! b build --nobuild //archives:refused_linux_x64 >"$work/build.log" 2>&1 \
  && log_has "//archives:refused: the archive needs tagged@catalog:, a dependency in packages/other/package.json, which the install could not prepare: tagged@catalog:: default catalog not found or empty"
record $? "A dependency Yarn refuses, which a development one hides from the install: an archive that needs it fails when Bazel analyses it, naming it and Yarn's reason"
"$node" -e 'const m = JSON.parse(fs.readFileSync(process.argv[1])); delete m.dependencies.tagged; fs.writeFileSync(process.argv[2], JSON.stringify(m))' "$p/packages/other/package.json" "$ws/archives/other.json"
b build //archives:left_out_linux_x64 >"$work/build.log" 2>&1 && piped=$(tar -tf "$bazel_bin/archives/left_out_linux_x64.tar.gz") && grep -q 'node_modules/cyc-a/' <<<"$piped"
record $? "... and one whose \`manifests\` leave it out builds"
"$node" -e 'const m = JSON.parse(fs.readFileSync(process.argv[1])); delete m.optionalDependencies; fs.writeFileSync(process.argv[2], JSON.stringify(m))' "$p/packages/other/package.json" "$ws/archives/not_optional.json"
b build //archives:not_optional_linux_x64 >"$work/build.log" 2>&1
record $? "\`manifests\` that leave out the optional entry of a package for another platform, one the install names or not, which a development dependency has too: the archive builds"
b build //archives:opt_linux_x64 >"$work/build.log" 2>&1
record $? "A workspace kept through an optional dependency alone, a development dependency of which hides a package for another platform: the archive builds"
! b build //archives:stale_linux_x64 >"$work/build.log" 2>&1 && log_has 'stale-patch@patch:tool-aix-riscv64@npm%3A1.0.0#~/stale.patch' && log_has 'patch does not apply: ' && log_has 'Cannot apply hunk #1' && ! grep -q YN0056 "$work/build.log"
record $? "A hidden patched package for no platform the install names, whose patch does not apply: the install and the other archives succeed, and an archive that needs it fails with Yarn's reason"
b build //archives:not_kept_linux_x64 >"$work/build.log" 2>&1
record $? "\`manifests\` that leave out such an entry, which \`packageExtensions\` gives too, in a workspace the archive does not keep: the archive builds"
cp "$p/packages/lib/package.json" "$ws/archives/lib.json"
b build //archives:another_linux_x64 >"$work/build.log" 2>&1 \
  && packages_of //archives:another_linux_x64 >"$work/packages.log" && grep -q ' prebuilt-linux-x64-npm ' "$work/packages.log" && ! grep -q 'prebuilt-linux-arm64-npm' "$work/packages.log"
status=$?; [ "$status" = 0 ] || cat "$work/packages.log" >>"$work/build.log"
record "$status" "\`manifests\` for one workspace: what \`packageExtensions\` gives another as an optional dependency stays one, and its file for another platform is not taken"

# The original of a patched package is in no installed tree, nor is one for no
# platform the install names, which it makes when an archive may need it. So an
# action makes the cache file of each alone; every other's is the one its
# extraction checked.
b aquery 'mnemonic("YarnZip", deps(//archives:app_darwin_arm64))' >"$work/aquery.txt" 2>"$work/build.log" \
  && [ "$(sed -n 's/^ *Outputs: \[.*_rules_yarn\/zips\/\([^],]*\)-npm-[^],]*\.zip.*/\1/p' "$work/aquery.txt" | sort | paste -sd ' ' -)" = "prebuilt-darwin-arm64 tool-aix-arm64 tool-aix-ppc64 tool-aix-riscv64" ] \
  && original=$(sed -n 's/^ *Outputs: \[.*\(_rules_yarn\/zips\/prebuilt-darwin-arm64-npm-[^],]*\.zip\).*/\1/p' "$work/aquery.txt") && [ -n "$original" ] \
  && zip="$("$node" -p 'const [root, file] = process.argv.slice(1); fs.globSync(`${root}/*/bin/external/*/${file}`)[0]' "$(b info output_path 2>/dev/null)" "$original")" \
  && "$node" -e 'const [zip, lock] = process.argv.slice(1).map((f) => fs.readFileSync(f)); const hash = crypto.createHash("sha512").update(zip).digest("hex"); const entry = lock.toString().split("\n\n").find((e) => e.includes("resolution: \"prebuilt-darwin-arm64@npm:1.0.0\"")); if (!entry.includes(`checksum: 10c0/${hash}\n`)) { console.log(hash, entry); process.exit(1); }' "$zip" "$p/yarn.lock" >"$work/build.log" 2>&1
status=$?; [ "$status" = 0 ] || cat "$work/aquery.txt" >>"$work/build.log"
record "$status" "The originals of patched packages, and those for no platform the install names that an archive may need, not one that is optional alone: they have an action each for their cache files, and an original's checksum is the one yarn.lock records"

# The tree and an archive for one platform, in one configuration.
b build --platforms=//archives:linux_x64 @npm//:node_modules >"$work/build.log" 2>&1 \
  && b build --platforms=//archives:linux_x64 --subcommands //archives:app >"$work/build.log" 2>&1 \
  && grep -oE 'mnemonic: (YarnExtract|YarnProductionArchive)' "$work/build.log" | sort | uniq -c >"$work/ran.log"
[ "$(grep -c YarnExtract "$work/ran.log")" = 0 ] && grep -q YarnProductionArchive "$work/ran.log"
status=$?; [ "$status" = 0 ] || cat "$work/ran.log" >>"$work/build.log"
record "$status" "An archive after the installed tree: no package is made from its tarball again"
b cquery 'deps(//archives:app)' --platforms=//archives:linux_x64 >"$work/deps.txt" 2>"$work/build.log" \
  && grep -q '_rules_yarn/packages ' "$work/deps.txt" && ! grep -E '//:(node_modules|_rules_yarn/tree) ' "$work/deps.txt" >>"$work/build.log"
record $? "... and it depends on the packages alone, not on the tree, whose rule is the one that builds native packages"

echo 'module.exports = "changed";' >"$p/packages/lib/index.js"
b build "${archives[@]}" >"$work/build.log" 2>&1 && ! ran
record $? "A source edit: no archive is built again"

# With path mapping, an action has one key, whatever the configuration: what one
# built is the other's.
mapped=(--experimental_output_paths=strip --disk_cache="$work/disk" --spawn_strategy=sandboxed)
b build "${mapped[@]}" //archives:app_linux_x64 >"$work/first.log" 2>&1 \
  && b build "${mapped[@]}" -c opt //archives:app_linux_x64 >"$work/build.log" 2>&1 \
  && ! grep -q 'disk cache hit' "$work/first.log" && log_has ' disk cache hit' && ! ran
record $? "Another compilation mode, under --experimental_output_paths=strip: the archive, and each package it takes, comes from the cache"
b build "${mapped[@]}" //archives:app_linux_arm64 >"$work/build.log" 2>&1 && ran
record $? "Another platform: an archive of its own"

b2() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" --output_base="$work/obase/second" --max_idle_secs=60 "$@")
}
b2 build --repo_contents_cache= //archives:app_linux_x64 >"$work/build.log" 2>&1 \
  && cmp "$bazel_bin/archives/app_linux_x64.tar.gz" "$(b2 info bazel-bin 2>/dev/null)/archives/app_linux_x64.tar.gz" >>"$work/build.log" 2>&1
record $? "A second output base: the same bytes"
b2 shutdown >/dev/null 2>&1

echo
echo "# refusals"

refused() { ! b build --nobuild "//archives:$1" >"$work/build.log" 2>&1 && log_has "$2"; }
refused bad_unnamed '`libc` is "", and the target platform is linux; name the libc the archive is for, `glibc` or `musl`'
record $? "A Linux target without its libc: analysis fails asking for it"
refused bad_glibc '`libc` is "glibc", and the target platform is darwin; only Linux has one to name'
record $? "A libc for macOS: analysis fails saying only Linux has one"
refused bad_musl 'the archive is for linux-x64-musl, and @@' && log_has 'add it to the install'"'"'s `supported_architectures`'
record $? "A platform the install has no packages for: analysis fails naming it and what to change"
! b build --nobuild --keep_going //archives:app_{aix_ppc64,android_arm,freebsd_x64,linux_arm,linux_loong64,linux_riscv64,linux_s390x,linux_x86_32,openbsd_x64,win32_arm64} >"$work/build.log" 2>&1
status=$?
for name in aix-ppc64 android-arm freebsd-x64 linux-ia32-glibc linux-arm-glibc linux-loong64-glibc linux-riscv64-glibc linux-s390x-glibc openbsd-x64 win32-arm64; do
  log_has "the archive is for $name, and @@" || { echo "nothing for $name"; status=1; }
done
refused app_linux_armv6 'the archive is for linux-arm-glibc, and @@' || status=1
refused app_linux_i386 'the archive is for linux-ia32-glibc, and @@' || status=1
record "$status" "The other systems and CPUs the rule maps: each by the name Node.js gives it"
refused app_linux_riscv32 'the target platform has no CPU that Yarn has a name for'
record $? "A CPU the rule knows no name of: analysis fails naming those it does"

windows_executor
# A Windows executor registered first, as a Windows host is on its own machine.
b aquery "--extra_execution_platforms=//executors:windows_x64,@platforms//host" --extra_toolchains=//executors:all 'mnemonic("YarnProductionArchive", deps(//archives:app_linux_x64))' >"$work/build.log" 2>&1 \
  && [ "$(grep -c '^  Mnemonic: ' "$work/build.log")" = 1 ] && [ "$(grep -c '^  Execution platform: @@*platforms//host:host$' "$work/build.log")" = 1 ]
record $? "A Windows executor registered before another: the other runs it"
! b build --nobuild "--host_platform=//executors:windows_x64" --extra_toolchains=//executors:all //archives:app_linux_x64 >"$work/build.log" 2>&1 && log_has "yarn_declarations and yarn_production_archive run on Linux and macOS alone"
record $? "No executor but Windows: analysis fails saying where it runs"

consumer_finish
