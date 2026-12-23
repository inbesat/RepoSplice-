// P-216: what should be built, and what is happening now? The server owns the run, so this
// page shows the same thing after a reload or in a second tab.

import { useState } from 'react';
import type { JSX } from 'react';
import { Link } from 'react-router';
import { runMerge, type MergeState } from '../api/merge.js';
import { getSandboxCapabilities } from '../api/sandbox.js';
import { getSettings, PROVIDERS } from '../api/settings.js';
import { DepsPanel } from '../components/DepsPanel.js';
import { LicensePanel } from '../components/LicensePanel.js';
import { RunProblem } from '../components/RunProblem.js';
import { RunDetails, Working, useFollowRun } from '../components/RunWorking.js';
import { SandboxPanel } from '../components/SandboxPanel.js';
import { Notice, Origin, PageHead, plural } from '../components/kit.js';
import { messageOf, useRemote } from '../hooks/useRemote.js';
import { toUiError } from '../lib/errors.js';
import { useBriefStore } from '../store/brief.js';
import { isWorking, useRunStore } from '../store/run.js';
import { canProceedSelection, canProceedSources } from '../store/selectors.js';
import { useSourcesStore } from '../store/selection.js';

const MAX_PROMPT = 8_000;

export function MergePage(): JSX.Element {
  const run = useRunStore(state => state.run);
  useFollowRun();

  if (isWorking(run.phase)) return <Working run={run} />;
  if (run.phase === 'review') {
    return (
      <>
        <PageHead title="A proposal is waiting">
          The run finished and nothing has been created yet. Decide on it before you start another.
        </PageHead>
        <Link to="/review" className="btn btn-primary">
          Review the proposal
        </Link>
        <RunDetails run={run} />
      </>
    );
  }
  return (
    <>
      <PageHead title="Describe what to build">
        RepoSplice combines your files, makes the changes you ask for, and tests the result. You
        review everything before a repository is created.
      </PageHead>
      <LastRun run={run} />
      <Brief again={run.phase !== 'idle'} />
      {run.phase !== 'idle' && <RunDetails run={run} />}
    </>
  );
}

