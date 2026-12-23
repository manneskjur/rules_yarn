"""Implementation of the `yarn_run` and `yarn_run_test` rules."""

load("//yarn/private:yarn_binary.bzl", "LAUNCHER_ATTRS", "NODE_RUNTIME_TOOLCHAIN_TYPE", "SH_TOOLCHAIN_TYPE", "to_rlocation_path", "write_launcher")
load(":info.bzl", "YarnRunWorkspaceInfo")

visibility(["//yarn/..."])

# The Node.js toolchain for the execution platform, which runs the action.
NODE_TOOLCHAIN_TYPE = Label("@rules_nodejs//nodejs:toolchain_type")

# The variables a script's environment has from the run, from Yarn or from
# Bazel's test protocol, which `env` may not set. These lists are the only
# record of them: the driver takes the protocol variables it passes on from
# the run's configuration, and tests/integration/run_scripts_test.sh reads
# them from this file.
#
# Compared as written: the driver's own, and those Yarn writes when it runs a
# script (`makeScriptEnv`, `Nb` in the Yarn 4.18.0 bundle: INIT_CWD,
# PROJECT_CWD, BERRY_BIN_FOLDER, and npm_execpath, npm_node_execpath,
# npm_package_*, npm_lifecycle_event and npm_config_user_agent, all lower-case
# under `npm_`; and PWD, the working directory its process runner, `pipevp`,
# gives every command: `env:{...s,PWD:me.fromPortablePath(r)}`; and SHLVL,
# which the host's /bin/sh sets as it runs the `node`, `yarn` and `run`
# shims Yarn writes for a script (`J0`: `#!/bin/sh\nexec "${r}" …`), as
# macOS's does).
_FIXED_NAMES = [
    "BERRY_BIN_FOLDER",
    "CI",
    "HOME",
    "INIT_CWD",
    "LANG",
    "NODE_OPTIONS",
    "PROJECT_CWD",
    "PWD",
    "SHLVL",
    "TMPDIR",
    "TZ",
]

# Bazel's test protocol, compared as written: the test-specific variables of
# the Test Encyclopedia's "Initial conditions" (site/en/reference/
# test-encyclopedia.md, the same table at Bazel 8.3.0 and 9.2.0) and those a
# test is given beyond it. A test's driver passes on, when set, those that
# mean something to a script run in the project root: where to write its XML
# report, undeclared outputs and their annotations, warnings, an
# infrastructure failure and a log-splitter log; the file it removes on a
# clean exit; its shard and the file announcing sharding support;
# `--test_filter`; the run number and seed of `--runs_per_test`; and the
# target, size and timeout.
_TEST_PROTOCOL_PASSED = [
    "BAZEL_TEST",
    "TESTBRIDGE_TEST_ONLY",
    "TEST_INFRASTRUCTURE_FAILURE_FILE",
    "TEST_LOGSPLITTER_OUTPUT_FILE",
    "TEST_PREMATURE_EXIT_FILE",
    "TEST_RANDOM_SEED",
    "TEST_RUN_NUMBER",
    "TEST_SHARD_INDEX",
    "TEST_SHARD_STATUS_FILE",
    "TEST_SIZE",
    "TEST_TARGET",
    "TEST_TIMEOUT",
    "TEST_TOTAL_SHARDS",
    "TEST_UNDECLARED_OUTPUTS_ANNOTATIONS_DIR",
    "TEST_UNDECLARED_OUTPUTS_DIR",
    "TEST_WARNINGS_OUTPUT_FILE",
    "XML_OUTPUT_FILE",
]

# And withheld: those naming the runfiles tree, where the script does not run,
# or the test's temporary directory, which holds the run's scratch, whose own
# `tmp` is TMPDIR. TEST_BINARY (the test's executable in the runfiles tree)
# and TEST_UNUSED_RUNFILES_LOG_FILE (Bazel's record of unused runfiles) are
# beyond the Encyclopedia's table: Bazel 9.2.0 set them in the integration
# test's plain test, which checks that every variable Bazel sets is listed
# here or above.
_TEST_PROTOCOL_WITHHELD = [
    "JAVA_RUNFILES",
    "TEST_BINARY",
    "TEST_SRCDIR",
    "TEST_TMPDIR",
    "TEST_UNUSED_RUNFILES_LOG_FILE",
    "TEST_WORKSPACE",
]

_FIXED_PREFIXES = ["COREPACK_", "XDG_", "npm_"]

