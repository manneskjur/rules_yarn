"""Build a focused Yarn dependency archive with the execution toolchains."""

_NODE = Label("@rules_nodejs//nodejs:toolchain_type")
_TAR = Label("@tar.bzl//tar/toolchain:type")

OfflineProductionInputsInfo = provider(
    doc = "The pinned project and Yarn cache used by an offline archive action.",
    fields = {
        "files": "Mapping from staging path to input file.",
        "plugins": "Project-relative paths to the project's Yarn plugins.",
        "requests": "Mapping from request URL to its pinned response file.",
    },
)

def _inputs_impl(ctx):
    files = {
        "project/" + relative: target.files.to_list()[0]
        for target, relative in ctx.attr.project.items()
    }
    files.update({"cache/" + file.basename: file for file in ctx.files.cache})
    files["settings.yml"] = ctx.file.settings
    return [OfflineProductionInputsInfo(
        files = files,
        plugins = ctx.attr.plugins,
        requests = {
            url: target.files.to_list()[0]
            for target, url in ctx.attr.requests.items()
        },
    )]

offline_production_inputs = rule(
    implementation = _inputs_impl,
    attrs = {
        "cache": attr.label_list(allow_files = True),
        "plugins": attr.string_list(),
        "project": attr.label_keyed_string_dict(allow_files = True),
        "requests": attr.label_keyed_string_dict(allow_files = True),
        "settings": attr.label(allow_single_file = True, mandatory = True),
    },
)

def _archive_impl(ctx):
    inputs = ctx.attr.install[OfflineProductionInputsInfo]
    files = dict(inputs.files)
    manifests = {}
    for target, relative in ctx.attr.manifests.items():
        path = "project/" + relative
        if path not in files or not path.endswith("/package.json"):
            fail("Yarn manifest override has no workspace manifest at {}".format(relative))
        overrides = target.files.to_list()
        if len(overrides) != 1 or path in manifests:
            fail("Provide exactly one file for the Yarn manifest override at {}".format(relative))
        manifests[path] = overrides[0]

    axes = ["os", "cpu"] + (["libc"] if ctx.attr.architectures.get("os") == ["linux"] else [])
    for axis in axes:
        values = ctx.attr.architectures.get(axis, [])
        if len(values) != 1 or values[0] == "current":
            fail("yarn_production_archive requires one explicit {} value".format(axis))

    toolchains = ctx.exec_groups["archive"].toolchains
    node = toolchains[_NODE].nodeinfo.node
    if not node:
        fail("yarn_production_archive requires a file-backed Node.js toolchain")
    tar_toolchain = toolchains[_TAR]
    tar = tar_toolchain.tarinfo
    config = ctx.actions.declare_file(ctx.label.name + ".json")
    ctx.actions.write(config, json.encode({
        "architectures": ctx.attr.architectures,
        "files": {name: file.path for name, file in files.items()},
        "manifests": {name: file.path for name, file in manifests.items()},
        "plugins": inputs.plugins,
        "production": ctx.attr.production,
        "requests": {url: file.path for url, file in inputs.requests.items()},
        "rulesPlugin": ctx.file._plugin.path,
        "tar": tar.binary.path,
        "workspaces": ctx.attr.workspaces,
        "yarn": ctx.file.yarn.path,
    }))
    archive = ctx.actions.declare_file(ctx.label.name + ".tar.gz")
    ctx.actions.run(
        executable = node,
        arguments = [ctx.file._driver.path, config.path, archive.path],
        inputs = depset(
            list(files.values()) + list(manifests.values()) + list(inputs.requests.values()) + [config, ctx.file.yarn, ctx.file._driver, ctx.file._plugin],
            transitive = [tar_toolchain.default.files],
        ),
        tools = [tar.binary],
        outputs = [archive],
        env = tar.default_env,
        mnemonic = "YarnProductionArchive" if ctx.attr.production else "YarnDevelopmentArchive",
        execution_requirements = {"block-network": "1"},
        exec_group = "archive",
    )
    return [DefaultInfo(files = depset([archive]))]

yarn_production_archive = rule(
    implementation = _archive_impl,
    doc = "Runs Yarn focus offline and archives the linked dependency paths. Development dependencies are excluded by default.",
    attrs = {
        "architectures": attr.string_list_dict(mandatory = True, doc = "Yarn supported architectures for this archive. Set os and cpu to the target platform and libc for Linux."),
        "install": attr.label(mandatory = True, providers = [OfflineProductionInputsInfo], doc = "The install repository's production_inputs target."),
        "manifests": attr.label_keyed_string_dict(allow_files = True, doc = "Optional projected manifests, keyed by label with project-relative path as the value. Projections can only remove declared dependencies."),
        "production": attr.bool(default = True, doc = "Set to False to include development dependencies in the focused closure."),
        "workspaces": attr.string_list(doc = "Workspace package names to focus. Defaults to all workspaces."),
        "yarn": attr.label(mandatory = True, allow_single_file = True, doc = "Pinned Yarn JavaScript release bundle."),
        "_driver": attr.label(default = Label(":offline_production.js"), allow_single_file = True),
        "_plugin": attr.label(default = Label(":plugin.cjs"), allow_single_file = True),
    },
    exec_groups = {"archive": exec_group(toolchains = [_NODE, _TAR])},
)
