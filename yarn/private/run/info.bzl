"""What a package-script run takes from a workspace's target.

Every install repository loads this through the `node_modules.bzl` it links,
and that repository's name is not known here, so the file cannot narrow who
loads it. It is not part of the public API: only `yarn_run` and
`yarn_run_test` read the provider.
"""

YarnRunWorkspaceInfo = provider(
    doc = "What `yarn_run` and `yarn_run_test` need from an install to run a workspace's scripts.",
    fields = {
        "workspace": "The workspace's directory relative to the project, `.` for the root.",
        "workspaces": "Every workspace's directory relative to the project, `.` included.",
        "project": "The package of the project's `package.json`, empty at the repository's root.",
        "project_repo": "The canonical name of the project's repository, empty for the main repository.",
        "install_name": "The install's name, for messages.",
        "scripts": "The workspace's script names, as Yarn reads its `package.json`.",
        "files": "depset of what the workspace's target holds: the copied files and project links of every workspace it reaches, and the installed packages they reach.",
        "prefix": "The short path of the install repository's root, followed by `/`: each of `files` is at its project path under it.",
        "store": "Execution path of the install's `node_modules/.store`, or `None` when nothing is installed.",
        "store_rlocation": "Runfiles path of the install's `node_modules/.store`, or `None` when nothing is installed.",
        "sources": "The project path of every copied file `files` holds.",
        "manifests": "dict from the project path of every workspace's `package.json`, the root's included, to the file.",
        "lockfile": "The project's `yarn.lock`, as the install read it.",
        "install_state": "Yarn's install state, as the install kept it (yarn/private/install/state.js).",
        "yarnrc": "The settings the install carries from `.yarnrc.yml`, as the file Yarn reads beneath the run's own.",
        "yarn": "The Yarn entry point the install ran.",
        "yarn_version": "The version of that Yarn, which selects the install state's format (yarn/private/install/state.js).",
    },
)
