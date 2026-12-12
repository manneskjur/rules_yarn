// packages/app's test script, run by yarn_run_test through Yarn.
const assert = require("node:assert/strict");

assert.equal(require("lib"), "lib from a workspace");
assert.equal(require("greeting"), "greeting from a link: directory");
assert.equal(process.env.npm_package_name, "app");
assert.equal(process.env.npm_lifecycle_event, "test");
assert.equal(process.env.CI, "true");
console.log("app's test passed");
