import { jobSummarySchema, type JobQueue, type JobRecord } from '@repo-stitcher/core';

type JobSummary = (typeof jobSummarySchema)['_output'];

/** The queue knows more states than a person needs to tell apart. */
const STATUS: Readonly<Record<JobRecord['status'], JobSummary['status']>> = {
  queued: 'running',
  running: 'running',
  cancelling: 'running',
  succeeded: 'succeeded',
  failed: 'failed',
  cancelled: 'cancelled',
  paused: 'interrupted',
  rolled_back: 'cancelled',
};

function sourceNames(ctx: Record<string, unknown>): string[] {
  if (!Array.isArray(ctx['sources'])) return [];
  return ctx['sources'].flatMap((entry: unknown) =>
    typeof entry === 'object' &&
    entry !== null &&
    typeof (entry as { source?: unknown }).source === 'string'
      ? [(entry as { source: string }).source]
      : []
  );
}

export function summarizeJob(job: JobRecord): JobSummary | undefined {
  const started = job.startedAt ?? job.createdAt;
  const durationMs =
    job.finishedAt === undefined ? NaN : Date.parse(job.finishedAt) - Date.parse(started);
  const sources = sourceNames(job.ctx);
  const prompt = job.ctx['prompt'];
  const parsed = jobSummarySchema.safeParse({
    id: job.id,
    kind: job.kind,
    status: STATUS[job.status],
    started,
    ...(job.finishedAt !== undefined ? { finished: job.finishedAt } : {}),
    ...(durationMs >= 0 ? { durationMs } : {}),
    ...(typeof job.result?.['commitTarget'] === 'string'
      ? { result: job.result['commitTarget'] }
      : {}),
    ...(typeof prompt === 'string' && prompt !== '' ? { prompt } : {}),
    ...(sources.length > 0 ? { sources } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

export async function readJobHistory(queue: Pick<JobQueue, 'list'>) {
  const found = await queue.list({ limit: 200 });
  if (found.isErr()) {
    return Response.json({ message: 'The job database could not be read.' }, { status: 500 });
  }
  return found.value.flatMap(job => summarizeJob(job) ?? []);
}
