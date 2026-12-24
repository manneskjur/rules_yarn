"use strict";
// Keeps `yarn workspaces focus` from running an install script, for a production
// closure (driver.js) and an archive (offline_production.js).

const fs = require("node:fs");

// A package.json as Yarn takes it (`Manifest.loadFile`): with a byte-order mark,
// too, and an empty file for an empty manifest.
const readManifest = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "") || "{}");

// Takes out of a copy of a workspace's manifest what Yarn runs whatever
// `enableScripts: false` says: the workspace's own install scripts (Yarn 4.18.0,
// Project.ts, `linkEverything`), for which `yarn workspaces focus` has no
// `--mode=skip-build`, and, in the root's, a package's that
// `dependenciesMeta.<package>.built: true` names.
function withoutInstallScripts(file) {
  const manifest = readManifest(file);
  for (const script of ["preinstall", "install", "postinstall"]) delete manifest.scripts?.[script];
  for (const entry of Object.values(manifest.dependenciesMeta ?? {})) {
    if (entry?.built === true) entry.built = false;
  }
  fs.writeFileSync(file, JSON.stringify(manifest));
}

module.exports = {readManifest, withoutInstallScripts};
