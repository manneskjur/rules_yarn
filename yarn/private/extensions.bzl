"""Implementation of the `yarn` module extension."""

load("//yarn/private/install:pin_repository.bzl", "pin_repository_name", "yarn_pin_repository")
load("//yarn/private/install:pinned_file.bzl", "shown_url", "yarn_pinned_file")
load("//yarn/private/install:project_repository.bzl", "project_repository_name", "yarn_project_repository")
load("//yarn/private/install:repository.bzl", "yarn_install_repository")
load("//yarn/private/install:stage.bzl", "beside", "platform_of")
load("//yarn/private/install:tarball.bzl", "yarn_tarball")
load(":repositories.bzl", "yarn_distribution", "yarn_zip_worker")
load(":versions.bzl", "YARN_CORE_URL_TEMPLATE", "YARN_URL_TEMPLATE", "YARN_VERSIONS")

visibility(["//tests/...", "//yarn/..."])

DEFAULT_REPOSITORY_NAME = "yarn"

def zip_worker_repository_name(distribution):
    """The name of the repository holding the converter of the distribution named `distribution`."""
    return distribution + "_zip_worker"

def _describe_module(module):
    if module.is_root:
        return "the root module"
    return "module {}@{}".format(module.name, module.version)

def select_distributions(module_ctx, *, supported_versions, _fail = fail):
    """Selects the Yarn version of each distribution repository.

    `module_ctx.modules` lists modules in breadth-first order starting at the
    root module. The first module that declares a repository name decides its
    version, and declarations of that name in later modules are ignored. Only
    the root module may use a repository name other than the default.

    Args:
        module_ctx: The module extension context.
        supported_versions: The Yarn versions that can be fetched.
        _fail: Called with an error message instead of `fail` in unit tests.

    Returns:
        A dict mapping repository names to Yarn versions, or None after `_fail`
        is called.
    """
    selected = {}
    for module in module_ctx.modules:
        decided_here = {}
        for tag in module.tags.distribution:
            if tag.name != DEFAULT_REPOSITORY_NAME and not module.is_root:
                _fail((
                    "yarn.distribution(name = \"{name}\") in {module}: only the root module " +
                    "may use a repository name other than \"{default}\"."
                ).format(
                    name = tag.name,
                    module = _describe_module(module),
                    default = DEFAULT_REPOSITORY_NAME,
                ))
                return None
            if tag.name in selected and tag.name not in decided_here:
                continue
            if tag.name in decided_here:
                if decided_here[tag.name] != tag.version:
                    _fail((
                        "Conflicting yarn.distribution declarations for repository \"{name}\" " +
                        "in {module}: Yarn {first} and Yarn {second}. Declare one version per " +
                        "repository name."
                    ).format(
                        name = tag.name,
                        module = _describe_module(module),
                        first = decided_here[tag.name],
                        second = tag.version,
                    ))
                    return None
                continue
            if tag.version not in supported_versions:
                _fail((
                    "yarn.distribution(version = \"{version}\") in {module}: Yarn {version} " +
                    "is not supported. Supported versions: {supported}."
                ).format(
                    version = tag.version,
                    module = _describe_module(module),
                    supported = ", ".join(sorted(supported_versions)),
                ))
                return None
            decided_here[tag.name] = tag.version
            selected[tag.name] = tag.version
    return selected

