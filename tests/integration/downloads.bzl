"""What the Bazels that the tests in tests/integration run may download, downloaded once for all of them."""

visibility("private")

# The registry is given as one directory: a module's overlay may hold a
# BUILD.bazel, and a glob of files does not look past one. downloads.json, given
# too, names the digest of each file, so a test runs again when one changes.
_BUILD = """\
filegroup(
    name = "files",
    srcs = ["downloads.json"] + glob(
        ["distdir/**"],
        allow_empty = True,
    ) + glob(
        ["registry"],
        allow_empty = True,
        exclude_directories = 0,
    ),
    visibility = ["//visibility:public"],
)
"""

_REGISTRY = "https://bcr.bazel.build/"

def _integration_downloads_impl(repository_ctx):
    # Their values, as Java names them, are in rules_nodejs 6.7.5's
    # nodejs/private/os_name.bzl.
    os = "macos" if repository_ctx.os.name.lower().startswith("mac os") else repository_ctx.os.name.lower()
    arch = {"aarch64": "arm64", "amd64": "x86_64"}.get(repository_ctx.os.arch, repository_ctx.os.arch)
    lists = {
        "linux_x86_64": repository_ctx.attr.linux_x86_64,
        "macos_arm64": repository_ctx.attr.macos_arm64,
    }
    platform = "{}_{}".format(os, arch)
    if platform not in lists:
        fail("the tests in //tests/integration have no list of downloads for {}, only for {}, which CI runs them on".format(platform, " and ".join(sorted(lists))))

    # The command that writes the list anew does without the old one, whose files
    # may be gone.
    if repository_ctx.getenv("RULES_YARN_NO_DOWNLOADS"):
        downloads = {}
    else:
        downloads = json.decode(repository_ctx.read(lists[platform]))["downloads"]
    names = {}
    pending = []
    for url, sha256 in downloads.items():
        if url.startswith(_REGISTRY):
            output = "registry/" + url.removeprefix(_REGISTRY)
        else:
            # Bazel looks in a --distdir by the last part of the URL's path, which
            # two files may share: each then has a directory of its own.
            name = url.split("?")[0].split("/")[-1]
            names[name] = names.get(name, 0) + 1
            output = "distdir/{}/{}".format(names[name], name)
        pending.append(repository_ctx.download(url, output, sha256, block = False))
    for download in pending:
        download.wait()
    repository_ctx.symlink(lists[platform], "downloads.json")
    repository_ctx.file("BUILD.bazel", _BUILD)
    return repository_ctx.repo_metadata(reproducible = True)

integration_downloads = repository_rule(
    implementation = _integration_downloads_impl,
    doc = """A registry and `--distdir` directories, holding the files of the host platform's list.

`//tests/integration:update_downloads` writes the lists.""",
    attrs = {
        "linux_x86_64": attr.label(allow_single_file = True, mandatory = True),
        "macos_arm64": attr.label(allow_single_file = True, mandatory = True),
    },
)
