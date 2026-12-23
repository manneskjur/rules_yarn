#!/usr/bin/env bash
# The make a native build runs is the pinned GNU Make, and starts here.
#
# Usage: make_test.sh <path of make>
set -euo pipefail
version="$("$1" --version | head -1)"
[ "$version" = "GNU Make 4.3" ] || { echo >&2 "make is $version, not GNU Make 4.3"; exit 1; }
printf 'all:\n\t@echo built\n' >"$TEST_TMPDIR/Makefile"
[ "$("$1" -C "$TEST_TMPDIR" --no-print-directory)" = built ]
