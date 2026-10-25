# Fixture A

The upstream side of the P-254 A/B pair. It declares `lodash@^4.17.21` while
fixture B declares `lodash@^3.10.1`, which is the dependency conflict the merge
tests resolve. `left-pad@^1.3.0` is declared by **both** repos, so it is the
shared dependency, not the conflicted one.

Every file here is hashed by `../checksums.json`; see `../../../README.md` for
the workflow.
