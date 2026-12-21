# Prepare Yarn production dependencies in a Bazel action

Expose a production archive action over the project's manifests, lockfile and checked Yarn cache. Run Yarn focus without network or lifecycle scripts, preserve its hoisted paths and relative links, and use the archive with standard Bazel packaging rules.
