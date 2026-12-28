## 1. Tests, failing first

- [x] 1.1 `driver_test`: the file system calls that build a project are the same with 1 and with 100 more installed packages, each with a link to another. It failed first with one `lstatSync` more for each package and link.
- [x] 1.2 `driver_test`: a script that loads a listed package that is not there fails naming it. It failed first since the driver refused the listing before the script could run.

## 2. Code

- [x] 2.1 Delete the lookup in `driver.js`.

## 3. Checks

- [x] 3.1 Review by a reader without the implementation's history (2026-12-29): no fault in the code; all of its findings fixed.
  - The specification said that an absent package fails whatever loads it, which `tsc` under `skipLibCheck` does not.
  - The proposal called the links between packages packages, and the test gave none.
  - The test did not count `fs.realpathSync.native`.
  - Two older texts still told of the lookup.
- [x] 3.2 Wiki regenerated.
- [ ] 3.3 CI green.
- [ ] 3.4 The time of the consumer's declarations actions before and after its pin moves, from its ordinary CI runs on one class of host.
