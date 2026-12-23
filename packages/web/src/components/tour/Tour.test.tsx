import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTourStore } from '../../store/tour.js';
import { Tour } from './Tour.js';
import { TOUR_STEPS } from './steps.js';

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const titled = (index: number) =>
  screen.queryByRole('heading', { name: TOUR_STEPS[index]?.title ?? '' });

beforeEach(() => useTourStore.getState().close());
afterEach(cleanup);

describe('Tour', () => {
  it('stays closed until it is opened', () => {
    render(<Tour />);
    expect(screen.queryByTestId('tour-card')).toBeNull();
    act(() => useTourStore.getState().start());
    expect(titled(0)).toBeTruthy();
  });

  it('walks forward and back with buttons and arrow keys, then ends', () => {
    useTourStore.getState().start();
    render(<Tour />);
    expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(true);
    click('Next');
    expect(titled(1)).toBeTruthy();
    click('Back');
    fireEvent.keyDown(screen.getByTestId('tour-card'), { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByTestId('tour-card'), { key: 'ArrowLeft' });
    expect(titled(0)).toBeTruthy();
    for (let step = 1; step < TOUR_STEPS.length; step += 1) click('Next');
    expect(titled(TOUR_STEPS.length - 1)).toBeTruthy();
    click('Done');
    expect(useTourStore.getState().active).toBe(false);
  });

  it('can be left at any step', () => {
    useTourStore.getState().start();
    render(<Tour />);
    click('Close');
    expect(screen.queryByTestId('tour-card')).toBeNull();
  });
});
