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

output_base="$(bazelisk info output_base)"
# The Node.js MODULE.bazel pins, for this host; the path is relative to the
# directory Bazel runs actions in, whose external/ is the output base's.
node="$output_base/$(bazelisk cquery --output=files @nodejs_host//:node_bin)"

graphs=(digest_graph_cpu.json digest_graph_platform.json)
trap 'rm -f "${graphs[@]}"' EXIT
for graph in "${graphs[@]}"; do
  name="${graph#digest_graph_}"
  bazelisk aquery --config="linux-${name%.json}" --output=jsonproto \
    'deps(//packages/app:build + //packages/app:test + //packages/lib:declarations + //:archive + @npm//:packages/bundler/workspace + @npm//:hoisted + @npm//:packages/app/production + @npm//:production_inputs)' >"$graph"
done
repository="$(bazelisk mod dump_repo_mapping "" | "$node" -p 'JSON.parse(fs.readFileSync(0, "utf8")).npm')"
"$node" digest.js "$output_base" "$repository" "$1" "${graphs[@]}"
