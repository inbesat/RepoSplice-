// P-352: a file's confidence score sits in the row that opens it.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DiffViewer, type ViewedFile } from './DiffViewer.js';

const FILES: ViewedFile[] = [
  {
    path: 'src/strong.ts',
    kind: 'modify',
    origin: 'agent',
    oldText: 'a\n',
    newText: 'b\n',
    confidence: { score: 77, flags: [], components: { sandbox_pass: 1, self_confidence: 82 } },
  },
  {
    path: 'src/weak.ts',
    kind: 'add',
    origin: 'agent',
    newText: 'c\n',
    confidence: { score: 16, flags: ['sandbox_failed', 'high_license_risk'] },
  },
  { path: 'src/plain.ts', kind: 'delete', origin: 'agent', oldText: 'd\n' },
];

afterEach(cleanup);

describe('P-352 diff viewer confidence integration', () => {
  it('test_confidence_integration', () => {
    render(<DiffViewer files={FILES} />);
    const strong = screen.getByTestId('rail-src/strong.ts');
    expect(strong.querySelector('[data-band="medium"]')).toBeTruthy();
    expect(strong.textContent).toContain('77');

    const weak = screen.getByTestId('rail-src/weak.ts');
    expect(weak.querySelector('[data-band="low"]')).toBeTruthy();
    expect(weak.textContent).toContain('sandbox_failed, high_license_risk');

    // A file without a score shows none; it does not claim to be unsure.
    expect(screen.getByTestId('rail-src/plain.ts').querySelector('[data-band]')).toBeNull();
  });
});
