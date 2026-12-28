## ADDED Requirements

### Requirement: A refused install fails its fetch, briefly
When an install is refused, whatever the cause, fetching its repository SHALL fail, so that each of its labels gives the reason. The message SHALL give the first refusal in one line, at most two others, and the number of the rest, and SHALL name the pin target's command no more than once. When it leaves anything out, the full text SHALL be printed once for the fetch, and the message SHALL say so. What does not depend on the install SHALL be unaffected, its pin target included.

#### Scenario: Stale pins
- **WHEN** the pin file lacks packages `yarn.lock` has, has others it has not, and has one at another version, and a dependency's own target is built
- **THEN** the build fails saying that the pin file does not match `yarn.lock`, the command that mends it, how many packages differ, and three of them with the versions locked and pinned; it names no missing target; running the command mends it

#### Scenario: Yarn's own refusal
- **WHEN** Yarn refuses the project, with output of many lines
- **THEN** the message gives the line of the output that says why, and the whole output is printed once

#### Scenario: Unrelated targets
- **WHEN** an install is refused, and `//...` is built with `--keep_going`
- **THEN** a target that does not depend on the install is built, the pin target can be analysed, and `bazel query //...` and `deps()` of the unrelated target answer
