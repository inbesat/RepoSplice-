// P-225: the settings form as it is being edited. It lives outside the page, so leaving
// Settings to look something up does not lose what was typed.

import { create } from 'zustand';
import type { AgentProvider, SettingsData, SettingsPatch } from '../api/settings.js';

export interface SettingsDraft {
  readonly provider: string;
  readonly model: string;
  readonly maxTokens: string;
  readonly maxCostUsd: string;
  readonly ollamaUrl: string;
  readonly timeoutSec: string;
  readonly memory: string;
  readonly network: boolean;
  readonly image: string;
  /** One licence per line. */
  readonly deny: string;
}

export type DraftErrors = Partial<Record<keyof SettingsDraft, string>>;

export function draftOf(settings: SettingsData): SettingsDraft {
  const { agent, sandbox } = settings;
  return {
    provider: agent.provider ?? '',
    model: agent.model ?? '',
    maxTokens: agent.maxTokens === 0 ? '' : String(agent.maxTokens),
    maxCostUsd: agent.maxCostUsd === 0 ? '' : String(agent.maxCostUsd),
    ollamaUrl: settings.ollamaUrl ?? '',
    timeoutSec: String(sandbox.timeoutSec),
    memory: sandbox.memory,
    network: sandbox.network,
    image: sandbox.image ?? '',
    deny: settings.licensePolicy.deny.join('\n'),
  };
}

function licencesOf(text: string): string[] {
  return [
    ...new Set(
      text
        .split('\n')
        .map(line => line.trim())
        .filter(line => line !== '')
    ),
  ];
}

/** The same limits as the server's own check, worded for the field they belong to. */
export function validateDraft(draft: SettingsDraft): DraftErrors {
  const errors: DraftErrors = {};
  if (draft.maxTokens.trim() !== '' && !/^\d{1,12}$/.test(draft.maxTokens.trim())) {
    errors.maxTokens = 'Enter a whole number, or leave it empty for no limit.';
  }
  if (draft.maxCostUsd.trim() !== '' && !/^\d{1,9}(\.\d+)?$/.test(draft.maxCostUsd.trim())) {
    errors.maxCostUsd = 'Enter an amount such as 2.50, or leave it empty for no limit.';
  }
  if (draft.ollamaUrl.trim() !== '' && !/^https?:\/\/[^\s/]+/i.test(draft.ollamaUrl.trim())) {
    errors.ollamaUrl = 'Enter an address that starts with http:// or https://.';
  }
  const timeout = Number(draft.timeoutSec);
  if (
    draft.timeoutSec.trim() === '' ||
    !Number.isInteger(timeout) ||
    timeout < 10 ||
    timeout > 7200
  ) {
    errors.timeoutSec = 'Enter a whole number from 10 to 7200.';
  }
  if (!/^\d+(?:\.\d+)?\s*[kmg]i?b?$/i.test(draft.memory.trim())) {
    errors.memory = 'Enter a size such as 2g or 512m.';
  }
  if (draft.image.trim() !== '' && !/^[a-z0-9][\w./:@-]{0,254}$/i.test(draft.image.trim())) {
    errors.image = 'Enter an image name such as oven/bun:1.1.';
  }
  const licences = licencesOf(draft.deny);
  if (licences.length > 200 || licences.some(licence => licence.length > 100)) {
    errors.deny = 'Enter at most 200 licences of at most 100 characters.';
  }
  return errors;
}

/** Only what differs from the saved settings, so a save never rewrites anything else. */
export function patchOf(saved: SettingsData, draft: SettingsDraft): SettingsPatch {
  const before = draftOf(saved);
  const changed = (key: keyof SettingsDraft): boolean => draft[key] !== before[key];
  const text = (value: string): string | null => (value.trim() === '' ? null : value.trim());
  const agent = {
    ...(changed('provider')
      ? { provider: draft.provider === '' ? null : (draft.provider as AgentProvider) }
      : {}),
    ...(changed('model') ? { model: text(draft.model) } : {}),
    ...(changed('maxTokens') ? { maxTokens: Number(draft.maxTokens) } : {}),
    ...(changed('maxCostUsd') ? { maxCostUsd: Number(draft.maxCostUsd) } : {}),
  };
  const sandbox = {
    ...(changed('timeoutSec') ? { timeoutSec: Number(draft.timeoutSec) } : {}),
    ...(changed('memory') ? { memory: draft.memory.trim() } : {}),
    ...(changed('network') ? { network: draft.network } : {}),
    ...(changed('image') ? { image: text(draft.image) } : {}),
  };
  return {
    ...(Object.keys(agent).length > 0 ? { agent } : {}),
    ...(changed('ollamaUrl') ? { ollamaUrl: text(draft.ollamaUrl) } : {}),
    ...(Object.keys(sandbox).length > 0 ? { sandbox } : {}),
    ...(changed('deny')
      ? { licensePolicy: { ...saved.licensePolicy, deny: licencesOf(draft.deny) } }
      : {}),
  };
}

export interface SettingsDraftState {
  /** Undefined while nothing has been changed. */
  readonly draft: SettingsDraft | undefined;
  setDraft: (draft: SettingsDraft | undefined) => void;
}

export const useSettingsDraft = create<SettingsDraftState>()(set => ({
  draft: undefined,
  setDraft: draft => set({ draft }),
}));
