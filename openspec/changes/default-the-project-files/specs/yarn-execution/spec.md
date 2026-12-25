## ADDED Requirements

### Requirement: Declarations of something

`yarn_declarations` SHALL refuse a target that is given no source.

#### Scenario: No sources
- **WHEN** neither `srcs` nor `test_srcs` gives a file, as when a glob matches nothing
- **THEN** the build fails, naming both attributes
