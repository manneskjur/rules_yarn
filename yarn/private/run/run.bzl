"""Implementation of the `yarn_run` and `yarn_run_test` rules."""

load("//yarn/private:yarn_binary.bzl", "LAUNCHER_ATTRS", "NODE_RUNTIME_TOOLCHAIN_TYPE", "SH_TOOLCHAIN_TYPE", "to_rlocation_path", "write_launcher")
load(":info.bzl", "YarnRunWorkspaceInfo")

visibility(["//tests/...", "//yarn/..."])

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

# What of `_FIXED_PREFIXES` is fixed on Windows in any case. Of `npm_`, only
# what Yarn 4.18.0 sets (`makeScriptEnv`, and `npm_package_*` and
# `npm_config_user_agent` for a script): NPM_TOKEN is none of those, and is a
# script's own on every host.
_FIXED_PREFIXES_ON_WINDOWS = [
    "COREPACK_",
    "NPM_CONFIG_USER_AGENT",
    "NPM_EXECPATH",
    "NPM_LIFECYCLE_EVENT",
    "NPM_NODE_EXECPATH",
    "NPM_PACKAGE_",
    "XDG_",
]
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

def fixed_in_any_case(names):
    """Finds the names of `env` that only their case keeps from being fixed ones.

    Windows takes names that differ in case for one variable (Node.js 24.21.0,
    `process.env`), so the driver refuses these there. Which host the run is on
    is not known here.

    Args:
      names: the names `env` sets.

    Returns:
      Those of them.
    """
    fixed = [name.upper() for name in _FIXED_NAMES + _TEST_PROTOCOL_PASSED + _TEST_PROTOCOL_WITHHELD]
    return [
        name
        for name in names
        if not _fixed(name) and (name.upper() in fixed or [p for p in _FIXED_PREFIXES_ON_WINDOWS if name.upper().startswith(p)])
    ]

# Yarn 4.18.0 takes the nearest directory above its working directory that
# holds a yarn.lock as the project root (`findProjectCwd`:
# `if(fe.existsSync(Y.join(a,Or.lockfile)))return a`), so the project's only
# yarn.lock is the root's, from the install.
_LOCKFILE = "yarn.lock"

def _listing_entry(file):
    """A line of the workspace target's listing: [kind, short path, execution path].

    An installed package under `node_modules/.store`, and a link there, is of
    kind `store`: the run reaches the store through one link to it, and checks
    by their paths that all are in it.
    """
    if "/node_modules/.store/" in file.short_path:
        return json.encode(["store", file.short_path, file.path])

    # File.is_symlink and File.is_directory reflect the type the file was
    # declared as (FileApi.java, Bazel 8.3.0 and 9.2.0): a link Yarn writes is
    # a symlink artifact. Its target is given apart (`_link_entry`), since
    # Bazel makes it an absolute one on Windows (WindowsFileSystem.java,
    # `createSymbolicLink`, 8.3.0 and 9.2.0).
    kind = "link" if file.is_symlink else "directory" if file.is_directory else "file"
    return json.encode([kind, file.short_path, file.path])

def _link_entry(link):
    """A line of the listing giving a link's relative target: ["target", project path, target]."""
    path, target = link
    return json.encode(["target", path, target])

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

# Paths are compared as `_folded` gives them. Names that differ only in case are
# one name to some file systems, macOS's among them, so a path that is another's,
# or inside it, but for case is refused on every host, rather than on some
# alone. Starlark's `lower` knows ASCII letters alone (string.lower, Bazel 9.2.0);
# the driver refuses what a disk takes for one path beyond them.
def _folded(path):
    return path.lower()

def owners(workspaces):
    """What `owner` looks workspaces up in, made once for many paths.

    Args:
      workspaces: every workspace's project path.

    Returns:
      A dict from each path, and from it as `_folded` gives it, to itself. Two
      workspaces may differ in case alone, where the disk allows it, so a
      path as it is written comes before another's folded one.
    """
    return {_folded(w): w for w in workspaces} | {w: w for w in workspaces}

