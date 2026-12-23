// P-225: the settings fields. Values and errors come in and edits go out; the page saves.

import { useId } from 'react';
import type { JSX, ReactNode } from 'react';
import { PROVIDERS, type SettingsData, type ThemeChoice } from '../../api/settings.js';
import { useTheme } from '../../hooks/useTheme.js';
import { SUPPORTED_LOCALES, useT, type SupportedLocale } from '../../i18n/index.js';
import type { DraftErrors, SettingsDraft } from '../../store/settingsDraft.js';

export interface SectionProps {
  readonly settings: SettingsData;
  readonly draft: SettingsDraft;
  readonly errors: DraftErrors;
  readonly onChange: (change: Partial<SettingsDraft>) => void;
}

export function Section({
  title,
  intro,
  children,
}: {
  readonly title: string;
  readonly intro?: ReactNode;
  readonly children: ReactNode;
}): JSX.Element {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="border-border grid gap-x-10 gap-y-4 border-t py-6 lg:grid-cols-[16rem_minmax(0,34rem)]"
    >
      <div>
        <h2 id={id} className="text-title font-semibold">
          {title}
        </h2>
        {intro !== undefined && <p className="hint mt-1">{intro}</p>}
      </div>
      <div className="space-y-5">{children}</div>
    </section>
  );
}

interface TextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly hint?: ReactNode;
  readonly error?: string | undefined;
  readonly numeric?: boolean;
}

