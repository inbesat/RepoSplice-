import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDER_ENV_KEYS, selectFeatureProvider, type StitchError } from '@repo-stitcher/core';
import type { AgentProvider, SettingsData, SettingsPatch } from '@repo-stitcher/shared';
import { err, ok, type Result } from 'neverthrow';
import { parse, stringify } from 'smol-toml';
import { configPaths, loadConfig, PROJECT_CONFIG_FILE, resetConfigCache } from '../config.js';

export interface SettingsOptions {
  cwd: string;
  configPath?: string;
  offline: boolean;
}

type Table = Record<string, unknown>;

function lookup(options: SettingsOptions) {
  return { cwd: options.cwd, ...(options.configPath ? { config: options.configPath } : {}) };
}

function settingsFile(options: SettingsOptions): Result<string, StitchError> {
  return configPaths(lookup(options)).map(path => path ?? join(options.cwd, PROJECT_CONFIG_FILE));
}

export function readSettings(options: SettingsOptions): Result<SettingsData, StitchError> {
  const loaded = loadConfig(lookup(options));
  if (loaded.isErr()) return err(loaded.error);
  const file = settingsFile(options);
  if (file.isErr()) return err(file.error);
  const config = loaded.value;
  const selected = selectFeatureProvider(config);
  const set = (value: string | undefined, name: string): boolean =>
    Boolean(value || process.env[name]);
  return ok({
    agent: {
      ...(config.agent.provider !== undefined ? { provider: config.agent.provider } : {}),
      ...(config.agent.model !== undefined ? { model: config.agent.model } : {}),
      maxTokens: config.agent.maxTokens,
      maxCostUsd: config.agent.maxCostUsd,
      ready: selected.isOk() && !options.offline,
      ...(selected.isOk()
        ? {
            using: {
              provider: selected.value.provider as AgentProvider,
              model: selected.value.model,
            },
          }
        : {}),
      ...(options.offline
        ? { reason: 'The server was started with --offline.' }
        : selected.isErr() && 'message' in selected.error
          ? { reason: selected.error.message }
          : {}),
    },
    ...(config.ollama.baseUrl !== undefined ? { ollamaUrl: config.ollama.baseUrl } : {}),
    sandbox: {
      timeoutSec: config.sandbox.limits.timeout,
      memory: config.sandbox.limits.memory,
      network: config.sandbox.networkAllow === true,
      ...(config.sandbox.overrideImage?.node !== undefined
        ? { image: config.sandbox.overrideImage.node }
        : {}),
    },
    licensePolicy: config.licensePolicy,
    keys: {
      anthropic: set(config.anthropic.apiKey, PROVIDER_ENV_KEYS['anthropic'] ?? ''),
      openrouter: set(config.openrouter.apiKey, PROVIDER_ENV_KEYS['openrouter'] ?? ''),
      openai: set(undefined, PROVIDER_ENV_KEYS['openai'] ?? ''),
      github: Boolean(config.github.token),
    },
    offline: options.offline,
    file: file.value,
  });
}

/** Set, or with `null` remove, one dotted value. `undefined` leaves it alone. */
function assign(root: Table, path: string[], value: unknown): void {
  if (value === undefined) return;
  let table = root;
  for (const key of path.slice(0, -1)) {
    const next = table[key];
    if (typeof next === 'object' && next !== null && !Array.isArray(next)) {
      table = next as Table;
    } else {
      if (value === null) return;
      const created: Table = {};
      table[key] = created;
      table = created;
    }
  }
  const leaf = path.at(-1) ?? '';
  if (value === null) delete table[leaf];
  else table[leaf] = value;
}

/**
 * Save a patch to the project's `stitch.toml`.
 *
 * Only the file's own values are rewritten. Keys that come from the
 * environment are never copied into it. TOML comments are not preserved.
 */
export function patchSettings(
  options: SettingsOptions,
  patch: SettingsPatch
): Result<SettingsData, StitchError> {
  const file = settingsFile(options);
  if (file.isErr()) return err(file.error);
  const path = file.value;
  const temporary = `${path}.${process.pid}.tmp`;
  let before: string | undefined;
  try {
    before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const table = (before === undefined ? {} : parse(before)) as Table;
    assign(table, ['agent', 'provider'], patch.agent?.provider);
    assign(table, ['agent', 'model'], patch.agent?.model);
    assign(table, ['agent', 'maxTokens'], patch.agent?.maxTokens);
    assign(table, ['agent', 'maxCostUsd'], patch.agent?.maxCostUsd);
    assign(table, ['ollama', 'baseUrl'], patch.ollamaUrl);
    assign(table, ['sandbox', 'limits', 'timeout'], patch.sandbox?.timeoutSec);
    assign(table, ['sandbox', 'limits', 'memory'], patch.sandbox?.memory);
    assign(table, ['sandbox', 'networkAllow'], patch.sandbox?.network);
    assign(table, ['sandbox', 'overrideImage', 'node'], patch.sandbox?.image);
    assign(table, ['licensePolicy'], patch.licensePolicy);
    writeFileSync(temporary, stringify(table), 'utf8');
    renameSync(temporary, path);
  } catch (cause) {
    rmSync(temporary, { force: true });
    return err({
      code: 'CONFIG_ERROR',
      field: 'settings',
      message: `Could not save ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
    });
  }
  resetConfigCache();
  const saved = readSettings(options);
  if (saved.isErr()) {
    // Never leave behind a file the next command cannot load.
    if (before === undefined) rmSync(path, { force: true });
    else writeFileSync(path, before, 'utf8');
    resetConfigCache();
  }
  return saved;
}
