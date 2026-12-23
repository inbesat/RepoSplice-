// P-222: where every file came from, and the documents that go into the new repository.

import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import {
  getCredits,
  getProvenanceMap,
  getSbom,
  type FileOrigin,
  type ProvenanceMap,
} from '../api/provenance.js';
import { useRemote } from '../hooks/useRemote.js';
import { CopyButton, Notice, Origin, plural } from './kit.js';

const MAX_ROWS = 300;

/** A saved run stores the full list. The page works with the same map the API returns. */
export function mapOrigins(origins: readonly FileOrigin[]): ProvenanceMap {
  return Object.fromEntries(
    origins.map(origin => [
      origin.file,
      {
        repo: origin.repo,
        commit: origin.sourceCommit,
        sourcePath: origin.sourcePath,
        ...(origin.sourceAuthor === undefined ? {} : { author: origin.sourceAuthor }),
      },
    ])
  );
}

export function ProvenanceView({
  map,
  credits,
  sbom,
}: {
  readonly map: ProvenanceMap;
  readonly credits: string;
  readonly sbom: string;
}): JSX.Element {
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const paths = useMemo(() => Object.keys(map).sort(), [map]);
  const shown = paths.filter(
    path =>
      needle === '' ||
      path.toLowerCase().includes(needle) ||
      (map[path]?.author ?? '').toLowerCase().includes(needle)
  );
  return (
    <div className="space-y-6">
      <div>
        <label className="label" htmlFor="origin-filter">
          Find a file or author
        </label>
        <input
          id="origin-filter"
          type="search"
          className="field max-w-md"
          value={filter}
          onChange={event => setFilter(event.target.value)}
        />
        <p className="hint mt-2" role="status">
          {needle === ''
            ? `${plural(paths.length, 'file')} traced to a commit`
            : `${shown.length} of ${plural(paths.length, 'file')}`}
        </p>
        {shown.length === 0 ? (
          <p className="mt-3">
            {paths.length === 0 ? 'No file was traced in this run.' : 'No file matches that text.'}
          </p>
        ) : (
          <div
            className="mt-2 max-h-[30rem] overflow-auto"
            tabIndex={0}
            role="region"
            aria-label="File origins"
          >
            <table className="data-table min-w-[40rem]">
              <thead>
                <tr>
                  <th scope="col">From</th>
                  <th scope="col">File in the new repository</th>
                  <th scope="col">Last commit</th>
                  <th scope="col">Author</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, MAX_ROWS).map(path => {
                  const row = map[path];
                  return (
                    <tr key={path}>
                      <td>
                        <Origin of={row?.repo ?? 'unknown'} />
                      </td>
                      <td className="path">{path}</td>
                      <td className="path">{row?.commit.slice(0, 9) || 'Not recorded'}</td>
                      <td>{row?.author ?? 'Not recorded'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {shown.length > MAX_ROWS && (
          <p className="hint mt-2">
            The first {MAX_ROWS} are shown. Type part of a path to find the rest.
          </p>
        )}
      </div>
      <Document name="CREDITS.md" text={credits} />
      <Document name="SBOM (CycloneDX)" text={sbom} />
    </div>
  );
}

function Document({ name, text }: { readonly name: string; readonly text: string }): JSX.Element {
  return (
    <details className="border-border border-t pt-3">
      <summary className="min-h-11 content-center font-semibold">{name}</summary>
      <pre className="mono-block stitch-scroll mt-2" tabIndex={0} aria-label={name}>
        {text}
      </pre>
      <div className="mt-2">
        <CopyButton text={text} label={`Copy ${name}`} />
      </div>
    </details>
  );
}

export function ProvenancePanel(): JSX.Element {
  const [remote] = useRemote(async () => {
    const [map, credits, sbom] = await Promise.all([getProvenanceMap(), getCredits(), getSbom()]);
    return { map, credits, sbom };
  });
  return (
    <section aria-label="Origins">
      {remote.status === 'loading' && <p className="text-muted">Loading the file origins…</p>}
      {remote.status === 'error' && <Notice tone="danger">{remote.message}</Notice>}
      {remote.status === 'ready' &&
        (remote.data.credits === null || remote.data.sbom === null ? (
          <p className="text-muted">This run stopped before it traced the files.</p>
        ) : (
          <ProvenanceView
            map={remote.data.map}
            credits={remote.data.credits.text}
            sbom={JSON.stringify(remote.data.sbom, null, 2)}
          />
        ))}
    </section>
  );
}
