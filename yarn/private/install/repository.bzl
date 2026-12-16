"""Repository rule that installs a Yarn project's locked dependencies."""

visibility(["//yarn/..."])

_NODE = {
    "darwin_amd64": Label("@nodejs_darwin_amd64//:bin/nodejs/bin/node"),
    "darwin_arm64": Label("@nodejs_darwin_arm64//:bin/nodejs/bin/node"),
    "linux_amd64": Label("@nodejs_linux_amd64//:bin/nodejs/bin/node"),
    "linux_arm64": Label("@nodejs_linux_arm64//:bin/nodejs/bin/node"),
}

# The host's bsdtar from tar.bzl, which the driver runs to decide whether a
# package can be built from its tarball; repository rules cannot resolve
# toolchains, so rules_js reaches the same repositories by name
# (npm/private/npm_import.bzl).
_BSDTAR = {
    "darwin_amd64": Label("@bsd_tar_toolchains_darwin_amd64//:tar"),
    "darwin_arm64": Label("@bsd_tar_toolchains_darwin_arm64//:tar"),
    "linux_amd64": Label("@bsd_tar_toolchains_linux_amd64//:tar"),
    "linux_arm64": Label("@bsd_tar_toolchains_linux_arm64//:tar"),
}

_PROGRAMS = [
    Label("//yarn/private/install:archive.js"),
    Label("//yarn/private/install:builds.js"),
    Label("//yarn/private/install:check.js"),
    Label("//yarn/private/install:driver.js"),
    Label("//yarn/private/install:extract.js"),
    Label("//yarn/private/install:layout.js"),
    Label("//yarn/private/install:plugin.cjs"),
    Label("//yarn/private/install:production.js"),
    Label("//yarn/private/install:state.js"),
    Label("//yarn/private/install:syml.js"),
    Label("//yarn/private/install:yarnrc.js"),
]

_JS_YAML = Label("@js_yaml//:index.js")

def _host(repository_ctx):
    name = repository_ctx.os.name.lower()
    arch = repository_ctx.os.arch.lower()
    os = "linux" if name.startswith("linux") else "darwin" if name.startswith("mac os") else None
    cpu = {"aarch64": "arm64", "amd64": "amd64", "arm64": "arm64", "x86_64": "amd64"}.get(arch)
    if not os or not cpu:
        fail("yarn.install cannot run on this host ({}, {}): installation runs on Linux and macOS, on x86-64 and ARM64.".format(name, arch))
    return "{}_{}".format(os, cpu)

def _project_path(label, root):
    """The path of `label` relative to the project root, the package of package.json."""
    full = "{}/{}".format(label.package, label.name) if label.package else label.name
    if root.package == "":
        relative = full
    elif full.startswith(root.package + "/"):
        relative = full[len(root.package) + 1:]
    else:
        fail("{} is not inside the project at {}".format(label, root))

    # Label.repo_name, not the deprecated Label.workspace_name (Bazel 8.3.0,
    # src/main/java/com/google/devtools/build/lib/cmdline/Label.java).
    if label.repo_name != root.repo_name:
        fail("{} is not in the same repository as {}".format(label, root))
    return relative

def _copy(repository_ctx, label, destination):
    """A copy of a file into the repository, whose content is a recorded input.

    A copy, not a link: a link would name the file's path in the main
    repository or the output base, which the repository contents cache cannot
    carry to another one.
    """
    _copy_path(repository_ctx, repository_ctx.path(label), destination)

def _copy_path(repository_ctx, path, destination):
    repository_ctx.watch(path)
    repository_ctx.file(destination, repository_ctx.read(path), executable = False)

# A character that makes a segment of a workspace pattern something other than
# a literal name to the glob Yarn expands it with (fast-glob, through
# `Workspace.setup`): wildcards, classes, braces, extended globs, negation and
# escapes. Taking one for magic where the glob would not only watches more.
_GLOB_MAGIC = ["*", "?", "[", "]", "{", "}", "(", ")", "!", "+", "@", "\\"]

# Directories Yarn's workspace glob never enters: `Workspace.setup` expands
# the patterns with `ignore: ["**/node_modules", "**/.git", "**/.yarn"]`
# (Yarn 4.18.0). Nothing below one can be a workspace, so the walk below does
# not enter one either: our own reading of Yarn's, which publishes none.
_NOT_ENTERED = ["node_modules", ".git", ".yarn"]

def _is_magic(segment):
    for c in _GLOB_MAGIC:
        if c in segment:
            return True
    return False