def select_installs(module_ctx, *, distributions, _fail = fail):
    """Selects the installs the root module declared.

    Only the root module declares installs: a dependency installing its own
    npm packages into its consumer's graph would be a fetch the consumer did
    not ask for. Each install needs a repository name of its own, distinct
    from every distribution's, and has to run a distribution the extension
    creates.

    Args:
        module_ctx: The module extension context.
        distributions: The distribution repositories the extension creates,
            from `select_distributions`.
        _fail: Called with an error message instead of `fail` in unit tests.

    Returns:
        A dict mapping install repository names to their tags, or None after
        `_fail` is called.
    """
    installs = {}
    for module in module_ctx.modules:
        for tag in module.tags.install:
            if not module.is_root:
                _fail("yarn.install(name = \"{name}\") in {module}: only the root module may declare installs.".format(
                    name = tag.name,
                    module = _describe_module(module),
                ))
                return None
            if tag.name in installs:
                _fail((
                    "yarn.install declares the repository \"{name}\" more than once in the root module. " +
                    "Give each install its own name."
                ).format(name = tag.name))
                return None
            if tag.name in distributions:
                _fail((
                    "yarn.install(name = \"{name}\") in the root module: \"{name}\" is already the " +
                    "name of a yarn.distribution repository."
                ).format(name = tag.name))
                return None
            if tag.distribution not in distributions:
                _fail((
                    "yarn.install(name = \"{name}\") in the root module names the distribution " +
                    "\"{distribution}\", which no yarn.distribution declares. Declared distributions: " +
                    "{declared}."
                ).format(
                    name = tag.name,
                    distribution = tag.distribution,
                    declared = ", ".join(sorted(distributions.keys())),
                ))
                return None
            if tag.manifest_fields and not tag.project_manifests:
                _fail((
                    "yarn.install(name = \"{name}\") in the root module: `manifest_fields` adds to the fields of " +
                    "each package.json that `project_manifests = True` keeps; set that too, or remove `manifest_fields`."
                ).format(name = tag.name))
                return None
            installs[tag.name] = tag

    # Each install's pin target is in a repository of its own, which takes a
    # name next to the install's.
    for name in installs:
        pin = pin_repository_name(name)
        if pin in installs or pin in distributions:
            _fail((
                "yarn.install(name = \"{name}\") in the root module: its pin target is in the repository " +
                "\"{pin}\", which is already the name of another repository the yarn extension creates. " +
                "Give the install, or the other repository, another name."
            ).format(name = name, pin = pin))
            return None
    for name, tag in installs.items():
        converter = zip_worker_repository_name(tag.distribution)
        taken = installs.keys() + [pin_repository_name(n) for n in installs] + distributions.keys()
        if converter in taken:
            _fail((
                "yarn.install(name = \"{name}\") in the root module: the converter of its distribution is in " +
                "the repository \"{converter}\", which is already the name of another repository the yarn " +
                "extension creates. Give that repository another name."
            ).format(name = name, converter = converter))
            return None
    return installs

def root_repositories(module_ctx, selected):
    """Splits the repositories the root module declared into regular and development-only.

    Bazel checks these against the root module's `use_repo` calls and
    `bazel mod tidy` writes them, so a repository has to be reported in the
    list that matches how the root module declared the extension. Only the
    root module's declarations count: a repository a dependency asked for is
    not a direct dependency of the root module. A repository the root module
    declared both ways is regular, because Bazel expects a regular `use_repo`
    for anything in the regular list.

    Args:
        module_ctx: The module extension context.
        selected: The repository names the extension creates, distributions
            and installs alike.

    Returns:
        A tuple of the regular and the development-only repository names.
    """
    direct = []
    dev = []
    for module in module_ctx.modules:
        if not module.is_root:
            continue

        # An install's pin repository is declared with it.
        declared = [(tag, [tag.name]) for tag in module.tags.distribution] + [(tag, [tag.name, pin_repository_name(tag.name)]) for tag in module.tags.install]
        for tag, names in declared:
            if tag.name not in selected:
                continue
            for name in names:
                if module_ctx.is_dev_dependency(tag):
                    if name not in dev:
                        dev.append(name)
                elif name not in direct:
                    direct.append(name)
    return direct, [name for name in dev if name not in direct]

