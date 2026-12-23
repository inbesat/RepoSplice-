// P-218: the decision. Nothing exists outside the staging folder until it is approved here,
// so this page shows everything the run wrote and everything it checked.

import { useEffect, useId, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { Link } from 'react-router';
import {
  approveMerge,
  getProposedDiff,
  rejectMerge,
  reviseMerge,
  type MergeState,
  type ProposedDiff,
} from '../api/merge.js';
import { CarriedFiles } from '../components/CarriedFiles.js';
import { DepsPanel } from '../components/DepsPanel.js';
import { DiffViewer } from '../components/DiffViewer.js';
import { LicensePanel } from '../components/LicensePanel.js';
import { ProvenancePanel } from '../components/ProvenancePanel.js';
import { RunDetails, Working, useFollowRun } from '../components/RunWorking.js';
import { SandboxPanel } from '../components/SandboxPanel.js';
import { Dialog, Notice, PageHead, Tabs, plural } from '../components/kit.js';
import { messageOf, useRemote } from '../hooks/useRemote.js';
import { useDepsStore } from '../store/deps.js';
import { useLicensesStore } from '../store/licenses.js';
import { isWorking, useRunStore } from '../store/run.js';

const MAX_TEXT = 8_000;

export function ReviewPage(): JSX.Element {
  const run = useRunStore(state => state.run);
  const loaded = useRunStore(state => state.loaded);
  useFollowRun();

  if (isWorking(run.phase)) return <Working run={run} />;
  if (run.phase === 'review') return <Proposal run={run} />;
  if (!loaded) return <p className="text-muted">Loading…</p>;
  return <NothingToReview phase={run.phase} />;
}

function NothingToReview({ phase }: { readonly phase: MergeState['phase'] }): JSX.Element {
  const published = phase === 'published';
  return (
    <>
      <PageHead title="Nothing is waiting for review">
        {published
          ? 'The last proposal was approved and its repository exists.'
          : 'When a run finishes, everything it wrote and checked appears here for you to decide on.'}
      </PageHead>
      <Link to={published ? '/results' : '/stitch'} className="btn btn-primary">
        {published ? 'See the new repository' : 'Go to Run'}
      </Link>
    </>
  );
}

function Proposal({ run }: { readonly run: MergeState }): JSX.Element {
  const [remote, reload] = useRemote(getProposedDiff, run.jobId);
  const deps = useDepsStore(state => state.blockers);
  const licences = useLicensesStore(state => state.blockers);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());

  // The verdicts of an earlier run must not block this one.
  useEffect(() => {
    useDepsStore.getState().reset();
    useLicensesStore.getState().reset();
  }, []);

  if (remote.status === 'loading') return <p className="text-muted">Loading the proposal…</p>;
  if (remote.status === 'error') {
    return (
      <>
        <PageHead title="Review the proposal" />
        <Notice tone="danger">
          The proposal could not be read. {remote.message}{' '}
          <button type="button" className="link" onClick={reload}>
            Try again
          </button>
        </Notice>
      </>
    );
  }

  const { files, carried, agent, problem } = remote.data;
  const toggle = (path: string): void =>
    setExcluded(current => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <>
      <PageHead title="Review the proposal">
        {plural(carried.length, 'file')} copied, {plural(files.length, 'file')} written. No
        repository exists yet. Create it when this is what you want.
      </PageHead>
      {problem !== undefined && (
        <div className="mb-5">
          <Notice tone="warning">{problem} This is the proposal from before it.</Notice>
        </div>
      )}
      {agent !== undefined && <AgentAccount agent={agent} />}
      <Tabs
        label="Proposal"
        tabs={[
          {
            id: 'changes',
            label: 'Changes',
            note: String(files.length),
            content: (
              <DiffViewer
                files={files}
                excluded={excluded}
                {...(agent === undefined ? {} : { onToggle: toggle })}
              />
            ),
          },
          {
            id: 'files',
            label: 'Copied files',
            note: String(carried.length),
            content: <CarriedFiles files={carried} />,
          },
          {
            id: 'deps',
            label: 'Dependencies',
            ...(deps.length > 0 ? { note: 'needs you', tone: 'danger' as const } : {}),
            content: <DepsPanel />,
          },
          {
            id: 'licences',
            label: 'Licences',
            ...(licences.length > 0 ? { note: 'needs you', tone: 'danger' as const } : {}),
            content: <LicensePanel />,
          },
          ...(run.jobId === undefined
            ? []
            : [
                {
                  id: 'checks',
                  label: 'Build and tests',
                  content: <SandboxPanel jobId={run.jobId} />,
                },
              ]),
          { id: 'origins', label: 'Origins', content: <ProvenancePanel /> },
        ]}
      />
      <RunDetails run={run} />
      <DecisionBar
        blockers={[...deps, ...licences]}
        excluded={excluded}
        canRevise={agent !== undefined}
      />
    </>
  );
}

function AgentAccount({
  agent,
}: {
  readonly agent: NonNullable<ProposedDiff['agent']>;
}): JSX.Element {
  return (
    <section aria-label="What the agent did" className="mb-6 max-w-3xl">
      <dl className="space-y-3">
        <div>
          <dt className="font-semibold">You asked for</dt>
          <dd className="break-words whitespace-pre-wrap">{agent.prompt}</dd>
        </div>
        <div>
          <dt className="font-semibold">The agent says</dt>
          <dd className="break-words whitespace-pre-wrap">{agent.summary}</dd>
        </div>
      </dl>
      <p className="hint mt-2">
        <span className="path">{agent.model}</span>, {agent.tokens.toLocaleString()} tokens. Its
        account can be wrong. The changes and the test results below are what counts.
      </p>
    </section>
  );
}

