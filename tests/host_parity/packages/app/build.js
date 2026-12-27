// packages/app's build script, run by yarn_run as an action.
const fs = require("node:fs");
const semver = require("semver");

require("@babel/helper-string-parser");
require("react-dom/server");
fs.mkdirSync("dist", {recursive: true});
fs.writeFileSync("dist/app.txt", `${require("lib")}|${semver.patchedByRulesYarnTest}\n`);
