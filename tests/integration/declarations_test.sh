#!/usr/bin/env bash
# yarn_declarations over a project of workspaces, compiled by the published
# TypeScript: each case is a scenario of the yarn-execution spec's
# "Workspace declarations" requirement.
#
# Usage: declarations_test.sh <rlocation of the Bazel binary> <of Node.js>
#          <of install_consumer/MODULE.bazel> <of TypeScript's tarball>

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

typescript=$(rlocation "$4")
[ -f "$typescript" ] || { echo >&2 "cannot find TypeScript's tarball $4"; exit 2; }
registry_packages() {
  cp "$typescript" "$1/typescript.tgz" \
    && printf '[{"name": "typescript", "version": "5.6.3", "bin": {"tsc": "bin/tsc", "tsserver": "bin/tsserver"}, "file": "typescript.tgz"}]\n' >"$1/packages.json" \
    || die "giving the registry TypeScript failed"
}
consumer_setup "$@"

# ui is imported by app, app by top; testkit imports ui, and ui's tests import
# testkit; built's package.json names what its build writes under dist/.
workspace() { # <name> <package.json fields after the name> <deps of its types target>
  mkdir -p "$ws/packages/$1/src" || die "creating $1 failed"
  printf '{"name": "%s", "version": "1.0.0", %s}\n' "$1" "$2" >"$ws/packages/$1/package.json"
  cat >"$ws/packages/$1/BUILD.bazel" <<BUILD
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_declarations")

package(default_visibility = ["//visibility:public"])

filegroup(name = "files", srcs = glob(["**"], exclude = ["BUILD.bazel"]))

TESTS = glob(["src/**/*.test.ts"], allow_empty = True)

SRCS = glob(["src/**"], exclude = TESTS)

yarn_declarations(
    name = "types",
    srcs = SRCS,
    deps = [$3],
    ${4:-test_srcs = TESTS,}
    tsconfig = "//:tsconfig.json",
    data = ["//:tsconfig.base.json"],
    workspace = "@npm//:packages/$1/workspace",
)
BUILD
}
workspace ui '"type": "module", "scripts": {"x": "true"}, "main": "src/index.ts", "exports": {".": "./src/index.ts", "./extra": {"types": "./src/extra.tsx", "default": "./src/extra.tsx"}, "./parts/*": "./src/parts/*.ts"}, "devDependencies": {"testkit": "workspace:*"}' '' ' '
workspace testkit '"type": "module", "main": "src/index.ts", "dependencies": {"ui": "workspace:*"}' '"//packages/ui:types"'
workspace app '"type": "module", "main": "src/index.ts", "types": "src/index.ts", "dependencies": {"ui": "workspace:*", "built": "workspace:*", "right": "1.0.0"}' '"//packages/ui:types", "//packages/built:types"' 'test_srcs = TESTS, globals = ["//:types/mode.d.ts"],'
workspace top '"type": "module", "main": "src/index.ts", "dependencies": {"app": "workspace:*"}' '"//packages/app:types"'
workspace built '"type": "module", "exports": {".": {"types": "./dist/index.d.ts", "default": "./dist/index.js"}}' '' 'test_srcs = TESTS, root_dir = "src", out_dir = "dist", javascript = True,'

# boxed has everything a declaration can name by a path or an alias, given
# under dist/, tests beside src/, and tests that import kit, which imports it;
# kit's configuration names boxed's source; wide depends on boxed, lists only
# kit, and reads its own package.json.
workspace boxed '"type": "module", "main": "./dist/index.js", "exports": {".": {"types": "./dist/index.d.ts"}, "./*": "./src/*", "./limits.json": "./limits.json"}, "imports": {"#data": "./src/data.json", "#own": "./dist/own.js", "#source": "./src/own.ts"}, "devDependencies": {"kit": "workspace:*"}' '' 'root_dir = "src", out_dir = "dist",'
workspace kit '"type": "module", "main": "src/index.ts", "dependencies": {"boxed": "workspace:*"}' '"//packages/boxed:types"' 'data = ["//:tsconfig.base.json", "//:tsconfig.json"],'
workspace wide '"type": "module", "main": "src/index.ts", "dependencies": {"boxed": "workspace:*", "kit": "workspace:*"}' '"//packages/kit:types"'
sed -i.bak -e '/data = \["\/\/:tsconfig.base.json"\],/d' -e 's/:tsconfig.json",$/:tsconfig.paths.json",/' "$ws/packages/kit/BUILD.bazel" && rm "$ws/packages/kit/BUILD.bazel.bak"
sed -i.bak 's/^SRCS = glob(\["src/SRCS = glob(["limits.json", "src/' "$ws/packages/boxed/BUILD.bazel" && rm "$ws/packages/boxed/BUILD.bazel.bak"
sed -i.bak 's/^SRCS = glob(\["src/SRCS = glob(["package.json", "src/' "$ws/packages/wide/BUILD.bazel" && rm "$ws/packages/wide/BUILD.bazel.bak"

