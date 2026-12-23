## Why

`tools/hooks/protect_generated.sh` runs before every Write and Edit an agent
makes here. It resolves the target with `realpath -m`, an option of GNU
coreutils that macOS's own `/bin/realpath` does not have. On a Mac whose PATH
finds `/bin/realpath` first the resolution fails, and the guard, failing
closed, refuses every edit in the repository and outside it.

With that repaired, the guard's own test showed a second defect that the first
had hidden: a repository reached through a symlink above it, as every path
under macOS's `/var` is, let a symlink standing in for a generated file
through.

## What Changes

- The guard uses whichever of `realpath` and `grealpath` accepts `-m`, tried
  by running it. With neither it still refuses, and says what to install.
- The path as spelled is compared with the repository by directory identity at
  each ancestor, not by a relative path between two spellings.
- Generated paths are recognised in any case, since macOS's file system finds
  them in any case.
- The guard's test covers a `realpath` without `-m`, with and without
  `grealpath`, and reaches its throwaway repository through a symlink, so both
  defects show on every host.

## Impact

`tools/hooks/protect_generated.sh`, its test, and the wiki pages citing them.
Nothing shipped to consumers changes. The checks need GNU `realpath` on macOS,
from Homebrew's `coreutils`; the guard does not fall back to an approximation.
