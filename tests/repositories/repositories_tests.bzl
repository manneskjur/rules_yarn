"""Unit tests for the `yarn_distribution` repository rule."""

load("@rules_testing//lib:analysis_test.bzl", "analysis_test")
load("//yarn/private:repositories.bzl", "BUILD_FILE_CONTENT", "yarn_distribution_impl")
load("//yarn/private:versions.bzl", "YARN_CORE_URL_TEMPLATE", "YARN_URL_TEMPLATE", "YARN_VERSIONS")

def _mock_repository_ctx(calls, *, urls, integrity):
    return struct(
        attr = struct(
            integrity = integrity,
            urls = urls,
        ),
        download = lambda **kwargs: calls.append(struct(method = "download", kwargs = kwargs)),
        file = lambda path, content: calls.append(struct(method = "file", kwargs = {"content": content, "path": path})),
        repo_metadata = lambda **kwargs: struct(**kwargs),
    )

def _test_downloads_with_integrity_and_writes_build_file(env):
    calls = []
    metadata = yarn_distribution_impl(_mock_repository_ctx(
        calls,
        urls = ["https://example.com/yarn.js", "https://mirror.example.com/yarn.js"],
        integrity = "sha256-AAAA",
    ))

    env.expect.that_collection([call.method for call in calls]).contains_exactly(["download", "file"]).in_order()
    env.expect.that_dict(calls[0].kwargs).contains_exactly({
        "integrity": "sha256-AAAA",
        "output": "yarn.js",
        "url": ["https://example.com/yarn.js", "https://mirror.example.com/yarn.js"],
    })
    env.expect.that_dict(calls[1].kwargs).contains_exactly({
        "content": BUILD_FILE_CONTENT,
        "path": "BUILD.bazel",
    })
    env.expect.that_str(BUILD_FILE_CONTENT).contains("name = \"yarn\"")
    env.expect.that_str(BUILD_FILE_CONTENT).contains("srcs = [\"yarn.js\"]")
    env.expect.that_str(BUILD_FILE_CONTENT).contains("visibility = [\"//visibility:public\"]")
    env.expect.that_bool(metadata.reproducible).equals(True)

def _test_versions_have_digests_and_urls(env):
    env.expect.that_collection(YARN_VERSIONS.keys()).contains("4.18.0")
    for version, yarn in YARN_VERSIONS.items():
        for integrity in [yarn.integrity, yarn.core_integrity]:
            env.expect.where(version = version).that_bool(
                integrity.startswith("sha256-") or integrity.startswith("sha384-") or integrity.startswith("sha512-"),
            ).equals(True)
            env.expect.where(version = version).that_bool(len(integrity) > len("sha256-")).equals(True)
    env.expect.that_str(YARN_URL_TEMPLATE.format(version = "4.18.0")).equals(
        "https://repo.yarnpkg.com/4.18.0/packages/yarnpkg-cli/bin/yarn.js",
    )
    env.expect.that_str(YARN_CORE_URL_TEMPLATE.format(version = YARN_VERSIONS["4.18.0"].core_version)).equals(
        "https://registry.npmjs.org/@yarnpkg/core/-/core-4.9.1.tgz",
    )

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

def repositories_test_suite(name):
    tests = {
        "test_downloads_with_integrity_and_writes_build_file": _test_downloads_with_integrity_and_writes_build_file,
        "test_versions_have_digests_and_urls": _test_versions_have_digests_and_urls,
    }
    for test_name, impl in tests.items():
        _small_test(test_name, impl)
    native.test_suite(name = name, tests = ["%s" % t for t in tests])
