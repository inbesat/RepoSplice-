// P-221: one command's output. Closed by default; the verdict above it is the summary.

import { useEffect, useMemo, useState } from 'react';
import type { JSX } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { plural } from './kit.js';

export interface BuildLogProps {
  readonly name: string;
  readonly lines: readonly string[];
}

/** A long log is cut on screen only. The download has every line. */
const MAX_LINES = 2_000;

export function BuildLog({ name, lines }: BuildLogProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const url = useMemo(
    () =>
      open ? URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' })) : undefined,
    [open, lines]
  );
  useEffect(
    () => () => {
      if (url !== undefined) URL.revokeObjectURL(url);
    },
    [url]
  );
  const hidden = Math.max(0, lines.length - MAX_LINES);
  return (
    <div className="border-border border-t last:border-b">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        className="flex min-h-11 w-full items-center gap-2 text-start hover:underline"
      >
        {open ? (
          <ChevronDown size={16} aria-hidden="true" />
        ) : (
          <ChevronRight size={16} aria-hidden="true" />
        )}
        <span className="path">{name}</span>
        <span className="text-muted text-caption">{plural(lines.length, 'line')}</span>
      </button>
      {open && (
        <div className="pb-3">
          {hidden > 0 && (
            <p className="hint mb-2">
              The first {hidden} lines are not shown here. The downloaded log has all of them.
            </p>
          )}
          <pre className="mono-block stitch-scroll" tabIndex={0} aria-label={`Log of ${name}`}>
            {lines.slice(hidden).join('\n')}
          </pre>
          <a href={url} download={`${name}.log`} className="btn btn-quiet mt-1">
            Download this log
          </a>
        </div>
      )}
    </div>
  );
}
