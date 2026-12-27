## Context

On GitHub's `windows-latest` and `windows-11-arm`, an install of `tests/host_parity` failed with `yarn.install cannot run on this host (windows server 2025, amd64)` (2026-12-27). Letting the host through is not enough: Windows has no execute bits, writes links with absolute targets, and names paths another way, and each of these reached what the install writes.

## Decisions

### The install is the one Linux makes

What a host cannot tell is taken from Yarn's own record, not guessed.

- **Execute bits.** Node.js reports none on Windows. They are read from Yarn's zip of each package, which the install already has. For the hoisted and production trees, Yarn also makes each `.bin` target executable (NodeModulesLinker.ts, 4.18.0), so those are added.
- **`.bin` entries.** Yarn's node-modules linker writes links elsewhere and, on Windows, a file and a `.cmd` file. `.yarn-state.yml` records what each leads to, and the install uses the links that it stands for.
- **Links to directories.** They are junctions, with absolute targets, and are made relative again.

The archives take the bits from the zip on every host. The hoisted and production trees read modes and links from disk where the host has them, as before.

### `tests/host_parity` compares hosts

Each CI host writes a digest of every file and link of the install, of the key of every action of a Linux build that uses it (a package script, a test, declarations, an archive, the hoisted tree and a production closure), and of every source file those actions take, the ruleset's programs included. A job compares them. With the same commands and inputs a remote cache gives the same results. The build is analysed for a platform named in the module, so no executor is needed.

Three settings keep the host out of a test's action, and the README gives them: Bazel turns runfiles off on Windows and takes `PATH` from the system it runs on (`BazelRuleClassProvider.java`, `SHELL_ACTION_ENV`, 9.2.0, which names `--action_env=PATH` as the way round), and `rules_shell` 0.8.0 looks for Bash on a host that is the target's system. Every action's command names the output directory, which Bazel calls after the host's CPU unless a flag says otherwise.

Two flags do, and the README recommends using one of them, listing both, since neither is without a drawback. `--cpu`, with `--host_cpu`, gives the name; Bazel 9.2.0 calls `--cpu` deprecated in favour of `--platforms` (CoreOptions.java), which alone does not rename the directory. `--experimental_platform_in_output_dir` takes the name of the platform; it is experimental. AGENTS.md rules out both kinds of flag for the ruleset, which uses neither: a consumer that shares a cache between hosts chooses, as the maintainer decided on 2026-12-27. `tests/host_parity` compares a build with each.

### The run is told where links lead

Bazel on Windows writes a declared link with an absolute target (WindowsFileSystem.java, `createSymbolicLink`, 8.3.0 and 9.2.0), and `yarn_run` copied links by reading them. The rule knows each target from the install, so it passes them in the listing.

The links between packages in the store stay Bazel's own. An executor gets them with the targets Bazel holds, which its execution log shows. On `windows-latest`, Bazel 9.2.0, 2026-12-27, all 74 links among the inputs of `//packages/app:build` (GitHub Actions runs 52091128480 and 52091778531):

| Build | Targets |
| --- | --- |
| No cache or executor | absolute, and the action runs on the host, where they lead right |
| `--disk_cache`, with `--remote_download_outputs` `all`, `minimal` and the default | relative |
| The same after a build without a cache, and again after `bazel shutdown` | relative |

No remote executor was at hand for this. A disk cache makes Bazel compute the same action digest that a remote cache or executor is asked by.

### The kind of a link is declared

A link on Windows is to a file or to a directory, and its target may not exist yet when it is written. `actions.symlink` takes the kind (`target_type`) in 8.6.0 and 9.0.0. `bazel_features` says whether it is there (`symlink_action_has_target_type`, from 1.40.0). Without it the links would be broken, so an install on Windows with an older Bazel fails and names the version.

### Windows' own environment

Yarn and scripts get Windows' names for the home, temporary and application data folders, all in scratch space, and `SystemRoot`, which programs there need to start. A script also gets `ComSpec`, `PATHEXT` and a `PATH` of Node.js and the system's directories. `env` may not set those on Windows, nor a name that only its case tells from one fixed on every host, since Windows takes the two for one: the rule passes such names to the driver, which knows the host. Elsewhere they mean nothing and stay a script's own.

The install's own temporary directory is named by `TEMP` and `TMP` as well as `TMPDIR`, because Node.js reads those on Windows (24.21.0, `lib/os.js`, `tmpdir`). The driver refuses to start if one of them leads out of the repository.

### Line endings

Git for Windows may check files out with CRLF, and the ruleset's programs are inputs of a consumer's actions, so their keys would differ. `.gitattributes` fixes LF.

### Names Windows reads as paths

`\` and `:` may be in a file's name on Linux. On Windows they lead elsewhere, so a package that holds such a name is refused when it is unpacked there. So is a path of `placed`, an extra input or an output, which the rules check by splitting at `/` alone, and for these a name ending in a dot or a space too, which Windows drops ([Naming files](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file)).

## Risks / Trade-offs

- **`.bin` links need the right to create symbolic links.** Windows gives it with Developer Mode, or to an administrator. Bazel needs `--windows_enable_symlinks` for the same links. Without the right, `yarn_run` fails and says so.
- **What runs in Bash does not run on Windows.** The launcher of `yarn_binary`, `yarn_run_test` and the pin target is a Bash script, and `rules_shell`'s Windows toolchain needs another kind of launcher.
