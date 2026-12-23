// The small pieces every page shares. Styles are in index.css; DESIGN.md has the rules.

import { useEffect, useId, useRef, useState } from 'react';
import type { JSX, KeyboardEvent, ReactNode } from 'react';
import { Check, CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';

/** Which repository something came from. The letter is always shown with the colour. */
export function Origin({ of }: { readonly of: string }): JSX.Element {
  const label =
    of === 'A' || of === 'B'
      ? `from repository ${of}`
      : of === 'agent'
        ? 'written by the agent'
        : 'made by RepoSplice';
  const letter = of === 'A' || of === 'B' ? of : of === 'agent' ? 'AI' : 'C';
  return (
    <span className="origin" data-origin={of} role="img" aria-label={label} title={label}>
      {letter}
    </span>
  );
}

export type NoticeTone = 'info' | 'success' | 'warning' | 'danger';

const NOTICE_ICON = {
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  danger: CircleAlert,
} as const;

const NOTICE_CLASS: Readonly<Record<NoticeTone, string>> = {
  info: 'text-muted',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

export function Notice({
  tone,
  children,
}: {
  readonly tone: NoticeTone;
  readonly children: ReactNode;
}): JSX.Element {
  const Icon = NOTICE_ICON[tone];
  return (
    <div className={`notice ${NOTICE_CLASS[tone]}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon size={18} aria-hidden="true" />
      <div className="notice-body">{children}</div>
    </div>
  );
}

export function PageHead({
  title,
  children,
  actions,
}: {
  readonly title: string;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
}): JSX.Element {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {children !== undefined && <p>{children}</p>}
      </div>
      {actions !== undefined && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Says "Copied" only after the clipboard accepted the text. */
export function CopyButton({
  text,
  label,
}: {
  readonly text: string;
  readonly label: string;
}): JSX.Element {
  const [result, setResult] = useState<'copied' | 'failed' | undefined>();
  useEffect(() => {
    if (result === undefined) return undefined;
    const timer = window.setTimeout(() => setResult(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };
  return (
    <button type="button" className="btn" onClick={() => void copy()}>
      {result === 'copied' && <Check size={16} aria-hidden="true" />}
      <span aria-live="polite">
        {result === 'copied'
          ? 'Copied'
          : result === 'failed'
            ? 'Copy was blocked. Select the text instead.'
            : label}
      </span>
    </button>
  );
}

/** A modal question. The native element gives it the focus trap, Escape and focus return. */
export function Dialog({
  title,
  onClose,
  children,
}: {
  readonly title: string;
  readonly onClose: () => void;
  /** `dismiss` closes the element first, so focus goes back to the button that opened it. */
  readonly children: (dismiss: () => void) => ReactNode;
}): JSX.Element {
  const id = useId();
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (element.current?.open === false) element.current.showModal();
  }, []);
  return (
    <dialog ref={element} className="dialog" aria-labelledby={id} onClose={onClose}>
      <h2 id={id} className="text-title font-semibold">
        {title}
      </h2>
      {children(() => element.current?.close())}
    </dialog>
  );
}

export interface TabSpec {
  readonly id: string;
  readonly label: string;
  /** Shown after the label: a count, or a word such as "blocked". */
  readonly note?: string;
  readonly tone?: 'success' | 'warning' | 'danger';
  readonly content: ReactNode;
}

const TONE_CLASS = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
} as const;

/**
 * Tabs whose panels all stay mounted. The reports load once, and what blocks approval is
 * known before its tab has been opened.
 */
export function Tabs({
  label,
  tabs,
}: {
  readonly label: string;
  readonly tabs: readonly TabSpec[];
}): JSX.Element {
  const base = useId();
  const [active, setActive] = useState(tabs[0]?.id);
  const row = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = tabs.findIndex(tab => tab.id === active);
    const last = tabs.length - 1;
    const target = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    const next = target === undefined ? undefined : tabs[target];
    if (next === undefined) return;
    event.preventDefault();
    setActive(next.id);
    row.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  };
  return (
    <div>
      <div ref={row} role="tablist" aria-label={label} className="tab-row" onKeyDown={move}>
        {tabs.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${base}-${tab.id}`}
            data-tab={tab.id}
            aria-selected={tab.id === active}
            aria-controls={`${base}-${tab.id}-panel`}
            tabIndex={tab.id === active ? 0 : -1}
            className="tab"
            onClick={() => setActive(tab.id)}
          >
            {tab.label}
            {tab.note !== undefined && (
              <span
                className={`text-caption ${tab.tone === undefined ? '' : TONE_CLASS[tab.tone]}`}
              >
                {tab.note}
              </span>
            )}
          </button>
        ))}
      </div>
      {tabs.map(tab => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${base}-${tab.id}-panel`}
          aria-labelledby={`${base}-${tab.id}`}
          hidden={tab.id !== active}
          className="pt-5"
        >
          {tab.content}
        </div>
      ))}
    </div>
  );
}

/** A path that wraps after a slash, so a file name is not cut at a hyphen. */
export function PathText({ path }: { readonly path: string }): JSX.Element {
  return (
    <>
      {path.split(/(?<=\/)/).map((part, index) => (
        <span key={index} className="path-part">
          {part}
        </span>
      ))}
    </>
  );
}

/** "12 files", "1 file". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** 900 ms, 3.2 s, 1 min 30 s. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}
