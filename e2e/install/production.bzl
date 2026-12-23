"""A consumer of YarnProductionInfo: the production closure as a manifest a test lays out."""

load("@parkrevil_rules_yarn//yarn:providers.bzl", "YarnProductionInfo")

def _rlocation(file):
    # A file's short path in another repository starts with `../<repository>/`.
    return file.short_path[3:] if file.short_path.startswith("../") else "_main/" + file.short_path

def _production_manifest_impl(ctx):
    info = ctx.attr.production[YarnProductionInfo]
    out = ctx.actions.declare_file(ctx.label.name + ".json")
    ctx.actions.write(out, json.encode({
        "packages": [{
            "path": p.path,
            "files": _rlocation(p.files),
            "executables": p.executables,
        } for p in info.packages],
        "links": info.links,
        "directories": info.directories,
    }))
    files = ctx.attr.production[DefaultInfo].files
    return [DefaultInfo(files = depset([out]), runfiles = ctx.runfiles(files = [out], transitive_files = files))]

production_manifest = rule(
    implementation = _production_manifest_impl,
    attrs = {"production": attr.label(providers = [YarnProductionInfo])},
)
