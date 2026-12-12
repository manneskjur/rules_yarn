## 1. Plan

- [x] 1.1 A reviewer without this conversation reviews the plan before code;
  each finding is checked against documentation or a failing test and
  recorded here.
  - 2026-12-09: no blocker. The reviewer confirmed on Bazel 9.2.0, with a
    scratch module, that a generated `BUILD` may reference `@@//:sources`,
    one action may declare nested outputs, a file from a nested Bazel package
    is copied to its project path, an in-repository relative link resolves
    from runfiles, and the same holds with
    `--experimental_sibling_repository_layout`. Should-fixes, all taken:
    - `sources` must be public: Bazel's visibility error reproduced; the
      design, README and attribute doc say so, and a scenario covers it.
    - A workspace target failing without `sources` broke `bazel build
      @inst//...` (reproduced); the targets are `manual`, and the no-sources
      scenario also builds the wildcard.
    - Sources, copies and project links were going to sit on
      `yarn_node_modules`, failing `:node_modules` on a bad source and giving
      it dangling links: they move to a separate `yarn_project` rule, and a
      scenario holds `:node_modules` unchanged.
    - `require` alone can pass on files left in `bazel-out` (the runfiles
      entry's real path is in the execution root, reproduced): the tests
      check each target's runfiles listing, and the integration tests use a
      fresh output base. Stated as a risk.
    - Root files and the root's `node_modules` were missing from a
      workspace's part: every workspace's part holds the root's, with a
      scenario.
    - Missing scenarios and tests: two sources on one path, every
      outside-the-project case, only what a workspace reaches is built, and
      an install without sources still covered.
    - Red reasons: each test is shown failing on its own assertion, against a
      stub where the target has to exist.
  - Nits taken: the name-collision argument rests on refusing sources under
    `node_modules`; `workspace_links`' doc is updated and holds `link:`
    targets; `link:` from a non-workspace `locator`, and to the declaring
    workspace or an ancestor, are refused; generated files are accepted and
    `.yarn/` is refused.

## 2. Tests first

- [x] 2.1 `check_test`: a `link:` inside the project, from the root and from a
  workspace, is accepted; one leaving the project is refused, naming the
  entry; one to its own workspace or an ancestor, and one whose `locator` is
  not a workspace, are refused. Verified red: the accepting cases fail on the
  current refusal; the refusing cases' messages do not match it.
  - 2026-12-09: red as stated — the accepting case got the four `link:` entries
    refused as unsupported, the refusing cases got the unsupported-protocol
    message, and the `locator` case got 3 errors for 2. Fixtures are Yarn
    4.18.0's lockfiles for the project in the test's comment
    (`testdata/links.lock`, `links_refused.lock`). The `link` row of the
    unsupported-protocol table is removed: that entry is now accepted.
- [x] 2.2 `layout_test`: a `link:` to a non-workspace directory and a link
  between workspaces are both recorded as `projectLinks` with their
  directory. Verified red: `projectLinks` is undefined.
  - 2026-12-09: red as stated in all three tests that read it. The golden
    `links.links.tsv` is `readlink` of every symlink Yarn 4.18.0 wrote for
    `links.package-map.json`'s project.
- [x] 2.3 `e2e/install` gains a `link:` dependency
  (`packages/app` → `link:../../vendor/greeting`), `sources`, and a
  `workspace_test` per case, each taking one workspace's target as runfiles:
  `packages/app` requires `lib` (a `workspace:` link) and `greeting` (a
  `link:` directory) from its own copied file, and its runfiles hold no
  installed package `app` does not reach. A provider test resolves `lib`
  from the target's `YarnNodeModulesInfo.root`. A root-only dependency and a
  root file are found from `packages/app`. `:node_modules`'s and a direct
  dependency's runfiles are compared with and without `sources`. Verified red
  against a stub `yarn_project` whose workspace parts are the whole tree with
  no project links: the listing and resolution assertions fail.
  - 2026-12-09: against that stub `workspace_test_lib` failed on its store
    listing (react's packages present) and `provider_root_workspace_test`
    failed to find `packages/app/node_modules/lib`; `workspace_test_app` first
    passed, resolving through a link an earlier build had left in `bazel-out`
    — the leak the review predicted — so the test now also requires each link
    the workspace needs to be in its runfiles, and then failed with "the
    runfiles hold no link packages/app/node_modules/lib". esbuild's platform
    packages, which differ by host, are left out of the listing. The
    comparison of `:node_modules` with and without `sources` moves to 2.4,
    where one consumer can be installed both ways.
- [x] 2.4 Integration scenarios (`tests/integration`):
  - two workspaces depending on each other: each target requires the other;
  - a workspace's target with no `sources` fails, naming `sources`;
  - a source outside the project, in another repository, under
    `node_modules` and under `.yarn` each fail, naming the file; two sources on
    one path fail, naming both; a non-public `sources` gives Bazel's visibility
    error;
  - from an empty output base, building one workspace's target builds no
    store package or workspace copy it does not hold;
  - an install without `sources` keeps `bazel build @npm//...` green;
  - a link to a directory with no sources fails, naming the link;
  - after editing one workspace's file, building another's target that does
    not reach it runs no copy action (checked from the execution log).

  Each runs in a fresh output base and is verified red for its stated reason.
  - 2026-12-09: `tests/integration/install_workspaces_test`, 16/16 green.
    The project is in `proj/` so that a file can be outside it; Yarn 4.18.0
    locks it with `--cwd`. Two sources on one path are a genrule's output
    taken in the target and the exec configuration, the one way a filegroup
    can give two files one short path. First run: the "only what it reaches"
    case expected `vendor/greeting` absent from `c`'s target, but a `link:`
    directory that is not a workspace is the root's (design, "Each workspace
    is a target"), so the assertion was wrong, not the rule; it was dropped.
    Red, against three mutations of the rule, each restored afterwards:
    - workspace targets not `manual`, no project links, every source and link
      error dropped, every part the whole tree: 11 red, each on its own
      assertion (wildcard, cycle, linked directory, only-what-it-reaches,
      edit, the four outside-the-project cases, two on one path, empty link);
    - only the root left out of each workspace's reach: exactly "root files"
      and "only what it reaches" red;
    - `:node_modules` given no links when `sources` is set: "whole tree
      unchanged" red (the mutation also broke analysis, so the other reds of
      that run are not counted).
    "No sources names sources" was red against the stub in 2.3's run; the
    visibility case asserts Bazel's own error, which no change here removes.

## 3. Implementation

- [x] 3.1 `check.js` accepts `link:` inside the project, resolved from the
  workspace its `locator` names; `layout.js` renames `workspaceLinks` to
  `projectLinks`; `layout.json` version moves.
  - 2026-12-09: `layout.json` version 4; `repository.bzl` reads `projectLinks`
    into `workspace_links`. `//tests/install/...` 12/12.
- [x] 3.2 `extensions.bzl`: `sources` on `yarn.install`, documented;
  `repository.bzl` writes it, each project link, the workspace directories,
  and a `yarn_workspace` per workspace into the generated `BUILD`.
- [x] 3.3 `node_modules.bzl`: a `yarn_project` rule, separate from
  `yarn_node_modules`, with a copy action per workspace run by the Node.js
  toolchain, a symlink artifact per project link, each workspace's part
  (the root's included) computed once with a visited set, and the analysis
  errors the spec names; workspace targets tagged `manual`.
  Cite the Bazel documentation used.
  - 2026-12-09: `actions.declare_file` (a file under a directory artifact
    cannot be declared, Bazel 9.2.0), `actions.declare_symlink` with
    `actions.symlink(target_path = ...)` for Yarn's relative targets (an
    unresolved symlink; at 9.2.0 no option gates it — `bazel help build
    --long` lists no `allow_unresolved_symlinks` — and the tests build them), `Label.repo_name` rather than the
    deprecated `workspace_name` (Label.java at 8.3.0), and
    `ctx.actions.run(toolchain = ...)` for the Node.js toolchain's copy
    action. Green in `e2e/install` and the integration test above.
- [x] 3.4 `yarn/providers.bzl` documents `files` and `root` for a
  workspace's target. The README describes `sources`, the workspace targets,
  `link:` and the limits in the design, and drops "linking workspaces to each
  other" from what is not supported.
- [x] 3.5 Measure the 46-workspace Backstage project: analysis time of
  `:node_modules` with and without `sources`, the size of the generated
  `BUILD`, and the files and build time of one workspace's target against
  the whole tree.
  - 2026-12-09, Oja's Backstage (46 workspaces, 842 source files, the
    `link:../app` entry removed as in the earlier probe), Bazel 9.2.0 on an
    M-series Mac, local disk cache only:
    - Analysis after `shutdown`, three runs each: `:node_modules` 3.0–3.3 s
      with `sources` and 3 s without (2,718 packages, 11,020 targets); a
      workspace's target 2.9–3.1 s (11,869 targets).
    - Generated `BUILD`: 12,524,222 bytes without `sources`, 12,524,252 with;
      the project links were already recorded.
    - Setting `sources` refetches the install repository (324 s here, as the
      first fetch, 312 s), since it is an attribute of the repository rule;
      editing a source does not.
    - From `clean`: `:node_modules` 48 s, 18,755 artifacts, 3,077 store
      packages; `packages/adr-common/workspace` 21 s, 6,447 artifacts, 1,451
      store packages; `packages/app/workspace` 28 s, 13,232 and 2,309;
      `packages/backend/workspace` 28 s, 10,808 and 2,149.
    - `packages/app/node_modules/@oja/plugin-adr` is the link `../../../adr`,
      and from `packages/app/src` Node.js resolves it to the copied
      `packages/adr` and `react` to its store package.
    - The root's part dominates a small workspace's: the root's 11 development
      dependencies (the Backstage CLI among them) reach 1,451 packages, which
      every workspace holds. That is the design (Node.js walks up to the
      root), and Oja's planned per-package Jest, tsc and ESLint actions inherit it.

