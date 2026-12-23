## 1. Settings and signals

- [x] 1.1 `yarnrc_yarn_test` and `driver_test` cases, failing first: the settings were reported as undefined, and the failure ended after Yarn's empty output.
- [x] 1.2 The settings carried, and the signal named in each place that runs Yarn.
- [x] 1.3 Independent review; findings checked against a failing test.
  - 2026-12-23: four findings, fixed. A limit set from an environment variable failed the install, which had ignored it; a changed limit would have run every script and archive again; the proposal's cost was wrong; and no test held the signal in the pin target or in the install's other steps.
  - The same day, a second reviewer: a limit was left out without a word; the fetch now says so.
  - The same day, the same reviewer: the notice is now also told where a signal ended Yarn, beside the failure it may explain.
