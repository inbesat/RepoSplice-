// Web root (P-047, P-210): the providers and the router. Tests mount AppShellRoutes in a
// MemoryRouter instead, so they can choose where to start.

import type { JSX } from 'react';
import { BrowserRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from './jobs.js';
import { AppShellRoutes } from './router.js';
import { I18nProvider } from './i18n/index.js';

const queryClient = createQueryClient();

export function App(): JSX.Element {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <BrowserRouter>
          <AppShellRoutes />
        </BrowserRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
}
