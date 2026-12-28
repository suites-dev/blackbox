import { join } from 'node:path';

import { defineConfig } from '@suites/blackbox-playwright/config';

const root = process.env.BLACKBOX_E2E_RESULTS_ROOT;
if (!root) {
  throw new Error('BLACKBOX_E2E_RESULTS_ROOT is required');
}

export default defineConfig({
  blackboxConfigFile: './blackbox.config.yaml',
  testDir: join(import.meta.dirname, 'tests', 'playwright-mocks'),
  testMatch: '*.spec.ts',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 180_000,
  preserveOutput: 'always',
  outputDir: join(root, 'mocks', 'output'),
  reporter: [
    ['list', { printSteps: true }],
    ['@suites/blackbox-playwright/reporter', { sandboxLifecycle: true }],
    ['json', { outputFile: join(root, 'mocks', 'results.json') }],
  ],
});