def owner(relative, workspaces):
    """Finds the workspace a project path is in.

    Args:
      relative: the project path.
      workspaces: what `owners` gives.

    Returns:
      The deepest workspace directory holding the path, or the root's, ".".
    """
    segments = relative.split("/")
    for n in range(len(segments) - 1, 0, -1):
        directory = "/".join(segments[:n])
        found = workspaces.get(directory) or workspaces.get(_folded(directory))
        if found:
            return found
    return "."

def _refused_path(relative):
    """Why no input may be at a normalized project path, or None."""

    # In any case: macOS's file system takes Node_modules for node_modules.
    segments = relative.lower().split("/")
    if "node_modules" in segments or ".yarn" in segments:
        return "is under a node_modules or .yarn directory"
    if _LOCKFILE in segments:
        return "is a yarn.lock, or under a directory of that name: the project's only yarn.lock is the root's, from the install, and Yarn would take another's directory as the project root"
    return None

def extra_path(file, info):
    """Finds an extra input's path in the project.

    Args:
      file: the input.
      info: the workspace's `YarnRunWorkspaceInfo`.

    Returns:
      The path relative to the project and `None`, or `None` and what is wrong.
    """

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
    refusal = _refused_path(relative)
    return (None, "{} {}".format(file.short_path, refusal)) if refusal else (relative, None)

def _placed_file(target, path):
    """The one file or directory of a target in `placed`, or an error message."""
    files = target[DefaultInfo].files.to_list()
    if len(files) != 1:
        return None, "`placed` puts {} at {}, but it gives {}; it takes a target that gives one file, or one directory holding what the script needs".format(
            target.label,
            path or '""',
            "{} files".format(len(files)) if files else "no file",
        )
    segments = path.split("/")
    if path.startswith("/") or ".." in segments:
        refusal = "leaves the project"
    elif "" in segments or "." in segments:
        refusal = "is not a normalized path"
    else:
        refusal = _refused_path(path)
    if refusal:
        return None, "`placed` puts {} at {}, which {}".format(target.label, path or '""', refusal)
    return files[0], None

