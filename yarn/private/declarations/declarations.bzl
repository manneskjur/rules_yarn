"""Implementation of the `yarn_declarations` rule."""

load("//yarn:providers.bzl", "YarnDeclarationsInfo")
load("//yarn/private/run:info.bzl", "YarnRunWorkspaceInfo")
load("//yarn/private/run:run.bzl", "NODE_TOOLCHAIN_TYPE", "driver_arguments", "extra_path", "owner", "owners")

visibility(["//yarn/..."])

_POSIX = Label("//yarn/private/posix:toolchain_type")

def _normalized(path):
    return path == "" or not [s for s in path.split("/") if s in ["", ".", "..", "node_modules"]]

def _yarn_declarations_impl(ctx):
    info = ctx.attr.workspace[YarnRunWorkspaceInfo]
    workspace = info.workspace
    errors = []
    taken = {}
    prefix = "" if workspace == "." else workspace + "/"
    manifest_path = prefix + "package.json"
    given_manifests = {}
    lookup = owners(info.workspaces)

    def place(files, attribute, anywhere):
        placed = []
        for file in files:
            relative, error = extra_path(file, info)
            if error:
                errors.append(error)
                continue
            if not anywhere and owner(relative, lookup) != workspace:
                errors.append("`{}` holds {}, which is in workspace {}, not in {}".format(attribute, relative, owner(relative, lookup), workspace))
                continue
            if relative in info.all_manifests:
                # A workspace's own is always there, projected. Another's may be
                # that of one this workspace does not reach.
                given_manifests.setdefault(relative, (attribute, file))
                continue
            if relative in taken:
                if taken[relative] != attribute:
                    errors.append("{} is in both `{}` and `{}`".format(relative, taken[relative], attribute))
                continue
            taken[relative] = attribute
            placed.append([relative, file])
        return placed

    srcs = place(ctx.files.srcs, "srcs", False)
    test_srcs = place(ctx.files.test_srcs, "test_srcs", False)
    compiled = ctx.files.srcs + ctx.files.test_srcs
    global_files = place([f for f in ctx.files.globals if f not in compiled], "globals", True)
    data = place([f for f in ctx.files.data if f not in compiled + ctx.files.globals], "data", True)
    tsconfig, error = extra_path(ctx.file.tsconfig, info)
    if error:
        errors.append(error)
    elif tsconfig not in taken:
        data.append([tsconfig, ctx.file.tsconfig])
    for attribute in ["root_dir", "out_dir"]:
        if not _normalized(getattr(ctx.attr, attribute)):
            errors.append("`{}` is {}, which is not a normalized path inside the workspace".format(attribute, getattr(ctx.attr, attribute)))

    # Each workspace's declarations, its dependencies' among them: a
    # declaration may name another workspace's types.
    transitive = depset(transitive = [d[YarnDeclarationsInfo].transitive for d in ctx.attr.deps], order = "postorder")
    dependencies = {}
    root_dir = ctx.attr.root_dir
    out_dir = ctx.attr.out_dir
    for dep in transitive.to_list():
        if dep.project != (info.project_repo, info.project):
            errors.append("{} is of another project, whose directory in its repository is {}".format(dep.label, dep.project[1] or "the root"))
        elif dep.workspace == workspace:
            # Its sources are here. A test may depend on a workspace that
            # depends on this one, through a target of its own; both targets
            # give the declarations at one place.
            if (root_dir, out_dir) == ("", ""):
                root_dir, out_dir = dep.root_dir, dep.out_dir
            elif (root_dir, out_dir) != (dep.root_dir, dep.out_dir):
                errors.append("`root_dir` and `out_dir` are {} and {}, but {}, which gives the same workspace's declarations to a dependency, has {} and {}".format(repr(root_dir), repr(out_dir), dep.label, repr(dep.root_dir), repr(dep.out_dir)))
            continue
        elif dep.workspace in dependencies:
            if dependencies[dep.workspace].declarations != dep.declarations:
                errors.append("{} and {} both give the declarations of workspace {}".format(dependencies[dep.workspace].label, dep.label, dep.workspace))
        else:
            dependencies[dep.workspace] = dep

    # Another workspace's package.json that a source imports, or a
    # configuration it extends: a dependency's is there already.
    for relative, (_, file) in given_manifests.items():
        if relative != manifest_path and (relative.removesuffix("/package.json") if "/" in relative else ".") not in dependencies:
            data.append([relative, file])
    if not (srcs or test_srcs or errors):
        errors.append("neither `srcs` nor `test_srcs` gives a source")
    if errors:
        fail("{} cannot compile workspace {}:\n  - {}".format(ctx.label, workspace, "\n  - ".join(errors)))

    nodeinfo = ctx.toolchains[NODE_TOOLCHAIN_TYPE].nodeinfo
    if not nodeinfo.node:
        fail("yarn_declarations requires a file-backed Node.js toolchain, but the resolved one only provides the host path \"{}\"".format(nodeinfo.node_path))

    # A source that imports its own package.json sees all of it, and so do
    # dependents when it is one of `srcs`, since a declaration may name it.
    whole = {None: "none", "srcs": "both"}.get(given_manifests.get(manifest_path, (None, None))[0], "own")
    scratch = "_rules_yarn_declarations/{}/".format(ctx.label.name)
    own = ctx.actions.declare_file(scratch + "own.json")
    published = ctx.actions.declare_file(scratch + "published.json")
    manifest_args = ctx.actions.args()
    manifest_args.add_all([ctx.file._manifest, info.manifests[manifest_path], own, published, whole])
    manifest_args.add_all([root_dir, out_dir])
    ctx.actions.run(
        executable = nodeinfo.node,
        arguments = [manifest_args],
        inputs = [ctx.file._manifest, info.manifests[manifest_path]],
        outputs = [own, published],
        mnemonic = "YarnDeclarationsManifest",
        progress_message = "Reading the entry points of {} for %{{label}}".format(workspace),
        execution_requirements = {"supports-path-mapping": ""},
        toolchain = NODE_TOOLCHAIN_TYPE,
    )

    declarations = ctx.actions.declare_directory(ctx.label.name)
    javascript = ctx.actions.declare_directory(ctx.label.name + "_javascript") if ctx.attr.javascript else None
    config = {
        "dependencies": [{"outDir": d.out_dir, "rootDir": d.root_dir, "workspace": d.workspace} for d in dependencies.values()],
        "direct": [d[YarnDeclarationsInfo].workspace for d in ctx.attr.deps],
        "manifestGiven": whole == "both",
        "outDir": out_dir,
        "prefix": info.prefix,
        "rootDir": root_dir,
        "tsconfig": tsconfig,
        "workspace": workspace,
    }
    ctx.actions.run(
        executable = nodeinfo.node,
        arguments = [ctx.file._driver.path] + driver_arguments(
            ctx,
            config,
            info.installed,
            info.links,
            {"declarations": declarations} | ({"javascript": javascript} if javascript else {}),
            {
                "data": data,
                "dependencyDeclarations": [[d.workspace, d.declarations] for d in dependencies.values()],
                "globals": global_files,
                "manifests": [[manifest_path, own]] + [
                    [("" if d.workspace == "." else d.workspace + "/") + "package.json", d.manifest]
                    for d in dependencies.values()
                ],
                "srcs": srcs,
                "testSrcs": test_srcs,
            },
        ),
        inputs = depset(
            [ctx.file._driver, ctx.file._manifest, ctx.file._run_driver, ctx.file._run_plugin, own] +
            [file for _, file in srcs + test_srcs + global_files + data] +
            [f for d in dependencies.values() for f in [d.declarations, d.manifest]],
            transitive = [info.installed],
        ),
        outputs = [declarations] + ([javascript] if javascript else []),
        # Nothing of the host's environment (StarlarkActionFactoryApi.run,
        # Bazel 9.2.0).
        env = {},
        mnemonic = "YarnDeclarations",
        progress_message = "Compiling the declarations of {} for %{{label}}".format(workspace),
        execution_requirements = {"block-network": "", "supports-path-mapping": ""},
        toolchain = NODE_TOOLCHAIN_TYPE,
    )
    this = struct(
        declarations = declarations,
        label = ctx.label,
        manifest = published,
        out_dir = out_dir,
        project = (info.project_repo, info.project),
        root_dir = root_dir,
        workspace = workspace,
    )
    return [
        DefaultInfo(files = depset([declarations])),
        OutputGroupInfo(javascript = depset([javascript] if javascript else [])),
        YarnDeclarationsInfo(
            declarations = declarations,
            javascript = javascript,
            manifest = published,
            transitive = depset([this], transitive = [transitive], order = "postorder"),
            workspace = workspace,
        ),
    ]

