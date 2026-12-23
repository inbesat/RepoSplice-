# RepoSplice dashboard: design direction

The person using this screen is deciding whether a new repository, built from two
others, is safe to create. Every page answers one question on the way there.

| Page   | The question it answers                               |
| ------ | ----------------------------------------------------- |
| Source | Which two repositories?                               |
| Files  | Which files from each?                                |
| Run    | What should be built, and what is happening now?      |
| Review | Is this proposal right? Create, change or discard it. |
| Result | Where is it, and how was it checked?                  |

## Colour carries origin

- **A is blue, B is orange.** Those two hues are used for nothing else. Blue and
  orange stay distinct under the common forms of colour blindness, and the letter is
  always written next to the colour.
- Actions are solid ink. A colour on a button would claim an origin it does not have.
- Green, olive and red report a result (passed, needs attention, failed) and always
  come with a word or icon.

## The strand

The step navigation draws both strands. They run in parallel through Source and Files,
cross at Run, and leave as a pair. A solid line has been reached, a dashed one has not.
It is the only illustration in the product. Do not add a second motif.

## Type

Atkinson Hyperlegible Next for text, Atkinson Hyperlegible Mono for paths, hashes,
versions and logs. The family was drawn to keep `l 1 I` and `0 O` apart, which is what a
person comparing paths and commits needs. Both are OFL licensed and served locally.

## Structure

- Panes are separated by rules. Boxes are for things that can be opened or chosen.
- Radius: 4px on controls, 6px on panes. Nothing is pill shaped.
- Shadow only on the surfaces that sit above the page: dialogs and the decision bar.
- Dials: energy 2, rhythm 2, motion 1. Nothing loops.

## Copy

Say what will happen and to what. "Create repository", not "Submit". Errors name the
cause and the next step. No em dashes.
