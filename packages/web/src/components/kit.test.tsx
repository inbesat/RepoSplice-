import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyButton, Dialog, Origin, PathText, Tabs, formatDuration, plural } from './kit.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Tabs', () => {
  const tabs = ['one', 'two', 'three'].map(id => ({ id, label: id, content: <p>{id} panel</p> }));

  it('moves with the arrow keys, Home and End, and wraps', () => {
    render(<Tabs label="Test" tabs={tabs} />);
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
    const active = () => document.activeElement?.getAttribute('data-tab');
    screen.getByRole('tab', { name: 'one' }).focus();
    press('ArrowLeft');
    expect(active()).toBe('three');
    press('ArrowRight');
    expect(active()).toBe('one');
    press('End');
    expect(active()).toBe('three');
    press('Home');
    expect(active()).toBe('one');
    press('x');
    expect(active()).toBe('one');
  });

  it('keeps every panel mounted but shows one', () => {
    render(<Tabs label="Test" tabs={tabs} />);
    fireEvent.click(screen.getByRole('tab', { name: 'two' }));
    expect(screen.getByRole('tabpanel').textContent).toBe('two panel');
    expect(screen.getByText('one panel')).toBeTruthy();
  });
});

describe('CopyButton', () => {
  it('says Copied only after the clipboard took the text', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<CopyButton text={'C:\\\\out'} label="Copy path" />);
    await act(async () => fireEvent.click(screen.getByRole('button')));
    expect(writeText).toHaveBeenCalledWith('C:\\\\out');
    expect(screen.getByText('Copied')).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText('Copy path')).toBeTruthy();
  });

  it('says when copying was blocked', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: () => Promise.reject(new Error('denied')) },
    });
    render(<CopyButton text="x" label="Copy path" />);
    await act(async () => fireEvent.click(screen.getByRole('button')));
    expect(screen.getByText(/Copy was blocked/)).toBeTruthy();
  });
});

describe('Dialog', () => {
  it('opens as a named modal and reports when it closes', () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Sure?" onClose={onClose}>
        {dismiss => <button onClick={dismiss}>No</button>}
      </Dialog>
    );
    expect(screen.getByRole('dialog', { name: 'Sure?' })).toBeTruthy();
    fireEvent.click(screen.getByText('No'));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('small pieces', () => {
  it('names the origin in words, not only by colour', () => {
    render(
      <>
        <Origin of="A" />
        <Origin of="agent" />
        <Origin of="generated" />
      </>
    );
    expect(screen.getAllByRole('img').map(mark => mark.getAttribute('aria-label'))).toEqual([
      'from repository A',
      'written by the agent',
      'made by RepoSplice',
    ]);
  });

  it('keeps a path whole for reading and copying', () => {
    const { container } = render(<PathText path="repo-a/src/report.js" />);
    expect(container.textContent).toBe('repo-a/src/report.js');
    expect(container.querySelectorAll('.path-part')).toHaveLength(3);
  });

  it('formats counts and times', () => {
    expect([plural(1, 'file'), plural(2, 'file'), plural(2, 'entry', 'entries')]).toEqual([
      '1 file',
      '2 files',
      '2 entries',
    ]);
    expect([900, 3200, 90_000].map(formatDuration)).toEqual(['900 ms', '3.2 s', '1 min 30 s']);
  });
});
