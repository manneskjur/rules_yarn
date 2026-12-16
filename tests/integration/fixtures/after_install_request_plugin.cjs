// A Yarn plugin for install_plugins_test.sh that makes network requests
// only once Yarn has installed, never while it resolves: its
// `afterAllInstalled` hook requests, with Yarn's `httpUtils.get`, each URL
// listed in the file beside it named `<this file>.urls`, one `<when> <url>`
// per line, and goes on whatever the answer, so that only the install can
// tell a refused request. `<when>` is the run it requests in: `install`,
// with the pnpm linker; `focus`, a production focus (`yarn workspaces
// focus`); or `hoisted`, an install with the node-modules linker that is not
// a focus.
const fs = require("fs");

module.exports = {
  name: "rules-yarn-test-after-install",
  factory: (require) => {
    const {httpUtils} = require("@yarnpkg/core");
    const listed = `${__filename}.urls`;
    return {
      hooks: {
        async afterAllInstalled(project) {
          const focus = process.argv.includes("focus");
          const run = focus ? "focus" : project.configuration.get("nodeLinker") === "node-modules" ? "hoisted" : "install";
          const lines = fs.existsSync(listed) ? fs.readFileSync(listed, "utf8").split("\n").filter((l) => l !== "") : [];
          const urls = lines.map((l) => l.split(" ")).filter(([when]) => when === run).map(([, url]) => url);
          await Promise.all(urls.map((url) => httpUtils.get(url, {configuration: project.configuration}).catch(() => null)));
        },
      },
    };
  },
};
