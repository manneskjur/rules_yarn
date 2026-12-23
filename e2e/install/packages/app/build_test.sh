#!/usr/bin/env bash
# Checks what packages/app's build script wrote, as yarn_run gives it.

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

dist="$(rlocation "$1")"
[[ -f "$dist/app.txt" ]] || { echo >&2 "FAIL: the build wrote no dist/app.txt"; exit 1; }
actual="$(cat "$dist/app.txt")"
[[ "$actual" == "lib from a workspace|greeting from a link: directory|build" ]] || { echo >&2 "FAIL: dist/app.txt holds $actual"; exit 1; }
