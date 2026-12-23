## Decisions

**Try the program, not its name.** `command -v realpath` succeeds on macOS, so
presence says nothing. `-m --relative-to=/` on a path that does not exist is
the use the guard makes of it, and a program that accepts that serves.

**Refuse without one.** Resolving in Bash would copy symlink semantics the
guard relies on. It keeps its rule: when it cannot decide, it refuses.

**Identity for the spelled path.** The old second pass took
`realpath -ms --relative-to=<physical repository>`, which compares names. For
`/var/x/repo/openwiki/index.md` and the physical `/private/var/x/repo` the
result starts with `../` and reads as outside. Walking the spelled path's
ancestors with `-ef` finds the repository whatever it is called. Every ancestor
is examined, not only the nearest: a link to the repository standing in for
`openspec/specs` makes the nearest one the link, below which nothing is
generated.

**Case is ignored.** macOS's default file system finds `openwiki/index.md` as
`openwiki/INDEX.md`, so a comparison that respects case let that spelling
overwrite a generated file. Asking each file system whether it ignores case
would spare Linux the refusal of a name nobody uses; it is not worth asking.

## Known limits

A generated file replaced by a symlink is refused under its own path and under
any path through the repository's root, but not under a path through another
link to a directory inside the repository (`alias -> openwiki`, with
`openwiki/index.md` itself a link elsewhere). Writing there changes what the
link leads to, not a generated file. The repository tracks no symlinks.

Case is ignored as Bash's `nocasematch` ignores it. macOS's file system also
folds a few letters outside ASCII (`ſ` to `s`, the Kelvin sign to `k`), so a
path spelled with one is not recognised. No tool writes such a path unasked.