def tarball_repository_name(install, resolution):
    """The name of the repository holding one pinned tarball of an install.

    Args:
        install: The install's repository name.
        resolution: The lockfile resolution the tarball is pinned for.

    Returns:
        A repository name that is valid whatever characters the resolution holds,
        and distinct for distinct resolutions.
    """
    safe = "".join([c if c.isalnum() or c in "-._" else "_" for c in resolution.elems()])
    return "{}__{}_{}".format(install, safe, "%x" % (hash(resolution) & 0xffffffff))

def pinned_file_repository_name(install, kind, url, sha256):
    """The name of the repository holding one file an install's pin file pins by URL.

    Bazel prints repository names, so the name depends on nothing of the URL
    that a message may not show: a hash of the whole URL would let a short
    password be found by trying each.

    Args:
        install: The install's repository name.
        kind: `plugin` for an external Yarn plugin, `request` for the answer
            to a network request.
        url: The URL the file is pinned for.
        sha256: The SHA-256 it is pinned with.

    Returns:
        A repository name valid whatever characters the URL holds, short
        enough for a directory name whatever its length, and distinct for
        distinct shown URLs, or digests, of one kind, which `pinned_files`
        checks.
    """
    shown = shown_url(url)
    safe, digest = ["".join([c if c.isalnum() or c in "-._" else "_" for c in text.elems()]) for text in (shown, sha256)]
    return "{}___{}_{}_{}_{}".format(install, kind, safe[:64], "%x" % (hash(shown) & 0xffffffff), digest[:16])

def pinned_files(install, kind, pinned, _fail = fail):
    """The files of one kind a pin file pins by URL, as repositories to create.

    Args:
        install: The install's repository name.
        kind: `plugin` or `request`, which pin file section `pinned` is.
        pinned: That section: each URL to `{"sha256": <hex>}`, a request's
            with `"optional": true` when the pin target did not request it
            again while checking. A missing or malformed section, or entry,
            pins nothing; the install then refuses what needs it, naming the
            pin target. Only `true` makes an entry optional.
        _fail: Called with an error message instead of `fail` in unit tests.

    Returns:
        A dict of repository names to `(urls, sha256, optional)`, or None
        after `_fail` is called. `urls` has more than one when the URLs differ
        only in what a message may not show and are pinned with one digest: the
        file is the same, and Bazel tries each URL in order. It is optional
        when it is for each.
    """
    out = {}
    if type(pinned) != "dict":
        return out
    for url, pin in sorted(pinned.items()):
        if type(pin) != "dict" or type(pin.get("sha256")) != "string":
            continue
        sha256 = pin["sha256"]
        optional = kind == "request" and pin.get("optional") == True
        name = pinned_file_repository_name(install, kind, url, sha256)
        if name in out and shown_url(out[name][0][0]) == shown_url(url) and out[name][1] == sha256:
            out[name] = (out[name][0] + [url], sha256, out[name][2] and optional)
            continue
        if name in out:
            _fail("yarn.install(name = \"{}\"): the pin file's {} and {} are given the same repository name; report this to rules_yarn.".format(install, shown_url(out[name][0][0]), shown_url(url)))
            return None
        out[name] = ([url], sha256, optional)
    return out

