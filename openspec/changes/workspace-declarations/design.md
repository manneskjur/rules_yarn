## Context

A package-script run builds a project root in scratch space from the install's
artifacts (`yarn/private/run/driver.js`, `buildProject`). TypeScript needs the
same tree to resolve as Node.js does, less Yarn: `tsc` is a Node.js program.

## Decisions

### `tsc` itself, not a package script and not the compiler's API

A script would need a configuration file of the consumer's for each workspace,
and could not be told where to emit. The API is not the same across
TypeScript's major versions; the command line and tsconfig are. The binary is
the one `package.json` of the `typescript` package names, from the workspace's
own `node_modules` or else the root's, which is to say that one of them declares
it.

### A generated tsconfig that extends the consumer's

`compilerOptions` are the consumer's, but for what is checked and emitted,
where, and state: `skipLibCheck` off (below); `declaration`,
`emitDeclarationOnly`, `noEmitOnError`, `outDir`, `rootDir`; `incremental`, `composite` and `declarationMap` off; and `null` for
`tsBuildInfoFile`, `declarationDir`, `mapRoot`, `outFile` and, without
JavaScript, `sourceRoot`, which removes the option. `files` names each TypeScript file and `include` each
JavaScript one, which TypeScript passes over without `allowJs`; `exclude` and
`references` are empty. So what is compiled is what Bazel was told, not what a
glob finds. The file is in the workspace's directory, where `typeRoots` and
automatic `types` are looked for.

`paths` is the one option read before TypeScript does. An entry that names a
dependency's `.ts` names a file that is not here while its `.d.ts` is, on which
TypeScript 5.4 to 6.0 stops with an internal error. The driver follows
`extends` to the `paths` in force and names the declaration instead; without
such an entry it changes nothing.

### Emitted apart, then given their places

TypeScript writes to a directory of the driver's in the workspace, so that no
output lands on an input, whatever `out_dir` is. What each source may give
follows from its extension, so an output is known by its source, and a test's
is left behind by not being asked for.

A declaration keeps an import's path as the source wrote it, which is right
beside the source and may not be under `out_dir`; a `/// <reference path>` is
relative to where TypeScript wrote. A name that Node.js or the published
`package.json` explains (a package, an `imports` alias, the workspace's own
name) leads a dependent to the same place, and stays as it is. One that an
option of the tsconfig explains (`paths`, `baseUrl`) does not, since a dependent
has options of its own, and nor does a relative path that led somewhere by
`rootDirs` or `moduleSuffixes`. The driver names each such file by its place in
the directory given. It refuses a file that is not in that directory, whatever
its name: a dependent would have `any` for it, silently under `skipLibCheck`. It
tells strings and comments from code by their tokens, since the compiler's API,
which parses, differs between major versions. A script's source map is relative
to its place too.

Which file an import leads to, and whether an option led there, is what
TypeScript says: every compilation runs with `--traceResolution`, and the driver
reads that account. Deciding it in the driver meant repeating the rules of every
module mode, and three reviews each found cases it had wrong. The account costs
no measurable time (1,500 sources with 18,000 imports: 2.6 to 2.7 s without it,
2.2 to 3.2 s with it). A name TypeScript wrote itself, for a type it inferred,
is not in the account; the driver finds that one in `paths`, `baseUrl` and
`imports`. `customConditions` is such an option too: a dependent without the
condition is led elsewhere. A relative path without its extension, or to a
directory's index, is written out, since not every module mode adds them.

### A dependent checks the declarations it is given

Under `skipLibCheck`, which most projects set, TypeScript gives a declaration
that names what is not there the type `any`, and says nothing. That is how a
fault of the driver, a change in the wording of TypeScript's account, a global
nobody named, or two workspaces whose configurations disagree would show: not at
all. So every compilation runs with `skipLibCheck` off. Where the tsconfig has
it on, the driver drops the errors in declarations that are not the workspaces'
own: those of npm packages, `globals`, `data` and `test_srcs`. An error in the
workspace's own declarations, or in a dependency's, fails the build.

Three things need more than that. A syntax error is one `skipLibCheck` does not
skip, wherever it is, and TypeScript numbers it among others it does; so when
what was dropped may be one, TypeScript is run again with `skipLibCheck` on to
say. An import of a package that has no types is an error only under
`noImplicitAny`; a dependent without it, whose account shows a dependency's
declarations led to JavaScript, is run again with it. Neither run happens in a
project that is `strict` and whose packages parse. And an import for its effects
that leads nowhere (TS2882, from TypeScript 6 on) gives no type, so it is
dropped in any declaration.

`preserveSymlinks` is off, since the install is links: with it a package's own
dependencies are not found, and a workspace's declarations are taken for a
package's.

