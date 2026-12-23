#!/usr/bin/env bash
# PreToolUse guard: refuses to author a file that a generator owns.
# Reads the hook payload on stdin, prints a permission decision on stdout.
#
# Scope. The guard covers the tools that write a file directly. They carry the
# exact path, so the decision is a path comparison and nothing is inferred.
#
# A shell command is deliberately outside that scope. Deciding which files a
# command writes means parsing a shell, and the programs that are supposed to
# write these paths — `openspec archive` and `openwiki --update` — are shell
# commands themselves, so any rule over command text refuses legitimate runs
# and still misses a write behind a variable or `eval`. AGENTS.md states the
# rule; review enforces it where a hook cannot decide it.
set -uo pipefail

repository=$(cd "$(dirname "$0")/../.." && pwd -P)

# Refusing is this guard's only job, so it fails closed: when it cannot read
# the call it cannot clear the write either. `deny_without_jq` exists because
# that is the one refusal it has to phrase without jq.
deny_without_jq() {
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\n' "$1"
  exit 0
}

command -v jq >/dev/null 2>&1 ||
  deny_without_jq "tools/hooks/protect_generated.sh needs jq to decide whether this file is generated, and refuses rather than guess while it is missing."

# Resolving a path that need not exist takes GNU realpath's -m, which macOS's
# own /bin/realpath does not have. Homebrew's coreutils installs GNU's as
# grealpath, so each name is tried for what it does, not for being there.
resolver=
for candidate in realpath grealpath; do
  if "$candidate" -m --relative-to=/ -- /a/../b >/dev/null 2>&1; then
    resolver=$candidate
    break
  fi
done
[ -n "$resolver" ] ||
  deny_without_jq "tools/hooks/protect_generated.sh needs GNU realpath, as realpath or grealpath, to decide whether this file is generated, and refuses rather than guess without it. On macOS, install Homebrew's coreutils."

deny() {
  jq -nc --arg r "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $r
    }
  }'
  exit 0
}

payload=$(cat)
# Every tool this guard is matched against names its target in one of these.
path=$(jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' <<<"$payload" 2>/dev/null) ||
  deny_without_jq "tools/hooks/protect_generated.sh could not read the hook payload, and refuses rather than guess."

# A payload that parsed and names no file is not a write to a generated file.
[ -n "$path" ] || exit 0

# Names a repository-relative path that a generator owns, or nothing. Case is
# ignored, on every host: macOS's file system ignores it, so openwiki/INDEX.md
# is the generated index there, and nowhere is it a file anyone needs. The body
# is a subshell, so that no other match in this script ignores case.
reason_for() (
  shopt -s nocasematch
  case "$1" in
    .. | ../*) return ;;
    openspec/specs | openspec/specs/*)
      printf '%s' "\`openspec archive\` writes openspec/specs/. Edit the delta spec under the change's own specs/ directory instead."
      ;;
    # OpenWiki keeps its bookkeeping in dot-named entries and generates every
    # index page; the page bodies are what a run writes through these tools,
    # so they stay editable. Naming the shape rather than today's files means
    # a bookkeeping file OpenWiki adds later is covered without this list
    # being updated — and a page a run has not written yet is not blocked,
    # which a rule read out of .page-manifest.json would do.
    openwiki/.* | openwiki/*/.* | openwiki/index.md | openwiki/*/index.md)
      printf '%s' "OpenWiki owns this file. Regenerate it with \`openwiki --update\` instead of editing it."
      ;;
  esac
)

case "$path" in
  /*) ;;
  *) path=$repository/$path ;;
esac

refuse_if_generated() {
  local reason
  reason=$(reason_for "$1")
  [ -z "$reason" ] || deny "$reason ($1)"
}

unresolved() {
  deny "tools/hooks/protect_generated.sh could not resolve $path, and refuses rather than guess."
}

# Judge the path by what it names rather than how it is spelled, in both
# directions. Following symlinks catches a path that reaches a generated file
# from elsewhere; not following them catches a generated path that has been
# replaced by a symlink leading somewhere harmless. Either spelling landing on
# a generated file is enough to refuse.
relative=$("$resolver" -m --relative-to="$repository" -- "$path") || unresolved
refuse_if_generated "$relative"

# The spelling can reach the repository through a symlink above it, as every
# path under macOS's /var or /tmp does, so the repository is recognised among
# the path's ancestors as a directory, not by its name.
ancestor=$("$resolver" -ms -- "$path") || unresolved
relative=
while [ "$ancestor" != / ]; do
  relative=${ancestor##*/}${relative:+/$relative}
  ancestor=${ancestor%/*}
  ancestor=${ancestor:-/}
  if [ "$ancestor" -ef "$repository" ]; then
    refuse_if_generated "$relative"
  fi
done

exit 0