def _watch_reach(repository_ctx, source, workspace, pattern):
    """Watches every place where a change could change what `pattern` matches.

    Which directories a glob reaches is decided by the glob, which Yarn does
    not publish; this over-approximates it from the pattern's shape alone.
    The literal segments before the first glob segment are its base, which is
    watched for existence. From there, each directory a glob segment could
    enter has its listing watched (`readdir(watch = "yes")`: names only, not
    contents), down to as many levels as the pattern has segments, every level
    under a `**`; a literal segment is followed without listing its parent,
    unless the pattern has braces or groups, which can hold `/`, and so are
    taken for globs throughout. Each directory the pattern could match has its
    `package.json` watched, existing or not. A symbolic link is not followed:
    a workspace Yarn reaches only through one is not among the `package.json`
    files returned, and is refused for that.

    Args:
        repository_ctx: The repository context.
        source: The project's directory in its checkout.
        workspace: The declaring workspace's directory relative to the
            project, `.` for the root.
        pattern: One entry of its manifest's `workspaces`.

    Returns:
        A tuple of an error message or None, and the `package.json` paths,
        relative to the project, whose appearance the watches would notice.
    """
    if pattern.startswith("!"):
        # A negated pattern only takes matches away, which the positive
        # patterns' watches already cover.
        return None, []
    if pattern.startswith("/"):
        return "the workspace {} has the absolute workspaces pattern {}; the install builds only the project's own files".format(workspace, repr(pattern)), []
    base = [] if workspace == "." else workspace.split("/")
    segments = [s for s in pattern.split("/") if s not in ["", "."]]
    rest = []
    for i, segment in enumerate(segments):
        if _is_magic(segment):
            rest = segments[i:]
            break
        if segment == "..":
            if not base:
                return "the workspaces pattern {} of the workspace {} reaches outside the project; the install builds only the project's own files".format(repr(pattern), workspace), []
            base.pop()
        else:
            base.append(segment)
    if ".." in rest:
        return "the workspaces pattern {} of the workspace {} goes up after a glob, which the install cannot watch".format(repr(pattern), workspace), []
    grouped = False
    for c in ["{", "}", "(", ")"]:
        if c in pattern:
            grouped = True
    unbounded = False
    for segment in rest:
        if "**" in segment:
            unbounded = True

    start = source
    for segment in base:
        start = start.get_child(segment)
    candidates = []

    # Each entry: the directory, its path relative to the project, and the
    # index in `rest` of the segment its children would match. Starlark has no
    # unbounded loop, so the bound is one no project's tree reaches.
    queue = [(start, "/".join(base) or ".", 0, None)]
    for _ in range(10000000):
        if not queue:
            break
        directory, relative, index, parent = queue.pop()
        leaf = unbounded or grouped or index == len(rest)
        if leaf:
            repository_ctx.watch(directory.get_child("package.json"))
            candidates.append(("" if relative == "." else relative + "/") + "package.json")
        if not directory.exists:
            # Watched for appearing, which a listing above may not see.
            repository_ctx.watch(directory)
            continue
        if not directory.is_dir:
            continue
        real = str(directory.realpath)
        if parent != None and real != parent + "/" + directory.basename:
            # A symbolic link, or under one.
            continue
        if not unbounded and index == len(rest):
            continue
        if not unbounded and not grouped and not _is_magic(rest[index]):
            child = directory.get_child(rest[index])
            queue.append((child, ("" if relative == "." else relative + "/") + rest[index], index + 1, real))
            continue
        for child in directory.readdir(watch = "yes"):
            if child.basename in _NOT_ENTERED or not child.is_dir:
                continue
            queue.append((child, ("" if relative == "." else relative + "/") + child.basename, index if unbounded else index + 1, real))
    return None, candidates

def _discover_workspaces(repository_ctx, node, driver, plugin, yarn, source, paths):
    """The project's workspaces, from Yarn, each watched where it could change.

    Yarn discovers them in the checkout (driver.js, `workspaces`). Each
    workspace's manifest is a recorded input, and so is every place where a
    workspace could appear or disappear (`_watch_reach`), so that adding,
    removing, moving or editing a workspace fetches again.

    Returns:
        A tuple of errors and the workspace directories other than the root,
        sorted.
    """
    repository_ctx.file("workspaces_config.json", json.encode({
        "out": str(repository_ctx.path(".")),
        "paths": paths,
        "plugin": str(plugin),
        "project": str(source),
        "yarn": str(yarn),
    }))
    _run(repository_ctx, node, [driver, "workspaces", "workspaces_config.json"], timeout = 600)
    discovered = json.decode(repository_ctx.read("workspaces.json"))
    repository_ctx.delete("workspaces_config.json")
    repository_ctx.delete("workspaces.json")
    if discovered["errors"]:
        return discovered["errors"], []
    errors = []
    reachable = {}
    for workspace in discovered["workspaces"]:
        for pattern in workspace["patterns"]:
            error, candidates = _watch_reach(repository_ctx, source, workspace["path"], pattern)
            if error:
                errors.append(error)
            for candidate in candidates:
                reachable[candidate] = True
    workspaces = []
    for workspace in discovered["workspaces"]:
        directory = workspace["path"]
        if directory == ".":
            continue
        if directory + "/package.json" not in reachable:
            errors.append("Yarn takes {} as a workspace, but the install cannot watch the directories it was found through (it is reached through a symbolic link or a pattern the install does not follow), so it would not see it change".format(directory))
            continue
        workspaces.append(directory)
    return errors, sorted(workspaces)

