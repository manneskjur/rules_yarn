## Why

An install that is refused, by pins that do not match `yarn.lock` or for any other reason, still gave a repository: one with targets that fail for `:node_modules` and the production entries, and no others. So `bazel build @npm//:node_modules/left` said `no such target`, without the cause or what to run. With 11 of the 33 pins of `e2e/install` stale, `bazel build -k //...` printed 22 `no such target` lines, and named each package twice, each time with the command.

The repository was kept so that `:pin` could run. `:pin` has since had a repository of its own.

## What Changes

- **BREAKING**: a refused install fails its fetch, so every label of its repository gives the reason. Its targets that failed when built are gone, `production.bzl` among them.
- The message is short, since Bazel gives it again for each target that needs the repository: the cause and what to run in one line, at most two more refusals, and how many there are besides. A long line is cut in its middle, but never loses the pin target's command. Of Yarn's output it gives the line that says why: what ended Yarn, or the last message Yarn itself marks as an error, which it does with `--json`; the output is shown as Yarn prints it without. A crash of the driver is told the same way.
- Where that leaves something out, the whole text is printed once, before the error. A file cannot hold it: Bazel deletes the directory of a repository that failed. It is a `DEBUG` message, so `--ui_event_filters` can hide it, which the message says.
- Pins that do not match are one refusal, naming three packages with the versions locked and pinned, and how many more. The command is there once.
- An empty pin file is refused as a missing one is, alone.
- `integration_tests` is made from the lists the tests are made from. It was kept by hand, and lacked `install_defaults_test` on both Bazel versions, so CI did not run them, though they check what refusals say.

## Impact

`yarn/private/install/{stage.bzl,repository.bzl,project_repository.bzl,check.js,driver.js}`, README, tests.

- What does not depend on the install builds, and `bazel query //...` and `deps()` of it answer, as before. A package whose `BUILD` file loads the install's `production.bzl` does not load, as before.
- `bazel query 'deps(T)'` for a target that reaches the install fails with the reason, where it answered if every label it reached was one of the few that were there. `--keep_going` answers for the rest.
- Bazel keeps no failed fetch, so each command that needs the install checks again until it is mended. For `e2e/install`, whose pins are refused before Yarn installs, the whole command took 0.6 s. A refusal that only Yarn's install finds repeats that install; downloads stay in Bazel's repository cache.
