"""Unit tests of the run rules' path functions."""

load("@bazel_skylib//lib:unittest.bzl", "asserts", "unittest")
load("//yarn/private/run:run.bzl", "owner", "owners")

def _owner_impl(ctx):
    env = unittest.begin(ctx)
    workspaces = owners([".", "packages/a", "packages/A", "packages/b", "packages/b/nested"])
    for path, expected in {
        "README.md": ".",
        "packages/B/x.txt": "packages/b",
        "packages/b/NESTED/x.txt": "packages/b/nested",
        "packages/b/nested": "packages/b",
        "packages/b/x.txt": "packages/b",
        "packages/c/x.txt": ".",
        # A disk that tells case apart can hold both of these workspaces.
        "packages/A/x.txt": "packages/A",
        "packages/a/x.txt": "packages/a",
    }.items():
        asserts.equals(env, expected, owner(path, workspaces), path)
    return unittest.end(env)

_owner_test = unittest.make(_owner_impl)

def run_test_suite(name):
    unittest.suite(name, _owner_test)
