## ADDED Requirements

### Requirement: An archive's action writes only the archive to the output tree

The action of `yarn_production_archive` SHALL lay the dependencies out in its temporary directory, remove them when it succeeds or fails, and write nothing to the output tree but the archive. The archive SHALL hold no hard link.

#### Scenario: Where the dependencies are laid out

- GIVEN a temporary directory named by `TMPDIR`
- WHEN the archive is written
- THEN the dependencies are under that directory, and nothing is beside the archive
- AND nothing is left in that directory

#### Scenario: Yarn fails

- WHEN Yarn exits with an error
- THEN the action fails, and nothing is left in the temporary directory

#### Scenario: Two entries with one inode

- GIVEN two files, or two symbolic links, of the tree that the file system gives one inode
- WHEN the archive is written
- THEN it holds each as an entry of its own
