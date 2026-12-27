"""Repository rule that installs a Yarn project's locked dependencies."""

load(":pin_repository.bzl", "pin_label")
load(":platforms.bzl", "PLATFORMS")
load(":stage.bzl", "project_settings", "project_stage", "refusal", "run", "workspace_path", host_node = "node")

visibility(["//yarn/..."])

_PROGRAMS = [
    Label("//yarn/private/install:archive.js"),
    Label("//yarn/private/install:builds.js"),
    Label("//yarn/private/install:check.js"),
    Label("//yarn/private/install:driver.js"),
    Label("//yarn/private/install:layout.js"),
    Label("//yarn/private/install:plugin.cjs"),
    Label("//yarn/private/install:production.js"),
    Label("//yarn/private/install:project.js"),
    Label("//yarn/private/install:scripts.js"),
    Label("//yarn/private/install:standins.js"),
    Label("//yarn/private/install:syml.js"),
    Label("//yarn/private/install:unpack.js"),
    Label("//yarn/private/install:yarnrc.js"),
]

_JS_YAML = Label("@js_yaml//:index.js")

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
    run(repository_ctx, node, [driver, "plugins", "plugins_config.json"], timeout = 600)
    read = json.decode(repository_ctx.read("plugins.json"))
    repository_ctx.delete("plugins_config.json")
    repository_ctx.delete("plugins.json")
    if read["errors"]:
        return read["errors"], []
    for entry in read["plugins"]:
        repository_ctx.watch(repository_ctx.path(entry["source"]))
    return [], read["plugins"]

def _stage_project_plugins(repository_ctx, node, driver, plugin, yarn, source, settings, project, plugin_labels):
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
    settings = repository_ctx.path(settings) if settings else None
    paths = [
        [str(repository_ctx.path(".")), "<install repository>"],
        [str(repository_ctx.workspace_root), "<workspace>"],
        [str(plugin), "<rules_yarn plugin>"],
        [str(yarn), "<Yarn bundle>"],
    ]
    errors, listed = _project_plugins(repository_ctx, node, driver, plugin, yarn, source, settings, {}, paths)
    if errors:
        return errors, []

    # An external plugin loads from its download when `external_plugins` is
    # on; a local one is compared with its spec's download when only
    # `external_plugins` is.
    needed = {}
    for entry in listed:
        uses = attr.external_plugins and (entry["kind"] == "external" or not attr.local_plugins)
        if uses and entry["spec"] and entry["spec"] in plugin_labels and entry["spec"] not in needed:
            needed[entry["spec"]] = str(repository_ctx.path(plugin_labels[entry["spec"]]))
    if needed:
        errors, listed = _project_plugins(repository_ctx, node, driver, plugin, yarn, source, settings, needed, paths)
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
            elif attr.external_plugins and entry["spec"] and not download:
                # The pin target pins a local plugin's download only when it
                # can download it, and only warns when it cannot.
                errors.append("the project's .yarnrc.yml loads the Yarn plugin {} from a file in the project, which the install loads only with `local_plugins = True`, or with `external_plugins = True` when the file is the download the pin file pins for {}; the pin file pins no download of it, so run `bazel run {}`, which pins it when it can download it".format(
                    entry["given"],
                    entry["spec"],
                    pin_label(attr.install_name),
                ))
                continue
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
                errors.append("the pin file pins no download of the Yarn plugin {} from {}; run `bazel run {}`".format(entry["given"], entry["spec"], pin_label(attr.install_name)))
                continue
            _copy_path(repository_ctx, repository_ctx.path(needed[entry["spec"]]), project + "/" + entry["path"])
        staged.append(entry["path"])
    return errors, staged

