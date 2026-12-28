"""Unit tests for selecting Yarn distributions in the `yarn` module extension, and the repositories it names for pinned files."""

load("@rules_testing//lib:analysis_test.bzl", "analysis_test")
load("//yarn/private:extensions.bzl", "pinned_file_repository_name", "pinned_files", "projects_manifests", "root_repositories", "select_distributions", "select_installs")
load("//yarn/private/install:pinned_file.bzl", "shown_url")
load("//yarn/private/install:stage.bzl", "beside", "platform_of")

_SUPPORTED_VERSIONS = ["1.0.0", "2.0.0"]

def _module(*, distributions, installs = [], name = "dep", version = "1.2.3", is_root = False):
    return struct(
        is_root = is_root,
        name = name,
        tags = struct(distribution = distributions, install = installs),
        version = version,
    )

def _install(name, distribution = "yarn", dev = False, manifest_fields = [], project_manifests = False):
    return struct(
        dev = dev,
        distribution = distribution,
        manifest_fields = manifest_fields,
        name = name,
        project_manifests = project_manifests,
    )

def _installs(selected_distributions, *modules):
    errors = []
    installs = select_installs(
        struct(modules = list(modules)),
        distributions = selected_distributions,
        _fail = errors.append,
    )
    return struct(errors = errors, installs = installs)

def _distribution(version, name = "yarn", dev = False):
    return struct(
        dev = dev,
        name = name,
        version = version,
    )

def _select(*modules):
    errors = []
    selected = select_distributions(
        struct(modules = list(modules)),
        supported_versions = _SUPPORTED_VERSIONS,
        _fail = errors.append,
    )
    return struct(
        errors = errors,
        selected = selected,
    )

def _report(selected, *modules):
    """Runs root_repositories against a module list, faking is_dev_dependency."""
    module_ctx = struct(
        is_dev_dependency = lambda tag: tag.dev,
        modules = list(modules),
    )
    direct, dev = root_repositories(module_ctx, selected)
    return struct(dev = dev, direct = direct)

def _test_regular_declaration_is_reported_as_regular(env):
    result = _report(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")]),
    )

    env.expect.that_collection(result.direct).contains_exactly(["yarn"])
    env.expect.that_collection(result.dev).contains_exactly([])

def _test_development_declaration_is_reported_as_development(env):
    result = _report(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0", dev = True)]),
    )

    env.expect.that_collection(result.direct).contains_exactly([])
    env.expect.that_collection(result.dev).contains_exactly(["yarn"])

def _test_repository_declared_both_ways_is_regular(env):
    result = _report(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [
            _distribution("1.0.0", dev = True),
            _distribution("1.0.0"),
        ]),
    )

    env.expect.that_collection(result.direct).contains_exactly(["yarn"])
    env.expect.that_collection(result.dev).contains_exactly([])

def _test_dependency_declaration_is_not_reported(env):
    result = _report(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = []),
        _module(name = "dep", distributions = [_distribution("1.0.0")]),
    )

    env.expect.that_collection(result.direct).contains_exactly([])
    env.expect.that_collection(result.dev).contains_exactly([])

def _test_repository_the_extension_did_not_create_is_not_reported(env):
    result = _report(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [
            _distribution("1.0.0"),
            _distribution("2.0.0", name = "yarn_two"),
        ]),
    )

    env.expect.that_collection(result.direct).contains_exactly(["yarn"])
    env.expect.that_collection(result.dev).contains_exactly([])

def _test_each_repository_is_reported_once(env):
    result = _report(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [
            _distribution("1.0.0"),
            _distribution("1.0.0"),
        ]),
    )

    env.expect.that_collection(result.direct).contains_exactly(["yarn"])

def _test_a_default_file_is_beside_package_json(env):
    for package_json, expected in {
        "//:package.json": "//:yarn.lock",
        "//:site/package.json": "//:site/yarn.lock",
        "//apps/site:package.json": "//apps/site:yarn.lock",
        "//apps:site/package.json": "//apps:site/yarn.lock",
    }.items():
        env.expect.that_str(str(beside(Label(package_json), "yarn.lock"))).equals(str(Label(expected)))