# Compared in upper case, as Yarn reads or writes them in any case: every
# variable starting `YARN_` (`kAt` in the Yarn 4.18.0 bundle lower-cases each
# name before testing for `yarn_`), and `PATH` (`makeScriptEnv` copies any
# spelling of it to `PATH`).
_FIXED_NAMES_ANY_CASE = ["PATH"]
_FIXED_PREFIXES_ANY_CASE = ["YARN_"]

def _fixed(name):
    """Whether `env` may not set `name`."""
    upper = name.upper()
    return (
        name in _FIXED_NAMES or
        name in _TEST_PROTOCOL_PASSED or
        name in _TEST_PROTOCOL_WITHHELD or
        upper in _FIXED_NAMES_ANY_CASE or
        bool([p for p in _FIXED_PREFIXES if name.startswith(p)]) or
        bool([p for p in _FIXED_PREFIXES_ANY_CASE if upper.startswith(p)])
    )

# Yarn 4.18.0 takes the nearest directory above its working directory that
# holds a yarn.lock as the project root (`findProjectCwd`:
# `if(fe.existsSync(Y.join(a,Or.lockfile)))return a`), so the project's only
# yarn.lock is the root's, from the install.
_LOCKFILE = "yarn.lock"

def _listing_entry(file):
    """A line of the workspace target's listing: [kind, short path, execution path].

    An installed package under `node_modules/.store`, and a link there, is of
    kind `store`: the run reaches the store through one link to it, and checks
    that each is in it.
    """
    if "/node_modules/.store/" in file.short_path:
        return json.encode(["store", file.short_path, file.path])

    # File.is_symlink and File.is_directory reflect the type the file was
    # declared as (FileApi.java, Bazel 8.3.0 and 9.2.0): a link Yarn writes is
    # a symlink artifact, staged as a link with its relative target.
    kind = "link" if file.is_symlink else "directory" if file.is_directory else "file"
    return json.encode([kind, file.short_path, file.path])

def _whole(ctx, info):
    """Whether the run's project has every workspace's manifest and the whole lockfile.

    By default, since a script that checks the whole project and is given a
    part of it can pass having checked less. Always for a workspace whose
    directory holds another's, as the root's does: its scripts are where a
    project keeps such checks.
    """
    prefix = "" if info.workspace == "." else info.workspace + "/"
    return not ctx.attr.reached_workspaces_only or bool([w for w in info.workspaces if w != info.workspace and w.startswith(prefix)])

def _manifests(ctx, info):
    """The `package.json` files the run's project has, by project path."""
    return info.all_manifests if _whole(ctx, info) else info.manifests

def _lockfile(ctx, info):
    return info.all_lockfile if _whole(ctx, info) else info.lockfile

def _overlaps(a, b):
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")

def _owner(relative, workspaces):
    """The deepest workspace directory holding a project path, or the root."""
    segments = relative.split("/")
    for n in range(len(segments) - 1, 0, -1):
        directory = "/".join(segments[:n])
        if directory in workspaces:
            return directory
    return "."

def _extra_path(file, info):
    """An extra input's project path, or an error message."""

    # Label.repo_name, not the deprecated Label.workspace_name (Bazel 8.3.0,
    # src/main/java/com/google/devtools/build/lib/cmdline/Label.java).
    if file.owner.repo_name != info.project_repo:
        return None, "{} is in another repository than the project".format(file.short_path)

    # A file's short path in a repository other than the main one starts with
    # `../<canonical name>/`, and a generated file's has no output directory
    # (File.short_path, Bazel 9.2.0).
    path = file.short_path
    if info.project_repo:
        path = path[len("../{}/".format(info.project_repo)):]
    prefix = info.project + "/" if info.project else ""
    if not path.startswith(prefix) or path.startswith("../"):
        return None, "{} is outside the project at //{}".format(file.short_path, info.project)
    relative = path[len(prefix):]
    segments = relative.split("/")
    if "node_modules" in segments or ".yarn" in segments:
        return None, "{} is under a node_modules or .yarn directory".format(file.short_path)
    if _LOCKFILE in segments:
        return None, "{} is a yarn.lock, or under a directory of that name: the project's only yarn.lock is the root's, from the install, and Yarn would take another's directory as the project root".format(file.short_path)
    return relative, None

