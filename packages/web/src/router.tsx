// P-210: step, route and page in one place; the stepper reads STEPS from here. Every page
// has its own error boundary (P-228) and its own chunk (P-237).

import { lazy, Suspense, type ComponentType, type JSX } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from './shell/AppShell.js';
import { ThemeProvider } from './theme/ThemeProvider.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';

const SourcesPage = lazy(() =>
  import('./pages/SourcesPage.js').then(module => ({ default: module.SourcesPage }))
);
const SelectPage = lazy(() =>
  import('./pages/SelectPage.js').then(module => ({ default: module.SelectPage }))
);
const MergePage = lazy(() =>
  import('./pages/MergePage.js').then(module => ({ default: module.MergePage }))
);
const ReviewPage = lazy(() =>
  import('./pages/ReviewPage.js').then(module => ({ default: module.ReviewPage }))
);
const ResultsPage = lazy(() =>
  import('./pages/ResultsPage.js').then(module => ({ default: module.ResultsPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.js').then(module => ({ default: module.SettingsPage }))
);
const HistoryPage = lazy(() =>
  import('./pages/HistoryPage.js').then(module => ({ default: module.HistoryPage }))
);
const JobPage = lazy(() =>
  import('./pages/JobPage.js').then(module => ({ default: module.JobPage }))
);

/** One flow step. The visible label is translated from `step.<id>`. */
export interface StepDef {
  readonly id: 'sources' | 'select' | 'stitch' | 'review' | 'results';
  readonly path: string;
  readonly Page: ComponentType;
}

export const STEPS: readonly StepDef[] = [
  { id: 'sources', path: '/sources', Page: SourcesPage },
  { id: 'select', path: '/select', Page: SelectPage },
  { id: 'stitch', path: '/stitch', Page: MergePage },
  { id: 'review', path: '/review', Page: ReviewPage },
  { id: 'results', path: '/results', Page: ResultsPage },
];

/** The step whose route matches a pathname, or undefined. */
export function stepForPath(pathname: string): StepDef | undefined {
  return STEPS.find(step => step.path === pathname);
}

function page(label: string, Page: ComponentType): JSX.Element {
  return (
    <ErrorBoundary label={label} key={label}>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <Page />
      </Suspense>
    </ErrorBoundary>
  );
}

export function AppShellRoutes(): JSX.Element {
  return (
    <ThemeProvider>
      <ErrorBoundary label="root">
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<Navigate to="/sources" replace />} />
            {STEPS.map(step => (
              <Route key={step.id} path={step.path.slice(1)} element={page(step.id, step.Page)} />
            ))}
            <Route path="history" element={page('history', HistoryPage)} />
            <Route path="history/:jobId" element={page('job', JobPage)} />
            <Route path="settings" element={page('settings', SettingsPage)} />
          </Route>
          <Route path="*" element={<Navigate to="/sources" replace />} />
        </Routes>
      </ErrorBoundary>
    </ThemeProvider>
  );
}