def _project_plugins(repository_ctx, node, driver, plugin, yarn, source, yarnrc, downloads, paths):
    """The plugins the project's `.yarnrc.yml` has Yarn load, from Yarn.

    Yarn reads them in the checkout (driver.js, `plugins`), with the file
    pinned for each external plugin's URL, whose checksum it checks. Each
    plugin's path in the checkout is watched, existing or not: a local
    plugin's file is an input, and a file appearing where an external plugin
    would be downloaded to makes it local.

    Returns:
        A tuple of errors and the plugins, in the file's order, each a dict
        with `path` (relative to the project), `given`, `kind` (`local` or
        `external`), `spec`, `checksum` and `source` (in the checkout).
    """
    repository_ctx.file("plugins_config.json", json.encode({
        "downloads": downloads,
        "out": str(repository_ctx.path(".")),
        "paths": paths,
        "plugin": str(plugin),
        "project": str(source),
        "yarn": str(yarn),
        "yarnrc": str(yarnrc) if yarnrc else None,
    }))
    _run(repository_ctx, node, [driver, "plugins", "plugins_config.json"], timeout = 600)
    read = json.decode(repository_ctx.read("plugins.json"))
    repository_ctx.delete("plugins_config.json")
    repository_ctx.delete("plugins.json")
    if read["errors"]:
        return read["errors"], []
    for entry in read["plugins"]:
        repository_ctx.watch(repository_ctx.path(entry["source"]))
    return [], read["plugins"]

def _stage_project_plugins(repository_ctx, node, driver, plugin, yarn, source, project, plugin_labels):
    """Stages the project's plugins whose kind is enabled, and refuses the rest.

    The plugins are read first with no download, which decides their kinds;
    then, when any is to be loaded from, or compared with, its pinned
    download, again with exactly those downloads, fetched now, whose
    checksums Yarn checks. A download no enabled plugin needs is never
    fetched.

    Returns:
        A tuple of errors and the staged plugins' paths in the project, in
        the file's order.
    """
    attr = repository_ctx.attr
    yarnrc = repository_ctx.path(attr.yarnrc) if attr.yarnrc else None
    paths = [
        [str(repository_ctx.path(".")), "<install repository>"],
        [str(repository_ctx.workspace_root), "<workspace>"],
        [str(plugin), "<rules_yarn plugin>"],
        [str(yarn), "<Yarn bundle>"],
    ]
    errors, listed = _project_plugins(repository_ctx, node, driver, plugin, yarn, source, yarnrc, {}, paths)
    if errors:
        return errors, []

    # An external plugin loads from its download when `external_plugins` is
    # on; a local one is compared with its spec's download when only
    # `external_plugins` is.
    needed = {}
    for entry in listed:
        uses = attr.external_plugins and (entry["kind"] == "external" or not attr.local_plugins)
        if uses and entry["spec"] and entry["spec"] in plugin_labels:
            needed[entry["spec"]] = str(repository_ctx.path(plugin_labels[entry["spec"]]))
    if needed:
        errors, listed = _project_plugins(repository_ctx, node, driver, plugin, yarn, source, yarnrc, needed, paths)
        if errors:
            return errors, []

    staged = []
    for entry in listed:
        if entry["kind"] == "local":
            # A file that is byte for byte the pinned download of its
            # entry's URL is that download, as Yarn leaves it in a
            # checkout, and so loads as an external plugin too.
            download = needed.get(entry["spec"]) if entry["spec"] else None
            if attr.local_plugins:
                _copy_path(repository_ctx, repository_ctx.path(entry["source"]), project + "/" + entry["path"])
            elif attr.external_plugins and download and repository_ctx.read(repository_ctx.path(entry["source"])) == repository_ctx.read(repository_ctx.path(download)):
                _copy_path(repository_ctx, repository_ctx.path(download), project + "/" + entry["path"])
            else:
                errors.append("the project's .yarnrc.yml loads the Yarn plugin {} from a file in the project, which the install loads only with `local_plugins = True`{}".format(
                    entry["given"],
                    ", or with `external_plugins = True` when the file is the download the pin file pins for {}".format(entry["spec"]) if entry["spec"] else "",
                ))
                continue
        else:
            if not attr.external_plugins:
                errors.append("the project's .yarnrc.yml loads the Yarn plugin {}, which is not in the project and Yarn would download from {}; the install loads it only with `external_plugins = True`".format(entry["given"], entry["spec"]))
                continue
            if entry["spec"] not in needed:
                errors.append("the pin file pins no download of the Yarn plugin {} from {}; run `bazel run @{}//:pin`".format(entry["given"], entry["spec"], attr.install_name))
                continue
            _copy_path(repository_ctx, repository_ctx.path(needed[entry["spec"]]), project + "/" + entry["path"])
        staged.append(entry["path"])
    return errors, staged

