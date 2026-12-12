// packages/app's build script, run by yarn_run as an action.
const fs = require("node:fs");

fs.mkdirSync("dist", {recursive: true});
fs.writeFileSync("dist/app.txt", [require("lib"), require("greeting"), process.env.npm_lifecycle_event].join("|") + "\n");
