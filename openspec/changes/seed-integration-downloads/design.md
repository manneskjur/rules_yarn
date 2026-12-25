## Context

Measured on macOS arm64 on 2026-12-25, with Bazel 8.3.0 and 9.2.0, on a consumer that builds with rules_nodejs and llvm: from an empty cache each version downloads about 400 MB. LLVM's source is 174 MB, Apple's SDK 59 MB, Node.js 50 MB.

## Decisions

### A registry directory and `--distdir`, not one shared repository cache

A full repository cache does not keep these Bazels off the network. The tests keep no lockfile, so Bazel has no digest to look a registry's file up by, and asks the registry. With the network blocked and the cache full, both versions failed on `bcr.bazel.build`. Bazel also writes to its cache, and fails on a read-only one, so sharing one would have tests share a writable directory.

A registry at a `file:` URL and `--distdir` directories are only read. With both, the network blocked and Node.js's digests given, both versions built the whole consumer. Each test keeps an empty repository cache of its own, which the tests that fetch again need.

Bazel looks in a `--distdir` by the last part of a URL's path. Two files that share it get a directory each.

The tests get the registry as one directory, not as a glob of its files: a module's overlay may hold a `BUILD.bazel`, and a glob stops there. `install_builds_test` failed on `make`'s overlay for that reason. Each test gets the list too, which has the digest of every file in it, so a test runs again when one changes.

### The outer Bazel downloads the files

A repository rule downloads the host platform's list, each file by its SHA-256. It runs under 9.2.0, which downloads again after a failed DNS lookup (`DownloadManager.isRetryableException`), and its repository cache is what CI keeps. Every target that needs it is `manual`.

There are lists for macOS arm64 and Linux x86_64, which CI runs. A list for another platform would go stale unnoticed, so there the rule fails and says which platforms have one.

### Any other host is a closed port

`--downloader_config` rewrites every URL but those of `127.0.0.1` to port 9 there. A download the list lacks then fails naming its URL. Bazel tries a refused connection 8 times by default, and the whole download again after that, which took 77 s on 8.3.0 and 78 s on 9.2.0; with `--http_connector_attempts=1` it takes 0.1 s.

`--repository_disable_download` was tried first. On both versions:

- it refuses downloads from `127.0.0.1` too, where the tests serve the packages;
- its error names the repository and nowhere the URL;
- it refuses a module's patches from a `file:` registry, unless each is in a `--distdir` too.

`block *` in the downloader's configuration refuses a URL before Bazel looks in the `--distdir`.

The closed port is all that guards the nested Bazels, and `nested_downloads_test` proves it. It holds Bazel's downloader, not a program that a repository rule or a test runs. Yarn is one: it sends telemetry by itself, so the projects of the tests turn that off.

The tests that run in a sandbox were `block-network` as well, which passed on Linux and on macOS 27 and failed on GitHub's macOS 26 runner, in two ways:

- The sandbox refused the nested Bazel's connections to `127.0.0.1` with "Operation not permitted", while Node.js connected ([run 51708635458](https://github.com/manneskjur/rules_yarn/actions/runs/51708635458)).
- With Java held to IPv4 (`-Djava.net.preferIPv4Stack=true`), no nested Bazel's server started ([run 51715617518](https://github.com/manneskjur/rules_yarn/actions/runs/51715617518)).

The likely cause, not proven: Bazel's server needs the IPv6 loopback address in such a sandbox, where it "cannot bind to IPv4-localhost" (`GrpcServerImpl.java`, 9.2.0), and Java's downloads were refused there over an IPv6 socket. So neither works for both. The tag is gone from every platform, since `tags` cannot differ by platform and a second set of targets would cost more than this backstop is worth.

### The lists are recorded

`//tests/integration:update_downloads` runs the tests with the same rewrite, to a server of its own on `127.0.0.1` in place of the closed port. The server downloads each file, hands it on, and notes the URL and SHA-256. Bazel's rewrite drops the URL's scheme, so the server downloads each over https, and a host without it fails the recording. It refuses a request that names no host, or a host with a port, which says nothing of the scheme. Then it writes the whole list. Test runs never start it. The tests it runs do without the old list, whose files may be gone: `--repo_env` tells the repository rule to download nothing.

The lists leave out the registry's `metadata.json` files. The registry writes one again with each version of its module, so its digest would soon be wrong; Bazel says so itself ("metadata.json is not immutable", `IndexRegistry.java`) and gives them no checksum. They only say which versions are yanked, and without one `YankedVersionsFunction` goes on, in 8.3.0 and 9.2.0. So the nested tests do not check for yanked versions, and nothing else does it for them: the root's lockfile is not refreshed (`--lockfile_mode=error`), and lacks eight of their modules, llvm among them. Bazel does not go to the network for a `metadata.json` it is not given. In a test it reads a `file:` URL that is not there, and the recorder answers 404.

Bazel's own records do not cover this: a build event file holds one command's downloads, without digests, and none of `bazel mod` or `bazel info`; and tests change their module graph, so a lockfile at the end lacks what earlier graphs read.

Nothing checks a list for being current. One that lacks a file fails the test that needs it, naming the URL.

### CI keeps the archives, not the repositories

The cache holds the repository cache's `content_addressable` directory and Bazelisk's Bazel. Its key hashes the pins, with no fallback to an older entry, so an entry never gathers what no pin names any more.

## Risks

- A registry's files are trusted on first use: their digest is of what the registry gave when the list was recorded, as in a lockfile. An archive is held to the digest its own rule pins as well.
- The first run after a pin changes needs the network.