def _build_file(repository_ctx, body):
    # The pin target is in a repository of its own (pin_repository.bzl),
    # which depends on no file the pin file pins, so that it builds while
    # this one cannot be fetched.
    repository_ctx.file("BUILD.bazel", """\
# Generated by rules_yarn. Do not edit.

{offline}load("{scripts}", "SCRIPTS")
load(":node_modules.bzl", "NATIVE", "yarn_hoisted", "yarn_install_error", "yarn_node_modules", "yarn_node_modules_built", "yarn_node_modules_part", "yarn_packages", "yarn_production", "yarn_project", "yarn_store_package", "yarn_workspace")

{body}
""".format(
        body = body,
        offline = """load("@parkrevil_rules_yarn//yarn/private/install:offline_production.bzl", "offline_production_inputs")
""" if repository_ctx.attr.production_cache else "",
        scripts = repository_ctx.attr.workspaces.same_package_label("scripts.bzl"),
    ))

def _yarn_install_repository_impl(repository_ctx):
    attr = repository_ctx.attr
    node_path = host_node(repository_ctx)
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
    # 9.2.0), so Node.js and the Yarn bundle, which decide the installed tree,
    # are watched here: another of either installs again, an `override_repo` of
    # the distribution whose bundle changes included. Yarn's converter is only
    # named, for the actions that run it.
    yarn = repository_ctx.path(attr.yarn)
    repository_ctx.watch(yarn)
    root = attr.package_json

    # The rules the BUILD file loads, as a copy: node_modules.bzl is private
    # to its package, so it is loaded from this repository's own.
    _copy(repository_ctx, Label("//yarn/private/install:node_modules.bzl"), "node_modules.bzl")

    # What is staged in the project, as the pin target stages it too
    # (stage.bzl): the lockfile, the plugins' inputs and each
    # workspace's manifest, as the project repository wrote it, projected or
    # whole: that one watches the checkout's, and this one only the copies it
    # takes, so that an edit of a field those leave out installs nothing again.
    # A refusal of the lockfile or the settings fails the fetch itself rather
    # than becoming the repository's error targets: a failed fetch is never
    # kept, so the next build stages again whatever was fixed, wherever it was,
    # with no recorded input to have missed it.
    project = "stage/project"
    source = repository_ctx.path(root).dirname
    listed = repository_ctx.path(attr.workspaces)
    repository_ctx.watch(listed)
    workspaces = json.decode(repository_ctx.read(listed))
    staged = project_stage(
        repository_ctx,
        root = root,
        lockfile = attr.lockfile,
        plugin_inputs = attr.plugin_inputs,
        workspaces = workspaces,
        manifests = listed.dirname.get_child("projected" if attr.project_manifests else "whole"),
        projected = attr.project_manifests,
    )
    settings, settings_refusals = project_settings(repository_ctx, root = root, yarnrc = attr.yarnrc)
    if staged.refusals or settings_refusals:
        fail(refusal(attr.install_name, staged.refusals + settings_refusals))
    for file in staged.files:
        _copy_path(repository_ctx, file.source, project + "/" + file.project)
    whole_manifests = [file.project for file in staged.files if not file.manifest]
    yarnrc = None
    if settings:
        _copy(repository_ctx, settings, "stage/yarnrc.yml")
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
    plugin_errors, project_plugins = _stage_project_plugins(repository_ctx, node_path, driver, plugin, yarn, source, settings, project, plugin_labels)
    plugin_errors.extend(staged.input_refusals)

    # The pinned answers to the project plugins' requests, fetched only for
    # an install that loads project plugins, which alone asks for them.
    # A required answer's fetch fails the install when Bazel cannot fetch it;
    # an optional one, which the pin target recorded but did not request
    # again, is served only when Bazel could fetch it, and a request for one
    # it could not is refused, saying why (driver.js, `refusedRequests`).
    requests = {url: str(repository_ctx.path(label)) for label, url in attr.request_files.items()} if project_plugins else {}
    unfetched_requests = {}
    for label, url in (attr.optional_request_files.items() if project_plugins else []):
        status_path = repository_ctx.path(label)
        status = json.decode(repository_ctx.read(status_path))
        if status.get("fetched") == True:
            requests[url] = str(status_path.dirname.get_child("file"))
        else:
            # Bazel keeps the outcome until that repository is fetched
            # again, which the refusal says how to force.
            unfetched_requests[url] = {"repository": str(label).split("//")[0], "why": status.get("why") or "no reason given"}

    by_resolution = {resolution: label for label, resolution in attr.tarballs.items()}
    config = {
        "architectures": attr.supported_architectures,
        "build": attr.build,
        "hoisted": attr.hoisted,
        "host": attr.host,
        "installName": attr.install_name,
        "jsYaml": str(js_yaml),
        "lockfile": workspace_path(attr.lockfile),
        "packageJson": workspace_path(root),
        "platforms": PLATFORMS,
        "out": str(repository_ctx.path(".")),
        # Every absolute path given here, and the workspace's, which an error
        # message may name, with what the message says instead: a kept
        # install's text holds no path of the host that fetched it.
        "paths": [
            [str(repository_ctx.path(".")), "<install repository>"],
            [str(repository_ctx.workspace_root), "<workspace>"],
            [str(node_path), "<Node.js>"],
            [str(js_yaml), "<js-yaml>"],
            [str(plugin), "<rules_yarn plugin>"],
            [str(pins), "<pins file>"],
            [str(yarn), "<Yarn bundle>"],
        ],
        "pins": str(pins),
        "plugin": str(plugin),
        "production": attr.production,
        "productionCache": attr.production_cache,
        "project": str(repository_ctx.path(project)),
        "projectPlugins": project_plugins,
        # The pinned answers are fetched only for an install that loads
        # project plugins, which alone asks for them.
        "requests": requests,
        # Whether package scripts can run, which takes the project's files.
        "runs": bool(attr.sources),
        "unfetchedRequests": unfetched_requests,
        "workspaces": workspaces,
        "yarn": str(yarn),
        "yarnVersion": attr.yarn_version,
        "verifyLinks": attr.verify_links,
        "yarnrc": yarnrc,
    }
    reproducible = None
    errors = plugin_errors
    plan = None
    if not errors:
        repository_ctx.file("plan_config.json", json.encode(config))
        run(repository_ctx, node_path, [driver, "plan", "plan_config.json"], timeout = 600)
        plan = json.decode(repository_ctx.read("plan.json"))
        errors = plan["errors"]
    if not errors:
        # The patches the lockfile applies, which the plan needs none of and the
        # install reads. Each is watched, so one that appears fetches again.
        for relative, resolution in plan["patches"].items():
            patch = source.get_child(relative)
            repository_ctx.watch(patch)
            if not patch.exists or patch.is_dir:
                errors.append("yarn.lock entry {} applies the patch {}, which is not in the project".format(resolution, relative))
                continue
            _copy_path(repository_ctx, patch, project + "/" + relative)
    if not errors:
        for notice in plan["notices"]:
            # buildifier: disable=print
            print("yarn.install(name = \"{}\"): {}".format(attr.install_name, notice))
    tarballs = {}
    if not errors:
        for resolution in plan["tarballs"]:
            if resolution not in by_resolution:
                errors.append("yarn.lock entry {} has no fetched tarball; run `bazel run {}`".format(resolution, pin_label(attr.install_name)))
                continue

            # Only the packages whose files the install needs are fetched here:
            # `path` of a label fetches its repository. The others' actions
            # take theirs.
            if resolution not in plan["standIns"]:
                tarballs[resolution] = str(repository_ctx.path(by_resolution[resolution]))
    if not errors:
        config["tarballs"] = tarballs

        # The paths Yarn requests each tarball at, which Yarn computed in the
        # plan step.
        config["tarballPaths"] = {resolution: plan["paths"][resolution] for resolution in plan["tarballs"]}

        # What yarn.lock records of each package, and the packages Yarn is
        # given stand-ins for.
        for field in ["checksums", "standIns"]:
            config[field] = plan[field]
        repository_ctx.file("install_config.json", json.encode(config))
        run(repository_ctx, node_path, [driver, "install", "install_config.json"], timeout = 3600)
        if repository_ctx.path("errors.json").exists:
            errors = json.decode(repository_ctx.read("errors.json"))
        else:
            reproducible = json.decode(repository_ctx.read("reproducible.json"))

            # Only the log says how long the install took: a file would differ
            # from one fetch to another.
            # buildifier: disable=print
            print("yarn.install(name = \"{}\") downloaded {} of {} packages{}, and took {}".format(
                attr.install_name,
                len(tarballs),
                len(plan["tarballs"]),
                ", since " + plan["whole"] if plan["whole"] else "",
                json.decode(repository_ctx.read("took.json")),
            ))

    # The driver's configuration, which names paths of this output base, and
    # what it wrote for this rule alone are not part of the repository.
    for name in ["plan_config.json", "plan.json", "install_config.json", "errors.json", "reproducible.json", "took.json"]:
        repository_ctx.delete(name)

    if errors:
        message = refusal(attr.install_name, errors)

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
            names = repr(["node_modules", "production_inputs"] + (["hoisted"] if attr.hoisted else []) + sorted({"production" if w == "." else w + "/production": True for w in attr.production}.keys())),
        ))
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

    offline = None
    if attr.production_cache:
        offline = json.decode(repository_ctx.read("production_project.json"))
        repository_ctx.delete("production_project.json")

    # One store target per devirtualized locator any production entry or the
    # hoisted layout holds; both derive its directory the same way.
    stores = dict(production["stores"])
    for target, directory in (hoisted["stores"] if hoisted else {}).items():
        if stores.get(target, directory) != directory:
            fail("rules_yarn: the store target {} is {} for production and {} for the hoisted layout".format(target, stores[target], directory))
        stores[target] = directory

    # A package is built from its tarball, named by the tarball repository's
    # label, with the checksum it must give, or from an archive.
    tarballs = {}
    extracted = {}
    archives = {}
    left_out = {}

    # The store directory of each package named for building, to its
    # `name@version`. Only then is the rule the one that builds, since its
    # toolchains are resolved for any target of it.
    builds = {}
    for package in layout["packages"]:
        if "build" in package:
            builds[package["path"]] = package["build"]
        if "tarball" in package:
            label = str(by_resolution[package["tarball"]])
            tarballs.setdefault(label, len(tarballs))
            extracted[package["path"]] = [str(tarballs[label]), package["tarball"], package["checksum"]]
        else:
            archives[package["archive"]] = package["path"]
            if package.get("leftOutFor"):
                left_out[package["path"]] = [package["locator"], " ".join(package["leftOutFor"])]

    # The files of Yarn's cache that archives take, by their names. The tree has
    # no directory for some of the packages: the originals of patched ones.
    zips = {}
    for file, one in (offline["cache"] if offline else {}).items():
        label = str(by_resolution[one["tarball"]])
        tarballs.setdefault(label, len(tarballs))
        zips[file] = [str(tarballs[label]), one["tarball"], one["checksum"]]

    # The targets that reach a package named for building. The tree they are
    # parts of is not one, so that the others are not skipped with them.
    tree = ":" + _TREE if builds else ":node_modules"
    native = _reaching(layout, workspaces, builds)
    _build_file(repository_ctx, """\
# Each package made from its tarball, and for an install that archives are made
# of, its file in Yarn's cache.
yarn_packages(
    name = {packages_name},
    extracted = {extracted},
    tarballs = {tarballs},
    unbuilt = {unbuilt},
    zip_worker = {zip_worker},
    zips = {zips},
    tags = ["manual"],
)

{rule}(
    name = {tree_name},
    architectures = {architectures},{build}
    archives = {archives},
    bins = {bins},
    dependencies = {dependencies},
    dependency_bins = {dependency_bins},
    left_out = {left_out},
    links = {links},
    node_version = {node},
    packages = {packages},
    scopes = {scopes},
    workspace_links = {workspace_links},
    yarn_version = {yarn},{tree_access}
)
{whole}
# A target per direct dependency of the root and of each workspace, named after
# the link Yarn writes for it, and per scope among them, each holding only the
# part of the tree it reaches, as rules_js's node_modules/<package> and
# node_modules/@<scope> targets do (npm/private/npm_translate_lock_generate.bzl
# at v3.5.1).
[
    yarn_node_modules_part(
        name = part,
        node_modules = {tree},{part_compatible}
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
    lockfile = "stage/project/yarn.lock",
    lockfiles = {lockfiles},
    manifests = {manifests},
    node_modules = {tree},
    project = {project},
    project_links = {project_links},
    project_repo = {project_repo},
    reached = {reached},
    reserved = {reserved},
    scripts = SCRIPTS,
    workspaces = {workspace_dirs},{sources}
    yarn = {distribution},
    yarnrc = "yarnrc_carried.yml",
    tags = ["manual"],
)

[
    yarn_workspace(
        name = name,
        project = ":project",
        tags = ["manual"],{workspace_compatible}
        visibility = ["//visibility:public"],
    )
    for name in {workspace_targets}
]

# One target per package a production target holds, by its devirtualized
# locator: the install's store directory for it.
[
    yarn_store_package(
        name = name,
        node_modules = {tree},
        path = path,
        visibility = ["//visibility:public"],
    )
    for name, path in {stores}.items()
]
{production}{hoisted}{offline_production}""".format(
        rule = "yarn_node_modules_built" if builds else "yarn_node_modules",
        tree = repr(tree),
        tree_name = repr(tree[1:]),
        tree_access = "\n    tags = [\"manual\"]," if builds else "\n    visibility = [\"//visibility:public\"],",
        whole = _WHOLE.format(tree = repr(tree), compatible = _compatible("    ")) if builds else "",
        part_compatible = _compatible("        ", "part", native.parts),
        workspace_compatible = _compatible("        ", "name", native.workspaces),
        build = "\n    build = {},".format(repr(builds)) if builds else "",
        architectures = repr({k: v for k, v in layout["architectures"].items() if v != None}),
        archives = repr(archives),
        bins = repr({b["path"]: b["target"] for b in layout["bins"]}),
        dependencies = repr({d["path"]: d["packages"] for d in layout["dependencies"]}),
        dependency_bins = repr({d["path"]: d["bins"] for d in layout["dependencies"] if d["bins"]}),
        parts = repr([d["path"] for d in layout["dependencies"]] + [s["path"] for s in layout["scopes"]]),
        scopes = repr({s["path"]: s["dependencies"] for s in layout["scopes"]}),
        extracted = repr(extracted),
        packages = repr(":" + _PACKAGES),
        packages_name = repr(_PACKAGES),
        unbuilt = repr(builds.keys()),
        zips = repr(zips),
        left_out = repr(left_out),
        links = repr({link["path"]: link["target"] for link in layout["links"]}),
        node = repr(layout["node"]),
        tarballs = repr(tarballs.keys()),
        zip_worker = repr(str(attr.zip_worker)),
        workspace_links = repr({link["path"]: link["directory"] for link in layout["projectLinks"]}),
        yarn = repr(layout["yarn"]),
        project = repr(root.package),
        install_name = repr(attr.install_name),
        project_repo = repr(root.repo_name),
        project_links = repr({link["path"]: link["target"] for link in layout["projectLinks"]}),
        workspace_dirs = repr(sorted(workspaces)),
        # What a package-script run takes: every workspace's package.json,
        # whole, and, loaded above, each workspace's script names, which Yarn
        # read in the checkout.
        manifests = repr({str(attr.workspaces.same_package_label("whole/" + ("" if w == "." else w + "/") + "package.json")): w for w in ["."] + sorted(workspaces)}),
        # The workspaces a run of each workspace reaches, and the lockfile of
        # those alone, which Yarn's own code wrote (plugin.cjs, `runsOf`);
        # none without `sources`.
        reached = repr(layout["reached"]),
        lockfiles = repr({"_rules_yarn/lockfiles/" + ("" if w == "." else w + "/") + "yarn.lock": w for w in sorted(layout["reached"])}),
        # Every name at the repository's root, read from it rather than kept
        # by hand, and the ones this BUILD file adds: a copied source must not
        # take any of them.
        # `hoisted` only with the attribute, so that an install without it
        # refuses nothing it did not before.
        reserved = repr(sorted({name: True for name in [p.basename for p in repository_ctx.path(".").readdir()] + ["BUILD.bazel", "REPO.bazel", "_rules_yarn", "production", "store"] + (["hoisted"] if hoisted else [])}.keys())),
        workspace_targets = repr(["workspace"] + [w + "/workspace" for w in sorted(workspaces)]),
        sources = "\n    sources = {},".format(repr(attr.sources)) if attr.sources else "",
        stores = repr({k: stores[k] for k in sorted(stores)} if hoisted else production["stores"]),
        production = _production_targets(production, tree),
        offline_production = """
offline_production_inputs(
    name = "production_inputs",
    cache = {patched},
    architectures = {architectures},
    conditional = {conditional},
    graph = {graph},
    manifest_fields = {manifest_fields},
    manifests = {offline_manifests},
    packages = {packages},
    whole_manifests = {whole_manifests},
    plugins = {plugins},
    project = {project},
    requests = {requests},
    settings = "yarnrc_carried.yml",
    yarn = {yarn},
    visibility = ["//visibility:public"],
)
""".format(
            yarn = repr("@{}//:yarn".format(attr.distribution)),
            architectures = repr(offline["architectures"]),
            conditional = repr(offline["conditional"]),
            graph = repr(json.encode(offline["graph"])),
            packages = repr(":" + _PACKAGES),
            patched = repr(offline["patched"]),
            manifest_fields = repr(attr.manifest_fields),
            offline_manifests = repr(offline["manifests"]),
            whole_manifests = repr([path for path in offline["manifests"] if path in whole_manifests]),
            plugins = repr(project_plugins),
            project = repr(offline["files"]),
            requests = repr({str(label): url for label, url in attr.request_files.items() if url in requests} | {str(status).rsplit(":", 1)[0] + ":file": url for status, url in attr.optional_request_files.items() if url in requests}),
        ) if offline else """
yarn_install_error(
    name = "production_inputs",
    message = {message},
    tags = ["manual"],
    visibility = ["//visibility:public"],
)
""".format(message = repr("yarn.install(name = \"{}\") has no `production_cache = True`, which :production_inputs needs".format(attr.install_name))),
        hoisted = _hoisted_target(hoisted, tree),
        distribution = repr("@{}//:yarn".format(attr.distribution)),
    ))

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