def _plugin_input(label, root):
    """The path in the project of a `plugin_inputs` file, or a list holding why it is refused."""
    full = _workspace_path(label)
    if label.repo_name != root.repo_name or (root.package and not full.startswith(root.package + "/")):
        return ["`plugin_inputs` names {}, which is not inside the project at {}; the install stages only the project's own files".format(label, root)]
    return full[len(root.package) + 1:] if root.package else full

def _run(repository_ctx, node, arguments, timeout):
    # Nothing from Bazel's environment reaches the driver; it gives Yarn an
    # environment of its own. Its temporary directory is inside the
    # repository, which the driver requires: the host's, `/tmp` with TMPDIR
    # cleared, is a path the install could carry into its tree.
    environment = {name: None for name in repository_ctx.os.environ}
    tmp = repository_ctx.path("_tmp")
    repository_ctx.file("_tmp/.keep", "")
    environment["TMPDIR"] = str(tmp)
    result = repository_ctx.execute(
        [node] + arguments,
        environment = environment,
        quiet = True,
        timeout = timeout,
    )
    repository_ctx.delete(tmp)
    if result.return_code != 0:
        fail("yarn.install driver failed:\n{}{}".format(result.stdout, result.stderr))

def _build_file(repository_ctx, body, distribution):
    repository_ctx.file("BUILD.bazel", """\
# Generated by rules_yarn. Do not edit.

load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_binary")
load(":node_modules.bzl", "yarn_hoisted", "yarn_install_error", "yarn_node_modules", "yarn_node_modules_built", "yarn_node_modules_part", "yarn_pin_entry", "yarn_production", "yarn_project", "yarn_store_package", "yarn_workspace")

{body}

yarn_pin_entry(
    name = "pin_entry",
    config = "pin_config.json",
    yarn = {distribution},
)

yarn_binary(
    name = "pin",
    yarn = ":pin_entry",
)
""".format(body = body, distribution = repr("@{}//:yarn".format(distribution))))

