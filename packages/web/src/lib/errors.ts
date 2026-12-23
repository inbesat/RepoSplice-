// P-228: what the page says about an error: a title, the server's own message, and the
// next step. Never a stack trace or raw JSON.
//
// The server sends a typed code with a failed run. Errors thrown by a request carry only
// a message, so `scanFromError` looks for a code inside it.

export type ErrorFamily =
  | 'config'
  | 'license'
  | 'sandbox'
  | 'download'
  | 'install'
  | 'timeout'
  | 'checks'
  | 'ai'
  | 'limit'
  | 'deps'
  | 'hil'
  | 'github'
  | 'path'
  | 'internal';

export interface UiError {
  readonly family: ErrorFamily;
  readonly title: string;
  readonly message: string;
  readonly recovery: string;
}

/** Codes of core's `StitchError`. Any other code is shown as `internal`. */
export const FAMILIES: Readonly<Record<Exclude<ErrorFamily, 'internal'>, readonly string[]>> = {
  config: [
    'CONFIG_ERROR',
    'CONFIG_INVALID',
    'DEPS_PARSE_ERROR',
    'ECOSYSTEM_MISMATCH',
    'UNSUPPORTED_ECOSYSTEM',
  ],
  license: ['LICENSE_VIOLATION', 'COMPLIANCE_VIOLATION', 'UNKNOWN_LICENSE'],
  sandbox: [
    'SANDBOX_UNAVAILABLE',
    'SANDBOX_ABORTED',
    'DOCKER_ERROR',
    'DOCKER_PULL_FAILED',
    'DOCKER_BUILD_FAILED',
  ],
  download: ['DEP_INSTALL_OFFLINE_BLOCKED'],
  install: ['DEP_INSTALL_FAILED', 'LOCKFILE_GENERATION_FAILED', 'LOCKFILE_NOT_CREATED'],
  timeout: ['SANDBOX_TIMEOUT'],
  checks: ['SANDBOX_FAILED'],
  ai: [
    'AI_PROVIDER_ERROR',
    'AUTH_ERROR',
    'INVALID_PROVIDER',
    'UNKNOWN_MODEL',
    'NO_FAILOVER',
    'MODEL_INCAPABLE',
    'TOOL_CALLING_BLOCKED',
    'RETRY_EXHAUSTED',
  ],
  limit: ['TOKEN_LIMIT', 'COST_LIMIT', 'LOOP_LIMIT'],
  deps: ['DEPENDENCY_CONFLICT'],
  hil: ['ABORTED', 'USER_CANCELLED'],
  github: ['GITHUB_API_ERROR', 'AUTH_FAILED', 'RATE_LIMIT', 'FORBIDDEN', 'NOT_FOUND', 'NETWORK'],
  path: ['SELECT_PATH_NOT_FOUND', 'FILE_NOT_FOUND', 'GIT_ERROR'],
};

/** First embedded stitch code in a free-form message, or undefined. */
export function scanCode(message: string): string | undefined {
  return /[A-Z][A-Z_]{3,}/.exec(message)?.[0];
}

export function scanFromError(error: unknown): string | undefined {
  return scanCode(error instanceof Error ? error.message : String(error));
}

function rawMessage(raw: unknown): string {
  if (raw instanceof Error) return raw.message;
  if (typeof raw === 'string') return raw;
  return '';
}

/** Exported so the English catalog (P-234) uses this copy instead of repeating it. */
export const RECOVERY: Readonly<Record<ErrorFamily, string>> = {
  config: 'Correct the setting or selection named above, then run the merge again.',
  license:
    'The licence report shows which package is the cause. If its licence was not recognised, read it and decide there. Otherwise, choose a different repository.',
  sandbox: 'Start Docker Desktop, wait until it says it is running, then run the merge again.',
  download:
    'Turn on “Let the container download packages” in Settings, then run the merge again. Only the install step gets network access.',
  install: 'Correct the package or version named above in its repository, then run again.',
  timeout: 'Raise the time limit per step in Settings, or make the build and tests shorter.',
  checks: 'Read the log to see what failed. Then change the files or the request and run again.',
  ai: 'Check the provider, model and key in Settings, then run the merge again.',
  limit: 'Ask for a smaller change, or raise the limit in Settings, then run the merge again.',
  deps: 'Choose a version for each listed package, then run the merge again.',
  hil: 'Nothing was created. Run the merge again when you are ready.',
  github:
    'Check the repository name and your connection. A private repository needs GITHUB_TOKEN set where the server runs.',
  path: 'Check that both repositories and the chosen files still exist, then run again.',
  internal: 'Try again. If it keeps failing, the terminal running RepoSplice has more detail.',
};

export const TITLES: Readonly<Record<ErrorFamily, string>> = {
  config: 'The merge could not start with this setup',
  license: 'A licence stopped the run',
  sandbox: 'Docker is not available',
  download: 'The project needs packages from the network',
  install: 'The packages could not be installed',
  timeout: 'A step took too long',
  checks: 'The combined project did not pass its checks',
  ai: 'The AI provider stopped the run',
  limit: 'The agent reached its limit',
  deps: 'The repositories need different versions',
  hil: 'The merge was stopped',
  github: 'GitHub could not be used',
  path: 'A repository or file could not be read',
  internal: 'Something went wrong',
};

export function toUiError(code: string | undefined, raw: unknown): UiError {
  const resolved = (code ?? scanFromError(raw))?.trim();
  const family =
    (Object.keys(FAMILIES) as Exclude<ErrorFamily, 'internal'>[]).find(
      name => resolved !== undefined && FAMILIES[name].includes(resolved)
    ) ?? 'internal';
  const message = rawMessage(raw);
  return {
    family,
    title: TITLES[family],
    message: message === '' ? 'No reason was given.' : message,
    recovery: RECOVERY[family],
  };
}
