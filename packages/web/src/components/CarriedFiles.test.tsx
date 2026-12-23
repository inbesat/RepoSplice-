import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CarriedFiles } from './CarriedFiles.js';
import { ThemeProvider } from '../theme/ThemeProvider.js';
import { PROPOSAL } from '../test/fixtures.js';
import { Refusal, serve } from '../test/server.js';

const open = (files = PROPOSAL.carried): void => {
  render(
    <ThemeProvider>
      <CarriedFiles files={files} />
    </ThemeProvider>
  );
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CarriedFiles', () => {
  it('finds a file and opens it', async () => {
    const server = serve({ '/api/merge/file': { path: 'x', text: 'hello <b>there</b>' } });
    open([{ path: 'repo-b/notes.txt', source: 'B' }, ...PROPOSAL.carried]);
    fireEvent.change(screen.getByLabelText('Find a copied file'), { target: { value: 'NOTES' } });
    expect(screen.getByRole('status').textContent).toBe('1 file');
    fireEvent.click(screen.getByRole('button', { name: /notes\.txt/ }));
    const text = await screen.findByLabelText('Contents of repo-b/notes.txt');
    expect(text.textContent).toBe('hello <b>there</b>');
    expect(server.calls[0]?.path).toContain(encodeURIComponent('repo-b/notes.txt'));
  });

  it('says when a file cannot be shown', async () => {
    serve({ '/api/merge/file': { path: 'x' } });
    open();
    fireEvent.click(screen.getByRole('button', { name: /README/ }));
    expect(await screen.findByText(/too large to show, or it is not text/)).toBeTruthy();
    serve({ '/api/merge/file': new Refusal(404, 'The proposal is gone') });
    fireEvent.click(screen.getByRole('button', { name: /format/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('The proposal is gone');
  });

  it('lists only the first files of a large copy', () => {
    open(
      Array.from({ length: 301 }, (_, i) => ({ path: `repo-a/f${i}.ts`, source: 'A' as const }))
    );
    expect(screen.getAllByRole('button')).toHaveLength(300);
    expect(screen.getByRole('status').textContent).toContain('The first 300 of 301 files');
  });
});
