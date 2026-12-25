// A Yarn plugin for tests/install/project_plugins_test.js, standing for a
// project's own plugin that makes network requests through Yarn's
// `httpUtils`, as a published third-party plugin (Backstage's) does:
//
// - `yarn test-request --url <url> [--method <m>] [--body <text>]
//   [--header <name>=<value>] [--json]` makes one request with
//   `httpUtils.request` and prints {ok, body} or {ok, error} as JSON;
// - its `reduceDependency` hook makes, once, every request listed one per
//   line in the file beside it named `<this file>.urls`, and waits for them:
//   a line is a URL, fetched with `httpUtils.get`, or a JSON object
//   {url, method, body, headers, optional, then, late, once} — `optional`:
//   a failure is recovered from; `then`: a URL fetched, not waited for, once
//   `url` answers; `late`: a file to write, a second after, what a request
//   to `url` then gave (`ok` or the error); `once`: a file whose existence
//   skips the request, written when it is made, so that only the first run
//   makes it, as a fallback raced against a slow answer is made in one run
//   and not another. When the environment sets
//   RULES_YARN_TEST_REDIRECT, every request goes to that URL instead, as a
//   plugin whose URL depends on the environment would;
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
      body = Option.String("--body");
      header = Option.String("--header");
      json = Option.Boolean("--json", false);

      async execute() {
        const configuration = await Configuration.find(this.context.cwd, this.context.plugins);
        const headers = this.header === undefined ? undefined : Object.fromEntries([this.header.split("=")]);
        try {
          const response = await httpUtils.request(this.url, this.body ?? null, {configuration, method: this.method, headers, jsonResponse: this.json});
          this.context.stdout.write(JSON.stringify({ok: true, body: this.json ? response.body : Buffer.from(response.body).toString("utf8")}));
        } catch (e) {
          this.context.stdout.write(JSON.stringify({ok: false, error: e.message}));
        }
        return 0;
      }
    }

    const listed = `${__filename}.urls`;
    let fetched = null;
    const made = (configuration, entry) => {
      if (entry.once) {
        if (fs.existsSync(entry.once)) return null;
        fs.writeFileSync(entry.once, "");
      }
      const url = process.env.RULES_YARN_TEST_REDIRECT ?? entry.url;
      const answer = httpUtils.request(url, entry.body ?? null, {configuration, method: entry.method ?? "GET", headers: entry.headers});
      if (entry.then) answer.then(() => httpUtils.get(entry.then, {configuration}).catch(() => null), () => null);
      if (entry.late) {
        setTimeout(() => {
          httpUtils.get(url, {configuration}).then(() => fs.writeFileSync(entry.late, "ok"), (e) => fs.writeFileSync(entry.late, e.message));
        }, 1000);
      }
      return entry.optional ? answer.catch(() => null) : answer;
    };
    return {
      configuration: {
        rulesYarnTestSetting: {description: "A setting of the test plugin", type: SettingsType.STRING, default: ""},
      },
      commands: [RequestCommand],
      hooks: {
        async reduceDependency(dependency, project) {
          if (fetched === null) {
            const lines = fs.existsSync(listed) ? fs.readFileSync(listed, "utf8").split("\n").filter((l) => l !== "") : [];
            const entries = lines.map((l) => (l.startsWith("{") ? JSON.parse(l) : {url: l}));
            fetched = Promise.all(entries.map((entry) => made(project.configuration, entry)));
          }
          await fetched;
          return dependency;
        },
      },
    };
  },
};