def _yarn_install_repository_impl(repository_ctx):
    attr = repository_ctx.attr
    host = _host(repository_ctx)
    node = repository_ctx.path(_NODE[host])
    bsdtar = repository_ctx.path(_BSDTAR[host])
    driver = repository_ctx.path(Label("//yarn/private/install:driver.js"))

    # rules_yarn's Yarn plugin, which the driver lists in the configuration it
    # gives Yarn: through it, Yarn reads and checks the project and reports
    # what it laid out.
    plugin = repository_ctx.path(Label("//yarn/private/install:plugin.cjs"))

    # The driver and the modules it loads decide the installed tree as much as
    # the project does, so a change to any of them — an upgrade of rules_yarn
    # that changes only JavaScript — has to install again. `path` alone does
    # not make Bazel watch a file.
    for program in _PROGRAMS:
        repository_ctx.watch(repository_ctx.path(program))

    # The YAML parser Yarn uses, by which the driver and the pin target read
    # yarn.lock and .yarnrc.yml; another version has to install again.
    js_yaml = repository_ctx.path(_JS_YAML)
    repository_ctx.watch_tree(js_yaml.dirname)

    # `path(label)` watches nothing unless --incompatible_no_implicit_watch_label
    # is turned off (StarlarkBaseExternalContext.getPathFromLabel, 8.3.0 and
    # 9.2.0), so Node.js, bsdtar and the Yarn bundle, which decide the
    # installed tree, are watched here: another of any installs again, an
    # `override_repo` of the distribution whose bundle changes included.
    yarn = repository_ctx.path(attr.yarn)
    for program in [node, bsdtar, yarn]:
        repository_ctx.watch(program)
    root = attr.package_json

    # The rules the BUILD file loads, as a copy: node_modules.bzl is private
    # to its package, so it is loaded from this repository's own.
    _copy(repository_ctx, Label("//yarn/private/install:node_modules.bzl"), "node_modules.bzl")

    project = "stage/project"
    _copy(repository_ctx, root, project + "/package.json")
    _copy(repository_ctx, attr.lockfile, project + "/yarn.lock")

    # What is staged in the project, each file's path in the workspace and in
    # the project, which the pin target stages again to record the project's
    # plugins' requests as the install makes them; the plugins themselves it
    # stages from the files it pins.
    staged = [[_workspace_path(root), "package.json"], [_workspace_path(attr.lockfile), "yarn.lock"]]

    # The project's directory in its checkout, where Yarn discovers the
    # workspaces; each discovered manifest is staged beside the root's.
    source = repository_ctx.path(root).dirname
    discovery_errors, workspaces = _discover_workspaces(repository_ctx, node, driver, plugin, yarn, source, [
        [str(repository_ctx.path(".")), "<install repository>"],
        [str(repository_ctx.workspace_root), "<workspace>"],
        [str(plugin), "<rules_yarn plugin>"],
        [str(yarn), "<Yarn bundle>"],
    ])
    for workspace in workspaces:
        _copy_path(repository_ctx, source.get_child(workspace).get_child("package.json"), project + "/" + workspace + "/package.json")
        staged.append([(root.package + "/" if root.package else "") + workspace + "/package.json", workspace + "/package.json"])
    patches = []
    for label in attr.patches:
        relative = _project_path(label, root)
        patches.append(relative)
        _copy(repository_ctx, label, project + "/" + relative)
        staged.append([_workspace_path(label), relative])
    yarnrc = None
    if attr.yarnrc:
        _copy(repository_ctx, attr.yarnrc, "stage/yarnrc.yml")
        yarnrc = str(repository_ctx.path("stage/yarnrc.yml"))
    pins = repository_ctx.path(attr.pins)
    repository_ctx.watch(pins)

    # The project's own Yarn plugins, each loaded only when its kind is
    # enabled: a local one from its file, staged at its path; an external one
    # from the file the pin file pins for its URL, staged where Yarn would
    # download it to. The files its plugins read are staged at their paths.
    # A pinned download is fetched only when it is used, so that a pin the
    # install does not need never fails it.
    plugin_labels = {url: label for label, url in attr.plugin_files.items()}
    plugin_errors = []
    project_plugins = []
    if not discovery_errors:
        plugin_errors, project_plugins = _stage_project_plugins(repository_ctx, node, driver, plugin, yarn, source, project, plugin_labels)
    for label in attr.plugin_inputs:
        relative = _plugin_input(label, root)
        if type(relative) == "list":
            plugin_errors.append(relative[0])
            continue

        # A label is read as a source file, which a repository rule alone can
        # read: one naming a rule, such as a filegroup, has no file there.
        path = repository_ctx.path(label)
        repository_ctx.watch(path)
        if not path.exists or path.is_dir:
            plugin_errors.append("`plugin_inputs` names {}, which is not a source file; name each file the project's plugins read, not a directory, a filegroup or another rule, which a repository rule cannot read".format(label))
            continue
        _copy(repository_ctx, label, project + "/" + relative)
        staged.append([_workspace_path(label), relative])

    # The pin target runs in the developer's checkout, so it is given paths
    # relative to the workspace root; the program, the Yarn bundle and the YAML
    # parser it takes by label (yarn_pin_entry).
    repository_ctx.file("pin_config.json", json.encode({
        "architectures": attr.supported_architectures,
        "installName": attr.install_name,
        "lockfile": _workspace_path(attr.lockfile),
        "pins": _workspace_path(attr.pins),
        "project": root.package,
        "stage": staged,
        "yarnrc": _workspace_path(attr.yarnrc) if attr.yarnrc else None,
    }))

    by_resolution = {resolution: label for label, resolution in attr.tarballs.items()}
    config = {
        "architectures": attr.supported_architectures,
        "build": attr.build,
        "bsdtar": str(bsdtar),
        "hoisted": attr.hoisted,
        "host": attr.host,
        "installName": attr.install_name,
        "jsYaml": str(js_yaml),
        "out": str(repository_ctx.path(".")),
        "patches": patches,
        # Every absolute path given here, and the workspace's, which an error
        # message may name, with what the message says instead: a kept
        # install's text holds no path of the host that fetched it.
        "paths": [
            [str(repository_ctx.path(".")), "<install repository>"],
            [str(repository_ctx.workspace_root), "<workspace>"],
            [str(node), "<Node.js>"],
            [str(bsdtar), "<bsdtar>"],
            [str(js_yaml), "<js-yaml>"],
            [str(plugin), "<rules_yarn plugin>"],
            [str(pins), "<pins file>"],
            [str(yarn), "<Yarn bundle>"],
        ],
        "pins": str(pins),
        "plugin": str(plugin),
        "production": attr.production,
        "project": str(repository_ctx.path(project)),
        "projectPlugins": project_plugins,
        # The pinned answers are fetched only for an install that loads
        # project plugins, which alone asks for them.
        "requests": {url: str(repository_ctx.path(label)) for label, url in attr.request_files.items()} if project_plugins else {},
        "workspaces": workspaces,
        "yarn": str(yarn),
        "yarnVersion": attr.yarn_version,
        "verifyLinks": attr.verify_links,
        "yarnrc": yarnrc,
    }
    reproducible = None
    errors = discovery_errors + plugin_errors
    plan = None
    if not errors:
        repository_ctx.file("plan_config.json", json.encode(config))
        _run(repository_ctx, node, [driver, "plan", "plan_config.json"], timeout = 600)
        plan = json.decode(repository_ctx.read("plan.json"))
        errors = plan["errors"]
    tarballs = {}
    if not errors:
        for resolution in plan["tarballs"]:
            if resolution not in by_resolution:
                errors.append("yarn.lock entry {} has no fetched tarball; run `bazel run @{}//:pin`".format(resolution, attr.install_name))
                continue
            tarballs[resolution] = str(repository_ctx.path(by_resolution[resolution]))
    if not errors:
        config["tarballs"] = tarballs

        # The paths Yarn requests each tarball at, which Yarn computed in the
        # plan step.
        config["tarballPaths"] = {resolution: plan["paths"][resolution] for resolution in tarballs}
        repository_ctx.file("install_config.json", json.encode(config))
        _run(repository_ctx, node, [driver, "install", "install_config.json"], timeout = 3600)
        if repository_ctx.path("errors.json").exists:
            errors = json.decode(repository_ctx.read("errors.json"))
        else:
            reproducible = json.decode(repository_ctx.read("reproducible.json"))

    # The driver's configuration, which names paths of this output base, and
    # what it wrote for this rule alone are not part of the repository.
    for name in ["plan_config.json", "plan.json", "install_config.json", "errors.json", "reproducible.json"]:
        repository_ctx.delete(name)

    if errors:
        message = "yarn.install(name = \"{}\") cannot install the project:\n  - {}".format(attr.install_name, "\n  - ".join(errors))

        # A consumer loading production.bzl gets the install's own message,
        # not a missing file that hides it.
        repository_ctx.file("production.bzl", _GENERATED + "fail({})\n".format(repr(message)))
        _build_file(repository_ctx, """\
[
    yarn_install_error(
        name = name,
        message = {message},
        visibility = ["//visibility:public"],
    )
    for name in {names}
]""".format(
            message = repr(message),
            # Each production target too, and the hoisted one, so that
            # building one reports why. An entry given twice is one of the
            # refusals, so each is named once.
            names = repr(["node_modules"] + (["hoisted"] if attr.hoisted else []) + sorted({"production" if w == "." else w + "/production": True for w in attr.production}.keys())),
        ), attr.distribution)
        return None

    layout = json.decode(repository_ctx.read("layout.json"))
    production = json.decode(repository_ctx.read("production.json"))
    repository_ctx.file("production.bzl", _production_bzl(production))

    # The hoisted layout, only when asked for; read here and not kept, since
    # the generated target carries all of it, but for its listing, which is
    # a file of the repository under `_rules_yarn/`, which no copied source
    # may take.
    hoisted = None
    if attr.hoisted:
        hoisted = json.decode(repository_ctx.read("hoisted.json"))
        repository_ctx.delete("hoisted.json")
        repository_ctx.file(_HOISTED_LISTING, hoisted["listing"], executable = False)

    # One store target per devirtualized locator any production entry or the
    # hoisted layout holds; both derive its directory the same way.
    stores = dict(production["stores"])
    for target, directory in (hoisted["stores"] if hoisted else {}).items():
        if stores.get(target, directory) != directory:
            fail("rules_yarn: the store target {} is {} for production and {} for the hoisted layout".format(target, stores[target], directory))
        stores[target] = directory

    # A package is built from its tarball, named by the tarball repository's
    # label, with the manifest of Yarn's tree it must match, or from an archive.
    tarballs = []
    extracted = {}
    archives = {}

    # The store directory of each package named for building, to its
    # `name@version`. Only then is the rule the one that builds, since its
    # toolchains are resolved for any target of it.
    builds = {}
    for package in layout["packages"]:
        if "build" in package:
            builds[package["path"]] = package["build"]
        if "tarball" in package:
            label = str(by_resolution[package["tarball"]])
            if label not in tarballs:
                tarballs.append(label)
            extracted[package["manifest"]] = "{}:{}".format(tarballs.index(label), package["path"])
        else:
            archives[package["archive"]] = package["path"]
    _build_file(repository_ctx, """\
{rule}(
    name = "node_modules",
    architectures = {architectures},{build}
    archives = {archives},
    bins = {bins},
    dependencies = {dependencies},
    dependency_bins = {dependency_bins},
    extracted = {extracted},
    links = {links},
    node_version = {node},
    scopes = {scopes},
    tarballs = {tarballs},
    workspace_links = {workspace_links},
    yarn_version = {yarn},
    visibility = ["//visibility:public"],
)

# A target per direct dependency of the root and of each workspace, named after
# the link Yarn writes for it, and per scope among them, each holding only the
# part of the tree it reaches, as rules_js's node_modules/<package> and
# node_modules/@<scope> targets do (npm/private/npm_translate_lock_generate.bzl
# at v3.5.1).
[
    yarn_node_modules_part(
        name = part,
        node_modules = ":node_modules",
        visibility = ["//visibility:public"],
    )
    for part in {parts}
]

# The project's own files beside the installed tree, the links into them, and
# a target per workspace holding what it reaches; `manual`, so that an install
# not given `sources` still builds with `...`.
yarn_project(
    name = "project",
    install_name = {install_name},
    install_state = "install_state.bin",
    lockfile = "stage/project/yarn.lock",
    manifests = {manifests},
    node_modules = ":node_modules",
    project = {project},
    project_links = {project_links},
    project_repo = {project_repo},
    reserved = {reserved},
    scripts = {scripts},
    workspaces = {workspace_dirs},{sources}
    yarn = {distribution},
    yarnrc = "yarnrc_carried.yml",
    tags = ["manual"],
)

[
    yarn_workspace(
        name = name,
        project = ":project",
        tags = ["manual"],
        visibility = ["//visibility:public"],
    )
    for name in {workspace_targets}
]

# One target per package a production target holds, by its devirtualized
# locator: the install's store directory for it.
[
    yarn_store_package(
        name = name,
        node_modules = ":node_modules",
        path = path,
        visibility = ["//visibility:public"],
    )
    for name, path in {stores}.items()
]
{production}{hoisted}""".format(
        rule = "yarn_node_modules_built" if builds else "yarn_node_modules",
        build = "\n    build = {},".format(repr(builds)) if builds else "",
        architectures = repr({k: v for k, v in layout["architectures"].items() if v != None}),
        archives = repr(archives),
        bins = repr({b["path"]: b["target"] for b in layout["bins"]}),
        dependencies = repr({d["path"]: d["packages"] for d in layout["dependencies"]}),
        dependency_bins = repr({d["path"]: d["bins"] for d in layout["dependencies"] if d["bins"]}),
        parts = repr([d["path"] for d in layout["dependencies"]] + [s["path"] for s in layout["scopes"]]),
        scopes = repr({s["path"]: s["dependencies"] for s in layout["scopes"]}),
        extracted = repr(extracted),
        links = repr({link["path"]: link["target"] for link in layout["links"]}),
        node = repr(layout["node"]),
        tarballs = repr(tarballs),
        workspace_links = repr({link["path"]: link["directory"] for link in layout["projectLinks"]}),
        yarn = repr(layout["yarn"]),
        project = repr(root.package),
        install_name = repr(attr.install_name),
        project_repo = repr(root.repo_name),
        project_links = repr({link["path"]: link["target"] for link in layout["projectLinks"]}),
        workspace_dirs = repr(sorted(workspaces)),
        # What a package-script run takes from the install: every workspace's
        # package.json as the install staged it, and each workspace's script
        # names, which the driver read as Yarn does.
        manifests = repr({"stage/project/" + ("" if w == "." else w + "/") + "package.json": w for w in ["."] + sorted(workspaces)}),
        scripts = repr(layout["scripts"]),
        # Every name at the repository's root, read from it rather than kept
        # by hand, and the ones this BUILD file adds: a copied source must not
        # take any of them.
        # `hoisted` only with the attribute, so that an install without it
        # refuses nothing it did not before.
        reserved = repr(sorted({name: True for name in [p.basename for p in repository_ctx.path(".").readdir()] + ["BUILD.bazel", "REPO.bazel", "_rules_yarn", "pin", "pin_entry", "pin_entry.cjs", "production", "store"] + (["hoisted"] if hoisted else [])}.keys())),
        workspace_targets = repr(["workspace"] + [w + "/workspace" for w in sorted(workspaces)]),
        sources = "\n    sources = {},".format(repr(attr.sources)) if attr.sources else "",
        stores = repr({k: stores[k] for k in sorted(stores)} if hoisted else production["stores"]),
        production = _production_targets(production),
        hoisted = _hoisted_target(hoisted),
        distribution = repr("@{}//:yarn".format(attr.distribution)),
    ), attr.distribution)

    # Reproducible (`repo_metadata`, Bazel 8.3.0 StarlarkRepositoryContext.java)
    # lets Bazel keep these contents in its repository contents cache and reuse
    # them in any output base whose rule, attributes and recorded inputs are
    # the same. They name no path of the output base or the project, and depend
    # on the host only through `host`, an attribute; the driver decides
    # whether `host` is the host it ran on and settles everything `current`
    # resolves to (`reproducibility` in driver.js). A failed install returns
    # above, and is not kept.
    if reproducible["reproducible"]:
        return repository_ctx.repo_metadata(reproducible = True)
    return None

