"""Where the actions run whose programs need Linux or macOS.

An action takes the first execution platform that has the toolchains it asks for,
and Node.js has one for Windows too. One that asks for this toolchain type as well
is given a Linux or macOS platform, or fails analysis. No constraint says
"one of these systems", so each has a toolchain.
"""

visibility(["//yarn/private/posix"])

def _posix_toolchain_impl(_ctx):
    return [platform_common.ToolchainInfo()]

posix_toolchain = rule(
    implementation = _posix_toolchain_impl,
    doc = "Says that a platform is one of those the toolchains are registered for.",
)