function TextField({
  label,
  value,
  onChange,
  hint,
  error,
  numeric = false,
}: TextFieldProps): JSX.Element {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      <input
        id={id}
        className="field"
        value={value}
        spellCheck={false}
        autoComplete="off"
        {...(numeric ? { inputMode: 'decimal' as const } : {})}
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-hint`}
        onChange={event => onChange(event.target.value)}
      />
      <FieldNote id={`${id}-hint`} hint={hint} error={error} />
    </div>
  );
}

function FieldNote({
  id,
  hint,
  error,
}: {
  readonly id: string;
  readonly hint?: ReactNode;
  readonly error?: string | undefined;
}): JSX.Element {
  return (
    <p id={id} className={error === undefined ? 'hint mt-1' : 'text-danger mt-1'}>
      {error ?? hint}
    </p>
  );
}

export function AgentSection({ settings, draft, errors, onChange }: SectionProps): JSX.Element {
  const id = useId();
  const { agent, keys } = settings;
  const using = PROVIDERS.find(entry => entry.id === agent.using?.provider);
  return (
    <Section
      title="Agent"
      intro="Writes the changes you ask for. A run without a request does not use it."
    >
      <p className={agent.ready ? '' : 'text-danger'} data-testid="agent-status">
        {agent.ready ? (
          <>
            Ready: {using?.name ?? agent.using?.provider},{' '}
            <span className="path">{agent.using?.model}</span>.
          </>
        ) : (
          `Not ready. ${agent.reason ?? ''}`
        )}
      </p>
      <div>
        <h3 className="font-semibold">Keys</h3>
        <p className="hint">
          Keys are read from environment variables when the server starts. They are never entered or
          shown here.
        </p>
        <ul className="mt-1">
          {PROVIDERS.map(
            provider =>
              provider.env !== undefined && (
                <li key={provider.id} data-testid={`key-${provider.id}`}>
                  <code>{provider.env}</code>:{' '}
                  {keys[provider.id] === true ? (
                    <span className="text-success">set</span>
                  ) : (
                    <span className="text-muted">not set</span>
                  )}
                </li>
              )
          )}
        </ul>
      </div>
      <div>
        <label htmlFor={`${id}-provider`} className="label">
          Provider
        </label>
        <select
          id={`${id}-provider`}
          className="field"
          value={draft.provider}
          onChange={event => onChange({ provider: event.target.value })}
        >
          <option value="">The first one with a key</option>
          {PROVIDERS.map(provider => (
            <option key={provider.id} value={provider.id}>
              {provider.name}
            </option>
          ))}
        </select>
      </div>
      <TextField
        label="Model"
        value={draft.model}
        onChange={model => onChange({ model })}
        hint="The provider's own name for it. Anthropic has a default, so it can be empty."
      />
      <TextField
        label="Ollama address"
        value={draft.ollamaUrl}
        onChange={ollamaUrl => onChange({ ollamaUrl })}
        error={errors.ollamaUrl}
        hint="Only for Ollama, for example http://localhost:11434."
      />
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField
          label="Token limit per run"
          value={draft.maxTokens}
          onChange={maxTokens => onChange({ maxTokens })}
          error={errors.maxTokens}
          hint="Empty means no limit."
          numeric
        />
        <TextField
          label="Cost limit per run, in US dollars"
          value={draft.maxCostUsd}
          onChange={maxCostUsd => onChange({ maxCostUsd })}
          error={errors.maxCostUsd}
          hint="Empty means no limit."
          numeric
        />
      </div>
    </Section>
  );
}

export function DockerSection({ draft, errors, onChange }: SectionProps): JSX.Element {
  const id = useId();
  return (
    <Section title="Docker" intro="Builds and tests every result in a container before you see it.">
      <div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={draft.network}
            aria-describedby={`${id}-network`}
            onChange={event => onChange({ network: event.target.checked })}
          />
          Let the container download packages
        </label>
        <p id={`${id}-network`} className="hint">
          Needed when the combined project has dependencies. Only the install step gets network
          access. The build and the tests never do.
        </p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField
          label="Time limit per step, in seconds"
          value={draft.timeoutSec}
          onChange={timeoutSec => onChange({ timeoutSec })}
          error={errors.timeoutSec}
          hint="From 10 to 7200."
          numeric
        />
        <TextField
          label="Memory"
          value={draft.memory}
          onChange={memory => onChange({ memory })}
          error={errors.memory}
          hint="For example 2g or 512m."
        />
      </div>
      <TextField
        label="Image"
        value={draft.image}
        onChange={image => onChange({ image })}
        error={errors.image}
        hint="Leave it empty for the default. An image you name must already be on this computer."
      />
    </Section>
  );
}

export function LicenceSection({ draft, errors, onChange }: SectionProps): JSX.Element {
  const id = useId();
  return (
    <Section
      title="Licences"
      intro="A repository under one of these licences stops the run. The packages it depends on are not checked."
    >
      <div>
        <label htmlFor={id} className="label">
          Licences that are not allowed
        </label>
        <textarea
          id={id}
          className="field path min-h-32"
          spellCheck={false}
          value={draft.deny}
          aria-invalid={errors.deny !== undefined}
          aria-describedby={`${id}-hint`}
          onChange={event => onChange({ deny: event.target.value })}
        />
        <FieldNote
          id={`${id}-hint`}
          error={errors.deny}
          hint="One SPDX name per line, for example AGPL-3.0-only."
        />
      </div>
    </Section>
  );
}

const THEMES: readonly { id: ThemeChoice; label: string }[] = [
  { id: 'auto', label: 'Same as the system' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const LANGUAGES: Readonly<Record<SupportedLocale, string>> = {
  en: 'English',
  es: 'Español',
  ar: 'English, right to left',
};

export function BrowserSection(): JSX.Element {
  const id = useId();
  const { theme, setTheme } = useTheme();
  const { t, locale, setLocale } = useT();
  return (
    <Section title="This browser" intro="Applied at once, and kept only in this browser.">
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-theme`} className="label">
            Theme
          </label>
          <select
            id={`${id}-theme`}
            className="field"
            value={theme}
            onChange={event => setTheme(event.target.value as ThemeChoice)}
          >
            {THEMES.map(choice => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-language`} className="label">
            {t('settings.language.label')}
          </label>
          <select
            id={`${id}-language`}
            className="field"
            value={locale}
            aria-describedby={`${id}-language-hint`}
            onChange={event => setLocale(event.target.value)}
          >
            {SUPPORTED_LOCALES.map(code => (
              <option key={code} value={code}>
                {LANGUAGES[code]}
              </option>
            ))}
          </select>
          <p id={`${id}-language-hint`} className="hint mt-1">
            Only the navigation is translated so far. The rest is in English.
          </p>
        </div>
      </div>
    </Section>
  );
}