cat >"$ws/package.json" <<'JSON'
{"name": "scenario", "private": true, "packageManager": "yarn@4.18.0", "workspaces": ["packages/*"], "dependencies": {"built": "workspace:*", "typescript": "5.6.3"}}
JSON
mkdir -p "$ws/types" && printf 'declare const MODE: "on";\n' >"$ws/types/mode.d.ts" || die "creating types failed"
# Everything a configuration written for an editor or a build may set that the
# rule has to override: state, outputs, and files that are not the rule's.
cat >"$ws/tsconfig.base.json" <<'JSON'
{"compilerOptions": {"strict": true, "module": "nodenext", "target": "es2022", "resolveJsonModule": true, "composite": true, "incremental": true, "declarationMap": true, "sourceMap": true, "noEmit": true}}
JSON
cat >"$ws/tsconfig.json" <<'JSON'
{"extends": "./tsconfig.base.json", "compilerOptions": {"outDir": "elsewhere", "tsBuildInfoFile": "state.tsbuildinfo"}, "include": ["packages/*/src"], "exclude": ["**/*.test.ts"]}
JSON
# What an editor's configuration may add: a dependency's source by its path,
# and declarations left unchecked, under which one that does not resolve is `any`.
cat >"$ws/tsconfig.paths.json" <<'JSON'
{"extends": "./tsconfig.json", "compilerOptions": {"skipLibCheck": true, "sourceRoot": "/", "paths": {"boxed": ["./packages/boxed/src/index.ts"], /* own */ "@/*": ["./packages/kit/src/*"],}}}
JSON
boxed="$ws/packages/boxed"
mkdir -p "$boxed/test"
cat >"$boxed/src/index.ts" <<'TS'
/// <reference path="./shape.d.ts" preserve="true" />
export {default as data} from "#data" with {type: "json"};
export {own} from "#own";
export {own as source} from "#source";
export const shape: Shape = {side: 1};
export interface Box { width: number }
TS
printf 'interface Shape { side: number }\n' >"$boxed/src/shape.d.ts"
printf '{"width": 1}\n' >"$boxed/src/data.json"
printf '{"most": 9}\n' >"$boxed/limits.json"
printf 'export const own = 1 as number;\n' >"$boxed/src/own.ts"
printf 'import {check} from "kit";\nimport {own} from "../src/own.js";\nimport {own as named} from "boxed";\ncheck({width: own + named});\n' >"$boxed/test/box.test.ts"
cat >>"$boxed/BUILD.bazel" <<'BUILD'

yarn_declarations(
    name = "tests",
    srcs = SRCS,
    data = ["//:tsconfig.base.json"],
    test_srcs = ["test/box.test.ts"],
    tsconfig = "//:tsconfig.json",
    workspace = "@npm//:packages/boxed/workspace",
    deps = ["//packages/kit:types"],
)

