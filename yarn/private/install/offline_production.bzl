"""Build a focused Yarn dependency archive with the execution toolchains."""

_NODE = Label("@rules_nodejs//nodejs:toolchain_type")
_POSIX = Label("//yarn/private/posix:toolchain_type")
_TAR = Label("@tar.bzl//tar/toolchain:type")

OfflineProductionInputsInfo = provider(
    doc = "The pinned project and Yarn cache used by an offline archive action.",
    fields = {
        "architectures": "The platforms the install has packages for, each `<os>-<cpu>`, with `-<libc>` where the install names one.",
        "cache": "Files of Yarn's cache that the action makes none of itself: those of patched packages.",
        "tarballs": "Mapping from the name of each cache file the action makes to a struct of the package's `tarball`, `locator`, and `checksum`, `none` for none.",
        "zip_worker": "The file of `@yarnpkg/core` with which Yarn makes a cache file from a tarball.",
        "conditional": "Mapping from the name of a cache file only some platforms use to theirs, as in `architectures`.",
        "graph": "Which cache files each workspace's dependencies need, as the install's Yarn resolved them (plugin.cjs, `cacheGraph`).",
        "manifest_fields": "Fields of package.json kept besides those an install reads.",
        "manifests": "The project-relative path of each workspace's `package.json`.",
        "plugins": "Project-relative paths to the project's Yarn plugins.",
        "project": "Mapping from project-relative path to input file.",
        "requests": "Mapping from request URL to its pinned response file.",
        "settings": "The settings the install carries from `.yarnrc.yml`.",
        "yarn": "The bundle of the Yarn the install ran, which makes the archive.",
        "whole_manifests": "Those of `manifests` that `project` gives whole, for the plugins that read them.",
    },
)

def _inputs_impl(ctx):
    tarballs = {}
    for target, name in ctx.attr.tarballs.items():
        locator, checksum = ctx.attr.made[name]
        tarballs[name] = struct(checksum = checksum, locator = locator, tarball = target.files.to_list()[0])
    return [OfflineProductionInputsInfo(
        architectures = ctx.attr.architectures,
        cache = ctx.files.cache,
        conditional = ctx.attr.conditional,
        graph = json.decode(ctx.attr.graph),
        manifest_fields = ctx.attr.manifest_fields,
        manifests = ctx.attr.manifests,
        plugins = ctx.attr.plugins,
        project = {relative: target.files.to_list()[0] for target, relative in ctx.attr.project.items()},
        requests = {url: target.files.to_list()[0] for target, url in ctx.attr.requests.items()},
        settings = ctx.file.settings,
        tarballs = tarballs,
        yarn = ctx.file.yarn,
        zip_worker = ctx.file.zip_worker,
        whole_manifests = ctx.attr.whole_manifests,
    )]

offline_production_inputs = rule(
    implementation = _inputs_impl,
    attrs = {
        "architectures": attr.string_list(),
        "cache": attr.label_list(allow_files = True),
        "conditional": attr.string_list_dict(),
        "graph": attr.string(mandatory = True),
        "made": attr.string_list_dict(doc = "Name of a cache file the action makes to the package's locator, and the checksum yarn.lock records for it, or `none`."),
        "manifest_fields": attr.string_list(),
        "manifests": attr.string_list(),
        "plugins": attr.string_list(),
        "project": attr.label_keyed_string_dict(allow_files = True),
        "requests": attr.label_keyed_string_dict(allow_files = True),
        "settings": attr.label(allow_single_file = True, mandatory = True),
        "tarballs": attr.label_keyed_string_dict(allow_files = [".tgz"], doc = "Pinned tarball to the name of the cache file made from it."),
        "zip_worker": attr.label(allow_single_file = True, mandatory = True),
        "whole_manifests": attr.string_list(),
        "yarn": attr.label(allow_single_file = True, mandatory = True),
    },
)

def _target(ctx, constraints, what):
    for constraint, name in constraints.items():
        if ctx.target_platform_has_constraint(constraint[platform_common.ConstraintValueInfo]):
            return name
    fail("{}: the target platform has no {} that Yarn has a name for; it needs one of {}".format(
        ctx.label,
        what,
        ", ".join([str(constraint.label) for constraint in constraints]),
    ))

