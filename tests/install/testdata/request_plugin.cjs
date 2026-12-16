// A Yarn plugin for tests/install/project_plugins_test.js, standing for a
// project's own plugin that makes network requests through Yarn's
// `httpUtils`, as the Backstage Yarn plugin does:
//
// - `yarn test-request --url <url> [--method <m>] [--json]` makes one request
//   with `httpUtils.request` and prints {ok, body} or {ok, error} as JSON;
// - its `reduceDependency` hook fetches, once, with `httpUtils.get`, every URL
//   listed one per line in the file beside it named `<this file>.urls`;
// - it defines a setting, `rulesYarnTestSetting`, so that a `.yarnrc.yml`
//   setting it can be told apart.
const fs = require("fs");

module.exports = {
  name: "rules-yarn-test-requests",
  factory: (require) => {
    const {Configuration, SettingsType, httpUtils} = require("@yarnpkg/core");
    const {BaseCommand} = require("@yarnpkg/cli");
    const {Option} = require("clipanion");

    class RequestCommand extends BaseCommand {
      static paths = [["test-request"]];
      url = Option.String("--url", {required: true});
      method = Option.String("--method", "GET");
      json = Option.Boolean("--json", false);

      async execute() {
        const configuration = await Configuration.find(this.context.cwd, this.context.plugins);
        try {
          const response = await httpUtils.request(this.url, null, {configuration, method: this.method, jsonResponse: this.json});
          this.context.stdout.write(JSON.stringify({ok: true, body: this.json ? response.body : Buffer.from(response.body).toString("utf8")}));
        } catch (e) {
          this.context.stdout.write(JSON.stringify({ok: false, error: e.message}));
        }
        return 0;
      }
    }

    const listed = `${__filename}.urls`;
    let fetched = null;
    return {
      configuration: {
        rulesYarnTestSetting: {description: "A setting of the test plugin", type: SettingsType.STRING, default: ""},
      },
      commands: [RequestCommand],
      hooks: {
        async reduceDependency(dependency, project) {
          if (fetched === null) {
            const urls = fs.existsSync(listed) ? fs.readFileSync(listed, "utf8").split("\n").filter((l) => l !== "") : [];
            fetched = Promise.all(urls.map((url) => httpUtils.get(url, {configuration: project.configuration})));
          }
          await fetched;
          return dependency;
        },
      },
    };
  },
};
