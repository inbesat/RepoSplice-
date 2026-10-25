import { resolve } from 'node:path';
import { defineProject } from 'vitest/config';

// P-255 — the CLI end-to-end project.
//
// It is deliberately NOT one of the root `projects: ['packages/*']` entries:
// that run collects `packages/cli/vitest.config.ts`, whose include is `src/**`,
// and an e2e spec spawns the built binary several times per case. Giving it its
// own config keeps `bun run test` fast and gives the suite its own command
// (`bun run --filter @repo-stitcher/cli test:e2e`) and its own CI job.
export default defineProject({
  test: {
    name: '@repo-stitcher/cli-e2e',
    include: ['e2e/**/*.spec.ts'],
    environment: 'node',
    testTimeout: 120000,
    hookTimeout: 180000,
    // Every case builds once and drives real git repos in the shared `dist/`
    // output, so the files must not run in parallel.
    fileParallelism: false,
    maxWorkers: 1,
  },
  resolve: {
    alias: { '@repo-stitcher/core': resolve(import.meta.dirname, '../core/src') },
  },
});