def _reach(packages, start, following):
    """The positions reached from some, as a dict.

    Args:
      packages: the graph's `packages`.
      start: the positions to start from.
      following: the function that gives a package's next positions.
    """
    seen = {}
    level = start
    for _ in range(len(packages) + 1):
        next_level = []
        for position in level:
            if position in seen:
                continue
            seen[position] = True
            next_level.extend(following(packages[position]))
        if not next_level:
            break
        level = next_level
    return seen

def _named(graph, workspaces):
    """The positions of an archive's workspaces."""
    return [graph["workspaces"][w] for w in workspaces or graph["workspaces"] if w in graph["workspaces"]]

def _kept(package, production):
    """The positions of the workspaces `yarn workspaces focus` keeps with one."""
    return package.get("kept", []) + ([] if production else package.get("keptDevelopment", []))

def refused_dependencies(graph, workspaces, production, overridden):
    """What an archive of some workspaces needs and the install could not prepare.

    `yarn workspaces focus` keeps the named workspaces and those their manifests
    ask for, and empties the others' manifests. A manifest that `manifests`
    replaces may leave any dependency out, and only the action reads it: what it
    alone may ask for is not reported here, and Yarn refuses it there.

    Args:
      graph: the inputs' `graph`.
      workspaces: the workspaces' names; none stands for all of them.
      production: whether the workspaces' development dependencies are left out.
      overridden: the paths of the manifests the archive replaces.

    Returns:
      Pairs of a manifest's path and what was refused of its workspace.
    """

    def kept(package):
        return _kept(package, production)

    def surely_kept(package):
        return [] if package["manifest"] in overridden else kept(package)

    named = _named(graph, workspaces)
    may_keep = _reach(graph["packages"], named, kept)
    keeps = _reach(graph["packages"], named, surely_kept)
    found = []
    for position in graph["workspaces"].values():
        package = graph["packages"][position]
        if position not in may_keep:
            found.extend([(package["manifest"], one) for one in package["refusedEmpty"]])
        elif production and position in keeps and package["manifest"] not in overridden:
            found.extend([(package["manifest"], one) for one in package["refused"]])
    return found

def _needed(graph, workspaces, production, overridden):
    """The names of the cache files an archive of some workspaces needs.

    Args:
      graph: the inputs' `graph`.
      workspaces: the workspaces' names; none stands for all of them, as it
        does for the archive. One the project does not have is left for Yarn to
        refuse.
      production: whether the workspaces' development dependencies are left out.
      overridden: the paths of the manifests the archive replaces. One may leave
        out the entry that makes a dependency optional, so none of its workspace
        is taken for one.

    Returns:
      The names of all, and of those Yarn may take whatever the platform, which
      are all it does and can be more: those reached by no optional dependency
      from a workspace the archive keeps, even one kept through an optional
      dependency, since Yarn starts from each. Each as a dict.
    """

    def following(package):
        return package["dependencies"] + ([] if production else package.get("development", []))

    def required(package):
        if package.get("manifest") in overridden:
            return following(package)
        optional = package.get("optional", [])
        found = [p for p in package["dependencies"] if p not in optional]
        if not production:
            optional = package.get("optionalDevelopment", [])
            found = found + [p for p in package.get("development", []) if p not in optional]
        return found

    packages = graph["packages"]
    named = _named(graph, workspaces)
    kept = _reach(packages, named, lambda package: _kept(package, production))

    # What `packageExtensions` gives each workspace, kept or not.
    emptied = []
    emptied_required = []
    for position in graph["workspaces"].values():
        package = packages[position]
        emptied.extend(package["emptied"])
        emptied_required.extend([p for p in package["emptied"] if package["manifest"] in overridden or p not in package["optionalEmptied"]])
    return struct(
        all = {packages[position]["file"]: True for position in _reach(packages, emptied + named, following)},
        whatever_platform = {packages[position]["file"]: True for position in _reach(packages, emptied_required + kept.keys(), required)},
    )