_GENERATED = "# Generated by rules_yarn. Do not edit.\n\n"

def _production_bzl(production):
    """production.bzl: each production entry, as YarnProductionInfo gives it, at loading time.

    Sorted, with labels written without a repository name, which `Label()`
    resolves against this repository whatever the consumer calls it, so that
    its bytes depend on neither the output base nor that name.
    """
    if not production["entries"]:
        return _GENERATED + "PRODUCTION = {}\n"
    lines = ["PRODUCTION = {"]
    for entry in sorted(production["entries"]):
        value = production["entries"][entry]
        lines.append("    {}: struct(".format(repr(entry)))
        lines.append("        packages = [")
        for package in value["packages"]:
            lines.append("            struct(path = {}, label = Label({}), name = {}, version = {}, locator = {}, executables = {}),".format(
                repr(package["path"]),
                repr("//:" + package["target"]),
                repr(package["name"]),
                repr(package["version"]),
                repr(package["locator"]),
                repr(package["executables"]),
            ))
        lines.append("        ],")
        lines.append("        links = {")
        for link in sorted(value["links"]):
            lines.append("            {}: {},".format(repr(link), repr(value["links"][link])))
        lines.append("        },")
        lines.append("        directories = {},".format(repr(value["directories"])))
        lines.append("    ),")
    lines.append("}")
    return _GENERATED + "\n".join(lines) + "\n"

