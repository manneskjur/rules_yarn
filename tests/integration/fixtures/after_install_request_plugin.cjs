// A Yarn plugin for install_plugins_test.sh that makes network requests
// only once Yarn has installed, never while it resolves: its
// `afterAllInstalled` hook requests, with Yarn's `httpUtils.get`, each URL
// listed in the file beside it named `<this file>.urls`, one `<when> <url>`
// per line, and goes on whatever the answer, so that only the install can
// tell a refused request. `<when>` is the run it requests in: `install`,
// with the pnpm linker; `focus`, a production focus (`yarn workspaces
// focus`); or `hoisted`, an install with the node-modules linker that is not
// a focus. A line of `hidden` is requested, and waited for, by its
// `reduceDependency` hook, for a dependency with a range that begins `hidden:`;
// it then has Yarn look the package's versions up in the registry, and throws
// an error of its own when that is refused.
const fs = require("fs");

module.exports = {
  name: "rules-yarn-test-after-install",
  factory: (require) => {
    const {httpUtils, structUtils} = require("@yarnpkg/core");
    const listed = `${__filename}.urls`;
    const urlsFor = (run) => {
      const lines = fs.existsSync(listed) ? fs.readFileSync(listed, "utf8").split("\n").filter((l) => l !== "") : [];
      return lines.map((l) => l.split(" ")).filter(([when]) => when === run).map(([, url]) => url);
    };
    return {
      hooks: {
        async reduceDependency(dependency, project, locator, initial, {resolver, resolveOptions}) {
          if (dependency.range.startsWith("hidden:")) {
            await Promise.all(urlsFor("hidden").map((url) => httpUtils.get(url, {configuration: project.configuration})));
            try {
              await resolver.getCandidates(structUtils.makeDescriptor(dependency, "npm:^1.0.0"), {}, resolveOptions);
            } catch (e) {
              throw new Error(`no version of ${dependency.name}: ${e.message}`);
            }
          }
          return dependency;
        },
        async afterAllInstalled(project) {
          const focus = process.argv.includes("focus");
          const run = focus ? "focus" : project.configuration.get("nodeLinker") === "node-modules" ? "hoisted" : "install";
          await Promise.all(urlsFor(run).map((url) => httpUtils.get(url, {configuration: project.configuration}).catch(() => null)));
        },
      },
    };
  },
};