def _archive_impl(ctx):
    inputs = ctx.attr.install[OfflineProductionInputsInfo]
    manifests = {}
    for target, relative in ctx.attr.manifests.items():
        if relative not in inputs.manifests:
            fail("Yarn manifest override has no workspace manifest at {}".format(relative))
        overrides = target.files.to_list()
        if len(overrides) != 1 or relative in manifests:
            fail("Provide exactly one file for the Yarn manifest override at {}".format(relative))
        manifests[relative] = overrides[0]

    # The archive is for the platform it is built for, so that a transition
    # gives its own. No constraint of @platforms names a libc.
    os = _target(ctx, ctx.attr._os, "operating system")
    cpu = _target(ctx, ctx.attr._cpu, "CPU")
    if (os == "linux") != (ctx.attr.libc != ""):
        fail("{}: `libc` is {}, and the target platform is {}; {}".format(
            ctx.label,
            repr(ctx.attr.libc),
            os,
            "name the libc the archive is for, `glibc` or `musl`" if os == "linux" else "only Linux has one to name",
        ))
    platform = "{}-{}".format(os, cpu)
    for_platform = [platform + "-" + ctx.attr.libc] if ctx.attr.libc else [platform, platform + "-glibc", platform + "-musl"]
    if not [name for name in for_platform if name in inputs.architectures]:
        fail("{}: the archive is for {}, and {} has packages for {} only; add it to the install's `supported_architectures`".format(
            ctx.label,
            for_platform[0],
            ctx.attr.install.label,
            ", ".join(inputs.architectures),
        ))
    refused = refused_dependencies(inputs.graph, ctx.attr.workspaces, ctx.attr.production, manifests)
    if refused:
        fail("\n".join(["{}: the archive needs {}, a dependency {}, which the install could not prepare: {}".format(
            ctx.label,
            one["dependency"],
            "`packageExtensions` gives the workspace of {}".format(manifest) if one["extension"] else "in {}".format(manifest),
            one["why"],
        ) for manifest, one in refused]))
    needed = _needed(inputs.graph, ctx.attr.workspaces, ctx.attr.production, manifests)

    def takes(name):
        return name in needed.all and (
            name not in inputs.conditional or
            name in needed.whatever_platform or
            [one for one in inputs.conditional[name] if one in for_platform]
        )

    cache = [file for file in inputs.cache if takes(file.basename)]
    tarballs = {name: one for name, one in inputs.tarballs.items() if takes(name)}

    toolchains = ctx.exec_groups["archive"].toolchains
    node = toolchains[_NODE].nodeinfo.node
    if not node:
        fail("yarn_production_archive requires a file-backed Node.js toolchain")

    # An override may be a whole package.json; what the project's own was
    # projected to, it is too, in an action of its own, so that an edit of any
    # other field makes no archive again. Where the project's own is whole, for
    # the plugins that read it, so is the override.
    for index, (path, whole) in enumerate(manifests.items()):
        if path in inputs.whole_manifests:
            continue
        projected = ctx.actions.declare_file("_rules_yarn_archive/{}/{}.json".format(ctx.label.name, index))
        args = ctx.actions.args()
        args.add_all([ctx.file._project, whole, projected])
        args.add_all(inputs.manifest_fields)
        ctx.actions.run(
            executable = node,
            arguments = [args],
            inputs = [ctx.file._project, whole],
            outputs = [projected],
            mnemonic = "YarnProjectManifest",
            execution_requirements = {"supports-path-mapping": "1"},
            exec_group = "archive",
        )
        manifests[path] = projected
    tar_toolchain = toolchains[_TAR]
    tar = tar_toolchain.tarinfo
    archive = ctx.actions.declare_file(ctx.label.name + ".tar.gz")

    # Each file is an argument of its own, never text made from its path, so
    # that Bazel can give the action the same command line in every
    # configuration (`supports-path-mapping`).
    args = ctx.actions.args()
    args.set_param_file_format("multiline")
    args.use_param_file("@%s", use_always = True)
    args.add("--output", archive)
    args.add("--yarn", inputs.yarn)
    args.add("--tar", tar.binary)
    args.add("--plugin", ctx.file._plugin)
    args.add("--settings", inputs.settings)
    args.add("--os", os)
    args.add("--cpu", cpu)
    if ctx.attr.libc:
        args.add("--libc", ctx.attr.libc)
    if not ctx.attr.production:
        args.add("--development")
    args.add_all(ctx.attr.workspaces, before_each = "--workspace")
    args.add_all(inputs.plugins, before_each = "--project-plugin")
    args.add_all(inputs.manifests, before_each = "--workspace-manifest")
    args.add_all(cache, before_each = "--cache")
    args.add("--zip-worker", inputs.zip_worker)
    for name, one in tarballs.items():
        args.add("--tarball", name)
        args.add_all([one.tarball, one.locator, one.checksum])
    for flag, files in [("--project", inputs.project), ("--manifest", manifests), ("--request", inputs.requests)]:
        for name, file in files.items():
            args.add(flag, name)
            args.add(file)

    ctx.actions.run(
        executable = node,
        arguments = [ctx.file._driver.path, args],
        inputs = depset(
            cache + [one.tarball for one in tarballs.values()] + [inputs.zip_worker] + inputs.project.values() + manifests.values() + inputs.requests.values() + ctx.files._modules + [inputs.settings, inputs.yarn, ctx.file._driver, ctx.file._plugin],
            transitive = [tar_toolchain.default.files],
        ),
        tools = [tar.binary],
        outputs = [archive],
        env = tar.default_env,
        mnemonic = "YarnProductionArchive" if ctx.attr.production else "YarnDevelopmentArchive",
        progress_message = "Archiving the dependencies of %{label}",
        execution_requirements = {"block-network": "1", "supports-path-mapping": "1"},
        exec_group = "archive",
    )
    return [DefaultInfo(files = depset([archive]))]