def host_of(os_name, os_arch, ldd, case_sensitive):
    """The host as the install repository's `host` attribute names it.

    Its system and CPU as the install repository rule names them, and on Linux
    its libc as our own reading of the header of `/usr/bin/ldd` names it,
    `unknown` when that decides nothing. This is our policy, not Yarn's code.
    The extension could ask Yarn (`module_ctx.execute`), but only with Node.js
    available at extension time, for this one value; instead the driver holds
    the value against the libc Yarn's published `nodeUtils.getArchitecture()`
    reports for the install, and a mismatch fails closed: the install
    repository is not marked reproducible (`repo_metadata`), so Bazel does not
    cache its contents as reproducible. Last,
    `cs` or `ci`: whether the output base's file system tells names apart by
    case, which decides whether packages whose paths differ only by case can
    sit side by side. The driver checks the whole value against the host it
    runs on (`reproducibility` in driver.js).

    Args:
        os_name: `module_ctx.os.name`.
        os_arch: `module_ctx.os.arch`.
        ldd: The text of `/usr/bin/ldd`, or None when it cannot be read.
        case_sensitive: Whether the output base's file system tells names
            apart by case.

    Returns:
        `<os>_<cpu>`, with `_<libc>` on Linux, then `_cs` or `_ci`; or None for
        a host the install does not run on.
    """
    platform = platform_of(os_name, os_arch)
    if platform == None or type(case_sensitive) != "bool":
        return None
    os, cpu = platform
    fs_case = "cs" if case_sensitive else "ci"
    if os != "linux":
        return "{}_{}_{}".format(os, cpu, fs_case)
    libc = "unknown"
    if ldd != None:
        if "GLIBC" in ldd or "GNU libc" in ldd or "GNU C Library" in ldd:
            libc = "glibc"
        elif "musl" in ldd:
            libc = "musl"
    return "{}_{}_{}_{}".format(os, cpu, libc, fs_case)

def _host(module_ctx):
    ldd = None
    if module_ctx.os.name.lower().startswith("linux"):
        path = module_ctx.path("/usr/bin/ldd")
        if path.exists:
            ldd = module_ctx.read(path, watch = "no")

    # The extension's working directory is in the output base, beside the
    # install repositories. Looking a path up watches nothing (8.3.0
    # StarlarkPath.java, `exists`).
    module_ctx.file("case-probe", "")
    case_sensitive = not module_ctx.path("CASE-PROBE").exists

    # An unsupported host is refused by the install repository itself, which
    # names it; the key then holds only that.
    return host_of(module_ctx.os.name, module_ctx.os.arch, ldd, case_sensitive) or "unsupported"

def projects_manifests(tag):
    """Whether an install keeps only some fields of each package.json.

    A plugin of the project may read any field, so one that may load them does
    so only when told to.

    Args:
        tag: The `yarn.install` tag.

    Returns:
        A bool.
    """
    return tag.project_manifests or not (tag.local_plugins or tag.external_plugins)

