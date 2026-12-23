// P-219: one package the two repositories disagree on.

import { useState } from 'react';
import type { JSX } from 'react';
import type { DepsConflictEntry } from '../api/deps.js';

export interface ConflictRowProps {
  readonly conflict: DepsConflictEntry;
  readonly onResolve?: (version: string) => Promise<void>;
}

/** The merge labels its inputs repo-a and repo-b. People know them as A and B. */
function sideOf(label: string): string {
  return { 'repo-a': 'A', 'repo-b': 'B' }[label] ?? label;
}

export function ConflictRow({ conflict, onResolve }: ConflictRowProps): JSX.Element {
  const asked = Object.entries(conflict.values);
  const suggestion = conflict.suggestedResolution;
  const settled = conflict.resolution ?? (conflict.status === 'auto-resolved' ? suggestion : '');
  const isSettled = conflict.status === 'auto-resolved' || conflict.resolution !== undefined;
  const [picked, setPicked] = useState(suggestion ?? '');
  const [saving, setSaving] = useState(false);
  const options = [
    ...new Set([...(suggestion === undefined ? [] : [suggestion]), ...asked.map(([, v]) => v)]),
  ];

  const save = async (): Promise<void> => {
    if (onResolve === undefined || picked === '') return;
    setSaving(true);
    await onResolve(picked);
    setSaving(false);
  };

  return (
    <tr data-testid={`conflict-${conflict.package}`}>
      <td>
        <span className="path">{conflict.package}</span>
        {conflict.type !== 'version' && <span className="text-muted"> ({conflict.type})</span>}
      </td>
      <td>
        {asked.map(([label, version]) => (
          <span key={label} className="me-3 inline-block">
            {sideOf(label)}: <span className="path">{version}</span>
          </span>
        ))}
      </td>
      <td>
        {isSettled ? (
          <span className="path">{settled === '' ? 'Settled automatically' : settled}</span>
        ) : onResolve === undefined ? (
          <span className={conflict.severity === 'error' ? 'text-danger' : 'text-warning'}>
            No version was chosen
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-2">
            <select
              aria-label={`Version of ${conflict.package}`}
              className="field w-auto"
              value={picked}
              onChange={event => setPicked(event.target.value)}
            >
              <option value="">Choose a version</option>
              {options.map(version => (
                <option key={version} value={version}>
                  {version}
                  {version === suggestion ? ' (suggested)' : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              disabled={picked === '' || saving}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Use this version'}
            </button>
          </span>
        )}
      </td>
    </tr>
  );
}
