"""A package of a conda channel, as the files it holds."""

visibility("private")

# A .conda file is a zip that holds the package's files as pkg-<name>.tar.zst
# (https://conda.org/learn/ceps/cep-0035).
# Bazel extracts both: https://bazel.build/versions/9.2.0/rules/lib/builtins/repository_ctx#extract
# and, at 8.3.0, DecompressorValue.java of its repository package.
def _conda_package_impl(repository_ctx):
    url = repository_ctx.attr.url
    name = url.rpartition("/")[2].removesuffix(".conda")
    repository_ctx.download(url, "conda.zip", sha256 = repository_ctx.attr.sha256)
    repository_ctx.extract("conda.zip", "conda")
    repository_ctx.extract("conda/pkg-{}.tar.zst".format(name), "package")
    repository_ctx.delete("conda.zip")
    repository_ctx.delete("conda")
    repository_ctx.file("BUILD.bazel", "exports_files({})\n".format(repr([
        "package/" + file
        for file in repository_ctx.attr.exports
    ])))
    return repository_ctx.repo_metadata(reproducible = True)

conda_package = repository_rule(
    implementation = _conda_package_impl,
    doc = "The files of one build of a conda package, in `package/`. What the package depends on is not fetched.",
    attrs = {
        "exports": attr.string_list(mandatory = True, doc = "The package's files to make targets of."),
        "sha256": attr.string(mandatory = True, doc = "The SHA-256 of the `.conda` file."),
        "url": attr.string(mandatory = True, doc = "The `.conda` file."),
    },
)