def _create_install(module_ctx, name, tag, version, host):
    # A pin file that is missing, empty or not a pin file yields no tarballs;
    # the install repository then reports why, and the pin target, which
    # writes the file, still runs from its own repository. `watch` (Bazel 8.3.0
    # StarlarkBaseExternalContext.java) covers the file starting to exist.
    lockfile = tag.lockfile or beside(tag.package_json, "yarn.lock")
    pins_file = tag.pins or beside(tag.package_json, "yarn_pins.json")
    pins_path = module_ctx.path(pins_file)
    module_ctx.watch(pins_path)
    text = module_ctx.read(pins_path) if pins_path.exists else ""
    pins = json.decode(text, default = None) if text.strip() else None
    packages = pins.get("packages", {}) if type(pins) == "dict" and pins.get("version") == 1 and type(pins.get("packages")) == "dict" else {}
    tarballs = {}
    for resolution, pin in sorted(packages.items()):
        if type(pin) != "dict" or type(pin.get("url")) != "string" or type(pin.get("integrity")) != "string":
            continue
        repository = tarball_repository_name(name, resolution)
        yarn_tarball(name = repository, url = pin["url"], integrity = pin["integrity"])
        tarballs["@{}//:package.tgz".format(repository)] = resolution

    # The external plugins' downloads and the network requests' answers the
    # pin file pins, each fetched by Bazel by its SHA-256.
    # An optional answer's repository is named by its status, which says
    # whether Bazel could fetch it.
    downloads = {"optional": {}}
    for kind, section in [("plugin", "plugins"), ("request", "requests")]:
        files = pinned_files(name, kind, pins.get(section) if type(pins) == "dict" and pins.get("version") == 1 else None)
        downloads[kind] = {}
        for repository, (urls, sha256, optional) in files.items():
            yarn_pinned_file(name = repository, install_name = name, urls = urls, sha256 = sha256, optional = optional)
            for url in urls:
                if optional:
                    downloads["optional"][url] = "@{}//:status.json".format(repository)
                else:
                    downloads[kind][url] = "@{}//:file".format(repository)
    project_manifests = projects_manifests(tag)
    yarn_pin_repository(
        name = pin_repository_name(name),
        distribution = tag.distribution,
        external_plugins = tag.external_plugins,
        install_name = name,
        local_plugins = tag.local_plugins,
        lockfile = lockfile,
        manifest_fields = tag.manifest_fields,
        package_json = tag.package_json,
        project_manifests = project_manifests,
        pins = pins_file,
        plugin_inputs = tag.plugin_inputs,
        supported_architectures = tag.supported_architectures,
        yarn = "@{}//:yarn.js".format(tag.distribution),
        yarnrc = tag.yarnrc,
    )
    yarn_project_repository(
        name = project_repository_name(name),
        install_name = name,
        manifest_fields = tag.manifest_fields,
        package_json = tag.package_json,
        yarn = "@{}//:yarn.js".format(tag.distribution),
    )
    yarn_install_repository(
        name = name,
        build = tag.build,
        distribution = tag.distribution,
        external_plugins = tag.external_plugins,
        hoisted = tag.hoisted,
        host = host,
        install_name = name,
        local_plugins = tag.local_plugins,
        lockfile = lockfile,
        manifest_fields = tag.manifest_fields,
        package_json = tag.package_json,
        project_manifests = project_manifests,
        pins = pins_file,
        plugin_files = downloads["plugin"],
        plugin_inputs = tag.plugin_inputs,
        production = tag.production,
        production_cache = tag.production_cache,
        optional_request_files = downloads["optional"],
        request_files = downloads["request"],
        sources = str(tag.sources) if tag.sources else "",
        supported_architectures = tag.supported_architectures,
        tarballs = tarballs,
        verify_links = tag.verify_links,
        workspaces = "@{}//:workspaces.json".format(project_repository_name(name)),
        yarn = "@{}//:yarn.js".format(tag.distribution),
        yarn_version = version,
        yarnrc = tag.yarnrc,
        zip_worker = "@{}//:zip_worker.js".format(zip_worker_repository_name(tag.distribution)),
    )

def _yarn_impl(module_ctx):
    distributions = select_distributions(module_ctx, supported_versions = YARN_VERSIONS.keys())
    for name, version in distributions.items():
        yarn_distribution(
            name = name,
            urls = [YARN_URL_TEMPLATE.format(version = version)],
            integrity = YARN_VERSIONS[version].integrity,
        )
    installs = select_installs(module_ctx, distributions = distributions)
    host = _host(module_ctx) if installs else None
    for name in {tag.distribution: True for tag in installs.values()}:
        pinned = YARN_VERSIONS[distributions[name]]
        yarn_zip_worker(
            name = zip_worker_repository_name(name),
            urls = [YARN_CORE_URL_TEMPLATE.format(version = pinned.core_version)],
            integrity = pinned.core_integrity,
        )
    for name, tag in installs.items():
        _create_install(module_ctx, name, tag, distributions[tag.distribution], host)
    direct, dev = root_repositories(module_ctx, dict(distributions, **installs))
    return module_ctx.extension_metadata(
        root_module_direct_deps = direct,
        root_module_direct_dev_deps = dev,
        reproducible = True,
    )

_distribution = tag_class(
    doc = """Declares a repository that contains an exact Yarn distribution.

The repository's `yarn` target is the Yarn entry point, so `@yarn` refers to it
when the default repository name is used. Pass it to `yarn_binary`.

For each repository name, the module closest to the root module decides the
version. Only the root module may choose a name other than `yarn`.
""",
    attrs = {
        "name": attr.string(
            doc = "Name of the repository. Only the root module may change it.",
            default = DEFAULT_REPOSITORY_NAME,
        ),
        "version": attr.string(
            doc = "Exact Yarn version. It must be a version that rules_yarn records a digest for.",
            mandatory = True,
        ),
    },
)