def _check(ctx, info, extra_files, outputs, in_runfiles):
    """Every refusal of the rule's attributes, and each extra input by its project path.

    Args:
      ctx: the rule context.
      info: the workspace's YarnRunWorkspaceInfo.
      extra_files: the files of `srcs` or `data`.
      outputs: a list of [path relative to the workspace, attribute name].
      in_runfiles: whether the run finds its inputs among runfiles, each at its
        short path, rather than at its execution path.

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
    taken = [(path, _folded(path)) for path in info.sources + manifests.keys() + [_LOCKFILE]]

    # The package.json of a workspace the run does not reach is not there, and
    # would make it a workspace of a project whose lockfile leaves it out.
    unreached = [(path, _folded(path)) for path in info.all_manifests if path not in manifests]

    located = []
    for file in extra_files:
        relative, error = extra_path(file, info)
        if error:
            errors.append(error)
        else:
            located.append([relative, file, "{} is at {}".format(file.short_path, relative), file.short_path + " is", file.is_source])
    for target, path in ctx.attr.placed.items():
        file, error = _placed_file(target, path)
        if error:
            errors.append(error)
        else:
            puts = "`placed` puts {}".format(target.label)
            located.append([path, file, "{} at {}".format(puts, path), puts, False])

    extras = []
    sources = []
    runfiles = []
    for relative, file, at, source, checked_out in located:
        folded = _folded(relative)

        # Files of the checkout at their own paths are there side by side, so
        # the disk tells their names apart.
        for other, other_folded in taken:
            if _overlaps(relative, other) if checked_out else _overlaps(folded, other_folded):
                errors.append("{}, where the workspace's target already places {}".format(at, other))
                break
        for other, other_folded in unreached:
            if _overlaps(relative, other) if checked_out else _overlaps(folded, other_folded):
                errors.append("{}, which overlaps {}, the package.json of another workspace, which {} does not reach; without `reached_workspaces_only` the run has every workspace's".format(at, other, workspace_name))
        for other, other_folded, other_source, other_checked_out in sources:
            if _overlaps(relative, other) if checked_out and other_checked_out else _overlaps(folded, other_folded):
                errors.append("{}, which overlaps {}, where {}".format(at, other, other_source))

        # A runfiles tree holds one thing at a path, and a test would read it
        # for both: one file built in two configurations has one short path
        # (File.short_path, Bazel 9.2.0), and a directory's may be that of a
        # package holding the other. Two source files are what they are in the
        # source tree, whichever path leads to them.
        if in_runfiles:
            short = _folded(file.short_path)
            for other, other_short in runfiles:
                if other != file and not (file.is_source and other.is_source) and _overlaps(short, other_short):
                    errors.append("{}, but among the test's runfiles {} overlaps {}, another input, so the test would find one of them at both; build one of them under another name, or in the same configuration".format(at, file.short_path, other.short_path))
            runfiles.append((file, short))
        sources.append((relative, folded, source, checked_out))
        extras.append([relative, file])

    lookup = owners(info.workspaces) if outputs else {}
    declared = []
    for path, attribute in outputs:
        segments = path.split("/")
        if path.startswith("/") or ".." in segments:
            errors.append("`{}` names {}, which leaves the workspace".format(attribute, path))
            continue
        if "" in segments or "." in segments:
            errors.append("`{}` names {}, which is not a normalized path".format(attribute, path))
            continue
        segments = _folded(path).split("/")
        if "node_modules" in segments or "package.json" in segments or _LOCKFILE in segments:
            errors.append("`{}` names {}, which names node_modules, package.json or yarn.lock".format(attribute, path))
            continue
        relative = ws_prefix + path
        holder = owner(relative, lookup)
        if holder != ws:
            errors.append("`{}` names {}, which is in workspace {}, not in {}".format(attribute, path, holder, workspace_name))
            continue
        folded = _folded(relative)
        for other, other_folded in taken:
            if _overlaps(folded, other_folded):
                errors.append("`{}` names {}, which overlaps {}, a file the workspace's target places there".format(attribute, path, other))
                break
        for other, other_folded, source, _ in sources:
            if _overlaps(folded, other_folded):
                errors.append("`{}` names {}, which overlaps {}, where {}".format(attribute, path, other, source))
        for other, _ in declared:
            if _overlaps(folded, _folded(ws_prefix + other)):
                errors.append("`{}` names {}, which overlaps the output {}".format(attribute, path, other))
        declared.append([path, attribute])

    if errors:
        fail("{} cannot run a script of {}:\n  - {}".format(ctx.label, workspace_name, "\n  - ".join(errors)))
    return extras

def _listing(ctx, files, links):
    """Lists part of an install's tree, as driver.js reads it.

    Args:
      ctx: the rule's context.
      files: a depset of the files to list.
      links: the `links` of the workspace's `YarnRunWorkspaceInfo`.

    Returns:
      An `Args`.
    """
    args = ctx.actions.args()
    args.set_param_file_format("multiline")

    # The workspace's target is not flattened here: each entry is written
    # when the file is (Args.add_all with map_each, Bazel 9.2.0).
    args.add_all(files, map_each = _listing_entry, expand_directories = False, allow_closure = False)
    args.add_all(links, map_each = _link_entry, allow_closure = False)
    return args

def driver_arguments(ctx, config, installed, links, files, placed):
    """An action's arguments, as driver.js's `readArguments` reads them.

    Each file is an argument of its own, and so is the listing's, never text
    made from its path, so that Bazel can give the action the same command line
    in every configuration (`supports-path-mapping`, ExecutionRequirements.java,
    Bazel 8.3.0 and 9.2.0). It maps `File.path` in a `map_each` too
    (StarlarkCustomCommandLine.java, `pathMapper.storeIn`, both versions).

    Args:
      ctx: the rule's context.
      config: a dict of what is no file, encoded as JSON.
      installed: a depset of the install's files to list.
      links: the `links` of the workspace's `YarnRunWorkspaceInfo`.
      files: a dict from a key of the driver's configuration to a file.
      placed: a dict from a key to a list of [project path, file].

    Returns:
      A list of `Args`.
    """
    args = ctx.actions.args()
    args.set_param_file_format("multiline")
    args.use_param_file("@%s", use_always = True)
    args.add(json.encode(config))
    for key, file in files.items():
        args.add("--file", key)
        args.add_all([file], expand_directories = False)
    for key, pairs in placed.items():
        for relative, file in pairs:
            args.add_all(["--placed", key, relative])
            args.add_all([file], expand_directories = False)
    listing = _listing(ctx, installed, links)
    listing.use_param_file("--listing=%s", use_always = True)
    return [args, listing]

def _config(ctx, info, mode):
    """What a run's configuration holds that is no file."""
    return {
        # A test's `args` is the built-in attribute of every test, which Bazel
        # expands and passes on the command line, followed by `--test_arg`s;
        # the driver appends those.
        "args": ctx.attr.args if mode == "action" else [],
        "ci": ctx.attr.ci,
        "env": ctx.attr.env,
        "fixedInAnyCase": fixed_in_any_case(ctx.attr.env),
        "mode": mode,
        "prefix": info.prefix,
        "reachedWorkspacesOnly": not _whole(ctx, info),
        "script": ctx.attr.script,
        # The protocol variables a test's driver passes on, when Bazel sets them.
        "testProtocol": _TEST_PROTOCOL_PASSED if mode == "test" else [],
        "workspace": info.workspace,
        "workspaceName": ctx.workspace_name,
    }

