// P-210: the step navigation, drawn as the splice itself. Two strands run in parallel,
// cross at Run and leave together. Each step also shows its current fact, so this is the
// one place that says where the whole job stands.

import type { JSX } from 'react';
import { Link, useLocation } from 'react-router';
import type { MergePhase, SourceRecord } from '@repo-stitcher/shared';
import { STEPS, stepForPath, type StepDef } from '../router.js';
import { useRunStore } from '../store/run.js';
import { canProceedSelection, canProceedSources } from '../store/selectors.js';
import { useSourcesStore } from '../store/selection.js';
import { useT, type Keys } from '../i18n/index.js';
import { plural } from '../components/kit.js';
import { shortName } from '../api/repos.js';

type StepId = StepDef['id'];

export interface StepState {
  readonly open: boolean;
  /** Its work is finished, so its strand is drawn solid. */
  readonly reached: boolean;
  readonly fact: string;
  /** Why it is closed. */
  readonly hint: string;
}

const RUN_FACT: Readonly<Record<MergePhase, string>> = {
  idle: 'Not run yet',
  running: 'Working',
  review: 'Proposal ready',
  revising: 'Changing the proposal',
  publishing: 'Creating the repository',
  published: 'Finished',
  rejected: 'Discarded',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

const HAS_PROPOSAL: ReadonlySet<MergePhase> = new Set([
  'review',
  'revising',
  'publishing',
  'published',
]);

/** What each step can do now. It follows the data, never which pages were visited. */
export function stepStates(input: {
  readonly sourcesA: readonly SourceRecord[];
  readonly sourcesB: readonly SourceRecord[];
  readonly selectionA: readonly string[];
  readonly selectionB: readonly string[];
  readonly phase: MergePhase;
}): Readonly<Record<StepId, StepState>> {
  const { phase } = input;
  const sources = canProceedSources(input);
  const files = sources && canProceedSelection(input);
  const [a] = input.sourcesA;
  const [b] = input.sourcesB;
  const names = [a, b].filter(source => source !== undefined).map(shortName);
  const proposal = HAS_PROPOSAL.has(phase);
  return {
    sources: {
      open: true,
      reached: sources,
      fact: names.length === 0 ? 'None chosen' : names.join(' + '),
      hint: '',
    },
    select: {
      open: sources,
      reached: files,
      fact: files
        ? `${input.selectionA.length} + ${plural(input.selectionB.length, 'file')}`
        : 'None chosen',
      hint: 'Choose both repositories first',
    },
    stitch: {
      open: files || phase !== 'idle',
      reached: proposal,
      fact: RUN_FACT[phase],
      hint: 'Choose files from both repositories first',
    },
    review: {
      open: proposal,
      reached: phase === 'publishing' || phase === 'published',
      fact: phase === 'review' ? 'Your decision' : phase === 'published' ? 'Approved' : 'Not ready',
      hint: 'Run the merge first',
    },
    results: {
      open: phase === 'published',
      reached: phase === 'published',
      fact: phase === 'published' ? 'Created' : 'Not created',
      hint: 'Create the repository from Review first',
    },
  };
}

const LABEL_KEY: Readonly<Record<StepId, Keys>> = {
  sources: 'step.sources',
  select: 'step.select',
  stitch: 'step.stitch',
  review: 'step.review',
  results: 'step.results',
};

/** One cell of the drawing. The ends of neighbouring cells meet. */
function Strand({ step }: { readonly step: StepId }): JSX.Element {
  const line = (strand: 'A' | 'B', y: number, from = 0, to = 100): JSX.Element => (
    <line data-strand={strand} x1={from} x2={to} y1={y} y2={y} />
  );
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      {step === 'sources' && (
        <>
          {line('A', 7, 6)}
          {line('B', 21, 6)}
        </>
      )}
      {step === 'select' && (
        <>
          {line('A', 7)}
          {line('B', 21)}
        </>
      )}
      {step === 'stitch' && (
        <>
          <path data-strand="B" d="M0 21 C18 21 22 7 38 7 S58 20 72 20 S90 16 100 16" />
          <path data-strand="A" d="M0 7 C18 7 22 21 38 21 S58 8 72 8 S90 12 100 12" />
        </>
      )}
      {(step === 'review' || step === 'results') && (
        <>
          {line('A', 12, 0, step === 'results' ? 94 : 100)}
          {line('B', 16, 0, step === 'results' ? 94 : 100)}
        </>
      )}
    </svg>
  );
}

export function Stepper({ compact = false }: { readonly compact?: boolean }): JSX.Element {
  const { pathname } = useLocation();
  const { t } = useT();
  const sourcesA = useSourcesStore(state => state.sourcesA);
  const sourcesB = useSourcesStore(state => state.sourcesB);
  const selectionA = useSourcesStore(state => state.selectionA);
  const selectionB = useSourcesStore(state => state.selectionB);
  const phase = useRunStore(state => state.run.phase);
  const states = stepStates({ sourcesA, sourcesB, selectionA, selectionB, phase });
  const activeId = stepForPath(pathname)?.id;

  return (
    <nav
      aria-label="Merge steps"
      className={compact ? 'strand strand-bottom' : 'strand'}
      {...(compact ? { 'data-testid': 'bottom-stepper' } : {})}
    >
      <ol>
        {STEPS.map(step => {
          const state = states[step.id];
          const content = (
            <>
              <Strand step={step.id} />
              <span className="strand-label">{t(LABEL_KEY[step.id])}</span>
              {!compact && (
                <span
                  className="strand-fact"
                  title={state.fact}
                  {...(step.id === 'stitch' ? { 'data-testid': 'run-status' } : {})}
                >
                  {state.fact}
                </span>
              )}
            </>
          );
          return (
            <li key={step.id}>
              {state.open ? (
                <Link
                  to={step.path}
                  className="strand-step"
                  data-reached={state.reached}
                  aria-current={step.id === activeId ? 'step' : undefined}
                >
                  {content}
                </Link>
              ) : (
                <span
                  className="strand-step"
                  data-reached="false"
                  aria-disabled="true"
                  title={state.hint}
                >
                  {content}
                  <span className="sr-only">. {state.hint}.</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