def _check(ctx, info, extra_files, outputs):
    """Every refusal of the rule's attributes, and each extra input by its project path.

    Args:
      ctx: the rule context.
      info: the workspace's YarnRunWorkspaceInfo.
      extra_files: the files of `srcs` or `data`.
      outputs: a list of [path relative to the workspace, attribute name].

    Returns:
      A list of [project path, file] for the extra inputs.
    """
    errors = []
    ws = info.workspace
    ws_prefix = "" if ws == "." else ws + "/"
    workspace_name = "the root workspace" if ws == "." else "workspace " + ws

    if ctx.attr.script not in info.scripts:
        errors.append("{} has no script {} in its package.json; its scripts are: {}".format(
            workspace_name,
            ctx.attr.script,
            ", ".join(info.scripts) if info.scripts else "none",
        ))

    # The rule's package is the workspace's directory, so that a declared
    # output's path in the package is its project path.
    package = "/".join([p for p in [info.project, "" if ws == "." else ws] if p])
    if ctx.label.package != package or ctx.label.repo_name != info.project_repo:
        errors.append("{} runs a script of {}, so it must be in that workspace's package, //{}{}".format(
            ctx.label,
            workspace_name,
            package,
            " in the project's repository, " + info.project_repo if info.project_repo else " in the main repository",
        ))

    for name in ctx.attr.env:
        if _fixed(name):
            errors.append("`env` sets {}, which the run fixes ({}; {} in any case; every name starting {}; and starting {} in any case){}".format(
                name,
                ", ".join(_FIXED_NAMES + _TEST_PROTOCOL_PASSED + _TEST_PROTOCOL_WITHHELD),
                ", ".join(_FIXED_NAMES_ANY_CASE),
                ", ".join(_FIXED_PREFIXES),
                ", ".join(_FIXED_PREFIXES_ANY_CASE),
                "; to leave CI unset, say `ci = False`" if name == "CI" else "",
            ))

    # What the project root holds from the install: copied files, the
    # workspaces' package.json files and the lockfile.
    manifests = _manifests(ctx, info)
    taken = info.sources + manifests.keys() + [_LOCKFILE]

    # The package.json of a workspace the run does not reach is not there, and
    # would make it a workspace of a project whose lockfile leaves it out.
    unreached = [path for path in info.all_manifests if path not in manifests]

    extras = []
    for file in extra_files:
        relative, error = _extra_path(file, info)
        if error:
            errors.append(error)
            continue
        for other in taken:
            if _overlaps(relative, other):
                errors.append("{} is at {}, where the workspace's target already places {}".format(file.short_path, relative, other))
                break
        for other in unreached:
            if _overlaps(relative, other):
                errors.append("{} is at {}, the package.json of a workspace {} does not reach; without `reached_workspaces_only` the run has every workspace's".format(file.short_path, other, workspace_name))
        for other, other_file in extras:
            if _overlaps(relative, other):
                errors.append("{} and {} overlap in the project, at {} and {}".format(file.short_path, other_file.short_path, relative, other))
        extras.append([relative, file])

    declared = []
    for path, attribute in outputs:
        segments = path.split("/")
        if path.startswith("/") or ".." in segments:
            errors.append("`{}` names {}, which leaves the workspace".format(attribute, path))
            continue
        if "" in segments or "." in segments:
            errors.append("`{}` names {}, which is not a normalized path".format(attribute, path))
            continue
        if "node_modules" in segments or "package.json" in segments or _LOCKFILE in segments:
            errors.append("`{}` names {}, which names node_modules, package.json or yarn.lock".format(attribute, path))
            continue
        relative = ws_prefix + path
        owner = _owner(relative, info.workspaces)
        if owner != ws:
            errors.append("`{}` names {}, which is in workspace {}, not in {}".format(attribute, path, owner, workspace_name))
            continue
        for other in taken:
            if _overlaps(relative, other):
                errors.append("`{}` names {}, which overlaps {}, a file the workspace's target places there".format(attribute, path, other))
                break
        for other, file in extras:
            if _overlaps(relative, other):
                errors.append("`{}` names {}, which overlaps the extra input {}".format(attribute, path, file.short_path))
        for other, _ in declared:
            if _overlaps(relative, ws_prefix + other):
                errors.append("`{}` names {}, which overlaps the output {}".format(attribute, path, other))
        declared.append([path, attribute])

    if errors:
        fail("{} cannot run a script of {}:\n  - {}".format(ctx.label, workspace_name, "\n  - ".join(errors)))
    return extras

def _listing(ctx, info):
    listing = ctx.actions.declare_file("_rules_yarn_run/{}/listing.jsonl".format(ctx.label.name))
    args = ctx.actions.args()
    args.set_param_file_format("multiline")

    # The workspace's target is not flattened here: each entry is written
    # when the file is (Args.add_all with map_each, Bazel 9.2.0).
    args.add_all(info.files, map_each = _listing_entry, expand_directories = False, allow_closure = False)
    ctx.actions.write(listing, args)
    return listing