def _files(ctx, info):
    return {"lockfile": _lockfile(ctx, info), "plugin": ctx.file._plugin, "yarn": info.yarn, "yarnrc": info.yarnrc}

def _inputs(ctx, info, extras, more = []):
    return depset(
        [ctx.file._driver, ctx.file._plugin, info.yarn, _lockfile(ctx, info), info.yarnrc] + more +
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
        in_runfiles = False,
    )
    ws_prefix = "" if info.workspace == "." else info.workspace + "/"
    outs = [[ws_prefix + out, ctx.actions.declare_file(out)] for out in ctx.attr.outs]
    out_dirs = [[ws_prefix + out, ctx.actions.declare_directory(out)] for out in ctx.attr.out_dirs]
    declared = [file for _, file in outs + out_dirs]

    nodeinfo = ctx.toolchains[NODE_TOOLCHAIN_TYPE].nodeinfo
    if not nodeinfo.node:
        fail("yarn_run requires a file-backed Node.js toolchain, but the resolved one only provides the host path \"{}\"".format(nodeinfo.node_path))

    ctx.actions.run(
        executable = nodeinfo.node,
        arguments = [ctx.file._driver.path] + driver_arguments(ctx, _config(ctx, info, "action"), info.files, info.links, _files(ctx, info), {
            "extras": extras,
            "manifests": sorted(_manifests(ctx, info).items()),
            "outDirs": out_dirs,
            "outs": outs,
        }),
        # The driver's mode is chosen by this variable, never by an argument
        # (driver.js). Without use_default_shell_env the action's environment
        # is this alone (StarlarkActionFactoryApi.run, Bazel 9.2.0).
        env = {"RULES_YARN_RUN_ACTION": "1"},
        inputs = _inputs(ctx, info, extras),
        outputs = declared,
        mnemonic = "YarnRun",
        progress_message = "Running yarn run {} in {} for %{{label}}".format(ctx.attr.script, info.workspace),
        # Applied where the strategy can (ExecutionRequirements.java, Bazel
        # 9.2.0); Yarn's own network is off too.
        execution_requirements = {"block-network": "", "supports-path-mapping": ""},
        toolchain = NODE_TOOLCHAIN_TYPE,
    )
    return [DefaultInfo(files = depset(declared))]

