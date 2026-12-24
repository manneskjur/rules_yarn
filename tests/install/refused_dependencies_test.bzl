"""Unit tests of which refused dependencies an offline archive needs."""

load("@bazel_skylib//lib:unittest.bzl", "asserts", "unittest")
load("//yarn/private/install:offline_production.bzl", "refused_dependencies")  # buildifier: disable=bzl-visibility

def _workspace(name, kept = [], kept_development = []):
    return {
        "development": [],
        "dependencies": [],
        "file": None,
        "kept": kept,
        "keptDevelopment": kept_development,
        "manifest": name + "/package.json",
        "refused": [{"dependency": name, "why": "of its own"}],
        "refusedEmpty": [{"dependency": name, "why": "of packageExtensions"}],
    }

# `app` depends on `lib`, and on `tool` for development; none on `other`.
_GRAPH = {
    "always": [],
    "packages": [
        _workspace("app", kept = [1], kept_development = [2]),
        _workspace("lib"),
        _workspace("tool"),
        _workspace("other"),
    ],
    "workspaces": {"app": 0, "lib": 1, "other": 3, "tool": 2},
}

def _refused_dependencies_impl(ctx):
    env = unittest.begin(ctx)
    own, empty = "of its own", "of packageExtensions"
    for what, workspaces, production, overridden, expected in [
        ("a workspace and those kept with it, their own; the others, what they have emptied", ["app"], True, [], {"app": own, "lib": own, "other": empty, "tool": empty}),
        ("with development dependencies, nothing is hidden in those kept", ["app"], False, [], {"other": empty}),
        ("every workspace", [], True, [], {"app": own, "lib": own, "other": own, "tool": own}),
        ("a replaced manifest may leave out its own, and a workspace it alone asks for", ["app"], True, ["app/package.json"], {"other": empty, "tool": empty}),
        ("... but not one that is named too", ["app", "lib"], True, ["app/package.json"], {"lib": own, "other": empty, "tool": empty}),
    ]:
        found = refused_dependencies(_GRAPH, workspaces, production, overridden)
        asserts.equals(env, expected, {one["dependency"]: one["why"] for _, one in found}, what)
        asserts.equals(env, [one["dependency"] + "/package.json" for _, one in found], [manifest for manifest, _ in found], what)
    return unittest.end(env)

_refused_dependencies_test = unittest.make(_refused_dependencies_impl)

def refused_dependencies_test_suite(name):
    unittest.suite(name, _refused_dependencies_test)
