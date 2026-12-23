## ADDED Requirements

### Requirement: Limits on Yarn's work

Installation SHALL run Yarn with the `pnpmInstallConcurrency` and `taskPoolConcurrency` that the project's `.yarnrc.yml` sets, and with Yarn's defaults where it sets none.

#### Scenario: Limits set
- **WHEN** the project's `.yarnrc.yml` sets `pnpmInstallConcurrency: 2` and `taskPoolConcurrency: 3`
- **THEN** Yarn reports those values in the install, and the install's own settings are unchanged

#### Scenario: A limit from the environment
- **WHEN** the project's `.yarnrc.yml` sets a limit from an environment variable
- **THEN** the install succeeds with Yarn's default for it, and prints which limit it left out and why

#### Scenario: A changed limit
- **WHEN** a limit in `.yarnrc.yml` changes
- **THEN** the settings given to the actions that run Yarn on the install's results are the same bytes

### Requirement: A Yarn ended by a signal

Where an install, the pin target or a production archive runs Yarn and a signal ends it, the failure SHALL name the signal, and, where the install or the pin target's recording of requests ran Yarn with the project's settings, each limit on Yarn's work that was left out of them.

#### Scenario: Yarn killed in an install
- **WHEN** Yarn is ended by SIGKILL while the install's checks, or the install itself, run
- **THEN** the failure says `Yarn was ended by SIGKILL`

#### Scenario: Yarn killed with a limit left out
- **WHEN** Yarn is ended by SIGKILL in an install whose `.yarnrc.yml` sets `taskPoolConcurrency` from an environment variable
- **THEN** the failure says `Yarn was ended by SIGKILL`, then which limit was left out and why

#### Scenario: Yarn killed in an archive
- **WHEN** Yarn is ended by SIGKILL while it lays an archive out
- **THEN** the failure says `Yarn was ended by SIGKILL`