yarn_declarations = rule(
    implementation = _yarn_declarations_impl,
    doc = "Type-checks a workspace with the TypeScript it resolves and gives its declarations as one directory. A workspace it depends on is seen through that workspace's own declarations, never its sources, so an edit that leaves a workspace's declarations as they were recompiles no dependent.",
    attrs = {
        "data": attr.label_list(
            allow_files = True,
            doc = "Further inputs at their paths in the project, compiled only if a source reaches them: the files `tsconfig` extends, JSON that dependents need not see, or a `link:` directory's.",
        ),
        "deps": attr.label_list(
            providers = [YarnDeclarationsInfo],
            doc = "The `yarn_declarations` of each workspace this one imports. An import of a workspace left out fails.",
        ),
        "globals": attr.label_list(
            allow_files = [".d.ts", ".d.mts", ".d.cts"],
            doc = "Declaration files that declare globals or modules for this compilation, from anywhere in the project. They are not among the declarations given: a dependent whose own compilation needs one names it too, as it would for a published package.",
        ),
        "javascript": attr.bool(
            doc = "Whether to emit JavaScript too, as a second directory in the `javascript` output group, which no dependent takes.",
        ),
        "out_dir": attr.string(
            doc = "Where in the workspace the declarations belong, relative to it: `dist` when its `package.json` names `dist/index.d.ts`. They are at that path in the directory given, and so is everything of `srcs` under `root_dir`. Empty, they are beside the sources they describe. This and `root_dir`, when both are empty, are those of another target of the same workspace among the dependencies.",
        ),
        "root_dir": attr.string(
            doc = "The directory of the workspace that `out_dir` stands for, relative to it, as TypeScript's `rootDir`: `src` when `src/index.ts` gives `dist/index.d.ts`. No file of `srcs` that TypeScript compiles may be outside it; one of `test_srcs` may.",
        ),
        "srcs": attr.label_list(
            allow_files = True,
            doc = "The workspace's sources, hand-written declarations and the JSON modules they import among them. Dependents see their declarations, and every JSON file. The `package.json`, needed only when a source imports it, makes every edit of it compile again.",
        ),
        "test_srcs": attr.label_list(
            allow_files = True,
            doc = "Sources that are type-checked with `srcs` but whose declarations are left out, so that editing one changes nothing for a dependent.",
        ),
        "tsconfig": attr.label(
            allow_single_file = True,
            mandatory = True,
            doc = "The TypeScript configuration, whose `compilerOptions` apply. The files compiled are `srcs` and `test_srcs`, whatever it includes or excludes, and the rule sets what is emitted and where.",
        ),
        "workspace": attr.label(
            mandatory = True,
            providers = [YarnRunWorkspaceInfo],
            doc = "The workspace's target from `yarn.install`: `@<install>//:<workspace>/workspace`, or `@<install>//:workspace` for the root. Its installed packages are inputs; its `sources` are not.",
        ),
        "_driver": attr.label(allow_single_file = True, default = Label(":declarations.js")),
        "_manifest": attr.label(allow_single_file = True, default = Label(":manifest.js")),
        # One platform for both toolchains: with a group for each, that of Node.js
        # may be Windows (https://bazel.build/versions/9.2.0/extending/auto-exec-groups).
        "_use_auto_exec_groups": attr.bool(default = False),
        "_run_driver": attr.label(allow_single_file = True, default = Label("//yarn/private/run:driver.js")),
        "_run_plugin": attr.label(allow_single_file = True, default = Label("//yarn/private/run:plugin.cjs")),
    },
    # Of the rule itself, since a target's `exec_compatible_with` does not reach an
    # exec group (https://bazel.build/versions/9.2.0/reference/be/common-definitions).
    toolchains = [NODE_TOOLCHAIN_TYPE, _POSIX],
)
