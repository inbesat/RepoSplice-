// P-229: the walkthrough, one entry per step of the strand.

import type { StepDef } from '../../router.js';

export interface TourStep {
  readonly id: StepDef['id'];
  readonly title: string;
  readonly body: string;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'sources',
    title: 'Choose two repositories',
    body: 'A is the project you are building on. B is the one you are taking from. Neither is changed: RepoSplice works on copies.',
  },
  {
    id: 'select',
    title: 'Choose files from each',
    body: 'Files from A go into repo-a/ and files from B into repo-b/, so two files with the same path never overwrite each other.',
  },
  {
    id: 'stitch',
    title: 'Describe what to build',
    body: 'An agent can connect the two sets of files for you. Leave the request empty to combine them as they are. Docker then installs, builds and tests the result.',
  },
  {
    id: 'review',
    title: 'Read every change',
    body: 'You see each file the agent wrote, the dependency versions, the licences and the test output. Leave files out or ask for changes. Nothing is created until you say so.',
  },
  {
    id: 'results',
    title: 'Use the new repository',
    body: 'It is an ordinary Git repository on your computer, with the history of the files you chose and a record of where each one came from.',
  },
];
