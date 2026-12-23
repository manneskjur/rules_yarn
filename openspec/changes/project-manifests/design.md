## Context

Bazel fetches a repository again when a file it watched changes, by the file's digest. A repository cannot watch part of a file.

## Decisions

### A repository between the checkout and the install

`<name>___project` discovers the workspaces, watches the checkout's manifests and every place a workspace could appear, and writes each manifest twice, whole and projected, with the workspaces' directories and script names. The install watches only what that repository wrote. When an edit leaves the projection's bytes as they were, Bazel fetches the first again and not the second. `install_projection_test` shows it on Bazel 9.2.0 and 8.3.0.

The discovery ran in the install before, so its cost, one start of Yarn, is the same. It runs alone after an edit that installs nothing.

Alternative: projecting in the module extension. The extension would then have to watch the manifests, and every edit would evaluate it again for all of its installs.

### The fields

Those Yarn 4.18.0's `Manifest.load` reads and its resolution or its linkers use, with those the ruleset's own refusals read (`installConfig`, `packageManager`). `project.js` lists them and says what Yarn uses the rest for. `type` and `preferUnplugged` matter to Plug'n'Play alone, which an install does not lay out.

`scripts` is not among them. An install runs none of a workspace's, and an archive already removes them.

### A plugin's fields are named

Yarn gives no way to learn which fields a plugin reads, as it gives none for the files. `manifest_fields` is their counterpart of `plugin_inputs`. The whole manifest whenever a project has plugins was the alternative. It would leave a project with any plugin, however little that reads, with the cost this change removes.

### Archives project what they are given

`manifests` takes any target's file, which no repository can project. An action of its own, `YarnProjectManifest`, does, and the archive action takes its output. An edit of another field runs that small action and, its output unchanged, no archive.

## Risks

- A later Yarn could read a field this list lacks. The list is of the pinned versions' source, and a new Yarn version is a change to `versions.bzl` that must check it.
