// P-225: the project's settings, one form with one Save. The server writes them to
// stitch.toml, so the command line uses the same ones.

import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { getSettings, patchSettings, type SettingsData } from '../api/settings.js';
import { Notice, PageHead } from '../components/kit.js';
import {
  AgentSection,
  BrowserSection,
  DockerSection,
  LicenceSection,
} from '../components/settings/sections.js';
import { messageOf, useRemote } from '../hooks/useRemote.js';
import { useT } from '../i18n/index.js';
import {
  draftOf,
  patchOf,
  useSettingsDraft,
  validateDraft,
  type SettingsDraft,
} from '../store/settingsDraft.js';

export function SettingsPage(): JSX.Element {
  const { t } = useT();
  const [remote, reload] = useRemote(getSettings);
  return (
    <>
      <PageHead title={t('settings.title')} />
      {remote.status === 'loading' && <p className="text-muted">Loading the settings…</p>}
      {remote.status === 'error' && (
        <div className="mb-6">
          <Notice tone="danger">
            The settings could not be read. {remote.message}{' '}
            <button type="button" className="link" onClick={reload}>
              Try again
            </button>
          </Notice>
        </div>
      )}
      {remote.status === 'ready' && <ProjectSettings initial={remote.data} />}
      <BrowserSection />
    </>
  );
}

function ProjectSettings({ initial }: { readonly initial: SettingsData }): JSX.Element {
  const [settings, setSettings] = useState(initial);
  const { draft: edited, setDraft } = useSettingsDraft();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState('');
  const draft = edited ?? draftOf(settings);
  const errors = validateDraft(draft);
  const patch = patchOf(settings, draft);
  const dirty = Object.keys(patch).length > 0;
  const invalid = Object.keys(errors).length > 0;

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const change = (part: Partial<SettingsDraft>): void => {
    setSaved(false);
    setDraft({ ...draft, ...part });
  };
  const save = async (): Promise<void> => {
    setSaving(true);
    setFailure('');
    try {
      setSettings(await patchSettings(patch));
      setDraft(undefined);
      setSaved(true);
    } catch (cause) {
      setFailure(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };
  const section = { settings, draft, errors, onChange: change };

  return (
    <form
      noValidate
      onSubmit={event => {
        event.preventDefault();
        if (dirty && !invalid) void save();
      }}
    >
      <p className="mb-6">
        Saved in <span className="path">{settings.file}</span>, which the command line reads too.
      </p>
      {settings.offline && (
        <div className="mb-6">
          <Notice tone="warning">
            The server was started with <code>--offline</code>. The agent and downloads are off
            until it is started without it.
          </Notice>
        </div>
      )}
      <AgentSection {...section} />
      <DockerSection {...section} />
      <LicenceSection {...section} />
      {failure !== '' && (
        <div className="mb-4">
          <Notice tone="danger">The settings were not saved. {failure}</Notice>
        </div>
      )}
      {(dirty || saved) && (
        <div className="action-bar mb-6" role="group" aria-label="Unsaved changes">
          <p className="min-w-0 flex-1" role="status">
            {!dirty
              ? 'Saved. The next run uses these settings.'
              : invalid
                ? 'Correct the marked fields to save.'
                : 'You have unsaved changes.'}
          </p>
          {dirty && (
            <>
              <button type="button" className="btn" onClick={() => setDraft(undefined)}>
                Undo changes
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving || invalid}>
                {saving ? 'Saving…' : 'Save settings'}
              </button>
            </>
          )}
        </div>
      )}
    </form>
  );
}
