"""Providers of rules_yarn.

`YarnNodeModulesInfo` is the contract between an install and the rules that
use it: what `yarn.install` laid out, as Bazel artifacts, and what it was laid
out for. `YarnProductionInfo` is a workspace's production closure, which an
image places at Yarn's paths. `YarnHoistedInfo` is the whole project's
hoisted layout, which an action stages at Yarn's paths in place of an
install of its own. `YarnDeclarationsInfo` is a workspace's TypeScript
declarations, by which its dependents are compiled.
"""

YarnNodeModulesInfo = provider(
    doc = "A Yarn project's installed dependencies, laid out as Bazel artifacts by `yarn.install`.",
    fields = {
        "layout_version": "Version of this layout contract. This is version 2: a package is at `node_modules/.store/<key>/node_modules/<name>`, or, if it depends on another package under its own name, such as another version of itself, at `node_modules/.store/<key>/package`, where version 1 had them all.",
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
    doc = "The whole project's hoisted layout: what `yarn install` writes with Yarn's node-modules linker, dev dependencies included, given as data over the install's own package artifacts, one directory artifact per package, for the consumer to place at Yarn's paths under the project root. Nothing is laid out and no action copies a package: README, \"Hoisted layout\", says how a consumer stages it.",
    fields = {
        "packages": "dict from each location Yarn's node-modules linker installs a package at, by its path under the project root (`node_modules/foo`, `node_modules/@s/bar`, `packages/backend/node_modules/baz`, nested `node_modules/a/node_modules/b`), to the install's directory artifact (`File`) of that package: the store target `:store/<name>@<version>-<hash>` that `YarnProductionInfo` uses too, shared by every location of one devirtualized locator, compared byte for byte with Yarn's tree at fetch. A location may lie inside another (nested), so a consumer that links locations to their directories creates the outer one as a directory of links to the package's entries; fetching refuses a package that ships files in its own root `node_modules`, so the nested locations are the only entries a consumer adds there.",
        "bins": "dict from each `.bin` entry Yarn writes that leads into a package location, by its path under the project root, to its relative target exactly as Yarn wrote it. The only links Yarn writes among package locations; any other is refused at fetch.",
        "links": "dict from each link Yarn wrote that leads into a workspace or a `link:` directory, by its path under the project root, to its relative target exactly as Yarn wrote it: the root's links to its workspaces, a workspace's `link:` dependency, and a `.bin` entry leading into one of them.",
        "directories": "list of the project directories `links` lead into: workspaces and `link:` directories, whose files the consumer places. Only those some link leads into: the consumer stages every workspace it uses, the root or one nothing depends on included, whether or not it is listed here.",
        "files": "depset of the package directory artifacts, each once, for an action's inputs. `DefaultInfo.files` is this depset.",
        "executables": "list of the files, by path under the project root, whose owner execute bit Yarn's tree has set, under umask 022: Yarn's modes, as data. The package artifacts carry the modes of their own extraction, which Bazel reports as 555 for every file of an artifact it produced locally and an executor reports as it found them, so Yarn's modes hold only where a consumer applies them.",
        "made_executable": "list of the files of `executables` that the install's package directory does not have executable: the `.bin` targets Yarn makes executable. Where a package artifact keeps its tarball's modes, as one produced on a remote executor does, these are not executable in it; a consumer that runs one must run it through `node` or apply the bit in its own copy.",
        "listing": "A file, the layout's listing, written when the repository is fetched, also the `listing` output group. Each line is the JSON text, as JavaScript's `JSON.stringify` writes it (no whitespace; `\\\"`, `\\\\` and characters below U+0020 escaped), of an array of strings, then a newline, the file UTF-8; kinds in this order, within a kind in the UTF-8 byte order of the path: `[\"p\", <path>, <store target>, <digest>]` per location, `[\"b\", <path>, <target>]` per bin, `[\"l\", <path>, <target>]` per link, `[\"d\", <path>]` per directory, `[\"x\", <path>]` per executable, `[\"m\", <path>]` per file of `made_executable`. A location's digest is the hex SHA-256 of the UTF-8 bytes of one such line per entry of the package directory, in a depth-first walk with each directory's names in UTF-8 byte order: `[\"d\", <path>]`, `[\"f\", <hex SHA-256 of the bytes>, <path>]` or `[\"l\", <path>, <target>]`, the path relative to the directory and joined by `/`; modes are not in it. It names nothing of the host. It describes the store directories the install compared with Yarn's tree at fetch, not the artifacts actions extract from the same archives, so equal listings on two hosts do not by themselves show that artifacts extracted elsewhere hold the same bytes. The README's \"Hoisted layout\" gives the exact encoding.",
        "architectures": "dict with the `os`, `cpu` and `libc` lists the packages were installed for, as `YarnNodeModulesInfo` has it.",
        "yarn_version": "The Yarn version that laid the tree out.",
        "node_version": "The Node.js version that ran it, as `process.version` reports it.",
    },
)

YarnDeclarationsInfo = provider(
    doc = "A workspace's TypeScript declarations, from `yarn_declarations`.",
    fields = {
        "declarations": "The directory artifact holding the declarations, each at its path in the workspace, and the JSON files of its sources.",
        "javascript": "The directory artifact holding the emitted JavaScript, or `None` when none was asked for.",
        "manifest": "What TypeScript reads of the workspace's `package.json`, as a file: each entry point that names a TypeScript source names its declaration instead.",
        "transitive": "depset of structs, this workspace's and those of every workspace its declarations may name: `declarations` and `manifest` as above, `workspace`, `root_dir` and `out_dir`, the `label` of its target, and `project`, the canonical repository and package of the Yarn project.",
        "workspace": "The workspace's directory relative to the project, `.` for the root.",
    },
)
