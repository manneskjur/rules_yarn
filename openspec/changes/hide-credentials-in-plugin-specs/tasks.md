## 1. Tests, failing first

- [x] 1.1 `project_plugins_test`: an entry's `spec` hides a credential and its `downloadUrl` keeps it; an entry Yarn cannot load; a file Yarn cannot parse. Seen to fail first.
- [x] 1.2 `yarnrc_test`: a file js-yaml cannot parse. It failed first with the message quoting `https://hidden-user:h ...`, cut before the `@`, and on an alias and a tag quoted in the parser's reason.
- [x] 1.3 `install_plugins_test`: the four messages of `repository.bzl`, each for a `spec` with a user name, a password and a token, none of which may be anywhere in what the build prints. They failed first, and fail again with the messages naming `downloadUrl`.
- [x] 1.4 `install_plugins_test`: a pin written by hand for a `spec` with a token. It fails with the pin looked up by the shown `spec`. And that its failed download shows no token in the install's message. The test runs on Bazel 8.3.0 too.
- [x] 1.5 `extensions_tests`: a pinned URL as a message shows it, and a repository's name that is the same for two passwords.

## 2. Code

- [x] 2.1 `spec` and `downloadUrl` in `check.js`; `repository.bzl` and `pin.cjs` download from and compare with `downloadUrl`.
- [x] 2.2 `check.js` (`yamlFault`) says what is wrong with a file and where, for both parsers.
- [x] 2.3 `pinned_file.bzl` (`shown_url`), used by its message and by `extensions.bzl`.
- [x] 2.4 README.

## 3. Checks

- [x] 3.1 Review by a reader without the implementation's history (2026-12-29): the ordinary path sound; eight ways a credential still reached a message, all fixed: the parser's reason, the install's message about a pinned download, keys of an entry, a `spec` that only contains a URL, an untested redaction, an unescaped `/`, a URL in a path, and a repository's name. Its second reading found a user name with an `@`, two queries with one hash, and hosts hidden for the punctuation after them, fixed too. Its third found the limit on unescaped passwords stated too narrowly, and one part of the pattern untested, both fixed. The pull request's review found that a repository's name held a hash of the credential, fixed; and the reading of that fix, that URLs sharing a repository were fetched from the first alone, fixed by trying each.
- [x] 3.2 Wiki regenerated.
- [ ] 3.3 CI green.