_install = tag_class(
    doc = """Installs a Yarn project's locked dependencies as Bazel artifacts.

Every package from a registry is fetched by Bazel with the integrity recorded
in `pins`, a file `bazel run @<name>_pin//:pin` writes and the project commits.
The pinned Yarn lays the packages out offline, from those verified tarballs,
and each package becomes its own Bazel artifact.
""",
    attrs = {
        "name": attr.string(
            doc = "Name of the repository holding the installed packages.",
            mandatory = True,
        ),
        "distribution": attr.string(
            doc = "The yarn.distribution repository whose Yarn lays the packages out.",
            default = DEFAULT_REPOSITORY_NAME,
        ),
        "package_json": attr.label(
            doc = """The project's root package.json.

The project's workspaces are the ones the selected Yarn discovers from its `workspaces` field, nested workspaces' included, in the directory of this file, reading none of the project's configuration; nothing lists them. Every directory listing and path through which a workspace could appear is watched, so adding, removing or moving a workspace fetches again, and so does an edit of a field of its `package.json` that the install reads. Fetching fails, naming the cause, and is not kept, when Yarn cannot read the workspaces or takes one outside the project, when a `workspaces` pattern is absolute, reaches outside the project or goes up after a glob, and when a symbolic link to a directory, or to a file outside the project, is anywhere a pattern could pass through, which the install does not follow. See the README's "Workspaces".""",
            mandatory = True,
        ),
        "lockfile": attr.label(
            doc = "The project's yarn.lock. By default, the `yarn.lock` beside `package_json`. Fetching fails, naming it, when there is no such file.",
        ),
        "pins": attr.label(
            doc = "The pin file `bazel run @<name>_pin//:pin` writes, by default the `yarn_pins.json` beside `package_json`, recording a tarball URL and SHA-512 integrity for every npm: entry of the lockfile, and, for a project whose `.yarnrc.yml` lists Yarn plugins, under `external_plugins` the SHA-256 of what each plugin entry's `spec` serves, and, when the install loads every listed plugin, of the answer to each network request Yarn makes resolving the project under the install's conditions, checked by resolving again with only those answers, each fetched only when the install uses it (see the README's \"Project plugins\").",
        ),
        "yarnrc": attr.label(
            doc = "The project's .yarnrc.yml. By default, the one beside `package_json`, if there is one. Yarn itself also reads one in each directory above the project, and the install takes one file: without this attribute, one between the project and the root of its Bazel repository fails the fetch, naming both, and with it, the file it names is the only one read. Only the settings that shape a locked install are taken from it, and the plugins its `plugins` lists when `local_plugins` or `external_plugins` enables them; the file itself never reaches Yarn.",
        ),
        "local_plugins": attr.bool(
            doc = """Whether to load the project's local Yarn plugins: each entry of `.yarnrc.yml`'s `plugins` whose path, resolved against the file's directory, is inside the project and has a file there, which is what Yarn loads (as `yarn plugin import` leaves a plugin under `.yarn/plugins`). The file is an input of the install, loaded by the install's Yarn as Yarn loads it, after rules_yarn's own plugin, with its entry's `checksum`, when given, checked. Off, a project that lists one fails to fetch, naming this attribute. Each request the plugin makes through Yarn's `httpUtils` is answered from the pin file (see the README's "Project plugins"); one it makes another way is not gated, and the repository rule is not sandboxed, so enabling this trusts the plugin's code, the network included. The pin target holds to it as the install does, running and downloading only the plugins the install would load. Off by default.""",
            default = False,
        ),
        "external_plugins": attr.bool(
            doc = """Whether to load the project's external Yarn plugins: each entry of `.yarnrc.yml`'s `plugins` whose path is inside the project with no file there, which Yarn downloads from the entry's `spec`. The pin target pins that URL by its SHA-256; the install takes the file through Bazel's downloader and repository cache, checks the entry's `checksum` with Yarn's own function, and puts it where Yarn would have downloaded it to; it is never fetched live. A file at the plugin's path that is byte for byte that download, as Yarn leaves one in the checkout, is loaded as this plugin too. Off, a project that lists one fails to fetch, naming this attribute. An entry whose path is outside the project is refused whatever this says: Yarn would load it from, or download it to, a file the install cannot declare. Like `local_plugins`, enabling this trusts the plugin's code, the network included. Off by default.""",
            default = False,
        ),
        "plugin_inputs": attr.label_list(
            doc = "Source files of the project its Yarn plugins read, such as a release file a plugin takes versions from, each staged into the install's copy of the project at its path relative to `package_json` and an input of the install, and staged again by the pin target when it records the plugins' requests. Each label names a file: a directory, a `filegroup` or another rule is refused, since a repository rule reads only source files, and so is a file outside the project. Yarn publishes no way to learn which files a plugin reads, so they are listed here.",
        ),
        "project_manifests": attr.bool(
            doc = "Whether the install, the pin target and the archives of `yarn_production_archive` read only the fields of each workspace's `package.json` that Yarn resolves, links and lays out a project by, and those in `manifest_fields`, so that an edit of any other runs none of them again. An install that loads no Yarn plugin of the project, with neither `local_plugins` nor `external_plugins`, always does. One that may load them reads each file whole unless this is set, since a plugin may read any field, and one that reads a field left out finds it missing. See the README's \"What installs again\".",
        ),
        "manifest_fields": attr.string_list(
            doc = "With `project_manifests`, further fields of the workspaces' `package.json` files to keep, for the project's Yarn plugins that read them. A `package.json` in `plugin_inputs` is staged whole instead.",
        ),
        "sources": attr.label(
            doc = """A target whose files are the project's own files, typically a `filegroup` globbing the project.

When given, the install repository copies them into its tree at their paths relative to the directory of `package_json`, creates the links Yarn writes from the root or a workspace to another workspace or to a `link:` directory, and gives the root and each workspace a target, `:workspace` and `:<workspace>/workspace`, holding what it reaches. The install repository's name is not stable, so the target must be visible to every package (`//visibility:public`). A file outside the project, in another repository, or under a `node_modules` or `.yarn` directory is refused. Without it nothing is copied, those links are not created, and building a workspace's target fails naming this attribute.""",
        ),
        "build": attr.string_list(
            doc = """Packages whose native module is built, Linux only: each name's every installed version is built by its locked node-gyp in an action whose Python, make, C/C++ toolchain and Node.js headers come from Bazel. The package's own lifecycle scripts never run. See the README's "Native modules".""",
        ),
        "production_cache": attr.bool(doc = "Whether to give `:production_inputs`, the project's manifests, lockfile and every fetched package, for `yarn_production_archive`. Requires `supported_architectures` to name `os`, `cpu` and `libc`. See the README's \"Offline production archives\"."),
        "production": attr.string_list(
            doc = """Workspaces, by directory relative to the project root (`.` for the root), to give a production closure: exactly what `yarn workspaces focus <workspace> --production` installs with Yarn's `node-modules` linker and lifecycle scripts disabled, as the install's own package artifacts at Yarn's paths. Each gives a target, `:<workspace>/production` (`:production` for the root), carrying `YarnProductionInfo`, and an entry of `PRODUCTION` in the repository's `production.bzl`; each package it holds gets a target, `:store/<name>@<version>-<hash>`. See the README's "Production closures".

Fetching fails, naming the cause, when an entry is not a workspace, the workspace has no `name`, or an entry is given twice; when `supported_architectures` does not name each of `os`, `cpu` and `libc`, since Yarn takes a missing one as the host's; when a package named in `build` is in the closure; when `.yarnrc.yml` sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode`, or a manifest sets `installConfig`; when a workspace in the closure declares `bin`; and when the focus asks the registry for anything the install did not fetch, as it does for a dependency whose range a dev dependency overrides in `yarn.lock`.""",
        ),
        "hoisted": attr.bool(
            doc = """Whether to give `:hoisted`: the whole project's layout as `yarn install` writes it with Yarn's `node-modules` linker, dev dependencies included, lifecycle scripts disabled, as data over the install's own package artifacts (each install path under the project root to its package's directory artifact, the `.bin` entries, the links into workspaces and `link:` directories), for actions that need a hoisted `node_modules` rather than the install's pnpm layout and stage it themselves. It carries `YarnHoistedInfo`; no action copies a package. Without it, nothing about the install changes. See the README's "Hoisted layout".

Fetching fails, naming the cause, when `build` is given, since the layout is the install's unbuilt package artifacts; when `supported_architectures` does not name exactly one `os`, one `cpu` and one `libc`, none of them `current`; when `.yarnrc.yml` sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode`, or a manifest sets `installConfig`; when a workspace declares `bin` (all of these before any Yarn run); when Yarn asks the registry for anything the install did not fetch; when a package's files in Yarn's tree differ from the install's artifact other than by a `.bin` target's execute bit; when Yarn's tree holds a file in a `node_modules`, scope or `.bin` directory other than its two records; and when Yarn writes a link into a package location that is not a `.bin` entry.""",
        ),
        "verify_links": attr.bool(
            doc = """Whether to hold every dependency link the install wrote to the link Yarn's model of the project gives it, failing the fetch, naming each, when a link is missing, points elsewhere, is not a link, or is one Yarn does not give. On by default; turn it off only when a Yarn release places links differently from what the check expects and the fetch fails for that alone.

The installed tree is read from disk, which is what Node.js resolves through. Yarn publishes the dependency graph (each package's dependencies, resolved through `storedResolutions`, and where its linker put each package), but not where the pnpm linker writes the links for it. The check reads that from three conventions of the pnpm linker in Yarn 4.18.0: a package's links are in the `node_modules` beside its store directory; a package that is not a workspace and does not depend on its own name has a link to itself; a workspace's peer-dependency instance shares its workspace's links. A Yarn that changes any of them fails every fetch with this check on. Off, the links on disk are taken as they are, and every other refusal stays: an entry in a `node_modules` that is not a link, a link to anything but an installed package, a workspace or a `link:` directory, a package outside `node_modules/.store`, and every check of the project before Yarn runs. See the README's "Link check".""",
            default = True,
        ),
        "supported_architectures": attr.string_list_dict(
            doc = """Yarn's `supportedArchitectures`: lists under `os`, `cpu` and `libc`, each value a Node.js platform, architecture or C library name, or `current` for the host's.

As in Yarn, each list is a set on its own, so naming two systems and two CPUs admits all four combinations. Empty means the host's.

A target that holds an optional package these leave out fails when it is built for a platform the package is for, naming both.""",
        ),
    },
)

yarn = module_extension(
    implementation = _yarn_impl,
    doc = "Fetches integrity-checked Yarn distributions, and installs Yarn projects' locked dependencies.",
    tag_classes = {
        "distribution": _distribution,
        "install": _install,
    },
    # The install repositories' `host` is the host's. Bazel keeps a
    # reproducible extension's result in the output base and reuses it at
    # every server start, keyed by nothing unless it depends on the system or
    # CPU (8.3.0 BazelLockFileModule.java; 9.2.0
    # SingleExtensionEvalFunction.java). A libc change under one output base
    # is not seen: the driver then finds `host` stale and the install is not
    # reproducible.
    os_dependent = True,
    arch_dependent = True,
)