yarn_production_archive = rule(
    implementation = _archive_impl,
    doc = "Runs `yarn workspaces focus` offline, with lifecycle scripts disabled, and archives the `node_modules` directories Yarn's `node-modules` linker writes, for the target platform. See the README's \"Offline production archives\".",
    attrs = {
        "install": attr.label(mandatory = True, providers = [OfflineProductionInputsInfo], doc = "The `:production_inputs` target of an install with `production_cache = True`. Its `supported_architectures` must include the target platform."),
        "libc": attr.string(values = ["", "glibc", "musl"], doc = "The libc of a Linux target, which must be named, since no constraint of `@platforms` says it. The operating system and CPU are the target platform's."),
        "manifests": attr.label_keyed_string_dict(allow_files = True, doc = "Manifests to use in place of the project's, each a target giving one file, to the project-relative path of the `package.json` it replaces. Only the fields an install reads and those in its `manifest_fields` count, and there one may only leave dependencies out; any other difference fails the build. Where the install reads the workspace's `package.json` whole, for the project's Yarn plugins, every field counts."),
        "production": attr.bool(default = True, doc = "Whether development dependencies are left out."),
        "workspaces": attr.string_list(doc = "Workspaces to archive the dependencies of, by package name. Empty, all of them."),
        # The constraints of platforms 1.1.0 that Node.js 24 documents a name
        # for (https://nodejs.org/docs/latest-v24.x/api/process.html,
        # `process.arch` and `process.platform`), which is what a package's
        # `cpu` and `os` give. Those of mips say no byte order, and Node.js's
        # names do. `nixos` and `chromiumos` are left out: a program for
        # another Linux need not run there.
        "_cpu": attr.label_keyed_string_dict(default = {
            Label("@platforms//cpu:aarch32"): "arm",
            Label("@platforms//cpu:aarch64"): "arm64",
            Label("@platforms//cpu:armv6"): "arm",
            Label("@platforms//cpu:armv7"): "arm",
            Label("@platforms//cpu:i386"): "ia32",
            Label("@platforms//cpu:loongarch64"): "loong64",
            Label("@platforms//cpu:ppc64le"): "ppc64",
            Label("@platforms//cpu:riscv64"): "riscv64",
            Label("@platforms//cpu:s390x"): "s390x",
            Label("@platforms//cpu:x86_32"): "ia32",
            Label("@platforms//cpu:x86_64"): "x64",
        }),
        "_driver": attr.label(default = Label(":offline_production.js"), allow_single_file = True),
        "_os": attr.label_keyed_string_dict(default = {
            Label("@platforms//os:aix"): "aix",
            Label("@platforms//os:android"): "android",
            Label("@platforms//os:freebsd"): "freebsd",
            Label("@platforms//os:linux"): "linux",
            Label("@platforms//os:openbsd"): "openbsd",
            Label("@platforms//os:osx"): "darwin",
            Label("@platforms//os:windows"): "win32",
        }),
        "_project": attr.label(default = Label(":project.js"), allow_single_file = True),
        "_plugin": attr.label(default = Label(":plugin.cjs"), allow_single_file = True),
        "_modules": attr.label_list(default = [Label(":cache.js"), Label(":check.js"), Label(":scripts.js"), Label(":unpack.js")], allow_files = True),
    },
    exec_groups = {"archive": exec_group(toolchains = [_NODE, _POSIX, _TAR])},
)
