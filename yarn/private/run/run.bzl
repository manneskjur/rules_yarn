"""Implementation of the `yarn_run` and `yarn_run_test` rules."""

load("//yarn/private:yarn_binary.bzl", "LAUNCHER_ATTRS", "NODE_RUNTIME_TOOLCHAIN_TYPE", "SH_TOOLCHAIN_TYPE", "to_rlocation_path", "write_launcher")
load(":info.bzl", "YarnRunWorkspaceInfo")

visibility(["//yarn/..."])

# The Node.js toolchain for the execution platform, which runs the action.
NODE_TOOLCHAIN_TYPE = Label("@rules_nodejs//nodejs:toolchain_type")

# The variables a script's environment has from the run, from Yarn or from
# Bazel's test protocol, which `env` may not set: the driver's own; those
# Yarn sets when it runs a script (`makeScriptEnv`, `Nb` in the Yarn 4.18.0
# bundle: INIT_CWD, PROJECT_CWD, BERRY_BIN_FOLDER, npm_execpath,
# npm_node_execpath, npm_package_*, npm_lifecycle_event,
# npm_config_user_agent), all under `NPM_` but three; and the test
# protocol's, which the driver passes on in a test (driver.js, TEST_PROTOCOL). Yarn reads every variable starting `YARN_` or
# `npm_config_` whatever its case (`key = key.toLowerCase()` before the
# prefix test in Configuration, Yarn 4.18.0), so names are compared in upper
# case.
_FIXED_NAMES = [
    "BERRY_BIN_FOLDER",
    "CI",
    "HOME",
    "INIT_CWD",
    "LANG",
    "NODE_OPTIONS",
    "PATH",
    "PROJECT_CWD",
    "TEST_PREMATURE_EXIT_FILE",
    "TEST_SHARD_INDEX",
    "TEST_SHARD_STATUS_FILE",
    "TEST_TOTAL_SHARDS",
    "TEST_UNDECLARED_OUTPUTS_DIR",
    "TMPDIR",
    "TZ",
    "XML_OUTPUT_FILE",
]
_FIXED_PREFIXES = ["COREPACK_", "NPM_", "XDG_", "YARN_"]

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
        errors.append("{} runs a script of {}, so it must be in that workspace's package, {}//{}".format(
            ctx.label,
            workspace_name,
            "@@" + info.project_repo if info.project_repo else "",
            package,
        ))

    for name in ctx.attr.env:
        upper = name.upper()
        if upper in _FIXED_NAMES or [p for p in _FIXED_PREFIXES if upper.startswith(p)]:
            errors.append("`env` sets {}, which the run fixes ({}, and every name starting {}){}".format(
                name,
                ", ".join(_FIXED_NAMES),
                ", ".join(_FIXED_PREFIXES),
                "; to leave CI unset, say `ci = False`" if upper == "CI" else "",
            ))

    # What the project root holds from the install: copied files, every
    # workspace's package.json and the lockfile.
    taken = info.sources + info.manifests.keys() + ["yarn.lock"]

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
        if "node_modules" in segments or "package.json" in segments:
            errors.append("`{}` names {}, which names node_modules or package.json".format(attribute, path))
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
        "installName": info.install_name,
        "installState": locate(info.install_state),
        "listing": locate(listing),
        "lockfile": locate(info.lockfile),
        "manifests": [[relative, locate(file)] for relative, file in sorted(info.manifests.items())],
        "mode": mode,
        "outputs": outputs,
        "prefix": info.prefix,
        "script": ctx.attr.script,
        "store": (info.store if mode == "action" else info.store_rlocation),
        "workspace": info.workspace,
        "workspaceName": ctx.workspace_name,
        "yarn": locate(info.yarn),
        "yarnVersion": info.yarn_version,
        "yarnrc": locate(info.yarnrc),
    })

def _inputs(ctx, info, extras, config, listing):
    return depset(
        [ctx.file._driver, ctx.file._state, config, listing, info.yarn, info.lockfile, info.install_state, info.yarnrc] +
        info.manifests.values() + [file for _, file in extras],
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
        doc = "Variables added to the script's environment, which otherwise holds only what the run sets. Names the run, Yarn or Bazel's test protocol sets are refused, in any case: `BERRY_BIN_FOLDER`, `CI`, `HOME`, `INIT_CWD`, `LANG`, `NODE_OPTIONS`, `PATH`, `PROJECT_CWD`, `TMPDIR`, `TZ`, `XML_OUTPUT_FILE`, `TEST_UNDECLARED_OUTPUTS_DIR`, `TEST_SHARD_INDEX`, `TEST_TOTAL_SHARDS`, `TEST_SHARD_STATUS_FILE`, `TEST_PREMATURE_EXIT_FILE`, and every name starting `COREPACK_`, `npm_`, `XDG_` or `YARN_`.",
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
    "_state": attr.label(
        allow_single_file = True,
        default = Label("//yarn/private/install:state.js"),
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
