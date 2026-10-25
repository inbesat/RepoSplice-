// fixture-a: the helpers the merge tests rewrite. Fixture B ships the same
// `add` so the merge sees a shared, non-conflicting file.
export const add = (a, b) => a + b;

export const sub = (a, b) => a - b;
