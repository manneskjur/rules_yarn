"""Providers of rules_yarn.

`YarnNodeModulesInfo` is the contract between an install and the rules that
use it: what `yarn.install` laid out, as Bazel artifacts, and what it was laid
out for. `YarnProductionInfo` is a workspace's production closure, which an
image places at Yarn's paths. `YarnHoistedInfo` is the whole project's
hoisted tree, one directory artifact an action takes in place of an install
of its own.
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

YarnHoistedInfo = provider(
    doc = "The whole project's hoisted tree: what `yarn install` writes with Yarn's node-modules linker, dev dependencies included, as one directory artifact of the install's own package files. Its directory stands for the project root: it holds the root's `node_modules` and each workspace's `<workspace>/node_modules` that Yarn writes, and nothing of the project's own files.",
    fields = {
        "tree": "The directory artifact (`File`, not a depset), so that an action takes the whole tree as one input. Each package location holds the install's files of its package (the built ones for a package named in `build`), and each link Yarn wrote that leads to a package location in the tree (`.bin` entries, links between locations) is a symlink with Yarn's relative target. Every file and directory is 0755, whatever Yarn's modes: Bazel digests a tree by its files' contents and execute bits, and uploads a locally produced output as executable while a remote executor reports the modes it finds, so a uniform execute bit is what makes the tree's digest the same wherever the assembly runs. Yarn's modes are in `executables`.",
        "links": "dict from each link Yarn wrote that leads into a workspace or a `link:` directory, by its path under the project root, to its relative target exactly as Yarn wrote it. These are not in `tree`: the consumer creates them where it stages the project.",
        "directories": "list of the project directories `links` lead into: workspaces and `link:` directories, whose files the consumer places.",
        "built": "list of the package locations, by path under the project root, that hold a package named in `build`: they are in `tree`, built; listed so a consumer can assert them.",
        "executables": "list of the files, by path under the project root, whose owner execute bit Yarn's tree has set, under umask 022: data, for a consumer that applies Yarn's modes itself, since every file of `tree` is 0755. It covers Yarn's tree only, not files a native build adds to a package named in `build`.",
        "listing": "A file listing `tree`, one entry per line in byte order of path: `d <path>`, `f <x or -> <sha256> <path>`, `l <path> -> <target>`. It is written from a walk of the assembled tree on disk, each file's owner execute bit as found, not from what the assembly was given, so two trees with the same listing hold the same paths, bytes, execute bits and link targets, which is what Bazel's digest of a tree depends on.",
        "architectures": "dict with the `os`, `cpu` and `libc` lists the packages were installed for, as `YarnNodeModulesInfo` has it.",
        "yarn_version": "The Yarn version that laid the tree out.",
        "node_version": "The Node.js version that ran it, as `process.version` reports it.",
    },
)
