// What the person asked for. Kept for the tab, so moving between pages or reloading does
// not lose a request that took thought to write.

import { create } from 'zustand';
import { createJSONStorage, devtools, persist } from 'zustand/middleware';

export interface BriefState {
  readonly prompt: string;
  setPrompt: (prompt: string) => void;
}

export const useBriefStore = create<BriefState>()(
  devtools(
    persist(set => ({ prompt: '', setPrompt: prompt => set({ prompt }) }), {
      name: 'stitch-brief',
      storage: createJSONStorage(() => sessionStorage),
      partialize: ({ prompt }) => ({ prompt }),
    }),
    { name: 'stitch-brief' }
  )
);
