# Fixture B

The fork side of the P-254 A/B pair. It pins `lodash@^3.10.1` against fixture A's
`lodash@^4.17.21` — the two ranges do not intersect, which is the dependency
conflict (P-109/P-111) the merge tests have to resolve. `left-pad@^1.3.0` is
shared with A and therefore is not the conflict.

Its `license` field is `GPL-3.0-only`, so the license tests have a strong
copyleft declaration to flag (P-120).

Every file here is hashed by `../checksums.json`; see `../../../README.md` for
the workflow.