# Refused.
yarn_declarations(name = "elsewhere", srcs = SRCS, out_dir = "lib", root_dir = "src", tags = ["manual"], tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/boxed/workspace", deps = ["//packages/kit:types"])
BUILD
cat >"$ws/packages/kit/src/index.ts" <<'TS'
import {data, own, shape, source, type Box} from "boxed";
import limits from "boxed/limits.json" with {type: "json"};
import {helper} from "@/helper.js";
export {helper};
export function check(box: Box): number { return helper(data.width + own + source + shape.side + limits.most + box.width); }
TS
printf 'export const helper = (n: number) => n;\n' >"$ws/packages/kit/src/helper.ts"
printf 'import {check} from "kit";\nimport manifest from "../package.json" with {type: "json"};\nexport const wide = check({width: 1});\nexport const version: string = manifest.version;\nexport {manifest};\n' >"$ws/packages/wide/src/index.ts"
ui="$ws/packages/ui/src"
mkdir -p "$ui/parts"
cat >"$ui/index.ts" <<'TS'
import data from "./data.json" with {type: "json"};
const first: Color = "red";
export interface Theme { color: "red" | "green"; size: typeof data }
export function theme(color: Theme["color"]) { return {color: color ?? first, size: data} satisfies Theme; }
export type Data = typeof import("./data.json");
TS
printf 'type Color = "red" | "green";\n' >"$ui/ambient.d.ts"
printf '{"width": 1}\n' >"$ui/data.json"
printf 'export const extra = 1 as number;\n' >"$ui/extra.tsx"
printf 'export const one = "one";\n' >"$ui/parts/one.ts"
printf 'import {check} from "testkit";\nimport {theme} from "./index.js";\ncheck(theme("red"));\nexport const count: number = 1;\n' >"$ui/index.test.ts"
cat >>"$ws/packages/ui/BUILD.bazel" <<'BUILD'

# ui's tests import a workspace that imports ui, so they are checked by a
# target of their own.
yarn_declarations(
    name = "tests",
    srcs = SRCS,
    data = ["//:tsconfig.base.json"],
    test_srcs = TESTS,
    tsconfig = "//:tsconfig.json",
    workspace = "@npm//:packages/ui/workspace",
    deps = ["//packages/testkit:types"],
)
BUILD
printf 'import type {Theme} from "ui";\nexport function check(theme: Theme): void {}\n' >"$ws/packages/testkit/src/index.ts"
printf 'export const version: string = "1";\n' >"$ws/packages/built/src/index.ts"
cat >"$ws/packages/app/src/index.ts" <<'TS'
import {version} from "built";
import {theme} from "ui";
import {extra} from "ui/extra";
import {one} from "ui/parts/one";
export const app = () => theme("green");
export const all = {extra, one, version};
export const mode: string = MODE;
TS
printf 'const n: number = 1;\nexport {n};\n' >"$ws/packages/app/src/app.test.ts"
printf 'import {all, app} from "app";\nexport const width: number = app().size.width;\nexport const version: string = all.version;\n' >"$ws/packages/top/src/index.ts"
cat >>"$ws/packages/app/BUILD.bazel" <<'BUILD'

# Refused.
yarn_declarations(name = "undeclared", srcs = SRCS, data = ["//:tsconfig.base.json"], tags = ["manual"], tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/app/workspace", deps = ["//packages/built:types"])

yarn_declarations(name = "outside", srcs = ["//packages/ui:src/extra.tsx"], tags = ["manual"], tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/app/workspace")

yarn_declarations(name = "twice", srcs = SRCS, tags = ["manual"], tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/app/workspace", deps = ["//packages/ui:tests", "//packages/ui:types"])

yarn_declarations(name = "both", srcs = SRCS, tags = ["manual"], test_srcs = SRCS, tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/app/workspace")

yarn_declarations(name = "nothing", srcs = glob(["nowhere/*.ts"], allow_empty = True), tags = ["manual"], tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/app/workspace")
BUILD
printf '\nexports_files(["src/extra.tsx"])\n' >>"$ws/packages/ui/BUILD.bazel"
cat >>"$ws/BUILD.bazel" <<'BUILD'

exports_files(["tsconfig.json", "tsconfig.base.json", "tsconfig.paths.json", "types/mode.d.ts"])

filegroup(
    name = "sources",
    srcs = ["package.json"] + ["//packages/{}:files".format(w) for w in ["app", "boxed", "built", "kit", "testkit", "top", "ui", "wide"]],
    visibility = ["//visibility:public"],
)
BUILD
edit "$ws/MODULE.bazel" "(s) => s.replace('yarnrc = \"//:.yarnrc.yml\",', 'yarnrc = \"//:.yarnrc.yml\",\n    sources = \"//:sources\",')"
lock && pin || fail_with "$last_log" "locking and pinning the project failed"

# Which workspaces' declarations the last build compiled.
types() { b build -s "$@" >"$work/build.log" 2>&1; }
compiled() { sed -n "s/.*action 'Compiling the declarations of \([^ ]*\) .*/\1/p" "$work/build.log" | sort -u | paste -sd' ' -; }
files() { (cd "$bazel_bin/packages/$1" && find -L . -type f | LC_ALL=C sort | cut -c3- | paste -sd' ' -); }
holds() { grep -qF -- "$3" "$bazel_bin/packages/$1/$2"; }

echo "# declarations"

types //packages/top:types //packages/ui:tests && [ "$(compiled)" = "packages/app packages/built packages/testkit packages/top packages/ui" ]
record $? "A chain of workspaces compiles, each from its dependencies' declarations: by name, through exports' subpaths, conditions and patterns, and a type that names a workspace the importer does not depend on"
[ "$(files ui/types)" = "src/ambient.d.ts src/data.json src/extra.d.ts src/index.d.ts src/parts/one.d.ts" ] \
  && holds ui types/src/index.d.ts 'color: "red" | "green"'
record $? "Output: each source's declaration at its path, the hand-written declaration and the JSON module one names; no test's, no map, no build state"
[ "$(files app/types)" = "src/index.d.ts" ]
record $? "Test sources, and a global declared elsewhere in the project: compiled with, and their declarations left out"
[ "$(files built/types)" = "dist/index.d.ts" ]
record $? "root_dir and out_dir: the declarations are where the workspace's package.json names them"
b build --output_groups=javascript //packages/built:types >"$work/build.log" 2>&1 && [ "$(files built/types_javascript | tr ' ' '\n' | grep -v map)" = "dist/index.js" ]
record $? "JavaScript: a directory of its own, in the javascript output group"

types //packages/wide:types && [ "$(files boxed/types)" = "dist/data.json dist/index.d.ts dist/own.d.ts dist/shape.d.ts limits.json" ]
record $? "What a declaration names by a reference, an alias of package.json's imports or a JSON subpath: given where each leads, and a paths entry naming a dependency's source finds its declaration"
wrong() { # <file> <from> <to> <target> <message>
  edit "$1" "(s) => s.replace('$2', '$3')"
  ! types "$4" && log_has "$5"
  local status=$?
  edit "$1" "(s) => s.replace('$3', '$2')"
  return "$status"
}
kit="$ws/packages/kit/src/index.ts"
{ for name in data.width own source shape.side limits.most; do
    wrong "$kit" "return helper(" "const wrong: string = $name; return helper(" //packages/kit:types "error TS2322: Type 'number' is not assignable to type 'string'" || break
  done && [ "$name" = limits.most ]; }
record $? "None of them is any to a dependent that skips checking declarations: a wrong use of each fails"
wrong "$ws/packages/wide/src/index.ts" 'export const wide' 'import {helper} from "kit"; const text: string = helper; export const wide' //packages/wide:types "is not assignable to type 'string'"
record $? "A declaration that names a file by an alias of paths, which its dependent does not have: it has its type there"
types //packages/boxed:tests \
  && wrong "$boxed/test/box.test.ts" "width: own" 'width: "" + own' //packages/boxed:tests "packages/boxed/test/box.test.ts(4,8): error TS2322"
record $? "Tests outside root_dir that import a dependent of a workspace given under out_dir, which their target need not repeat: compiled, and a wrong use fails"
wrong "$ws/packages/wide/src/index.ts" 'import {check}' 'import {own} from "boxed"; import {check}' //packages/wide:types "packages/wide/src/index.ts imports boxed, which is workspace packages/boxed; add its declarations to \`deps\`"
record $? "An import of a workspace that only a dependency's declarations bring: refused, naming both"
wrong "$ws/packages/top/src/index.ts" 'export const width' 'export {version as again} from "built"; export const width' //packages/top:types "packages/top/src/index.ts imports built, which is workspace packages/built; add its declarations to \`deps\`"
record $? "The same where the root links to that workspace, so that it does resolve: refused, naming both"
edit "$ws/packages/top/package.json" "(s) => s.replace('\"dependencies\"', '\"imports\": {\"#built\": \"built\"}, \"dependencies\"')"
wrong "$ws/packages/top/src/index.ts" 'export const width' 'export {version as again} from "#built"; export const width' //packages/top:types "packages/top/src/index.ts imports #built, which is workspace packages/built"
record $? "The same through an alias of package.json's imports: refused, naming the alias"
edit "$ws/packages/top/package.json" "(s) => s.replace('\"imports\": {\"#built\": \"built\"}, ', '')"

echo
echo "# what an edit recompiles"

types //packages/top:types || true
edit "$ui/index.ts" "(s) => s.replace('return {color', 'const unused = 1; return {color')"
types //packages/top:types && [ "$(compiled)" = "packages/ui" ]
record $? "A function's body: its own workspace alone"
edit "$ui/index.test.ts" "(s) => s + 'export const more = 2;\\n'"
types //packages/top:types //packages/ui:tests && [ "$(compiled)" = "packages/ui" ]
record $? "A test: its own workspace alone"
edit "$ws/packages/ui/package.json" "(s) => s.replace('\"true\"', '\"false\"').replace('1.0.0', '1.0.1')"
types //packages/top:types && [ "$(compiled)" = "" ]
record $? "A package.json's scripts and version: nothing"
edit "$ui/index.ts" "(s) => s + 'export const added = 1;\\n'"
types //packages/top:types && [ "$(compiled)" = "packages/app packages/top packages/ui" ]
record $? "An exported type: the workspaces that see it"
edit "$ui/parts/one.ts" "(s) => s.replace('one = \"one\"', 'uno = \"one\"')"
! types //packages/top:types && log_has "packages/app/src/index.ts(4,9): error TS2305: Module '\"ui/parts/one\"' has no exported member 'one'."
record $? "An export removed: the dependent fails, naming its own file by its path in the project"
edit "$ui/parts/one.ts" "(s) => s.replace('uno', 'one')"
edit "$ws/packages/app/src/app.test.ts" "(s) => s.replace('= 1', '= \"1\"')"
! types //packages/app:types && log_has "packages/app/src/app.test.ts(1,7): error TS2322"
record $? "A type error in a test: fails"
edit "$ws/packages/app/src/app.test.ts" "(s) => s.replace('\"1\"', '1')"

echo
echo "# the same bytes elsewhere"

types //packages/top:types || true
digest() { (cd "$1/packages" && find -L ui/types app/types top/types built/types -type f | LC_ALL=C sort | xargs shasum -a 256); }
first=$(digest "$bazel_bin")
b shutdown >/dev/null 2>&1
other() { (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/another/obase" --max_idle_secs=5 "$@"); }
other build -c opt //packages/top:types >"$work/build.log" 2>&1 \
  && second=$(digest "$(other info -c opt bazel-bin 2>/dev/null)") && [ -n "$first" ] && [ "$first" = "$second" ]
record $? "Another output base and compilation mode: every file the same"
other shutdown >/dev/null 2>&1

first=$(mapped YarnDeclarations //packages/top:types) && [ "$first" = "ran ran ran ran" ] \
  && [ "$(mapped YarnDeclarations -c opt //packages/top:types)" = "cached cached cached cached" ] \
  && [ "$(mapped YarnDeclarationsManifest -c dbg //packages/top:types)" = "cached cached cached cached" ]
record $? "Another compilation mode, under --experimental_output_paths=strip: every compilation comes from the cache"

mkdir -p "$ws/executors" && : >"$ws/executors/node.exe" || die "creating the executor failed"
# The Node.js of Windows is only named, by the install's own actions that may run there: nothing runs it.
cat >"$ws/executors/BUILD.bazel" <<'BUILD' || die "writing the executor's package failed"
load("@rules_nodejs//nodejs:toolchain.bzl", "nodejs_toolchain")

constraint_setting(name = "kind")

constraint_value(name = "chosen", constraint_setting = ":kind", visibility = ["//visibility:public"])

platform(name = "chosen_host", constraint_values = [":chosen"], parents = ["@platforms//host"])

platform(name = "windows_x64", constraint_values = ["@platforms//cpu:x86_64", "@platforms//os:windows"])

nodejs_toolchain(name = "node", node = "node.exe")

[toolchain(
    name = name,
    exec_compatible_with = ["@platforms//os:windows"],
    toolchain = ":node",
    toolchain_type = "@rules_nodejs//nodejs:" + type,
) for name, type in [("node_toolchain", "toolchain_type"), ("node_runtime_toolchain", "runtime_toolchain_type")]]
BUILD
cat >>"$ui/../BUILD.bazel" <<'BUILD' || die "writing the targets for the executors failed"

yarn_declarations(name = "chosen", srcs = SRCS, data = ["//:tsconfig.base.json"], exec_compatible_with = ["//executors:chosen"], tags = ["manual"], tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/ui/workspace")

yarn_declarations(name = "skipped", srcs = SRCS, data = ["//:tsconfig.base.json"], tags = ["manual"], target_compatible_with = select({"@platforms//os:windows": ["@platforms//:incompatible"], "//conditions:default": []}), tsconfig = "//:tsconfig.json", workspace = "@npm//:packages/ui/workspace")
BUILD
edit "$ws/MODULE.bazel" "(s) => s.replace('bazel_dep(name = \"rules_nodejs\"', 'bazel_dep(name = \"platforms\", version = \"1.1.0\")\nbazel_dep(name = \"rules_nodejs\"')"

echo
echo "# refused"

! types //packages/app:undeclared && log_has "error TS2307: Cannot find module 'ui'"
record $? "An import of a workspace \`deps\` leaves out: does not resolve"
wrong "$ui/index.ts" 'export interface Theme' 'export {default as right} from "right"; export interface Theme' //packages/ui:types "error TS2307: Cannot find module 'right'"
record $? "An import of an npm package that only another workspace's package.json names: does not resolve"
wrong "$ws/packages/top/src/index.ts" 'export const width' 'export {theme} from "ui"; export const width' //packages/top:types "error TS2307: Cannot find module 'ui'"
record $? "An import of a workspace the importer's package.json does not name, though a dependency's package.json does: does not resolve"
edit "$ws/packages/top/BUILD.bazel" "(s) => s.replace('deps = [', 'deps = [\"//packages/ui:types\", ')"
grep -qF '"//packages/ui:types", ' "$ws/packages/top/BUILD.bazel" \
  && wrong "$ws/packages/top/src/index.ts" 'export const width' 'export {theme} from "ui"; export const width' //packages/top:types "error TS2307: Cannot find module 'ui'"
record $? "The same with that workspace among \`deps\`: does not resolve"
edit "$ws/packages/top/BUILD.bazel" "(s) => s.replace('\"//packages/ui:types\", ', '')"
edit "$ui/index.ts" "(s) => s + 'export {version as compiler} from \"typescript\";\n'"
types //packages/ui:types
record $? "An import of an npm package the root's package.json names, and the importer's does not: resolves, as Node.js looks for it"
edit "$ui/index.ts" "(s) => s.replace('export {version as compiler} from \"typescript\";\n', '')"
! types //packages/app:outside && log_has '`srcs` holds packages/ui/src/extra.tsx, which is in workspace packages/ui, not in packages/app'
record $? "A source of another workspace: analysis fails naming it"
! types //packages/app:twice && log_has "both give the declarations of workspace packages/ui"
record $? "Two targets for one workspace among the dependencies: analysis fails naming both"
! types //packages/boxed:elsewhere && log_has '`root_dir` and `out_dir` are "src" and "lib", but'
record $? "Two places for one workspace's declarations: analysis fails naming both"
! types //packages/app:both && log_has 'packages/app/src/index.ts is in both `srcs` and `test_srcs`'
record $? "A file that is both source and test: analysis fails naming it"
! types //packages/app:nothing && log_has 'neither `srcs` nor `test_srcs` gives a source'
record $? "No source at all, as from a glob that matches nothing: analysis fails, naming both attributes"

# A Windows executor registered first, as a Windows host is on its own machine.
# runs_on <platform> <target> <flag>...: both its actions run there.
runs_on() {
  b aquery "${@:3}" --extra_toolchains=//executors:all "mnemonic('YarnDeclarations(Manifest)?', $2)" >"$work/build.log" 2>&1 \
    && [ "$(grep -c '^  Mnemonic: ' "$work/build.log")" = 2 ] && [ "$(grep -c "^  Execution platform: $1\$" "$work/build.log")" = 2 ]
}
windows_first="--extra_execution_platforms=//executors:windows_x64,@platforms//host"
runs_on '@@*platforms//host:host' //packages/ui:types "$windows_first"
record $? "A Windows executor registered before another: the other runs it"
runs_on '@@*platforms//host:host' //packages/ui:types "$windows_first" --incompatible_auto_exec_groups
record $? "The same with an exec group for each toolchain: the other runs it"
runs_on '//executors:chosen_host' //packages/ui:chosen "--extra_execution_platforms=@platforms//host,//executors:chosen_host"
record $? "\`exec_compatible_with\` on a target: an executor it allows runs it, not the first"
! b build --nobuild "--host_platform=//executors:windows_x64" --extra_toolchains=//executors:all //packages/ui:types >"$work/build.log" 2>&1 && log_has "yarn_declarations and yarn_production_archive run on Linux and macOS alone"
record $? "No executor but Windows: analysis fails saying where it runs"
b cquery "--host_platform=//executors:windows_x64" --extra_toolchains=//executors:all 'config(//packages/ui:skipped, target)' --output=starlark --starlark:expr='"IncompatiblePlatformProvider" in providers(target)' >"$work/build.log" 2>&1 \
  && log_has True
record $? "The README's \`target_compatible_with\` for a Windows with no other executor: the target is skipped"

consumer_finish