function Brief({ again }: { readonly again: boolean }): JSX.Element {
  const { prompt, setPrompt } = useBriefStore();
  const sources = useSourcesStore();
  const setRun = useRunStore(state => state.setRun);
  const [settings, readSettings] = useRemote(getSettings);
  const [docker, checkDocker] = useRemote(getSandboxCapabilities);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState('');

  const { selectionA, selectionB } = sources;
  const [a] = sources.sourcesA;
  const [b] = sources.sourcesB;
  const chosen = canProceedSources(sources) && canProceedSelection(sources);
  const agent = settings.status === 'ready' ? settings.data.agent : undefined;
  const wantsAgent = prompt.trim() !== '';
  const agentMissing = wantsAgent && agent !== undefined && !agent.ready;
  const dockerMissing = docker.status === 'ready' && docker.data.backend !== 'docker';
  const provider = PROVIDERS.find(entry => entry.id === agent?.using?.provider);

  const start = async (): Promise<void> => {
    if (a === undefined || b === undefined) return;
    setFailure('');
    setStarting(true);
    try {
      setRun(
        await runMerge({
          sourceA: a.id,
          sourceB: b.id,
          selectionA,
          selectionB,
          ...(wantsAgent ? { prompt: prompt.trim() } : {}),
        })
      );
    } catch (cause) {
      setFailure(messageOf(cause));
      setStarting(false);
    }
  };

  return (
    <section aria-label="New run" className="max-w-3xl">
      <label htmlFor="brief" className="label">
        What should the combined project do?
      </label>
      <textarea
        id="brief"
        className="field min-h-36"
        maxLength={MAX_PROMPT}
        value={prompt}
        onChange={event => setPrompt(event.target.value)}
        aria-describedby="brief-hint"
      />
      <p id="brief-hint" className="hint mt-1">
        For example: “Use the date helpers from B in the report page of A, and add a test.” Leave it
        empty to combine the files without changing them.
      </p>

      <dl className="mt-6">
        <Fact term="Files">
          {chosen ? (
            <span className="flex flex-wrap items-center gap-2">
              <Origin of="A" /> {plural(selectionA.length, 'file')}
              <Origin of="B" /> {plural(selectionB.length, 'file')}
              <Link to="/select" className="link ms-2">
                Change
              </Link>
            </span>
          ) : (
            <span>
              Files from both repositories are needed.{' '}
              <Link to={canProceedSources(sources) ? '/select' : '/sources'} className="link">
                {canProceedSources(sources) ? 'Choose files' : 'Choose repositories'}
              </Link>
            </span>
          )}
        </Fact>
        <Fact term="Agent">
          {settings.status === 'loading' ? (
            'Checking…'
          ) : settings.status === 'error' ? (
            <>
              The settings could not be read: {settings.message}{' '}
              <button type="button" className="link" onClick={readSettings}>
                Try again
              </button>
            </>
          ) : !wantsAgent ? (
            'Not used, because there is no request.'
          ) : agent?.ready === true ? (
            <>
              {provider?.name ?? agent.using?.provider},{' '}
              <span className="path">{agent.using?.model}</span>. The chosen files are sent to it.
            </>
          ) : (
            <span className="text-danger">
              {agent?.reason}{' '}
              <Link to="/settings" className="link">
                Open Settings
              </Link>
            </span>
          )}
        </Fact>
        <Fact term="Docker">
          {docker.status === 'loading' ? (
            'Checking…'
          ) : docker.status === 'ready' && !dockerMissing ? (
            'Ready to build and test the result.'
          ) : (
            <span className="text-danger">
              {docker.status === 'error'
                ? docker.message
                : 'Docker is not running. Start Docker Desktop to build and test the result.'}{' '}
              <button type="button" className="link" onClick={checkDocker}>
                Check again
              </button>
            </span>
          )}
        </Fact>
      </dl>

      {failure !== '' && (
        <div className="mt-4">
          <Notice tone="danger">The run did not start. {failure}</Notice>
        </div>
      )}
      <button
        type="button"
        className="btn btn-primary mt-6"
        data-testid="run-merge"
        disabled={!chosen || starting || agentMissing || dockerMissing}
        onClick={() => void start()}
      >
        {starting ? 'Starting…' : again ? 'Run again' : 'Run the merge'}
      </button>
    </section>
  );
}

function Fact({
  term,
  children,
}: {
  readonly term: string;
  readonly children: JSX.Element | string | readonly (JSX.Element | string)[];
}): JSX.Element {
  return (
    <div className="border-border grid gap-x-4 border-t py-3 sm:grid-cols-[6rem_minmax(0,1fr)]">
      <dt className="font-semibold">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** How the previous run ended, when it did not end in a repository. */
function LastRun({ run }: { readonly run: MergeState }): JSX.Element | null {
  if (run.phase === 'published') {
    return (
      <div className="mb-6">
        <Notice tone="success">
          The last run created a repository.{' '}
          <Link to="/results" className="link">
            See where it is
          </Link>
        </Notice>
      </div>
    );
  }
  if (run.phase === 'rejected' || run.phase === 'cancelled') {
    return (
      <div className="mb-6">
        <Notice tone="info">
          {run.phase === 'rejected'
            ? `You discarded the last proposal${run.reason === undefined || run.reason === '' ? '' : `: ${run.reason}`}.`
            : 'The last run was cancelled.'}{' '}
          Nothing was created.
        </Notice>
      </div>
    );
  }
  if (run.phase !== 'failed') return null;
  const problem = toUiError(run.error?.code, run.error?.message);
  return (
    <div className="mb-6 space-y-5">
      <RunProblem problem={problem} />
      {problem.family === 'deps' && <DepsPanel />}
      {problem.family === 'license' && <LicensePanel />}
      {problem.family === 'checks' && run.jobId !== undefined && <SandboxPanel jobId={run.jobId} />}
    </div>
  );
}
