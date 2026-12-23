"""Providers of rules_yarn.

`YarnNodeModulesInfo` is the contract between an install and the rules that
use it: what `yarn.install` laid out, as Bazel artifacts, and what it was laid
out for. `YarnProductionInfo` is a workspace's production closure, which an
image places at Yarn's paths.
"""

YarnNodeModulesInfo = provider(
    doc = "A Yarn project's installed dependencies, laid out as Bazel artifacts by `yarn.install`.",
    fields = {
        "layout_version": "Version of this layout contract. This is version 1.",
        "files": "depset of every artifact the target holds: one directory per installed package, and one symlink per link and per `.bin` entry. For `:node_modules` that is the whole installed tree; for a direct dependency's or a scope's target, only the part it reaches. For a workspace's target, also the project's files that part holds, copied from `sources`, and one symlink per link into the project.",
        "root": "Execution path of the `node_modules` directory in which a package the target holds is found by name, under the output directory where its artifacts are: the root's for `:node_modules`, and for a direct dependency's or a scope's target, the one its link or scope is in — a workspace's for a workspace's dependency — and for a workspace's target, that workspace's own `node_modules`, whose parent is the workspace's copied directory. `None` when nothing is installed.",
        "workspace_links": "dict from the path of each link Yarn writes into the project to the project directory it points at: another workspace, or a `link:` directory. `:node_modules` and the targets per direct dependency hold none of these links; when `yarn.install` is given `sources`, each workspace's target holds the ones it reaches.",
        "architectures": "dict with the `os`, `cpu` and `libc` lists the packages were installed for, `current` already replaced by the host's values.",
        "yarn_version": "The Yarn version that laid the tree out.",
        "node_version": "The Node.js version that ran it, as `process.version` reports it.",
    },
)

YarnProductionInfo = provider(
    doc = "A workspace's production closure: the packages and links `yarn workspaces focus <workspace> --production` writes with Yarn's node-modules linker, as the install's own artifacts. Nothing is laid out; the paths are for the consumer to place them at.",
    fields = {
        "packages": "list of structs, one per location Yarn installs a package at, sorted by path: `path` (under the project root, `node_modules/…`), `label` (the package's target, `:store/<name>@<version>-<hash>`, shared by every location of one locator), `name`, `version`, `locator` (Yarn's, with its virtual part if it has one), `files` (the install's directory artifact of the package) and `executables` (the files, relative to `path`, whose owner execute bit Yarn's tree has set there, under umask 022).",
        "links": "dict from each link Yarn writes, by its path under the project root, to its relative target exactly as Yarn wrote it: links to workspaces and `link:` directories, and `.bin` entries.",
        "directories": "list of the project directories the links point at that the target does not carry: workspaces in the closure and `link:` directories, whose files the consumer places.",
        "architectures": "dict with the `os`, `cpu` and `libc` lists the packages were installed for, as `YarnNodeModulesInfo` has it.",
        "yarn_version": "The Yarn version that laid the tree out.",
        "node_version": "The Node.js version that ran it, as `process.version` reports it.",
    },
)