def _config(ctx, info, mode, extras, listing, outputs, locate):
    return json.encode({
        # A test's `args` is the built-in attribute of every test, which Bazel
        # expands and passes on the command line, followed by `--test_arg`s;
        # the driver appends those.
        "args": ctx.attr.args if mode == "action" else [],
        "ci": ctx.attr.ci,
        "env": ctx.attr.env,
        "extras": [[relative, locate(file)] for relative, file in extras],
        "listing": locate(listing),
        "lockfile": locate(_lockfile(ctx, info)),
        "manifests": [[relative, locate(file)] for relative, file in sorted(_manifests(ctx, info).items())],
        "mode": mode,
        "outputs": outputs,
        "plugin": locate(ctx.file._plugin),
        "prefix": info.prefix,
        "reachedWorkspacesOnly": not _whole(ctx, info),
        "script": ctx.attr.script,
        "store": (info.store if mode == "action" else info.store_rlocation),
        # The protocol variables a test's driver passes on, when Bazel sets them.
        "testProtocol": _TEST_PROTOCOL_PASSED if mode == "test" else [],
        "workspace": info.workspace,
        "workspaceName": ctx.workspace_name,
        "yarn": locate(info.yarn),
        "yarnrc": locate(info.yarnrc),
    })

def _inputs(ctx, info, extras, config, listing):
    return depset(
        [ctx.file._driver, ctx.file._plugin, config, listing, info.yarn, _lockfile(ctx, info), info.yarnrc] +
        _manifests(ctx, info).values() + [file for _, file in extras],
        transitive = [info.files],
    )

def _yarn_run_impl(ctx):
    info = ctx.attr.workspace[YarnRunWorkspaceInfo]
    if not ctx.attr.outs and not ctx.attr.out_dirs:
        fail("{} declares no output; a script run for its exit status is a yarn_run_test".format(ctx.label))
    extras = _check(
        ctx,
        info,
        ctx.files.srcs,
        [[o, "outs"] for o in ctx.attr.outs] + [[o, "out_dirs"] for o in ctx.attr.out_dirs],
    )
    ws_prefix = "" if info.workspace == "." else info.workspace + "/"
    outputs = []
    declared = []
    for out in ctx.attr.outs:
        file = ctx.actions.declare_file(out)
        declared.append(file)
        outputs.append([ws_prefix + out, file.path, "file"])
    for out in ctx.attr.out_dirs:
        directory = ctx.actions.declare_directory(out)
        declared.append(directory)
        outputs.append([ws_prefix + out, directory.path, "directory"])

    nodeinfo = ctx.toolchains[NODE_TOOLCHAIN_TYPE].nodeinfo
    if not nodeinfo.node:
        fail("yarn_run requires a file-backed Node.js toolchain, but the resolved one only provides the host path \"{}\"".format(nodeinfo.node_path))

    listing = _listing(ctx, info)
    config = ctx.actions.declare_file("_rules_yarn_run/{}/config.json".format(ctx.label.name))
    ctx.actions.write(config, _config(ctx, info, "action", extras, listing, outputs, lambda file: file.path))
    ctx.actions.run(
        executable = nodeinfo.node,
        arguments = [ctx.file._driver.path],
        # The driver's mode is chosen by this variable, never by an argument
        # (driver.js). Without use_default_shell_env the action's environment
        # is this alone (StarlarkActionFactoryApi.run, Bazel 9.2.0).
        env = {"RULES_YARN_RUN_ACTION": config.path},
        inputs = _inputs(ctx, info, extras, config, listing),
        outputs = declared,
        mnemonic = "YarnRun",
        progress_message = "Running yarn run {} in {} for %{{label}}".format(ctx.attr.script, info.workspace),
        # Applied where the strategy can (ExecutionRequirements.java, Bazel
        # 9.2.0); Yarn's own network is off too.
        execution_requirements = {"block-network": ""},
        toolchain = NODE_TOOLCHAIN_TYPE,
    )
    return [DefaultInfo(files = depset(declared))]

def _yarn_run_test_impl(ctx):
    info = ctx.attr.workspace[YarnRunWorkspaceInfo]
    extras = _check(ctx, info, ctx.files.data, [])
    listing = _listing(ctx, info)
    config = ctx.actions.declare_file("_rules_yarn_run/{}/config.json".format(ctx.label.name))
    ctx.actions.write(config, _config(ctx, info, "test", extras, listing, [], lambda file: to_rlocation_path(ctx, file)))

    executable = ctx.actions.declare_file(ctx.label.name)
    runfiles = write_launcher(ctx, "yarn_run_test", executable, ctx.file._driver)
    runfiles = runfiles.merge(ctx.runfiles(transitive_files = _inputs(ctx, info, extras, config, listing)))
    return [
        DefaultInfo(executable = executable, runfiles = runfiles),
        # The driver finds its configuration here (RunEnvironmentInfo, Bazel
        # 8.3.0 and 9.2.0).
        RunEnvironmentInfo(environment = {"RULES_YARN_RUN_CONFIG": to_rlocation_path(ctx, config)}),
        # The test action's execution requirements (testing.ExecutionInfo,
        # TestingModuleApi.java, Bazel 8.3.0 and 9.2.0).
        testing.ExecutionInfo({"block-network": ""}),
    ]

