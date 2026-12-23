// P-225: the project settings, read from and saved to stitch.toml by the server.
//
// Theme and language belong to this browser, not to the project, so they are not here:
// see theme/ThemeProvider.tsx and i18n/index.ts.

export { getSettings, patchSettings } from './client.generated.js';
export type {
  AgentProvider,
  LicenseListName,
  SettingsData,
  SettingsPatch,
  ThemeChoice,
} from '@repo-stitcher/shared';

/** The providers in the order the server tries them, with the variable each reads. */
export const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic', env: 'ANTHROPIC_API_KEY' },
  { id: 'openrouter', name: 'OpenRouter', env: 'OPENROUTER_API_KEY' },
  { id: 'openai', name: 'OpenAI', env: 'OPENAI_API_KEY' },
  { id: 'ollama', name: 'Ollama (local)', env: undefined },
] as const;
