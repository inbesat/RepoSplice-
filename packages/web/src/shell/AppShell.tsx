// P-210/P-227: the frame around every page. It also follows the server's run, once, so
// each page only reads the store.

import { useEffect, type JSX } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { SkipLink } from '../a11y/index.js';
import { useT } from '../i18n/index.js';
import { ThemeToggle } from './ThemeToggle.js';
import { Stepper } from './Stepper.js';
import { Tour } from '../components/tour/Tour.js';
import { useRunSync } from '../hooks/useRunSync.js';
import { useViewport } from '../hooks/useViewport.js';
import { isWorking, useRunStore } from '../store/run.js';
import { Notice } from '../components/kit.js';

export function AppShell(): JSX.Element {
  const { t } = useT();
  const compact = useViewport() !== 'wide';
  const error = useRunStore(state => state.error);
  const working = useRunStore(state => isWorking(state.run.phase));
  const { pathname } = useLocation();
  useRunSync();
  // A new page, or the working view taking over this one, is read from its beginning.
  useEffect(() => {
    // Not returned: current Chrome answers with a promise, which React would call as a cleanup.
    void window.scrollTo(0, 0);
  }, [pathname, working]);

  return (
    <div className="shell bg-bg text-text" data-compact={compact}>
      <SkipLink />
      <header className="shell-bar">
        <Link className="shell-brand" to="/sources">
          RepoSplice
        </Link>
        <NavLink to="/history" className="shell-link">
          {t('shell.history')}
        </NavLink>
        <NavLink to="/settings" className="shell-link" data-testid="settings-link">
          {t('shell.settings')}
        </NavLink>
        <ThemeToggle />
      </header>
      {/* The bottom bar is fixed, but it stays here so the tab order is the same. */}
      <Stepper compact={compact} />
      <main id="main" tabIndex={-1} className="shell-main">
        {error !== undefined && (
          <div className="mb-5">
            <Notice tone="danger">
              RepoSplice is not answering ({error}). Check that <code>stitch serve</code> is still
              running. This page reconnects by itself.
            </Notice>
          </div>
        )}
        <Outlet />
      </main>
      <Tour />
    </div>
  );
}