def _yarn_run_test_impl(ctx):
    info = ctx.attr.workspace[YarnRunWorkspaceInfo]
    shard_args = ctx.attr.shard_args
    missing = [name for name in ["{shard}", "{total}"] if not any([name in arg for arg in shard_args])]
    if shard_args and missing:
        fail("{}: `shard_args` has no {}, so the script could not tell which part of the test to run".format(ctx.label, " and no ".join(missing)))
    extras = _check(ctx, info, ctx.files.data, [], in_runfiles = True)
    listing = ctx.actions.declare_file("_rules_yarn_run/{}/listing.jsonl".format(ctx.label.name))
    ctx.actions.write(listing, _listing(ctx, info.files, info.links))
    config = ctx.actions.declare_file("_rules_yarn_run/{}/config.json".format(ctx.label.name))
    ctx.actions.write(config, json.encode(_config(ctx, info, "test") | {
        "extras": [[relative, to_rlocation_path(ctx, file)] for relative, file in extras],
        "listing": to_rlocation_path(ctx, listing),
        "manifests": [[relative, to_rlocation_path(ctx, file)] for relative, file in sorted(_manifests(ctx, info).items())],
        "outputs": [],
        "shardArgs": shard_args,
    } | {key: to_rlocation_path(ctx, file) for key, file in _files(ctx, info).items()}))

    executable = ctx.actions.declare_file(ctx.label.name)
    runfiles = write_launcher(ctx, "yarn_run_test", executable, ctx.file._driver)
    runfiles = runfiles.merge(ctx.runfiles(transitive_files = _inputs(ctx, info, extras, [config, listing])))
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
        doc = "Variables added to the script's environment, which otherwise holds only what the run sets. Names the run, Yarn or Bazel's test protocol sets are refused: `BERRY_BIN_FOLDER`, `CI`, `HOME`, `INIT_CWD`, `LANG`, `NODE_OPTIONS`, `PROJECT_CWD`, `PWD`, `SHLVL`, `TMPDIR`, `TZ`, `BAZEL_TEST`, `JAVA_RUNFILES`, `XML_OUTPUT_FILE`, `TESTBRIDGE_TEST_ONLY`, every `TEST_*` variable of the Test Encyclopedia, `TEST_BINARY` and `TEST_UNUSED_RUNFILES_LOG_FILE`, and every name starting `COREPACK_`, `XDG_` or `npm_`, as written; `PATH` and every name starting `YARN_`, in any case. On Windows the run also fails if one is, in any case, `APPDATA`, `ComSpec`, `LOCALAPPDATA`, `PATHEXT`, `SystemRoot`, `TEMP`, `TMP`, `USERPROFILE` or `windir`, which it sets there, or is a refused name but for its case; a name starting `npm_` only if Yarn sets it, so `NPM_TOKEN` is allowed.",
    ),
    "placed": attr.label_keyed_string_dict(
        allow_files = True,
        doc = "Further inputs at paths of your choosing: a map from a target to the path, relative to the project, at which the script finds the one file or directory (a tree artifact) the target gives. The target may be of any package or repository, and the path need not exist in the checkout. Refused: a path that leaves the project, is not normalized, is under `node_modules` or `.yarn` or names `yarn.lock`, one that overlaps another file of the run or a declared output, a target giving no file or several, and, in a test, two inputs that overlap in its runfiles, in any case, unless both are source files: one file built in two configurations, or a directory whose own path holds the other.",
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
        "shard_args": attr.string_list(
            doc = "The arguments that have the script run one shard of the test, such as `[\"--shard={shard}/{total}\"]` for Jest, used with Bazel's `shard_count`: `{shard}` is the shard, from 1, and `{total}` their number, and both must be there. They follow the test's `args` and any `--test_arg`; no location or variable is expanded in them. A run that Bazel does not shard has none of them, and runs the whole test. With them the run tells Bazel that the script shards, which nothing checks: a script that ignores them runs the whole test in every shard. Without them a test with a `shard_count` fails, unless its script creates the file `TEST_SHARD_STATUS_FILE` names.",
        ),
    },
    test = True,
    toolchains = [NODE_RUNTIME_TOOLCHAIN_TYPE, SH_TOOLCHAIN_TYPE],
)
