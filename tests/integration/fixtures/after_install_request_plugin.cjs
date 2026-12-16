// A Yarn plugin for install_plugins_test.sh that makes a network request
// only once Yarn has installed, never while it resolves: its
// `afterAllInstalled` hook requests, with Yarn's `httpUtils.get`, every URL
// listed one per line in the file beside it named `<this file>.urls`, and
// goes on whatever the answer, so that only the install can tell a refused
// request.
const fs = require("fs");

module.exports = {
  name: "rules-yarn-test-after-install",
  factory: (require) => {
    const {httpUtils} = require("@yarnpkg/core");
    const listed = `${__filename}.urls`;
    return {
      hooks: {
        async afterAllInstalled(project) {
          const urls = fs.existsSync(listed) ? fs.readFileSync(listed, "utf8").split("\n").filter((l) => l !== "") : [];
          await Promise.all(urls.map((url) => httpUtils.get(url, {configuration: project.configuration}).catch(() => null)));
        },
      },
    };
  },
};
