## 1. Declarations

- [x] 1.1 `//tests/integration:declarations_test`, a case for each scenario,
  with TypeScript 5.6.3 from npm, run first without the rule.
- [x] 1.2 The rule, its programs and the provider; the same cases pass.
- [x] 1.3 `//tests/declarations/...`: the `package.json` projection, and what a
  real compilation cannot be made to do.
- [x] 1.4 `e2e/install`: two workspaces, on Bazel 8.3.0 and 9.2.0.
- [x] 1.5 README and the extracted documentation; `//tests/docs:docs_test`.
- [x] 1.6 Independent review; findings checked against a failing test.
  - 2026-12-23, first pass, with TypeScript 4.9.5 to 7.1.2: 14 findings, each
    reproduced and then fixed. Four gave a dependent wrong types or `any`: a
    `/// <reference path>` into scratch space, declarations under `out_dir`
    missing for a second target, JSON named through an alias, and a source's
    declaration dropped for a test asset of its name. Others stopped ordinary
    projects: `paths` naming a source, `sourceRoot`, tests outside `root_dir`,
    `imports` through `out_dir`, an imported `package.json`.
  - 2026-12-23, second pass: 10 findings, each reproduced and then fixed:
    relative imports and source maps wrong under `out_dir`, imports of files a
    dependent does not get, an undeclared workspace reached through the root's
    link, and entries of `package.json` that name outputs. Outputs are now
    written apart and given their places, in the design's place of emitting
    them where they belong.
  - 2026-12-23, third pass, of the restructured driver: nine findings, each
    reproduced. Wrong types passed for a `paths` alias in a declaration and for
    a stale build output among `srcs`; an entry naming only `./dist/x.d.ts` did
    not lead to its source, which the integration test hid behind `paths`; and
    stylesheets, a test that declarations cannot describe, a workspace inside
    another and an imported `package.json` were refused. All fixed, with cases
    in `declarations_test.js` and `declarations_test.sh`.
  - 2026-12-23, fourth pass, of those fixes: the nine hold; seven more cases of
    finding what an import leads to were wrong, each reproduced: an undeclared
    workspace imported by its directory or through `imports`, and aliases to a
    directory with a `package.json`, to JavaScript, to the workspace's own name
    under `paths: {"*": …}`, to a dependency's file and to the root index. The
    driver no longer decides that; it reads TypeScript's account.
  - 2026-12-23, fifth pass, of that: the seven hold; ten findings, each
    reproduced and fixed. The driver rewrote names that a dependent resolves
    itself, `imports` aliases among them, and left some that it does not: a
    `paths` pattern under a package's own name, `baseUrl`, `rootDirs` and
    `moduleSuffixes`. It now rewrites what an option of the tsconfig explains,
    and nothing else. `types` references are held to `deps` too.
  - 2026-12-23, sixth pass, of that: the ten hold; five findings, each reproduced
    and fixed. An alias two files of one directory import was rewritten in the
    first alone, since TypeScript accounts for it once; a name TypeScript wrote
    through `paths` under a linked package's name, an alias `customConditions`
    explains and a path by the workspace's own name were kept; and a name with
    two files by the workspace's own `exports` was refused. Beside them, a
    `paths` entry that repeats a dependency's own name for a file is now kept,
    as a target of that dependency has no other name for it.
  - 2026-12-23, seventh pass, of that: the five hold; three findings, each
    reproduced and fixed. The walk that points a dependency's declarations at
    the workspace's sources went through links between workspaces, which never
    ended when they link each other, and gave a path without `./`; and a name
    was kept as the dependency's own where its `exports` adds no extension.
  - 2026-12-23, eighth pass, of that: the three hold; one finding, reproduced and
    fixed. A dependency's own name was kept when only one condition of its
    `exports` led to the file, which not every dependent has.
- [x] 1.7 Wiki regenerated; `tools/hooks/openwiki_staleness.sh` passes.

## 2. Declarations that do not hold for a dependent

- [x] 2.1 `//tests/declarations:compile_<version>_test`: the driver with the
  published TypeScript 4.9.5, 5.6.3, 5.9.3, 6.0.3 and 7.1.2, in each module mode.
  - 2026-12-23, seen to fail first, on 5.6.3 and 7.1.2: a `bundler` or `node10`
    workspace's extensionless paths, a missing global and a missing `lib` type
    were `any` to a dependent, a reworded account of imports shipped an alias
    with a zero status, and tests outside `root_dir` compiled twice.
- [x] 2.2 Declarations checked in each dependent's own compilation; paths
  written with their extension; one program for sources and tests.
- [x] 2.3 Each step of the driver that the stand-in `tsc` alone had covered
  removed in turn, on 5.6.3 and 7.1.2. `paths` naming a source, entry points
  naming outputs, a dependency's declarations naming them, names TypeScript
  writes and one alias in two files each fail a case without it. Taking a name
  from another source's import failed none, with the shapes it was written for,
  and is removed.
- [x] 2.4 Only a `typescript` that the workspace or the root declares.
- [x] 2.5 `yarn_run` and `yarn_declarations` take their paths as arguments and
  support path mapping; a case in `run_scripts_test` and `declarations_test`
  builds in a second configuration from the cache.
- [x] 2.6 Independent review; findings checked against a failing test.
  - 2026-12-23, a ninth: twelve findings. Fixed, each with a case that failed on real compilers first: syntax errors dropped with `skipLibCheck`'s; options missed in a configuration a package gives; files only tests reach refused outside `root_dir`; TS2882 in a dependency's declarations; `any` from an untyped package to a dependent that is not strict; `preserveSymlinks`. Cases added for what `data` and `test_srcs` declarations are forgiven; a check that another made idle deleted; README and design.md corrected.
  - The same day, a tenth and eleventh on those fixes: a configuration that a package extends from another package; a source that imports a test outside `root_dir`, by an import or a reference; and the condition of an `exports` that `extends` goes by. Fixed, with cases. A dependent of declarations that name an untyped package needs a `declare module` even where neither is strict; the README says so.
- [x] 2.7 Wiki regenerated; `tools/hooks/openwiki_staleness.sh` passes.
