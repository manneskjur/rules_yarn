# What every test in tests/integration shares: a fresh consumer of this
# ruleset's yarn.install, built by a Bazel run inside the test, on the hostile
# host tests/fixture_registry/harness.sh plants, and the Bazel and Yarn steps
# the cases are made of.
#
# A runner sources this after the runfiles library, calls consumer_setup with
# its own arguments, runs its cases, and ends with consumer_finish, whose
# status is the test's:
#
#   consumer_setup <rlocation of the Bazel binary> <of Node.js> \
#     <of install_consumer/MODULE.bazel>
#
# The consumer is a copy, in the test's scratch directory, of the runfiles
# tree that holds both install_consumer/ and the ruleset's files, so its
# local_path_override (../../..) lands on the ruleset. The cases change the
# copy, never the runfiles, whose links lead into the source tree.
#
# The consumer's Bazel gets the planted HOME. That HOME, the directory above
# the output root, and the output root itself are the planted directories: an
# install that read any of their files could not fetch, or would load the
# marker plugin, which consumer_finish checks in every test.

# shellcheck disable=SC1090
source "$(rlocation _main/tests/fixture_registry/harness.sh)" || { echo >&2 "cannot find harness.sh"; exit 2; }

# The consumer's Bazel: in the consumer, with the planted HOME and an output
# root in the scratch directory, reading no rc file but the consumer's own, and
# with none of the test's environment, which a consumer would not have. Its
# server exits a minute after its last command, should a test die without
# shutting it down.
b() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" --max_idle_secs=60 "$@")
}

# windows_executor: writes the package //executors, whose platform `windows_x64`
# has a Node.js that is only named, for the install's own actions that may run
# there: nothing runs it. Needs `platforms` in MODULE.bazel.
windows_executor() {
  mkdir -p "$ws/executors" && : >"$ws/executors/node.exe" && cat >"$ws/executors/BUILD.bazel" <<'BUILD' || die "writing the Windows executor failed"
load("@rules_nodejs//nodejs:toolchain.bzl", "nodejs_toolchain")

platform(name = "windows_x64", constraint_values = ["@platforms//cpu:x86_64", "@platforms//os:windows"])

nodejs_toolchain(name = "node", node = "node.exe")

[toolchain(
    name = name,
    exec_compatible_with = ["@platforms//os:windows"],
    toolchain = ":node",
    toolchain_type = "@rules_nodejs//nodejs:" + type,
) for name, type in [("node_toolchain", "toolchain_type"), ("node_runtime_toolchain", "runtime_toolchain_type")]]
BUILD
}

harness_before_cleanup() {
  [ -d "${ws:-}" ] && b shutdown >/dev/null 2>&1
}

# Each keeps its output in its own log and records which log that is, so when a
# chain of them stops, the log of the one that failed is the one printed.
last_log=
lock() { last_log="$work/lock.log"; b run //:yarn -- install --mode=update-lockfile >"$last_log" 2>&1; }
pin() { last_log="$work/pin.log"; b run @npm_pin//:pin -- "$@" >"$last_log" 2>&1; }
build() { last_log="$work/build.log"; b build @npm//:node_modules >"$last_log" 2>&1; }
# Whether the last build, and the pin target run now, both refused the project
# under the install's heading, each naming every refusal given: the pin
# repository stages the project with the install's own code (stage.bzl).
refused_alike() {
  local refusal heading='yarn.install(name = "npm") cannot install the project:'
  cp "$work/build.log" "$work/refused-build.log"
  pin && return 1
  for refusal in "$heading" "$@"; do
    grep -qF -- "$refusal" "$work/refused-build.log" && grep -qF -- "$refusal" "$work/pin.log" || return 1
  done
}
built() { echo "$bazel_bin/external/$npm_repo/node_modules"; }
# Builds as Bazel does where it gives an action one command line whatever the
# configuration, against a disk cache alone, and says of each action of one
# kind whether it ran or was in the cache.
mapped() { # <mnemonic> <build arguments>
  local mnemonic=$1
  shift
  b build --experimental_output_paths=strip --disk_cache="$work/disk" --spawn_strategy=sandboxed --execution_log_json_file="$work/spawns.json" "$@" >"$work/build.log" 2>&1 || return 1
  "$node" -e '
    const spawns = require("fs").readFileSync(process.argv[1], "utf8").split(/^}/m).filter((s) => s.trim()).map((s) => JSON.parse(`${s}}`));
    console.log(spawns.filter((s) => s.mnemonic === process.argv[2]).map((s) => (s.cacheHit ? "cached" : "ran")).sort().join(" "));
  ' "$work/spawns.json" "$mnemonic"
}
layout_time() { "$node" -p 'require("fs").statSync(process.argv[1]).mtimeMs' "$output_base/external/$npm_repo/layout.json" 2>/dev/null; }
# The directory of the first package whose store directory's name starts so.
store() {
  local at
  for at in "$(built)"/.store/"$1"*/package "$(built)"/.store/"$1"*/node_modules/*; do
    # A scope is a real directory too, whatever is in it.
    case "$at" in */@*) for at in "$at"/*; do [ -d "$at" ] && [ ! -L "$at" ] && { echo "$at"; return; }; done ;; esac
    [ -d "$at" ] && [ ! -L "$at" ] && [[ "${at##*/}" != @* ]] && { echo "$at"; return; }
  done
  return 0
}
# Yarn's immutable check compares the lockfile's text, so no edit to it leaves
# an install valid; the pin file can be re-indented without changing what it
# says, which makes the install repository fetch again.
touch_pins() { edit "$ws/pins.json" "(s) => JSON.stringify(JSON.parse(s), null, s.startsWith('{\\n   \"') ? 2 : 3) + '\\n'"; }
# Sets yarn.install's supported_architectures in the consumer's MODULE.bazel.
architectures() {
  edit "$ws/MODULE.bazel" "(s) => s.replace(/supported_architectures = .*,/, () => 'supported_architectures = $1,')"
  grep -qF "supported_architectures = $1," "$ws/MODULE.bazel" || die "setting supported_architectures to $1 failed"
}

