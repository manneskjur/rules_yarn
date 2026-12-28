## 1. Tests, failing first

- [x] 1.1 `refusal_test`: the shape of the message.
- [x] 1.2 `check_test`, `driver_test`: stale pins as one refusal; an empty pin file.
- [x] 1.3 `install_refusals_test`, on 9.2.0 and 8.3.0: each scenario; the assertion of `no such target` reversed.
  - 2026-12-28: four cases failed on both before the change, for want of the message or for a missing target. That queries, the pin target and an unrelated target work held before it too.

## 2. Code and documents

- [x] 2.1 One place that fails a fetch for a refusal, and the four that use it.
- [x] 2.2 README.

## 3. Checks

- [x] 3.1 Review by a reader without the implementation's history.
  - 2026-12-28: the line picked from Yarn's output could be of what Yarn had done, not of why it stopped; a long line cut in its middle lost the command there; a crash of the driver did not say where the rest was; the README still named the targets a refused install had; a line break quoted from the pin file cut the command off. Fixed.
  - 2026-12-28, second: the code of a patch that does not apply was taken for a warning's alone; of a stale optional answer the message gave only the command that does not mend it. Fixed.
  - `production-closure` still says that a refused install's error targets load, and stays, as the record of that change.
- [x] 3.2 Wiki regenerated.
- [ ] 3.3 CI green.