def _production_targets(production):
    """A `yarn_production` target per production entry."""
    out = []
    for entry in sorted(production["entries"]):
        value = production["entries"][entry]
        out.append("""
yarn_production(
    name = {name},
    directories = {directories},
    links = {links},
    node_modules = ":node_modules",
    packages = {packages},
    stores = {stores},
    visibility = ["//visibility:public"],
)""".format(
            name = repr("production" if entry == "." else entry + "/production"),
            directories = repr(value["directories"]),
            links = repr(value["links"]),
            packages = repr(json.encode(value["packages"])),
            stores = repr(sorted({":" + p["target"]: True for p in value["packages"]}.keys())),
        ))
    return "\n".join(out)

# The hoisted layout's listing, written by the repository rule from the
# driver's (production.js, hoistedListing).
_HOISTED_LISTING = "_rules_yarn/hoisted/listing.txt"

def _hoisted_target(hoisted):
    """The `yarn_hoisted` target, or nothing without `hoisted`."""
    if hoisted == None:
        return ""
    return """
# The whole project's hoisted layout, as data over the store targets
# (yarn_hoisted).
yarn_hoisted(
    name = "hoisted",
    bins = {bins},
    directories = {directories},
    executables = {executables},
    links = {links},
    listing = {listing},
    made_executable = {made_executable},
    node_modules = ":node_modules",
    packages = {packages},
    stores = {stores},
    visibility = ["//visibility:public"],
)
""".format(
        bins = repr(hoisted["bins"]),
        directories = repr(hoisted["directories"]),
        executables = repr(hoisted["executables"]),
        links = repr(hoisted["links"]),
        listing = repr(_HOISTED_LISTING),
        made_executable = repr(hoisted["madeExecutable"]),
        packages = repr(hoisted["packages"]),
        stores = repr(sorted({":" + target: True for target in hoisted["packages"].values()}.keys())),
    )

