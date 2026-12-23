"""Every Yarn bundle the ruleset supports, for the install-state test.

`state_test` proves each version's entry of `FORMATS` in
yarn/private/install/state.js against a state that version's own bundle
writes, so it needs every version of `YARN_VERSIONS`, not only the one `@yarn`
selects. One repository holds them all, so the module names one repository
however many versions there are.
"""

load("//yarn/private:versions.bzl", "YARN_URL_TEMPLATE", "YARN_VERSIONS")

def _yarn_bundles_impl(repository_ctx):
    for version, integrity in repository_ctx.attr.versions.items():
        repository_ctx.download(
            url = repository_ctx.attr.url_template.format(version = version),
            output = "{}/yarn.js".format(version),
            integrity = integrity,
        )

    # A file at the root, by whose runfiles path the test finds the bundles
    # beside it: <version>/yarn.js.
    repository_ctx.file("BUNDLES", "".join(["{}\n".format(v) for v in sorted(repository_ctx.attr.versions)]))
    repository_ctx.file("BUILD.bazel", """\
filegroup(
    name = "bundles",
    srcs = ["BUNDLES"] + glob(["*/yarn.js"]),
    visibility = ["//visibility:public"],
)

exports_files(["BUNDLES"])
""")
    return repository_ctx.repo_metadata(reproducible = True)

_yarn_bundles = repository_rule(
    implementation = _yarn_bundles_impl,
    attrs = {
        "url_template": attr.string(mandatory = True),
        "versions": attr.string_dict(mandatory = True),
    },
)

def _yarn_bundles_extension_impl(module_ctx):
    _yarn_bundles(name = "yarn_bundles", url_template = YARN_URL_TEMPLATE, versions = YARN_VERSIONS)
    return module_ctx.extension_metadata(reproducible = True)

yarn_bundles = module_extension(
    implementation = _yarn_bundles_extension_impl,
    doc = "The `yarn_bundles` repository: every supported Yarn bundle at `<version>/yarn.js`.",
)