This is one check in the place of two that were considered: failing when the
account shows an import from a dependency's declarations unresolved, and
checking each workspace's declarations alone after emitting them. The first
cannot tell an import that a `declare module` answers from one that nothing
does, and sees no missing global. The second sees every file of the workspace at
once, an ambient one that no dependent loads among them, and the workspace's own
`lib` and `types`, not the dependent's. The dependent's own program is the exact
one, and needs no second compilation. What it costs is the check of library
declarations: with 1,300 files of them (Material UI, RxJS, Zod, Node.js), 2 s on
TypeScript 5.9.3 and 6.0.3, 0.2 s on 7.1.2.

What is not checked is a workspace no other depends on: nothing sees its
declarations.

### Tested with each TypeScript, not one

The driver rests on what `tsc` prints and on its module modes, which its versions
do not share. `//tests/declarations:compile_<version>_test` runs the driver with
the published 4.9.5, 5.6.3, 5.9.3, 6.0.3 and 7.1.2, npm's latest, each workspace
mode against each dependent's, and asks that a wrong use of each name fails
as such, with no other error. One case rewords each line the driver reads, and
asks that the build fails.

TypeScript writes nothing for a hand-written declaration, or for JSON in a
program of declarations. Each is given once, where a declaration of its
directory is. Entries of the published `package.json` are moved the same way,
so nothing has to be at two places.

### The workspace's own `package.json` names sources

An `exports` or `imports` entry that names `./dist/own.js` names a file that is
not there. TypeScript maps such a path back to its source only when its
`outDir` and `rootDir` say so, and then not in every version or mode. In its
own compilation a workspace's `package.json` names the sources instead, so that
a dependency's declaration, an alias and the workspace's own name reach one
file, whose types are one thing.

### A dependency is its declarations and a projected `package.json`

At the dependency's directory are its declarations, each at its source's path,
and a `package.json` with only the fields TypeScript resolves by and the names
of its dependencies, each entry that names a source naming its declaration.
Yarn's links and each workspace's own `node_modules` are as in a run, so a
dependency's declaration that imports its own dependency resolves it there.

The projection is an action of its own, so an edit to `scripts` or `version`
ends there. Dependencies are transitive in the provider, since a declaration
names other workspaces' types; an import still resolves only through a link
Yarn wrote for the importer, so a workspace reached only through another cannot
be imported. One that resolves all the same, since the importer or the root has
a link to a workspace that a dependency brings, is refused where TypeScript's
account says an import, or a `types` reference, led to a workspace that `deps`
leaves out.

A `package.json` that a source imports is listed, and is then whole.

### Tests

`test_srcs` are in the same program, and what is emitted for them is left
behind. A test edit compiles its workspace again and gives the same directory,
at which Bazel stops. When a test imports a workspace that itself depends on
this one, `deps` would be a cycle; a second target of the same workspace takes
the tests, and that dependency's transitive entry for this workspace is dropped
in favour of the sources present, which this workspace's `package.json` names.
Both targets have one `root_dir` and `out_dir`: the second takes them from the
first, or is refused if it gives others.

A program that emits takes no source outside its `rootDir`, so when a test is
outside `root_dir` the program's is the workspace, and the driver itself refuses
a source given from outside. Such a program also holds every source to what a
declaration can describe, which a test need not be. TypeScript does not say
which errors are of that kind, so when there are errors and all are in tests, a
second program, which emits nothing, says what is wrong with them. Only that
costs a second compilation.

### One action for every configuration

Both actions take each file as an argument of its own and declare
`supports-path-mapping`, so that under `--experimental_output_paths=strip` a
compilation has one key in every configuration. The flag is Bazel's experiment;
nothing here needs it.

### `root_dir` and `out_dir`

A `package.json` that names `dist/index.d.ts` needs the declarations there, so
the directory given mirrors the workspace: `root_dir = "src"`, `out_dir =
"dist"`. Reading these from the tsconfig would need TypeScript at analysis.

### Same bytes everywhere

No output holds a scratch path or the store's real path: the driver refuses one
that does, rather than give an output that differs by machine. Resolution walks
up from the scratch directory into the host, so a `node_modules` there is
refused.

## Risks

- A global that a hand-written declaration of one workspace declares is not
  seen by another, as with a published package. Before, one project-wide
  tsconfig may have put it in every program. A dependent whose dependency's
  declarations use it fails, naming it, until it names the file in `globals`. Adding every dependency's would fail projects whose workspaces
  each carry a copy of one ambient module.
- Workspaces that import each other's sources in a cycle cannot each have a
  target: Bazel refuses the cycle.