def _workspace_path(label):
    return "{}/{}".format(label.package, label.name) if label.package else label.name

yarn_install_repository = repository_rule(
    implementation = _yarn_install_repository_impl,
    doc = "Installs a Yarn project's locked dependencies, as directory and symlink artifacts.",
    attrs = {
        "build": attr.string_list(),
        "distribution": attr.string(mandatory = True, doc = "The Yarn distribution's repository, by the name the extension gives it."),
        "hoisted": attr.bool(doc = "Whether to give `:hoisted`, the whole project's hoisted layout."),
        "host": attr.string(mandatory = True, doc = "The host the install is fetched on, from the extension: `<os>_<cpu>`, on Linux `_<libc>`, then `_cs` or `_ci` for whether the output base's file system tells names apart by case. Part of the repository contents cache's key."),
        "install_name": attr.string(mandatory = True),
        "external_plugins": attr.bool(mandatory = True, doc = "Whether the project's Yarn plugins that Yarn would download are loaded, from the files the pin file pins for their URLs."),
        "local_plugins": attr.bool(mandatory = True, doc = "Whether the project's Yarn plugins whose files are in the project are loaded."),
        "lockfile": attr.label(mandatory = True, allow_single_file = True),
        "package_json": attr.label(mandatory = True, allow_single_file = True),
        "patches": attr.label_list(allow_files = True),
        "pins": attr.label(mandatory = True, allow_single_file = True),
        "plugin_files": attr.label_keyed_string_dict(allow_files = True, doc = "Each external plugin's pinned download, to the URL it was pinned for."),
        "plugin_inputs": attr.label_list(allow_files = True, doc = "Files of the project the project's Yarn plugins read, staged at their paths."),
        "production": attr.string_list(),
        "request_files": attr.label_keyed_string_dict(allow_files = True, doc = "Each pinned network request's download, to its URL."),
        "sources": attr.string(),
        "supported_architectures": attr.string_list_dict(),
        "tarballs": attr.label_keyed_string_dict(allow_files = True),
        "verify_links": attr.bool(mandatory = True, doc = "Whether the install holds every dependency link on disk to Yarn's model of the project; from the extension, whose tag gives the default."),
        "yarn": attr.label(mandatory = True, allow_single_file = True),
        "yarn_version": attr.string(mandatory = True),
        "yarnrc": attr.label(allow_single_file = True),
    },
)
