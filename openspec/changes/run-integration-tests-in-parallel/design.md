## Context

Bazel reserves a test's `resources:<name>:<amount>` tags from what the host has, by default every core and 67% of the memory, and starts a test when they fit. `--local_resources`' help documents the tags in both pinned versions (`src/main/java/com/google/devtools/build/lib/exec/ExecutionOptions.java` at 8.3.0 and 9.2.0). Without them, a test of the default size reserves one core and 100 MB, which would start one for every core.

## Goals / Non-Goals

**Goals:** a shorter integration step on both CI platforms, with no number of jobs written anywhere.

**Non-Goals:** sharing set-up between tests; splitting them across CI jobs.

## Decisions

### Tags with measured amounts, in one table

`NEEDS` in `tests/integration/BUILD.bazel` holds a pair for each test. Every process of a test was sampled about twice a second, its Bazel server and the actions that server runs among them, while four tests ran at a time on macOS arm64 with 16 cores and 128 GB.

A second run, with the tags, had about eleven at a time.

- **CPU:** in the first run, a test's processor time over its elapsed time, to the nearest whole core. Processes that lived between two samples are missed, so it is a low estimate.
- **Memory:** the largest sum of resident memory in one sample of either run, up to the next 500 MB. Pages that processes share are counted for each. On that host a server's heap may grow to 32 GB, on a runner with 7 GB to less than 2 GB, so it is a high estimate for CI.

`exclusive` also kept a test from remote execution (`TestTargetProperties.java`). Nothing here configures any, and without the tag it stays so. Whether a test runs in a sandbox does not change.

### No limit on the tests' own Bazels

`OutOfMemoryError: sysctl`, which Bazel 8.3.0 died of three times when these tests ran in parallel by hand on a Mac (2026-12-24 and 25, never in CI), is not a lack of memory. 8.3.0 asks macOS for the size of the list of network interfaces and then for the list; if the list grew between the two, the call fails with ENOMEM, which Bazel turns into that error (`src/main/native/darwin/system_network_stats.cc`, `src/main/native/unix_jni.cc`). 9.2.0 asks again. A smaller heap or fewer threads would not change that, so neither is set.

## Risks / Trade-offs

- [8.3.0 can still die of the error above on macOS] → The flag that turns this measurement off is experimental, which `AGENTS.md` rules out. By its source, 8.3.0 also skips it with `--generate_json_trace_profile=false` and `--always_profile_slow_operations=false` together; nobody has tried that, and the second is undocumented. So the change leaves the crash possible. It cannot happen on Linux or under 9.2.0.
- [A test slows down when others run beside it] → Each has 15 minutes; the slowest took 3 min 26 s alone in CI.
