// P-220: the licence check. A denied licence can never be allowed from here; an
// unrecognised one needs a person to read it and decide.

import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import {
  decideUnknown,
  fetchLicenseReport,
  type LicenseReportData,
  type LicenseVerdict,
  type UnknownLicense,
  type UnknownVerdict,
} from '../api/licenses.js';
import { messageOf, useRemote } from '../hooks/useRemote.js';
import { useLicensesStore } from '../store/licenses.js';
import { Notice, plural } from './kit.js';

/** Package plus version: the id the decide endpoint expects. */
export function licenseIdOf(entry: Pick<UnknownLicense, 'package' | 'version'>): string {
  return `${entry.package}@${entry.version}`;
}

export function licenseBlockers(report: LicenseReportData): string[] {
  return [
    ...report.rows
      .filter(row => row.decision === 'deny')
      .map(row => `${row.package} uses ${row.normalized}, which is not allowed`),
    ...report.unknown
      .filter(entry => entry.decision === 'pending')
      .map(entry => `decide on the unrecognised licence of ${entry.package}`),
  ];
}

const DECISION: Readonly<Record<LicenseVerdict, { label: string; tone: string }>> = {
  allow: { label: 'Allowed', tone: 'text-success' },
  review: { label: 'Needs a look', tone: 'text-warning' },
  deny: { label: 'Not allowed', tone: 'text-danger' },
};

export function LicenseView({
  report,
  onDecide,
}: {
  readonly report: LicenseReportData;
  /** Omitted for a finished run, which is read-only. */
  readonly onDecide?: (licenseId: string, verdict: UnknownVerdict) => Promise<void>;
}): JSX.Element {
  const { summary } = report;
  return (
    <div className="space-y-5">
      <p data-testid="license-verdict">
        <strong className={DECISION[report.verdict].tone}>{DECISION[report.verdict].label}.</strong>{' '}
        {plural(summary.total, 'package')} checked: {summary.allow} allowed, {summary.review} to
        look at, {summary.deny} not allowed.
      </p>

      {report.unknown.length > 0 && (
        <div>
          <h2 className="mb-1 font-semibold">Licences RepoSplice does not recognise</h2>
          <ul className="divide-border divide-y">
            {report.unknown.map(entry => {
              const id = licenseIdOf(entry);
              return (
                <li
                  key={id}
                  data-testid={`unknown-${id}`}
                  data-decision={entry.decision}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2"
                >
                  <span className="min-w-0 flex-1">
                    <span className="path">{id}</span>
                    <span className="hint block">
                      Declared as {entry.rawLicense === '' ? 'nothing' : `“${entry.rawLicense}”`}
                      {entry.path === undefined ? '' : ` in ${entry.path}`}
                    </span>
                  </span>
                  {entry.decision !== 'pending' ? (
                    <span className={entry.decision === 'allow' ? 'text-success' : 'text-danger'}>
                      {entry.decision === 'allow' ? 'You allowed this' : 'You denied this'}
                    </span>
                  ) : onDecide === undefined ? (
                    <span className="text-warning">Never decided</span>
                  ) : (
                    <span className="flex gap-2">
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Allow ${id}`}
                        onClick={() => void onDecide(id, 'allow')}
                      >
                        Allow
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        aria-label={`Deny ${id}`}
                        onClick={() => void onDecide(id, 'deny')}
                      >
                        Deny
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {report.rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="data-table min-w-[34rem]">
            <caption className="sr-only">Licence of each package</caption>
            <thead>
              <tr>
                <th scope="col">Package</th>
                <th scope="col">Licence</th>
                <th scope="col">Kind</th>
                <th scope="col">Decision</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map(row => (
                <tr
                  key={`${row.package}-${row.version}`}
                  data-testid={`license-${row.package}`}
                  data-decision={row.decision}
                >
                  <td className="path">
                    {row.package} {row.version}
                  </td>
                  <td>
                    {row.normalized}
                    {row.declared !== row.normalized && (
                      <span className="text-muted"> (declared {row.declared})</span>
                    )}
                  </td>
                  <td className="text-muted">{row.category.replaceAll('-', ' ')}</td>
                  <td className={DECISION[row.decision].tone}>
                    {DECISION[row.decision].label}
                    {row.reason !== undefined &&
                      row.decision !== 'allow' &&
                      !report.gplWarnings.some(warning => warning.package === row.package) && (
                        <span className="text-muted block">{row.reason}</span>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {report.gplWarnings.length > 0 && (
        <div>
          <h2 className="mb-1 font-semibold">Copyleft licences</h2>
          <ul className="space-y-1">
            {report.gplWarnings.map(warning => (
              <li
                key={`${warning.package}-${warning.license}`}
                data-testid={`gpl-${warning.package}`}
              >
                <span className="path">{warning.package}</span> uses {warning.license}. Its terms
                can reach the whole combined project, so RepoSplice stops here.
              </li>
            ))}
          </ul>
        </div>
      )}

      {report.dualLicenses.length > 0 && (
        <div>
          <h2 className="mb-1 font-semibold">Packages with a choice of licence</h2>
          <ul className="space-y-1">
            {report.dualLicenses.map(dual => (
              <li key={dual.expression}>
                {dual.expression}: {dual.recommended} is used
                {dual.alternatives.length > 0
                  ? `, instead of ${dual.alternatives.join(' or ')}`
                  : ''}
                .
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function LicensePanel(): JSX.Element {
  const setLicensesOutcome = useLicensesStore(state => state.setLicensesOutcome);
  const [remote, reload] = useRemote(fetchLicenseReport);
  const [failure, setFailure] = useState('');
  const report = remote.status === 'ready' ? remote.data : undefined;

  useEffect(() => {
    if (report === undefined) return;
    const blockers = report === null ? [] : licenseBlockers(report);
    setLicensesOutcome({ clear: blockers.length === 0, blockers });
  }, [report, setLicensesOutcome]);

  const decide = async (licenseId: string, verdict: UnknownVerdict): Promise<void> => {
    setFailure('');
    try {
      await decideUnknown(licenseId, verdict);
      reload();
    } catch (cause) {
      setFailure(messageOf(cause));
    }
  };

  return (
    <section aria-label="Licences" className="space-y-4">
      {remote.status === 'loading' && <p className="text-muted">Loading the licence report…</p>}
      {remote.status === 'error' && <Notice tone="danger">{remote.message}</Notice>}
      {failure !== '' && <Notice tone="danger">That decision was not saved. {failure}</Notice>}
      {report === null && (
        <p className="text-muted">This run stopped before it checked the licences.</p>
      )}
      {report != null && <LicenseView report={report} onDecide={decide} />}
    </section>
  );
}
