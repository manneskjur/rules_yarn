## Context

Bazel reserves a test's `resources:<name>:<amount>` tags from what the host has, by default every core and 67% of the memory, and starts a test when they fit. `--local_resources`' help documents the tags in both pinned versions (`src/main/java/com/google/devtools/build/lib/exec/ExecutionOptions.java` at 8.3.0 and 9.2.0). Without them, a test of the default size reserves one core and 100 MB, which would start one for every core.

## Goals / Non-Goals

**Goals:** a shorter integration step on both CI platforms, with no number of jobs written anywhere.

**Non-Goals:** sharing set-up between tests; splitting them across CI jobs.

## Decisions

### Tags with measured amounts, in one table

`NEEDS` in `tests/integration/BUILD.bazel` holds a pair for each test, with how to measure one beside it. A figure within 5% of its step is given the next, so a run that uses slightly more still fits.

The CPU figure is a low estimate, since processes that lived between two readings are missed. The memory figure is a high one for CI: pages that processes share are counted for each, and on the measuring host a server's heap may grow to 32 GB, on a runner with 7 GB to less than 2 GB.

`exclusive` also kept a test from remote execution (`TestTargetProperties.java`). Nothing here configures any, and without the tag it stays so. Whether a test runs in a sandbox does not change.

### Each nested Bazel is held to its test's figures

Left alone, a nested Bazel runs as many actions as the whole host has room for, beside other tests that do the same. The test gets its `NEEDS` pair in its environment, and `consumer.sh` writes it to the consumer's `.bazelrc` as `--local_resources=cpu=` and `--local_resources=memory=`. So both Bazels go by one entry. It limits what the nested Bazel's actions reserve, not its server's heap or threads, or what a repository rule runs.

### No cap on the nested Bazels' heap

`OutOfMemoryError: sysctl`, which Bazel 8.3.0 died of three times when these tests ran in parallel by hand on a Mac (2026-12-24 and 25, never in CI), is not a lack of memory. 8.3.0 asks macOS for the size of the list of network interfaces and then for the list; if the list grew between the two, the call fails with ENOMEM, which Bazel turns into that error (`src/main/native/darwin/system_network_stats.cc`, `src/main/native/unix_jni.cc`). 9.2.0 asks again. A smaller heap would not change that, so none is set.

## Risks / Trade-offs

- [8.3.0 can still die of the error above on macOS] → The flag that turns this measurement off is experimental, which `AGENTS.md` rules out. By its source, 8.3.0 also skips it with `--generate_json_trace_profile=false` and `--always_profile_slow_operations=false` together; nobody has tried that, and the second is undocumented. So the change leaves the crash possible. It cannot happen on Linux or under 9.2.0.
- [A test slows down when others run beside it] → Each has 15 minutes; the slowest took 3 min 52 s alone in CI (run 51752434387).
