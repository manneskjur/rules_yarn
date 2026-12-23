## ADDED Requirements

### Requirement: Workspace declarations

The ruleset SHALL type-check a workspace with the TypeScript that workspace resolves and a tsconfig the consumer names, and give the declarations of its sources as one directory, seeing each workspace it depends on only through that workspace's declarations, resolved by package name

#### Scenario: A chain of workspaces
- **WHEN** a workspace imports another by name, by an `exports` subpath, condition and pattern, whose `package.json` entries name TypeScript sources, and a third imports the first and a type of the second through it
- **THEN** each compiles from the others' declarations

#### Scenario: What is given
- **WHEN** a workspace has sources, tests, a hand-written declaration and a JSON module, under a tsconfig that turns on `composite`, `incremental`, `declarationMap` and `noEmit` and excludes the tests
- **THEN** the directory holds each source's declaration, the hand-written one and the JSON module, and nothing of the tests, no map and no build state

#### Scenario: Declarations where package.json names them
- **WHEN** a workspace's `package.json` names `dist/index.d.ts` and its target says that `src` stands at `dist`
- **THEN** a dependent resolves it

#### Scenario: Everything a declaration names
- **WHEN** a declaration names a file by a `/// <reference path>`, by an alias of `imports` or of the tsconfig's `paths`, or its `package.json` exports a JSON file, and a dependent skips checking declarations
- **THEN** each has its type for the dependent, whose wrong use of it fails; and a reference to, or an import of, a file the dependent would not get fails the workspace's own build

#### Scenario: A declaration that does not hold for its dependent
- **WHEN** a dependency's declarations name a module, a global or a library type that is not there for the dependent, whose tsconfig sets `skipLibCheck`
- **THEN** the dependent's build fails, naming the declaration, and does not take the type for `any`; an error in an npm package's declarations does not fail it

#### Scenario: What skipLibCheck does not cover
- **WHEN** a declaration of an npm package has a syntax error, or a dependency's names a type from a package that has none and the dependent sets `strict: false`
- **THEN** the build fails, naming the declaration

#### Scenario: Options from a package
- **WHEN** a tsconfig extends one that a package gives by the `tsconfig` field or the `exports` of its package.json
- **THEN** its options hold as if the file were named by its path

#### Scenario: Workspaces of different module modes
- **WHEN** a workspace compiled under one of TypeScript's module modes, whose sources name files as it allows, is imported by one compiled under another, with any TypeScript from 4.9.5 to 7.1.2
- **THEN** each export has its type there

#### Scenario: A source named by its path
- **WHEN** the tsconfig's `paths` names a dependency's source
- **THEN** the dependency's declaration is found

#### Scenario: Its own package.json
- **WHEN** a source imports the workspace's `package.json` and `srcs` holds it
- **THEN** every field has its type

#### Scenario: JavaScript apart
- **WHEN** a target asks for JavaScript
- **THEN** it is in a directory of its own, in the `javascript` output group

#### Scenario: Edits that change no declaration
- **WHEN** a function's body, a test, or a `package.json`'s `scripts` or `version` is edited
- **THEN** no dependent compiles again, and for `package.json` the workspace does not either

#### Scenario: Edits that do
- **WHEN** an exported type changes, or an export a dependent uses is removed
- **THEN** the dependents compile again, and fail in the second case, naming their own file by its path in the project

#### Scenario: Test sources checked
- **WHEN** a test source has a type error
- **THEN** the build fails, naming it

#### Scenario: A test that no declaration can describe
- **WHEN** a test source exports what TypeScript can emit no declaration for
- **THEN** the target builds

#### Scenario: Tests cost nothing more
- **WHEN** a workspace has tests, inside `root_dir` or outside
- **THEN** they are checked by the compilation that emits its declarations

#### Scenario: What only tests reach
- **WHEN** a test outside `root_dir` imports a file of `data` that is outside it too
- **THEN** the build succeeds; and it fails when a source imports that file, naming it, whatever the tests

#### Scenario: Another configuration
- **WHEN** the same target is built in another compilation mode under `--experimental_output_paths=strip`
- **THEN** every compilation is taken from the cache

#### Scenario: Tests that import a dependent
- **WHEN** a workspace's tests import a workspace that imports it, and a second target of the workspace takes the tests
- **THEN** both compile, also where the declarations are not beside the sources and the tests are outside `root_dir`, and a wrong use of the dependent fails

#### Scenario: Same bytes elsewhere
- **WHEN** the same target is built under another output base and compilation mode
- **THEN** every file is the same, and a declaration that would hold a path of the machine fails the build

#### Scenario: Undeclared import
- **WHEN** a workspace imports another its `deps` leave out, reached by no dependency or by one
- **THEN** the build fails, naming the import, also where a link of the root's leads to that workspace

#### Scenario: Places
- **WHEN** a declaration under `out_dir` names, by a relative import, a file that is not under `root_dir`
- **THEN** the declaration names the file where the directory given has it

#### Scenario: Refused
- **WHEN** a source is outside the workspace, a file is both source and test, two dependencies give one workspace's declarations, two targets of one workspace put its declarations at different places, two files of `srcs` give one module's declaration or one place, as a build's output among them does, neither the workspace nor the root declares TypeScript, a source that is no test is outside `root_dir`, or the host has a `node_modules` above the compilation
- **THEN** the build fails, naming which

### Requirement: One action for every configuration

An action that runs a package script or compiles declarations SHALL differ from one configuration to another in nothing but the output directory its paths name, and SHALL let Bazel take that out of them

#### Scenario: A script in two configurations
- **WHEN** a script's action, with inputs placed from other actions, is built and then built again with `-c opt`, both under `--experimental_output_paths=strip` with a disk cache
- **THEN** the second comes from the cache, its files and directories whole

#### Scenario: One file from two configurations
- **WHEN** a script takes one target built in two configurations, under the same flag
- **THEN** it finds each at its own place