# Lets the consumer's Bazel download what @integration_downloads holds and what
# the test serves on 127.0.0.1, and nothing else: any other URL is rewritten to a
# closed port there, so that a download nobody pinned fails at once and names its
# URL (Bazel would otherwise try a refused connection for over a minute). The one
# exception is update_downloads.js, which gives the port of its own server to
# learn what to pin. A test with a --downloader_config of its own adds the rule in
# $work/downloader_rule to it.
restrict_downloads() {
  local list dir port=${RULES_YARN_RECORD_PORT:-9}
  printf 'rewrite (?!127\\.0\\.0\\.1[:/])([^/]+)/(.*) http://127.0.0.1:%s/$1/$2\n' "$port" >"$work/downloader_rule"
  printf '\ncommon --downloader_config=%s\n' "$work/downloader_rule" >>"$ws/.bazelrc" || die "configuring the downloader failed"
  [ "$port" = 9 ] || return 0
  list=$(rlocation integration_downloads/downloads.json)
  [ -f "$list" ] || die "cannot find the downloads"
  dir=${list%/downloads.json}
  {
    printf 'common --http_connector_attempts=1\n'
    printf 'common --registry=file://%s/registry\n' "$dir"
    for dir in "$dir"/distdir/*; do printf 'common --distdir=%s\n' "$dir"; done
  } >>"$ws/.bazelrc" || die "giving the consumer the downloads failed"
}

# Holds the consumer's Bazel to the CPU and memory its test asked the outer Bazel
# for (NEEDS in BUILD.bazel). Otherwise it would run as many actions at once as
# the whole host has room for, beside other tests that do the same.
restrict_resources() {
  [ -n "${NEEDS_CPU:-}" ] && [ -n "${NEEDS_MEMORY:-}" ] || die "NEEDS_CPU and NEEDS_MEMORY are not set"
  printf '\ncommon --local_resources=cpu=%s\ncommon --local_resources=memory=%s\n' "$NEEDS_CPU" "$NEEDS_MEMORY" >>"$ws/.bazelrc" || die "limiting the consumer's resources failed"
}

consumer_setup() {
  bazel=$(rlocation "$1")
  [ -x "$bazel" ] || die "cannot find the Bazel binary $1"
  local consumer_module
  consumer_module=$(rlocation "$3")
  [ -f "$consumer_module" ] || die "cannot find the consumer $3"
  harness_setup "$2"

  # The runfiles tree's root: the consumer's MODULE.bazel is at
  # tests/integration/install_consumer/ under it.
  local root=${consumer_module%/tests/integration/install_consumer/MODULE.bazel}
  [ "$root" != "$consumer_module" ] || die "the consumer is not at tests/integration/install_consumer: $3"
  # Through a runfiles manifest the path would lead into the source tree, and
  # copying that would follow its bazel-* links.
  [ "${root##*/}" = _main ] || die "the consumer is not in a runfiles tree: $consumer_module"
  cp -RL "$root" "$work/src" || die "copying the consumer and the ruleset failed"
  ws="$work/src/tests/integration/install_consumer"
  fixtures="$work/src/tests/integration/fixtures"
  check_ancestors "$ws"
  plant_host "$work/home" "$work" "$work/obase"

  restrict_downloads
  restrict_resources

  # Each command the setup depends on keeps its output in a log, which is printed
  # when the command fails, so a failure here says what Bazel said. Neither
  # value changes while the test runs, so each is asked for once.
  output_base=$(b info output_base 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find Bazel's output base"
  bazel_bin=$(b info bazel-bin 2>"$work/setup.log") || fail_with "$work/setup.log" "cannot find Bazel's bazel-bin"
  # The canonical names of the install repository and its pin repository,
  # under which Bazel reports their targets and keeps their files. Their
  # format is not an API, so Bazel is asked for them
  # (site/en/external/module.md: "use the `bazel mod dump_repo_mapping`
  # command").
  b mod dump_repo_mapping '' >"$work/mapping.json" 2>"$work/setup.log" || fail_with "$work/setup.log" "cannot ask Bazel for the repository mapping"
  npm_repo=$("$node" -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).npm ?? ""' "$work/mapping.json")
  [ -n "$npm_repo" ] || fail_with "$work/setup.log" "cannot find the install repository's canonical name"
  pin_repo=$("$node" -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).npm_pin ?? ""' "$work/mapping.json")
  [ -n "$pin_repo" ] || fail_with "$work/setup.log" "cannot find the pin repository's canonical name"

  start_registry "$work/registry"
  port=$(cat "$work/registry/port")
  yarnrc
}

# The case every test ends with, then the summary; its status is the test's.
consumer_finish() {
  [ ! -e "$work/ancestor/plugin-loaded" ]
  record $? "Configuration above the project under the install's former file name: no install so far loaded its plugin"
  harness_finish
}
