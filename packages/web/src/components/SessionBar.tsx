// P-230: save the current setup to a file, or open a saved one.

import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { JSX } from 'react';
import { useNavigate } from 'react-router';
import { applyBundle, coerceBundle, exportSession, importSession } from '../api/session.js';
import { messageOf } from '../hooks/useRemote.js';
import { useSourcesStore } from '../store/selection.js';
import { Notice } from './kit.js';

export function SessionBar(): JSX.Element {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const empty = useSourcesStore(
    state => state.sourcesA.length === 0 && state.sourcesB.length === 0
  );
  const [warnings, setWarnings] = useState<readonly string[]>([]);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    setFailure('');
    try {
      const bundle = await exportSession();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'reposplice-setup.json';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setFailure(`The setup was not saved. ${messageOf(cause)}`);
    }
  };

  const open = async (file: File): Promise<void> => {
    setWarnings([]);
    setFailure('');
    setBusy(true);
    try {
      const bundle = coerceBundle(JSON.parse(await file.text()));
      const restored = await importSession(bundle);
      // The server's records are used, because a repository's id differs between computers.
      applyBundle({ sources: restored.sources, selection: bundle.selection });
      if (restored.warnings.length === 0) navigate('/select');
      else setWarnings(restored.warnings);
    } catch (cause) {
      setFailure(
        cause instanceof SyntaxError
          ? 'That file is not a saved setup. Choose a .json file made with "Save this setup".'
          : `The setup was not opened. ${messageOf(cause)}`
      );
    } finally {
      setBusy(false);
    }
  };

  const picked = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file !== undefined) void open(file);
  };

  return (
    <div role="group" aria-label="Saved setups" className="min-w-0">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn"
          disabled={busy}
          aria-busy={busy}
          onClick={() => input.current?.click()}
        >
          {busy ? 'Opening…' : 'Open a saved setup'}
        </button>
        <button type="button" className="btn" disabled={empty} onClick={() => void save()}>
          Save this setup
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label="Saved setup file"
        onChange={picked}
      />
      {warnings.length > 0 && (
        <div className="mt-3">
          <Notice tone="warning">
            <p>Some of the setup could not be restored:</p>
            <ul className="list-disc ps-5">
              {warnings.map(warning => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </Notice>
        </div>
      )}
      {failure !== '' && (
        <div className="mt-3">
          <Notice tone="danger">{failure}</Notice>
        </div>
      )}
    </div>
  );
}
