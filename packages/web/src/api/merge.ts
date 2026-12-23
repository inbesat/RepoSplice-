// P-216/P-218: the merge calls. A run answers at once with its state; progress then
// arrives on the `merge` socket topic and through `getMergeState` (contract 2.0.0).

export {
  approveMerge,
  cancelMerge,
  describeFailure,
  getMergeState,
  getProposedDiff,
  getProposedFile,
  rejectMerge,
  reviseMerge,
  runMerge,
} from './client.generated.js';
export type {
  ActivityEvent,
  MergePhase,
  MergeState,
  MergeStreamEvent,
  MergeSummary,
  ProposedDiff,
  ProposedFile,
} from '@repo-stitcher/shared';
