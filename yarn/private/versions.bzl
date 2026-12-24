"""Yarn distributions that rules_yarn can fetch."""

visibility(["//tests/...", "//yarn/..."])

# URL of the standalone Yarn bundle for a version. Corepack downloads Yarn 2
# and later from the same location.
YARN_URL_TEMPLATE = "https://repo.yarnpkg.com/{version}/packages/yarnpkg-cli/bin/yarn.js"

# URL of `@yarnpkg/core`, Yarn's own library, on the npm registry.
YARN_CORE_URL_TEMPLATE = "https://registry.npmjs.org/@yarnpkg/core/-/core-{version}.tgz"

def _yarn(*, integrity, core_version, core_integrity):
    """One supported Yarn: its bundle, and the `@yarnpkg/core` it is built from.

    Args:
        integrity: The Subresource Integrity digest of the bundle, `yarn.js`.
        core_version: The version of `@yarnpkg/core`, from its package.json at
            the tag of the Yarn version (`@yarnpkg/cli/<version>`).
        core_integrity: The digest of that package's tarball, as the npm
            registry publishes it (`dist.integrity`).

    Returns:
        A struct of them.
    """
    return struct(
        core_integrity = core_integrity,
        core_version = core_version,
        integrity = integrity,
    )

# Each supported Yarn version. Add one only after checking the digest of its
# bundle against an upstream record: the `bin/yarn.js` file of
# `@yarnpkg/cli-dist` on the npm registry, or the hash for the version in
# Corepack's `config.json`. //tests/install:zip_worker_test_<version> holds the file the
# install takes from `@yarnpkg/core` to be the one inside the bundle.
YARN_VERSIONS = {
    "4.18.0": _yarn(
        integrity = "sha256-+4sdIL5yoLVEo1vOxMftD/Vamxc8AfGRsCuhZLIFHbU=",
        core_version = "4.9.1",
        core_integrity = "sha512-P8H10ehQBFWL5eR1y/8nLRzFHx1yumgE9P1DQjJ+EIVvqeWo0MjbwQ+ZJjPDT+HqVDslE+e6I/9GrJ7Arbx/8A==",
    ),
}