# The whole tree, where packages are named for building: not `node_modules`,
# which Bazel skips for a platform they are not built for, as it would every
# target that depends on it.
# Production closures, the hoisted layout and the stores they name take this one
# and have no mark: the install refuses a package named for building in either.
_TREE = "_rules_yarn/tree"

# What makes packages from their tarballs, for the tree and for archives: apart
# from the tree, so that an archive needs no toolchain to build a package with.
_PACKAGES = "_rules_yarn/packages"

_WHOLE = """
yarn_node_modules_part(
    name = "node_modules",
    node_modules = {tree},{compatible}
    visibility = ["//visibility:public"],
)
"""

def _compatible(indent, name = None, among = None):
    """A `target_compatible_with` for a target that reaches a package named for building.

    `NATIVE`, of node_modules.bzl, says what platforms a build can be for.

    Args:
      indent: what each line starts with.
      name: in a comprehension, the variable that says which target it is.
      among: the values of `name` whose targets reach one.

    Returns:
      The attribute, on lines of its own after what it follows, or nothing
      when no target of the comprehension reaches one.
    """
    if name and not among:
        return ""
    value = "NATIVE" + (" if {} in {} else []".format(name, repr(among)) if name else "")
    return "\n{}target_compatible_with = {},".format(indent, value)

