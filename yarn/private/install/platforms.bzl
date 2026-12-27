"""The names Node.js, and so a package's `os` and `cpu`, has for a target platform."""

# The constraints of platforms 1.1.0 that Node.js 24 documents a name for
# (https://nodejs.org/docs/latest-v24.x/api/process.html, `process.arch` and
# `process.platform`), which is what a package's `cpu` and `os` give. Those of
# mips say no byte order, and Node.js's names do. `nixos` and `chromiumos` are
# left out: a program for another Linux need not run there.
_CPU = {
    Label("@platforms//cpu:aarch32"): "arm",
    Label("@platforms//cpu:aarch64"): "arm64",
    Label("@platforms//cpu:armv6"): "arm",
    Label("@platforms//cpu:armv7"): "arm",
    Label("@platforms//cpu:i386"): "ia32",
    Label("@platforms//cpu:loongarch64"): "loong64",
    Label("@platforms//cpu:ppc64le"): "ppc64",
    Label("@platforms//cpu:riscv64"): "riscv64",
    Label("@platforms//cpu:s390x"): "s390x",
    Label("@platforms//cpu:x86_32"): "ia32",
    Label("@platforms//cpu:x86_64"): "x64",
}
_OS = {
    Label("@platforms//os:aix"): "aix",
    Label("@platforms//os:android"): "android",
    Label("@platforms//os:freebsd"): "freebsd",
    Label("@platforms//os:linux"): "linux",
    Label("@platforms//os:openbsd"): "openbsd",
    Label("@platforms//os:osx"): "darwin",
    Label("@platforms//os:windows"): "win32",
}

# What a rule that asks for the target platform's names needs as attributes.
PLATFORM_ATTRS = {
    "_cpu": attr.label_keyed_string_dict(default = _CPU),
    "_os": attr.label_keyed_string_dict(default = _OS),
}

# Every platform those name, each `<os>-<cpu>`.
PLATFORMS = ["{}-{}".format(os, cpu) for os in sorted(_OS.values()) for cpu in sorted({cpu: None for cpu in _CPU.values()})]

def target_name(ctx, constraints):
    """Node.js's name for the target platform's operating system or CPU.

    Args:
      ctx: the context of a rule with `PLATFORM_ATTRS`.
      constraints: `ctx.attr._cpu` or `ctx.attr._os`.

    Returns:
      The name, or None where the platform has none of the constraints.
    """
    for constraint, name in constraints.items():
        if ctx.target_platform_has_constraint(constraint[platform_common.ConstraintValueInfo]):
            return name
    return None
