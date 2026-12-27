#!/usr/bin/env bash
# Writes digest.js's account of the install, as this host makes it, and of the
# actions of a Linux build that takes it, none of which it runs:
#
#   digest.sh <digest>, relative to this directory
#
# Bazelisk, by its own name: on GitHub's Windows runners `bazel` is a Bazel of a
# version of its own, not the one in .bazelversion.
set -o errexit -o nounset -o pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
# Git's Bash on Windows would take a label for a path, and rewrite it.
export MSYS_NO_PATHCONV=1

graph=digest_graph.json
trap 'rm -f "$graph"' EXIT
bazelisk aquery --config=linux --output=jsonproto \
  'deps(//packages/app:build + //packages/app:test + //packages/lib:declarations + //:archive + @npm//:hoisted + @npm//:packages/app/production + @npm//:production_inputs)' >"$graph"
repository="$(bazelisk mod dump_repo_mapping "" | node -p 'JSON.parse(fs.readFileSync(0, "utf8")).npm')"
node digest.js "$(bazelisk info output_base)" "$repository" "$graph" "$1"
