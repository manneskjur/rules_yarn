"""Where a native module can be built with node-gyp, and the make it is built with.

node-gyp builds for the operating system and CPU of the Node.js that runs it.
Neither the Node.js toolchain type nor the C/C++ one says that an execution
platform is the target's: the first names no target platform, and a C/C++
toolchain may build for another. This toolchain type says so.
"""

visibility(["//yarn", "//yarn/private/native"])

# The GNU make MODULE.bazel pins for each CPU, which needs glibc.
PINNED_MAKES = {
    "arm64": Label("@make_linux_arm64//:package/bin/make"),
    "x64": Label("@make_linux_x64//:package/bin/make"),
}

def _yarn_native_build_toolchain_impl(ctx):
    return [platform_common.ToolchainInfo(
        arch = ctx.attr.arch,
        make = ctx.attr.make[DefaultInfo].files_to_run,
        # What to say where it does not run depends on whose it is (build.js).
        pinned_make = ctx.attr.make.label in PINNED_MAKES.values(),
    )]

yarn_native_build_toolchain = rule(
    implementation = _yarn_native_build_toolchain_impl,
    doc = """Says that a Linux platform builds native modules for itself, and with which GNU make.

The ruleset registers one for Linux with glibc on x86_64 and on aarch64. Register
your own, with a `toolchain` of type `@parkrevil_rules_yarn//yarn/native:toolchain_type`,
to build with another make, or on a platform the pinned one does not run on.
""",
    attrs = {
        "arch": attr.string(
            mandatory = True,
            values = ["arm64", "x64"],
            doc = "The CPU, as Node.js's `process.arch` names it.",
        ),
        # A toolchain has its user's target configuration, so a tool of it is
        # taken for the execution platform the toolchain was chosen for.
        # https://bazel.build/versions/9.2.0/extending/toolchains#toolchains-and-configurations
        "make": attr.label(
            mandatory = True,
            allow_files = True,
            cfg = "exec",
            executable = True,
            doc = "GNU make, as a program that runs on that platform: a file, or a target that builds one.",
        ),
    },
)
