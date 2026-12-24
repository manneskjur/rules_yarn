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

### Whole for a project's plugins, unless the consumer says otherwise

Yarn gives no way to learn which fields a plugin reads, as it gives none for the files. A plugin that finds a field missing may give another result and no error. So an install that may load a plugin of the project, by `local_plugins` or `external_plugins`, reads each manifest whole, and so do its pin target and its archives. `project_manifests = True` asks for the projection, and `manifest_fields` names what the plugins read besides. They are two attributes because an empty list cannot say whether the consumer has looked. `manifest_fields` alone is refused, since it would have no effect.

The two attributes decide it, not the plugins `.yarnrc.yml` lists: an install that lists one and has neither attribute fails. One that has an attribute and lists none reads the manifests whole, which costs installs and never a wrong one.

Rejected: a manifest that reports a field when a plugin reads it. `Manifest.load` reads most fields by name for every manifest, and plugins read the properties it sets, or the file itself.

### Archives project what they are given

`manifests` takes any target's file, which no repository can project. An action of its own, `YarnProjectManifest`, does, and the archive action takes its output. An edit of another field runs that small action and, its output unchanged, no archive.

## Risks

- A later Yarn could read a field this list lacks. `plugin_test` records what the pinned Yarn's `Manifest.load` reads and fails for a field that is on neither list of `project.js`. That test does not see a field read only when another has a value, nor one Yarn's other code reads from `Manifest.raw`.
