// P-228: the error boundary, mounted once around the app and once around each page, so a
// page that fails leaves the navigation working. The id ties what a person reports to the
// line in the console.

import { Component, type ErrorInfo, type ReactNode } from 'react';
import type { JSX } from 'react';
import { scanFromError, toUiError } from '../lib/errors.js';
import { CopyButton, Notice } from './kit.js';
import { errorRecoveryKey, errorTitleKey, useT } from '../i18n/index.js';

interface BoundaryState {
  error: Error | null;
  id: string;
}

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  /** Which boundary caught it — for the log line and the trace footer. */
  readonly label?: string;
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A function, because a class cannot read the translations. */
function ErrorFallback({
  ui,
  id,
}: {
  readonly ui: ReturnType<typeof toUiError>;
  readonly id: string;
}): JSX.Element {
  const { t } = useT();
  return (
    <section aria-label="error fallback" className="max-w-2xl p-4">
      <Notice tone="danger">
        <h2 className="text-title font-semibold">{t(errorTitleKey(ui.family))}</h2>
        <p>{ui.message}</p>
        <p>{t(errorRecoveryKey(ui.family))}</p>
        <p className="hint" data-testid="error-id">
          Error id: {id}
        </p>
      </Notice>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload the page
        </button>
        <CopyButton text={id} label="Copy error id" />
      </div>
    </section>
  );
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null, id: '' };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error, id: newId() };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `[stitch] boundary ${this.props.label ?? 'root'} error ${this.state.id}:`,
      error.message,
      info.componentStack
    );
  }

  override render(): ReactNode {
    const { error, id } = this.state;
    if (error === null) {
      return this.props.children;
    }
    return <ErrorFallback ui={toUiError(scanFromError(error), error)} id={id} />;
  }
}