type Question = 'create' | 'revise' | 'discard';

function DecisionBar({
  blockers,
  excluded,
  canRevise,
}: {
  readonly blockers: readonly string[];
  readonly excluded: ReadonlySet<string>;
  readonly canRevise: boolean;
}): JSX.Element {
  const [question, setQuestion] = useState<Question | undefined>();
  const setRun = useRunStore(state => state.setRun);
  const close = (): void => setQuestion(undefined);
  const without = plural(excluded.size, 'file');
  const paths = [...excluded];
  const reason =
    excluded.size > 0
      ? `Leaving out ${without} changes the project, so it has to be tested again first.`
      : blockers.length > 0
        ? `Before you can create it: ${blockers.join('; ')}.`
        : 'The checks passed. Read the changes, then decide.';

  return (
    <section aria-label="Decision" className="action-bar">
      <p id="decision-reason" className="min-w-0 basis-full lg:flex-1 lg:basis-60">
        {reason}
      </p>
      <button type="button" className="btn btn-danger" onClick={() => setQuestion('discard')}>
        Discard
      </button>
      {canRevise && (
        <button type="button" className="btn" onClick={() => setQuestion('revise')}>
          {excluded.size > 0 ? `Update without ${without}` : 'Ask for changes'}
        </button>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={excluded.size > 0 || blockers.length > 0}
        aria-describedby="decision-reason"
        onClick={() => setQuestion('create')}
      >
        Create repository
      </button>

      {question === 'create' && (
        <Ask
          title="Create this repository?"
          confirm="Create repository"
          busy="Starting…"
          onClose={close}
          onConfirm={() =>
            approveMerge({ include: [], exclude: [], note: '' }).then(() => undefined)
          }
        >
          <p>
            RepoSplice writes the files, joins the Git history of both repositories, and adds the
            credits. Repositories A and B are not changed.
          </p>
        </Ask>
      )}
      {question === 'revise' && (
        <Ask
          title={excluded.size > 0 ? `Update without ${without}` : 'Ask for changes'}
          confirm={excluded.size > 0 ? 'Update and test again' : 'Send to the agent'}
          busy="Sending…"
          onClose={close}
          field={{
            label:
              excluded.size > 0 ? 'Anything else to change? (optional)' : 'What should change?',
            required: excluded.size === 0,
          }}
          onConfirm={async feedback =>
            setRun(
              await reviseMerge({
                ...(feedback === '' ? {} : { feedback }),
                ...(paths.length === 0 ? {} : { exclude: paths }),
              })
            )
          }
        >
          {paths.length > 0 && (
            <>
              <p>These files go back to how they were before the agent:</p>
              <ul className="mt-1 max-h-40 overflow-y-auto">
                {paths.map(path => (
                  <li key={path} className="path">
                    {path}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="hint mt-2">
            The result is built and tested again. If that fails, you get this proposal back.
          </p>
        </Ask>
      )}
      {question === 'discard' && (
        <Ask
          title="Discard this proposal?"
          confirm="Discard proposal"
          busy="Discarding…"
          danger
          onClose={close}
          field={{ label: 'Reason, kept in History (optional)', required: false }}
          onConfirm={text => rejectMerge({ reason: text === '' ? 'No reason given' : text })}
        >
          <p>
            The files the run made are deleted. Your repositories, file selection and request stay
            as they are.
          </p>
        </Ask>
      )}
    </section>
  );
}

/** One question with one answer. It stays open with the message when the server refuses. */
function Ask({
  title,
  confirm,
  busy,
  danger = false,
  field,
  onConfirm,
  onClose,
  children,
}: {
  readonly title: string;
  readonly confirm: string;
  readonly busy: string;
  readonly danger?: boolean;
  readonly field?: { readonly label: string; readonly required: boolean };
  readonly onConfirm: (text: string) => Promise<void>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): JSX.Element {
  const id = useId();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState('');
  const answer = async (): Promise<void> => {
    setSending(true);
    setFailure('');
    try {
      await onConfirm(text.trim());
      onClose();
    } catch (cause) {
      setFailure(messageOf(cause));
      setSending(false);
    }
  };
  return (
    <Dialog title={title} onClose={onClose}>
      {dismiss => (
        <form
          className="mt-3 space-y-4"
          onSubmit={event => {
            event.preventDefault();
            void answer();
          }}
        >
          <div>{children}</div>
          {field !== undefined && (
            <div>
              <label htmlFor={id} className="label">
                {field.label}
              </label>
              <textarea
                id={id}
                className="field min-h-28"
                maxLength={MAX_TEXT}
                value={text}
                onChange={event => setText(event.target.value)}
              />
            </div>
          )}
          {failure !== '' && <Notice tone="danger">{failure}</Notice>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn" onClick={dismiss}>
              Keep reviewing
            </button>
            <button
              type="submit"
              className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
              disabled={sending || (field?.required === true && text.trim() === '')}
            >
              {sending ? busy : confirm}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