def _test_root_module_uses_default_name(env):
    result = _select(
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([])
    env.expect.that_dict(result.selected).contains_exactly({"yarn": "1.0.0"})

def _test_identical_declarations_create_one_repository(env):
    result = _select(
        _module(is_root = True, name = "", distributions = [
            _distribution("1.0.0"),
            _distribution("1.0.0"),
        ]),
    )

    env.expect.that_collection(result.errors).contains_exactly([])
    env.expect.that_dict(result.selected).contains_exactly({"yarn": "1.0.0"})

def _test_root_module_decides_over_dependency(env):
    result = _select(
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")]),
        _module(name = "dep", distributions = [_distribution("2.0.0")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([])
    env.expect.that_dict(result.selected).contains_exactly({"yarn": "1.0.0"})

def _test_closest_dependency_decides_without_root_declaration(env):
    result = _select(
        _module(is_root = True, name = "", distributions = []),
        _module(name = "near", distributions = [_distribution("2.0.0")]),
        _module(name = "far", distributions = [_distribution("1.0.0")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([])
    env.expect.that_dict(result.selected).contains_exactly({"yarn": "2.0.0"})

def _test_ignored_declarations_are_not_validated(env):
    result = _select(
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")]),
        _module(name = "dep", distributions = [_distribution("9.9.9")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([])
    env.expect.that_dict(result.selected).contains_exactly({"yarn": "1.0.0"})

def _test_root_module_may_use_custom_name(env):
    result = _select(
        _module(is_root = True, name = "", distributions = [
            _distribution("1.0.0", name = "yarn_one"),
            _distribution("2.0.0"),
        ]),
    )

    env.expect.that_collection(result.errors).contains_exactly([])
    env.expect.that_dict(result.selected).contains_exactly({
        "yarn": "2.0.0",
        "yarn_one": "1.0.0",
    })

def _test_dependency_custom_name_fails(env):
    result = _select(
        _module(is_root = True, name = "", distributions = []),
        _module(name = "dep", version = "0.1.0", distributions = [_distribution("1.0.0", name = "yarn_one")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([
        "yarn.distribution(name = \"yarn_one\") in module dep@0.1.0: only the root module may use a repository name other than \"yarn\".",
    ])
    env.expect.that_bool(result.selected == None).equals(True)

def _test_conflict_in_deciding_module_fails(env):
    result = _select(
        _module(is_root = True, name = "", distributions = [
            _distribution("1.0.0"),
            _distribution("2.0.0"),
        ]),
    )

    env.expect.that_collection(result.errors).contains_exactly([
        "Conflicting yarn.distribution declarations for repository \"yarn\" in the root module: Yarn 1.0.0 and Yarn 2.0.0. Declare one version per repository name.",
    ])
    env.expect.that_bool(result.selected == None).equals(True)

def _test_unsupported_version_fails(env):
    result = _select(
        _module(is_root = True, name = "", distributions = [_distribution("9.9.9")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([
        "yarn.distribution(version = \"9.9.9\") in the root module: Yarn 9.9.9 is not supported. Supported versions: 1.0.0, 2.0.0.",
    ])
    env.expect.that_bool(result.selected == None).equals(True)

def _test_root_install_is_selected(env):
    result = _installs(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")], installs = [_install("npm")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([])
    env.expect.that_collection(result.installs.keys()).contains_exactly(["npm"])
    env.expect.that_str(result.installs["npm"].distribution).equals("yarn")

def _test_install_in_a_dependency_fails(env):
    result = _installs(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")]),
        _module(name = "dep", version = "0.1.0", distributions = [], installs = [_install("npm")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([
        "yarn.install(name = \"npm\") in module dep@0.1.0: only the root module may declare installs.",
    ])
    env.expect.that_bool(result.installs == None).equals(True)

def _test_duplicate_install_name_fails(env):
    result = _installs(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")], installs = [
            _install("npm"),
            _install("npm"),
        ]),
    )

    env.expect.that_collection(result.errors).contains_exactly([
        "yarn.install declares the repository \"npm\" more than once in the root module. Give each install its own name.",
    ])
    env.expect.that_bool(result.installs == None).equals(True)

def _test_install_named_like_a_distribution_fails(env):
    result = _installs(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")], installs = [_install("yarn")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([
        "yarn.install(name = \"yarn\") in the root module: \"yarn\" is already the name of a yarn.distribution repository.",
    ])
    env.expect.that_bool(result.installs == None).equals(True)

def _test_install_naming_an_unknown_distribution_fails(env):
    result = _installs(
        {"yarn": "1.0.0"},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")], installs = [_install("npm", distribution = "yarn_two")]),
    )

    env.expect.that_collection(result.errors).contains_exactly([
        "yarn.install(name = \"npm\") in the root module names the distribution \"yarn_two\", which no yarn.distribution declares. Declared distributions: yarn.",
    ])
    env.expect.that_bool(result.installs == None).equals(True)

def _test_manifest_fields_need_project_manifests(env):
    def installs(**kwargs):
        return _installs(
            {"yarn": "1.0.0"},
            _module(is_root = True, name = "", distributions = [_distribution("1.0.0")], installs = [_install("npm", manifest_fields = ["backend"], **kwargs)]),
        )

    env.expect.that_collection(installs().errors).contains_exactly([
        "yarn.install(name = \"npm\") in the root module: `manifest_fields` adds to the fields of each package.json that `project_manifests = True` keeps; set that too, or remove `manifest_fields`.",
    ])
    env.expect.that_collection(installs(project_manifests = True).errors).contains_exactly([])

def _test_manifests_are_whole_for_the_projects_plugins(env):
    for local, external, asked, projected in [
        (False, False, False, True),
        (True, False, False, False),
        (False, True, False, False),
        (True, True, False, False),
        (True, True, True, True),
    ]:
        tag = struct(local_plugins = local, external_plugins = external, project_manifests = asked)
        env.expect.that_bool(projects_manifests(tag)).equals(projected)

def _test_install_is_reported_like_a_distribution(env):
    result = _report(
        {"yarn": "1.0.0", "npm": None},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0", dev = True)], installs = [_install("npm")]),
    )

    env.expect.that_collection(result.direct).contains_exactly(["npm", "npm_pin"])
    env.expect.that_collection(result.dev).contains_exactly(["yarn"])

def _test_install_pin_repository_is_reported_with_it(env):
    result = _report(
        {"yarn": "1.0.0", "npm": None},
        _module(is_root = True, name = "", distributions = [_distribution("1.0.0")], installs = [_install("npm", dev = True)]),
    )

    env.expect.that_collection(result.direct).contains_exactly(["yarn"])
    env.expect.that_collection(result.dev).contains_exactly(["npm", "npm_pin"])

def _test_install_whose_pin_repository_is_taken_fails(env):
    for installs, distributions, taken in [
        ([_install("npm"), _install("npm_pin")], [_distribution("1.0.0")], "npm_pin"),
        ([_install("npm")], [_distribution("1.0.0"), _distribution("1.0.0", name = "npm_pin")], "npm_pin"),
    ]:
        result = _installs({d.name: "1.0.0" for d in distributions}, _module(is_root = True, name = "", distributions = distributions, installs = installs))

        env.expect.that_collection(result.errors).contains_exactly([
            "yarn.install(name = \"npm\") in the root module: its pin target is in the repository \"{}\", which is already the name of another repository the yarn extension creates. Give the install, or the other repository, another name.".format(taken),
        ])
        env.expect.that_bool(result.installs == None).equals(True)

def _test_install_whose_converter_repository_is_taken_fails(env):
    for name in ["yarn_zip_worker", "other"]:
        distributions = [_distribution("1.0.0")] + ([_distribution("1.0.0", name = "yarn_zip_worker")] if name == "other" else [])
        result = _installs({d.name: "1.0.0" for d in distributions}, _module(is_root = True, name = "", distributions = distributions, installs = [_install(name)]))

        env.expect.that_collection(result.errors).contains_exactly([
            "yarn.install(name = \"{}\") in the root module: the converter of its distribution is in the repository \"yarn_zip_worker\", which is already the name of another repository the yarn extension creates. Give that repository another name.".format(name),
        ])
        env.expect.that_bool(result.installs == None).equals(True)

def _test_pinned_files_names_a_repository_for_each_well_formed_pin(env):
    errors = []
    files = pinned_files("npm", "request", {
        "https://b.example/x?y=1": {"sha256": "bb"},
        "https://a.example/manifest.json": {"sha256": "aa"},
        "https://c.example/no-digest": {},
        "https://d.example/not-a-mapping": "dd",
        "https://e.example/fallback": {"optional": True, "sha256": "ee"},
        "https://f.example/not-optional": {"optional": "yes", "sha256": "ff"},
    }, _fail = errors.append)

    env.expect.that_collection(errors).contains_exactly([])
    env.expect.that_dict(files).contains_exactly({
        pinned_file_repository_name("npm", "request", "https://a.example/manifest.json", "aa"): (["https://a.example/manifest.json"], "aa", False),
        pinned_file_repository_name("npm", "request", "https://b.example/x?y=1", "bb"): (["https://b.example/x?y=1"], "bb", False),
        pinned_file_repository_name("npm", "request", "https://e.example/fallback", "ee"): (["https://e.example/fallback"], "ee", True),
        pinned_file_repository_name("npm", "request", "https://f.example/not-optional", "ff"): (["https://f.example/not-optional"], "ff", False),
    })
    env.expect.that_dict(pinned_files("npm", "plugin", {"https://a.example/x": {"optional": True, "sha256": "aa"}}, _fail = errors.append)).contains_exactly({
        pinned_file_repository_name("npm", "plugin", "https://a.example/x", "aa"): (["https://a.example/x"], "aa", False),
    })
    env.expect.that_bool(pinned_file_repository_name("npm", "plugin", "https://a.example/x", "aa") != pinned_file_repository_name("npm", "request", "https://a.example/x", "aa")).equals(True)
    env.expect.that_dict(pinned_files("npm", "plugin", None, _fail = errors.append)).contains_exactly({})
    env.expect.that_dict(pinned_files("npm", "plugin", ["https://a.example/x"], _fail = errors.append)).contains_exactly({})

def _test_pinned_files_refuses_two_urls_given_one_name(env):
    # Two URLs alike in their first 64 safe characters whose hashes are
    # equal: Starlark hashes a string as Java's String.hashCode does, under
    # which "Aa" and "BB" are equal.
    prefix = "https://data.example/" + "a" * 64
    errors = []
    files = pinned_files("npm", "request", {prefix + "Aa": {"sha256": "1"}, prefix + "BB": {"sha256": "1"}}, _fail = errors.append)

    env.expect.that_collection(errors).contains_exactly([
        "yarn.install(name = \"npm\"): the pin file's {} and {} are given the same repository name; report this to rules_yarn.".format(prefix + "Aa", prefix + "BB"),
    ])
    env.expect.that_bool(files == None).equals(True)

def _test_a_pinned_url_is_shown_without_a_credential(env):
    for url, shown in {
        "http://[::1]:80/x": "http://[::1]:80/x",
        "https://a.example": "https://a.example",
        "https://a.example/@scope/x:y.cjs": "https://a.example/@scope/x:y.cjs",
        "https://a.example/x?token=hidden#hidden": "https://a.example/x?<redacted>",
        "https://a.example:8443/x": "https://a.example:8443/x",
        "https://me@corp.example:hidden/1@a.example/x": "https://<redacted>",
        "https://user:hidden/1@a.example/x": "https://<redacted>",
        "https://user:hidden@a.example/x": "https://redacted@a.example/x",
        "user:hidden@a.example": "<redacted>",
    }.items():
        env.expect.that_str(shown_url(url)).equals(shown)

def _test_a_pinned_files_repository_name_depends_on_no_credential(env):
    # One file, pinned for URLs that differ only in what is not shown: one
    # repository, which fetches it from any of them.
    first, second = "https://user:a@a.example/x", "https://user:b@a.example/x"
    name = pinned_file_repository_name("npm", "request", first, "aa")
    env.expect.that_str(pinned_file_repository_name("npm", "request", second, "aa")).equals(name)
    for optional in [False, True]:
        env.expect.that_dict(pinned_files("npm", "request", {
            first: {"optional": True, "sha256": "aa"},
            second: {"optional": optional, "sha256": "aa"},
        })).contains_exactly({name: ([first, second], "aa", optional)})

    # Files that differ, or shown URLs that do, have a repository each.
    names = [
        pinned_file_repository_name("npm", "request", url, sha256)
        for url, sha256 in [(first, "aa"), (second, "bb"), ("https://a.example/x", "aa"), ("https://a.example/" + "x" * 64 + "1", "aa"), ("https://a.example/" + "x" * 64 + "2", "aa")]
    ]
    env.expect.that_collection({each: None for each in names}.keys()).has_size(5)

# `rules_testing`'s `unit_test` takes no size, so its tests default to
# MODERATE and every run warns that a test finishing instantly is oversized.
# Driving `analysis_test` directly is the same thing with the size set, over
# the stub target `unit_test` itself uses.
_STUB = "@rules_testing//lib:_stub_target_for_unit_tests"

def _small_test(name, impl):
    analysis_test(
        name = name,
        impl = lambda env, target: impl(env),
        target = _STUB,
        attr_values = {"size": "small"},
    )

def _test_a_host_is_named_as_its_node_js_is(env):
    # As `os.name` and `os.arch` are in Java, which Bazel gives
    # (StarlarkOS.java, 9.2.0). The Windows ones are those GitHub's runners gave.
    for os, arch, expected in [
        ("linux", "amd64", ("linux", "amd64")),
        ("mac os x", "aarch64", ("darwin", "arm64")),
        ("windows server 2025", "amd64", ("windows", "amd64")),
        ("windows 11", "aarch64", ("windows", "arm64")),
        ("freebsd", "amd64", None),
        ("linux", "s390x", None),
    ]:
        env.expect.that_str(str(platform_of(os, arch))).equals(str(expected))

def extensions_test_suite(name):
    tests = {
        "test_a_default_file_is_beside_package_json": _test_a_default_file_is_beside_package_json,
        "test_a_host_is_named_as_its_node_js_is": _test_a_host_is_named_as_its_node_js_is,
        "test_closest_dependency_decides_without_root_declaration": _test_closest_dependency_decides_without_root_declaration,
        "test_conflict_in_deciding_module_fails": _test_conflict_in_deciding_module_fails,
        "test_dependency_custom_name_fails": _test_dependency_custom_name_fails,
        "test_dependency_declaration_is_not_reported": _test_dependency_declaration_is_not_reported,
        "test_install_whose_converter_repository_is_taken_fails": _test_install_whose_converter_repository_is_taken_fails,
        "test_duplicate_install_name_fails": _test_duplicate_install_name_fails,
        "test_install_in_a_dependency_fails": _test_install_in_a_dependency_fails,
        "test_install_is_reported_like_a_distribution": _test_install_is_reported_like_a_distribution,
        "test_install_named_like_a_distribution_fails": _test_install_named_like_a_distribution_fails,
        "test_install_pin_repository_is_reported_with_it": _test_install_pin_repository_is_reported_with_it,
        "test_install_whose_pin_repository_is_taken_fails": _test_install_whose_pin_repository_is_taken_fails,
        "test_install_naming_an_unknown_distribution_fails": _test_install_naming_an_unknown_distribution_fails,
        "test_pinned_files_names_a_repository_for_each_well_formed_pin": _test_pinned_files_names_a_repository_for_each_well_formed_pin,
        "test_a_pinned_files_repository_name_depends_on_no_credential": _test_a_pinned_files_repository_name_depends_on_no_credential,
        "test_a_pinned_url_is_shown_without_a_credential": _test_a_pinned_url_is_shown_without_a_credential,
        "test_pinned_files_refuses_two_urls_given_one_name": _test_pinned_files_refuses_two_urls_given_one_name,
        "test_development_declaration_is_reported_as_development": _test_development_declaration_is_reported_as_development,
        "test_each_repository_is_reported_once": _test_each_repository_is_reported_once,
        "test_identical_declarations_create_one_repository": _test_identical_declarations_create_one_repository,
        "test_ignored_declarations_are_not_validated": _test_ignored_declarations_are_not_validated,
        "test_regular_declaration_is_reported_as_regular": _test_regular_declaration_is_reported_as_regular,
        "test_repository_declared_both_ways_is_regular": _test_repository_declared_both_ways_is_regular,
        "test_repository_the_extension_did_not_create_is_not_reported": _test_repository_the_extension_did_not_create_is_not_reported,
        "test_root_module_decides_over_dependency": _test_root_module_decides_over_dependency,
        "test_root_module_may_use_custom_name": _test_root_module_may_use_custom_name,
        "test_manifest_fields_need_project_manifests": _test_manifest_fields_need_project_manifests,
        "test_manifests_are_whole_for_the_projects_plugins": _test_manifests_are_whole_for_the_projects_plugins,
        "test_root_install_is_selected": _test_root_install_is_selected,
        "test_root_module_uses_default_name": _test_root_module_uses_default_name,
        "test_unsupported_version_fails": _test_unsupported_version_fails,
    }
    for test_name, impl in tests.items():
        _small_test(test_name, impl)
    native.test_suite(name = name, tests = ["%s" % t for t in tests])