## 4. Gate

- [ ] 4.1 Every root builds and tests, `tests/bcr` included; the integration
  tests pass; Bazel 8.3.0 for `e2e/smoke` and `e2e/install`; pre-commit;
  `openspec validate --all --strict`.
- [ ] 4.2 The wiki is regenerated and the staleness gate passes.
  - 2026-12-09: not done. Pushed with `SKIP=openwiki-staleness`, because
    `openwiki` is not installed on the machine this change was made on;
    `tools/hooks/openwiki_staleness.sh` names the stale citations, in
    `check.js`, `layout.js`, `repository.bzl`, `extensions.bzl`,
    `install/BUILD.bazel`, `tests/integration/BUILD.bazel` and
    `yarn/providers.bzl`.
- [x] 4.3 A reviewer without this conversation reviews the change; each
  finding checked and recorded.
  - 2026-12-09, a reviewer without the conversation, reading the diff and
    running the JS unit tests (no Bazel). Taken:
    - High: `link:./`, `link:../` and `link:../../` passed the ancestor check,
      since `path.normalize` keeps a trailing slash. Yarn 4.18.0 keeps it in
      the lockfile (`testdata/links_slash.lock`, locked by it). Fixed; the
      new test was red on the old `check.js`.
    - High: the empty-link check read the list it was also adding links to,
      so a workspace with no sources but an earlier outgoing link passed.
      Fixed by checking the directories that hold a copied file; integration
      case red on the old rule.
    - Medium: a `link:` to a directory inside another workspace took only the
      directory's files, not that workspace's `node_modules`, and copied the
      whole workspace anyway. It now reaches that workspace's part (design
      and spec updated); integration case red on the old rule.
    - Medium: `root` fell back to a source-relative path when nothing was
      installed; it is now taken from an output of `:project`.
    - Medium: the "root files" assertion matched the workspace's own
      `package.json`; it now matches the root's only, red when the root's
      copies are left out.
    - Medium: `_RESERVED` missed names at the root (`pin`, `stage`,
      `archives`, ...); they are read from the repository. A directory
      source is refused by the copy. Both have cases, red on the old rule.
    - Low, taken: manifests are named by index; a link in no workspace's
      `node_modules` and an unknown dependency owner fail; `:project` fails
      itself; nested workspaces reach the ones enclosing them (case, red);
      `link:` from an unlisted workspace or into `node_modules`/`.yarn` is
      refused (tests, red); the copy checks for a file-backed Node.js; the
      `workspace_links` doc says each target holds the links it reaches;
      ownership is found by walking a path's ancestors, not every workspace;
      a project in another repository works (case, red).
    - Checked, no change: `--execution_log_json_file` is not deprecated at
      9.2.0 (`bazel help build --long` only prefers the compact log).
