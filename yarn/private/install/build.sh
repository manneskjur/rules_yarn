#!/bin/sh
# Starts node-gyp's build, or says why Node.js cannot start. Where Node.js does
# not start, build.js cannot say so, and the system's message names a loader or
# a file that seems to be there.
#
#   build.sh <node> <build.js> <config.json>

if ! why=$("$1" --version 2>&1); then
  printf '%s\n' "Node.js, $1, does not start on the platform that builds native modules: $why
The likely cause is an execution platform with musl, such as Alpine Linux: the Node.js that rules_nodejs downloads and the GNU make that rules_yarn pins need glibc.
Build on a platform with glibc. Or give that platform the constraint @parkrevil_rules_yarn//yarn/native:musl, which keeps the pinned make from it, and register toolchains that run there: Node.js, Python, C/C++ and a yarn_native_build_toolchain. See \"Another make, or a platform with musl\" in the README of rules_yarn." >&2
  exit 1
fi
exec "$@"
