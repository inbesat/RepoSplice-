// P-234: the English catalog. The key set comes from this file, so a mistyped key in
// another catalog does not compile. Error copy is owned by lib/errors.ts.
//
// The catalog covers navigation, page titles and errors. The rest of the interface is in
// English, and Settings says so.

import { RECOVERY, TITLES } from '../lib/errors.js';

export const en = {
  'shell.history': 'History',
  'shell.settings': 'Settings',
  'step.sources': 'Source',
  'step.select': 'Files',
  'step.stitch': 'Run',
  'step.review': 'Review',
  'step.results': 'Result',
  'tour.open': 'How it works',
  'tour.step': 'Step {current} of {total}',
  'settings.title': 'Settings',
  'settings.language.label': 'Language',
  'error.config.title': TITLES.config,
  'error.config.recovery': RECOVERY.config,
  'error.license.title': TITLES.license,
  'error.license.recovery': RECOVERY.license,
  'error.sandbox.title': TITLES.sandbox,
  'error.sandbox.recovery': RECOVERY.sandbox,
  'error.download.title': TITLES.download,
  'error.download.recovery': RECOVERY.download,
  'error.install.title': TITLES.install,
  'error.install.recovery': RECOVERY.install,
  'error.timeout.title': TITLES.timeout,
  'error.timeout.recovery': RECOVERY.timeout,
  'error.checks.title': TITLES.checks,
  'error.checks.recovery': RECOVERY.checks,
  'error.ai.title': TITLES.ai,
  'error.ai.recovery': RECOVERY.ai,
  'error.limit.title': TITLES.limit,
  'error.limit.recovery': RECOVERY.limit,
  'error.deps.title': TITLES.deps,
  'error.deps.recovery': RECOVERY.deps,
  'error.hil.title': TITLES.hil,
  'error.hil.recovery': RECOVERY.hil,
  'error.github.title': TITLES.github,
  'error.github.recovery': RECOVERY.github,
  'error.path.title': TITLES.path,
  'error.path.recovery': RECOVERY.path,
  'error.internal.title': TITLES.internal,
  'error.internal.recovery': RECOVERY.internal,
};

/** Every key the app may ask for. */
export type Keys = keyof typeof en;

/** A translation: any subset of the keys. Missing ones fall back to English. */
export type Catalog = Partial<Record<Keys, string>>;
