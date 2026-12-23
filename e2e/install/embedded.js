// The root's `embedded` script, run by yarn_run_test: it finds packages/app's
// build output at a path the checkout does not have, where `placed` put it.
const assert = require("node:assert/strict");
const fs = require("node:fs");

assert.equal(fs.readFileSync("embedded/app/app.txt", "utf8"), "lib from a workspace|greeting from a link: directory|build\n");
console.log("embedded output found");
