// Why a run failed, and the next step. Run shows it for the last run and History for any
// earlier one.

import type { JSX } from 'react';
import { Link } from 'react-router';
import type { ErrorFamily, UiError } from '../lib/errors.js';
import { Notice } from './kit.js';

/** The families whose remedy is a setting. */
const IN_SETTINGS: ReadonlySet<ErrorFamily> = new Set(['ai', 'limit', 'download', 'timeout']);

export function RunProblem({ problem }: { readonly problem: UiError }): JSX.Element {
  return (
    <Notice tone="danger">
      <h2 className="font-semibold">{problem.title}</h2>
      <p>{problem.message}</p>
      <p>
        {problem.recovery}{' '}
        {IN_SETTINGS.has(problem.family) && (
          <Link to="/settings" className="link">
            Open Settings
          </Link>
        )}
      </p>
    </Notice>
  );
}
