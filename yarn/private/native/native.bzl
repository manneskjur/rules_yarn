"""Where a native module can be built with node-gyp.

node-gyp builds for the operating system and CPU of the Node.js that runs it.
Neither the Node.js toolchain type nor the C/C++ one says that an execution
platform is the target's: the first names no target platform, and a C/C++
toolchain may build for another. This toolchain type says so.
"""

visibility(["//yarn/private/native"])

def _yarn_native_build_toolchain_impl(ctx):
    return [platform_common.ToolchainInfo(arch = ctx.attr.arch)]

yarn_native_build_toolchain = rule(
    implementation = _yarn_native_build_toolchain_impl,
    doc = "Says that a platform builds native modules for itself.",
    attrs = {
        "arch": attr.string(mandatory = True, doc = "The CPU, as Node.js's `process.arch` names it."),
    },
)
