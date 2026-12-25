## Context

A search for the consumer's name, its organisation, its trackers and Backstage, over every tracked file at `cd71259`. The archived changes and `openspec/specs/` have none.

## Decisions

| Name | Verdict |
| --- | --- |
| The consumer's name, package scope, Dockerfile path, workspace names and issue numbers in change records | Removed. "The consumer" or "a 46-workspace project" says as much |
| Backstage as the name of the consumer's project | Reworded to "the consumer's project" |
| Backstage, its packages and its CLI where a record's evidence is about them, such as which plugins fail to load from a pnpm tree | Kept. It is a public project, and the evidence means nothing without the name |
| Backstage's Yarn plugin in `install_plugins_test`, its fixtures, `fixture_registry.js` and the README | Kept, as a published third-party plugin. A real one proves more than a copy of our own would |
| `backstage.json` in the attribute documentation of `plugin_inputs` | Replaced with a general example. The README keeps it, where it goes with that plugin |
| `packages/app` and `packages/backend` in records | Kept. They are the names most examples use, this repository's tests included |
| `~/Working/…` and `/tmp/…`, where records say a spike was run | Kept. They name no consumer |
| `better-sqlite3` in the README and `e2e/install/native` | Kept. It is a public package that needs node-gyp, and the test builds and loads it |
| Buildbarn in a comment of `offline_production.js` | Kept. It names the public setting the comment is about |
| `manneskjur/rules_yarn` in links | Kept. This is that repository, and the links are the evidence beside them |
| The module name `parkrevil_rules_yarn` | Kept. It is upstream's, and renaming it would break every label |

## Risks / Trade-offs

- **Nothing stops a new record from naming a consumer.** Review does; a check would have to list the names it forbids.
