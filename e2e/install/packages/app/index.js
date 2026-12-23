// Everything a workspace's target has to resolve from its own copied file: a
// workspace dependency, a link: directory, a package only the root depends on,
// and a file of the root.
module.exports = {
  lib: require("lib"),
  greeting: require("greeting"),
  typescript: require("typescript/package.json").version,
  root: require("../../root.json").from,
};
