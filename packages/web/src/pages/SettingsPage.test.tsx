// P-225: the settings form.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage.js';
import { ThemeProvider } from '../theme/ThemeProvider.js';
import { useSettingsDraft } from '../store/settingsDraft.js';
import { SETTINGS } from '../test/fixtures.js';
import { Refusal, serve } from '../test/server.js';

const open = (): ReturnType<typeof render> =>
  render(
    <ThemeProvider>
      <SettingsPage />
    </ThemeProvider>
  );

const type = (label: string, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

beforeEach(() => useSettingsDraft.getState().setDraft(undefined));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('SettingsPage', () => {
  it('shows the saved settings, and whether each key is set', async () => {
    serve({ '/api/settings': SETTINGS });
    open();
    expect((await screen.findByTestId('agent-status')).textContent).toBe(
      'Ready: Anthropic, model-one.'
    );
    expect(screen.getByLabelText<HTMLInputElement>('Token limit per run').value).toBe('1234');
    expect(screen.getByLabelText<HTMLInputElement>('Cost limit per run, in US dollars').value).toBe(
      ''
    );
    expect(screen.getByTestId('key-anthropic').textContent).toBe('ANTHROPIC_API_KEY: set');
    expect(screen.getByTestId('key-openai').textContent).toBe('OPENAI_API_KEY: not set');
    expect(screen.getByText(SETTINGS.file)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
  });

  it('says why the agent is not ready, and that the server is offline', async () => {
    serve({
      '/api/settings': {
        ...SETTINGS,
        offline: true,
        agent: { maxTokens: 0, maxCostUsd: 0, ready: false, reason: 'No key is set.' },
      },
    });
    open();
    expect((await screen.findByTestId('agent-status')).textContent).toBe(
      'Not ready. No key is set.'
    );
    expect(screen.getByText('--offline')).toBeTruthy();
  });

  it('saves only what changed, then shows what the server kept', async () => {
    const server = serve({
      'GET /api/settings': SETTINGS,
      'PATCH /api/settings': {
        ...SETTINGS,
        sandbox: { ...SETTINGS.sandbox, network: true, memory: '3g' },
      },
    });
    open();
    fireEvent.click(await screen.findByLabelText('Let the container download packages'));
    type('Memory', '3g');
    expect(screen.getByText('You have unsaved changes.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Saved. The next run uses these settings.')).toBeTruthy();
    expect(server.sent('/api/settings')).toEqual([{ sandbox: { memory: '3g', network: true } }]);
    expect(screen.getByLabelText<HTMLInputElement>('Memory').value).toBe('3g');
  });

  it('marks a wrong value and does not send it', async () => {
    const server = serve({ '/api/settings': SETTINGS });
    open();
    await screen.findByTestId('agent-status');
    type('Time limit per step, in seconds', '5');
    const field = screen.getByLabelText('Time limit per step, in seconds');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const note = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe('Enter a whole number from 10 to 7200.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save settings' }).disabled).toBe(
      true
    );
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    expect(server.sent('/api/settings')).toEqual([]);
  });

  it('keeps the edits when a save is refused, and while another page is open', async () => {
    serve({
      'GET /api/settings': SETTINGS,
      'PATCH /api/settings': new Refusal(500, 'stitch.toml is read-only'),
    });
    const { unmount } = open();
    await screen.findByTestId('agent-status');
    type('Model', 'model-two');
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText(/stitch\.toml is read-only/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Model').value).toBe('model-two');
    unmount();

    open();
    expect((await screen.findByLabelText<HTMLInputElement>('Model')).value).toBe('model-two');
    fireEvent.click(screen.getByRole('button', { name: 'Undo changes' }));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('Model').value).toBe('model-one')
    );
  });

  it('applies the theme at once, without the server', async () => {
    const server = serve({});
    open();
    expect(await screen.findByText(/The settings could not be read/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(server.sent('/api/settings')).toEqual([]);
  });
});
