// The written files: how they are grouped, read, and left out.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROPOSAL } from '../test/fixtures.js';
import { countChanges } from './DiffHunk.js';
import { DiffViewer, type ViewedFile } from './DiffViewer.js';

afterEach(cleanup);

const open = (path: string) => fireEvent.click(screen.getByTestId(`rail-${path}`));

describe('DiffViewer', () => {
  it('groups files by who wrote them, and opens the first', () => {
    render(<DiffViewer files={PROPOSAL.files} />);
    expect(screen.getByText('Written by the agent (2)')).toBeTruthy();
    expect(screen.getByText('Made by RepoSplice (1)')).toBeTruthy();
    expect(screen.getByTestId('diff-repo-a/src/report.js')).toBeTruthy();
    open('CREDITS.md');
    expect(screen.queryByTestId('diff-repo-a/src/report.js')).toBeNull();
    expect(screen.getByTestId('rail-CREDITS.md').getAttribute('aria-current')).toBe('true');
  });

  it('switches between one column and side by side', () => {
    render(<DiffViewer files={PROPOSAL.files} />);
    const section = screen.getByRole('region', { name: 'Changes' });
    expect(section.dataset['view']).toBe('unified');
    fireEvent.click(screen.getByRole('button', { name: 'Side by side' }));
    expect(section.dataset['view']).toBe('split');
    expect(screen.getByRole('button', { name: 'Side by side' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('can ignore spaces and tabs', () => {
    const files: ViewedFile[] = [
      {
        path: 'ws.txt',
        kind: 'modify',
        origin: 'agent',
        oldText: 'alpha\nbeta\n',
        newText: 'alpha \nbeta\n',
      },
    ];
    render(<DiffViewer files={files} />);
    expect(screen.getByTestId('diff-ws.txt').textContent).toContain('1 added, 1 removed');
    fireEvent.click(screen.getByLabelText('Ignore spaces and tabs'));
    expect(screen.getByTestId('diff-ws.txt').textContent).toContain('Only spaces and tabs');
  });

  it('lets only the agent files be left out', () => {
    const toggle = vi.fn();
    const path = 'repo-a/test/new.test.js';
    render(<DiffViewer files={PROPOSAL.files} excluded={new Set([path])} onToggle={toggle} />);
    expect(within(screen.getByTestId(`rail-${path}`)).getByText('left out')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(`Keep ${path}`));
    expect(toggle).toHaveBeenCalledWith(path);
    expect(screen.queryByLabelText('Keep CREDITS.md')).toBeNull();
  });

  it('says so when nothing was written, or a file cannot be shown', () => {
    render(<DiffViewer files={[]} />);
    expect(screen.getByText(/No files were written/)).toBeTruthy();
    cleanup();
    render(
      <DiffViewer files={[{ path: 'logo.png', kind: 'add', origin: 'agent', omitted: true }]} />
    );
    expect(screen.getByTestId('diff-logo.png').textContent).toMatch(/too large|not text/);
  });
});

describe('countChanges', () => {
  it('does not count the final newline as a line', () => {
    expect(countChanges('', 'one\ntwo\n')).toEqual({ added: 2, deleted: 0 });
    expect(countChanges('one\n', 'one\n')).toEqual({ added: 0, deleted: 0 });
  });
});
