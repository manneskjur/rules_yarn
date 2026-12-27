## Context

`ctx.actions.symlink` with a `target_path` makes one link in one action, which runs inside Bazel and starts no process. An action that runs a program can declare many links with `declare_symlink`, each still an artifact of its own.

## Decision

Links stay one action each. Batches were measured and are slower.

14,701 links made up for the purpose, three cold runs each on a 16-core Mac (arm64), 2026-12-27, with `--local_resources=cpu=4`:

| | Bazel 9.2.0 | Bazel 8.3.0 |
| --- | --- | --- |
| One action for each link | 0.5 to 0.9 s | 0.6 to 1.0 s |
| 16 actions | 1.4 to 1.6 s | 1.5 to 1.7 s |
| 64 actions | 2.1 s | 2.1 to 2.5 s |

On a copy of the project with 3,200 packages, analysis took 0.51 to 0.56 s with and without batches. With 16 batches, and no action that builds GNU make, the action cache was 3.1 MB and not 3.9 MB.

## The design, if taken up

- **16 actions, split by the directory that holds the link.** Each runs a small Node.js program over a list of links.
- **Inputs stay as narrow as they are.** In 163 actions of a sample of that project's targets, every input set was the same with batches and without.

## Rejected

- **One directory artifact for each package's links.** Bazel does not support links inside one ([`declare_symlink`](https://bazel.build/versions/9.2.0/rules/lib/builtins/actions#declare_symlink)).
- **One action for all links.** Its result in a remote cache would be about 6.1 MB by estimate, over gRPC's default limit of 4 MB for a message. The largest of 16 would be about 0.5 MB.

## Risks / Trade-offs

- Each batch is a process, so it also goes through the remote cache or executor, which today's links do not. That cost was not measured.
- One link that changes makes its whole batch run again, though not what reads the other links.
