"use strict";
// What an install keeps of a workspace's package.json:
//
//   node project.js <package.json> <projected.json> <further field>...
//
// The fields Yarn resolves, links and lays a project out by. An edit of any
// other, `scripts` or `exports`, gives the same bytes, so what reads the
// projection is not run again.

const fs = require("node:fs");

// Of the fields Yarn 4.18.0 reads (`Manifest.load`), those its resolution
// (`WorkspaceResolver.resolve`, `Workspace.accepts`), its linkers and the
// ruleset's own refusals use.
const FIELDS = [
  "bin", "cpu", "dependencies", "dependenciesMeta", "devDependencies", "installConfig", "languageName", "libc", "name",
  "optionalDependencies", "os", "packageManager", "peerDependencies", "peerDependenciesMeta", "resolutions", "version", "workspaces",
];

// The others it reads, to run scripts, to pack and publish, and, `type` and
// `preferUnplugged`, in Plug'n'Play. plugin_test holds the two lists to the
// pinned Yarn.
const DROPPED = [
  "browser", "files", "license", "main", "module", "preferUnplugged", "private", "publishConfig", "scripts", "type",
];

// The projection of a package.json's text. The fields are in one order,
// whatever the file's; what each holds keeps its own, which Yarn may see.
function projected(text, further = []) {
  // An empty file is an empty manifest to Yarn (`Manifest.loadFile`). What is
  // not an object has no fields, and the install refuses it, as it is.
  const manifest = JSON.parse(text.replace(/^\uFEFF/, "") || "{}");
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) return `${JSON.stringify(manifest)}\n`;
  const fields = [...new Set([...FIELDS, ...further])].sort();
  return `${JSON.stringify(Object.fromEntries(fields.filter((f) => Object.hasOwn(manifest, f)).map((f) => [f, manifest[f]])), null, 2)}\n`;
}

if (require.main === module) {
  const [from, to, ...further] = process.argv.slice(2);
  fs.writeFileSync(to, projected(fs.readFileSync(from, "utf8"), further));
}

module.exports = {DROPPED, FIELDS, projected};
