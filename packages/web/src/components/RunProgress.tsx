// P-216: what a run is doing: its nine stages, and the log of what the agent did.

import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Check, Circle, CircleDot, Minus, Pause, X } from 'lucide-react';
import type { ActivityEvent } from '../api/merge.js';
import { formatDuration } from './kit.js';

/** Core's PIPELINE_STAGES, in order, in words that say what each one does. */
const STAGES = [
  ['config', 'Check the setup'],
  ['sources', 'Read both repositories'],
  ['selection', 'Collect the files and their history'],
  ['deps', 'Combine the dependencies'],
  ['licenses', 'Check the licences'],
  ['agent', 'Make the requested changes'],
  ['sandbox', 'Install, build and test in Docker'],
  ['provenance', 'Record where each file came from'],
  ['finalize', 'Create the repository'],
] as const;

const STATUS = {
  pending: { word: 'Not started', Icon: Circle, tone: '' },
  running: { word: 'Working', Icon: CircleDot, tone: '' },
  passed: { word: 'Done', Icon: Check, tone: 'text-success' },
  skipped: { word: 'Not needed', Icon: Minus, tone: '' },
  failed: { word: 'Failed', Icon: X, tone: 'text-danger' },
  waiting: { word: 'Waiting for you', Icon: Pause, tone: 'text-warning' },
  undone: { word: 'Undone', Icon: Minus, tone: '' },
} as const;

const WIRE: Readonly<Record<string, keyof typeof STATUS>> = {
  running: 'running',
  passed: 'passed',
  skipped: 'skipped',
  failed: 'failed',
  blocked: 'failed',
  paused: 'waiting',
  awaiting_hil: 'waiting',
  'rolled-back': 'undone',
};

export function StageLedger({
  stages,
}: {
  readonly stages: Readonly<Record<string, string>>;
}): JSX.Element {
  return (
    <ol className="ledger" aria-label="Stages">
      {STAGES.map(([id, label]) => {
        const status = WIRE[stages[id] ?? ''] ?? 'pending';
        const { word, Icon, tone } = STATUS[status];
        return (
          <li key={id} data-status={status} data-testid={`stage-${id}`}>
            <Icon size={18} aria-hidden="true" className={tone} />
            <span>{label}</span>
            <span className={`text-caption ${tone}`}>{word}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The argument that says what a tool call touched. */
const SUBJECT = ['path', 'file', 'from', 'pattern', 'query', 'command', 'name'];

function subjectOf(args: Readonly<Record<string, unknown>>): string {
  const key = SUBJECT.find(name => typeof args[name] === 'string');
  return key === undefined ? '' : String(args[key]);
}

const TOOL_WORD = { running: 'working', done: 'done', failed: 'failed' } as const;

/** Rendering more would slow the page; the end of the log is the part being read. */
const MAX_SHOWN = 400;

export function ActivityLog({
  activity,
}: {
  readonly activity: readonly ActivityEvent[];
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // Follow the newest line, unless the person has scrolled up to read.
  useEffect(() => {
    if (follow.current && box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [activity]);

  if (activity.length === 0) return <p className="text-muted">Nothing to report yet.</p>;
  const hidden = Math.max(0, activity.length - MAX_SHOWN);
  return (
    <div
      ref={box}
      role="log"
      aria-label="Activity"
      tabIndex={0}
      className="stitch-scroll max-h-[32rem] space-y-2 overflow-y-auto"
      onScroll={event => {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
        follow.current = scrollHeight - scrollTop - clientHeight < 40;
      }}
    >
      {hidden > 0 && <p className="hint">{hidden} earlier lines are not shown.</p>}
      {activity.slice(hidden).map(entry => {
        if (entry.type === 'reasoning')
          return (
            <p key={entry.id} className="max-w-[70ch] whitespace-pre-wrap">
              {entry.text}
            </p>
          );
        if (entry.type === 'note')
          return (
            <p key={entry.id} className="text-muted">
              {entry.text}
            </p>
          );
        return (
          <p key={entry.id} data-tool={entry.toolName} data-status={entry.status}>
            <span className="path">
              {entry.toolName.replaceAll('_', ' ')} {subjectOf(entry.args)}
            </span>{' '}
            <span className={entry.status === 'failed' ? 'text-danger' : 'text-muted'}>
              {TOOL_WORD[entry.status]}
              {entry.summary === undefined ? '' : `: ${entry.summary}`}
            </span>
          </p>
        );
      })}
    </div>
  );
}

/** Time since a run began, or how long it took once it has ended. */
export function Elapsed({
  from,
  to,
}: {
  readonly from: string;
  readonly to?: string;
}): JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (to !== undefined) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [to]);
  const end = to === undefined ? now : Date.parse(to);
  return <time>{formatDuration(Math.max(0, end - Date.parse(from)))}</time>;
}
