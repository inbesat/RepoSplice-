// P-224: the run history.

import type { FileOrigin } from './provenance.js';
import type { DependencyReport } from './deps.js';
import type { LicenseReportData } from './licenses.js';
import type { SandboxEvidence } from './sandbox.js';
import type { MergeState, ProposedDiff } from '@repo-stitcher/shared';
import {
  getJob as fetchJob,
  type JobKindWire,
  type JobStatusWire,
  type JobSummaryWire,
} from './client.generated.js';

export { getJobs, rerunJob } from './client.generated.js';

export type JobKind = JobKindWire;
export type JobStatus = JobStatusWire;
export type JobSummary = JobSummaryWire;

/** Everything one run left behind. Runs from the CLI save less than this. */
export interface RunRecord {
  readonly state?: MergeState;
  readonly evidence?: {
    readonly deps?: DependencyReport;
    readonly licenses?: LicenseReportData;
    readonly sandbox?: SandboxEvidence;
    readonly provenance?: {
      readonly origins: readonly FileOrigin[];
      readonly credits: string;
      readonly sbom: string;
    };
  };
  readonly proposal?: ProposedDiff;
}

export interface JobDetail {
  readonly summary: JobSummary;
  readonly extras?: RunRecord;
}

export async function getJob(id: string): Promise<JobDetail> {
  return (await fetchJob(id)) as JobDetail;
}
