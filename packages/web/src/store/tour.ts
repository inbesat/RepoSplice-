// P-229: the "How it works" walkthrough. It opens only when asked for.

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';

interface TourState {
  readonly active: boolean;
  readonly stepIdx: number;
  start: () => void;
  next: () => void;
  prev: () => void;
  close: () => void;
}

export const useTourStore = create<TourState>()(
  devtools(
    set => ({
      active: false,
      stepIdx: 0,
      start: () => set({ active: true, stepIdx: 0 }),
      next: () => set(state => ({ stepIdx: state.stepIdx + 1 })),
      prev: () => set(state => ({ stepIdx: Math.max(0, state.stepIdx - 1) })),
      close: () => set({ active: false }),
    }),
    { name: 'stitch-tour' }
  )
);