def _reaching(layout, workspaces, builds):
    """The names of the parts, and of the workspaces' targets, that reach a package in `builds`."""
    links = {d["path"]: True for d in layout["dependencies"] if [p for p in d["packages"] if p in builds]}
    parts = links.keys() + [s["path"] for s in layout["scopes"] if [d for d in s["dependencies"] if d in links]]

    # A link's workspace is the directory whose node_modules holds it.
    owners = {}
    for link in links:
        owners["." if link.startswith("node_modules/") else link[:link.index("/node_modules/")]] = True
    reaching = [
        "workspace" if w == "." else w + "/workspace"
        for w in ["."] + sorted(workspaces)
        if [r for r in layout["reached"].get(w, []) if r in owners]
    ]
    return struct(parts = sorted(parts), workspaces = reaching)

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

def _production_targets(production, tree):
    """A `yarn_production` target per production entry."""
    out = []
    for entry in sorted(production["entries"]):
        value = production["entries"][entry]
        out.append("""
yarn_production(
    name = {name},
    directories = {directories},
    links = {links},
    node_modules = {tree},
    packages = {packages},
    stores = {stores},
    visibility = ["//visibility:public"],
)""".format(
            tree = repr(tree),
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

def _hoisted_target(hoisted, tree):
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
    node_modules = {tree},
    packages = {packages},
    stores = {stores},
    visibility = ["//visibility:public"],
)
""".format(
        tree = repr(tree),
        bins = repr(hoisted["bins"]),
        directories = repr(hoisted["directories"]),
        executables = repr(hoisted["executables"]),
        links = repr(hoisted["links"]),
        listing = repr(_HOISTED_LISTING),
        made_executable = repr(hoisted["madeExecutable"]),
        packages = repr(hoisted["packages"]),
        stores = repr(sorted({":" + target: True for target in hoisted["packages"].values()}.keys())),
    )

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
        "pins": attr.label(mandatory = True, allow_single_file = True),
        "plugin_files": attr.label_keyed_string_dict(allow_files = True, doc = "Each external plugin's pinned download, to the URL it was pinned for."),
        "plugin_inputs": attr.label_list(allow_files = True, doc = "Files of the project the project's Yarn plugins read, staged at their paths."),
        "production": attr.string_list(),
        "production_cache": attr.bool(),
        "project_manifests": attr.bool(mandatory = True, doc = "Whether each package.json is read with only the fields an install reads and `manifest_fields`, not whole."),
        "manifest_fields": attr.string_list(doc = "Fields of package.json kept besides those an install reads."),
        "optional_request_files": attr.label_keyed_string_dict(allow_files = True, doc = "Each optional pinned network request's `status.json`, to its URL: served only when it says Bazel fetched the answer."),
        "request_files": attr.label_keyed_string_dict(allow_files = True, doc = "Each required pinned network request's download, to its URL."),
        "sources": attr.string(),
        "supported_architectures": attr.string_list_dict(),
        "tarballs": attr.label_keyed_string_dict(allow_files = True),
        "verify_links": attr.bool(mandatory = True, doc = "Whether the install holds every dependency link on disk to Yarn's model of the project; from the extension, whose tag gives the default."),
        "workspaces": attr.label(mandatory = True, allow_single_file = True, doc = "The project repository's `workspaces.json`, beside the manifests, whole and projected."),
        "yarn": attr.label(mandatory = True, allow_single_file = True),
        "yarn_version": attr.string(mandatory = True),
        "yarnrc": attr.label(allow_single_file = True),
        "zip_worker": attr.label(mandatory = True, allow_single_file = True, doc = "The file of `@yarnpkg/core` with which the distribution's Yarn makes a package's zip."),
    },
)