_COMMON_ATTRS = {
    "ci": attr.bool(
        default = True,
        doc = "Whether `CI` is `true` in the script's environment, as it is by default; `False` leaves it unset.",
    ),
    "env": attr.string_dict(
        doc = "Variables added to the script's environment, which otherwise holds only what the run sets. Names the run, Yarn or Bazel's test protocol sets are refused: `BERRY_BIN_FOLDER`, `CI`, `HOME`, `INIT_CWD`, `LANG`, `NODE_OPTIONS`, `PROJECT_CWD`, `PWD`, `SHLVL`, `TMPDIR`, `TZ`, `BAZEL_TEST`, `JAVA_RUNFILES`, `XML_OUTPUT_FILE`, `TESTBRIDGE_TEST_ONLY`, every `TEST_*` variable of the Test Encyclopedia, `TEST_BINARY` and `TEST_UNUSED_RUNFILES_LOG_FILE`, and every name starting `COREPACK_`, `XDG_` or `npm_`, as written; `PATH` and every name starting `YARN_`, in any case.",
    ),
    "reached_workspaces_only": attr.bool(
        doc = "Whether the run's project has only the `package.json` files and the locked dependencies of the workspaces its own reaches, so that a change to another does not run the script again. By default it has every workspace's `package.json` and the whole `yarn.lock`. With it, Yarn's commands that look for workspaces through the whole project, such as `yarn constraints` and `yarn workspaces list`, are refused, and the run fails. Nothing refuses a script or tool that finds the workspaces itself, by a glob over `package.json` files for example: it can pass having checked less, so do not set this for one. A workspace whose directory holds another workspace's, as the root's does, always has every one, whatever this says.",
    ),
    "script": attr.string(
        mandatory = True,
        doc = "The name of one of the workspace's own `package.json` scripts.",
    ),
    "workspace": attr.label(
        mandatory = True,
        providers = [YarnRunWorkspaceInfo],
        doc = "The workspace's target from `yarn.install`: `@<install>//:<workspace>/workspace`, or `@<install>//:workspace` for the root. The rule must be in that workspace's package.",
    ),
    "_driver": attr.label(
        allow_single_file = True,
        default = Label(":driver.js"),
    ),
    # rules_yarn's run plugin, which the driver has Yarn load.
    "_plugin": attr.label(
        allow_single_file = True,
        default = Label(":plugin.cjs"),
    ),
}

yarn_run = rule(
    implementation = _yarn_run_impl,
    doc = "Runs a workspace's `package.json` script as an action, `yarn run <script> <args>` through the Yarn the install selected, and gives what it writes as declared outputs.",
    attrs = _COMMON_ATTRS | {
        # Not a test's: there `args` is built in (`built-in attributes cannot
        # be overridden`, Bazel 9.2.0).
        "args": attr.string_list(
            doc = "Arguments after the script's name, passed to `yarn run` as given: no location or variable is expanded.",
        ),
        "out_dirs": attr.string_list(
            doc = "Directories the script writes, relative to the workspace.",
        ),
        "outs": attr.string_list(
            doc = "Files the script writes, relative to the workspace.",
        ),
        "srcs": attr.label_list(
            allow_files = True,
            doc = "Further inputs, placed at their paths in the project: generated files and files the workspace's target does not hold.",
        ),
    },
    toolchains = [NODE_TOOLCHAIN_TYPE],
)

yarn_run_test = rule(
    implementation = _yarn_run_test_impl,
    doc = "Runs a workspace's `package.json` script as a test, `yarn run <script> <args>` through the Yarn the install selected; the test's status is the script's. Its `args` are those of every test: Bazel expands them and adds `--test_arg`s, and they follow the script's name.",
    attrs = _COMMON_ATTRS | LAUNCHER_ATTRS | {
        "data": attr.label_list(
            allow_files = True,
            doc = "Further inputs, placed at their paths in the project: generated files and files the workspace's target does not hold.",
        ),
    },
    test = True,
    toolchains = [NODE_RUNTIME_TOOLCHAIN_TYPE, SH_TOOLCHAIN_TYPE],
)
